import type { ConnectionPool } from "../adapter/connection-pool.js";
import { forgetCredentials } from "../config/secrets.js";
import { enrichError } from "../domain/errors/error-enricher.js";
import { ErrorCategory } from "../domain/errors/error-types.js";

/**
 * After a device refuses the login, drop its pooled client and its cached
 * `passwordCommand` result, so the next call rebuilds both from the current
 * credentials. Every path that catches a per-router error itself (bulk
 * fan-out, check_router_health) must call this as well as the tool executor,
 * or a rotated password is never re-read. Returns whether it was an auth failure.
 */
export function releaseOnAuthFailure(
  err: unknown,
  routerId: string,
  pool: ConnectionPool | undefined,
): boolean {
  if (enrichError(err).category !== ErrorCategory.ROUTER_AUTH_FAILED) return false;
  pool?.removeClient(routerId);
  forgetCredentials(routerId);
  return true;
}
