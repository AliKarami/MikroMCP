// ---------------------------------------------------------------------------
// MikroMCP - SwOS / SwOS Lite tools
//
// These tools run only against devices configured with `deviceType: "swos"`
// (MikroTik switch firmware — SwOS or SwOS Lite). They speak the ".b" HTTP API
// reverse-engineered from the web UI — see src/adapter/swos-protocol.ts.
// ---------------------------------------------------------------------------

import { z } from "zod";
import type { ToolDefinition, ToolContext, ToolResult } from "./tool-definition.js";
import { routerId } from "./schema-fields.js";
import { toolError } from "./tool-definition.js";
import { createLogger } from "../../observability/logger.js";
import { MikroMCPError, ErrorCategory } from "../errors/error-types.js";
import {
  SWOS_ENDPOINTS,
  SWOS_SCHEMA,
  decodeEndpoint,
  dumpBlob,
  encodeLike,
  fieldFor,
  firmwareSupport,
  isWireHex,
  Kind,
  presentableBlob,
  SECRET_ENDPOINTS,
  unmappedWireKeys,
  type DecodedBlob,
  type Field,
  type FirmwareSupport,
} from "../../adapter/swos-protocol.js";
import type { SwosClient } from "../../adapter/swos-client.js";
import { HttpError } from "../../adapter/rest-client.js";

const log = createLogger("swos-tools");

const endpointEnum = z.enum(SWOS_ENDPOINTS as [string, ...string[]]);

/** Cap on human-readable tool text; structuredContent is never truncated. */
const MAX_CONTENT_CHARS = 8_000;

export function requireSwosClient(context: ToolContext): SwosClient {
  if (!context.swosClient) {
    throw new MikroMCPError({
      category: ErrorCategory.VALIDATION,
      code: "PLATFORM_MISMATCH",
      message: `Router "${context.routerId}" is not configured as a SwOS switch (deviceType: "swos").`,
      recoverability: {
        retryable: false,
        suggestedAction:
          'Set deviceType: "swos" for this device in routers.yaml, or target a switch.',
      },
    });
  }
  return context.swosClient;
}

/**
 * Identify the firmware behind a write. Never fails the call: an unreadable
 * `sys.b` makes the write *unverified*, not impossible.
 */
export async function readFirmwareSupport(client: SwosClient): Promise<FirmwareSupport> {
  try {
    const sys = (await client.get("sys.b")) as Record<string, unknown>;
    return firmwareSupport(sys.model, sys.version);
  } catch (err) {
    log.warn({ err }, "Could not read sys.b for the firmware compatibility check");
    return {
      verified: false,
      note: `Firmware could not be read (${err instanceof Error ? err.message : String(err)}); compatibility unknown.`,
    };
  }
}

// ---------------------------------------------------------------------------
// list_swos_endpoints
// ---------------------------------------------------------------------------

const listEndpointsSchema = z
  .object({
    routerId,
  })
  .strict();

const listSwosEndpointsTool: ToolDefinition = {
  name: "list_swos_endpoints",
  title: "List SwOS Endpoints",
  description:
    "List the SwOS/SwOS Lite '.b' API endpoints supported by this server, with the decoded field names per endpoint. Read-only schema introspection — no device call.",
  inputSchema: listEndpointsSchema,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  platform: "swos",
  async handler(params: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    listEndpointsSchema.parse(params);
    const endpoints = SWOS_ENDPOINTS.map((ep) => ({
      endpoint: ep,
      fields: SWOS_SCHEMA[ep].fields.map((f) => f.name),
      notes: Object.fromEntries(
        SWOS_SCHEMA[ep].fields.flatMap((f) => (f.note ? [[f.name, f.note]] : [])),
      ) as Record<string, string>,
    }));
    const content = endpoints
      .map((e) => {
        const notes = Object.entries(e.notes).map(([name, note]) => `\n    ${name}: ${note}`);
        return (
          `${e.endpoint}\n  fields: ${e.fields.length > 0 ? e.fields.join(", ") : "(decoded generically per port)"}` +
          (notes.length > 0 ? `\n  notes:${notes.join("")}` : "")
        );
      })
      .join("\n");
    return {
      content: `SwOS endpoints:\n${content}`,
      structuredContent: { routerId: context.routerId, endpoints },
    };
  },
};

// ---------------------------------------------------------------------------
// get_swos_status
// ---------------------------------------------------------------------------

const STATUS_ENDPOINTS = ["link.b", "sys.b", "poe.b", "sfp.b"] as const;

const getStatusSchema = z
  .object({
    routerId,
    include: z
      .array(z.enum(STATUS_ENDPOINTS))
      .default([...STATUS_ENDPOINTS])
      .describe("Which status endpoints to fetch"),
  })
  .strict();

