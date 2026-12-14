import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { executeToolCall, type ToolExecutorDeps } from "../../../src/mcp/tool-executor.js";
import type { ToolDefinition } from "../../../src/domain/tools/tool-definition.js";
import { MikroMCPError, ErrorCategory } from "../../../src/domain/errors/error-types.js";
import { createSshClient } from "../../../src/adapter/adapter-factory.js";
import { diagnosticTools } from "../../../src/domain/tools/diagnostic-tools.js";
import { firewallTools } from "../../../src/domain/tools/firewall-tools.js";
import { dhcpTools } from "../../../src/domain/tools/dhcp-tools.js";
import { addressListTools } from "../../../src/domain/tools/address-list-tools.js";
import { fromWire, type WireRecord } from "../helpers/wire.js";
import { takeSnapshot } from "../../../src/domain/snapshot/snapshot-engine.js";
import { recordAttempt, recordOutcome } from "../../../src/domain/snapshot/write-journal.js";
import { withIdentity } from "../../../src/middleware/auth.js";
import type { Identity } from "../../../src/types.js";
import { z } from "zod";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forgetCredentials } from "../../../src/config/secrets.js";

// Stub modules that require real I/O or external state
vi.mock("../../../src/observability/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../../src/domain/snapshot/snapshot-engine.js", () => ({ takeSnapshot: vi.fn() }));
vi.mock("../../../src/domain/snapshot/write-journal.js", () => ({
  recordAttempt: vi.fn().mockReturnValue("j1"),
  recordOutcome: vi.fn(),
}));
vi.mock("../../../src/adapter/adapter-factory.js", () => ({
  createSshClient: vi.fn().mockReturnValue({}),
  createFtpClient: vi.fn().mockReturnValue({}),
  createSftpClient: vi.fn().mockReturnValue({}),
}));

function makeReadTool(
  handler: ToolDefinition["handler"],
  overrides: Partial<ToolDefinition> = {},
): ToolDefinition {
  return {
    name: "test_read",
    title: "Test Read",
    description: "test",
    inputSchema: { parse: (x: unknown) => x } as unknown as ToolDefinition["inputSchema"],
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler,
    ...overrides,
  };
}

function makeDeps(overrides: Partial<ToolExecutorDeps> = {}): ToolExecutorDeps {
  const fakeRouter = {
    id: "r1",
    host: "h",
    port: 80,
    tls: { enabled: false, rejectUnauthorized: false },
    credentials: { source: "env" as const, envPrefix: "ROUTER_R1" },
    tags: [],
    rosVersion: "7.x",
  };
  return {
    registry: {
      getRouter: vi.fn().mockReturnValue(fakeRouter),
      soleRouterId: vi.fn().mockReturnValue(undefined),
      routerIds: vi.fn().mockReturnValue(["r1", "r2"]),
    } as unknown as ToolExecutorDeps["registry"],
    pool: {
      getClient: vi.fn().mockReturnValue({}),
      removeClient: vi.fn(),
    } as unknown as ToolExecutorDeps["pool"],
    circuitBreakers: new Map(),
    config: {
      stdioIdentity: undefined,
      retry: { maxRetries: 0, baseDelayMs: 0, maxDelayMs: 0 },
      circuitBreaker: { failureThreshold: 5, cooldownMs: 30_000 },
      ssh: { commandTimeoutMs: 1000, maxOutputBytes: 1024 },
    } as unknown as ToolExecutorDeps["config"],
    identityRegistry: {
      getIdentities: () => [],
    } as unknown as ToolExecutorDeps["identityRegistry"],
    ...overrides,
  };
}

