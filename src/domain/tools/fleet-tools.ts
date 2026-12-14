import { z } from "zod";
import type { SnapshotRecord, ToolDefinition, ToolContext, ToolResult } from "./tool-definition.js";
import {
  isEffectiveDryRun,
  loggableParams,
  restorablePaths,
  snapshotPathsFor,
} from "./tool-definition.js";
import { routerId } from "./schema-fields.js";
import { compactFields, withDryRunDiff } from "./pagination.js";
import type { RouterOSRecord, RouterConfig } from "../../types.js";
import { MikroMCPError, ErrorCategory } from "../errors/error-types.js";
import { observedRouterVersion, recordRouterVersion } from "../router-observations.js";
import { createLogger } from "../../observability/logger.js";
import { auditLog } from "../../observability/audit-log.js";
import { checkAuthz } from "../../middleware/authz.js";
import { buildRouterToolContext } from "../../mcp/tool-context.js";
import { releaseOnAuthFailure } from "../../mcp/auth-failure.js";
import {
  getOrCreateBreaker,
  assertMaintenanceWindow,
  assertPlatformMatch,
} from "../../mcp/tool-executor.js";
import { withRetry } from "../../adapter/retry-engine.js";
import { checkFleetConfirmation } from "../../middleware/fleet-confirmation.js";
import { takeSnapshot } from "../snapshot/snapshot-engine.js";
import { combineFingerprints, fingerprintCall } from "../snapshot/state-fingerprint.js";
import { recordAttempt, recordOutcome } from "../snapshot/write-journal.js";

const log = createLogger("fleet-tools");

/** Map a decoded SwOS `sys.b` blob onto the subset of system/resource fields health reports. */
function swosResourceRecord(sys: unknown): Record<string, string> {
  const decoded = (sys ?? {}) as Record<string, unknown>;
  return {
    version: String(decoded.version ?? ""),
    uptime: `${String(decoded.uptime ?? 0)}s`,
  };
}

function present(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

function healthDetail(resource: Record<string, unknown> | undefined): string {
  if (!resource) return "";
  const parts: string[] = [];
  if (present(resource.version)) parts.push(`version ${String(resource.version)}`);
  if (present(resource.uptime)) parts.push(`uptime ${String(resource.uptime)}`);
  if (present(resource["cpu-load"])) parts.push(`CPU ${String(resource["cpu-load"])}%`);
  if (present(resource["free-memory"]) && present(resource["total-memory"])) {
    parts.push(
      `memory ${String(resource["free-memory"])} free of ${String(resource["total-memory"])}`,
    );
  }
  return parts.length > 0 ? `: ${parts.join(", ")}` : "";
}

const checkHealthInputSchema = z
  .object({
    routerId,
  })
  .strict();

const fanOutFields = {
  routerIds: z.array(z.string()).optional().describe("Explicit list of router IDs to target"),
  tags: z
    .array(z.string())
    .optional()
    .describe("Target all routers with ALL of these tags (mutually exclusive with routerIds)"),
  params: z
    .record(z.string(), z.unknown())
    .describe("Params to pass to the tool (omit routerId — injected per router)"),
  concurrency: z.number().int().min(1).max(20).default(5).describe("Max simultaneous router calls"),
};

const bulkExecuteInputSchema = z
  .object({
    toolName: z.string().describe("Name of the tool to fan out (must be a single-router tool)"),
    ...fanOutFields,
    confirmationToken: z
      .string()
      .optional()
      .describe(
        "Fleet confirmation token from a prior APPROVAL_REQUIRED response. Required to fan out any write tool.",
      ),
  })
  .strict();

const bulkReadInputSchema = z
  .object({
    toolName: z
      .string()
      .describe("Name of the read-only single-router tool to fan out (e.g. list_interfaces)"),
    ...fanOutFields,
  })
  .strict();

type FanOutInput = z.infer<typeof bulkReadInputSchema>;
type FleetToolName = "bulk_execute" | "bulk_read";

interface BulkResult {
  routerId: string;
  status: "ok" | "error";
  result?: ToolResult;
  error?: string;
  /** Set only when rollback_change could use it: a real write with a snapshot. */
  journalId?: string;
  durationMs: number;
}

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
}