/** A section that failed to fetch, carrying the reason instead of decoded data. */
interface SectionError {
  _error: string;
}

function sectionOf(
  sections: Record<string, unknown>,
  endpoint: string,
): Record<string, unknown> | undefined {
  const section = sections[endpoint] as Record<string, unknown> | undefined;
  return section && !("_error" in section) ? section : undefined;
}

/**
 * Status sections a model may simply not have: a switch without PoE answers
 * `poe.b` with a 303 to /index.html, one without cages does the same for
 * `sfp.b`. The same answer on `sys.b` or `link.b` means a wrong host, not a
 * missing feature, so it stays a failure.
 */
const OPTIONAL_SECTIONS: ReadonlySet<string> = new Set(["poe.b", "sfp.b"]);

function isNotServed(endpoint: string, err: unknown): boolean {
  return (
    OPTIONAL_SECTIONS.has(endpoint) &&
    err instanceof HttpError &&
    (err.statusCode === 303 || err.statusCode === 404)
  );
}

/** Seconds as "3d 4h 5m 6s", leaving out the leading units that are zero. */
export function formatUptime(seconds: number): string {
  let rest = Math.floor(seconds);
  const parts: string[] = [];
  for (const [unit, size] of [
    ["d", 86_400],
    ["h", 3_600],
    ["m", 60],
  ] as const) {
    const n = Math.floor(rest / size);
    rest -= n * size;
    if (n > 0 || parts.length > 0) parts.push(`${n}${unit}`);
  }
  parts.push(`${rest}s`);
  return parts.join(" ");
}

function formatStatus(sections: Record<string, unknown>, notServed: string[]): string {
  const lines: string[] = [];
  const sys = sectionOf(sections, "sys.b");
  if (sys) {
    const firmware = firmwareSupport(sys.model, sys.version);
    lines.push("Switch:");
    if (sys.identity) lines.push(`  Identity: ${sys.identity}`);
    if (sys.model) lines.push(`  Model: ${sys.model}`);
    if (sys.version) {
      lines.push(
        `  Firmware: ${sys.version}${firmware.verified ? " (schema verified)" : " (schema not verified for this firmware — see the note on writes)"}`,
      );
    }
    if (sys.serial) lines.push(`  Serial: ${sys.serial}`);
    if (typeof sys.uptime === "number") lines.push(`  Uptime: ${formatUptime(sys.uptime)}`);
    if (sys.ip) lines.push(`  IP: ${sys.ip}`);
    if (sys.mac) lines.push(`  MAC: ${sys.mac}`);
    // A board or PHY sensor the model lacks reads 0 (a CSS318 has none).
    const sensor = (t: unknown) => (t === 0 ? undefined : t);
    const temps = [
      ["CPU", sys.cpu_temp],
      ["board 1", sensor(sys.board_temp_1)],
      ["board 2", sensor(sys.board_temp_2)],
      ["PHY", sensor(sys.phy_temp)],
    ].filter(([, t]) => typeof t === "number");
    if (temps.length > 0) {
      lines.push(
        `  Temperature: ${temps.map(([label, t]) => `${String(label)} ${String(t)}°C`).join(", ")}`,
      );
    }
    const fans = [sys.fan_1, sys.fan_2, sys.fan_3, sys.fan_4].filter(
      (f) => typeof f === "number" && f > 0,
    );
    if (fans.length > 0) lines.push(`  Fans: ${fans.map((f) => `${String(f)} RPM`).join(", ")}`);
  }

  const link = sectionOf(sections, "link.b");
  if (link) {
    const names = link.name as unknown[] | undefined;
    const speeds = link.speed as unknown[] | undefined;
    const links = link.link as unknown[] | undefined;
    const dups = link.duplex as unknown[] | undefined;
    const autoNeg = link.auto_neg as unknown[] | undefined;
    const forcedSpeed = link.manual_speed as unknown[] | undefined;
    const forcedDuplex = link.manual_duplex as unknown[] | undefined;
    const count = Math.max(names?.length ?? 0, speeds?.length ?? 0, links?.length ?? 0);
    lines.push("Ports:");
    for (let i = 0; i < count; i++) {
      const name = names?.[i] ?? `port${i + 1}`;
      const speed = speeds?.[i] ?? "?";
      const linkState = links?.[i] ? "up" : "down";
      const dup = dups?.[i] === undefined ? "?" : dups[i] ? "full" : "half";
      const forced =
        autoNeg?.[i] === false
          ? ` [forced ${String(forcedSpeed?.[i] ?? "?")} ${forcedDuplex?.[i] === false ? "half" : "full"}]`
          : "";
      // A port without link reports a stale or out-of-range speed code; leave it out.
      const negotiated = links?.[i] ? ` (${String(speed)} ${dup})` : "";
      lines.push(`  ${String(name)}: ${linkState}${negotiated}${forced}`);
    }
  }

  const poe = sectionOf(sections, "poe.b");
  if (poe) {
    const out = poe.out as unknown[] | undefined;
    const state = poe.state as unknown[] | undefined;
    const power = poe.power as unknown[] | undefined;
    const count = Math.max(out?.length ?? 0, state?.length ?? 0);
    lines.push("PoE:");
    for (let i = 0; i < count; i++) {
      const mode = out?.[i] ?? "?";
      const st = state?.[i] ?? "?";
      const pw = power?.[i] !== undefined ? `${String(power[i])}W` : "";
      lines.push(`  port${i + 1}: ${String(mode)} / ${String(st)} ${pw}`.trimEnd());
    }
  }

  const sfp = sectionOf(sections, "sfp.b");
  if (sfp) {
    const cages = Math.max(
      ...["vendor", "part_number", "serial", "temperature"].map(
        (key) => (sfp[key] as unknown[] | undefined)?.length ?? 0,
      ),
    );
    if (cages > 0) {
      const modules: string[] = [];
      for (let i = 0; i < cages; i++) {
        const vendor = (sfp.vendor as unknown[] | undefined)?.[i];
        const part = (sfp.part_number as unknown[] | undefined)?.[i];
        if (!vendor && !part) continue;
        const serial = (sfp.serial as unknown[] | undefined)?.[i];
        // -128 = the module has no DOM data, not a temperature.
        const reading = (sfp.temperature as unknown[] | undefined)?.[i];
        const temp = reading === -128 ? undefined : reading;
        modules.push(
          `  sfp${i + 1}: ${String(vendor ?? "?")} ${String(part ?? "?")}` +
            `${serial ? ` sn=${String(serial)}` : ""}${temp !== undefined ? ` ${String(temp)}°C` : ""}`,
        );
      }
      lines.push(modules.length > 0 ? "SFP modules:" : "SFP modules: none", ...modules);
    }
  }

  const failed = Object.entries(sections)
    .filter(([, v]) => v && typeof v === "object" && "_error" in (v as object))
    .map(([ep, v]) => `  ${ep}: ${(v as SectionError)._error}`);
  if (failed.length > 0) lines.push("Sections that failed to load:", ...failed);
  if (notServed.length > 0) lines.push(`Not served by this switch: ${notServed.join(", ")}`);

  return lines.length > 0 ? lines.join("\n") : "No status retrieved.";
}

