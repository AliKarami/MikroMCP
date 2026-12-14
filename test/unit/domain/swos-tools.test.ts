import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatUptime, swosTools } from "../../../src/domain/tools/swos-tools.js";
import type { ToolContext } from "../../../src/domain/tools/tool-definition.js";
import { snapshotPathsFor } from "../../../src/domain/tools/tool-definition.js";
import type { SwosClient } from "../../../src/adapter/swos-client.js";
import type { RouterConfig } from "../../../src/types.js";
import { decodeEndpoint, dumpBlob, parseWireBlob } from "../../../src/adapter/swos-protocol.js";
import { MikroMCPError, ErrorCategory } from "../../../src/domain/errors/error-types.js";
import { HttpError } from "../../../src/adapter/rest-client.js";

const FIXTURES = join(import.meta.dirname, "../../fixtures/swos");
const FULL_FIXTURES = join(import.meta.dirname, "../../fixtures/swos-full");
const CRS312 = join(import.meta.dirname, "../../fixtures/swos-full-crs312");
const CRS305 = join(import.meta.dirname, "../../fixtures/swos-full-crs305");
const blob = (name: string, dir = FIXTURES) => readFileSync(join(dir, name), "utf8").trim();

const [listTool, statusTool, getTool, writeTool] = swosTools;

function makeRouterConfig(): RouterConfig {
  return {
    id: "switch-01",
    host: "192.168.88.2",
    port: 80,
    deviceType: "swos",
    tls: { enabled: false, rejectUnauthorized: true },
    credentials: { source: "env", envPrefix: "SWITCH_CORE" },
    tags: [],
    rosVersion: "swos",
  };
}

/** A SwOS client backed by the real fixtures and the real codec. */
function makeSwosClient(overrides: Partial<Record<string, string>> = {}, dir = FIXTURES) {
  const store = new Map<string, string>();
  const written: { endpoint: string; body: string }[] = [];

  const load = (endpoint: string): string => {
    if (store.has(endpoint)) return store.get(endpoint)!;
    return overrides[endpoint] ?? blob(endpoint, dir);
  };

  const client = {
    get: vi.fn(async (endpoint: string, portCount?: number) =>
      decodeEndpoint(endpoint, load(endpoint), portCount),
    ),
    getRaw: vi.fn(async (endpoint: string) => load(endpoint)),
    readBlob: vi.fn(async (endpoint: string) => parseWireBlob(load(endpoint))),
    readBlobForWrite: vi.fn(async (endpoint: string) => {
      const raw = load(endpoint);
      const wire = parseWireBlob(raw);
      const reencoded = dumpBlob(wire);
      if (reencoded !== raw.trim()) {
        throw new MikroMCPError({
          category: ErrorCategory.VALIDATION,
          code: "SWOS_ROUNDTRIP_MISMATCH",
          message: `cannot re-encode ${endpoint} byte-for-byte`,
          details: { endpoint, received: raw.trim(), reencoded },
          recoverability: { retryable: false, suggestedAction: "" },
        });
      }
      return wire;
    }),
    writeBlob: vi.fn(async (endpoint: string, wire: unknown) => {
      const body = dumpBlob(wire);
      written.push({ endpoint, body });
      store.set(endpoint, body);
      return "";
    }),
    postRaw: vi.fn(async () => ""),
    close: vi.fn(),
  };

  return { client, written };
}

function makeContext(swos?: ReturnType<typeof makeSwosClient>): ToolContext {
  const swosClient = swos?.client as unknown as SwosClient | undefined;
  return {
    routerId: "switch-01",
    correlationId: "test-corr",
    routerConfig: makeRouterConfig(),
    identity: {
      id: "superadmin-builtin",
      role: "superadmin" as const,
      allowedRouters: [],
      allowedToolPatterns: [],
    },
    swosClient,
    deviceClient: swosClient,
  } as unknown as ToolContext;
}

