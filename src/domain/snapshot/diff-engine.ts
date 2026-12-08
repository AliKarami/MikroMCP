import type { RouterOSRestClient } from "../../adapter/rest-client.js";
import type { RouterOSRecord, RouterOSValue, RestorePlan } from "../../types.js";
import { isTrue, normalizeWireValue } from "../../adapter/response-parser.js";

/**
 * Volatile/read-only fields that RouterOS reports but that are not part of a
 * record's configuration. They must be dropped before diffing (otherwise every
 * snapshot looks "changed") and must never be written back on restore (RouterOS
 * rejects them). `.id` is intentionally NOT here — it is needed to address
 * records for update/remove.
 */
export const RUNTIME_FIELDS: ReadonlySet<string> = new Set([
  "bytes",
  "packets",
  "dynamic",
  "invalid",
  "dead",
  "expired",
  "active",
  "running",
  "about",
  ".about",
  ".nextid",
  "creation-time",
  "last-logged-in",
  "last-link-up-time",
  "last-link-down-time",
  "link-downs",
  "rx-byte",
  "tx-byte",
  "rx-packet",
  "tx-packet",
  "uptime",
  // Status RouterOS reports on several menus and accepts in a create or set on none.
  "inactive",
  "actual-mtu",
  "actual-interface",
  "loop-protect-status",
  "hw-offloaded",
  "slave",
  "run-count",
  "next-run",
  "last-started",
  // Read-only fields on set-menu singletons. Harmless in a normal diff, but a
  // singleton is restored by writing the whole record back through /set, and
  // RouterOS rejects the request outright if it carries a read-only parameter.
  "cache-used",
  "dynamic-servers",
]);

/**
 * Fields RouterOS reports on one path but rejects in a create or a set there
 * ("unknown parameter"), which made every rollback on that path fail. Per path,
 * because several are real settings elsewhere: `public-key` identifies a WireGuard
 * peer, `mac-address` is a DHCP lease's, `mtu` a bridge's. Each one probed on
 * RouterOS 7.23.2 (test/integration/restore-paths.test.ts covers the round trip),
 * including those it reports only in some states: a bound DHCP client, an active
 * lease, a running netwatch.
 */
export const READ_ONLY_FIELDS_BY_PATH: Readonly<Record<string, ReadonlySet<string>>> = {
  "ip/route": new Set(["static", "immediate-gw"]),
  "ipv6/route": new Set(["static", "immediate-gw"]),
  "interface/bridge": new Set(["l2mtu", "mac-address", "managed"]),
  "interface/bridge/port": new Set(["managed", "status"]),
  "interface/bridge/vlan": new Set(["current-tagged", "current-untagged", "managed"]),
  "interface/vlan": new Set(["l2mtu", "mac-address"]),
  "interface/eoip": new Set(["l2mtu"]),
  "interface/vrrp": new Set(["mac-address", "mtu"]),
  "interface/wireguard": new Set(["public-key"]),
  "interface/wireguard/peers": new Set([
    "rx",
    "tx",
    "last-handshake",
    "current-endpoint-address",
    "current-endpoint-port",
  ]),
  "ip/address": new Set(["vrf"]),
  "ipv6/address": new Set(["vrf", "deprecated", "global"]),
  "ip/dhcp-client": new Set([
    "status",
    "address",
    "gateway",
    "dhcp-server",
    "primary-dns",
    "secondary-dns",
    "primary-ntp",
    "secondary-ntp",
    "expires-after",
  ]),
  "ip/dhcp-server/lease": new Set([
    "status",
    "blocked",
    "radius",
    "last-seen",
    "expires-after",
    "host-name",
    "active-address",
    "active-mac-address",
    "active-client-id",
    "active-server",
    // agent-circuit-id and agent-remote-id are not here: on a static lease they are
    // the Option 82 values a request must match.
    "active-agent-circuit-id",
    "active-agent-remote-id",
  ]),
  "ip/pool": new Set(["available", "total", "used"]),
  "ip/ipsec/peer": new Set(["responder"]),
  "ip/ipsec/policy": new Set(["ph2-count", "ph2-state"]),
  "ppp/profile": new Set(["default"]),
  "queue/simple": new Set([
    "rate",
    "packet-rate",
    "dropped",
    "queued-bytes",
    "queued-packets",
    "total-rate",
    "total-packet-rate",
    "total-dropped",
    "total-bytes",
    "total-packets",
    "total-queued-bytes",
    "total-queued-packets",
  ]),
  "system/logging": new Set(["default", "managed"]),
  "system/logging/action": new Set(["default", "managed"]),
  // A job runs as the user who created it; RouterOS does not take an owner.
  "system/scheduler": new Set(["owner"]),
  "tool/netwatch": new Set([
    "status",
    "since",
    "done-tests",
    "failed-tests",
    "loss-count",
    "loss-percent",
    "response-count",
    "rtt-avg",
    "rtt-min",
    "rtt-max",
    "rtt-jitter",
    "rtt-stdev",
    "http-status-code",
    "http-resp-time",
    "tcp-connect-time",
  ]),
  "system/clock": new Set(["gmt-offset", "dst-active"]),
  "system/ntp/client": new Set([
    "status",
    "freq-drift",
    "synced-server",
    "synced-stratum",
    "system-offset",
  ]),
  snmp: new Set(["engine-id"]),
};