const getSwosStatusTool: ToolDefinition = {
  name: "get_swos_status",
  title: "Get SwOS Status",
  description:
    "Retrieve status from a MikroTik SwOS switch (SwOS or SwOS Lite): identity, model, firmware, uptime, per-port link state/speed/duplex, PoE mode/state/power, and SFP modules.",
  inputSchema: getStatusSchema,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  platform: "swos",
  async handler(params: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    const parsed = getStatusSchema.parse(params);
    const client = requireSwosClient(context);
    const sections: Record<string, unknown> = {};
    const notServed: string[] = [];
    for (const ep of parsed.include) {
      try {
        sections[ep] = await client.get(ep);
      } catch (err) {
        if (isNotServed(ep, err)) {
          notServed.push(ep);
          continue;
        }
        log.warn({ ep, err }, "SwOS status section failed, skipping");
        sections[ep] = { _error: err instanceof Error ? err.message : String(err) };
      }
    }
    const sys = sectionOf(sections, "sys.b");
    return {
      content: formatStatus(sections, notServed),
      structuredContent: {
        routerId: context.routerId,
        sections,
        ...(notServed.length > 0 ? { notServed } : {}),
        ...(sys ? { compatibility: firmwareSupport(sys.model, sys.version) } : {}),
      },
    };
  },
};

// ---------------------------------------------------------------------------
// get_swos_endpoint
// ---------------------------------------------------------------------------

const getEndpointSchema = z
  .object({
    routerId,
    endpoint: endpointEnum.describe("'.b' endpoint to fetch (see list_swos_endpoints)"),
  })
  .strict();

/**
 * The switch's port count, from link.b: full SwOS states it (`prt`), SwOS Lite
 * reveals it through its per-port arrays. Undefined when link.b cannot be read;
 * the decoder then falls back to the width it can infer from the blob itself.
 */
async function readPortCount(client: SwosClient): Promise<number | undefined> {
  try {
    const link = (await client.get("link.b")) as Record<string, unknown>;
    if (typeof link.port_count === "number") return link.port_count;
    return Array.isArray(link.link) ? link.link.length : undefined;
  } catch (err) {
    log.warn({ err }, "Could not read link.b for the port count");
    return undefined;
  }
}

/** Fields that hold a credential; shown as a placeholder wherever a decode is printed. */
const SECRET_FIELDS: ReadonlySet<string> = new Set(["community"]);
const REDACTED = "<redacted>";

