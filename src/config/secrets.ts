// ---------------------------------------------------------------------------
// MikroMCP - Credential isolation
// ---------------------------------------------------------------------------

import { execFileSync } from "node:child_process";
import type { RouterConfig } from "../types.js";
import { MikroMCPError, ErrorCategory } from "../domain/errors/error-types.js";

export interface Credentials {
  username: string;
  password: string;
}

export interface CredentialOptions {
  /** How long a `passwordCommand` may run. */
  commandTimeoutMs?: number;
}

const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
const MAX_COMMAND_OUTPUT_BYTES = 64 * 1024;

interface CachedCredentials {
  key: string;
  credentials: Credentials;
}

const commandCache = new Map<string, CachedCredentials>();

/**
 * Retrieve credentials for the given router configuration.
 *
 * - source="env": reads `{envPrefix}_USER` and `{envPrefix}_PASS` from the
 *   process environment. Throws a CONFIGURATION error if the user is missing
 *   or empty, or the password variable is not set at all. A password set to
 *   the empty string is a real password: SwOS switches (and older RouterOS)
 *   ship with an admin account that has none.
 * - source="command": the user name comes from routers.yaml and the password
 *   is what `passwordCommand` prints, so it can stay in an OS credential store.
 *   The command runs once per router and the result is cached in memory until
 *   `forgetCredentials` (called after an authentication failure).
 * - source="vault": not yet supported; throws a CONFIGURATION error.
 *
 * Credentials are never logged.
 */
export function getCredentials(router: RouterConfig, options: CredentialOptions = {}): Credentials {
  const { source, envPrefix, vaultPath } = router.credentials;

  if (source === "command") {
    return commandCredentials(router, options);
  }

  if (source === "vault") {
    throw new MikroMCPError({
      category: ErrorCategory.CONFIGURATION,
      code: "VAULT_NOT_SUPPORTED",
      message: `Vault credential source is not supported in v0.1 (vaultPath=${vaultPath ?? "n/a"})`,
      recoverability: {
        retryable: false,
        suggestedAction:
          'Switch to source="env" or source="command" and provide credentials that way.',
      },
    });
  }

  if (!envPrefix) {
    throw new MikroMCPError({
      category: ErrorCategory.CONFIGURATION,
      code: "MISSING_ENV_PREFIX",
      message: `Router "${router.id}" uses source="env" but no envPrefix is configured`,
      recoverability: {
        retryable: false,
        suggestedAction: "Set envPrefix in the router configuration.",
      },
    });
  }

  const userKey = `${envPrefix}_USER`;
  const passKey = `${envPrefix}_PASS`;

  const username = process.env[userKey];
  const password = process.env[passKey];

  if (!username || password === undefined) {
    const missing = [!username ? userKey : null, password === undefined ? passKey : null].filter(
      Boolean,
    );

    throw new MikroMCPError({
      category: ErrorCategory.CONFIGURATION,
      code: "MISSING_CREDENTIALS",
      message: `Missing environment variable(s) for router "${router.id}": ${missing.join(", ")}`,
      details: { missing },
      recoverability: {
        retryable: false,
        suggestedAction: `Set the ${missing.join(" and ")} environment variable(s).`,
      },
    });
  }

  return { username, password };
}

/** Drop a router's cached `passwordCommand` result, so the next call runs the command again. */
export function forgetCredentials(routerId: string): void {
  commandCache.delete(routerId);
}

function commandCredentials(router: RouterConfig, options: CredentialOptions): Credentials {
  const { username, passwordCommand } = router.credentials;
  if (!username || !passwordCommand || passwordCommand.length === 0) {
    throw new MikroMCPError({
      category: ErrorCategory.CONFIGURATION,
      code: "MISSING_PASSWORD_COMMAND",
      message: `Router "${router.id}" uses source="command" but username or passwordCommand is not configured`,
      recoverability: {
        retryable: false,
        suggestedAction:
          "Set credentials.username and credentials.passwordCommand in routers.yaml.",
      },
    });
  }

  // Keyed on the configuration, so an edited command (reload_config) is run again.
  const key = JSON.stringify([username, passwordCommand]);
  const cached = commandCache.get(router.id);
  if (cached?.key === key) return cached.credentials;

  const credentials = {
    username,
    password: runPasswordCommand(router.id, passwordCommand, options),
  };
  commandCache.set(router.id, { key, credentials });
  return credentials;
}

/**
 * Synchronous on purpose: credentials are resolved on the hot path of every
 * tool call, and the cache means the event loop blocks only on a router's
 * first call and after an authentication failure.
 */
function runPasswordCommand(
  routerId: string,
  command: string[],
  options: CredentialOptions,
): string {
  const [program, ...args] = command;
  const timeoutMs = options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
  let output: string;
  try {
    output = execFileSync(program, args, {
      encoding: "utf8",
      // stdin closed: a helper that prompts sees end-of-file instead of hanging
      // a server that has no terminal (Claude Desktop starts it without one).
      stdio: ["ignore", "pipe", "pipe"],
      timeout: timeoutMs,
      maxBuffer: MAX_COMMAND_OUTPUT_BYTES,
      windowsHide: true,
    });
  } catch (err) {
    throw passwordCommandError(routerId, program, describeFailure(err, timeoutMs));
  }
  return output.replace(/\r?\n$/, "");
}

// The helper's stdout and stderr are left out of every message: either may hold the secret.
function describeFailure(err: unknown, timeoutMs: number): string {
  const e = err as NodeJS.ErrnoException & { status?: number | null; signal?: string | null };
  if (e.code === "ENOENT") return "was not found (check the program name and PATH)";
  if (e.code === "ETIMEDOUT") return `did not finish within ${timeoutMs}ms`;
  if (e.code === "ENOBUFS") return `printed more than ${MAX_COMMAND_OUTPUT_BYTES} bytes`;
  if (typeof e.status === "number") return `exited with code ${e.status}`;
  if (e.signal) return `was killed by ${e.signal}`;
  return `could not be run (${e.code ?? "unknown error"})`;
}

function passwordCommandError(routerId: string, program: string, reason: string): MikroMCPError {
  return new MikroMCPError({
    category: ErrorCategory.CONFIGURATION,
    code: "PASSWORD_COMMAND_FAILED",
    message: `The passwordCommand of router "${routerId}" (${program}) ${reason}.`,
    recoverability: {
      retryable: false,
      suggestedAction:
        "Run the passwordCommand by hand as the user the server runs as: it must print the password and exit 0 without asking for input.",
    },
  });
}