const NO_FIELDS: ReadonlySet<string> = new Set();

/** Paths where record ORDER is semantically significant and cannot be restored via create/update. */
export const ORDER_SENSITIVE_PATHS: ReadonlySet<string> = new Set([
  "ip/firewall/filter",
  "ip/firewall/nat",
  "ip/firewall/raw",
  "ip/firewall/mangle",
  "ipv6/firewall/filter",
  "ipv6/firewall/nat",
  "ipv6/firewall/raw",
  "ipv6/firewall/mangle",
  "routing/rule",
]);

/**
 * Drop dynamic (router-generated) records and strip runtime and the path's
 * read-only fields so the diff compares only restorable configuration.
 */
export function normalizeForDiff(path: string, records: RouterOSRecord[]): RouterOSRecord[] {
  const readOnly = READ_ONLY_FIELDS_BY_PATH[path] ?? NO_FIELDS;
  const out: RouterOSRecord[] = [];
  for (const r of records) {
    if (isTrue(r.dynamic)) continue;
    const clean: Record<string, RouterOSValue> = {};
    for (const [k, v] of Object.entries(r)) {
      if (!RUNTIME_FIELDS.has(k) && !readOnly.has(k)) clean[k] = v;
    }
    out.push(clean as RouterOSRecord);
  }
  return out;
}

export const SEMANTIC_KEYS: Record<string, readonly string[]> = {
  "ip/route": ["dst-address", "gateway", "routing-table"],
  "ip/firewall/filter": ["comment"],
  "ip/firewall/nat": ["comment"],
  "ip/firewall/raw": ["comment"],
  "ip/firewall/mangle": ["comment"],
  "ip/firewall/address-list": ["list", "address"],
  "ipv6/firewall/filter": ["comment"],
  "ipv6/firewall/nat": ["comment"],
  "ipv6/firewall/raw": ["comment"],
  "ipv6/firewall/mangle": ["comment"],
  "ipv6/firewall/address-list": ["list", "address"],
  "ip/address": ["address", "interface"],
  "ipv6/route": ["dst-address", "gateway", "routing-table"],
  "ipv6/address": ["address", "interface"],
  "ip/dns/static": ["name", "type"],
  "routing/rule": ["src-address", "routing-table"],
  "routing/table": ["name"],
  "interface/wireguard/peers": ["public-key"],
  "interface/bridge": ["name"],
  "interface/bridge/port": ["bridge", "interface"],
  // Without a key an edited record is restored by remove and create, which gives it
  // a new .id and leaves whatever referenced it (addresses, ports, rules) detached.
  "interface/bridge/vlan": ["bridge", "vlan-ids"],
  "interface/vlan": ["name"],
  "interface/eoip": ["name"],
  "interface/wireguard": ["name"],
  "ip/dhcp-client": ["interface"],
  "ppp/profile": ["name"],
  "system/logging/action": ["name"],
  "user/group": ["name"],
  "system/scheduler": ["name"],
  "system/script": ["name"],
  "system/package": ["name"],
  container: ["name"],
  certificate: ["name"],
  file: ["name"],
  "interface/vrrp": ["name"],
  "ip/dhcp-server": ["name"],
  "ip/ipsec/peer": ["name"],
  "ip/pool": ["name"],
  "queue/simple": ["name"],
  "tool/netwatch": ["host"],
  user: ["name"],
};

function semanticKey(record: RouterOSRecord, keys: readonly string[]): string {
  return keys.map((k) => normalizeWireValue(record[k] ?? "")).join("|");
}