/** A decoded blob with its credential fields replaced (snmp.b's community). */
function redactSecrets(endpoint: string, decoded: unknown): unknown {
  if (!SECRET_ENDPOINTS.has(endpoint) || !decoded || typeof decoded !== "object") return decoded;
  const out: Record<string, unknown> = { ...(decoded as Record<string, unknown>) };
  for (const key of SECRET_FIELDS) if (key in out) out[key] = REDACTED;
  // The raw remainder may still hold the wire key of a field the schema lacks.
  if (out._raw && typeof out._raw === "object") {
    out._raw = Object.fromEntries(
      Object.entries(out._raw as Record<string, unknown>).map(([k, v]) => [
        k,
        k === "com" ? REDACTED : v,
      ]),
    );
  }
  return out;
}

/** Endpoints whose bitmasks the blob itself cannot size: record lists and sys.b. */
function needsPortCount(endpoint: string): boolean {
  return endpoint === "sys.b" || SWOS_SCHEMA[endpoint]?.isArray === true;
}

const getSwosEndpointTool: ToolDefinition = {
  name: "get_swos_endpoint",
  title: "Get SwOS Endpoint",
  description:
    "Fetch and decode a single SwOS '.b' endpoint (link.b, sys.b, poe.b, lacp.b, rstp.b, snmp.b, fwd.b, vlan.b, stats.b, sfp.b, host.b, acl.b, ...) as structured data. Unknown keys are preserved under '_raw'.",
  inputSchema: getEndpointSchema,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  platform: "swos",
  async handler(params: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    const parsed = getEndpointSchema.parse(params);
    const client = requireSwosClient(context);
    try {
      const portCount = needsPortCount(parsed.endpoint) ? await readPortCount(client) : undefined;
      const decoded = redactSecrets(parsed.endpoint, await client.get(parsed.endpoint, portCount));
      const rendered = JSON.stringify(decoded, null, 2);
      // Structured content always carries the full decode; only the human-readable
      // text is capped, so a wide endpoint (stats.b) can't flood the context.
      const content =
        rendered.length > MAX_CONTENT_CHARS
          ? `${rendered.slice(0, MAX_CONTENT_CHARS)}\n… truncated at ${MAX_CONTENT_CHARS} of ${rendered.length} chars.`
          : rendered;
      return {
        content,
        structuredContent: { routerId: context.routerId, endpoint: parsed.endpoint, data: decoded },
      };
    } catch (err) {
      throw toolError(err, context, "get_swos_endpoint");
    }
  },
};

// ---------------------------------------------------------------------------
// write_swos_blob
// ---------------------------------------------------------------------------

// Two kinds of endpoint are withheld as write targets:
//   * "!" prefixed — device-generated status tables (counters, learned MACs,
//     snooping groups); read-only on the firmware.
//   * record lists (vlan.b, host.b, acl.b) — a whole-blob field merge has no
//     meaning for a list of rows, and writing one would replace the table
//     rather than edit it.
//   * per-port counter tables (stats.b) — decoded generically, read-only.
const WRITABLE_ENDPOINTS = SWOS_ENDPOINTS.filter(
  (ep) => !ep.startsWith("!") && !SWOS_SCHEMA[ep].isArray && !SWOS_SCHEMA[ep].genericPerPort,
);

const writeBlobSchema = z
  .object({
    routerId,
    endpoint: z
      .enum(WRITABLE_ENDPOINTS as [string, ...string[]])
      .describe("'.b' endpoint to write"),
    fields: z
      .record(
        z.string(),
        z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.array(z.union([z.string(), z.number(), z.boolean()])),
        ]),
      )
      .describe(
        "Values to set, keyed by decoded field name (from list_swos_endpoints) or by a raw wire key already present in the blob — anything else is rejected. Option fields take the enum name (e.g. 'auto'); IP fields take a dotted quad (192.168.88.1) and MAC fields six hex pairs (64:d1:54:00:00:01); other text becomes a UTF-8 hex string; numbers and '0x...' strings are written as hex, padded to the width of the value they replace. A per-port field given a single value applies it to EVERY port.",
      ),
    dryRun: z
      .boolean()
      .default(true)
      .describe("Preview the resulting blob without writing to the switch."),
    includeManagement: z
      .boolean()
      .default(false)
      .describe(
        "Allow a real write to sys.b that changes how the switch is reached: the live address (ip), static_ip, addr_acq or an allow_from_* setting. Refused unless true, because it can cut the session that makes the write; a dry run previews it without.",
      ),
  })
  .strict();

/** sys.b fields that decide how, and from where, the switch is reached. */
const SYS_MANAGEMENT_FIELDS = new Set([
  "ip",
  "static_ip",
  "addr_acq",
  "allow_from_ip",
  "allow_from_mask",
  "allow_from_vlan",
  "allow_from_ports",
]);

