import { nanoid } from "nanoid";
import { withContext } from "../observability/correlation.js";
import { getCurrentIdentity, getStdioIdentity } from "../middleware/auth.js";
import { checkAuthz, checkToolAllowed } from "../middleware/authz.js";
import { checkConfirmation } from "../middleware/confirmation.js";
import { auditLog } from "../observability/audit-log.js";
import { takeSnapshot } from "../domain/snapshot/snapshot-engine.js";
import { fingerprintCall } from "../domain/snapshot/state-fingerprint.js";
import { recordAttempt, recordOutcome } from "../domain/snapshot/write-journal.js";
import { withRetry } from "../adapter/retry-engine.js";
import { isWithinMaintenanceWindow } from "../config/maintenance-window.js";
import { buildRouterToolContext } from "./tool-context.js";
import { formatToolResult, formatError } from "./response-formatter.js";
import { withDryRunDiff } from "../domain/tools/pagination.js";
import type { McpToolResponse } from "./response-formatter.js";
import { MikroMCPError, ErrorCategory } from "../domain/errors/error-types.js";
import { enrichError } from "../domain/errors/error-enricher.js";
import { createLogger } from "../observability/logger.js";
import { recordToolCall } from "../observability/metrics.js";
import { CircuitBreaker } from "../adapter/circuit-breaker.js";
import type {
  SnapshotRecord,
  ToolContext,
  ToolDefinition,
} from "../domain/tools/tool-definition.js";
import {
  restorablePaths,
  snapshotPathsFor,
  loggableParams,
  unavailableCapability,
  isEffectiveDryRun,
} from "../domain/tools/tool-definition.js";
import type { RouterRegistry } from "../config/router-registry.js";
import type { Identity, RouterConfig } from "../types.js";
import type { ConnectionPool } from "../adapter/connection-pool.js";
import type { AppConfig } from "../config/app-config.js";
import type { IdentityRegistry } from "../config/identity-registry.js";
import { releaseOnAuthFailure } from "./auth-failure.js";

const log = createLogger("tool-executor");

/** Error categories where a write's outcome on the router is ambiguous (it may have applied). */
const AMBIGUOUS_WRITE_CATEGORIES = new Set<ErrorCategory>([
  ErrorCategory.ROUTER_TIMEOUT,
  ErrorCategory.ROUTER_UNREACHABLE,
]);

/**
 * Write tools whose results already say how to undo them: apply_plan gives each
 * step its own journal ID, rollback_change is the undo, and plan_changes writes
 * nothing.
 */
const REPORTS_OWN_ROLLBACK = new Set(["apply_plan", "rollback_change", "plan_changes"]);

const VERIFY_STATE_PREFIX =
  "The write may already have been applied — verify router state before retrying. ";

/**
 * Resolve the target router id for a tool call. Precedence:
 *   1. Explicit `routerId` argument (must be a known router).
 *   2. `MIKROMCP_DEFAULT_ROUTER` config (must be a known router).
 *   3. The sole configured router when exactly one exists.
 * Throws a VALIDATION error listing available routers when none applies.
 */
function resolveRouterId(
  explicit: string | undefined,
  registry: RouterRegistry,
  config: AppConfig,
): string {
  if (explicit) {
    return explicit;
  }

  const fallback = config.defaultRouter ?? registry.soleRouterId();
  if (fallback) {
    return fallback;
  }

  const available = registry.routerIds();
  throw new MikroMCPError({
    category: ErrorCategory.VALIDATION,
    code: "MISSING_ROUTER_ID",
    message:
      available.length > 0
        ? `routerId is required: more than one router is configured. Available: ${available.join(", ")}.`
        : "routerId is required, but no routers are configured.",
    details: { availableRouters: available },
    recoverability: {
      retryable: false,
      suggestedAction:
        available.length > 0
          ? "Provide a routerId, or set MIKROMCP_DEFAULT_ROUTER to choose a default."
          : "Configure at least one router in routers.yaml.",
    },
  });
}

export interface ToolExecutorDeps {
  registry: RouterRegistry;
  pool: ConnectionPool;
  circuitBreakers: Map<string, CircuitBreaker>;
  config: AppConfig;
  identityRegistry: IdentityRegistry;
}

/** Get the per-router circuit breaker, creating and registering it on first use. */
export function getOrCreateBreaker(
  circuitBreakers: Map<string, CircuitBreaker>,
  routerId: string,
  config: AppConfig,
): CircuitBreaker {
  let cb = circuitBreakers.get(routerId);
  if (!cb) {
    cb = new CircuitBreaker(routerId, {
      failureThreshold: config.circuitBreaker.failureThreshold,
      cooldownMs: config.circuitBreaker.cooldownMs,
    });
    circuitBreakers.set(routerId, cb);
  }
  return cb;
}

