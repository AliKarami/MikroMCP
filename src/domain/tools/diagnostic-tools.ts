import { z } from "zod";
import type { ToolDefinition, ToolContext, ToolResult } from "./tool-definition.js";
import { limit, offset, routerId } from "./schema-fields.js";
import { toolError } from "./tool-definition.js";
import { createLogger } from "../../observability/logger.js";
import { buildRouterOsCommand, isRouterOsCommandString } from "../../adapter/routeros-command.js";
import { parseRecord } from "../../adapter/response-parser.js";

import { paginate } from "./pagination.js";

const log = createLogger("diagnostic-tools");
const routerOsCommandString = z
  .string()
  .refine(isRouterOsCommandString, "Must not contain control characters");

// Command results are parsed like REST records (numbers, booleans); `.section` and
// other dot-prefixed bookkeeping fields are dropped.
function commandFields(record: Record<string, string>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(parseRecord(record))
      .filter(([key]) => !key.startsWith("."))
      .map(([key, value]) => [
        key.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase()),
        value,
      ]),
  );
}

// ---------------------------------------------------------------------------
// ping
// ---------------------------------------------------------------------------

const pingInputSchema = z
  .object({
    routerId,
    address: routerOsCommandString.describe("Target IP address or hostname to ping"),
    count: z
      .number()
      .int()
      .min(1)
      .max(20)
      .default(4)
      .describe("Number of ICMP echo requests (1–20)"),
    size: z
      .number()
      .int()
      .min(14)
      .max(65535)
      .default(56)
      .describe("Packet size in bytes (14–65535)"),
    routingTable: routerOsCommandString.optional().describe("Routing table to use for the ping"),
  })
  .strict();

const pingTool: ToolDefinition = {
  name: "ping",
  title: "Ping",
  description:
    "Send ICMP echo requests from the router to a target address. Returns per-packet RTT and summary statistics. 100% packet loss is a valid result, not an error.",
  inputSchema: pingInputSchema,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  async handler(params: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    const parsed = pingInputSchema.parse(params);

    log.info({ routerId: context.routerId, address: parsed.address }, "Pinging");

    try {
      // RouterOS 7.x REST API for /tool/ping requires internal permissions that cannot
      // be granted via user policy. Use SSH instead, matching run_command behavior.
      const parameters: Record<string, string | number> = {
        address: parsed.address,
        count: parsed.count,
        size: parsed.size,
      };
      if (parsed.routingTable !== undefined) parameters["routing-table"] = parsed.routingTable;

      const output = await context.sshClient.execute(
        buildRouterOsCommand("/tool ping", parameters),
      );

      // Summary line: "sent=N received=N packet-loss=X% min-rtt=Xms avg-rtt=Xms max-rtt=Xms"
      const s = output.match(/sent=(\d+)/)?.[1] ?? String(parsed.count);
      const r = output.match(/received=(\d+)/)?.[1] ?? "0";
      const loss = output.match(/packet-loss=(\S+)/)?.[1] ?? "100%";
      const minRtt = output.match(/min-rtt=(\S+)/)?.[1] ?? null;
      const avgRtt = output.match(/avg-rtt=(\S+)/)?.[1] ?? "?";
      const maxRtt = output.match(/max-rtt=(\S+)/)?.[1] ?? null;

      return {
        content: `Ping ${parsed.address} from ${context.routerId}: sent=${s} received=${r} loss=${loss} min=${minRtt ?? "?"} avg=${avgRtt} max=${maxRtt ?? "?"}`,
        structuredContent: {
          routerId: context.routerId,
          address: parsed.address,
          sent: Number(s),
          received: Number(r),
          packetLoss: loss,
          minRtt,
          avgRtt,
          maxRtt,
          raw: output,
        },
      };
    } catch (err) {
      throw toolError(err, context, "ping");
    }
  },
};

// ---------------------------------------------------------------------------
// traceroute
// ---------------------------------------------------------------------------

const tracerouteInputSchema = z
  .object({
    routerId,
    address: routerOsCommandString.describe("Target IP address or hostname to trace"),
    count: z.number().int().min(1).max(5).default(3).describe("Probes per hop (1–5)"),
    maxHops: z.number().int().min(1).max(30).default(15).describe("Maximum number of hops (1–30)"),
  })
  .strict();

// RouterOS closes a REST session after 60 s; wait past that so its own error arrives.
const TRACEROUTE_TIMEOUT_MS = 65_000;