const SYS_ALLOW_FROM_FIELDS = [
  "allow_from_vlan",
  "allow_from_ip",
  "allow_from_mask",
  "allow_from_ports",
];

/**
 * What a sys.b management change does not do, or may do to this session. The
 * stored address settings leave the live address alone (observed on SwOS Lite
 * 2.21), and an allow-from restriction stops answering everything it excludes,
 * the writing session included.
 */
function managementWarnings(names: Set<string>, after: Record<string, unknown>): string[] {
  const warnings: string[] = [];
  const stored = ["static_ip", "addr_acq"].filter((n) => names.has(n));
  if (stored.length > 0 && !names.has("ip")) {
    const differs =
      after.addr_acq === "static" && after.static_ip !== undefined && after.static_ip !== after.ip;
    warnings.push(
      `${stored.join(" and ")} ${stored.length > 1 ? "are" : "is"} stored configuration: the live address stays ${String(after.ip)}` +
        (differs ? `, while the stored static address is ${String(after.static_ip)}` : "") +
        ". On SwOS Lite 2.21 the live address did not follow; check it with get_swos_status after the write.",
    );
  }
  const restricted = SYS_ALLOW_FROM_FIELDS.filter((n) => names.has(n));
  if (restricted.length > 0) {
    const vlan = typeof after.allow_from_vlan === "number" ? after.allow_from_vlan : 0;
    warnings.push(
      `${restricted.join(", ")} restrict${restricted.length > 1 ? "" : "s"} where management is answered` +
        (vlan > 0 ? ` (VLAN ${vlan} only)` : "") +
        ": a session that does not match, this one included, loses access to the switch. Make sure this session reaches it that way first.",
    );
  }
  return warnings;
}

function isRouterTimeout(err: unknown): boolean {
  return err instanceof MikroMCPError && err.category === ErrorCategory.ROUTER_TIMEOUT;
}

/** The switch did not answer at all: the only read-back failure that means it moved away. */
function isSilentSwitch(err: unknown): boolean {
  return (
    err instanceof MikroMCPError &&
    (err.category === ErrorCategory.ROUTER_TIMEOUT ||
      err.category === ErrorCategory.ROUTER_UNREACHABLE)
  );
}

/**
 * After a write the switch did not answer, read the endpoint back through the
 * same client. A switch that still answers there either took the values
 * (`confirmed`) or did not (`mismatch`); one that does not answer may have
 * moved away from this client's address (`unreachable`). Any other read-back
 * failure (authentication, an HTTP error, an undecodable answer) says nothing
 * about where the switch is, so it is rethrown.
 */
async function readBackMatches(
  client: SwosClient,
  endpoint: string,
  wire: DecodedBlob,
  modified: [string, { from: unknown; to: unknown }][],
  targetKeys: Record<string, string>,
): Promise<"confirmed" | "mismatch" | "unreachable"> {
  let current: DecodedBlob;
  try {
    current = await client.readBlob(endpoint);
  } catch (err) {
    if (isSilentSwitch(err)) return "unreachable";
    throw err;
  }
  const same = modified.every(
    ([key]) => JSON.stringify(current[targetKeys[key]]) === JSON.stringify(wire[targetKeys[key]]),
  );
  return same ? "confirmed" : "mismatch";
}

/**
 * Resolve a field definition by decoded name or raw wire key. A raw key the
 * blob contains wins over a field of the same name: on full SwOS `ip` is the
 * static address's wire key, while the decoded field `ip` (the current
 * address) lives under `cip`.
 */
function resolveField(epKey: string, key: string, wire: DecodedBlob): Field | undefined {
  const ep = SWOS_SCHEMA[epKey];
  if (!ep) return undefined;
  const byWireKey = (field: Field) => Object.values(field.keys).includes(key);
  return (
    ep.fields.find((field) => Object.hasOwn(wire, key) && byWireKey(field)) ??
    ep.fields.find((field) => field.name === key) ??
    ep.fields.find(byWireKey)
  );
}

/**
 * The wire key this field uses on *this* device. A schema field carries one key
 * per firmware dialect (SwOS mnemonic vs SwOS Lite iNN), so pick the one the
 * blob actually contains rather than assuming a dialect.
 *
 * Returns undefined when neither key is in the blob: the field does not exist
 * on this model/firmware. Writing it anyway would inject a key the device never
 * sent — silently reporting success while changing nothing.
 */
function resolveWireKey(field: Field, wire: DecodedBlob): string | undefined {
  return Object.values(field.keys).find((key) => Object.hasOwn(wire, key));
}

