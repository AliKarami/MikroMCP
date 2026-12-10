import { describe, it, expect, vi, afterEach } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { releaseOnAuthFailure } from "../../../src/mcp/auth-failure.js";
import { forgetCredentials, getCredentials } from "../../../src/config/secrets.js";
import { HttpError } from "../../../src/adapter/rest-client.js";
import { MikroMCPError, ErrorCategory } from "../../../src/domain/errors/error-types.js";
import type { ConnectionPool } from "../../../src/adapter/connection-pool.js";
import type { RouterConfig } from "../../../src/types.js";

function countingRouter(): { router: RouterConfig; runs: () => number } {
  const counter = join(mkdtempSync(join(tmpdir(), "mikromcp-auth-")), "count");
  const router = {
    id: "sw-auth",
    host: "h",
    credentials: {
      source: "command",
      username: "admin",
      passwordCommand: [
        process.execPath,
        "-e",
        `require("fs").appendFileSync(${JSON.stringify(counter)},"x");process.stdout.write("pw")`,
      ],
    },
  } as unknown as RouterConfig;
  return { router, runs: () => readFileSync(counter, "utf-8").length };
}

const authError = new MikroMCPError({
  category: ErrorCategory.ROUTER_AUTH_FAILED,
  code: "HTTP_401",
  message: "auth failed",
  recoverability: { retryable: false, suggestedAction: "fix creds" },
});

describe("releaseOnAuthFailure", () => {
  afterEach(() => forgetCredentials("sw-auth"));

  it("drops the pooled client and the cached passwordCommand result", () => {
    const { router, runs } = countingRouter();
    const pool = { removeClient: vi.fn() } as unknown as ConnectionPool;
    getCredentials(router);

    expect(releaseOnAuthFailure(authError, "sw-auth", pool)).toBe(true);

    expect(pool.removeClient).toHaveBeenCalledWith("sw-auth");
    getCredentials(router);
    expect(runs()).toBe(2);
  });

  it("recognises a raw HTTP 401 that was never enriched", () => {
    const pool = { removeClient: vi.fn() } as unknown as ConnectionPool;
    expect(releaseOnAuthFailure(new HttpError(401, "unauthorized"), "sw-auth", pool)).toBe(true);
    expect(pool.removeClient).toHaveBeenCalledWith("sw-auth");
  });

  it("leaves client and cache alone for any other failure", () => {
    const { router, runs } = countingRouter();
    const pool = { removeClient: vi.fn() } as unknown as ConnectionPool;
    getCredentials(router);

    expect(releaseOnAuthFailure(new Error("ECONNREFUSED"), "sw-auth", pool)).toBe(false);

    expect(pool.removeClient).not.toHaveBeenCalled();
    getCredentials(router);
    expect(runs()).toBe(1);
  });
});