// Some clients give the model only the text, so each router's own result goes in it.
function routerBlock(r: BulkResult): string {
  if (r.status === "error") return `[${r.routerId}] error: ${r.error ?? "unknown error"}`;
  const lines = [r.result ? withDryRunDiff(r.result.content, r.result.structuredContent) : ""];
  if (r.journalId) lines.push(`Journal ID: ${r.journalId} (pass to rollback_change to undo).`);
  return `[${r.routerId}] ok\n${indent(lines.join("\n"))}`;
}

const listRoutersInputSchema = z
  .object({
    tags: z
      .array(z.string())
      .optional()
      .describe('Only return routers having any of these tags (e.g. ["edge", "prod"])'),
  })
  .strict();

const listRoutersTool: ToolDefinition = {
  name: "list_routers",
  title: "List Routers",
  description:
    "List the routers configured in the registry (routers.yaml): id, host, port, TLS status, tags, ROS version, and which is the default. Read-only reflection of local config — no RouterOS API call, no credentials in the response. rosVersion is what routers.yaml states and may lag a router upgrade. Once get_system_status or check_router_health has reached a router, rosVersionSeen and rosVersionSeenAt show what it reported to this server (kept in memory, so empty after a restart or a host change); ask get_system_status for the live version. Use it to discover valid routerId values and tags for targeting other tools (including bulk_read and bulk_execute).",
  inputSchema: listRoutersInputSchema,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  skipRouterContext: true,
  async handler(params: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    const parsed = listRoutersInputSchema.parse(params);
    const { identity, appConfig } = context;
    const defaultRouter = appConfig.defaultRouter;

    log.info({ tags: parsed.tags, identityId: identity.id }, "Listing routers");

    let routers = context.routerRegistry!.listRouters(parsed.tags);

    // Respect the identity's router scope (empty allowedRouters = all), mirroring checkAuthz,
    // so a scoped caller can't discover routers it isn't permitted to use.
    if (identity.allowedRouters.length > 0) {
      routers = routers.filter((r) => identity.allowedRouters.includes(r.id));
    }

    // A router is default when explicitly configured, or — when none is set — when it is the
    // only one. Mirrors the executor's routerId resolution.
    const soleDefaultId =
      defaultRouter === undefined && routers.length === 1 ? routers[0].id : undefined;
    const rows = routers.map((r) => {
      const seen = r.deviceType === "swos" ? undefined : observedRouterVersion(r.id, r.host);
      return {
        id: r.id,
        host: r.host,
        port: r.port,
        deviceType: r.deviceType ?? "routeros",
        tlsEnabled: r.tls.enabled,
        tags: r.tags,
        rosVersion: r.rosVersion,
        ...(seen ? { rosVersionSeen: seen.version, rosVersionSeenAt: seen.seenAt } : {}),
        isDefault: defaultRouter !== undefined ? r.id === defaultRouter : r.id === soleDefaultId,
      };
    });

    const total = rows.length;
    const header = `Routers: ${total === 0 ? "none" : `1-${total} of ${total}`}.`;
    const lines = rows.map(
      (r) =>
        `  ${compactFields({ ...r, tags: r.tags.join(",") }, [
          "id",
          "host",
          "port",
          "deviceType",
          "tlsEnabled",
          "tags",
          "rosVersion",
          "rosVersionSeen",
          "isDefault",
        ])}`,
    );

    const hasRouterOS = rows.some((r) => r.deviceType === "routeros");

    return {
      content: total === 0 ? header : [header, ...lines].join("\n"),
      structuredContent: {
        routers: rows,
        total,
        returned: total,
        ...(hasRouterOS
          ? {
              note: "rosVersion comes from routers.yaml and may be stale. rosVersionSeen, where present, is what the router itself reported to this server at rosVersionSeenAt (from get_system_status or check_router_health); use get_system_status for the live version.",
            }
          : {}),
      },
    };
  },
};