function validationError(code: string, message: string, suggestedAction: string): MikroMCPError {
  return new MikroMCPError({
    category: ErrorCategory.VALIDATION,
    code,
    message,
    recoverability: { retryable: false, suggestedAction },
  });
}

/**
 * Convert a user-supplied value into the wire representation of a field,
 * matching the width of the value it replaces.
 */
function coerceValue(field: Field, value: unknown, existing: unknown): unknown {
  if (Array.isArray(value)) {
    const existingItems = Array.isArray(existing) ? existing : [];
    return value.map((v, i) => coerceScalar(field, v, existingItems[i]));
  }
  return coerceScalar(field, value, existing);
}

function coerceScalar(field: Field, value: unknown, existing: unknown): unknown {
  if (typeof value === "boolean") {
    // A BOOL field is one bitmask covering every port, so `true` would encode
    // as 0x0001 — enabling port 1 and clearing all the others. Refuse rather
    // than silently reconfigure nine ports the caller never mentioned.
    if (field.kind === Kind.BOOL) {
      throw validationError(
        "SWOS_FIELD_SHAPE_MISMATCH",
        `Field "${field.name}" is a per-port bitmask, not a single flag.`,
        "Pass the mask as a number — e.g. 1023 for all 10 ports, 0 for none.",
      );
    }
    return encodeLike(value ? 1 : 0, existing);
  }
  if (typeof value === "number") return encodeLike(value, existing);
  if (field.kind === Kind.OPTION) {
    const idx = (field.options ?? []).indexOf(String(value));
    if (idx < 0) {
      throw validationError(
        "SWOS_INVALID_OPTION",
        `Invalid option "${String(value)}" for field "${field.name}".`,
        `Use one of: ${(field.options ?? []).join(", ")}.`,
      );
    }
    return encodeLike(idx, existing);
  }
  const text = String(value);
  if (field.kind === Kind.IP) {
    // Dotted quad, stored as a little-endian 32-bit hex token (192.168.88.1 -> 0x0158a8c0).
    if (isWireHex(value)) return value;
    // Checked as text first: Number() reads "" as 0 and accepts "1e2" and "0x1", which
    // would write a different management address than the one asked for.
    const octets = /^\d{1,3}(\.\d{1,3}){3}$/.test(text) ? text.split(".").map(Number) : [];
    if (octets.length !== 4 || octets.some((o) => o > 255)) {
      throw validationError(
        "SWOS_INVALID_VALUE",
        `Field "${field.name}" takes an IPv4 address, not "${text}".`,
        "Pass a dotted quad such as 192.168.88.1.",
      );
    }
    return encodeLike(Buffer.from(octets.reverse()).readUInt32BE(0), existing);
  }
  if (field.kind === Kind.MAC) {
    // Colon- or dash-separated, stored as twelve lowercase hex characters.
    const digits = text.replace(/[:-]/g, "").toLowerCase();
    if (!/^[0-9a-f]{12}$/.test(digits)) {
      throw validationError(
        "SWOS_INVALID_VALUE",
        `Field "${field.name}" takes a MAC address, not "${text}".`,
        "Pass six hex pairs such as 64:d1:54:00:00:01.",
      );
    }
    return digits;
  }
  // Strings are either a verbatim hex token or text the firmware stores hex-encoded.
  return isWireHex(text) ? text : Buffer.from(text, "utf8").toString("hex");
}

/**
 * The replacement must have the same shape as the value it overwrites: a
 * per-port array of the same length, or a scalar where the wire holds a scalar.
 *
 * Rejecting the decoded array form (what `get_swos_endpoint` returns) prevents
 * a copy-paste round-trip from rewriting a bitmask as an array, and pinning the
 * length prevents a short array from silently truncating the port list of a
 * whole-blob write.
 */
function assertShapeMatches(perPort: boolean, key: string, next: unknown, existing: unknown): void {
  if (existing === undefined) return;

  if (Array.isArray(next) && Array.isArray(existing)) {
    if (next.length === existing.length) return;
    throw validationError(
      "SWOS_FIELD_SHAPE_MISMATCH",
      `Field "${key}" holds ${existing.length} value(s) on the wire, but ${next.length} were given.`,
      `Pass exactly ${existing.length} value(s), or a single value to apply to all of them.`,
    );
  }
  if (!Array.isArray(next) && !Array.isArray(existing)) return;
  if (!Array.isArray(next) && perPort) return; // scalar broadcast to all ports
  throw validationError(
    "SWOS_FIELD_SHAPE_MISMATCH",
    Array.isArray(next)
      ? `Field "${key}" is a single per-port bitmask on the wire, but an array was given.`
      : `Field "${key}" is a per-port array on the wire, but a single value was given.`,
    Array.isArray(next)
      ? "Pass the bitmask as one number (e.g. 1023 for all 10 ports)."
      : "Pass one value per port.",
  );
}

