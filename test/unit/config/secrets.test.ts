import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCredentials, forgetCredentials } from "../../../src/config/secrets.js";
import type { RouterConfig } from "../../../src/types.js";

const router = {
  id: "switch-01",
  host: "192.168.88.1",
  credentials: { source: "env", envPrefix: "SECRETS_TEST" },
} as unknown as RouterConfig;

describe("getCredentials", () => {
  afterEach(() => {
    delete process.env.SECRETS_TEST_USER;
    delete process.env.SECRETS_TEST_PASS;
  });

  it("returns the user and password from the environment", () => {
    process.env.SECRETS_TEST_USER = "admin";
    process.env.SECRETS_TEST_PASS = "s3cret";
    expect(getCredentials(router)).toEqual({ username: "admin", password: "s3cret" });
  });

  it("accepts an explicitly empty password, the factory default of a SwOS switch", () => {
    process.env.SECRETS_TEST_USER = "admin";
    process.env.SECRETS_TEST_PASS = "";
    expect(getCredentials(router)).toEqual({ username: "admin", password: "" });
  });

  it("names the password variable when it is not set at all", () => {
    process.env.SECRETS_TEST_USER = "admin";
    expect(() => getCredentials(router)).toThrow(
      expect.objectContaining({
        code: "MISSING_CREDENTIALS",
        details: { missing: ["SECRETS_TEST_PASS"] },
      }),
    );
  });

  it("still refuses an empty user name", () => {
    process.env.SECRETS_TEST_USER = "";
    process.env.SECRETS_TEST_PASS = "";
    expect(() => getCredentials(router)).toThrow(
      expect.objectContaining({
        code: "MISSING_CREDENTIALS",
        details: { missing: ["SECRETS_TEST_USER"] },
      }),
    );
  });
});

function commandRouter(passwordCommand: string[], id = "switch-cmd"): RouterConfig {
  return {
    id,
    host: "192.168.88.2",
    credentials: { source: "command", username: "admin", passwordCommand },
  } as unknown as RouterConfig;
}

// `node -e` stands in for a credential helper on every platform the tests run on.
const node = (script: string): string[] => [process.execPath, "-e", script];

describe("getCredentials with source command", () => {
  afterEach(() => {
    forgetCredentials("switch-cmd");
  });

  it("returns the configured user and the password the command prints", () => {
    const router = commandRouter(node('process.stdout.write("s3cret\\n")'));
    expect(getCredentials(router)).toEqual({ username: "admin", password: "s3cret" });
  });

  it("strips only one trailing line break, CRLF included", () => {
    const router = commandRouter(node('process.stdout.write(" pa ss \\r\\n\\r\\n")'));
    expect(getCredentials(router).password).toBe(" pa ss \r\n");
  });

  it("passes arguments verbatim, without a shell", () => {
    const router = commandRouter([
      process.execPath,
      "-e",
      "process.stdout.write(process.argv[1])",
      "$HOME;|`x`",
    ]);
    expect(getCredentials(router).password).toBe("$HOME;|`x`");
  });

  it("accepts an empty output as an empty password, the factory login of a SwOS switch", () => {
    const router = commandRouter(node(""));
    expect(getCredentials(router).password).toBe("");
  });

  it("runs the command once and reuses the result", () => {
    const dir = mkdtempSync(join(tmpdir(), "mikromcp-cred-"));
    const counter = join(dir, "count");
    const router = commandRouter(
      node(
        `const f=${JSON.stringify(counter)};const fs=require("fs");` +
          `fs.appendFileSync(f,"x");process.stdout.write("pw")`,
      ),
    );
    getCredentials(router);
    getCredentials(router);
    expect(readFileSync(counter, "utf-8")).toBe("x");
    forgetCredentials("switch-cmd");
    getCredentials(router);
    expect(readFileSync(counter, "utf-8")).toBe("xx");
  });

  it("runs the command again when the configured command changes", () => {
    expect(getCredentials(commandRouter(node('process.stdout.write("one")')))).toEqual({
      username: "admin",
      password: "one",
    });
    expect(getCredentials(commandRouter(node('process.stdout.write("two")'))).password).toBe("two");
  });

  it("refuses a command that exits non-zero, without its output in the error", () => {
    const router = commandRouter(
      node('process.stdout.write("leaked");process.stderr.write("leaked");process.exit(3)'),
    );
    let error: unknown;
    try {
      getCredentials(router);
    } catch (err) {
      error = err;
    }
    expect(error).toMatchObject({ code: "PASSWORD_COMMAND_FAILED", category: "CONFIGURATION" });
    expect((error as Error).message).toContain("exited with code 3");
    expect(JSON.stringify(error)).not.toContain("leaked");
    expect((error as Error).message).not.toContain("leaked");
  });

  it("names a program that does not exist", () => {
    const router = commandRouter(["mikromcp-no-such-credential-helper"]);
    expect(() => getCredentials(router)).toThrow(
      expect.objectContaining({
        code: "PASSWORD_COMMAND_FAILED",
        message: expect.stringContaining("mikromcp-no-such-credential-helper"),
      }),
    );
  });

  it("gives up on a command that does not finish in time", () => {
    const router = commandRouter(node("setTimeout(() => {}, 60000)"));
    expect(() => getCredentials(router, { commandTimeoutMs: 300 })).toThrow(
      expect.objectContaining({
        code: "PASSWORD_COMMAND_FAILED",
        message: expect.stringContaining("did not finish"),
      }),
    );
  });

  it("does not let the command read from stdin, so it cannot wait for a prompt", () => {
    const router = commandRouter(
      node(
        'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>process.stdout.write("eof:"+d))',
      ),
    );
    expect(getCredentials(router, { commandTimeoutMs: 5000 }).password).toBe("eof:");
  });
});