describe("executeToolCall", () => {
  beforeEach(() => {
    process.env.ROUTER_R1_USER = "u";
    process.env.ROUTER_R1_PASS = "p";
  });
  afterEach(() => {
    delete process.env.ROUTER_R1_USER;
    delete process.env.ROUTER_R1_PASS;
  });

  it("happy path — read tool returns formatted result", async () => {
    const tool = makeReadTool(async () => ({ content: "ok", structuredContent: { x: 1 } }));
    const deps = makeDeps();

    const result = await executeToolCall(tool, { routerId: "r1" }, deps);

    expect(result.isError).toBeFalsy();
    expect(result.content[0].text).toContain("ok");
  });

  describe("journalId on write results", () => {
    function makeWriteTool(snapshotPaths: string[]) {
      return makeReadTool(async () => ({ content: "ok", structuredContent: { x: 1 } }), {
        name: "test_write",
        snapshotPaths,
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false,
        },
      });
    }

    function journalDeps() {
      const deps = makeDeps();
      (deps.config as { journalPath?: string }).journalPath =
        "/tmp/test-mikromcp/write-journal.ndjson";
      return deps;
    }

    it("a snapshotted write surfaces its journalId in structuredContent and text", async () => {
      vi.mocked(takeSnapshot).mockResolvedValueOnce({ id: "s1" } as Awaited<
        ReturnType<typeof takeSnapshot>
      >);

      const result = await executeToolCall(
        makeWriteTool(["ip/address"]),
        { routerId: "r1" },
        journalDeps(),
      );

      expect(result.isError).toBeFalsy();
      const sc = result.structuredContent as Record<string, unknown>;
      // recordAttempt is mocked to return "j1"
      expect(sc.journalId).toBe("j1");
      expect(sc.x).toBe(1);
      expect(result.content[0].text).toContain("Journal ID: j1");
    });

    it("a dry run carries no journalId even though it was snapshotted", async () => {
      vi.mocked(takeSnapshot).mockResolvedValueOnce({ id: "s1" } as Awaited<
        ReturnType<typeof takeSnapshot>
      >);

      const result = await executeToolCall(
        makeWriteTool(["ip/address"]),
        { routerId: "r1", dryRun: true },
        journalDeps(),
      );

      expect((result.structuredContent as Record<string, unknown>).journalId).toBeUndefined();
      expect(result.content[0].text).not.toContain("Journal ID");
    });

    it("treats a schema-defaulted dryRun as a dry run (SwOS tools default to true)", async () => {
      vi.mocked(takeSnapshot).mockResolvedValueOnce({ id: "s1" } as Awaited<
        ReturnType<typeof takeSnapshot>
      >);
      vi.mocked(recordAttempt).mockClear();
      const tool = makeWriteTool(["ip/address"]);
      tool.inputSchema = z.object({
        routerId: z.string(),
        dryRun: z.boolean().default(true),
      }) as unknown as ToolDefinition["inputSchema"];

      const result = await executeToolCall(tool, { routerId: "r1" }, journalDeps());

      expect((result.structuredContent as Record<string, unknown>).journalId).toBeUndefined();
      expect(vi.mocked(recordAttempt)).toHaveBeenCalledWith(
        expect.objectContaining({ dryRun: true }),
      );
    });

    describe("rollback verdict (#156)", () => {
      const rollbackOf = (r: { structuredContent?: unknown }) =>
        (r.structuredContent as Record<string, unknown>).rollback as Record<string, unknown>;

      it("a snapshotted write says it can be rolled back, with the journal ID", async () => {
        vi.mocked(takeSnapshot).mockResolvedValueOnce({ id: "s1" } as Awaited<
          ReturnType<typeof takeSnapshot>
        >);
        const result = await executeToolCall(
          makeWriteTool(["ip/address"]),
          { routerId: "r1" },
          journalDeps(),
        );
        expect(rollbackOf(result)).toEqual({
          available: true,
          journalId: "j1",
          snapshotted: ["ip/address"],
        });
        expect(result.content[0].text).not.toContain("Not undoable");
      });

      it("offers and journals only the paths a handler says it wrote", async () => {
        const run = async (written: string[]) => {
          for (const id of ["s1", "s2"]) {
            vi.mocked(takeSnapshot).mockResolvedValueOnce({ id } as Awaited<
              ReturnType<typeof takeSnapshot>
            >);
          }
          const tool = makeWriteTool(["lacp.b", "sys.b"]);
          tool.handler = async (_params, context) => {
            context.snapshots!.written = written;
            return { content: "ok", structuredContent: {} };
          };
          return executeToolCall(tool, { routerId: "r1" }, journalDeps());
        };

        expect(rollbackOf(await run(["lacp.b"]))).toMatchObject({ snapshotted: ["lacp.b"] });
        expect(vi.mocked(recordOutcome)).toHaveBeenLastCalledWith(
          expect.objectContaining({ writtenPaths: ["lacp.b"] }),
        );
        expect(vi.mocked(recordAttempt)).toHaveBeenLastCalledWith(
          expect.objectContaining({ snapshotPaths: ["lacp.b", "sys.b"] }),
        );

        const nothing = await run([]);
        expect(rollbackOf(nothing)).toMatchObject({ available: false, reason: "NOTHING_WRITTEN" });
        expect(nothing.content[0].text).not.toContain("Journal ID");
      });

      it("a write that takes no snapshot says so, and why (e.g. run_command)", async () => {
        const result = await executeToolCall(makeWriteTool([]), { routerId: "r1" }, journalDeps());
        expect(rollbackOf(result)).toMatchObject({ available: false, reason: "NO_SNAPSHOT" });
        expect(result.content[0].text).toContain("Not undoable with rollback_change");
        expect(result.content[0].text).toContain("test_write takes no snapshot");
      });

      it("a snapshot that failed is told apart from one that was never taken", async () => {
        vi.mocked(takeSnapshot).mockRejectedValueOnce(new Error("disk full"));
        const result = await executeToolCall(
          makeWriteTool(["ip/address"]),
          { routerId: "r1" },
          journalDeps(),
        );
        expect(rollbackOf(result)).toMatchObject({
          available: false,
          reason: "SNAPSHOT_FAILED",
        });
        expect(result.content[0].text).toContain("ip/address");
      });

      it("says so without a journal configured too", async () => {
        const result = await executeToolCall(makeWriteTool([]), { routerId: "r1" }, makeDeps());
        expect(rollbackOf(result)).toMatchObject({ available: false, reason: "NO_SNAPSHOT" });
      });

      it("a dry run carries no rollback verdict", async () => {
        const result = await executeToolCall(
          makeWriteTool([]),
          { routerId: "r1", dryRun: true },
          journalDeps(),
        );
        expect(rollbackOf(result)).toBeUndefined();
      });

      it("a read tool carries none", async () => {
        const result = await executeToolCall(
          makeReadTool(async () => ({ content: "ok", structuredContent: {} })),
          { routerId: "r1" },
          makeDeps(),
        );
        expect(rollbackOf(result)).toBeUndefined();
      });

      it("leaves out the tools that report their own rollback, and a result that applied nothing", async () => {
        for (const name of ["apply_plan", "rollback_change", "plan_changes"]) {
          const tool = { ...makeWriteTool([]), name };
          const result = await executeToolCall(tool, { routerId: "r1" }, journalDeps());
          expect(rollbackOf(result), name).toBeUndefined();
        }
        const notApplied = makeWriteTool([]);
        notApplied.handler = async () => ({ content: "x", structuredContent: { applied: false } });
        expect(
          rollbackOf(await executeToolCall(notApplied, { routerId: "r1" }, journalDeps())),
        ).toBeUndefined();
      });
    });

    it("a write without snapshots (e.g. run_command) carries no journalId", async () => {
      const result = await executeToolCall(makeWriteTool([]), { routerId: "r1" }, journalDeps());

      expect((result.structuredContent as Record<string, unknown>).journalId).toBeUndefined();
      expect(result.content[0].text).not.toContain("Journal ID");
    });
  });

  describe("applied verdict on write results (#140)", () => {
    function makeWriteTool() {
      return makeReadTool(async () => ({ content: "ok", structuredContent: { x: 1 } }), {
        name: "test_write",
        snapshotPaths: [],
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false,
        },
      });
    }

    it("a dry run reports applied: false and leads with NOT APPLIED", async () => {
      const result = await executeToolCall(
        makeWriteTool([]),
        { routerId: "r1", dryRun: true },
        makeDeps(),
      );

      expect(result.isError).toBeFalsy();
      expect((result.structuredContent as Record<string, unknown>).applied).toBe(false);
      expect(result.content[0].text).toMatch(/^NOT APPLIED — dry run only/);
      expect(result.content[0].text).toContain("dryRun: false");
    });

    // Some clients give the model only the text, so the change a dry run previews must be in it.
    it("a dry run's diff is listed in the text", async () => {
      const tool = makeWriteTool();
      tool.handler = async () => ({
        content: "Dry run: Would update X.",
        structuredContent: {
          action: "dry_run",
          diff: [{ property: "mtu", before: "1500", after: "9000" }],
        },
      });
      const result = await executeToolCall(tool, { routerId: "r1", dryRun: true }, makeDeps());
      expect(result.content[0].text).toContain(
        "Dry run: Would update X.\nChanges:\n  mtu: 1500 → 9000",
      );
    });

    it("a schema-defaulted dryRun (SwOS write tools default to true) is verdicted the same way", async () => {
      const tool = makeWriteTool([]);
      tool.inputSchema = z.object({
        routerId: z.string(),
        dryRun: z.boolean().default(true),
      }) as unknown as ToolDefinition["inputSchema"];

      const result = await executeToolCall(tool, { routerId: "r1" }, makeDeps());

      expect((result.structuredContent as Record<string, unknown>).applied).toBe(false);
      expect(result.content[0].text).toMatch(/^NOT APPLIED — dry run only/);
    });

    it("a real write reports applied: true with no NOT APPLIED banner", async () => {
      const result = await executeToolCall(
        makeWriteTool([]),
        { routerId: "r1", dryRun: false },
        makeDeps(),
      );

      expect((result.structuredContent as Record<string, unknown>).applied).toBe(true);
      expect(result.content[0].text).not.toContain("NOT APPLIED");
    });

    it("a read tool carries no applied verdict", async () => {
      const result = await executeToolCall(
        makeReadTool(async () => ({ content: "ok", structuredContent: { x: 1 } })),
        { routerId: "r1" },
        makeDeps(),
      );

      expect((result.structuredContent as Record<string, unknown>).applied).toBeUndefined();
    });

    it("a handler that reports applied itself (plan_changes previews writes) is not overridden", async () => {
      const tool = makeWriteTool([]);
      tool.handler = async () => ({ content: "planned", structuredContent: { applied: false } });

      const result = await executeToolCall(tool, { routerId: "r1" }, makeDeps());

      expect((result.structuredContent as Record<string, unknown>).applied).toBe(false);
      expect(result.content[0].text).not.toContain("NOT APPLIED");
    });
  });

  it("a read tool carries no journalId even with a journal configured", async () => {
    const tool = makeReadTool(async () => ({ content: "ok", structuredContent: { x: 1 } }));
    const deps = makeDeps();
    (deps.config as { journalPath?: string }).journalPath =
      "/tmp/test-mikromcp/write-journal.ndjson";

    const result = await executeToolCall(tool, { routerId: "r1" }, deps);

    expect((result.structuredContent as Record<string, unknown>).journalId).toBeUndefined();
  });

  it("missing routerId — returns isError with MISSING_ROUTER_ID code", async () => {
    const tool = makeReadTool(async () => ({ content: "never", structuredContent: {} }));
    const deps = makeDeps();

    const result = await executeToolCall(tool, {}, deps);

    expect(result.isError).toBe(true);
    const sc = result.structuredContent as { code?: string };
    expect(sc?.code).toBe("MISSING_ROUTER_ID");
  });

  it("omitted routerId — falls back to MIKROMCP_DEFAULT_ROUTER", async () => {
    const handler = vi.fn(async () => ({ content: "ok", structuredContent: {} }));
    const tool = makeReadTool(handler);
    const deps = makeDeps();
    (deps.config as { defaultRouter?: string }).defaultRouter = "r1";

    const result = await executeToolCall(tool, {}, deps);

    expect(result.isError).toBeFalsy();
    expect(deps.registry.getRouter).toHaveBeenCalledWith("r1");
  });

  it("omitted routerId — falls back to the sole configured router", async () => {
    const tool = makeReadTool(async () => ({ content: "ok", structuredContent: {} }));
    const deps = makeDeps();
    (deps.registry.soleRouterId as ReturnType<typeof vi.fn>).mockReturnValue("r1");

    const result = await executeToolCall(tool, {}, deps);

    expect(result.isError).toBeFalsy();
    expect(deps.registry.getRouter).toHaveBeenCalledWith("r1");
  });

  it("error path — handler throws MikroMCPError, response has isError and error code", async () => {
    const tool = makeReadTool(async () => {
      throw new MikroMCPError({
        category: ErrorCategory.NOT_FOUND,
        code: "X_NOT_FOUND",
        message: "thing not found",
        recoverability: { retryable: false, suggestedAction: "check id" },
      });
    });
    const deps = makeDeps();

    const result = await executeToolCall(tool, { routerId: "r1" }, deps);

    expect(result.isError).toBe(true);
    const sc = result.structuredContent as { code?: string };
    expect(sc?.code).toBe("X_NOT_FOUND");
  });

  it("refused SSH login — the model reads ROUTER_AUTH_FAILED, not INTERNAL", async () => {
    // ssh2 tags a refused login with level "client-authentication"; the level must
    // survive SshClient, the tool's error wrapping, and the executor.
    const authError = Object.assign(new Error("All configured authentication methods failed"), {
      level: "client-authentication",
    });
    vi.mocked(createSshClient).mockReturnValueOnce({
      execute: vi.fn().mockRejectedValue(authError),
    } as unknown as ReturnType<typeof createSshClient>);
    const pingTool = diagnosticTools.find((t) => t.name === "ping")!;

    const result = await executeToolCall(
      pingTool,
      { routerId: "r1", address: "192.0.2.1" },
      makeDeps(),
    );

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(
      /^Error \[ROUTER_AUTH_FAILED\]: The router rejected the SSH login/,
    );
    expect((result.structuredContent as { code?: string }).code).toBe("SSH_AUTH_FAILED");
  });

  it("circuit breaker reuse — same router creates only one breaker", async () => {
    const tool = makeReadTool(async () => ({ content: "ok", structuredContent: {} }));
    const deps = makeDeps();

    await executeToolCall(tool, { routerId: "r1" }, deps);
    await executeToolCall(tool, { routerId: "r1" }, deps);

    expect(deps.circuitBreakers.size).toBe(1);
  });

  it("evicts the pooled client when a call fails with ROUTER_AUTH_FAILED", async () => {
    const removeClient = vi.fn();
    const deps = makeDeps({
      pool: { getClient: vi.fn().mockReturnValue({}), removeClient } as never,
    });
    const tool = makeReadTool(async () => {
      throw new MikroMCPError({
        category: ErrorCategory.ROUTER_AUTH_FAILED,
        code: "HTTP_401",
        message: "auth failed",
        recoverability: { retryable: false, suggestedAction: "fix creds" },
      });
    });
    await executeToolCall(tool, { routerId: "r1" }, deps);
    expect(removeClient).toHaveBeenCalledWith("r1");
  });

  it("runs a router's passwordCommand again after a ROUTER_AUTH_FAILED call", async () => {
    const counter = join(mkdtempSync(join(tmpdir(), "mikromcp-exec-")), "count");
    const commandRouter = {
      id: "r1",
      host: "h",
      port: 80,
      tls: { enabled: false, rejectUnauthorized: false },
      credentials: {
        source: "command" as const,
        username: "admin",
        passwordCommand: [
          process.execPath,
          "-e",
          `require("fs").appendFileSync(${JSON.stringify(counter)},"x");process.stdout.write("pw")`,
        ],
      },
      tags: [],
      rosVersion: "7.x",
    };
    const deps = makeDeps();
    (deps.registry.getRouter as ReturnType<typeof vi.fn>).mockReturnValue(commandRouter);
    const ok = makeReadTool(async () => ({ content: "ok", structuredContent: {} }));
    const authFails = makeReadTool(async () => {
      throw new MikroMCPError({
        category: ErrorCategory.ROUTER_AUTH_FAILED,
        code: "HTTP_401",
        message: "auth failed",
        recoverability: { retryable: false, suggestedAction: "fix creds" },
      });
    });

    try {
      await executeToolCall(ok, { routerId: "r1" }, deps);
      await executeToolCall(ok, { routerId: "r1" }, deps);
      expect(readFileSync(counter, "utf-8")).toBe("x");
      await executeToolCall(authFails, { routerId: "r1" }, deps);
      await executeToolCall(ok, { routerId: "r1" }, deps);
      expect(readFileSync(counter, "utf-8")).toBe("xx");
    } finally {
      forgetCredentials("r1");
    }
  });

  it("skipRouterContext — registry.getRouter is never called, handler still runs", async () => {
    let handlerRan = false;
    const tool = makeReadTool(
      async () => {
        handlerRan = true;
        return { content: "fleet-ok", structuredContent: {} };
      },
      { skipRouterContext: true },
    );
    const deps = makeDeps();

    const result = await executeToolCall(tool, {}, deps);

    expect(deps.registry.getRouter).not.toHaveBeenCalled();
    expect(handlerRan).toBe(true);
    expect(result.isError).toBeFalsy();
    expect(result.content[0].text).toContain("fleet-ok");
  });

  it("skipRouterContext — the handler gets the identity registry (reload_config needs it)", async () => {
    let seen: unknown;
    const tool = makeReadTool(
      async (_params, context) => {
        seen = context.identityRegistry;
        return { content: "ok", structuredContent: {} };
      },
      { skipRouterContext: true },
    );
    const deps = makeDeps();

    await executeToolCall(tool, {}, deps);

    expect(seen).toBe(deps.identityRegistry);
  });

  describe("skipRouterContext — allowedToolPatterns", () => {
    function scoped(patterns: string[]) {
      return {
        id: "dash",
        role: "readonly",
        allowedRouters: [],
        allowedToolPatterns: patterns,
      } as Identity;
    }

    it("refuses a fleet tool the identity's patterns don't match, without running it", async () => {
      const handler = vi.fn().mockResolvedValue({ content: "fleet-ok", structuredContent: {} });
      const tool = makeReadTool(handler, { name: "bulk_read", skipRouterContext: true });

      const result = await withIdentity(scoped(["get_*"]), () =>
        executeToolCall(tool, {}, makeDeps()),
      );

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("TOOL_NOT_ALLOWED");
      expect(handler).not.toHaveBeenCalled();
    });

    it("runs a fleet tool the identity's patterns match", async () => {
      const tool = makeReadTool(async () => ({ content: "fleet-ok", structuredContent: {} }), {
        name: "list_journal",
        skipRouterContext: true,
      });

      const result = await withIdentity(scoped(["list_*"]), () =>
        executeToolCall(tool, {}, makeDeps()),
      );

      expect(result.isError).toBeFalsy();
      expect(result.content[0].text).toContain("fleet-ok");
    });
  });

  describe("stdio identity follows a reload", () => {
    function stdioDeps(identities: Identity[]) {
      const state = { identities };
      const deps = makeDeps({
        identityRegistry: {
          getIdentities: () => state.identities,
        } as unknown as ToolExecutorDeps["identityRegistry"],
      });
      (deps.config as { stdioIdentity?: string }).stdioIdentity = "ci";
      return { deps, state };
    }
    const ci = (role: Identity["role"], allowedToolPatterns: string[] = []): Identity => ({
      id: "ci",
      role,
      allowedRouters: [],
      allowedToolPatterns,
    });

    it("uses the identity as it is on each call, not as it was at startup", async () => {
      const handler = vi.fn().mockResolvedValue({ content: "ok", structuredContent: {} });
      const tool = makeReadTool(handler, { name: "get_thing" });
      const { deps, state } = stdioDeps([ci("admin")]);

      const before = await executeToolCall(tool, { routerId: "r1" }, deps);
      expect(before.isError).toBeFalsy();

      state.identities = [ci("readonly", ["list_*"])];
      const after = await executeToolCall(tool, { routerId: "r1" }, deps);

      expect(after.isError).toBe(true);
      expect(after.content[0].text).toContain("TOOL_NOT_ALLOWED");
      expect(handler).toHaveBeenCalledTimes(1);
    });

    it("fails closed once the identity is removed", async () => {
      const handler = vi.fn().mockResolvedValue({ content: "ok", structuredContent: {} });
      const tool = makeReadTool(handler);
      const { deps, state } = stdioDeps([ci("admin")]);
      expect((await executeToolCall(tool, { routerId: "r1" }, deps)).isError).toBeFalsy();

      state.identities = [];
      const result = await executeToolCall(tool, { routerId: "r1" }, deps);

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("STDIO_IDENTITY_NOT_FOUND");
      expect(handler).toHaveBeenCalledTimes(1);
    });

    it("reports a removed identity for a write tool instead of throwing from the error path", async () => {
      const handler = vi.fn();
      const tool = makeReadTool(handler, {
        name: "test_write",
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false,
        },
      });
      const { deps } = stdioDeps([]);

      const result = await executeToolCall(tool, { routerId: "r1" }, deps);

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("STDIO_IDENTITY_NOT_FOUND");
      expect(handler).not.toHaveBeenCalled();
    });
  });

  it("prepends a verify-state hint when a write times out", async () => {
    const tool = makeReadTool(
      async () => {
        throw new MikroMCPError({
          category: ErrorCategory.ROUTER_TIMEOUT,
          code: "TIMEOUT",
          message: "router did not respond",
          recoverability: { retryable: true, suggestedAction: "Retry later." },
        });
      },
      {
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
      },
    );

    const result = await executeToolCall(tool, { routerId: "r1" }, makeDeps());

    expect(result.isError).toBe(true);
    const rec = (result.structuredContent as { recoverability?: { suggestedAction?: string } })
      .recoverability;
    expect(rec?.suggestedAction).toMatch(/may already have been applied/i);
  });

  it("does NOT add the verify-state hint for a read tool timeout", async () => {
    const tool = makeReadTool(async () => {
      throw new MikroMCPError({
        category: ErrorCategory.ROUTER_TIMEOUT,
        code: "TIMEOUT",
        message: "router did not respond",
        recoverability: { retryable: true, suggestedAction: "Retry later." },
      });
    });

    const result = await executeToolCall(tool, { routerId: "r1" }, makeDeps());
    const rec = (result.structuredContent as { recoverability?: { suggestedAction?: string } })
      .recoverability;
    expect(rec?.suggestedAction).not.toMatch(/may already have been applied/i);
  });

  it("retries a retryable read tool but not one with retryable:false", async () => {
    const retryableErr = () =>
      new MikroMCPError({
        category: ErrorCategory.ROUTER_TIMEOUT,
        code: "TIMEOUT",
        message: "slow",
        recoverability: { retryable: true, suggestedAction: "retry" },
      });

    // Default read tool (retryable undefined) with maxRetries=1 → 2 calls.
    const retried = vi.fn().mockRejectedValue(retryableErr());
    const depsRetry = makeDeps();
    (depsRetry.config as { retry: { maxRetries: number } }).retry.maxRetries = 1;
    await executeToolCall(makeReadTool(retried), { routerId: "r1" }, depsRetry);
    expect(retried).toHaveBeenCalledTimes(2);

    // Same, but retryable:false → exactly 1 call.
    const once = vi.fn().mockRejectedValue(retryableErr());
    const depsNoRetry = makeDeps();
    (depsNoRetry.config as { retry: { maxRetries: number } }).retry.maxRetries = 1;
    await executeToolCall(
      makeReadTool(once, { retryable: false }),
      { routerId: "r1" },
      depsNoRetry,
    );
    expect(once).toHaveBeenCalledTimes(1);
  });

  it("skipRouterContext — touching routerClient raises a typed error, not a TypeError", async () => {
    const tool = makeReadTool(
      async (_params, context) => {
        // A fleet tool that mistakenly reaches for a router-scoped capability.
        await context.routerClient.get("system/resource");
        return { content: "unreachable", structuredContent: {} };
      },
      { skipRouterContext: true },
    );

    const result = await executeToolCall(tool, {}, makeDeps());

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("not available in a fleet-tool context");
    expect((result.structuredContent as { code?: string }).code).toBe("FLEET_CONTEXT_UNAVAILABLE");
  });

  it("platform gate — swos tool refused on a RouterOS router", async () => {
    const tool = makeReadTool(async () => ({ content: "never", structuredContent: {} }), {
      platform: "swos",
    });

    const result = await executeToolCall(tool, { routerId: "r1" }, makeDeps());

    expect(result.isError).toBe(true);
    const sc = result.structuredContent as { code?: string };
    expect(sc?.code).toBe("PLATFORM_MISMATCH");
    expect(result.content[0].text).toContain("swos");
  });

  it("platform gate — RouterOS tool refused on a swos router", async () => {
    const tool = makeReadTool(async () => ({ content: "never", structuredContent: {} }));
    const deps = makeDeps();
    const swosRouter = {
      id: "r1",
      host: "h",
      port: 80,
      deviceType: "swos",
      tls: { enabled: false, rejectUnauthorized: false },
      credentials: { source: "env" as const, envPrefix: "ROUTER_R1" },
      tags: [],
      rosVersion: "swos",
    };
    (deps.registry.getRouter as ReturnType<typeof vi.fn>).mockReturnValue(swosRouter);

    const result = await executeToolCall(tool, { routerId: "r1" }, deps);

    expect(result.isError).toBe(true);
    expect((result.structuredContent as { code?: string }).code).toBe("PLATFORM_MISMATCH");
  });

  it("platform gate — matching platforms pass through to the handler", async () => {
    const handler = vi.fn(async () => ({ content: "ok", structuredContent: {} }));
    const tool = makeReadTool(handler, { platform: "swos" });
    const deps = makeDeps();
    const swosRouter = {
      id: "r1",
      host: "h",
      port: 80,
      deviceType: "swos",
      tls: { enabled: false, rejectUnauthorized: false },
      credentials: { source: "env" as const, envPrefix: "ROUTER_R1" },
      tags: [],
      rosVersion: "swos",
    };
    (deps.registry.getRouter as ReturnType<typeof vi.fn>).mockReturnValue(swosRouter);

    const result = await executeToolCall(tool, { routerId: "r1" }, deps);

    expect(result.isError).toBeFalsy();
    expect(handler).toHaveBeenCalledOnce();
  });
});