interface TracerouteHop {
  hop: number;
  address: string | null;
  [field: string]: unknown;
}

const tracerouteTool: ToolDefinition = {
  name: "traceroute",
  title: "Traceroute",
  description:
    "Trace the network path from the router to a target address. Returns an ordered hop list with RTT per hop. Timeouts and partial results are valid responses. Not auto-retried.",
  inputSchema: tracerouteInputSchema,
  // A run can take up to RouterOS's 60 s REST limit; a silent retry would multiply
  // the wait, so opt out of auto-retry.
  retryable: false,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  async handler(params: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    const parsed = tracerouteInputSchema.parse(params);

    log.info({ routerId: context.routerId, address: parsed.address }, "Tracerouting");

    try {
      const records = await context.routerClient.executeFinal(
        "tool/traceroute",
        {
          address: parsed.address,
          count: String(parsed.count),
          "max-hops": String(parsed.maxHops),
        },
        { timeoutMs: TRACEROUTE_TIMEOUT_MS },
      );

      const hops = records.map(
        (record, i): TracerouteHop => ({
          ...commandFields(record),
          hop: i + 1,
          address: record.address || null,
        }),
      );

      const lines = [`Traceroute to ${parsed.address} from ${context.routerId}:`];
      for (const h of hops) {
        const last = typeof h.last === "number" ? `${h.last}ms` : String(h.last ?? "?");
        const loss = typeof h.loss === "number" ? `${h.loss}%` : "?";
        const status = typeof h.status === "string" && h.status !== "" ? `  ${h.status}` : "";
        lines.push(`  ${h.hop}  ${h.address ?? "???"}  ${last}  loss=${loss}${status}`);
      }
      const routerError = hops.find((h) => typeof h.error === "string" && h.error !== "")?.error;
      if (routerError !== undefined) {
        lines.push(`  RouterOS: ${routerError} — ${parsed.address} was not reached`);
      }

      return {
        content: lines.join("\n"),
        structuredContent: {
          routerId: context.routerId,
          address: parsed.address,
          hops,
        },
      };
    } catch (err) {
      throw toolError(err, context, "traceroute");
    }
  },
};

// ---------------------------------------------------------------------------
// torch
// ---------------------------------------------------------------------------

const torchInputSchema = z
  .object({
    routerId,
    interface: routerOsCommandString.describe("Interface name to monitor (e.g. ether1, bridge1)"),
    duration: z
      .number()
      .int()
      .min(1)
      .max(30)
      .default(5)
      .describe("Capture duration in seconds (1–30)"),
    srcAddress: routerOsCommandString.optional().describe("Filter by source IP address"),
    dstAddress: routerOsCommandString.optional().describe("Filter by destination IP address"),
  })
  .strict();

const TORCH_TIMEOUT_MARGIN_S = 5;
const BPS_UNITS = ["bps", "kbps", "Mbps", "Gbps"];

export function formatBps(bps: number): string {
  let value = bps;
  let unit = 0;
  // Compare after rounding so 999950 bps reads 1Mbps, not 1000kbps.
  while (unit < BPS_UNITS.length - 1 && Number(value.toFixed(1)) >= 1000) {
    value /= 1000;
    unit++;
  }
  return `${Number(value.toFixed(1))}${BPS_UNITS[unit]}`;
}

/** Flows printed in torch's text, busiest first; the rest are counted. */
const TORCH_TEXT_FLOWS = 20;

function torchEndpoint(address: unknown, port: unknown): string {
  if (!address) return "*";
  if (!port) return String(address);
  return String(address).includes(":") ? `[${address}]:${port}` : `${address}:${port}`;
}