const writeSwosBlobTool: ToolDefinition = {
  name: "write_swos_blob",
  title: "Write SwOS Blob",
  description:
    "Mutate a SwOS '.b' endpoint on a MikroTik switch. The full endpoint blob is read, the given fields are merged in, and the entire blob is written back (the firmware only accepts whole-blob writes); untouched fields are re-sent byte-for-byte, and a field this firmware does not expose is refused rather than injected. dryRun defaults to true — preview first. Every result reports whether the schema has been verified against the switch's firmware. The pre-write blob is snapshotted, so the change can be undone with rollback_change. Returns no_change when the values already match. A real write to sys.b that changes how the switch is reached (ip, static_ip, addr_acq, allow_from_*) is refused unless includeManagement is true, since it can cut this session; static_ip and addr_acq are stored settings that do not move the live address (ip) by themselves, and the result warns about both.",
  inputSchema: writeBlobSchema,
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  platform: "swos",
  // The endpoint is an argument, so the snapshot path is too. The executor
  // captures the pre-write blob verbatim; rollback_change re-POSTs it.
  snapshotPaths: (params) => (params.endpoint ? [String(params.endpoint)] : []),
  async handler(params: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    const parsed = writeBlobSchema.parse(params);
    const client = requireSwosClient(context);
    try {
      // Read with the round-trip guarantee: the codec must re-encode this
      // device's blob byte-for-byte before we POST it back.
      const wire = (await client.readBlobForWrite(parsed.endpoint)) as DecodedBlob;

      const changes: Record<string, { from: unknown; to: unknown }> = {};
      const before: Record<string, unknown> = {};
      const targetKeys: Record<string, string> = {};
      const fieldNames: Record<string, string | undefined> = {};
      for (const [key, value] of Object.entries(parsed.fields)) {
        const field = resolveField(parsed.endpoint, key, wire);
        const targetKey = Object.hasOwn(wire, key)
          ? key
          : field
            ? resolveWireKey(field, wire)
            : undefined;
        if (targetKey === undefined || !Object.hasOwn(wire, targetKey)) {
          throw validationError(
            "SWOS_UNKNOWN_FIELD",
            field
              ? `Field "${key}" is not present in ${parsed.endpoint} on this device — its firmware does not expose it.`
              : `Unknown field "${key}" for endpoint ${parsed.endpoint}.`,
            `Read the endpoint first; only keys the device actually sent can be written: ${Object.keys(wire).join(", ")}.`,
          );
        }

        const existing = wire[targetKey];
        before[key] = existing;
        targetKeys[key] = targetKey;
        fieldNames[key] = field?.name;
        // Coerce against the dialect the device speaks: full SwOS and Lite use
        // different option lists for the same field (VLAN mode, speed).
        const wireField = field ? fieldFor(field, targetKey) : undefined;
        const next = wireField ? coerceValue(wireField, value, existing) : value;
        assertShapeMatches(wireField?.perPort ?? false, key, next, existing);

        if (wireField?.perPort && !Array.isArray(next) && Array.isArray(existing)) {
          wire[targetKey] = existing.map(() => next);
        } else {
          wire[targetKey] = next;
        }
        changes[key] =
          wireField && SECRET_FIELDS.has(wireField.name) && SECRET_ENDPOINTS.has(parsed.endpoint)
            ? { from: REDACTED, to: REDACTED }
            : { from: existing, to: wire[targetKey] };
      }

      const modified = Object.entries(changes).filter(([key, c]) =>
        c.from === REDACTED
          ? JSON.stringify(before[key]) !== JSON.stringify(wire[targetKeys[key]])
          : JSON.stringify(c.from) !== JSON.stringify(c.to),
      );
      if (modified.length === 0) {
        return {
          content: `No change: ${parsed.endpoint} on ${context.routerId} already has these values.`,
          structuredContent: {
            routerId: context.routerId,
            endpoint: parsed.endpoint,
            action: "no_change",
            changes,
          },
        };
      }

      const managementNames = new Set(
        parsed.endpoint === "sys.b"
          ? modified.flatMap(([key]) => {
              const name = fieldNames[key];
              return name && SYS_MANAGEMENT_FIELDS.has(name) ? [name] : [];
            })
          : [],
      );
      if (managementNames.size > 0 && !parsed.dryRun && !parsed.includeManagement) {
        throw validationError(
          "SWOS_MANAGEMENT_CHANGE_REFUSED",
          `This write changes how ${context.routerId} is reached (${[...managementNames].join(", ")}) and can cut the session that makes it.`,
          "Preview it with dryRun: true, make sure this session still reaches the switch afterwards, then retry with includeManagement: true.",
        );
      }
      let warnings: string[] = [];
      if (managementNames.size > 0) {
        let after: Record<string, unknown> = {};
        try {
          after = decodeEndpoint("sys.b", dumpBlob(wire)) as Record<string, unknown>;
        } catch (err) {
          log.warn({ err }, "Could not decode the sys.b result for the management warnings");
        }
        warnings = managementWarnings(managementNames, after);
      }
      const warningText = warnings.map((w) => `⚠️  ${w}`).join("\n");

      const diff = modified
        .map(([key, c]) => `  ${key}: ${JSON.stringify(c.from)} -> ${JSON.stringify(c.to)}`)
        .join("\n");
      const preview = presentableBlob(parsed.endpoint, dumpBlob(wire));

      // Compatibility is reported on every real write and every preview, so an
      // unverified firmware is stated before the change, not discovered after.
      const firmware = await readFirmwareSupport(client);
      const unmapped = unmappedWireKeys(parsed.endpoint, wire);
      const banner =
        `${firmware.verified ? "Firmware" : "⚠️  Firmware"}: ${firmware.note}` +
        (unmapped.length > 0
          ? `\n⚠️  ${unmapped.length} key(s) in ${parsed.endpoint} are not in the schema and are re-sent unchanged: ${unmapped.join(", ")}`
          : "");
      const compatibility = { ...firmware, unmappedKeys: unmapped };

      if (parsed.dryRun) {
        return {
          content:
            `DRY RUN — no write performed. ${modified.length} field(s) would change on ${parsed.endpoint}:\n${diff}\n\n` +
            (warnings.length > 0
              ? `${warningText}\nA real write of these fields needs includeManagement: true.\n\n`
              : "") +
            `${banner}\n\nResulting blob:\n${preview}`,
          structuredContent: {
            routerId: context.routerId,
            endpoint: parsed.endpoint,
            action: "dry_run",
            dryRun: true,
            changes,
            warnings,
            compatibility,
            blob: preview,
          },
        };
      }

      let response: string;
      try {
        response = await client.writeBlob(parsed.endpoint, wire);
      } catch (err) {
        if (managementNames.size === 0 || !isRouterTimeout(err)) throw err;
        // The switch may stop answering this client because the write moved
        // it, so a timeout here is the expected outcome, not a failed write.
        let landed: Awaited<ReturnType<typeof readBackMatches>>;
        try {
          landed = await readBackMatches(client, parsed.endpoint, wire, modified, targetKeys);
        } catch (readErr) {
          // The read-back failed for a reason that says nothing about the write:
          // keep the original timeout, which is still true, and log the other.
          log.warn({ err: readErr }, "Could not read sys.b back after a write that timed out");
          throw err;
        }
        if (landed === "mismatch") {
          throw new MikroMCPError({
            category: ErrorCategory.ROUTER_ERROR,
            code: "SWOS_WRITE_NOT_APPLIED",
            message: `The switch did not answer the ${parsed.endpoint} write, and reading it back shows the previous values: the write was not applied.`,
            details: { routerId: context.routerId, endpoint: parsed.endpoint },
            recoverability: {
              retryable: true,
              suggestedAction:
                "Nothing changed, so retrying the write is safe. If it keeps failing, check get_swos_status.",
            },
            cause: err,
          });
        }
        if (landed === "unreachable") {
          return {
            content:
              `Sent ${parsed.endpoint} to ${context.routerId}:\n${diff}\n` +
              `${warningText}\n` +
              "The switch did not answer. That is expected when a write changes how it is reached, so the write has probably landed, but it is not confirmed. " +
              "If the address changed, update the router's host in routers.yaml; then check with get_swos_status.\n" +
              "The pre-write blob was snapshotted — undo with rollback_change using this call's journal ID, once the switch answers again.",
            structuredContent: {
              routerId: context.routerId,
              endpoint: parsed.endpoint,
              action: "written_unverified",
              dryRun: false,
              changes,
              warnings,
              compatibility,
            },
          };
        }
        response = "(no answer; confirmed by reading the endpoint back)";
      }
      return {
        content:
          `Wrote ${parsed.endpoint} on ${context.routerId}:\n${diff}\n` +
          (warnings.length > 0 ? `${warningText}\n` : "") +
          `${banner}\n` +
          `Response: ${response || "(empty)"}\n` +
          "The pre-write blob was snapshotted — undo with rollback_change using this call's journal ID.",
        structuredContent: {
          routerId: context.routerId,
          endpoint: parsed.endpoint,
          action: "written",
          dryRun: false,
          changes,
          warnings,
          compatibility,
          response,
        },
      };
    } catch (err) {
      throw toolError(err, context, "write_swos_blob");
    }
  },
};

export const swosTools: ToolDefinition[] = [
  listSwosEndpointsTool,
  getSwosStatusTool,
  getSwosEndpointTool,
  writeSwosBlobTool,
];
