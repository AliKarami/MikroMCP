import { z } from "zod";
import { enrichError } from "../errors/error-enricher.js";
import { MikroMCPError, ErrorCategory } from "../errors/error-types.js";
import type { RouterOSRestClient } from "../../adapter/rest-client.js";
import type { SwosClient } from "../../adapter/swos-client.js";
import type { DeviceClient } from "../../adapter/connection-pool.js";
import type { DeviceType, RouterConfig, RouterOSRecord } from "../../types.js";
import type { Identity } from "../../types.js";
import type { SshClient } from "../../adapter/ssh-client.js";
import type { FtpClient } from "../../adapter/ftp-client.js";
import type { SftpClient } from "../../adapter/sftp-client.js";
import type { RouterRegistry } from "../../config/router-registry.js";
import type { IdentityRegistry } from "../../config/identity-registry.js";
import type { ConnectionPool } from "../../adapter/connection-pool.js";
import type { CircuitBreaker } from "../../adapter/circuit-breaker.js";
import type { AppConfig } from "../../config/app-config.js";

export interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: z.ZodType;
  outputSchema?: z.ZodType;
  annotations: ToolAnnotations;
  /**
   * When false, a read-only tool is NOT auto-retried by the executor. Use for
   * read tools whose call has side effects or cost that make a silent retry
   * undesirable (e.g. an external HTTP request or a timed saturation test).
   * Defaults to true (retry enabled) for read tools.
   */
  retryable?: boolean;
  /**
   * Paths whose state is captured before the write, so `rollback_change` can
   * restore it. A function when the target depends on the call's arguments
   * (e.g. the SwOS endpoint being written).
   */
  snapshotPaths?: string[] | ((params: Record<string, unknown>) => string[]);
  /**
   * Paths whose state a confirmation token binds (see state-fingerprint.ts).
   * Defaults to the snapshot paths; set it when the tool snapshots elsewhere,
   * as apply_plan does per step.
   */
  statePaths?: (params: Record<string, unknown>) => string[];
  /**
   * The dynamic records this call acts on. A state fingerprint drops dynamic
   * records (they churn on their own), so a tool that writes one (making a
   * dynamic DHCP lease static) names it here to keep it bound.
   */
  stateDynamicTargets?: (params: Record<string, unknown>) => DynamicTargets | undefined;
  /**
   * Parameters as they may be written to the audit log and the write journal.
   * The generic redaction drops well-known secret keys; a tool whose parameter
   * can carry a secret inside a free-form value (a config document) scrubs it
   * here, before anything is logged. It must return a new object and leave the
   * one passed in untouched: the handler and the confirmation token use it.
   */
  redactParams?: (params: Record<string, unknown>) => Record<string, unknown>;
  /** When true, tool-registry skips per-router setup (routerId, circuit breaker, client). Use for fleet tools that manage their own router contexts. */
  skipRouterContext?: boolean;
  /**
   * Device platform this tool runs on. Defaults to "routeros"; the executor
   * refuses to run a tool against a device whose platform does not match.
   * Use "any" for tools that handle every platform themselves.
   */
  platform?: ToolPlatform;
  handler: (params: Record<string, unknown>, context: ToolContext) => Promise<ToolResult>;
}

/** Selects, by path, the dynamic records a call acts on. */
export type DynamicTargets = (path: string, record: RouterOSRecord) => boolean;

/** Platform a tool targets: a concrete device type, or "any" for platform-aware tools. */
export type ToolPlatform = DeviceType | "any";

/** The parameters of one call as they may be logged. */
export function loggableParams(
  tool: ToolDefinition,
  params: Record<string, unknown>,
): Record<string, unknown> {
  if (!tool.redactParams) return params;
  try {
    return tool.redactParams(params);
  } catch {
    // A redactor that fails must not leave the raw parameters to the log.
    return { routerId: params.routerId, params: "<withheld: redaction failed>" };
  }
}

