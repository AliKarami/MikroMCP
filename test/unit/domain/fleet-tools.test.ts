import {
  clearRouterObservations,
  recordRouterVersion,
} from "../../../src/domain/router-observations.js";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fromWire } from "../helpers/wire.js";
import { z } from "zod";
import { systemTools } from "../../../src/domain/tools/system-tools.js";
import { createFleetTools } from "../../../src/domain/tools/fleet-tools.js";
import type { ToolContext, ToolDefinition } from "../../../src/domain/tools/tool-definition.js";
import type { SshClient } from "../../../src/adapter/ssh-client.js";
import type { FtpClient } from "../../../src/adapter/ftp-client.js";
import type { RouterOSRestClient } from "../../../src/adapter/rest-client.js";
import type { RouterConfig } from "../../../src/types.js";
import type { AppConfig } from "../../../src/config/app-config.js";
import { MikroMCPError, ErrorCategory } from "../../../src/domain/errors/error-types.js";
import { forgetCredentials } from "../../../src/config/secrets.js";

vi.mock("../../../src/middleware/authz.js", () => ({
  checkAuthz: vi.fn(),
}));

vi.mock("../../../src/observability/audit-log.js", async (orig) => {
  const actual = await orig<typeof import("../../../src/observability/audit-log.js")>();
  return { ...actual, auditLog: vi.fn() };
});

vi.mock("../../../src/adapter/adapter-factory.js", () => ({
  createSshClient: vi.fn().mockReturnValue({}),
  createFtpClient: vi.fn().mockReturnValue({}),
  createSftpClient: vi.fn().mockReturnValue({}),
}));

vi.mock("../../../src/config/secrets.js", () => ({
  getCredentials: vi.fn().mockReturnValue({ username: "admin", password: "pass" }),
  forgetCredentials: vi.fn(),
}));

vi.mock("../../../src/domain/snapshot/snapshot-engine.js", () => ({
  takeSnapshot: vi.fn().mockResolvedValue({ id: "snap-1" }),
}));

vi.mock("../../../src/domain/snapshot/write-journal.js", () => ({
  recordAttempt: vi.fn().mockReturnValue("journal-1"),
  recordOutcome: vi.fn(),
}));

import { checkAuthz } from "../../../src/middleware/authz.js";
import { auditLog } from "../../../src/observability/audit-log.js";
import { takeSnapshot } from "../../../src/domain/snapshot/snapshot-engine.js";
import { recordAttempt, recordOutcome } from "../../../src/domain/snapshot/write-journal.js";

const mockReadTool: ToolDefinition = {
  name: "list_interfaces",
  title: "List Interfaces",
  description: "Test tool",
  inputSchema: z.object({ routerId: z.string() }).strict(),
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  handler: vi.fn().mockResolvedValue({ content: "ok", structuredContent: { interfaces: [] } }),
};

const mockDestructiveTool: ToolDefinition = {
  name: "reboot",
  title: "Reboot",
  description: "Reboot router",
  inputSchema: z.object({ routerId: z.string() }).strict(),
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  },
  handler: vi.fn(),
};

const mockWriteTool: ToolDefinition = {
  name: "manage_route",
  title: "Manage Route",
  description: "Write route",
  inputSchema: z.object({ routerId: z.string() }).strict(),
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  snapshotPaths: ["ip/route"],
  handler: vi.fn().mockResolvedValue({ content: "ok", structuredContent: { action: "created" } }),
};

const mockRunCommandTool: ToolDefinition = {
  name: "run_command",
  title: "Run Command",
  description: "Run a CLI command",
  inputSchema: z.object({ routerId: z.string() }).strict(),
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  },
  handler: vi.fn(),
};

/** Read-only by annotation, yet bulk_read refuses them because they generate traffic. */
const trafficTools: ToolDefinition[] = ["ping", "traceroute", "torch", "bandwidth_test"].map(
  (name) => ({
    name,
    title: name,
    description: "Traffic-generating diagnostic",
    inputSchema: z.object({ routerId: z.string() }).strict(),
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    handler: vi.fn(),
  }),
);

const fleetTools = createFleetTools([
  mockReadTool,
  mockDestructiveTool,
  mockWriteTool,
  mockRunCommandTool,
  ...trafficTools,
]);
const healthTool = fleetTools.find((t) => t.name === "check_router_health")!;
const bulkTool = fleetTools.find((t) => t.name === "bulk_execute")!;
const bulkReadTool = fleetTools.find((t) => t.name === "bulk_read")!;
const listRoutersTool = fleetTools.find((t) => t.name === "list_routers")!;

function makeRouterConfig(id = "test-router", tags: string[] = []): RouterConfig {
  return {
    id,
    host: "192.168.1.1",
    port: 443,
    tls: { enabled: true, rejectUnauthorized: false },
    credentials: { source: "env", envPrefix: "ROUTER_TEST" },
    tags,
    rosVersion: "7",
  };
}

function makeContext(overrides: Partial<ToolContext> = {}): ToolContext {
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
    sshClient: {} as SshClient,
    ftpClient: {} as FtpClient,
    routerClient: {
      get: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ ".id": "*1" }),
      remove: vi.fn().mockResolvedValue(undefined),
    } as unknown as RouterOSRestClient,
    appConfig: {
      ssh: { commandTimeoutMs: 30000, maxOutputBytes: 524288 },
      circuitBreaker: { failureThreshold: 5, cooldownMs: 30_000 },
      retry: { maxRetries: 0, baseDelayMs: 0, maxDelayMs: 0 },
    } as unknown as AppConfig,
    circuitBreakers: new Map(),
    ...overrides,
  };
}

/** Two-step fleet confirmation: returns the token from the APPROVAL_REQUIRED first call. */
async function fleetToken(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  try {
    await bulkTool.handler(args, ctx);
  } catch (err) {
    return (err as MikroMCPError).details!.confirmationToken as string;
  }
  throw new Error("expected APPROVAL_REQUIRED");
}

function makeFleetContext(overrides: Partial<ToolContext> = {}): ToolContext {
  const mockRegistry = {
    getRouter: vi.fn().mockImplementation((id: string) => makeRouterConfig(id)),
    listRouters: vi
      .fn()
      .mockReturnValue([makeRouterConfig("r1"), makeRouterConfig("r2"), makeRouterConfig("r3")]),
    hasRouter: vi.fn().mockReturnValue(true),
  };
  const mockPool = {
    getClient: vi.fn().mockReturnValue({
      get: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ ".id": "*1" }),
    } as unknown as RouterOSRestClient),
  };
  return {
    ...makeContext(),
    routerRegistry: mockRegistry as unknown as ToolContext["routerRegistry"],
    connectionPool: mockPool as unknown as ToolContext["connectionPool"],
    ...overrides,
  };
}

