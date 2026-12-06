// ---------------------------------------------------------------------------
// MikroMCP - System information tools
// ---------------------------------------------------------------------------

import { z } from "zod";
import type { ToolDefinition, ToolContext, ToolResult } from "./tool-definition.js";
import { routerId } from "./schema-fields.js";
import { toolError } from "./tool-definition.js";
import { recordRouterVersion } from "../router-observations.js";
import { createLogger } from "../../observability/logger.js";

const log = createLogger("system-tools");

const SECTION_VALUES = [
  "resource",
  "identity",
  "license",
  "routerboard",
  "health",
  "clock",
  "all",
] as const;
type Section = (typeof SECTION_VALUES)[number];

const ALL_SECTIONS: Exclude<Section, "all">[] = [
  "resource",
  "identity",
  "license",
  "routerboard",
  "health",
  "clock",
];

const SECTION_PATHS: Record<Exclude<Section, "all">, string> = {
  resource: "system/resource",
  identity: "system/identity",
  license: "system/license",
  routerboard: "system/routerboard",
  health: "system/health",
  clock: "system/clock",
};

const inputSchema = z
  .object({
    routerId,
    sections: z
      .array(z.enum(SECTION_VALUES))
      .default(["all"])
      .describe("Which system information sections to include"),
  })
  .strict();

type SectionData = Record<string, unknown> | Record<string, unknown>[];

async function fetchSection(
  context: ToolContext,
  section: Exclude<Section, "all">,
): Promise<SectionData> {
  const path = SECTION_PATHS[section];
  const result = await context.routerClient.get<Record<string, unknown>>(path);
  const rows = Array.isArray(result) ? result : result ? [result] : [];
  // RouterOS 7 lists system/health as one row per sensor; every other section is a single record
  if (section === "health") {
    return rows.map(({ ".id": _id, ...sensor }) => sensor);
  }
  return rows[0] ?? {};
}

function formatHealth(health: SectionData): string[] {
  if (!Array.isArray(health)) {
    return Object.entries(health).map(([key, value]) => `  ${key}: ${String(value)}`);
  }
  if (health.length === 0) return ["  No sensors reported"];
  return health.map((sensor) => {
    if (sensor.name === undefined) {
      return `  ${Object.entries(sensor)
        .map(([key, value]) => `${key}: ${String(value)}`)
        .join(", ")}`;
    }
    const unit = sensor.type !== undefined && sensor.type !== "" ? ` ${String(sensor.type)}` : "";
    return `  ${String(sensor.name)}: ${String(sensor.value)}${unit}`;
  });
}

function buildTextSummary(sections: Record<string, SectionData>): string {
  const lines: string[] = [];

  if (sections.resource) {
    const r = sections.resource as Record<string, string>;
    lines.push(`System Resource:`);
    if (r["board-name"]) lines.push(`  Board: ${r["board-name"]}`);
    if (r.version) lines.push(`  RouterOS: ${r.version}`);
    if (r.architecture) lines.push(`  Architecture: ${r.architecture}`);
    if (r.uptime) lines.push(`  Uptime: ${r.uptime}`);
    if (r["cpu-load"]) lines.push(`  CPU Load: ${r["cpu-load"]}%`);
    if (r["free-memory"] && r["total-memory"]) {
      lines.push(`  Memory: ${r["free-memory"]} free / ${r["total-memory"]} total`);
    }
    if (r["free-hdd-space"] && r["total-hdd-space"]) {
      lines.push(`  Disk: ${r["free-hdd-space"]} free / ${r["total-hdd-space"]} total`);
    }
  }

  if (sections.identity) {
    const id = sections.identity as Record<string, string>;
    if (id.name) lines.push(`Identity: ${id.name}`);
  }

  if (sections.license) {
    const lic = sections.license as Record<string, string>;
    lines.push(`License:`);
    if (lic.level) lines.push(`  Level: ${lic.level}`);
    if (lic["software-id"]) lines.push(`  Software ID: ${lic["software-id"]}`);
  }

  if (sections.routerboard) {
    const rb = sections.routerboard as Record<string, string>;
    lines.push(`RouterBOARD:`);
    if (rb.model) lines.push(`  Model: ${rb.model}`);
    if (rb["serial-number"]) lines.push(`  Serial: ${rb["serial-number"]}`);
    if (rb["firmware-type"]) lines.push(`  Firmware: ${rb["firmware-type"]}`);
    if (rb["current-firmware"]) lines.push(`  Current FW: ${rb["current-firmware"]}`);
  }

  if (sections.health) {
    lines.push(`Health:`);
    lines.push(...formatHealth(sections.health));
  }

  if (sections.clock) {
    const c = sections.clock as Record<string, string>;
    lines.push(`Clock:`);
    if (c.date) lines.push(`  Date: ${c.date}`);
    if (c.time) lines.push(`  Time: ${c.time}`);
    if (c["time-zone-name"]) lines.push(`  Timezone: ${c["time-zone-name"]}`);
  }

  return lines.length > 0 ? lines.join("\n") : "No system information retrieved.";
}

const getSystemStatusTool: ToolDefinition = {
  name: "get_system_status",
  title: "Get System Status",
  description:
    "Retrieve system status information from a MikroTik router including resource usage, identity, license, routerboard details, health sensors, and clock. The health section lists every sensor the router reports (name, value, unit type).",
  inputSchema,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  async handler(params: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    const parsed = inputSchema.parse(params);
    const requestedSections = parsed.sections.includes("all")
      ? ALL_SECTIONS
      : parsed.sections.filter((s): s is Exclude<Section, "all"> => s !== "all");

    log.info({ routerId: context.routerId, sections: requestedSections }, "Fetching system status");

    try {
      const results: Record<string, SectionData> = {};

      for (const section of requestedSections) {
        try {
          results[section] = await fetchSection(context, section);
        } catch (err) {
          log.warn({ section, err }, "Failed to fetch section, skipping");
          results[section] = {
            _error: `Failed to fetch: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
      }

      if (!context.swosClient) {
        const resource = results.resource;
        const version = resource && !Array.isArray(resource) ? resource.version : undefined;
        recordRouterVersion(context.routerId, context.routerConfig.host, version);
      }

      const content = buildTextSummary(results);

      return {
        content,
        structuredContent: {
          routerId: context.routerId,
          sections: results,
        },
      };
    } catch (err) {
      throw toolError(err, context, "get_system_status");
    }
  },
};

export const systemTools: ToolDefinition[] = [getSystemStatusTool];