describe("swosTools", () => {
  describe("metadata", () => {
    it("exports 4 tools", () => expect(swosTools).toHaveLength(4));

    it("exposes the expected tool names", () => {
      expect(swosTools.map((t) => t.name)).toEqual([
        "list_swos_endpoints",
        "get_swos_status",
        "get_swos_endpoint",
        "write_swos_blob",
      ]);
    });

    it("every tool is gated to the swos platform", () => {
      for (const tool of swosTools) expect(tool.platform).toBe("swos");
    });

    it("marks the three read tools readOnly and the write tool destructive", () => {
      expect([listTool, statusTool, getTool].map((t) => t.annotations.readOnlyHint)).toEqual([
        true,
        true,
        true,
      ]);
      expect(writeTool.annotations.readOnlyHint).toBe(false);
      expect(writeTool.annotations.destructiveHint).toBe(true);
    });

    it("snapshots the endpoint it is about to write", () => {
      expect(snapshotPathsFor(writeTool, { endpoint: "poe.b" })).toEqual(["poe.b"]);
      expect(snapshotPathsFor(writeTool, {})).toEqual([]);
    });
  });

  describe("input schema", () => {
    it("rejects extra fields", async () => {
      await expect(
        getTool.handler({ routerId: "switch-01", endpoint: "sys.b", extra: 1 }, makeContext()),
      ).rejects.toThrow();
    });

    it("rejects an unknown endpoint", async () => {
      await expect(
        getTool.handler({ routerId: "switch-01", endpoint: "nope.b" }, makeContext()),
      ).rejects.toThrow();
    });

    it("refuses to write device-generated '!' tables", async () => {
      const swos = makeSwosClient();
      await expect(
        writeTool.handler(
          { routerId: "switch-01", endpoint: "!dhost.b", fields: { mac: "x" } },
          makeContext(swos),
        ),
      ).rejects.toThrow();
      expect(swos.client.writeBlob).not.toHaveBeenCalled();
    });
  });

  describe("get_swos_endpoint vlan.b on SwOS Lite (#146)", () => {
    // A SwOS Lite switch with VLANs: i01 = VLAN id, i02 = member-port bitmask,
    // i03 = IGMP snooping. The plain vlan.b fixture is the empty table.
    const rows = blob("vlan.b.sample2");
    const read = async (raw: string) =>
      (
        (
          await getTool.handler(
            { routerId: "switch-01", endpoint: "vlan.b" },
            makeContext(makeSwosClient({ "vlan.b": raw })),
          )
        ).structuredContent as { data: Record<string, unknown>[] }
      ).data;

    it("decodes each row to a VLAN id and one membership flag per port", async () => {
      const data = await read(rows);
      expect(data.map((r) => r.vid)).toEqual([10, 20, 30]);
      for (const row of data) expect(row.members).toEqual(Array(10).fill(true));
    });

    it("decodes a partial member mask port by port", async () => {
      const data = await read("[{i01:0x0014,i02:0x0301,i03:0x00}]");
      expect(data[0].members).toEqual([
        true,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        true,
        true,
      ]);
    });

    it("decodes i03 as the IGMP snooping flag, set only on the row that has it on", async () => {
      const data = await read(rows);
      expect(data.map((r) => r.igmp)).toEqual([false, false, true]);
      for (const row of data) expect(row._raw).toEqual({});
    });

    it("keeps a key it does not know under _raw", async () => {
      const data = await read("[{i01:0x0001,i02:0x03ff,i03:0x00,i04:0x07}]");
      expect(data[0]._raw).toEqual({ i04: 7 });
    });

    it("still decodes an empty table", async () => {
      const result = await getTool.handler(
        { routerId: "switch-01", endpoint: "vlan.b" },
        makeContext(makeSwosClient()),
      );
      expect((result.structuredContent as { data: unknown[] }).data).toEqual([]);
    });

    it("leaves the table unwritable: write_swos_blob refuses vlan.b", async () => {
      const swos = makeSwosClient({ "vlan.b": rows });
      await expect(
        writeTool.handler(
          { routerId: "switch-01", endpoint: "vlan.b", fields: { vid: 5 }, dryRun: false },
          makeContext(swos),
        ),
      ).rejects.toThrow();
      expect(swos.client.writeBlob).not.toHaveBeenCalled();
    });
  });

  describe("list_swos_endpoints", () => {
    it("lists every endpoint with its decoded field names", async () => {
      const result = await listTool.handler({ routerId: "switch-01" }, makeContext());
      const sc = result.structuredContent as {
        endpoints: { endpoint: string; fields: string[] }[];
      };
      expect(sc.endpoints.map((e) => e.endpoint)).toContain("poe.b");
      expect(sc.endpoints.find((e) => e.endpoint === "poe.b")?.fields).toContain("out");
    });
  });

  describe("get_swos_status", () => {
    it("summarises identity, ports, PoE and SFP", async () => {
      const result = await statusTool.handler(
        { routerId: "switch-01" },
        makeContext(makeSwosClient()),
      );
      expect(result.content).toContain("Model: CSS610-8P-2S+");
      expect(result.content).toContain("p1_uplink-a: up");
      expect(result.content).toContain("PoE:");
      expect(result.content).toContain("SFP modules:");
    });

    it("reports sections that failed instead of silently dropping them", async () => {
      const swos = makeSwosClient();
      swos.client.get.mockImplementation(async (endpoint: string) => {
        if (endpoint === "poe.b") throw new Error("boom");
        return decodeEndpoint(endpoint, blob(endpoint));
      });
      const result = await statusTool.handler({ routerId: "switch-01" }, makeContext(swos));
      expect(result.content).toContain("Sections that failed to load:");
      expect(result.content).toContain("poe.b: boom");
    });

    it("fetches only the requested sections", async () => {
      const swos = makeSwosClient();
      await statusTool.handler({ routerId: "switch-01", include: ["sys.b"] }, makeContext(swos));
      expect(swos.client.get).toHaveBeenCalledTimes(1);
      expect(swos.client.get).toHaveBeenCalledWith("sys.b");
    });
  });

  describe("get_swos_status on full SwOS", () => {
    it("shows the temperature and forced port speeds", async () => {
      const link = blob("link.b", FULL_FIXTURES).replace("an:0x03ffff", "an:0x02ffff");
      const result = await statusTool.handler(
        { routerId: "switch-01" },
        makeContext(
          makeSwosClient({ "link.b": link, "poe.b": "{}", "sfp.b": "{}" }, FULL_FIXTURES),
        ),
      );
      expect(result.content).toContain("Temperature: CPU 42°C");
      expect(result.content).toContain("SFP+1: up (10G full) [forced 10G full]");
      expect(result.content).toContain("SFP+2: down\n");
    });

    it("shows uptime in days, hours, minutes and seconds", async () => {
      const lite = await statusTool.handler(
        { routerId: "switch-01", include: ["sys.b"] },
        makeContext(makeSwosClient()),
      );
      expect(lite.content).toContain("Uptime: 2h 26m 28s\n");
      // Full SwOS counts centiseconds: 271085 is 45 minutes, not three days.
      const sys = blob("sys.b", FULL_FIXTURES).replace("upt:0x00001234", "upt:0x000422ed");
      const full = await statusTool.handler(
        { routerId: "switch-01", include: ["sys.b"] },
        makeContext(makeSwosClient({ "sys.b": sys }, FULL_FIXTURES)),
      );
      expect(full.content).toContain("Uptime: 45m 10s\n");
    });

    it("leaves out the board and PHY temperatures a model has no sensor for", async () => {
      const sys = (btm1: string) =>
        blob("sys.b", FULL_FIXTURES).replace(
          "temp:0x0000002a",
          `temp:0x0000002a,btm1:${btm1},btm2:0x00000000,phyt:0x00000000`,
        );
      const status = async (btm1: string) =>
        (
          await statusTool.handler(
            { routerId: "switch-01", include: ["sys.b"] },
            makeContext(makeSwosClient({ "sys.b": sys(btm1) }, FULL_FIXTURES)),
          )
        ).content;
      const absent = await status("0x00000000");
      expect(absent).toContain("Temperature: CPU 42°C");
      expect(absent).not.toMatch(/board|PHY/);
      expect(await status("0x0000001e")).toMatch(/Temperature: CPU 42°C, board 1 30°C$/m);
    });

    it("lists every fan that is spinning (CRS312 capture)", async () => {
      const result = await statusTool.handler(
        { routerId: "switch-01", include: ["sys.b"] },
        makeContext(makeSwosClient({}, CRS312)),
      );
      const sys = decodeEndpoint("sys.b", blob("sys.b", CRS312)) as Record<string, unknown>;
      const rpm = [sys.fan_1, sys.fan_2, sys.fan_3, sys.fan_4];
      expect(rpm.every((f) => typeof f === "number" && f > 0)).toBe(true);
      expect(result.content).toContain(`Fans: ${rpm.map((f) => `${String(f)} RPM`).join(", ")}`);
    });

    it("decodes 32-bit SFP temperatures and leaves out a missing reading (CRS305 capture)", async () => {
      const sfp = decodeEndpoint("sfp.b", blob("sfp.b", CRS305)) as Record<string, unknown>;
      expect(sfp.temperature).toEqual([-128, 41, -128, -128]);
      const result = await statusTool.handler(
        { routerId: "switch-01", include: ["sfp.b"] },
        makeContext(makeSwosClient({}, CRS305)),
      );
      expect(result.content).toMatch(/sfp2: Wiitek SFP-10G-T sn=\S+ 41°C$/m);
      expect(result.content.match(/°C/g)).toHaveLength(1);
    });

    it("leaves out a missing SFP temperature on SwOS Lite", async () => {
      const result = await statusTool.handler(
        { routerId: "switch-01", include: ["sfp.b"] },
        makeContext(makeSwosClient()),
      );
      expect(result.content).toMatch(/sfp2: .* 43°C$/m);
      expect(result.content).not.toContain("-128");
    });

    it("says so when no SFP cage holds a module", async () => {
      const result = await statusTool.handler(
        { routerId: "switch-01", include: ["sfp.b"] },
        makeContext(makeSwosClient({ "sfp.b": "{i01:['',''],i02:['','']}" })),
      );
      expect(result.content).toBe("SFP modules: none");
    });

    it("prints only the state of a port without link", async () => {
      const result = await statusTool.handler(
        { routerId: "switch-01", include: ["link.b"] },
        makeContext(makeSwosClient()),
      );
      expect(result.content).toContain("p4_camera: down\n");
      expect(result.content).toContain("p3_switch: up (1G full)\n");
    });

    it("reports poe.b the switch does not serve apart from failures", async () => {
      const swos = makeSwosClient();
      swos.client.get.mockImplementation(async (endpoint: string) => {
        if (endpoint === "poe.b") throw new HttpError(303, "");
        return decodeEndpoint(endpoint, blob(endpoint));
      });
      const result = await statusTool.handler({ routerId: "switch-01" }, makeContext(swos));
      expect(result.content).toContain("Not served by this switch: poe.b");
      expect(result.content).not.toContain("failed to load");
      expect(result.content).not.toContain("PoE:");
      const sc = result.structuredContent as { sections: object; notServed: string[] };
      expect(sc.notServed).toEqual(["poe.b"]);
      expect(sc.sections).not.toHaveProperty("poe.b");
    });

    it("keeps a 303 on sys.b a failure: that is a wrong host, not a missing feature", async () => {
      const swos = makeSwosClient();
      swos.client.get.mockImplementation(async (endpoint: string) => {
        if (endpoint === "sys.b") throw new HttpError(303, "");
        return decodeEndpoint(endpoint, blob(endpoint));
      });
      const result = await statusTool.handler(
        { routerId: "switch-01", include: ["sys.b", "link.b"] },
        makeContext(swos),
      );
      expect(result.content).toContain("Sections that failed to load:");
      expect(result.content).toContain("  sys.b: ");
      expect(result.structuredContent).not.toHaveProperty("notServed");
    });
  });

  describe("formatUptime", () => {
    it("drops the leading units that are zero", () => {
      expect(formatUptime(0)).toBe("0s");
      expect(formatUptime(59.9)).toBe("59s");
      expect(formatUptime(3_600)).toBe("1h 0m 0s");
      expect(formatUptime(90_061)).toBe("1d 1h 1m 1s");
    });
  });

  describe("get_swos_endpoint on full SwOS", () => {
    it("sizes VLAN members to the port count read from link.b", async () => {
      const vlan =
        "[{vid:0x0064,nm:'4d474d54',piso:0x01,lrn:0x01,mrr:0x00,igmp:0x00,mbr:0x020003}]";
      const swos = makeSwosClient({ "vlan.b": vlan }, FULL_FIXTURES);
      const result = await getTool.handler(
        { routerId: "switch-01", endpoint: "vlan.b" },
        makeContext(swos),
      );
      const rows = (result.structuredContent as { data: Record<string, unknown>[] }).data;
      expect(rows[0].name).toBe("MGMT");
      const members = rows[0].members as boolean[];
      expect(members).toHaveLength(18);
      expect(members.flatMap((on, i) => (on ? [i + 1] : []))).toEqual([1, 2, 18]);
      expect(swos.client.get).toHaveBeenCalledWith("link.b");
      expect(swos.client.get).toHaveBeenCalledWith("vlan.b", 18);
    });

    it("decodes a record list to the highest set bit when link.b cannot be read", async () => {
      const swos = makeSwosClient({ "vlan.b": "[{vid:0x0014,mbr:0x0a}]" }, FULL_FIXTURES);
      swos.client.get.mockImplementation(async (endpoint: string, portCount?: number) => {
        if (endpoint === "link.b") throw new HttpError(500, "boom");
        return decodeEndpoint(endpoint, blob(endpoint, FULL_FIXTURES), portCount);
      });
      swos.client.get.mockImplementationOnce(async () => {
        throw new HttpError(500, "boom");
      });
      const result = await getTool.handler(
        { routerId: "switch-01", endpoint: "vlan.b" },
        makeContext(makeSwosClient({ "vlan.b": "[{vid:0x0014,mbr:0x0a}]" }, FULL_FIXTURES)),
      );
      const rows = (result.structuredContent as { data: Record<string, unknown>[] }).data;
      expect(rows[0].members).toEqual(Array.from({ length: 18 }, (_, i) => i === 1 || i === 3));
    });

    it("reads link.b only for endpoints whose masks the blob cannot size", async () => {
      const swos = makeSwosClient({}, FULL_FIXTURES);
      await getTool.handler({ routerId: "switch-01", endpoint: "fwd.b" }, makeContext(swos));
      expect(swos.client.get).toHaveBeenCalledTimes(1);
      expect(swos.client.get).toHaveBeenCalledWith("fwd.b", undefined);
    });
  });

  describe("get_swos_endpoint", () => {
    it("returns the decoded blob", async () => {
      const result = await getTool.handler(
        { routerId: "switch-01", endpoint: "sys.b" },
        makeContext(makeSwosClient()),
      );
      const sc = result.structuredContent as { data: Record<string, unknown> };
      expect(sc.data.model).toBe("CSS610-8P-2S+");
    });

    it("truncates the text rendering but not the structured content", async () => {
      const result = await getTool.handler(
        { routerId: "switch-01", endpoint: "!stats.b" },
        makeContext(makeSwosClient()),
      );
      const sc = result.structuredContent as { data: Record<string, unknown> };
      expect(result.content).toContain("truncated");
      expect(result.content).not.toContain("structuredContent");
      expect(Object.keys(sc.data)).toContain("1");
    });
  });

  describe("write_swos_blob", () => {
    const params = (fields: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
      routerId: "switch-01",
      endpoint: "poe.b",
      fields,
      ...extra,
    });

    it("throws PLATFORM_MISMATCH when the router is not a SwOS device", async () => {
      await expect(writeTool.handler(params({ out: "off" }), makeContext())).rejects.toMatchObject({
        code: "PLATFORM_MISMATCH",
      });
    });

    it("defaults to a dry run and does not write", async () => {
      const swos = makeSwosClient();
      const result = await writeTool.handler(params({ out: "off" }), makeContext(swos));
      const sc = result.structuredContent as Record<string, unknown>;
      expect(sc.action).toBe("dry_run");
      expect(sc.dryRun).toBe(true);
      expect(swos.client.writeBlob).not.toHaveBeenCalled();
      expect(result.content).toContain("DRY RUN");
    });

    it("broadcasts a scalar across every port of a per-port field", async () => {
      const swos = makeSwosClient();
      const result = await writeTool.handler(
        params({ out: "off" }, { dryRun: false }),
        makeContext(swos),
      );
      expect((result.structuredContent as Record<string, unknown>).action).toBe("written");
      const poe = decodeEndpoint("poe.b", swos.written[0].body) as Record<string, unknown>;
      expect(poe.out).toEqual(Array(10).fill("off"));
    });

    it("maps an option name to its wire index and keeps the field width", async () => {
      const swos = makeSwosClient();
      await writeTool.handler(params({ priority: 3 }, { dryRun: false }), makeContext(swos));
      const wire = parseWireBlob(swos.written[0].body) as Record<string, string[]>;
      // poe.b i02 is a per-port byte array — the new value keeps the 2-digit width.
      expect(wire.i02).toEqual(Array(10).fill("0x03"));
    });

    it("leaves untouched fields byte-identical", async () => {
      const swos = makeSwosClient();
      await writeTool.handler(params({ priority: 3 }, { dryRun: false }), makeContext(swos));
      const before = parseWireBlob(blob("poe.b")) as Record<string, unknown>;
      const after = parseWireBlob(swos.written[0].body) as Record<string, unknown>;
      for (const key of Object.keys(before)) {
        if (key === "i02") continue;
        expect(after[key], key).toEqual(before[key]);
      }
    });

    it("returns no_change when the values already match", async () => {
      const swos = makeSwosClient();
      // poe.b i03 (voltage_level) is "auto" on every port in the fixture.
      const result = await writeTool.handler(
        params({ voltage_level: "auto" }, { dryRun: false }),
        makeContext(swos),
      );
      expect((result.structuredContent as Record<string, unknown>).action).toBe("no_change");
      expect(swos.client.writeBlob).not.toHaveBeenCalled();
    });

    it("rejects an unknown field instead of injecting it into the blob", async () => {
      const swos = makeSwosClient();
      await expect(
        writeTool.handler(params({ poe_out: "auto" }, { dryRun: false }), makeContext(swos)),
      ).rejects.toMatchObject({ code: "SWOS_UNKNOWN_FIELD" });
      expect(swos.client.writeBlob).not.toHaveBeenCalled();
    });

    it("refuses a schema field the device's firmware does not expose", async () => {
      // Injecting the key would report success while changing nothing — the
      // failure mode the SwOS community warns about for whole-blob writes.
      const swos = makeSwosClient({ "poe.b": "{i01:[0x00,0x00],i04:[0x01,0x01]}" });
      await expect(
        writeTool.handler(params({ voltage_level: "auto" }, { dryRun: false }), makeContext(swos)),
      ).rejects.toMatchObject({ code: "SWOS_UNKNOWN_FIELD" });
      expect(swos.client.writeBlob).not.toHaveBeenCalled();
    });

    it("aborts the write when the codec cannot round-trip this device's blob", async () => {
      // A firmware serializing a bare decimal (12) instead of a hex token is
      // numerically identical but not byte-preserving, so re-encoding the whole
      // blob would rewrite a field nobody asked to change. The guard lives in
      // readBlobForWrite, ahead of any field resolution.
      const swos = makeSwosClient({ "poe.b": "{i01:[0x00,12],i04:[0x01,0x01]}" });
      await expect(
        writeTool.handler(params({ out: "off" }, { dryRun: false }), makeContext(swos)),
      ).rejects.toMatchObject({ code: "SWOS_ROUNDTRIP_MISMATCH" });
      expect(swos.client.writeBlob).not.toHaveBeenCalled();
    });

    it("surfaces a round-trip mismatch during a dry run, before any real write", async () => {
      // The preview is where an unverified firmware should be discovered, so the
      // check has to run before the dryRun branch returns.
      const swos = makeSwosClient({ "poe.b": "{i01:[0x00,12],i04:[0x01,0x01]}" });
      await expect(
        writeTool.handler(params({ out: "off" }), makeContext(swos)),
      ).rejects.toMatchObject({ code: "SWOS_ROUNDTRIP_MISMATCH" });
      expect(swos.client.writeBlob).not.toHaveBeenCalled();
    });

    it("rejects an invalid option value", async () => {
      const swos = makeSwosClient();
      await expect(
        writeTool.handler(params({ out: "sometimes" }, { dryRun: false }), makeContext(swos)),
      ).rejects.toMatchObject({ code: "SWOS_INVALID_OPTION" });
    });

    it("rejects a decoded bool array written back over a bitmask scalar", async () => {
      // link.b `enabled` is one bitmask on the wire; get_swos_endpoint renders it
      // as ten booleans, and pasting that back would corrupt the blob.
      const swos = makeSwosClient();
      await expect(
        writeTool.handler(
          {
            routerId: "switch-01",
            endpoint: "link.b",
            fields: { enabled: Array(10).fill(true) },
            dryRun: false,
          },
          makeContext(swos),
        ),
      ).rejects.toMatchObject({ code: "SWOS_FIELD_SHAPE_MISMATCH" });
      expect(swos.client.writeBlob).not.toHaveBeenCalled();
    });

    it("rejects a boolean written over a per-port bitmask", async () => {
      // `enabled: true` would encode as 0x0001 — port 1 on, ports 2-10 off.
      const swos = makeSwosClient();
      await expect(
        writeTool.handler(
          { routerId: "switch-01", endpoint: "link.b", fields: { enabled: true }, dryRun: false },
          makeContext(swos),
        ),
      ).rejects.toMatchObject({ code: "SWOS_FIELD_SHAPE_MISMATCH" });
      expect(swos.client.writeBlob).not.toHaveBeenCalled();
    });

    it("rejects an array that does not cover every port", async () => {
      // A 1-entry array would shrink poe.b from ten ports to one.
      const swos = makeSwosClient();
      await expect(
        writeTool.handler(params({ out: ["off"] }, { dryRun: false }), makeContext(swos)),
      ).rejects.toMatchObject({ code: "SWOS_FIELD_SHAPE_MISMATCH" });
      expect(swos.client.writeBlob).not.toHaveBeenCalled();
    });

    it("accepts an array that covers every port", async () => {
      const swos = makeSwosClient();
      const out = Array(10).fill("on");
      out[0] = "off";
      const result = await writeTool.handler(params({ out }, { dryRun: false }), makeContext(swos));
      expect((result.structuredContent as Record<string, unknown>).action).toBe("written");
      expect(
        (decodeEndpoint("poe.b", swos.written[0].body) as Record<string, unknown>).out,
      ).toEqual(out);
    });

    it.each([
      ["negative", -1],
      ["fractional", 1.5],
      ["wider than the wire allows", 2 ** 40],
    ])("rejects a %s number instead of encoding a malformed token", async (_label, value) => {
      const swos = makeSwosClient();
      await expect(
        writeTool.handler(params({ priority: value }, { dryRun: false }), makeContext(swos)),
      ).rejects.toMatchObject({ code: "SWOS_VALUE_OUT_OF_RANGE" });
      expect(swos.client.writeBlob).not.toHaveBeenCalled();
    });

    it("reports the firmware as verified for the device the schema was built from", async () => {
      const swos = makeSwosClient();
      const result = await writeTool.handler(params({ priority: 3 }), makeContext(swos));
      const compat = (result.structuredContent as Record<string, unknown>).compatibility as Record<
        string,
        unknown
      >;
      expect(compat).toMatchObject({ model: "CSS610-8P-2S+", version: "2.21", verified: true });
      expect(result.content).not.toContain("⚠️");
    });

    it("warns when the switch runs a firmware the schema was not verified against", async () => {
      const sys = blob("sys.b").replace(
        Buffer.from("2.21").toString("hex"),
        Buffer.from("9.99").toString("hex"),
      );
      const swos = makeSwosClient({ "sys.b": sys });
      const result = await writeTool.handler(params({ priority: 3 }), makeContext(swos));
      const compat = (result.structuredContent as Record<string, unknown>).compatibility as Record<
        string,
        unknown
      >;
      expect(compat).toMatchObject({ version: "9.99", verified: false });
      expect(result.content).toContain("⚠️  Firmware");
    });

    it("previews the write even when the firmware cannot be identified", async () => {
      const swos = makeSwosClient();
      swos.client.get.mockRejectedValue(new Error("sys.b unreachable"));
      const result = await writeTool.handler(params({ priority: 3 }), makeContext(swos));
      expect((result.structuredContent as Record<string, unknown>).action).toBe("dry_run");
      expect(result.content).toContain("compatibility unknown");
    });

    it("names wire keys the schema does not map", async () => {
      const swos = makeSwosClient({ "poe.b": `${blob("poe.b").slice(0, -1)},i99:0x01}` });
      const result = await writeTool.handler(params({ priority: 3 }), makeContext(swos));
      const compat = (result.structuredContent as Record<string, unknown>).compatibility as Record<
        string,
        unknown
      >;
      expect(compat.unmappedKeys).toEqual(["i99"]);
      expect(result.content).toContain("re-sent unchanged: i99");
    });

    it("does not offer record-list endpoints as write targets", () => {
      // A field merge cannot express "edit row 3" — writing vlan.b this way
      // would replace the table, not edit it.
      const endpoints = (
        writeTool.inputSchema as unknown as { shape: Record<string, { options?: string[] }> }
      ).shape.endpoint.options;
      expect(endpoints).not.toContain("vlan.b");
      expect(endpoints).not.toContain("acl.b");
      expect(endpoints).toContain("poe.b");
    });

    it("accepts a raw wire key that exists in the blob", async () => {
      const swos = makeSwosClient();
      const result = await writeTool.handler(
        params({ i02: 4 }, { dryRun: false }),
        makeContext(swos),
      );
      expect((result.structuredContent as Record<string, unknown>).action).toBe("written");
    });
  });

  describe("the SNMP community never leaves the server", () => {
    const snmp = "{en:0x01,com:'7365637265742d636f6d6d756e697479',ci:'',loc:''}";

    it("is redacted in get_swos_endpoint, content and structured content alike", async () => {
      const result = await getTool.handler(
        { routerId: "switch-01", endpoint: "snmp.b" },
        makeContext(makeSwosClient({ "snmp.b": snmp }, FULL_FIXTURES)),
      );
      expect(result.content).not.toContain("secret-community");
      expect(result.content).toContain("<redacted>");
      const data = (result.structuredContent as { data: Record<string, unknown> }).data;
      expect(data.community).toBe("<redacted>");
      expect(data.enabled).toBe(true);
    });

    it("is redacted in write_swos_blob's changes and blob preview", async () => {
      const swos = makeSwosClient({ "snmp.b": snmp }, FULL_FIXTURES);
      const result = await writeTool.handler(
        { routerId: "switch-01", endpoint: "snmp.b", fields: { community: "new-community" } },
        makeContext(swos),
      );
      const text = JSON.stringify(result);
      expect(text).not.toContain("secret-community");
      expect(text).not.toContain("new-community");
      expect(text).not.toContain(Buffer.from("new-community").toString("hex"));
      const sc = result.structuredContent as { action: string; changes: Record<string, unknown> };
      expect(sc.action).toBe("dry_run");
      expect(sc.changes.community).toEqual({ from: "<redacted>", to: "<redacted>" });
      // The same value again is still recognised as no change.
      const same = await writeTool.handler(
        { routerId: "switch-01", endpoint: "snmp.b", fields: { community: "secret-community" } },
        makeContext(swos),
      );
      expect((same.structuredContent as { action: string }).action).toBe("no_change");
    });
  });

  describe("write_swos_blob management changes on sys.b (#142)", () => {
    const sysParams = (fields: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
      routerId: "switch-01",
      endpoint: "sys.b",
      fields,
      ...extra,
    });
    const warningsOf = (r: { structuredContent: unknown }) =>
      (r.structuredContent as { warnings: string[] }).warnings;

    it("refuses a real write of allow_from_vlan without includeManagement", async () => {
      const swos = makeSwosClient();
      await expect(
        writeTool.handler(sysParams({ allow_from_vlan: 20 }, { dryRun: false }), makeContext(swos)),
      ).rejects.toMatchObject({ code: "SWOS_MANAGEMENT_CHANGE_REFUSED" });
      expect(swos.client.writeBlob).not.toHaveBeenCalled();
    });

    it.each([
      ["static_ip", { static_ip: "192.0.2.10" }],
      ["addr_acq", { addr_acq: "static" }],
      ["ip", { ip: "192.0.2.10" }],
      ["allow_from_ip", { allow_from_ip: "192.0.2.0" }],
    ])("refuses a real %s write without includeManagement", async (_name, fields) => {
      const swos = makeSwosClient();
      await expect(
        writeTool.handler(sysParams(fields, { dryRun: false }), makeContext(swos)),
      ).rejects.toMatchObject({ code: "SWOS_MANAGEMENT_CHANGE_REFUSED" });
      expect(swos.client.writeBlob).not.toHaveBeenCalled();
    });

    it("previews a management change without includeManagement, with warnings", async () => {
      const swos = makeSwosClient();
      const result = await writeTool.handler(sysParams({ allow_from_vlan: 20 }), makeContext(swos));
      expect((result.structuredContent as { action: string }).action).toBe("dry_run");
      expect(warningsOf(result).join(" ")).toContain("VLAN 20 only");
      expect(result.content).toContain("needs includeManagement: true");
      expect(swos.client.writeBlob).not.toHaveBeenCalled();
    });

    it("writes with includeManagement and still reports the warning", async () => {
      const swos = makeSwosClient();
      const result = await writeTool.handler(
        sysParams({ allow_from_vlan: 20 }, { dryRun: false, includeManagement: true }),
        makeContext(swos),
      );
      expect((result.structuredContent as { action: string }).action).toBe("written");
      expect(warningsOf(result).join(" ")).toContain("VLAN 20 only");
      expect(swos.client.writeBlob).toHaveBeenCalledTimes(1);
    });

    it("warns that static_ip and addr_acq leave the live address alone", async () => {
      const swos = makeSwosClient();
      const result = await writeTool.handler(
        sysParams({ addr_acq: "static", static_ip: "192.0.2.10" }),
        makeContext(swos),
      );
      const text = warningsOf(result).join(" ");
      expect(text).toContain("static_ip and addr_acq are stored configuration");
      const live = (decodeEndpoint("sys.b", blob("sys.b")) as { ip: string }).ip;
      expect(text).toContain(`live address stays ${live}`);
      expect(text).toContain("stored static address is 192.0.2.10");
    });

    it("does not warn about stored settings when the live ip is written too", async () => {
      const swos = makeSwosClient();
      const result = await writeTool.handler(
        sysParams({ ip: "192.0.2.10", static_ip: "192.0.2.10" }),
        makeContext(swos),
      );
      expect(warningsOf(result).join(" ")).not.toContain("stored configuration");
    });

    it("leaves unrelated sys.b writes and other endpoints unguarded", async () => {
      const swos = makeSwosClient();
      const result = await writeTool.handler(
        sysParams({ bridge_priority: 0x4000 }, { dryRun: false }),
        makeContext(swos),
      );
      expect((result.structuredContent as { action: string }).action).toBe("written");
      expect(warningsOf(result)).toEqual([]);
    });

    describe("a write the switch does not answer (#144)", () => {
      const timeout = () =>
        new MikroMCPError({
          category: ErrorCategory.ROUTER_TIMEOUT,
          code: "SWOS_REQUEST_TIMEOUT",
          message:
            "SwOS POST request to /sys.b timed out after 15000ms — the write may still have been applied",
          recoverability: { retryable: false },
        });
      const real = { dryRun: false, includeManagement: true };

      it("reports written_unverified when the switch then stops answering", async () => {
        const swos = makeSwosClient();
        swos.client.writeBlob.mockRejectedValue(timeout());
        swos.client.readBlob.mockRejectedValue(timeout());

        const result = await writeTool.handler(
          sysParams({ ip: "192.0.2.10" }, real),
          makeContext(swos),
        );

        const sc = result.structuredContent as Record<string, unknown>;
        expect(sc.action).toBe("written_unverified");
        expect(sc.dryRun).toBe(false);
        expect(result.content).toContain("not confirmed");
        expect(result.content).toContain("routers.yaml");
      });

      it("reports written when the read-back shows the new values", async () => {
        const swos = makeSwosClient();
        swos.client.writeBlob.mockImplementation(async (endpoint: string, wire: unknown) => {
          swos.written.push({ endpoint, body: dumpBlob(wire) });
          throw timeout();
        });
        swos.client.readBlob.mockImplementation(async () => parseWireBlob(swos.written[0].body));

        const result = await writeTool.handler(
          sysParams({ allow_from_vlan: 20 }, real),
          makeContext(swos),
        );

        expect((result.structuredContent as Record<string, unknown>).action).toBe("written");
      });

      it("reports written_unverified when the read-back finds the switch unreachable", async () => {
        const swos = makeSwosClient();
        swos.client.writeBlob.mockRejectedValue(timeout());
        swos.client.readBlob.mockRejectedValue(
          new MikroMCPError({
            category: ErrorCategory.ROUTER_UNREACHABLE,
            code: "SWOS_UNREACHABLE",
            message: "no route to the switch",
            recoverability: { retryable: true, suggestedAction: "check the network" },
          }),
        );

        const result = await writeTool.handler(
          sysParams({ ip: "192.0.2.10" }, real),
          makeContext(swos),
        );

        expect((result.structuredContent as Record<string, unknown>).action).toBe(
          "written_unverified",
        );
      });

      it("says the write was not applied when the read-back still shows the old values", async () => {
        const swos = makeSwosClient();
        swos.client.writeBlob.mockRejectedValue(timeout());

        const err = await writeTool
          .handler(sysParams({ allow_from_vlan: 20 }, real), makeContext(swos))
          .catch((e: unknown) => e);

        expect(err).toBeInstanceOf(MikroMCPError);
        expect(err).toMatchObject({
          code: "SWOS_WRITE_NOT_APPLIED",
          recoverability: { retryable: true },
        });
        expect((err as MikroMCPError).message).not.toContain("may still have been applied");
      });

      it.each([
        [
          "an authentication failure",
          new MikroMCPError({
            category: ErrorCategory.ROUTER_AUTH_FAILED,
            code: "SWOS_AUTH_FAILED",
            message: "bad credentials",
            recoverability: { retryable: false, suggestedAction: "check the password" },
          }),
        ],
        ["an HTTP error", new HttpError(500, "server error")],
        ["a plain error", new Error("cannot decode the blob")],
      ])("keeps the timeout error when the read-back fails with %s", async (_name, readErr) => {
        const swos = makeSwosClient();
        swos.client.writeBlob.mockRejectedValue(timeout());
        swos.client.readBlob.mockRejectedValue(readErr);

        await expect(
          writeTool.handler(sysParams({ ip: "192.0.2.10" }, real), makeContext(swos)),
        ).rejects.toMatchObject({
          category: ErrorCategory.ROUTER_TIMEOUT,
          code: "SWOS_REQUEST_TIMEOUT",
        });
      });

      it("keeps the timeout error for a write that does not change how the switch is reached", async () => {
        const swos = makeSwosClient();
        swos.client.writeBlob.mockRejectedValue(timeout());

        await expect(
          writeTool.handler(
            sysParams({ bridge_priority: 0x4000 }, { dryRun: false }),
            makeContext(swos),
          ),
        ).rejects.toMatchObject({ category: ErrorCategory.ROUTER_TIMEOUT });
        expect(swos.client.readBlob).not.toHaveBeenCalled();
      });
    });

    it("lists the field notes in list_swos_endpoints", async () => {
      const result = await listTool.handler({ routerId: "switch-01" }, makeContext());
      const sys = (
        result.structuredContent as {
          endpoints: { endpoint: string; notes: Record<string, string> }[];
        }
      ).endpoints.find((e) => e.endpoint === "sys.b");
      expect(sys?.notes.static_ip).toContain("does not change the live address");
      expect(sys?.notes.allow_from_vlan).toContain("unreachable");
      expect(result.content).toContain("allow_from_vlan: 0 = any VLAN");
    });
  });

  describe("write_swos_blob on full SwOS", () => {
    const params = (endpoint: string, fields: Record<string, unknown>) => ({
      routerId: "switch-01",
      endpoint,
      fields,
      dryRun: false,
      includeManagement: true,
    });

    it("encodes 'strict' with the full-SwOS option index", async () => {
      const swos = makeSwosClient({}, FULL_FIXTURES);
      await writeTool.handler(params("fwd.b", { vlan_mode: "strict" }), makeContext(swos));
      const wire = parseWireBlob(swos.written[0].body) as Record<string, string[]>;
      expect(wire.vlan).toEqual(Array(18).fill("0x03"));
    });

    it("accepts the full-SwOS-only 'enabled' VLAN mode", async () => {
      const swos = makeSwosClient({}, FULL_FIXTURES);
      await writeTool.handler(params("fwd.b", { vlan_mode: "enabled" }), makeContext(swos));
      const fwd = decodeEndpoint("fwd.b", swos.written[0].body) as Record<string, unknown>;
      expect(fwd.vlan_mode).toEqual(Array(18).fill("enabled"));
    });

    it("still rejects 'enabled' on SwOS Lite, which has no such mode", async () => {
      const swos = makeSwosClient();
      await expect(
        writeTool.handler(params("fwd.b", { vlan_mode: "enabled" }), makeContext(swos)),
      ).rejects.toMatchObject({ code: "SWOS_INVALID_OPTION" });
    });

    it("writes per-port default VLAN ids across all 18 ports", async () => {
      const swos = makeSwosClient({}, FULL_FIXTURES);
      const dvid = [100, 100, 200, 200, 300, 300, 1, 1, 100, 200, 300, 100, 200, 300, 1, 1, 1, 1];
      await writeTool.handler(params("fwd.b", { default_vid: dvid }), makeContext(swos));
      const fwd = decodeEndpoint("fwd.b", swos.written[0].body) as Record<string, unknown>;
      expect(fwd.default_vid).toEqual(dvid);
    });

    it("takes a raw wire key present in the blob before a field of the same name", async () => {
      // On full SwOS the static address is the wire key `ip`; the decoded field `ip` is `cip`.
      const swos = makeSwosClient({}, FULL_FIXTURES);
      const result = await writeTool.handler(
        params("sys.b", { ip: "192.168.88.5" }),
        makeContext(swos),
      );
      const changes = (result.structuredContent as { changes: Record<string, unknown> }).changes;
      expect(changes).toHaveProperty("ip");
      const sys = decodeEndpoint("sys.b", swos.written[0].body) as Record<string, unknown>;
      expect(sys.static_ip).toBe("192.168.88.5");
      expect(sys.ip).toBe("192.168.88.1");
    });

    it("encodes IP and MAC fields from their text forms", async () => {
      const swos = makeSwosClient({}, FULL_FIXTURES);
      await writeTool.handler(
        params("sys.b", { static_ip: "10.0.0.2", root_bridge_mac: "64:D1:54:00:00:01" }),
        makeContext(swos),
      );
      const wire = parseWireBlob(swos.written[0].body) as Record<string, string>;
      expect(wire.ip).toBe("0x0200000a");
      expect(wire.rmac).toBe("64d154000001");
      await expect(
        writeTool.handler(params("sys.b", { static_ip: "not-an-ip" }), makeContext(swos)),
      ).rejects.toMatchObject({ code: "SWOS_INVALID_VALUE" });
    });

    it.each(["1..2.3", "1e2.0.0.1", "0x1.2.3.4", " 1.2.3.4", "1.2.3.4 ", "1.2.3.256", "1.2.3"])(
      "rejects the malformed IPv4 address %j instead of writing another address",
      async (ip) => {
        const swos = makeSwosClient({}, FULL_FIXTURES);
        await expect(
          writeTool.handler(params("sys.b", { static_ip: ip }), makeContext(swos)),
        ).rejects.toMatchObject({ code: "SWOS_INVALID_VALUE" });
        expect(swos.written).toHaveLength(0);
      },
    );

    it.each(["64:d1:54:00:00", "64:d1:54:00:00:0g", "64d1.5400.0001"])(
      "rejects the malformed MAC address %j",
      async (mac) => {
        const swos = makeSwosClient({}, FULL_FIXTURES);
        await expect(
          writeTool.handler(params("sys.b", { root_bridge_mac: mac }), makeContext(swos)),
        ).rejects.toMatchObject({ code: "SWOS_INVALID_VALUE" });
      },
    );

    it("does not treat inherited object names as wire keys", async () => {
      const swos = makeSwosClient({}, FULL_FIXTURES);
      await expect(
        writeTool.handler(params("sys.b", { toString: "abc" }), makeContext(swos)),
      ).rejects.toMatchObject({ code: "SWOS_UNKNOWN_FIELD" });
      expect(swos.written).toHaveLength(0);
    });

    it("does not offer the per-port counter table as a write target", () => {
      expect(() =>
        writeTool.inputSchema.parse({ routerId: "switch-01", endpoint: "stats.b", fields: {} }),
      ).toThrow();
      expect(() =>
        writeTool.inputSchema.parse({ routerId: "switch-01", endpoint: "!stats.b", fields: {} }),
      ).toThrow();
    });
  });
});
