import { describe, it, expect, vi } from "vitest";
import { systemTools } from "../../../src/domain/tools/system-tools.js";
import type { ToolContext } from "../../../src/domain/tools/tool-definition.js";
import type { RouterOSRestClient } from "../../../src/adapter/rest-client.js";
import type { RouterConfig } from "../../../src/types.js";
import { fromWire, type WireRecord } from "../helpers/wire.js";

const tool = systemTools[0];

function makeRouterConfig(): RouterConfig {
  return {
    id: "test-router",
    host: "192.168.1.1",
    port: 443,
    tls: { enabled: true, rejectUnauthorized: false },
    credentials: { source: "env", envPrefix: "ROUTER_TEST" },
    tags: [],
    rosVersion: "7",
  };
}

function makeContext(byPath: Record<string, WireRecord[] | Error>): ToolContext {
  return {
    routerId: "test-router",
    correlationId: "test-corr",
    routerConfig: makeRouterConfig(),
    identity: {
      id: "superadmin-builtin",
      role: "superadmin" as const,
      allowedRouters: [],
      allowedToolPatterns: [],
    },
    routerClient: {
      get: vi.fn(async (path: string) => {
        const entry = byPath[path];
        if (entry instanceof Error) throw entry;
        return fromWire(entry ?? []);
      }),
    } as unknown as RouterOSRestClient,
  } as ToolContext;
}

// /system/health on an RB5009UPr+S+ running RouterOS 7.25 (issue #173)
const RB5009_HEALTH: WireRecord[] = [
  { ".id": "*10", name: "poe-out-consumption", value: "16.1", type: "W" },
  { ".id": "*11", name: "cpu-temperature", value: "31", type: "C" },
  { ".id": "*12", name: "jack-voltage", value: "23.7", type: "V" },
  { ".id": "*13", name: "2pin-voltage", value: "0", type: "V" },
  { ".id": "*14", name: "poe-in-voltage", value: "0", type: "V" },
];

describe("get_system_status", () => {
  describe("metadata", () => {
    it("exports one read-only tool", () => {
      expect(systemTools.map((t) => t.name)).toEqual(["get_system_status"]);
      expect(tool.annotations.readOnlyHint).toBe(true);
      expect(tool.annotations.destructiveHint).toBe(false);
    });
  });

  describe("input schema", () => {
    it("defaults sections to all", () => {
      expect(tool.inputSchema.parse({ routerId: "r1" })).toEqual({
        routerId: "r1",
        sections: ["all"],
      });
    });

    it("rejects unknown sections and extra fields", () => {
      expect(() => tool.inputSchema.parse({ routerId: "r1", sections: ["bogus"] })).toThrow();
      expect(() => tool.inputSchema.parse({ routerId: "r1", extra: true })).toThrow();
    });
  });

  describe("handler - health", () => {
    it("returns every sensor RouterOS 7 reports", async () => {
      const context = makeContext({ "system/health": RB5009_HEALTH });
      const result = await tool.handler({ routerId: "r1", sections: ["health"] }, context);

      const sections = result.structuredContent?.sections as Record<string, unknown>;
      expect(sections.health).toEqual([
        { name: "poe-out-consumption", value: 16.1, type: "W" },
        { name: "cpu-temperature", value: 31, type: "C" },
        { name: "jack-voltage", value: 23.7, type: "V" },
        { name: "2pin-voltage", value: 0, type: "V" },
        { name: "poe-in-voltage", value: 0, type: "V" },
      ]);
      expect(result.content).toBe(
        [
          "Health:",
          "  poe-out-consumption: 16.1 W",
          "  cpu-temperature: 31 C",
          "  jack-voltage: 23.7 V",
          "  2pin-voltage: 0 V",
          "  poe-in-voltage: 0 V",
        ].join("\n"),
      );
    });

    it("reports an empty sensor list (CHR has no sensors)", async () => {
      const context = makeContext({ "system/health": [] });
      const result = await tool.handler({ routerId: "r1", sections: ["health"] }, context);

      expect((result.structuredContent?.sections as Record<string, unknown>).health).toEqual([]);
      expect(result.content).toBe("Health:\n  No sensors reported");
    });

    it("prints a sensor without a unit type", async () => {
      const context = makeContext({
        "system/health": [{ ".id": "*1", name: "fan1-speed", value: "4200", type: "" }],
      });
      const result = await tool.handler({ routerId: "r1", sections: ["health"] }, context);

      expect(result.content).toBe("Health:\n  fan1-speed: 4200");
    });

    it("keeps a failed health fetch as an error entry", async () => {
      const context = makeContext({ "system/health": new Error("boom") });
      const result = await tool.handler({ routerId: "r1", sections: ["health"] }, context);

      expect((result.structuredContent?.sections as Record<string, unknown>).health).toEqual({
        _error: "Failed to fetch: boom",
      });
      expect(result.content).toBe("Sections that failed to load:\n  health: Failed to fetch: boom");
    });
  });

  describe("handler - single-record sections", () => {
    it("returns resource and identity as objects", async () => {
      const context = makeContext({
        "system/resource": [{ version: "7.25 (stable)", "board-name": "RB5009UPr+S+" }],
        "system/identity": [{ name: "core-01" }],
      });
      const result = await tool.handler(
        { routerId: "r1", sections: ["resource", "identity"] },
        context,
      );

      const sections = result.structuredContent?.sections as Record<string, unknown>;
      expect(sections.resource).toEqual({ version: "7.25 (stable)", "board-name": "RB5009UPr+S+" });
      expect(sections.identity).toEqual({ name: "core-01" });
      expect(result.content).toContain("RouterOS: 7.25 (stable)");
      expect(result.content).toContain("Identity: core-01");
    });

    it("prints a CPU load of 0", async () => {
      const context = makeContext({ "system/resource": [{ "cpu-load": "0" }] });
      const result = await tool.handler({ routerId: "r1", sections: ["resource"] }, context);
      expect(result.content).toContain("CPU Load: 0%");
    });

    // CHR has no /system/routerboard; the failure belongs in the text, not an empty header.
    it("lists a section that failed to load instead of printing an empty header", async () => {
      const context = makeContext({
        "system/identity": [{ name: "chr-01" }],
        "system/routerboard": new Error("no such command or directory (routerboard)"),
      });
      const result = await tool.handler(
        { routerId: "r1", sections: ["identity", "routerboard"] },
        context,
      );
      expect(result.content).toBe(
        [
          "Identity: chr-01",
          "Sections that failed to load:",
          "  routerboard: Failed to fetch: no such command or directory (routerboard)",
        ].join("\n"),
      );
    });
  });
});