/**
 * Throw OUTSIDE_MAINTENANCE_WINDOW when a destructive tool is invoked outside a
 * router's configured maintenance windows. No-op for non-destructive tools or
 * routers without windows.
 */
export function assertMaintenanceWindow(
  isDestructive: boolean,
  routerConfig: RouterConfig,
  routerId: string,
): void {
  if (!isDestructive) return;
  const windows = routerConfig.maintenanceWindows;
  if (windows && windows.length > 0 && !isWithinMaintenanceWindow(windows, new Date())) {
    throw new MikroMCPError({
      category: ErrorCategory.PERMISSION_DENIED,
      code: "OUTSIDE_MAINTENANCE_WINDOW",
      message: `Router "${routerId}" has maintenance windows configured. Destructive operations are only permitted during scheduled windows.`,
      details: { maintenanceWindows: windows },
      recoverability: {
        retryable: true,
        suggestedAction:
          "Wait for a scheduled maintenance window, or remove maintenanceWindows from routers.yaml to allow unrestricted access.",
      },
    });
  }
}

/**
 * Placeholder for router-scoped capabilities that a fleet tool
 * (`skipRouterContext`) does not have. Accessing any member throws a clear
 * typed error instead of the `TypeError` a `null` cast would produce.
 */
function fleetUnavailable<T extends object>(what: string): T {
  return unavailableCapability<T>(
    "FLEET_CONTEXT_UNAVAILABLE",
    `${what} is not available in a fleet-tool context (skipRouterContext). Target a specific router instead.`,
    "Use a router-scoped tool, or pass a routerId to operate on one router.",
  );
}

/**
 * Refuse to run a tool against a device it does not speak to: RouterOS REST and
 * the SwOS ".b" API are entirely different wire protocols. Tools declaring
 * `platform: "any"` handle both themselves and are always allowed.
 */
export function assertPlatformMatch(tool: ToolDefinition, routerConfig: RouterConfig): void {
  const toolPlatform = tool.platform ?? "routeros";
  const devicePlatform = routerConfig.deviceType ?? "routeros";
  if (toolPlatform === "any" || toolPlatform === devicePlatform) return;

  throw new MikroMCPError({
    category: ErrorCategory.VALIDATION,
    code: "PLATFORM_MISMATCH",
    message: `Tool "${tool.name}" runs on ${toolPlatform} devices, but router "${routerConfig.id}" is a ${devicePlatform} device.`,
    details: { toolPlatform, devicePlatform },
    recoverability: {
      retryable: false,
      suggestedAction:
        toolPlatform === "swos"
          ? "Target a SwOS switch instead — check list_routers for the deviceType of each device."
          : "Target a RouterOS device instead — check list_routers for the deviceType of each device.",
    },
  });
}