function recordSignature(record: RouterOSRecord): string {
  return Object.entries(record)
    .filter(([k]) => k !== ".id")
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${normalizeWireValue(v)}`)
    .join(";");
}

// RouterOS leaves an empty field out of a list record, so a missing field and an
// empty one are the same value.
function recordsAreEqual(a: RouterOSRecord, b: RouterOSRecord): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  keys.delete(".id");
  return [...keys].every((k) => normalizeWireValue(a[k] ?? "") === normalizeWireValue(b[k] ?? ""));
}

/**
 * The snapshot record to write back, without its `.id`. A field the current record
 * has but the snapshot lacks was set after the snapshot, while it was empty, so it
 * is written empty: leaving it out of the write would keep the new value.
 */
function restoreData(before: RouterOSRecord, current: RouterOSRecord | undefined) {
  const { ".id": _id, ...data } = before as Record<string, RouterOSValue>;
  for (const [k, v] of Object.entries(current ?? {})) {
    if (k !== ".id" && !(k in data) && normalizeWireValue(v) !== "") data[k] = "";
  }
  return data;
}

function hasDuplicateKeys(records: RouterOSRecord[], keys: readonly string[]): boolean {
  const seen = new Set<string>();
  for (const r of records) {
    const k = semanticKey(r, keys);
    if (seen.has(k)) return true;
    seen.add(k);
  }
  return false;
}

/**
 * Deleting users cannot be safely undone: passwords are not present in REST
 * reads, so recreating a removed user would produce a password-less login. Drop
 * such creations and warn instead.
 */
function applyUserRestriction(path: string, plan: RestorePlan): RestorePlan {
  if (path === "user" && plan.toCreate.length > 0) {
    plan.warnings.push(
      `Refusing to recreate ${plan.toCreate.length} deleted user(s): passwords are not stored in snapshots and recreation would produce password-less logins. Recreate manually with manage_user.`,
    );
    plan.toCreate = [];
  }
  return plan;
}

export function computeRestorePlan(
  path: string,
  beforeRaw: RouterOSRecord[],
  currentRaw: RouterOSRecord[],
): RestorePlan {
  const before = normalizeForDiff(path, beforeRaw);
  const current = normalizeForDiff(path, currentRaw);

  const warnings: string[] = [];
  if (ORDER_SENSITIVE_PATHS.has(path)) {
    warnings.push(
      `Restored entries for ${path} are re-created at the end of the list — rule ORDER is not restored. Review ordering manually after rollback.`,
    );
  }

  // A set-menu singleton (ip/dns, system/ntp/client, container/config) has no
  // `.id`, so it cannot be addressed for create/remove/update — the whole
  // record is written back through the /set command instead. Detected
  // structurally rather than from a path list so new singleton tools are
  // covered without touching this file.
  if (isSingleton(before, current)) {
    const beforeRecord = before[0];
    if (beforeRecord === undefined) {
      warnings.push(
        `Snapshot for ${path} holds no record for this singleton — its current settings are left untouched, as a set-menu singleton cannot be removed.`,
      );
      return { path, toCreate: [], toRemove: [], toUpdate: [], warnings };
    }

    const currentRecord = current[0];
    if (currentRecord !== undefined && recordsAreEqual(beforeRecord, currentRecord)) {
      return { path, toCreate: [], toRemove: [], toUpdate: [], warnings };
    }

    const toSet = Object.fromEntries(
      Object.entries(restoreData(beforeRecord, currentRecord)).map(([k, v]) => [k, String(v)]),
    ) as Record<string, string>;
    return { path, toCreate: [], toRemove: [], toUpdate: [], toSet, warnings };
  }

  const keys = SEMANTIC_KEYS[path];
  // Fall back to full-record signature matching when a path has no semantic key
  // or when the chosen keys are not unique within a side (e.g. multiple
  // uncommented firewall rules collapsing to the same key), which would
  // otherwise drop all-but-one and schedule the rest for deletion.
  const canUseKeys =
    keys !== undefined && !hasDuplicateKeys(before, keys) && !hasDuplicateKeys(current, keys);

  if (!canUseKeys) {
    const beforeSigs = new Set(before.map(recordSignature));
    const currentSigs = new Set(current.map(recordSignature));
    return applyUserRestriction(path, {
      path,
      toCreate: before.filter((r) => !currentSigs.has(recordSignature(r))),
      toRemove: current.filter((r) => !beforeSigs.has(recordSignature(r))).map((r) => r[".id"]),
      toUpdate: [],
      warnings,
    });
  }

  const currentByKey = new Map(current.map((r) => [semanticKey(r, keys), r]));
  const beforeByKey = new Map(before.map((r) => [semanticKey(r, keys), r]));

  const toCreate: RouterOSRecord[] = [];
  const toUpdate: RestorePlan["toUpdate"] = [];

  for (const [key, beforeRecord] of beforeByKey) {
    const currentRecord = currentByKey.get(key);
    if (!currentRecord) {
      toCreate.push(beforeRecord);
    } else if (!recordsAreEqual(beforeRecord, currentRecord)) {
      toUpdate.push({
        currentId: currentRecord[".id"],
        data: restoreData(beforeRecord, currentRecord) as Record<string, string>,
      });
    }
  }

  const toRemove = current
    .filter((r) => !beforeByKey.has(semanticKey(r, keys)))
    .map((r) => r[".id"]);

  return applyUserRestriction(path, { path, toCreate, toRemove, toUpdate, warnings });
}

/**
 * True when both sides describe a set-menu singleton: at most one record per
 * side, none of them carrying an `.id`, and at least one record present.
 */
function isSingleton(before: RouterOSRecord[], current: RouterOSRecord[]): boolean {
  if (before.length > 1 || current.length > 1) return false;
  if (before.length === 0 && current.length === 0) return false;
  return [...before, ...current].every((r) => r[".id"] === undefined);
}

export async function applyRestorePlan(
  plan: RestorePlan,
  client: RouterOSRestClient,
): Promise<void> {
  if (plan.toSet !== undefined) {
    await client.execute(`${plan.path}/set`, plan.toSet);
    return;
  }
  for (const id of plan.toRemove) {
    await client.remove(plan.path, id);
  }
  for (const record of plan.toCreate) {
    const { ".id": _, ...data } = record;
    await client.create(plan.path, data as Record<string, string>);
  }
  for (const { currentId, data } of plan.toUpdate) {
    await client.update(plan.path, currentId, data);
  }
}