/** Fleet tools are not in the base tool map; named here so fanning one out fails with a clear code. */
const FLEET_TOOL_NAMES = new Set(["bulk_execute", "bulk_read", "check_router_health"]);

/**
 * Annotated read-only, yet each call sends traffic from the router (ping, traceroute,
 * bandwidth_test) or loads it for the sampling window (torch). A fleet-wide run of these
 * stays an explicit bulk_execute call, so allowing bulk_read never allows them.
 */
export const BULK_READ_EXCLUDED_TOOLS: ReadonlySet<string> = new Set([
  "ping",
  "traceroute",
  "torch",
  "bandwidth_test",
]);

// Treat empty arrays as not provided — MCP Inspector defaults optional arrays to []
function hasItems(list: string[] | undefined): list is string[] {
  return Array.isArray(list) && list.length > 0;
}

function assertSingleTarget(input: FanOutInput): void {
  if (hasItems(input.routerIds) === hasItems(input.tags)) {
    throw new MikroMCPError({
      category: ErrorCategory.VALIDATION,
      code: "BULK_TARGET_REQUIRED",
      message: "Provide exactly one of routerIds or tags, not both and not neither.",
      recoverability: {
        retryable: false,
        suggestedAction: "Supply either routerIds (array of IDs) or tags (array of tag strings).",
      },
    });
  }
}

function resolveInnerTool(
  fleetTool: FleetToolName,
  toolName: string,
  toolMap: Map<string, ToolDefinition>,
): ToolDefinition {
  if (FLEET_TOOL_NAMES.has(toolName)) {
    throw new MikroMCPError({
      category: ErrorCategory.VALIDATION,
      code: "BULK_SELF_REFERENCE",
      message: `Cannot use ${fleetTool} to fan out fleet tools ("${toolName}").`,
      recoverability: {
        retryable: false,
        suggestedAction: "Choose a single-router tool as the toolName.",
      },
    });
  }
  const tool = toolMap.get(toolName);
  if (!tool) {
    throw new MikroMCPError({
      category: ErrorCategory.NOT_FOUND,
      code: "TOOL_NOT_FOUND",
      message: `Tool "${toolName}" not found. Available tools: ${[...toolMap.keys()].join(", ")}`,
      recoverability: {
        retryable: false,
        suggestedAction: "Check the tool name and try again.",
      },
    });
  }
  return tool;
}

function assertBulkReadable(tool: ToolDefinition): void {
  const readOnly = tool.annotations.readOnlyHint === true;
  if (readOnly && !BULK_READ_EXCLUDED_TOOLS.has(tool.name)) return;
  throw new MikroMCPError({
    category: ErrorCategory.VALIDATION,
    code: "BULK_READ_TOOL_NOT_READ_ONLY",
    message: readOnly
      ? `bulk_read does not fan out "${tool.name}": it generates traffic or load on every targeted router.`
      : `bulk_read only fans out read-only tools; "${tool.name}" can change router state.`,
    details: { toolName: tool.name },
    recoverability: {
      retryable: false,
      suggestedAction: `Use bulk_execute to fan out "${tool.name}".`,
      alternativeTools: ["bulk_execute"],
    },
  });
}

/** Unknown router IDs become per-router error results instead of failing the whole call. */
function resolveRouters(
  fleetTool: FleetToolName,
  input: FanOutInput,
  context: ToolContext,
): { routers: RouterConfig[]; preErrors: BulkResult[] } {
  const preErrors: BulkResult[] = [];
  if (hasItems(input.routerIds)) {
    const routers: RouterConfig[] = [];
    for (const id of input.routerIds) {
      try {
        routers.push(context.routerRegistry!.getRouter(id));
      } catch {
        log.warn({ routerId: id }, `${fleetTool}: router not found`);
        preErrors.push({
          routerId: id,
          status: "error",
          error: `Router "${id}" not found in registry`,
          durationMs: 0,
        });
      }
    }
    return { routers, preErrors };
  }
  // ALL-tag targeting (schema documents "ALL of these tags"): a router must
  // carry every requested tag. listRouters() matches ANY tag, so filter here.
  const tags = input.tags ?? [];
  const routers = context
    .routerRegistry!.listRouters()
    .filter((r) => tags.every((t) => r.tags.includes(t)));
  return { routers, preErrors };
}