describe("executeToolCall and the audit log", () => {
  it("writes a tool's redacted parameters to every audit entry, the attempt included", async () => {
    const { auditLog } = await import("../../../src/observability/audit-log.js");
    vi.mocked(auditLog).mockClear();
    const tool = makeReadTool(async () => ({ content: "ok", structuredContent: {} }), {
      name: "test_write",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      redactParams: (params) => ({ ...params, config: "community: <redacted>" }),
    });
    // A write builds the router context, which wants the router's credentials.
    process.env.ROUTER_R1_USER = "admin";
    process.env.ROUTER_R1_PASS = "pw";
    try {
      await executeToolCall(tool, { routerId: "r1", config: "community: s3cr3t" }, makeDeps());
    } finally {
      delete process.env.ROUTER_R1_USER;
      delete process.env.ROUTER_R1_PASS;
    }
    const entries = vi.mocked(auditLog).mock.calls.map(([event]) => event);
    expect(entries.map((e) => e.phase)).toEqual(["attempt", "success"]);
    for (const event of entries) {
      expect(event.params).toEqual({ routerId: "r1", config: "community: <redacted>" });
    }
    expect(JSON.stringify(entries)).not.toContain("s3cr3t");
  });

  it("redacts the parameters of a call refused before it runs", async () => {
    const { auditLog } = await import("../../../src/observability/audit-log.js");
    vi.mocked(auditLog).mockClear();
    // A SwOS tool aimed at a RouterOS router is refused by the platform check.
    const tool = makeReadTool(async () => ({ content: "ok", structuredContent: {} }), {
      name: "test_swos_write",
      platform: "swos",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      redactParams: (params) => ({ ...params, config: "<withheld>" }),
    });
    await executeToolCall(tool, { routerId: "r1", config: "community: s3cr3t" }, makeDeps());
    const entries = vi.mocked(auditLog).mock.calls.map(([event]) => event);
    expect(entries.map((e) => [e.phase, e.outcome])).toEqual([["failure", "PLATFORM_MISMATCH"]]);
    expect(entries[0].params).toEqual({ routerId: "r1", config: "<withheld>" });
  });

  it("logs no parameters when the tool's redaction itself fails", async () => {
    const { auditLog } = await import("../../../src/observability/audit-log.js");
    vi.mocked(auditLog).mockClear();
    const tool = makeReadTool(async () => ({ content: "ok", structuredContent: {} }), {
      name: "test_swos_write",
      platform: "swos",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      redactParams: () => {
        throw new Error("boom");
      },
    });
    await executeToolCall(tool, { routerId: "r1", config: "community: s3cr3t" }, makeDeps());
    const entries = vi.mocked(auditLog).mock.calls.map(([event]) => event);
    expect(JSON.stringify(entries)).not.toContain("s3cr3t");
    expect(entries[0].params).toEqual({ routerId: "r1", params: "<withheld: redaction failed>" });
  });

  describe("confirmation tokens bind the previewed router state", () => {
    beforeEach(() => {
      process.env.ROUTER_R1_USER = "u";
      process.env.ROUTER_R1_PASS = "p";
    });
    afterEach(() => {
      delete process.env.ROUTER_R1_USER;
      delete process.env.ROUTER_R1_PASS;
    });

    const manageFirewallRule = firewallTools.find((t) => t.name === "manage_firewall_rule")!;
    const operator = {
      id: "op",
      role: "operator",
      allowedRouters: [],
      allowedToolPatterns: [],
    } as Identity;
    const RULE: WireRecord = {
      ".id": "*7",
      chain: "forward",
      action: "drop",
      "src-address": "10.0.0.0/8",
      comment: "block-lab",
      disabled: "false",
      bytes: "100",
      packets: "1",
    };

    function routerWith(filter: { rules: WireRecord[] }) {
      const client = {
        get: vi.fn(async (path: string) =>
          path === "ip/firewall/filter" ? fromWire(filter.rules) : [],
        ),
        remove: vi.fn().mockResolvedValue(undefined),
      };
      const deps = makeDeps({
        pool: {
          getClient: vi.fn().mockReturnValue(client),
          removeClient: vi.fn(),
        } as unknown as ToolExecutorDeps["pool"],
      });
      (deps.config as { confirmationSecret?: string }).confirmationSecret = "test-secret";
      return { client, deps };
    }

    const removeCall = {
      routerId: "r1",
      action: "remove",
      chain: "forward",
      ruleAction: "drop",
      comment: "block-lab",
      // These tests are about the token; the dead-man switch has its own tests.
      autoRevertSeconds: 0,
    };

    async function tokenFor(deps: ToolExecutorDeps): Promise<string> {
      const result = await withIdentity(operator, () =>
        executeToolCall(manageFirewallRule, { ...removeCall }, deps),
      );
      expect(result.content[0].text).toContain("APPROVAL_REQUIRED");
      const details = result.content[0].text.split("\n").find((l) => l.startsWith("Details: "))!;
      return (JSON.parse(details.slice("Details: ".length)) as { confirmationToken: string })
        .confirmationToken;
    }

    it("refuses the apply when the rule changed between issuing and using the token", async () => {
      const filter = { rules: [RULE] };
      const { client, deps } = routerWith(filter);
      const token = await tokenFor(deps);

      // Someone widens the rule after the preview: same comment, different match.
      filter.rules = [{ ...RULE, "src-address": "0.0.0.0/0" }];

      const result = await withIdentity(operator, () =>
        executeToolCall(manageFirewallRule, { ...removeCall, confirmationToken: token }, deps),
      );

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("CONFIRMATION_STATE_CHANGED");
      expect(client.remove).not.toHaveBeenCalled();
    });

    it("refuses the apply when another rule was inserted ahead of it", async () => {
      const filter = { rules: [RULE] };
      const { client, deps } = routerWith(filter);
      const token = await tokenFor(deps);

      filter.rules = [{ ".id": "*9", chain: "forward", action: "accept", disabled: "false" }, RULE];

      const result = await withIdentity(operator, () =>
        executeToolCall(manageFirewallRule, { ...removeCall, confirmationToken: token }, deps),
      );

      expect(result.content[0].text).toContain("CONFIRMATION_STATE_CHANGED");
      expect(client.remove).not.toHaveBeenCalled();
    });

    it("refuses make-static when the targeted dynamic lease changed after the preview", async () => {
      const manageLease = dhcpTools.find((t) => t.name === "manage_dhcp_lease")!;
      const lease: WireRecord = {
        ".id": "*5",
        address: "192.168.88.50",
        "mac-address": "AA:BB:CC:00:00:01",
        dynamic: "true",
        status: "bound",
      };
      const leases = { rules: [lease] };
      const client = {
        get: vi.fn(async (path: string) =>
          path === "ip/dhcp-server/lease" ? fromWire(leases.rules) : [],
        ),
        execute: vi.fn().mockResolvedValue(undefined),
        update: vi.fn().mockResolvedValue(undefined),
      };
      const deps = makeDeps({
        pool: {
          getClient: vi.fn().mockReturnValue(client),
          removeClient: vi.fn(),
        } as unknown as ToolExecutorDeps["pool"],
      });
      (deps.config as { confirmationSecret?: string }).confirmationSecret = "test-secret";
      const call = { routerId: "r1", action: "make-static", macAddress: "aa:bb:cc:00:00:01" };

      const first = await withIdentity(operator, () =>
        executeToolCall(manageLease, { ...call }, deps),
      );
      const details = first.content[0].text.split("\n").find((l) => l.startsWith("Details: "))!;
      const token = (JSON.parse(details.slice("Details: ".length)) as { confirmationToken: string })
        .confirmationToken;

      leases.rules = [{ ...lease, address: "192.168.88.99" }];

      const result = await withIdentity(operator, () =>
        executeToolCall(manageLease, { ...call, confirmationToken: token }, deps),
      );
      expect(result.content[0].text).toContain("CONFIRMATION_STATE_CHANGED");
      expect(client.execute).not.toHaveBeenCalled();
      expect(client.update).not.toHaveBeenCalled();
    });

    it("binds a timed (dynamic) address-list entry the call targets", () => {
      const manageEntry = addressListTools.find((t) => t.name === "manage_address_list_entry")!;
      const keep = manageEntry.stateDynamicTargets!({ list: "blocked", address: "1.2.3.4" })!;
      expect(keep("ip/firewall/address-list", { list: "blocked", address: "1.2.3.4" })).toBe(true);
      expect(keep("ip/firewall/address-list", { list: "blocked", address: "5.6.7.8" })).toBe(false);
    });

    it("applies when only traffic counters moved", async () => {
      const filter = { rules: [RULE] };
      const { client, deps } = routerWith(filter);
      const token = await tokenFor(deps);

      filter.rules = [{ ...RULE, bytes: "999999", packets: "5000" }];

      const result = await withIdentity(operator, () =>
        executeToolCall(manageFirewallRule, { ...removeCall, confirmationToken: token }, deps),
      );

      expect(result.isError).toBeFalsy();
      expect(client.remove).toHaveBeenCalledWith("ip/firewall/filter", "*7");
    });
  });
});
