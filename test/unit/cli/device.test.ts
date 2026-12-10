import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as yamlParse } from "yaml";
import { parse as dotenvParse } from "dotenv";

vi.mock("@inquirer/prompts", () => ({
  input: vi.fn(),
  confirm: vi.fn(),
  select: vi.fn(),
  password: vi.fn(),
}));

vi.mock("chalk", () => {
  const noop = (s: unknown) => String(s);
  const tagged = new Proxy(noop, {
    get: (_t, _p) => tagged,
  }) as unknown as typeof import("chalk").default;
  return { default: tagged };
});

const mockHomedirRef = vi.hoisted(() => ({ value: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => mockHomedirRef.value };
});

const clients = vi.hoisted(() => ({
  restGet: vi.fn(),
  restArgs: [] as unknown[][],
  swosGet: vi.fn(),
  swosArgs: [] as unknown[][],
}));

vi.mock("../../../src/adapter/rest-client.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/adapter/rest-client.js")>();
  return {
    ...actual,
    RouterOSRestClient: class {
      constructor(...args: unknown[]) {
        clients.restArgs.push(args);
      }
      get = clients.restGet;
      close() {}
    },
  };
});

vi.mock("../../../src/adapter/swos-client.js", () => ({
  SwosClient: class {
    constructor(...args: unknown[]) {
      clients.swosArgs.push(args);
    }
    get = clients.swosGet;
    close() {}
  },
}));

import * as inquirer from "@inquirer/prompts";
import { HttpError } from "../../../src/adapter/rest-client.js";
import {
  parseDeviceKind,
  runDeviceAdd,
  runDeviceList,
  runDeviceRemove,
  splitCommandLine,
} from "../../../src/cli/device.js";

const mockInput = vi.mocked(inquirer.input);
const mockConfirm = vi.mocked(inquirer.confirm);
const mockSelect = vi.mocked(inquirer.select);
const mockPassword = vi.mocked(inquirer.password);

let home: string;
const routersPath = () => join(home, "fleet", "routers.yaml");
const envPath = () => join(home, ".mikromcp", ".env");
const routers = () =>
  (yamlParse(readFileSync(routersPath(), "utf-8")) as { routers: Record<string, unknown> }).routers;
const env = () => dotenvParse(readFileSync(envPath(), "utf-8"));

const CORE = `  core-01:
    host: "10.0.0.1"
    port: 443
    tls: { enabled: true, rejectUnauthorized: true }
    credentials: { source: env, envPrefix: ROUTER_CORE_01 }
    tags: [core]
    rosVersion: "7.16"
`;

function seed(yaml: string, dotenv?: string) {
  mkdirSync(join(home, "fleet"), { recursive: true });
  writeFileSync(routersPath(), `routers:\n${yaml}`);
  if (dotenv !== undefined) {
    mkdirSync(join(home, ".mikromcp"), { recursive: true });
    writeFileSync(envPath(), dotenv);
  }
}

let output: string[];