function fleetAudit(
  context: ToolContext,
  fleetTool: FleetToolName,
  phase: "attempt" | "success",
  params: Record<string, unknown>,
): void {
  auditLog(
    {
      type: "audit",
      ts: new Date().toISOString(),
      correlationId: context.correlationId,
      identityId: context.identity.id,
      role: context.identity.role,
      tool: fleetTool,
      routerId: "(fleet)",
      phase,
      params,
    },
    context.appConfig.auditLogPath,
  );
}

/**
 * One fingerprint for the affected configuration across a fan-out's routers,
 * so a fleet token approves the state its preview saw on every router. A router
 * the caller may not touch, or that does not speak the tool's platform, is never
 * read (fanOut refuses it anyway). One that cannot be read counts as
 * "unreadable", so it coming back changes the fingerprint, and is reported so
 * the caller can leave it out of the write: its state was never previewed.
 * Reads run at most `concurrency` at a time, like the fan-out itself.
 */
async function fleetStateFingerprint(
  targetTool: ToolDefinition,
  toolName: string,
  params: Record<string, unknown>,
  routers: RouterConfig[],
  context: ToolContext,
  concurrency: number,
): Promise<{ fingerprint: string; unreadable: string[] }> {
  const sorted = [...routers].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const parts: [string, string][] = [];
  for (let i = 0; i < sorted.length; i += concurrency) {
    const batch = sorted.slice(i, i + concurrency);
    parts.push(
      ...(await Promise.all(
        batch.map(async (router): Promise<[string, string]> => {
          try {
            checkAuthz(context.identity, toolName, router.id);
            assertPlatformMatch(targetTool, router);
          } catch {
            return [router.id, "skipped"];
          }
          try {
            const routerContext = buildRouterToolContext({
              routerConfig: router,
              correlationId: context.correlationId,
              identity: context.identity,
              pool: context.connectionPool!,
              config: context.appConfig,
              registry: context.routerRegistry,
            });
            const callParams = { ...params, routerId: router.id };
            return [
              router.id,
              await fingerprintCall(routerContext.deviceClient, targetTool, callParams),
            ];
          } catch (err) {
            releaseOnAuthFailure(err, router.id, context.connectionPool);
            log.warn(
              { err, routerId: router.id },
              "Could not read state for the fleet fingerprint",
            );
            return [router.id, UNREADABLE];
          }
        }),
      )),
    );
  }
  return {
    fingerprint: combineFingerprints(parts),
    unreadable: parts.filter(([, fp]) => fp === UNREADABLE).map(([id]) => id),
  };
}

const UNREADABLE = "unreadable";

interface FanOutRequest {
  fleetTool: FleetToolName;
  input: FanOutInput;
  targetTool: ToolDefinition;
  routers: RouterConfig[];
  preErrors: BulkResult[];
  context: ToolContext;
  /** Audit the fan-out and each router call. Off for bulk_read, matching direct read-only calls. */
  audit: boolean;
}

/**
 * Run the inner tool on every router through the same per-router safety stack as a direct
 * call: authz, platform check, maintenance window, circuit breaker, and retry for read tools.
 * Write tools additionally get a snapshot and a journal entry per router.
 */