/**
 * Whether a call will run as a dry run, schema defaults applied: several SwOS
 * tools default dryRun to true, so the raw arguments alone can't tell. An
 * argument set the schema rejects never reaches the router either way.
 */
export function isEffectiveDryRun(tool: ToolDefinition, params: Record<string, unknown>): boolean {
  try {
    return (tool.inputSchema.parse(params) as Record<string, unknown>).dryRun === true;
  } catch {
    return params.dryRun === true;
  }
}

/** Snapshot paths for one call, resolving the argument-derived form. */
export function snapshotPathsFor(tool: ToolDefinition, params: Record<string, unknown>): string[] {
  return typeof tool.snapshotPaths === "function"
    ? tool.snapshotPaths(params)
    : (tool.snapshotPaths ?? []);
}

/** Paths whose state a confirmation token for this call binds. */
export function statePathsFor(tool: ToolDefinition, params: Record<string, unknown>): string[] {
  return tool.statePaths ? tool.statePaths(params) : snapshotPathsFor(tool, params);
}

export interface SnapshotRecord {
  taken: string[];
  failed: string[];
  /**
   * Filled in by a handler that snapshots more than it writes: the paths it sent
   * a write to, answered or not. The journal keeps it, so rollback_change leaves
   * the other paths alone. Unset means every snapshotted path may have changed.
   */
  written?: string[];
}

/** The snapshotted paths rollback_change would restore for this write. */
export function restorablePaths(snapshots: SnapshotRecord): string[] {
  const { taken, written } = snapshots;
  return written ? taken.filter((path) => written.includes(path)) : taken;
}

export interface ToolContext {
  /**
   * Pooled RouterOS REST client. Platform gating guarantees this is a real REST
   * client for every tool that declares (or defaults to) `platform: "routeros"`.
   * Tools with `platform: "any"` must check `deviceClient` instead.
   */
  routerClient: RouterOSRestClient;
  /** The pooled client as it actually is — a REST client or a SwOS client. */
  deviceClient: DeviceClient;
  /** SwOS ".b" API client, only set when the router's deviceType is "swos". */
  swosClient?: SwosClient;
  routerId: string;
  correlationId: string;
  routerConfig: RouterConfig;
  sshClient: SshClient;
  ftpClient: FtpClient;
  sftpClient: SftpClient;
  identity: Identity;
  routerRegistry?: RouterRegistry;
  identityRegistry?: IdentityRegistry;
  connectionPool?: ConnectionPool;
  /** Per-router circuit breaker — set for router-context calls; used by apply_plan to gate sub-steps. */
  circuitBreaker?: CircuitBreaker;
  /** Registry of per-router circuit breakers — set for fleet tools so bulk_execute can gate each router. */
  circuitBreakers?: Map<string, CircuitBreaker>;
  /** Server-wide configuration. Use this instead of reading process.env in tool handlers. */
  appConfig: AppConfig;
  /** What the executor snapshotted before this write, by path, and what it could not. */
  snapshots?: SnapshotRecord;
}

export interface ToolResult {
  content: string;
  structuredContent: Record<string, unknown>;
  isError?: boolean;
}

/** Enrich a caught error with router/tool context for a handler catch block. */
export function toolError(err: unknown, context: ToolContext, tool: string): MikroMCPError {
  return enrichError(err, { routerId: context.routerId, tool });
}

/**
 * Stand-in for a context capability that does not exist for this call. Touching
 * any member throws a typed error instead of the `TypeError` a `null` cast
 * would produce.
 */
export function unavailableCapability<T extends object>(
  code: string,
  message: string,
  suggestedAction: string,
): T {
  return new Proxy({} as T, {
    get() {
      throw new MikroMCPError({
        category: ErrorCategory.INTERNAL,
        code,
        message,
        recoverability: { retryable: false, suggestedAction },
      });
    },
  });
}