const torchTool: ToolDefinition = {
  name: "torch",
  title: "Torch",
  description:
    "Capture a real-time traffic snapshot on a router interface. RouterOS runs the capture for `duration` seconds; the tool returns the flows of the final update with their TX/RX rates in bits per second and packets per second. Not auto-retried.",
  inputSchema: torchInputSchema,
  // Each run captures for `duration` seconds; a silent retry would repeat the
  // capture, so opt out of auto-retry.
  retryable: false,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  async handler(params: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    const parsed = torchInputSchema.parse(params);

    log.info({ routerId: context.routerId, interface: parsed.interface }, "Running torch");

    try {
      const data: Record<string, string> = {
        interface: parsed.interface,
        duration: `${parsed.duration}s`,
      };
      if (parsed.srcAddress !== undefined) data["src-address"] = parsed.srcAddress;
      if (parsed.dstAddress !== undefined) data["dst-address"] = parsed.dstAddress;

      const records = await context.routerClient.executeFinal("tool/torch", data, {
        timeoutMs: (parsed.duration + TORCH_TIMEOUT_MARGIN_S) * 1000,
      });
      const flows = records.map(commandFields);

      const lines = [
        `Torch on ${parsed.interface} (${parsed.duration}s) from ${context.routerId}: ${flows.length} flows`,
      ];
      const busiest = [...flows].sort(
        (a, b) => Number(b.tx ?? 0) + Number(b.rx ?? 0) - (Number(a.tx ?? 0) + Number(a.rx ?? 0)),
      );
      for (const flow of busiest.slice(0, TORCH_TEXT_FLOWS)) {
        lines.push(
          `  ${flow.ipProtocol || flow.macProtocol || "?"}  ${torchEndpoint(flow.srcAddress, flow.srcPort)} → ${torchEndpoint(flow.dstAddress, flow.dstPort)}  tx=${formatBps(Number(flow.tx ?? 0))}  rx=${formatBps(Number(flow.rx ?? 0))}`,
        );
      }

      if (busiest.length > TORCH_TEXT_FLOWS) {
        lines.push(
          `  …and ${busiest.length - TORCH_TEXT_FLOWS} more flows with less traffic; filter by srcAddress or dstAddress to see them.`,
        );
      }

      return {
        content: lines.join("\n"),
        structuredContent: {
          routerId: context.routerId,
          interface: parsed.interface,
          duration: parsed.duration,
          flows,
        },
      };
    } catch (err) {
      throw toolError(err, context, "torch");
    }
  },
};

// ---------------------------------------------------------------------------
// get_log
// ---------------------------------------------------------------------------

const getLogInputSchema = z
  .object({
    routerId,
    limit,
    offset,
    topics: z
      .array(z.string())
      .optional()
      .describe(
        'Filter entries whose topics field contains any of these strings (e.g. ["firewall", "dhcp"])',
      ),
    prefix: z.string().optional().describe("Substring to match against the log message"),
    sinceMinutes: z
      .number()
      .int()
      .min(1)
      .max(1440)
      .optional()
      .describe(
        "Only return entries from the last N minutes (1–1440), measured against the router's clock",
      ),
  })
  .strict();

const MONTHS: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};

// Log timestamps are the router's local wall-clock time. Everything here works
// in that same wall-clock frame (constructed via the local Date constructor and
// only ever compared against other values built the same way), so the host's own
// timezone cancels out — provided `now` is also the router's wall-clock time.
function parseRouterOsTimestamp(ts: string, now: Date): Date | null {
  // RouterOS renders older entries with a full date (e.g. "2026-07-03 04:28:47")
  // once they fall outside today; without this branch such entries are treated as
  // unparseable and kept regardless of sinceMinutes.
  const isoDateTime = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(ts);
  if (isoDateTime) {
    return new Date(
      parseInt(isoDateTime[1], 10),
      parseInt(isoDateTime[2], 10) - 1,
      parseInt(isoDateTime[3], 10),
      parseInt(isoDateTime[4], 10),
      parseInt(isoDateTime[5], 10),
      parseInt(isoDateTime[6], 10),
    );
  }

  const timeOnly = /^(\d{2}):(\d{2}):(\d{2})$/.exec(ts);
  if (timeOnly) {
    const d = new Date(now);
    d.setHours(parseInt(timeOnly[1], 10), parseInt(timeOnly[2], 10), parseInt(timeOnly[3], 10), 0);
    if (d > now) d.setDate(d.getDate() - 1);
    return d;
  }

  const monthDay = /^([a-z]{3})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})$/i.exec(ts);
  if (monthDay) {
    const month = MONTHS[monthDay[1].toLowerCase()];
    if (month === undefined) return null;
    const d = new Date(
      now.getFullYear(),
      month,
      parseInt(monthDay[2], 10),
      parseInt(monthDay[3], 10),
      parseInt(monthDay[4], 10),
      parseInt(monthDay[5], 10),
    );
    if (d > now) d.setFullYear(d.getFullYear() - 1);
    return d;
  }

  return null;
}