describe("fleet-tools", () => {
  describe("metadata", () => {
    it("exports 4 tools", () => {
      expect(fleetTools).toHaveLength(4);
    });

    it("tool names are correct", () => {
      const names = fleetTools.map((t) => t.name);
      expect(names).toContain("check_router_health");
      expect(names).toContain("bulk_execute");
      expect(names).toContain("bulk_read");
      expect(names).toContain("list_routers");
    });

    it("check_router_health has readOnlyHint: true", () => {
      expect(healthTool.annotations.readOnlyHint).toBe(true);
      expect(healthTool.annotations.destructiveHint).toBe(false);
    });

    it("bulk_execute is a destructive write", () => {
      expect(bulkTool.annotations.readOnlyHint).toBe(false);
      expect(bulkTool.annotations.destructiveHint).toBe(true);
    });

    it("bulk_read is read-only, idempotent, and fleet-scoped", () => {
      expect(bulkReadTool.annotations.readOnlyHint).toBe(true);
      expect(bulkReadTool.annotations.destructiveHint).toBe(false);
      expect(bulkReadTool.annotations.idempotentHint).toBe(true);
      expect(bulkReadTool.skipRouterContext).toBe(true);
    });

    it("list_routers is read-only and fleet-scoped", () => {
      expect(listRoutersTool.annotations.readOnlyHint).toBe(true);
      expect(listRoutersTool.annotations.destructiveHint).toBe(false);
      expect(listRoutersTool.skipRouterContext).toBe(true);
    });
  });

  describe("list_routers", () => {
    function taggedRouter(
      id: string,
      tags: string[],
      overrides: Partial<RouterConfig> = {},
    ): RouterConfig {
      return { ...makeRouterConfig(id), tags, ...overrides };
    }

    function listCtx(routers: RouterConfig[], over: Partial<ToolContext> = {}): ToolContext {
      const registry = {
        listRouters: vi.fn((tags?: string[]) =>
          !tags || tags.length === 0
            ? routers
            : routers.filter((r) => tags.some((t) => r.tags.includes(t))),
        ),
        getRouter: vi.fn(),
        hasRouter: vi.fn(),
      };
      return {
        ...makeContext(),
        routerRegistry: registry as unknown as ToolContext["routerRegistry"],
        ...over,
      };
    }

    describe("rosVersionSeen (#152)", () => {
      beforeEach(() => clearRouterObservations());
      const rowOf = async (routers: RouterConfig[]) =>
        (
          (await listRoutersTool.handler({}, listCtx(routers))).structuredContent as {
            routers: Record<string, unknown>[];
          }
        ).routers[0];

      it("shows no observed version for a router nothing has reached", async () => {
        const row = await rowOf([taggedRouter("r1", [], { rosVersion: "7.20" })]);
        expect(row.rosVersion).toBe("7.20");
        expect(row).not.toHaveProperty("rosVersionSeen");
      });

      it("shows what check_router_health saw, next to the configured version", async () => {
        const router = taggedRouter("r1", [], { rosVersion: "7.20" });
        await healthTool.handler(
          { routerId: "r1" },
          makeContext({
            routerId: "r1",
            routerConfig: router,
            routerClient: {
              get: vi.fn().mockResolvedValue([{ version: "7.25 (stable)" }]),
            } as unknown as RouterOSRestClient,
          }),
        );
        const row = await rowOf([router]);
        expect(row.rosVersion).toBe("7.20");
        expect(row.rosVersionSeen).toBe("7.25 (stable)");
        expect(Date.parse(String(row.rosVersionSeenAt))).not.toBeNaN();
      });

      it("shows what get_system_status saw", async () => {
        const router = taggedRouter("r1", [], { rosVersion: "7.20" });
        await systemTools[0].handler(
          { routerId: "r1", sections: ["resource"] },
          makeContext({
            routerId: "r1",
            routerConfig: router,
            routerClient: {
              get: vi.fn().mockResolvedValue([{ version: "7.24.2 (stable)" }]),
            } as unknown as RouterOSRestClient,
          }),
        );
        expect((await rowOf([router])).rosVersionSeen).toBe("7.24.2 (stable)");
      });

      it("ignores an observation made on a different host", async () => {
        recordRouterVersion("r1", "192.0.2.50", "7.25");
        const row = await rowOf([taggedRouter("r1", [], { host: "192.0.2.51" })]);
        expect(row).not.toHaveProperty("rosVersionSeen");
      });

      it("never shows one for a SwOS switch", async () => {
        recordRouterVersion("sw", "192.0.2.60", "2.21");
        const row = await rowOf([
          taggedRouter("sw", [], { host: "192.0.2.60", deviceType: "swos", rosVersion: "swos" }),
        ]);
        expect(row).not.toHaveProperty("rosVersionSeen");
      });

      it("does not record a failed health check", async () => {
        const router = taggedRouter("r1", []);
        await healthTool.handler(
          { routerId: "r1" },
          makeContext({
            routerId: "r1",
            routerConfig: router,
            routerClient: {
              get: vi.fn().mockRejectedValue(new Error("down")),
            } as unknown as RouterOSRestClient,
          }),
        );
        expect(await rowOf([router])).not.toHaveProperty("rosVersionSeen");
      });
    });

    it("rejects unknown input fields (strict schema)", async () => {
      const ctx = listCtx([taggedRouter("r1", [])]);
      await expect(listRoutersTool.handler({ bogus: 1 }, ctx)).rejects.toThrow();
    });

    it("returns every configured router with the expected fields and no credentials", async () => {
      const routers = [
        taggedRouter("edge-1", ["edge", "prod"], {
          host: "10.0.0.1",
          port: 8443,
          rosVersion: "7.15",
        }),
        taggedRouter("core-1", ["core"], { tls: { enabled: false, rejectUnauthorized: false } }),
      ];
      const ctx = listCtx(routers, {
        appConfig: { defaultRouter: undefined } as unknown as AppConfig,
      });
      const result = await listRoutersTool.handler({}, ctx);
      const sc = result.structuredContent as Record<string, unknown>;
      const rows = sc.routers as Record<string, unknown>[];
      expect(sc.total).toBe(2);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toEqual({
        id: "edge-1",
        host: "10.0.0.1",
        port: 8443,
        deviceType: "routeros",
        tlsEnabled: true,
        tags: ["edge", "prod"],
        rosVersion: "7.15",
        isDefault: false,
      });
      expect(rows[1].tlsEnabled).toBe(false);
      const serialized = JSON.stringify(sc);
      expect(serialized).not.toContain("envPrefix");
      expect(serialized).not.toContain("credentials");
      expect(serialized).not.toContain("ROUTER_TEST");
    });

    it("flags rosVersion as config-time metadata that may be stale", async () => {
      const ctx = listCtx([taggedRouter("r1", [], { rosVersion: "7.15" })]);
      const result = await listRoutersTool.handler({}, ctx);
      const sc = result.structuredContent as Record<string, unknown>;
      expect(sc.note).toMatch(/routers\.yaml/);
      expect(sc.note).toMatch(/get_system_status/);
    });

    it("omits the rosVersion note when no RouterOS device is listed", async () => {
      const empty = await listRoutersTool.handler({}, listCtx([]));
      expect(empty.structuredContent).not.toHaveProperty("note");

      const switchOnly = listCtx([
        taggedRouter("sw1", [], { deviceType: "swos", rosVersion: "swos" }),
      ]);
      const swos = await listRoutersTool.handler({}, switchOnly);
      expect(swos.structuredContent).not.toHaveProperty("note");
    });

    it("marks the configured default router as isDefault", async () => {
      const ctx = listCtx([taggedRouter("r1", []), taggedRouter("r2", [])], {
        appConfig: { defaultRouter: "r2" } as unknown as AppConfig,
      });
      const result = await listRoutersTool.handler({}, ctx);
      const rows = (result.structuredContent as Record<string, unknown>).routers as Record<
        string,
        unknown
      >[];
      expect(rows.find((r) => r.id === "r1")!.isDefault).toBe(false);
      expect(rows.find((r) => r.id === "r2")!.isDefault).toBe(true);
    });

    it("treats the sole router as default when none is configured", async () => {
      const ctx = listCtx([taggedRouter("only-1", [])], {
        appConfig: { defaultRouter: undefined } as unknown as AppConfig,
      });
      const result = await listRoutersTool.handler({}, ctx);
      const rows = (result.structuredContent as Record<string, unknown>).routers as Record<
        string,
        unknown
      >[];
      expect(rows[0].isDefault).toBe(true);
    });

    it("passes the tags filter through to the registry", async () => {
      const routers = [taggedRouter("r1", ["edge"]), taggedRouter("r2", ["core"])];
      const ctx = listCtx(routers, {
        appConfig: { defaultRouter: undefined } as unknown as AppConfig,
      });
      const result = await listRoutersTool.handler({ tags: ["edge"] }, ctx);
      const rows = (result.structuredContent as Record<string, unknown>).routers as Record<
        string,
        unknown
      >[];
      expect(rows).toHaveLength(1);
      expect(rows[0].id).toBe("r1");
    });

    it("filters to the identity's allowedRouters (empty = all)", async () => {
      const routers = [taggedRouter("r1", []), taggedRouter("r2", []), taggedRouter("r3", [])];
      const ctx = listCtx(routers, {
        appConfig: { defaultRouter: undefined } as unknown as AppConfig,
        identity: {
          id: "scoped",
          role: "operator" as const,
          allowedRouters: ["r2"],
          allowedToolPatterns: [],
        },
      });
      const result = await listRoutersTool.handler({}, ctx);
      const sc = result.structuredContent as Record<string, unknown>;
      const rows = sc.routers as Record<string, unknown>[];
      expect(rows).toHaveLength(1);
      expect(rows[0].id).toBe("r2");
      expect(sc.total).toBe(1);
    });

    it("serializes itemized rows into content", async () => {
      const ctx = listCtx([taggedRouter("edge-1", ["edge"], { host: "10.0.0.1" })], {
        appConfig: { defaultRouter: "edge-1" } as unknown as AppConfig,
      });
      const result = await listRoutersTool.handler({}, ctx);
      expect(result.content).toContain("Routers: 1-1 of 1.");
      expect(result.content).toContain("id=edge-1");
      expect(result.content).toContain("host=10.0.0.1");
      expect(result.content).toContain("isDefault=true");
    });
  });

  describe("handler — check_router_health", () => {
    it("returns healthy when routerClient.get succeeds", async () => {
      const resource = {
        version: "7.14",
        uptime: "1d00:00:00",
        "cpu-load": "5",
        "free-memory": "100000",
        "total-memory": "500000",
      };
      const ctx = makeContext({
        routerClient: {
          get: vi.fn().mockResolvedValue([resource]),
        } as unknown as RouterOSRestClient,
      });

      const result = await healthTool.handler({ routerId: "test-router" }, ctx);

      expect(result.structuredContent).toMatchObject({
        routerId: "test-router",
        healthy: true,
        rosVersion: "7.14",
        uptime: "1d00:00:00",
        cpuLoad: "5",
        freeMemory: "100000",
        totalMemory: "500000",
      });
      expect(
        (result.structuredContent as Record<string, unknown>).latencyMs,
      ).toBeGreaterThanOrEqual(0);
      expect(result.content).toContain("is healthy");
    });

    // Some clients give the model only the text, and the description promises these.
    it("puts the version, uptime, CPU load and memory in the text", async () => {
      const ctx = makeContext({
        routerClient: {
          get: vi.fn().mockResolvedValue(
            fromWire([
              {
                version: "7.14",
                uptime: "1d00:00:00",
                "cpu-load": "0",
                "free-memory": "100000",
                "total-memory": "500000",
              },
            ]),
          ),
        } as unknown as RouterOSRestClient,
      });
      const result = await healthTool.handler({ routerId: "test-router" }, ctx);
      expect(result.content).toMatch(
        /^Router test-router is healthy \(\d+ms\): version 7\.14, uptime 1d00:00:00, CPU 0%, memory 100000 free of 500000$/,
      );
    });

    it("releases the pooled client and cached password when the router refuses the login", async () => {
      const removeClient = vi.fn();
      const ctx = makeContext({
        routerClient: {
          get: vi.fn().mockRejectedValue(
            new MikroMCPError({
              category: ErrorCategory.ROUTER_AUTH_FAILED,
              code: "HTTP_401",
              message: "auth failed",
              recoverability: { retryable: false, suggestedAction: "fix creds" },
            }),
          ),
        } as unknown as RouterOSRestClient,
        connectionPool: { removeClient } as unknown as ToolContext["connectionPool"],
      });

      const result = await healthTool.handler({ routerId: "test-router" }, ctx);

      expect(result.structuredContent).toMatchObject({ healthy: false });
      expect(removeClient).toHaveBeenCalledWith("test-router");
      expect(forgetCredentials).toHaveBeenCalledWith("test-router");
    });

    it("returns healthy=false (no throw) when routerClient.get throws", async () => {
      const ctx = makeContext({
        routerClient: {
          get: vi.fn().mockRejectedValue(new Error("Connection refused")),
        } as unknown as RouterOSRestClient,
      });

      const result = await healthTool.handler({ routerId: "test-router" }, ctx);

      expect(result.structuredContent).toMatchObject({
        routerId: "test-router",
        healthy: false,
        error: "Connection refused",
      });
      expect(result.content).toContain("is unhealthy");
    });
  });

  describe("handler — bulk_execute input validation", () => {
    it("throws VALIDATION when toolName is 'bulk_execute'", async () => {
      const ctx = makeFleetContext();
      await expect(
        bulkTool.handler({ toolName: "bulk_execute", routerIds: ["r1"], params: {} }, ctx),
      ).rejects.toMatchObject({
        category: ErrorCategory.VALIDATION,
        code: "BULK_SELF_REFERENCE",
      });
    });

    it("throws VALIDATION when toolName is 'check_router_health'", async () => {
      const ctx = makeFleetContext();
      await expect(
        bulkTool.handler({ toolName: "check_router_health", routerIds: ["r1"], params: {} }, ctx),
      ).rejects.toMatchObject({
        category: ErrorCategory.VALIDATION,
        code: "BULK_SELF_REFERENCE",
      });
    });

    it("throws VALIDATION when neither routerIds nor tags provided", async () => {
      const ctx = makeFleetContext();
      await expect(
        bulkTool.handler({ toolName: "list_interfaces", params: {} }, ctx),
      ).rejects.toMatchObject({ category: ErrorCategory.VALIDATION, code: "BULK_TARGET_REQUIRED" });
    });

    it("throws VALIDATION when both routerIds and tags are empty arrays", async () => {
      const ctx = makeFleetContext();
      await expect(
        bulkTool.handler({ toolName: "list_interfaces", routerIds: [], tags: [], params: {} }, ctx),
      ).rejects.toMatchObject({ category: ErrorCategory.VALIDATION, code: "BULK_TARGET_REQUIRED" });
    });

    it("throws VALIDATION when both routerIds and tags are non-empty", async () => {
      const ctx = makeFleetContext();
      await expect(
        bulkTool.handler(
          { toolName: "list_interfaces", routerIds: ["r1"], tags: ["tag1"], params: {} },
          ctx,
        ),
      ).rejects.toMatchObject({ category: ErrorCategory.VALIDATION, code: "BULK_TARGET_REQUIRED" });
    });

    it("accepts tags with empty routerIds array (MCP Inspector default)", async () => {
      const ctx = makeFleetContext();
      const result = await bulkTool.handler(
        { toolName: "list_interfaces", routerIds: [], tags: ["prod"], params: {} },
        ctx,
      );
      expect(result.structuredContent).toMatchObject({ totalRouters: expect.any(Number) });
    });
  });

  describe("handler — bulk_execute fan-out", () => {
    beforeEach(() => {
      vi.mocked(checkAuthz).mockReset();
      vi.mocked(mockReadTool.handler).mockReset();
      vi.mocked(mockReadTool.handler).mockResolvedValue({
        content: "ok",
        structuredContent: { interfaces: [] },
      });
    });

    it("fans out to 3 routers from routerIds", async () => {
      const ctx = makeFleetContext();
      const result = await bulkTool.handler(
        { toolName: "list_interfaces", routerIds: ["r1", "r2", "r3"], params: {}, concurrency: 5 },
        ctx,
      );

      expect(result.structuredContent).toMatchObject({
        toolName: "list_interfaces",
        totalRouters: 3,
        succeeded: 3,
        failed: 0,
      });
      const sc = result.structuredContent as Record<string, unknown>;
      expect((sc.results as unknown[]).length).toBe(3);
    });

    it("fans out to routers from tags", async () => {
      const mockRegistry = {
        getRouter: vi.fn(),
        listRouters: vi
          .fn()
          .mockReturnValue([makeRouterConfig("r1", ["edge"]), makeRouterConfig("r2", ["edge"])]),
        hasRouter: vi.fn(),
      };
      const mockPool = {
        getClient: vi.fn().mockReturnValue({
          get: vi.fn().mockResolvedValue([]),
        } as unknown as RouterOSRestClient),
      };
      const ctx = makeContext({
        routerRegistry: mockRegistry as unknown as ToolContext["routerRegistry"],
        connectionPool: mockPool as unknown as ToolContext["connectionPool"],
      });

      const result = await bulkTool.handler(
        { toolName: "list_interfaces", tags: ["edge"], params: {}, concurrency: 5 },
        ctx,
      );

      expect(result.structuredContent).toMatchObject({
        totalRouters: 2,
        succeeded: 2,
        failed: 0,
      });
      // ALL-tag targeting filters in the tool, so listRouters is called with no args.
      expect(mockRegistry.listRouters).toHaveBeenCalledWith();
    });

    it("targets only routers carrying ALL requested tags", async () => {
      const mockRegistry = {
        getRouter: vi.fn(),
        listRouters: vi
          .fn()
          .mockReturnValue([
            makeRouterConfig("r1", ["edge", "prod"]),
            makeRouterConfig("r2", ["edge"]),
            makeRouterConfig("r3", ["prod"]),
          ]),
        hasRouter: vi.fn(),
      };
      const mockPool = {
        getClient: vi.fn().mockReturnValue({
          get: vi.fn().mockResolvedValue([]),
        } as unknown as RouterOSRestClient),
      };
      const ctx = makeContext({
        routerRegistry: mockRegistry as unknown as ToolContext["routerRegistry"],
        connectionPool: mockPool as unknown as ToolContext["connectionPool"],
      });

      const result = await bulkTool.handler(
        { toolName: "list_interfaces", tags: ["edge", "prod"], params: {}, concurrency: 5 },
        ctx,
      );

      // Only r1 has both edge and prod.
      expect(result.structuredContent).toMatchObject({ totalRouters: 1, succeeded: 1 });
      expect(
        (result.structuredContent as { results: Array<{ routerId: string }> }).results[0].routerId,
      ).toBe("r1");
    });

    it("unknown routerIds appear as status:error in results", async () => {
      const mockRegistry = {
        getRouter: vi.fn().mockImplementation(() => {
          throw new Error("not found");
        }),
        listRouters: vi.fn().mockReturnValue([]),
        hasRouter: vi.fn(),
      };
      const ctx = makeContext({
        routerRegistry: mockRegistry as unknown as ToolContext["routerRegistry"],
        connectionPool: {} as unknown as ToolContext["connectionPool"],
      });

      const result = await bulkTool.handler(
        { toolName: "list_interfaces", routerIds: ["asghar", "akbar"], params: {} },
        ctx,
      );

      expect(result.structuredContent).toMatchObject({
        totalRouters: 2,
        succeeded: 0,
        failed: 2,
      });
      const results = result.structuredContent.results as Array<{
        routerId: string;
        status: string;
        error: string;
      }>;
      expect(results).toHaveLength(2);
      expect(results[0]).toMatchObject({ routerId: "asghar", status: "error" });
      expect(results[1]).toMatchObject({ routerId: "akbar", status: "error" });
    });

    it("releases a router's pooled client and cached password when its login is refused", async () => {
      vi.mocked(mockReadTool.handler).mockImplementation(async (_p, routerCtx) => {
        if (routerCtx.routerId === "r1") {
          throw new MikroMCPError({
            category: ErrorCategory.ROUTER_AUTH_FAILED,
            code: "HTTP_401",
            message: "auth failed",
            recoverability: { retryable: false, suggestedAction: "fix creds" },
          });
        }
        return { content: "ok", structuredContent: {} };
      });
      const removeClient = vi.fn();
      const ctx = makeFleetContext();
      (ctx.connectionPool as unknown as { removeClient: unknown }).removeClient = removeClient;

      const result = await bulkReadTool.handler(
        { toolName: "list_interfaces", routerIds: ["r1", "r2"], params: {} },
        ctx,
      );

      expect(result.structuredContent).toMatchObject({ succeeded: 1, failed: 1 });
      expect(removeClient).toHaveBeenCalledTimes(1);
      expect(removeClient).toHaveBeenCalledWith("r1");
      expect(forgetCredentials).toHaveBeenCalledWith("r1");
      expect(forgetCredentials).not.toHaveBeenCalledWith("r2");
    });

    it("auth failure per router yields error status for that router", async () => {
      vi.mocked(checkAuthz).mockImplementationOnce(() => {
        throw new MikroMCPError({
          category: ErrorCategory.PERMISSION_DENIED,
          code: "ROUTER_NOT_ALLOWED",
          message: "not allowed",
          recoverability: { retryable: false, suggestedAction: "n/a" },
        });
      });

      const mockPool = {
        getClient: vi.fn().mockReturnValue({
          get: vi.fn().mockResolvedValue([]),
        } as unknown as RouterOSRestClient),
      };
      const mockRegistry = {
        getRouter: vi.fn().mockImplementation((id: string) => makeRouterConfig(id)),
        listRouters: vi.fn(),
        hasRouter: vi.fn(),
      };
      const ctx = makeContext({
        routerRegistry: mockRegistry as unknown as ToolContext["routerRegistry"],
        connectionPool: mockPool as unknown as ToolContext["connectionPool"],
      });

      const result = await bulkTool.handler(
        { toolName: "list_interfaces", routerIds: ["r1", "r2"], params: {}, concurrency: 5 },
        ctx,
      );

      const sc = result.structuredContent as {
        succeeded: number;
        failed: number;
        results: Array<{ routerId: string; status: string }>;
      };
      expect(sc.failed).toBe(1);
      expect(sc.succeeded).toBe(1);
      const failedResult = sc.results.find((r) => r.status === "error");
      expect(failedResult).toBeDefined();
      expect(failedResult!.routerId).toBe("r1");
    });

    it("partial tool handler failures produce correct succeeded/failed counts", async () => {
      vi.mocked(mockReadTool.handler)
        .mockResolvedValueOnce({ content: "ok", structuredContent: {} })
        .mockRejectedValueOnce(new Error("timeout"))
        .mockResolvedValueOnce({ content: "ok", structuredContent: {} });

      const ctx = makeFleetContext();
      const result = await bulkTool.handler(
        { toolName: "list_interfaces", routerIds: ["r1", "r2", "r3"], params: {}, concurrency: 5 },
        ctx,
      );

      expect(result.structuredContent).toMatchObject({
        totalRouters: 3,
        succeeded: 2,
        failed: 1,
      });
    });

    // Some clients give the model only the text, so each router's own result must be in it.
    it("puts each router's result text, or its error, in the text content", async () => {
      vi.mocked(mockReadTool.handler)
        .mockResolvedValueOnce({ content: "ether1 running\nether2 down", structuredContent: {} })
        .mockRejectedValueOnce(new Error("timeout"));

      const ctx = makeFleetContext();
      const result = await bulkTool.handler(
        { toolName: "list_interfaces", routerIds: ["r1", "r2"], params: {}, concurrency: 1 },
        ctx,
      );

      expect(result.content).toContain("1 succeeded, 1 failed");
      expect(result.content).toContain("[r1] ok\n  ether1 running\n  ether2 down");
      expect(result.content).toContain("[r2] error: timeout");
    });

    it("lists a dry run's diff in the router's block", async () => {
      vi.mocked(mockReadTool.handler).mockResolvedValueOnce({
        content: "Dry run: Would update X.",
        structuredContent: {
          action: "dry_run",
          diff: [{ property: "mtu", before: "1500", after: "9000" }],
        },
      });
      const result = await bulkTool.handler(
        { toolName: "list_interfaces", routerIds: ["r1"], params: {}, concurrency: 1 },
        makeFleetContext(),
      );
      expect(result.content).toContain(
        "[r1] ok\n  Dry run: Would update X.\n  Changes:\n    mtu: 1500 → 9000",
      );
    });

    it("emits audit events for the fan-out and per router", async () => {
      vi.mocked(auditLog).mockClear();
      vi.mocked(mockReadTool.handler).mockResolvedValue({ content: "ok", structuredContent: {} });

      const mockRegistry = {
        getRouter: vi.fn().mockImplementation((id: string) => makeRouterConfig(id)),
        listRouters: vi.fn(),
        hasRouter: vi.fn(),
      };
      const mockPool = {
        getClient: vi.fn().mockReturnValue({
          get: vi.fn().mockResolvedValue([]),
        } as unknown as RouterOSRestClient),
      };
      const ctx = makeContext({
        routerRegistry: mockRegistry as unknown as ToolContext["routerRegistry"],
        connectionPool: mockPool as unknown as ToolContext["connectionPool"],
      });

      await bulkTool.handler(
        { toolName: "list_interfaces", routerIds: ["r1", "r2"], params: {}, concurrency: 5 },
        ctx,
      );

      const calls = vi.mocked(auditLog).mock.calls.map((c) => c[0]);

      // Overall attempt event
      expect(calls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ tool: "bulk_execute", phase: "attempt" }),
        ]),
      );

      // Overall success event
      expect(calls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ tool: "bulk_execute", phase: "success" }),
        ]),
      );

      // Per-router events — one per router with the router's id, tool, and phase
      expect(calls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ tool: "list_interfaces", routerId: "r1", phase: "success" }),
        ]),
      );
      expect(calls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ tool: "list_interfaces", routerId: "r2", phase: "success" }),
        ]),
      );
    });

    it("respects concurrency limit by batching", async () => {
      // With concurrency=2 and 4 routers, should batch into 2 groups of 2
      const mockPool = {
        getClient: vi.fn().mockReturnValue({
          get: vi.fn().mockResolvedValue([]),
        } as unknown as RouterOSRestClient),
      };
      const mockRegistry = {
        getRouter: vi.fn().mockImplementation((id: string) => makeRouterConfig(id)),
        listRouters: vi.fn(),
        hasRouter: vi.fn(),
      };
      const ctx = makeContext({
        routerRegistry: mockRegistry as unknown as ToolContext["routerRegistry"],
        connectionPool: mockPool as unknown as ToolContext["connectionPool"],
      });

      const result = await bulkTool.handler(
        {
          toolName: "list_interfaces",
          routerIds: ["r1", "r2", "r3", "r4"],
          params: {},
          concurrency: 2,
        },
        ctx,
      );

      expect(result.structuredContent).toMatchObject({
        totalRouters: 4,
        succeeded: 4,
        failed: 0,
      });
    });
  });

  describe("handler — bulk_execute snapshot & journal", () => {
    beforeEach(() => {
      vi.mocked(takeSnapshot).mockClear();
      vi.mocked(recordAttempt).mockClear();
      vi.mocked(recordOutcome).mockClear();
      vi.mocked(mockWriteTool.handler).mockReset();
      vi.mocked(mockWriteTool.handler).mockResolvedValue({
        content: "ok",
        structuredContent: { action: "created" },
      });
    });

    function writeFleetContext(): ToolContext {
      return makeFleetContext({
        appConfig: {
          ssh: { commandTimeoutMs: 30000, maxOutputBytes: 524288 },
          snapshotDir: "/tmp/snaps",
          journalPath: "/tmp/journal.ndjson",
          circuitBreaker: { failureThreshold: 5, cooldownMs: 30_000 },
          retry: { maxRetries: 0, baseDelayMs: 0, maxDelayMs: 0 },
        } as unknown as AppConfig,
      });
    }

    it("refuses with CONFIRMATION_STATE_CHANGED when a router's state moved after the token", async () => {
      const routes = {
        records: [{ ".id": "*1", "dst-address": "10.0.0.0/8", gateway: "1.1.1.1" }],
      };
      const client = { get: vi.fn(async () => routes.records) };
      const ctx = makeFleetContext({
        ...writeFleetContext(),
        connectionPool: {
          getClient: vi.fn().mockReturnValue(client),
        } as unknown as ToolContext["connectionPool"],
      });
      const args = {
        toolName: "manage_route",
        routerIds: ["r1", "r2"],
        params: {},
        concurrency: 5,
      };
      const token = await fleetToken(args, ctx);

      routes.records = [{ ...routes.records[0], gateway: "9.9.9.9" }];

      await expect(
        bulkTool.handler({ ...args, confirmationToken: token }, ctx),
      ).rejects.toMatchObject({ code: "CONFIRMATION_STATE_CHANGED" });
      expect(mockWriteTool.handler).not.toHaveBeenCalled();
    });

    it("skips, rather than writes, a router whose state could not be read either time", async () => {
      const healthy = { get: vi.fn().mockResolvedValue([]) };
      const down = { get: vi.fn().mockRejectedValue(new Error("unreachable")) };
      const ctx = makeFleetContext({
        ...writeFleetContext(),
        connectionPool: {
          getClient: vi.fn((router: RouterConfig) => (router.id === "r2" ? down : healthy)),
        } as unknown as ToolContext["connectionPool"],
      });
      const args = {
        toolName: "manage_route",
        routerIds: ["r1", "r2"],
        params: {},
        concurrency: 5,
      };

      let token = "";
      try {
        await bulkTool.handler(args, ctx);
      } catch (err) {
        const details = (err as MikroMCPError).details!;
        expect(details.unreadableRouterIds).toEqual(["r2"]);
        token = details.confirmationToken as string;
      }
      const result = await bulkTool.handler({ ...args, confirmationToken: token }, ctx);

      const calledFor = vi.mocked(mockWriteTool.handler).mock.calls.map((c) => c[1].routerId);
      expect(calledFor).toEqual(["r1"]);
      expect(JSON.stringify(result.structuredContent)).toContain("STATE_UNREADABLE");
    });

    it("reads fingerprint state no more than `concurrency` routers at a time", async () => {
      let inFlight = 0;
      let peak = 0;
      const client = {
        get: vi.fn(async () => {
          inFlight++;
          peak = Math.max(peak, inFlight);
          await new Promise((r) => setTimeout(r, 2));
          inFlight--;
          return [];
        }),
      };
      const ctx = makeFleetContext({
        ...writeFleetContext(),
        connectionPool: {
          getClient: vi.fn().mockReturnValue(client),
        } as unknown as ToolContext["connectionPool"],
      });
      await fleetToken(
        { toolName: "manage_route", routerIds: ["r1", "r2", "r3"], params: {}, concurrency: 1 },
        ctx,
      );
      expect(client.get).toHaveBeenCalledTimes(3);
      expect(peak).toBe(1);
    });

    it("snapshots and journals each router for a write tool", async () => {
      const ctx = writeFleetContext();
      const args = {
        toolName: "manage_route",
        routerIds: ["r1", "r2"],
        params: {},
        concurrency: 5,
      };
      await bulkTool.handler({ ...args, confirmationToken: await fleetToken(args, ctx) }, ctx);

      expect(vi.mocked(takeSnapshot)).toHaveBeenCalledTimes(2);
      expect(vi.mocked(recordAttempt)).toHaveBeenCalledTimes(2);
      expect(vi.mocked(recordOutcome)).toHaveBeenCalledTimes(2);
      expect(vi.mocked(recordOutcome).mock.calls.every((c) => c[0].phase === "success")).toBe(true);
    });

    it("logs and journals each router's parameters through the inner tool's redaction", async () => {
      vi.mocked(auditLog).mockClear();
      mockWriteTool.redactParams = (params) => ({ ...params, config: "<withheld>" });
      try {
        vi.mocked(mockWriteTool.handler).mockRejectedValueOnce(new Error("boom"));
        const ctx = writeFleetContext();
        const args = {
          toolName: "manage_route",
          routerIds: ["r1", "r2"],
          params: { config: "community: s3cr3t" },
          concurrency: 5,
        };
        await bulkTool.handler({ ...args, confirmationToken: await fleetToken(args, ctx) }, ctx);
      } finally {
        delete mockWriteTool.redactParams;
      }
      const journaled = vi.mocked(recordAttempt).mock.calls.map((c) => c[0].params);
      expect(journaled).toHaveLength(2);
      const audited = vi.mocked(auditLog).mock.calls.map((c) => c[0]);
      expect(audited.map((e) => e.phase)).toEqual(
        expect.arrayContaining(["attempt", "success", "failure"]),
      );
      expect(JSON.stringify([journaled, audited])).not.toContain("s3cr3t");
      // The handler still got the real parameters.
      expect(vi.mocked(mockWriteTool.handler).mock.calls[0][0]).toMatchObject({
        config: "community: s3cr3t",
      });
    });

    it("tells the inner tool what was snapshotted before it ran", async () => {
      vi.mocked(takeSnapshot).mockRejectedValueOnce(new Error("unreachable"));
      const ctx = writeFleetContext();
      const args = {
        toolName: "manage_route",
        routerIds: ["r1", "r2"],
        params: {},
        concurrency: 1,
      };
      await bulkTool.handler({ ...args, confirmationToken: await fleetToken(args, ctx) }, ctx);
      const seen = vi.mocked(mockWriteTool.handler).mock.calls.map((c) => c[1].snapshots);
      expect(seen).toEqual([
        { taken: [], failed: ["ip/route"] },
        { taken: ["ip/route"], failed: [] },
      ]);
    });

    it("gives each written router's journal ID in the text and the result", async () => {
      const ctx = writeFleetContext();
      const args = { toolName: "manage_route", routerIds: ["r1"], params: {}, concurrency: 5 };
      const result = await bulkTool.handler(
        { ...args, confirmationToken: await fleetToken(args, ctx) },
        ctx,
      );
      const [r1] = (result.structuredContent as { results: Record<string, unknown>[] }).results;
      expect(r1.journalId).toBe("journal-1");
      expect(result.content).toContain(
        "[r1] ok\n  ok\n  Journal ID: journal-1 (pass to rollback_change to undo).",
      );
    });

    it("gives no journal ID for a router whose snapshot failed: there is nothing to restore", async () => {
      vi.mocked(takeSnapshot).mockRejectedValueOnce(new Error("unreachable"));
      const ctx = writeFleetContext();
      const args = { toolName: "manage_route", routerIds: ["r1"], params: {}, concurrency: 5 };
      const result = await bulkTool.handler(
        { ...args, confirmationToken: await fleetToken(args, ctx) },
        ctx,
      );
      const [r1] = (result.structuredContent as { results: Record<string, unknown>[] }).results;
      expect(r1.journalId).toBeUndefined();
      expect(result.content).not.toContain("Journal ID");
    });

    it("records a failure outcome when the write tool throws", async () => {
      vi.mocked(mockWriteTool.handler).mockRejectedValueOnce(new Error("boom"));
      const ctx = writeFleetContext();
      const args = { toolName: "manage_route", routerIds: ["r1"], params: {}, concurrency: 5 };
      await bulkTool.handler({ ...args, confirmationToken: await fleetToken(args, ctx) }, ctx);

      expect(vi.mocked(recordOutcome)).toHaveBeenCalledWith(
        expect.objectContaining({ phase: "failure", outcome: "boom" }),
      );
    });

    it("does not snapshot or journal a read-only tool", async () => {
      const ctx = writeFleetContext();
      await bulkTool.handler(
        { toolName: "list_interfaces", routerIds: ["r1"], params: {}, concurrency: 5 },
        ctx,
      );

      expect(vi.mocked(takeSnapshot)).not.toHaveBeenCalled();
      expect(vi.mocked(recordAttempt)).not.toHaveBeenCalled();
    });

    it("blocks a destructive fan-out to a router outside its maintenance window", async () => {
      vi.mocked(mockDestructiveTool.handler).mockResolvedValue({
        content: "ok",
        structuredContent: {},
      });
      // A window closed at the current instant (only open Mondays 03:00-04:00 UTC).
      const gatedRouter = {
        ...makeRouterConfig("r1"),
        maintenanceWindows: [
          { days: ["Mon"], startTime: "03:00", endTime: "04:00", timezone: "UTC" },
        ],
      } as unknown as RouterConfig;
      const mockRegistry = {
        getRouter: vi.fn().mockReturnValue(gatedRouter),
        listRouters: vi.fn().mockReturnValue([gatedRouter]),
        hasRouter: vi.fn().mockReturnValue(true),
      };
      const ctx = makeFleetContext({
        routerRegistry: mockRegistry as unknown as ToolContext["routerRegistry"],
        appConfig: {
          ssh: { commandTimeoutMs: 30000, maxOutputBytes: 524288 },
          circuitBreaker: { failureThreshold: 5, cooldownMs: 30_000 },
          retry: { maxRetries: 0, baseDelayMs: 0, maxDelayMs: 0 },
          confirmationSecret: "fleet-secret",
        } as unknown as AppConfig,
      });

      // Two-step: first call yields the fleet confirmation token.
      let token = "";
      try {
        await bulkTool.handler({ toolName: "reboot", routerIds: ["r1"], params: {} }, ctx);
      } catch (err) {
        token = (err as { details: Record<string, unknown> }).details.confirmationToken as string;
      }
      const result = await bulkTool.handler(
        { toolName: "reboot", routerIds: ["r1"], params: {}, confirmationToken: token },
        ctx,
      );

      const sc = result.structuredContent as {
        failed: number;
        results: Array<{ status: string; error?: string }>;
      };
      expect(sc.failed).toBe(1);
      expect(sc.results[0].status).toBe("error");
      expect(sc.results[0].error).toMatch(/maintenance/i);
    });
  });

  describe("handler — bulk_execute write confirmation", () => {
    function makeFleetContextWithSecret(secret: string | undefined): ToolContext {
      return makeFleetContext({
        appConfig: {
          ssh: { commandTimeoutMs: 30000, maxOutputBytes: 524288 },
          confirmationSecret: secret,
          circuitBreaker: { failureThreshold: 5, cooldownMs: 30_000 },
          retry: { maxRetries: 0, baseDelayMs: 0, maxDelayMs: 0 },
        } as unknown as AppConfig,
      });
    }

    it("returns APPROVAL_REQUIRED with a confirmationToken when no token is provided and secret is set", async () => {
      const ctx = makeFleetContextWithSecret("fleet-secret");
      await expect(
        bulkTool.handler({ toolName: "reboot", routerIds: ["r1", "r2"], params: {} }, ctx),
      ).rejects.toMatchObject({
        category: ErrorCategory.APPROVAL_REQUIRED,
        code: "FLEET_CONFIRMATION_REQUIRED",
        details: expect.objectContaining({ confirmationToken: expect.any(String) }),
      });
    });

    it("fans out the destructive tool when the correct token is provided", async () => {
      vi.mocked(mockDestructiveTool.handler).mockResolvedValue({
        content: "rebooted",
        structuredContent: {},
      });

      const ctx = makeFleetContextWithSecret("fleet-secret");

      // First call — get the token
      let token = "";
      try {
        await bulkTool.handler({ toolName: "reboot", routerIds: ["r1", "r2"], params: {} }, ctx);
      } catch (err) {
        token = (err as MikroMCPError).details!.confirmationToken as string;
      }
      expect(token).toBeTruthy();

      // Second call — re-use same context with matching pool/registry
      const ctx2 = makeFleetContextWithSecret("fleet-secret");
      const result = await bulkTool.handler(
        { toolName: "reboot", routerIds: ["r1", "r2"], params: {}, confirmationToken: token },
        ctx2,
      );

      expect(result.structuredContent).toMatchObject({
        toolName: "reboot",
        totalRouters: 2,
        succeeded: 2,
        failed: 0,
      });
      expect(mockDestructiveTool.handler).toHaveBeenCalledTimes(2);
    });

    it("still gates a fan-out when confirmationSecret is not configured", async () => {
      vi.mocked(mockDestructiveTool.handler).mockResolvedValue({
        content: "ok",
        structuredContent: {},
      });
      const ctx = makeFleetContextWithSecret(undefined);
      const args = { toolName: "reboot", routerIds: ["r1"], params: {} };

      await expect(bulkTool.handler(args, ctx)).rejects.toMatchObject({
        category: ErrorCategory.APPROVAL_REQUIRED,
        code: "FLEET_CONFIRMATION_REQUIRED",
      });
      const result = await bulkTool.handler(
        { ...args, confirmationToken: await fleetToken(args, ctx) },
        ctx,
      );
      expect(result.structuredContent).toMatchObject({ succeeded: 1, failed: 0 });
    });

    it("gates a non-destructive write tool", async () => {
      vi.mocked(mockWriteTool.handler).mockClear();
      const ctx = makeFleetContextWithSecret("fleet-secret");
      await expect(
        bulkTool.handler({ toolName: "manage_route", routerIds: ["r1", "r2"], params: {} }, ctx),
      ).rejects.toMatchObject({
        category: ErrorCategory.APPROVAL_REQUIRED,
        code: "FLEET_CONFIRMATION_REQUIRED",
      });
      expect(mockWriteTool.handler).not.toHaveBeenCalled();
    });

    it("fans out a read-only tool without a token", async () => {
      const ctx = makeFleetContextWithSecret("fleet-secret");
      const result = await bulkTool.handler(
        { toolName: "list_interfaces", routerIds: ["r1"], params: {} },
        ctx,
      );
      expect(result.structuredContent).toMatchObject({ totalRouters: 1 });
    });
  });

  describe("bulk_read input schema", () => {
    it("rejects confirmationToken (strict schema, no confirmation flow)", () => {
      expect(() =>
        bulkReadTool.inputSchema.parse({
          toolName: "list_interfaces",
          routerIds: ["r1"],
          params: {},
          confirmationToken: "t",
        }),
      ).toThrow();
    });

    it("defaults concurrency to 5 and rejects values above 20", () => {
      const parsed = bulkReadTool.inputSchema.parse({
        toolName: "list_interfaces",
        tags: ["edge"],
        params: {},
      }) as { concurrency: number };
      expect(parsed.concurrency).toBe(5);
      expect(() =>
        bulkReadTool.inputSchema.parse({
          toolName: "list_interfaces",
          tags: ["edge"],
          params: {},
          concurrency: 21,
        }),
      ).toThrow();
    });
  });

  describe("handler — bulk_read refusals", () => {
    beforeEach(() => {
      vi.mocked(mockWriteTool.handler).mockClear();
      vi.mocked(mockRunCommandTool.handler).mockClear();
      vi.mocked(mockDestructiveTool.handler).mockClear();
      for (const t of trafficTools) vi.mocked(t.handler).mockClear();
    });

    it.each(["manage_route", "reboot", "run_command"])(
      "refuses the write tool %s before touching any router",
      async (toolName) => {
        const ctx = makeFleetContext();
        await expect(
          bulkReadTool.handler({ toolName, routerIds: ["r1", "r2"], params: {} }, ctx),
        ).rejects.toMatchObject({
          category: ErrorCategory.VALIDATION,
          code: "BULK_READ_TOOL_NOT_READ_ONLY",
          recoverability: expect.objectContaining({ alternativeTools: ["bulk_execute"] }),
        });
        expect(ctx.routerRegistry!.getRouter).not.toHaveBeenCalled();
        const inner = [mockWriteTool, mockDestructiveTool, mockRunCommandTool].find(
          (t) => t.name === toolName,
        )!;
        expect(inner.handler).not.toHaveBeenCalled();
      },
    );

    it.each(["ping", "traceroute", "torch", "bandwidth_test"])(
      "refuses the read-only but traffic-generating %s",
      async (toolName) => {
        const ctx = makeFleetContext();
        await expect(
          bulkReadTool.handler({ toolName, tags: ["edge"], params: {} }, ctx),
        ).rejects.toMatchObject({
          category: ErrorCategory.VALIDATION,
          code: "BULK_READ_TOOL_NOT_READ_ONLY",
          message: expect.stringMatching(/traffic/),
        });
        expect(trafficTools.find((t) => t.name === toolName)!.handler).not.toHaveBeenCalled();
      },
    );

    it.each(["bulk_read", "bulk_execute", "check_router_health"])(
      "refuses the fleet tool %s as BULK_SELF_REFERENCE",
      async (toolName) => {
        const ctx = makeFleetContext();
        await expect(
          bulkReadTool.handler({ toolName, routerIds: ["r1"], params: {} }, ctx),
        ).rejects.toMatchObject({
          category: ErrorCategory.VALIDATION,
          code: "BULK_SELF_REFERENCE",
        });
      },
    );

    it("returns TOOL_NOT_FOUND for an unknown tool", async () => {
      const ctx = makeFleetContext();
      await expect(
        bulkReadTool.handler({ toolName: "no_such_tool", routerIds: ["r1"], params: {} }, ctx),
      ).rejects.toMatchObject({ category: ErrorCategory.NOT_FOUND, code: "TOOL_NOT_FOUND" });
    });

    it("requires exactly one of routerIds or tags", async () => {
      const ctx = makeFleetContext();
      await expect(
        bulkReadTool.handler({ toolName: "list_interfaces", params: {} }, ctx),
      ).rejects.toMatchObject({ code: "BULK_TARGET_REQUIRED" });
      await expect(
        bulkReadTool.handler(
          { toolName: "list_interfaces", routerIds: ["r1"], tags: ["edge"], params: {} },
          ctx,
        ),
      ).rejects.toMatchObject({ code: "BULK_TARGET_REQUIRED" });
    });
  });

  describe("handler — bulk_read fan-out", () => {
    beforeEach(() => {
      vi.mocked(checkAuthz).mockReset();
      vi.mocked(auditLog).mockClear();
      vi.mocked(takeSnapshot).mockClear();
      vi.mocked(recordAttempt).mockClear();
      vi.mocked(mockReadTool.handler).mockReset();
      vi.mocked(mockReadTool.handler).mockResolvedValue({
        content: "ok",
        structuredContent: { interfaces: [] },
      });
    });

    it("reads from every router in routerIds, injecting routerId into params", async () => {
      const ctx = makeFleetContext();
      const result = await bulkReadTool.handler(
        { toolName: "list_interfaces", routerIds: ["r1", "r2", "r3"], params: { type: "ether" } },
        ctx,
      );

      expect(result.structuredContent).toMatchObject({
        toolName: "list_interfaces",
        totalRouters: 3,
        succeeded: 3,
        failed: 0,
      });
      const calls = vi.mocked(mockReadTool.handler).mock.calls.map((c) => c[0]);
      expect(calls).toEqual(
        expect.arrayContaining([
          { type: "ether", routerId: "r1" },
          { type: "ether", routerId: "r2" },
          { type: "ether", routerId: "r3" },
        ]),
      );
    });

    it("targets only routers carrying ALL requested tags", async () => {
      const ctx = makeFleetContext({
        routerRegistry: {
          getRouter: vi.fn(),
          listRouters: vi
            .fn()
            .mockReturnValue([
              makeRouterConfig("r1", ["home", "cap"]),
              makeRouterConfig("r2", ["home"]),
              makeRouterConfig("r3", ["cap"]),
            ]),
          hasRouter: vi.fn(),
        } as unknown as ToolContext["routerRegistry"],
      });

      const home = await bulkReadTool.handler(
        { toolName: "list_interfaces", tags: ["home"], params: {} },
        ctx,
      );
      expect(home.structuredContent).toMatchObject({ totalRouters: 2, succeeded: 2 });

      const homeCap = await bulkReadTool.handler(
        { toolName: "list_interfaces", tags: ["home", "cap"], params: {} },
        ctx,
      );
      const results = (homeCap.structuredContent as { results: Array<{ routerId: string }> })
        .results;
      expect(results.map((r) => r.routerId)).toEqual(["r1"]);
    });

    it("keeps reading the other routers when one fails or is unknown", async () => {
      vi.mocked(mockReadTool.handler)
        .mockResolvedValueOnce({ content: "ok", structuredContent: {} })
        .mockRejectedValueOnce(new Error("connect EHOSTUNREACH"))
        .mockResolvedValueOnce({ content: "ok", structuredContent: {} });
      const ctx = makeFleetContext({
        routerRegistry: {
          getRouter: vi.fn().mockImplementation((id: string) => {
            if (id === "ghost") throw new Error("not found");
            return makeRouterConfig(id);
          }),
          listRouters: vi.fn(),
          hasRouter: vi.fn(),
        } as unknown as ToolContext["routerRegistry"],
      });

      const result = await bulkReadTool.handler(
        { toolName: "list_interfaces", routerIds: ["r1", "r2", "ghost", "r3"], params: {} },
        ctx,
      );

      const sc = result.structuredContent as {
        totalRouters: number;
        succeeded: number;
        failed: number;
        results: Array<{ routerId: string; status: string; error?: string }>;
      };
      expect(sc).toMatchObject({ totalRouters: 4, succeeded: 2, failed: 2 });
      expect(sc.results.find((r) => r.routerId === "ghost")).toMatchObject({ status: "error" });
      expect(sc.results.find((r) => r.routerId === "r2")).toMatchObject({
        status: "error",
        error: "connect EHOSTUNREACH",
      });
    });

    it("reports a per-router authz denial without failing the call", async () => {
      vi.mocked(checkAuthz).mockImplementation((_identity, _tool, routerId) => {
        if (routerId === "r2") {
          throw new MikroMCPError({
            category: ErrorCategory.PERMISSION_DENIED,
            code: "ROUTER_NOT_ALLOWED",
            message: "not allowed",
            recoverability: { retryable: false, suggestedAction: "n/a" },
          });
        }
      });
      const ctx = makeFleetContext();
      const result = await bulkReadTool.handler(
        { toolName: "list_interfaces", routerIds: ["r1", "r2"], params: {} },
        ctx,
      );

      expect(result.structuredContent).toMatchObject({ succeeded: 1, failed: 1 });
      expect(vi.mocked(checkAuthz)).toHaveBeenCalledWith(ctx.identity, "list_interfaces", "r2");
    });

    it("takes no snapshot, writes no journal entry, and emits no audit events", async () => {
      const ctx = makeFleetContext({
        appConfig: {
          ssh: { commandTimeoutMs: 30000, maxOutputBytes: 524288 },
          snapshotDir: "/tmp/snaps",
          journalPath: "/tmp/journal.ndjson",
          auditLogPath: "/tmp/audit.ndjson",
          circuitBreaker: { failureThreshold: 5, cooldownMs: 30_000 },
          retry: { maxRetries: 0, baseDelayMs: 0, maxDelayMs: 0 },
        } as unknown as AppConfig,
      });
      await bulkReadTool.handler(
        { toolName: "list_interfaces", routerIds: ["r1", "r2"], params: {} },
        ctx,
      );

      expect(vi.mocked(takeSnapshot)).not.toHaveBeenCalled();
      expect(vi.mocked(recordAttempt)).not.toHaveBeenCalled();
      expect(vi.mocked(auditLog)).not.toHaveBeenCalled();
    });
  });
});