export async function executeToolCall(
  tool: ToolDefinition,
  args: Record<string, unknown>,
  deps: ToolExecutorDeps,
): Promise<McpToolResponse> {
  const { registry, pool, circuitBreakers, config, identityRegistry } = deps;
  const correlationId = nanoid();

  return withContext({ correlationId, tool: tool.name }, async () => {
    const startMs = Date.now();
    let journalId: string | undefined;
    const snapshots: SnapshotRecord = { taken: [], failed: [] };
    // What the audit log and the journal may hold, settled before anything can
    // fail: a call refused by authz or the platform check is logged too.
    let loggedArgs = loggableParams(tool, args);

    try {
      const identity =
        getCurrentIdentity() ?? getStdioIdentity(config.stdioIdentity, identityRegistry);

      if (tool.skipRouterContext) {
        // No single router to scope, but the tool itself must still be allowed;
        // router scope is the fleet tool's own job (per target, or by filtering).
        checkToolAllowed(identity, tool.name);
        const fleetContext: ToolContext = {
          routerClient: fleetUnavailable<ToolContext["routerClient"]>("routerClient"),
          deviceClient: fleetUnavailable<ToolContext["deviceClient"]>("deviceClient"),
          routerId: "",
          correlationId,
          routerConfig: fleetUnavailable<ToolContext["routerConfig"]>("routerConfig"),
          sshClient: fleetUnavailable<ToolContext["sshClient"]>("sshClient"),
          ftpClient: fleetUnavailable<ToolContext["ftpClient"]>("ftpClient"),
          sftpClient: fleetUnavailable<ToolContext["sftpClient"]>("sftpClient"),
          identity,
          routerRegistry: registry,
          identityRegistry,
          connectionPool: pool,
          circuitBreakers,
          appConfig: config,
        };
        const fleetResult = await tool.handler(args, fleetContext);
        recordToolCall(tool.name, "success");
        return formatToolResult(fleetResult);
      }

      const routerId = resolveRouterId(args.routerId as string | undefined, registry, config);
      args.routerId = routerId;
      loggedArgs = { ...loggedArgs, routerId };

      checkAuthz(identity, tool.name, routerId);

      const routerConfig = registry.getRouter(routerId);

      assertPlatformMatch(tool, routerConfig);

      assertMaintenanceWindow(tool.annotations.destructiveHint, routerConfig, routerId);

      const toolContext = buildRouterToolContext({
        routerConfig,
        correlationId,
        identity,
        pool,
        config,
        registry,
      });

      const cb = getOrCreateBreaker(circuitBreakers, routerId, config);
      toolContext.circuitBreaker = cb;

      const { confirmationToken: _ct, ...handlerArgs } = args;

      if (tool.annotations.destructiveHint && config.confirmationSecret) {
        await checkConfirmation(
          tool.name,
          routerId,
          args,
          identity,
          config.confirmationSecret,
          () => fingerprintCall(toolContext.deviceClient, tool, handlerArgs),
        );
      }

      const shouldAudit = tool.annotations.destructiveHint || !tool.annotations.readOnlyHint;
      if (shouldAudit) {
        auditLog(
          {
            type: "audit",
            ts: new Date().toISOString(),
            correlationId,
            identityId: identity.id,
            role: identity.role,
            tool: tool.name,
            routerId,
            phase: "attempt",
            params: loggedArgs,
          },
          config.auditLogPath,
        );
      }

      const snapshotIds: string[] = [];
      if (!tool.annotations.readOnlyHint) {
        for (const path of snapshotPathsFor(tool, handlerArgs)) {
          try {
            const meta = await takeSnapshot(
              toolContext.deviceClient,
              routerId,
              path,
              config.snapshotDir,
            );
            snapshotIds.push(meta.id);
            snapshots.taken.push(path);
            log.debug({ snapshotId: meta.id, path }, "Snapshot taken");
          } catch (err) {
            snapshots.failed.push(path);
            log.warn({ err, path, routerId }, "Snapshot failed — proceeding without snapshot");
          }
        }
      }
      toolContext.snapshots = snapshots;

      const dryRun = !tool.annotations.readOnlyHint && isEffectiveDryRun(tool, handlerArgs);

      if (!tool.annotations.readOnlyHint && config.journalPath) {
        const { confirmationToken: _token, ...journalArgs } = loggedArgs;
        journalId = recordAttempt({
          journalPath: config.journalPath,
          identityId: identity.id,
          role: identity.role,
          tool: tool.name,
          routerId,
          params: journalArgs,
          snapshotIds,
          snapshotPaths: snapshots.taken,
          dryRun,
        });
      }

      const runHandler = () => tool.handler(handlerArgs, toolContext);

      const shouldRetry = tool.annotations.readOnlyHint && tool.retryable !== false;
      const executeHandler = () =>
        cb.execute(shouldRetry ? () => withRetry(runHandler, config.retry) : runHandler);

      const result = await executeHandler();

      // A dry run must be impossible to mistake for a write: its changes block
      // reads like success (and write_swos_blob's dryRun defaults to true,
      // unlike every RouterOS write tool — #140), so the verdict goes into
      // structuredContent and becomes the first line of the text. A handler
      // that reports `applied` itself (plan_changes previews writes without
      // making them) is left alone.
      if (!tool.annotations.readOnlyHint) {
        if (result.structuredContent.applied === undefined) {
          result.structuredContent = { ...result.structuredContent, applied: !dryRun };
        }
        if (dryRun) {
          result.content = withDryRunDiff(result.content, result.structuredContent);
          result.content = `NOT APPLIED — dry run only. Pass dryRun: false to write this change.\n${result.content}`;
        }
      }

      if (journalId) {
        recordOutcome({
          journalPath: config.journalPath!,
          journalId,
          phase: "success",
          durationMs: Date.now() - startMs,
          autoRevert: result.structuredContent.autoRevert,
          writtenPaths: snapshots.written,
        });
        // Surface the journal ID only when rollback_change could use it: a real
        // write with at least one snapshot. Dry runs, plan_changes, apply_plan's
        // own entry and run_command journal too, but have nothing to restore —
        // and a dry run's snapshot would roll back any change made since.
        if (!dryRun && restorablePaths(snapshots).length > 0) {
          result.structuredContent = { ...result.structuredContent, journalId };
          result.content += `\nJournal ID: ${journalId} (pass to rollback_change to undo).`;
        }
      }

      // Silence about a journal ID read as "something went wrong", when for
      // most writes it means there is nothing for rollback_change to restore.
      // Say which, so nobody has to guess before relying on an undo (#156).
      if (
        !tool.annotations.readOnlyHint &&
        !dryRun &&
        result.structuredContent.applied !== false &&
        !REPORTS_OWN_ROLLBACK.has(tool.name)
      ) {
        const restorable = restorablePaths(snapshots);
        const rollback =
          restorable.length > 0 && journalId
            ? { available: true, journalId, snapshotted: restorable }
            : snapshots.written?.length === 0
              ? {
                  available: false,
                  reason: "NOTHING_WRITTEN",
                  detail: "This call wrote nothing, so there is nothing to restore.",
                }
              : snapshots.failed.length > 0
                ? {
                    available: false,
                    reason: "SNAPSHOT_FAILED",
                    detail: `The snapshot of ${snapshots.failed.join(", ")} failed, so there is nothing to restore.`,
                  }
                : {
                    available: false,
                    reason: "NO_SNAPSHOT",
                    detail: `${tool.name} takes no snapshot of the configuration, so rollback_change cannot undo it. Note the undo yourself before relying on it.`,
                  };
        result.structuredContent = { ...result.structuredContent, rollback };
        if (!rollback.available) {
          result.content += `\nNot undoable with rollback_change: ${rollback.detail}`;
        }
      }

      if (shouldAudit) {
        auditLog(
          {
            type: "audit",
            ts: new Date().toISOString(),
            correlationId,
            identityId: identity.id,
            role: identity.role,
            tool: tool.name,
            routerId,
            phase: "success",
            params: loggedArgs,
            durationMs: Date.now() - startMs,
          },
          config.auditLogPath,
        );
      }

      log.info({ tool: tool.name, routerId, correlationId }, "Tool executed successfully");
      recordToolCall(tool.name, "success");
      return formatToolResult(result);
    } catch (err) {
      const error = err instanceof MikroMCPError ? err : enrichError(err, { tool: tool.name });

      // A write that timed out or lost the connection may already have been
      // applied on the router — retrying blindly can double-apply. Tell the
      // caller to verify state first.
      if (
        !tool.annotations.readOnlyHint &&
        AMBIGUOUS_WRITE_CATEGORIES.has(error.category) &&
        !error.recoverability.suggestedAction.startsWith(VERIFY_STATE_PREFIX)
      ) {
        error.recoverability.suggestedAction = `${VERIFY_STATE_PREFIX}${error.recoverability.suggestedAction}`;
      }

      const failedRouterId = args.routerId as string | undefined;
      if (failedRouterId && releaseOnAuthFailure(error, failedRouterId, pool)) {
        log.info({ routerId: failedRouterId }, "Evicted pooled client after auth failure");
      }

      if (journalId) {
        recordOutcome({
          journalPath: config.journalPath!,
          journalId,
          phase: "failure",
          outcome: error.code,
          durationMs: Date.now() - startMs,
          autoRevert: error.details?.autoRevert,
          writtenPaths: snapshots.written,
        });
      }

      const shouldAudit = tool.annotations.destructiveHint || !tool.annotations.readOnlyHint;
      if (shouldAudit && error.category !== ErrorCategory.APPROVAL_REQUIRED) {
        const routerId = (args.routerId as string | undefined) ?? "unknown";
        // The stdio identity is looked up per call, so a reload can remove it
        // between the start of the call and this point. Without an identity
        // there is nobody to audit; the failure is still logged below.
        let identity: Identity | undefined;
        try {
          identity =
            getCurrentIdentity() ?? getStdioIdentity(config.stdioIdentity, identityRegistry);
        } catch {
          identity = undefined;
        }
        if (identity) {
          auditLog(
            {
              type: "audit",
              ts: new Date().toISOString(),
              correlationId,
              identityId: identity.id,
              role: identity.role,
              tool: tool.name,
              routerId,
              phase: "failure",
              params: loggedArgs,
              outcome: error.code,
              durationMs: Date.now() - startMs,
            },
            config.auditLogPath,
          );
        }
      }

      log.error({ err: error, tool: tool.name, correlationId }, "Tool execution failed");
      recordToolCall(tool.name, "error");
      return formatError(error);
    }
  });
}