async function fanOut(req: FanOutRequest): Promise<ToolResult> {
  const { fleetTool, input, targetTool, context } = req;
  const isWrite = !targetTool.annotations.readOnlyHint;
  const snapshotDir = context.appConfig.snapshotDir;
  const journalPath = context.appConfig.journalPath;

  async function runForRouter(router: RouterConfig): Promise<BulkResult> {
    const start = Date.now();
    let journalId: string | undefined;
    const snapshots: SnapshotRecord = { taken: [], failed: [] };
    const loggedParams = loggableParams(targetTool, { ...input.params, routerId: router.id });
    try {
      checkAuthz(context.identity, input.toolName, router.id);
      // Authz first, so an unauthorized caller cannot learn a router's
      // device type from the platform error.
      assertPlatformMatch(targetTool, router);
      assertMaintenanceWindow(targetTool.annotations.destructiveHint, router, router.id);
      const routerContext = buildRouterToolContext({
        routerConfig: router,
        correlationId: context.correlationId,
        identity: context.identity,
        pool: context.connectionPool!,
        config: context.appConfig,
        registry: context.routerRegistry,
      });
      const toolParams = { ...input.params, routerId: router.id };

      const snapshotIds: string[] = [];
      if (isWrite) {
        for (const path of snapshotPathsFor(targetTool, toolParams as Record<string, unknown>)) {
          try {
            const meta = await takeSnapshot(
              routerContext.deviceClient,
              router.id,
              path,
              snapshotDir,
            );
            snapshotIds.push(meta.id);
            snapshots.taken.push(path);
          } catch (err) {
            snapshots.failed.push(path);
            log.warn(
              { err, path, routerId: router.id },
              `${fleetTool} snapshot failed — proceeding without snapshot`,
            );
          }
        }
      }

      const dryRun = isEffectiveDryRun(targetTool, toolParams as Record<string, unknown>);
      if (isWrite && journalPath) {
        journalId = recordAttempt({
          journalPath,
          identityId: context.identity.id,
          role: context.identity.role,
          tool: input.toolName,
          routerId: router.id,
          params: loggedParams,
          snapshotIds,
          snapshotPaths: snapshots.taken,
          dryRun,
        });
      }

      const cb = getOrCreateBreaker(context.circuitBreakers!, router.id, context.appConfig);
      routerContext.circuitBreaker = cb;
      routerContext.snapshots = snapshots;
      const runOnce = () =>
        targetTool.handler(toolParams as Record<string, unknown>, routerContext);
      const shouldRetry = targetTool.annotations.readOnlyHint && targetTool.retryable !== false;
      const result = await cb.execute(
        shouldRetry ? () => withRetry(runOnce, context.appConfig.retry) : runOnce,
      );
      const elapsed = Date.now() - start;
      if (journalId) {
        recordOutcome({
          journalPath: journalPath!,
          journalId,
          phase: "success",
          durationMs: elapsed,
          writtenPaths: snapshots.written,
        });
      }
      if (req.audit) {
        auditLog(
          {
            type: "audit",
            ts: new Date().toISOString(),
            correlationId: context.correlationId,
            identityId: context.identity.id,
            role: context.identity.role,
            tool: input.toolName,
            routerId: router.id,
            phase: "success",
            params: loggedParams,
            durationMs: elapsed,
          },
          context.appConfig.auditLogPath,
        );
      }
      // As for a single write: only a real write with a snapshot has something to restore.
      const rollbackId =
        journalId && !dryRun && restorablePaths(snapshots).length > 0 ? journalId : undefined;
      return {
        routerId: router.id,
        status: "ok",
        result,
        ...(rollbackId ? { journalId: rollbackId } : {}),
        durationMs: elapsed,
      };
    } catch (err) {
      const elapsed = Date.now() - start;
      const message = err instanceof Error ? err.message : String(err);
      releaseOnAuthFailure(err, router.id, context.connectionPool);
      if (journalId) {
        recordOutcome({
          journalPath: journalPath!,
          journalId,
          phase: "failure",
          outcome: message,
          durationMs: elapsed,
          writtenPaths: snapshots.written,
        });
      }
      if (req.audit) {
        auditLog(
          {
            type: "audit",
            ts: new Date().toISOString(),
            correlationId: context.correlationId,
            identityId: context.identity.id,
            role: context.identity.role,
            tool: input.toolName,
            routerId: router.id,
            phase: "failure",
            params: loggedParams,
            outcome: message,
            durationMs: elapsed,
          },
          context.appConfig.auditLogPath,
        );
      }
      return { routerId: router.id, status: "error", error: message, durationMs: elapsed };
    }
  }

  const results: BulkResult[] = [...req.preErrors];
  for (let i = 0; i < req.routers.length; i += input.concurrency) {
    const batch = req.routers.slice(i, i + input.concurrency);
    results.push(...(await Promise.all(batch.map(runForRouter))));
  }

  const succeeded = results.filter((r) => r.status === "ok").length;
  const failed = results.filter((r) => r.status === "error").length;

  if (req.audit) {
    fleetAudit(context, fleetTool, "success", { toolName: input.toolName, succeeded, failed });
  }

  return {
    content: [
      `Executed ${input.toolName} on ${results.length} routers: ${succeeded} succeeded, ${failed} failed`,
      ...results.map(routerBlock),
    ].join("\n\n"),
    structuredContent: {
      toolName: input.toolName,
      totalRouters: results.length,
      succeeded,
      failed,
      results,
    },
  };
}

