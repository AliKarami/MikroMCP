import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createHarness } from "./helpers/harness.js";
import { computeRestorePlan, applyRestorePlan } from "../../src/domain/snapshot/diff-engine.js";
import type { RouterOSRecord } from "../../src/types.js";

// RouterOS reports fields on most menus that it rejects in a create or a set
// ("unknown parameter"). A snapshot that kept one made every rollback on that path
// fail. Each case here snapshots a record, removes or edits it, and restores it with
// the same plan code rollback_change runs.
const harness = createHarness();
const client = harness.context.routerClient;

const WG_PEER_KEY = "MVLVN7rEeL4e2B6bsGS7Z0I62/eZZ1Eq6kXNfTyUoR8=";
// Parents before the records that reference them.
const FIXTURES: [path: string, data: Record<string, string>][] = [
  ["interface/bridge", { name: "zz-itest-br" }],
  ["interface/eoip", { name: "zz-itest-eoip", "remote-address": "192.0.2.1", "tunnel-id": "77" }],
  ["interface/bridge/port", { interface: "zz-itest-eoip", bridge: "zz-itest-br" }],
  ["interface/bridge/vlan", { "vlan-ids": "100", bridge: "zz-itest-br" }],
  ["interface/vlan", { name: "zz-itest-vlan", interface: "zz-itest-br", "vlan-id": "100" }],
  ["interface/vrrp", { name: "zz-itest-vrrp", interface: "zz-itest-br", vrid: "5" }],
  ["interface/wireguard", { name: "zz-itest-wg" }],
  [
    "interface/wireguard/peers",
    { "public-key": WG_PEER_KEY, interface: "zz-itest-wg", "allowed-address": "10.99.0.2/32" },
  ],
  ["ip/address", { address: "10.99.1.1/24", interface: "zz-itest-br" }],
  ["ipv6/address", { address: "fd00:99::1/64", interface: "zz-itest-br" }],
  ["ip/dhcp-client", { interface: "zz-itest-vlan", disabled: "yes" }],
  ["ip/pool", { name: "zz-itest-pool", ranges: "10.99.1.10-10.99.1.20" }],
  [
    "ip/dhcp-server",
    { name: "zz-itest-dhcp", interface: "zz-itest-br", "address-pool": "zz-itest-pool" },
  ],
  [
    "ip/dhcp-server/lease",
    // Option 82 match fields are settings, and must survive the round trip.
    { address: "10.99.1.50", "mac-address": "02:00:00:00:00:99", "agent-circuit-id": "0x0102" },
  ],
  ["ip/dns/static", { name: "zz-itest.test", address: "10.99.1.2" }],
  ["ip/ipsec/peer", { name: "zz-itest-peer", address: "192.0.2.9/32" }],
  ["ppp/profile", { name: "zz-itest-prof" }],
  ["queue/simple", { name: "zz-itest-q", target: "10.99.1.0/24" }],
  ["routing/table", { name: "zz-itest-rt", fib: "" }],
  ["routing/rule", { "src-address": "10.99.1.0/24", table: "zz-itest-rt", action: "lookup" }],
  ["system/logging/action", { name: "zzitestlog", target: "memory" }],
  ["system/logging", { action: "zzitestlog", topics: "ospf" }],
  ["system/scheduler", { name: "zz-itest-sch", "on-event": ":log info x", interval: "1h" }],
  ["system/script", { name: "zz-itest-scr", source: ":log info x" }],
  ["tool/netwatch", { host: "192.0.2.77" }],
];
const SINGLETONS = ["ip/dns", "system/clock", "system/ntp/client", "snmp", "system/identity"];

// The first field of each fixture identifies its record.
async function find(path: string, data: Record<string, string>) {
  const [key, value] = Object.entries(data)[0]!;
  return (await client.get<RouterOSRecord>(path)).find((r) => String(r[key]) === value);
}

async function removeFixtures() {
  for (const [path, data] of [...FIXTURES].reverse()) {
    const record = await find(path, data);
    if (record) await client.remove(path, record[".id"]);
  }
}

beforeAll(async () => {
  await removeFixtures();
  for (const [path, data] of FIXTURES) await client.create(path, data);
});
afterAll(async () => {
  await removeFixtures();
  harness.close();
});

describe("restore writes back only what RouterOS accepts", () => {
  // Starts from a set comment: a field the snapshot lacks is not cleared on restore.
  it.each(FIXTURES)("%s: an edited record is set back", async (path, data) => {
    const { ".id": id } = (await find(path, data))!;
    await client.update(path, id, { comment: "zz-itest-before" });
    const snapshot = await client.get<RouterOSRecord>(path);
    await client.update(path, id, { comment: "zz-itest-after" });

    await applyRestorePlan(computeRestorePlan(path, snapshot, await client.get(path)), client);

    expect((await find(path, data))?.comment).toBe("zz-itest-before");
  });

  it.each(FIXTURES)("%s: a comment added after the snapshot is cleared", async (path, data) => {
    const { ".id": id } = (await find(path, data))!;
    await client.update(path, id, { comment: "" });
    const snapshot = await client.get<RouterOSRecord>(path);
    await client.update(path, id, { comment: "zz-itest-added" });

    await applyRestorePlan(computeRestorePlan(path, snapshot, await client.get(path)), client);

    expect((await find(path, data))?.comment ?? "").toBe("");
  });

  // Not free text: RouterOS reads an emptied pref-src back as "", which counts as unset.
  it("ip/route: a pref-src set after the snapshot is cleared", async () => {
    const dst = { "dst-address": "198.51.100.0/24", gateway: "192.0.2.254" };
    const { ".id": id } = await client.create("ip/route", dst);
    try {
      const snapshot = await client.get<RouterOSRecord>("ip/route");
      await client.update("ip/route", id, { "pref-src": "172.30.16.2" });

      const plan = computeRestorePlan("ip/route", snapshot, await client.get("ip/route"));
      await applyRestorePlan(plan, client);

      expect((await find("ip/route", dst))?.["pref-src"] ?? "").toBe("");
      const after = computeRestorePlan("ip/route", snapshot, await client.get("ip/route"));
      expect(after.toUpdate).toEqual([]);
    } finally {
      await client.remove("ip/route", id);
    }
  });

  // Leaves first, so nothing still references the record being removed.
  it.each([...FIXTURES].reverse())("%s: a removed record is re-created", async (path, data) => {
    const snapshot = await client.get<RouterOSRecord>(path);
    const record = (await find(path, data))!;
    await client.remove(path, record[".id"]);

    await applyRestorePlan(computeRestorePlan(path, snapshot, await client.get(path)), client);

    expect(await find(path, data)).toBeDefined();
  });

  it.each(SINGLETONS)("%s: a singleton is written back whole", async (path) => {
    const current = await client.get<RouterOSRecord>(path);
    // Any differing value makes the plan write the snapshot record back whole.
    const [field] = Object.keys(current[0]!);
    const plan = computeRestorePlan(path, current, [
      { ...current[0]!, [field!]: "zz-itest-changed" },
    ]);
    expect(plan.toSet).toBeDefined();
    await applyRestorePlan(plan, client);
  });
});