beforeEach(() => {
  vi.resetAllMocks();
  clients.restArgs = [];
  clients.swosArgs = [];
  home = mkdtempSync(join(tmpdir(), "mikromcp-device-"));
  mockHomedirRef.value = home;
  vi.stubEnv("MIKROMCP_CONFIG_PATH", routersPath());
  vi.stubEnv("MIKROMCP_DEFAULT_ROUTER", undefined);
  vi.stubEnv("MIKROMCP_ROUTERS", undefined);
  output = [];
  vi.spyOn(console, "log").mockImplementation((...args) => void output.push(args.join(" ")));
  vi.spyOn(console, "error").mockImplementation((...args) => void output.push(args.join(" ")));
  process.exitCode = undefined;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe("parseDeviceKind", () => {
  it("accepts routeros, swos and the swos-lite alias", () => {
    expect(parseDeviceKind("routeros")).toBe("routeros");
    expect(parseDeviceKind("swos")).toBe("swos");
    expect(parseDeviceKind("swos-lite")).toBe("swos");
    expect(() => parseDeviceKind("cisco")).toThrow(/Unknown device type/);
  });
});

describe("device add — RouterOS", () => {
  function queueHttpsRouter(fingerprint = "AB:".repeat(31) + "AB") {
    mockSelect.mockResolvedValueOnce("routeros");
    mockInput
      .mockResolvedValueOnce("edge-01") // id
      .mockResolvedValueOnce("10.0.0.9") // host
      .mockResolvedValueOnce(fingerprint) // fingerprint
      .mockResolvedValueOnce("443") // port
      .mockResolvedValueOnce("ROUTER_EDGE_01") // prefix
      .mockResolvedValueOnce("mcp-api") // user
      .mockResolvedValueOnce("edge, wan") // tags
      .mockResolvedValueOnce("7.16"); // rosVersion
    mockPassword.mockResolvedValueOnce("s3cret pass");
    mockConfirm
      .mockResolvedValueOnce(true) // HTTPS
      .mockResolvedValueOnce(false); // verify against CA store
  }

  it("tests the connection, writes the entry and appends credentials to .env", async () => {
    seed(CORE, "ROUTER_CORE_01_USER=a\nROUTER_CORE_01_PASS=b\n");
    queueHttpsRouter();
    mockConfirm
      .mockResolvedValueOnce(true) // test connection
      .mockResolvedValueOnce(false) // make default
      .mockResolvedValueOnce(true); // save to .env
    clients.restGet.mockResolvedValueOnce([{ version: "7.16.1" }]);

    await runDeviceAdd({});

    expect(clients.restArgs[0]).toEqual([
      expect.objectContaining({
        host: "10.0.0.9",
        port: 443,
        tls: { enabled: true, rejectUnauthorized: false, fingerprint: "AB:".repeat(31) + "AB" },
      }),
      { username: "mcp-api", password: "s3cret pass" },
    ]);
    expect(clients.restGet).toHaveBeenCalledWith("system/resource");
    expect(output.join("\n")).toContain("RouterOS 7.16.1");

    expect(routers()["core-01"]).toBeDefined();
    expect(routers()["edge-01"]).toEqual({
      host: "10.0.0.9",
      port: 443,
      tls: { enabled: true, rejectUnauthorized: false, fingerprint: "AB:".repeat(31) + "AB" },
      credentials: { source: "env", envPrefix: "ROUTER_EDGE_01" },
      tags: ["edge", "wan"],
      rosVersion: "7.16",
    });
    expect(env()).toEqual({
      ROUTER_CORE_01_USER: "a",
      ROUTER_CORE_01_PASS: "b",
      ROUTER_EDGE_01_USER: "mcp-api",
      ROUTER_EDGE_01_PASS: "s3cret pass",
    });
  });

  it("writes nothing when the test fails and the user does not save anyway", async () => {
    seed(CORE);
    queueHttpsRouter();
    mockConfirm
      .mockResolvedValueOnce(true) // test connection
      .mockResolvedValueOnce(false); // save anyway
    clients.restGet.mockRejectedValueOnce(new HttpError(401, "unauthorized"));

    await runDeviceAdd({});

    expect(output.join("\n")).toContain("authentication failed");
    expect(Object.keys(routers())).toEqual(["core-01"]);
  });

  it("sets the default router in .env when asked", async () => {
    queueHttpsRouter("");
    mockConfirm
      .mockResolvedValueOnce(false) // test connection
      .mockResolvedValueOnce(true) // make default
      .mockResolvedValueOnce(true); // save to .env
    await runDeviceAdd({});
    expect(env().MIKROMCP_DEFAULT_ROUTER).toBe("edge-01");
    expect(routers()["edge-01"]).toMatchObject({
      tls: { enabled: true, rejectUnauthorized: false },
    });
  });
});

describe("device add — SwOS", () => {
  it("skips TLS and RouterOS version, allows an empty password, probes sys.b", async () => {
    mockSelect.mockResolvedValueOnce("env");
    mockInput
      .mockResolvedValueOnce("switch-01")
      .mockResolvedValueOnce("10.0.0.2")
      .mockResolvedValueOnce("80")
      .mockResolvedValueOnce("SWITCH_01")
      .mockResolvedValueOnce("admin")
      .mockResolvedValueOnce("access");
    mockPassword.mockResolvedValueOnce("");
    mockConfirm
      .mockResolvedValueOnce(true) // test
      .mockResolvedValueOnce(false) // default
      .mockResolvedValueOnce(true); // save .env
    clients.swosGet.mockResolvedValueOnce({ identity: "sw1", model: "CSS610", version: "2.21" });

    await runDeviceAdd({ type: "swos-lite" });

    // --type answered the device type, so the only question is where the password is kept.
    expect(mockSelect).toHaveBeenCalledTimes(1);
    expect(mockSelect.mock.calls[0][0]).toMatchObject({ message: "Where is the password kept?" });
    expect(clients.swosArgs[0]?.slice(0, 3)).toEqual([
      "10.0.0.2",
      80,
      { username: "admin", password: "" },
    ]);
    expect(output.join("\n")).toContain("CSS610");
    expect(routers()["switch-01"]).toEqual({
      host: "10.0.0.2",
      port: 80,
      deviceType: "swos",
      credentials: { source: "env", envPrefix: "SWITCH_01" },
      tags: ["access"],
    });
    expect(env().SWITCH_01_PASS).toBe("");
    expect(mockInput.mock.calls[3][0]).toMatchObject({ default: "SWITCH_01" });
  });
});

describe("device add — password from a command", () => {
  it("stores username and passwordCommand, probes with the command's output, writes no .env", async () => {
    mockSelect.mockResolvedValueOnce("command");
    mockInput
      .mockResolvedValueOnce("switch-01")
      .mockResolvedValueOnce("10.0.0.2")
      .mockResolvedValueOnce("80")
      .mockResolvedValueOnce("admin")
      .mockResolvedValueOnce(`"${process.execPath}" -e "process.stdout.write('pw from store')"`)
      .mockResolvedValueOnce("");
    mockConfirm
      .mockResolvedValueOnce(true) // test
      .mockResolvedValueOnce(false); // default
    clients.swosGet.mockResolvedValueOnce({ identity: "sw1", model: "CSS326", version: "2.19" });

    await runDeviceAdd({ type: "swos" });

    expect(mockPassword).not.toHaveBeenCalled();
    expect(clients.swosArgs[0]?.[2]).toEqual({ username: "admin", password: "pw from store" });
    expect(routers()["switch-01"]).toMatchObject({
      credentials: {
        source: "command",
        username: "admin",
        passwordCommand: [process.execPath, "-e", "process.stdout.write('pw from store')"],
      },
    });
    expect(existsSync(envPath())).toBe(false);
  });

  it("reports a failing command as a failed probe", async () => {
    mockSelect.mockResolvedValueOnce("command");
    mockInput
      .mockResolvedValueOnce("switch-01")
      .mockResolvedValueOnce("10.0.0.2")
      .mockResolvedValueOnce("80")
      .mockResolvedValueOnce("admin")
      .mockResolvedValueOnce("mikromcp-no-such-credential-helper lookup")
      .mockResolvedValueOnce("");
    mockConfirm
      .mockResolvedValueOnce(true) // test
      .mockResolvedValueOnce(false); // save anyway? no

    await runDeviceAdd({ type: "swos" });

    expect(clients.swosArgs).toEqual([]);
    expect(output.join("\n")).toContain("mikromcp-no-such-credential-helper");
    expect(existsSync(routersPath())).toBe(false);
  });
});

describe("splitCommandLine", () => {
  it("splits on spaces and keeps quoted arguments whole", () => {
    expect(splitCommandLine(`secret-tool lookup service mikromcp`)).toEqual([
      "secret-tool",
      "lookup",
      "service",
      "mikromcp",
    ]);
    expect(splitCommandLine(`powershell -Command "Get-Secret 'sw 1'"`)).toEqual([
      "powershell",
      "-Command",
      "Get-Secret 'sw 1'",
    ]);
    expect(splitCommandLine(`'C:\\Program Files\\op.exe' read x`)).toEqual([
      "C:\\Program Files\\op.exe",
      "read",
      "x",
    ]);
  });

  it("keeps an empty quoted argument and refuses an unclosed quote", () => {
    expect(splitCommandLine(`helper ""`)).toEqual(["helper", ""]);
    expect(() => splitCommandLine(`helper "open`)).toThrow(/quote/);
  });
});

describe("device add — existing ids and shared prefixes", () => {
  it("asks before replacing an existing id and re-asks when declined", async () => {
    seed(CORE);
    mockSelect.mockResolvedValueOnce("routeros");
    mockInput
      .mockResolvedValueOnce("core-01") // taken
      .mockResolvedValueOnce("core-02")
      .mockResolvedValueOnce("10.0.0.3")
      .mockResolvedValueOnce("80")
      .mockResolvedValueOnce("ROUTER_CORE_01") // shared prefix
      .mockResolvedValueOnce("") // tags
      .mockResolvedValueOnce("7");
    mockConfirm
      .mockResolvedValueOnce(false) // replace core-01? no
      .mockResolvedValueOnce(false) // HTTPS
      .mockResolvedValueOnce(true) // reuse core-01's credentials
      .mockResolvedValueOnce(false) // test
      .mockResolvedValueOnce(false); // default

    await runDeviceAdd({});

    expect(mockPassword).not.toHaveBeenCalled();
    expect(Object.keys(routers())).toEqual(["core-01", "core-02"]);
    expect(routers()["core-02"]).toMatchObject({
      credentials: { source: "env", envPrefix: "ROUTER_CORE_01" },
    });
    expect(output.join("\n")).toContain("reload_config");
  });
});

describe("device list", () => {
  it("lists routers and switches with the default and credential status", () => {
    seed(
      CORE +
        `  switch-01:
    host: "10.0.0.2"
    port: 80
    deviceType: swos
    credentials: { source: env, envPrefix: SWITCH_01 }
`,
    );
    vi.stubEnv("MIKROMCP_DEFAULT_ROUTER", "core-01");
    vi.stubEnv("ROUTER_CORE_01_USER", "a");
    vi.stubEnv("ROUTER_CORE_01_PASS", "b");

    runDeviceList();

    const text = output.join("\n");
    expect(text).toMatch(
      /core-01 \(default\).*RouterOS 7\.16.*https:\/\/10\.0\.0\.1:443.*tags: core.*credentials set/,
    );
    expect(text).toMatch(/switch-01.*SwOS.*http:\/\/10\.0\.0\.2:80.*SWITCH_01 not set/);
  });

  it("shows a device whose password comes from a command", () => {
    seed(`  switch-02:
    host: "10.0.0.3"
    port: 80
    deviceType: swos
    credentials: { source: command, username: admin, passwordCommand: [secret-tool, lookup] }
`);
    runDeviceList();
    expect(output.join("\n")).toMatch(/switch-02.*password from secret-tool/);
  });

  it("says so when there is no file", () => {
    runDeviceList();
    expect(output.join("\n")).toContain("mikromcp device add");
  });
});

describe("device remove", () => {
  it("removes the device, its credentials and a default that named it", async () => {
    seed(
      CORE,
      "ROUTER_CORE_01_USER=a\nROUTER_CORE_01_PASS=b\nMIKROMCP_DEFAULT_ROUTER=core-01\nX=1\n",
    );
    await runDeviceRemove("core-01", { yes: true });

    expect(routers()).toEqual({});
    expect(env()).toEqual({ X: "1" });
  });

  it("clears a quoted default with an inline comment", async () => {
    seed(CORE, 'MIKROMCP_DEFAULT_ROUTER="core-01" # default router\nX=1\n');
    await runDeviceRemove("core-01", { yes: true });
    expect(env()).toEqual({ X: "1" });
  });

  it("keeps credentials another device still uses", async () => {
    seed(
      CORE +
        `  core-02:
    host: "10.0.0.3"
    port: 443
    tls: { enabled: true, rejectUnauthorized: true }
    credentials: { source: env, envPrefix: ROUTER_CORE_01 }
    rosVersion: "7"
`,
      "ROUTER_CORE_01_USER=a\nROUTER_CORE_01_PASS=b\n",
    );
    await runDeviceRemove("core-01", { yes: true });

    expect(Object.keys(routers())).toEqual(["core-02"]);
    expect(env()).toEqual({ ROUTER_CORE_01_USER: "a", ROUTER_CORE_01_PASS: "b" });
  });

  it("does nothing when the user declines", async () => {
    seed(CORE);
    mockConfirm.mockResolvedValueOnce(false);
    await runDeviceRemove("core-01", {});
    expect(Object.keys(routers())).toEqual(["core-01"]);
  });

  it("fails with the configured ids for an unknown device", async () => {
    seed(CORE);
    await runDeviceRemove("nope", { yes: true });
    expect(process.exitCode).toBe(1);
    expect(output.join("\n")).toContain("Configured: core-01");
  });
});

describe("cliAction", () => {
  it("prints the message and sets exit code 1 instead of throwing", async () => {
    const { cliAction } = await import("../../../src/cli/device.js");
    await cliAction(() => {
      throw new Error("Invalid router config");
    })();
    expect(process.exitCode).toBe(1);
    expect(output.join("\n")).toContain("Invalid router config");
  });

  it("treats Ctrl+C in a prompt as a quiet cancel", async () => {
    const { cliAction } = await import("../../../src/cli/device.js");
    const cancel = Object.assign(new Error("User force closed the prompt"), {
      name: "ExitPromptError",
    });
    await cliAction(() => Promise.reject(cancel))();
    expect(output.join("\n")).toContain("Cancelled");
  });
});