export function createFleetTools(baseTools: ToolDefinition[]): ToolDefinition[] {
  const toolMap = new Map(baseTools.map((t) => [t.name, t]));

  const checkRouterHealthTool: ToolDefinition = {
    name: "check_router_health",
    title: "Check Router Health",
    description:
      "Probe a device: RouterOS routers via system/resource, SwOS switches via sys.b. Returns health status, firmware version, uptime, and (RouterOS only) CPU load and memory info. Unlike other tools, this never throws — unreachable devices are reported as healthy=false.",
    inputSchema: checkHealthInputSchema,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    platform: "any",
    async handler(params: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
      checkHealthInputSchema.parse(params);
      log.info({ routerId: context.routerId }, "Checking router health");
      const startMs = Date.now();

      try {
        const resource = context.swosClient
          ? swosResourceRecord(await context.swosClient.get("sys.b"))
          : (await context.routerClient.get<RouterOSRecord>("system/resource"))[0];
        const latencyMs = Date.now() - startMs;
        if (!context.swosClient) {
          recordRouterVersion(context.routerId, context.routerConfig.host, resource?.["version"]);
        }

        const result = {
          routerId: context.routerId,
          healthy: true,
          rosVersion: resource?.["version"] as string | undefined,
          uptime: resource?.["uptime"] as string | undefined,
          cpuLoad: resource?.["cpu-load"] as string | undefined,
          freeMemory: resource?.["free-memory"] as string | undefined,
          totalMemory: resource?.["total-memory"] as string | undefined,
          latencyMs,
        };

        return {
          content: `Router ${context.routerId} is healthy (${latencyMs}ms)${healthDetail(resource)}`,
          structuredContent: result,
        };
      } catch (err) {
        const latencyMs = Date.now() - startMs;
        const message = err instanceof Error ? err.message : String(err);
        // This tool never throws, so the executor never sees the auth failure.
        releaseOnAuthFailure(err, context.routerId, context.connectionPool);
        return {
          content: `Router ${context.routerId} is unhealthy: ${message}`,
          structuredContent: {
            routerId: context.routerId,
            healthy: false,
            latencyMs,
            error: message,
          },
        };
      }
    },
  };

  const bulkExecuteTool: ToolDefinition = {
    name: "bulk_execute",
    title: "Bulk Execute",
    description:
      "Fan out a single-router tool to many routers in parallel (up to `concurrency`), targeted by routerIds or tag. Write tools need two-step confirmation for every role: call without `confirmationToken` to get a fleet token, then re-call with it. Read-only tools fan out immediately. Writes snapshot+journal each router for rollback. Returns per-router results with succeeded/failed counts. To fan out a read-only tool, prefer bulk_read.",
    inputSchema: bulkExecuteInputSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    skipRouterContext: true,
    async handler(params: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
      const parsed = bulkExecuteInputSchema.parse(params);
      assertSingleTarget(parsed);

      log.info(
        { toolName: parsed.toolName, concurrency: parsed.concurrency },
        "bulk_execute invoked",
      );

      fleetAudit(context, "bulk_execute", "attempt", {
        toolName: parsed.toolName,
        routerIds: parsed.routerIds,
        tags: parsed.tags,
      });

      const targetTool = resolveInnerTool("bulk_execute", parsed.toolName, toolMap);
      const resolved = resolveRouters("bulk_execute", parsed, context);
      const { preErrors } = resolved;
      let { routers } = resolved;

      const isWrite = !targetTool.annotations.readOnlyHint;

      // Every write is gated, not only destructive ones: a fan-out multiplies the
      // blast radius of any write, and an annotation slip must not open the fleet.
      if (isWrite) {
        const routerIdList = routers.map((r) => r.id);
        const toolParams = parsed.params as Record<string, unknown>;
        const state = await fleetStateFingerprint(
          targetTool,
          parsed.toolName,
          toolParams,
          routers,
          context,
          parsed.concurrency,
        );
        checkFleetConfirmation(
          {
            toolName: parsed.toolName,
            routerIds: routerIdList,
            params: toolParams,
            identityId: context.identity.id,
            submittedToken: parsed.confirmationToken,
            stateFingerprint: state.fingerprint,
            unreadableRouterIds: state.unreadable,
          },
          context.appConfig.confirmationSecret,
        );
        // Unreadable at issue and again now, so the token matched without ever
        // seeing these routers' state: writing to them would apply an
        // unpreviewed change should they answer by the time fanOut reaches them.
        if (state.unreadable.length > 0) {
          const skipped = new Set(state.unreadable);
          for (const id of state.unreadable) {
            preErrors.push({
              routerId: id,
              status: "error",
              error: `STATE_UNREADABLE: router "${id}"'s state could not be read when confirming, so it was not written. Re-run bulk_execute for it once it answers.`,
              durationMs: 0,
            });
          }
          routers = routers.filter((r) => !skipped.has(r.id));
        }
      }

      return fanOut({
        fleetTool: "bulk_execute",
        input: parsed,
        targetTool,
        routers,
        preErrors,
        context,
        audit: true,
      });
    },
  };

  const bulkReadTool: ToolDefinition = {
    name: "bulk_read",
    title: "Bulk Read",
    description:
      "Fan out a read-only single-router tool (list_*, get_* and others annotated read-only) to many routers in parallel (up to `concurrency`), targeted by routerIds or tag. Unlike bulk_execute, the server refuses every write tool and the traffic-generating diagnostics (ping, traceroute, torch, bandwidth_test) with BULK_READ_TOOL_NOT_READ_ONLY, and never needs a confirmation token, snapshot or journal — so an MCP client can allow bulk_read without allowing fleet-wide writes. Use bulk_execute for anything else. Returns per-router results with succeeded/failed counts.",
    inputSchema: bulkReadInputSchema,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    skipRouterContext: true,
    async handler(params: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
      const parsed = bulkReadInputSchema.parse(params);
      assertSingleTarget(parsed);

      log.info({ toolName: parsed.toolName, concurrency: parsed.concurrency }, "bulk_read invoked");

      const targetTool = resolveInnerTool("bulk_read", parsed.toolName, toolMap);
      assertBulkReadable(targetTool);
      const { routers, preErrors } = resolveRouters("bulk_read", parsed, context);

      return fanOut({
        fleetTool: "bulk_read",
        input: parsed,
        targetTool,
        routers,
        preErrors,
        context,
        audit: false,
      });
    },
  };

  return [checkRouterHealthTool, bulkExecuteTool, bulkReadTool, listRoutersTool];
}