// Parse the router's own clock (system/clock `date` + `time`) into a wall-clock
// Date used as the reference "now" for time-window filtering. Returns null when
// either field is missing or in an unrecognised format so the caller can fall
// back to the host clock. RouterOS reports `date` as either "2026-07-11" or the
// legacy "jul/11/2026" form.
function parseRouterClock(dateStr: string | undefined, timeStr: string | undefined): Date | null {
  if (!dateStr || !timeStr) return null;
  const time = /^(\d{2}):(\d{2}):(\d{2})$/.exec(timeStr);
  if (!time) return null;
  const hh = parseInt(time[1], 10);
  const mm = parseInt(time[2], 10);
  const ss = parseInt(time[3], 10);

  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (iso) {
    return new Date(
      parseInt(iso[1], 10),
      parseInt(iso[2], 10) - 1,
      parseInt(iso[3], 10),
      hh,
      mm,
      ss,
    );
  }

  const named = /^([a-z]{3})\/(\d{2})\/(\d{4})$/i.exec(dateStr);
  if (named) {
    const month = MONTHS[named[1].toLowerCase()];
    if (month === undefined) return null;
    return new Date(parseInt(named[3], 10), month, parseInt(named[2], 10), hh, mm, ss);
  }

  return null;
}

const getLogTool: ToolDefinition = {
  name: "get_log",
  title: "Get Log",
  description:
    "Read and filter the system log from a MikroTik router. Supports filtering by topic, message prefix, and a time window (last N minutes) measured against the router's own clock. Entries with unparseable timestamps are included conservatively.",
  inputSchema: getLogInputSchema,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  async handler(params: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    const parsed = getLogInputSchema.parse(params);

    log.info(
      { routerId: context.routerId, topics: parsed.topics, sinceMinutes: parsed.sinceMinutes },
      "Getting log",
    );

    try {
      const allEntries = await context.routerClient.get<Record<string, string>>("log");

      // Log timestamps are the router's local wall-clock time, so the window must
      // be measured against the router's clock — not the host's, which may sit in
      // a different timezone. Fetch it only when a window is actually requested,
      // and fall back to the host clock if it can't be read or parsed.
      let now = new Date();
      if (parsed.sinceMinutes !== undefined) {
        try {
          const clockResult =
            await context.routerClient.get<Record<string, string>>("system/clock");
          const clock = Array.isArray(clockResult) ? clockResult[0] : clockResult;
          const routerNow = parseRouterClock(clock?.date, clock?.time);
          if (routerNow !== null) now = routerNow;
          else
            log.warn({ routerId: context.routerId }, "Unparseable router clock; using host clock");
        } catch {
          log.warn({ routerId: context.routerId }, "Router clock unavailable; using host clock");
        }
      }

      const cutoff =
        parsed.sinceMinutes !== undefined
          ? new Date(now.getTime() - parsed.sinceMinutes * 60_000)
          : null;

      let filtered = allEntries.map((e) => e as Record<string, string>);

      if (parsed.topics && parsed.topics.length > 0) {
        filtered = filtered.filter((e) => {
          const entryTopics = e.topics ?? "";
          return parsed.topics!.some((t) => entryTopics.includes(t));
        });
      }

      if (parsed.prefix) {
        const lower = parsed.prefix.toLowerCase();
        filtered = filtered.filter((e) => (e.message ?? "").toLowerCase().includes(lower));
      }

      if (cutoff !== null) {
        filtered = filtered.filter((e) => {
          const ts = e.time ?? "";
          const parsedTs = parseRouterOsTimestamp(ts, now);
          if (parsedTs === null) return true;
          return parsedTs >= cutoff!;
        });
      }

      const { items: paginated, total } = paginate(filtered, parsed.offset, parsed.limit);

      const lines = [
        `Log on ${context.routerId}: ${total} matching entries, showing ${paginated.length} (offset ${parsed.offset})`,
      ];
      for (const entry of paginated) {
        lines.push(`  [${entry.time ?? "?"}] [${entry.topics ?? "?"}] ${entry.message ?? ""}`);
      }

      return {
        content: lines.join("\n"),
        structuredContent: {
          routerId: context.routerId,
          entries: paginated,
          total,
          hasMore: parsed.offset + parsed.limit < total,
          offset: parsed.offset,
          limit: parsed.limit,
        },
      };
    } catch (err) {
      throw toolError(err, context, "get_log");
    }
  },
};

export const diagnosticTools: ToolDefinition[] = [pingTool, tracerouteTool, torchTool, getLogTool];
