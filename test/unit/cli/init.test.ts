import { describe, it, expect, vi, beforeEach } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  readdirSync,
  statSync,
} from "node:fs";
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

vi.mock("bcryptjs", () => ({
  default: {
    hash: vi.fn().mockResolvedValue("$2a$12$mockhash"),
  },
}));

vi.mock("node:crypto", () => ({
  randomBytes: vi.fn().mockReturnValue(Buffer.from("a".repeat(32))),
}));

// homedir() is redirected to a temp dir so ~/.mikromcp lands there.
const mockHomedirRef = vi.hoisted(() => ({ value: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => mockHomedirRef.value };
});

import * as inquirer from "@inquirer/prompts";
import bcrypt from "bcryptjs";
import { randomBytes } from "node:crypto";
import { runInit } from "../../../src/cli/init.js";

const mockInput = vi.mocked(inquirer.input);
const mockConfirm = vi.mocked(inquirer.confirm);
const mockSelect = vi.mocked(inquirer.select);
const mockPassword = vi.mocked(inquirer.password);

interface RouterAnswers {
  id: string;
  host?: string;
  port?: string;
  prefix: string;
  user?: string;
  pass?: string;
  tags?: string;
  ros?: string;
}

/**
 * Queue the shared device prompts for a plain-HTTP RouterOS router and
 * decline the connection test. Each test queues init's own prompts after.
 */
function queueRouter(d: RouterAnswers) {
  mockSelect.mockResolvedValueOnce("routeros"); // device type
  mockSelect.mockResolvedValueOnce("env"); // password storage
  mockInput
    .mockResolvedValueOnce(d.id)
    .mockResolvedValueOnce(d.host ?? "192.168.1.1")
    .mockResolvedValueOnce(d.port ?? "80")
    .mockResolvedValueOnce(d.prefix)
    .mockResolvedValueOnce(d.user ?? "admin")
    .mockResolvedValueOnce(d.tags ?? "")
    .mockResolvedValueOnce(d.ros ?? "7");
  mockPassword.mockResolvedValueOnce(d.pass ?? "secret");
  mockConfirm
    .mockResolvedValueOnce(false) // HTTPS
    .mockResolvedValueOnce(false); // test the connection
}

/** Queue init's prompts after the device: default, identity, transport, .env, Claude Desktop. */
function queueRest(o: {
  setAsDefault?: boolean;
  identity?: { id: string; routers: string; tools: string };
  transport?: string;
  writeEnv?: boolean;
  desktop?: boolean;
}) {
  mockConfirm.mockResolvedValueOnce(o.setAsDefault ?? true);
  mockConfirm.mockResolvedValueOnce(o.identity !== undefined);
  if (o.identity) {
    mockInput
      .mockResolvedValueOnce(o.identity.id)
      .mockResolvedValueOnce(o.identity.routers)
      .mockResolvedValueOnce(o.identity.tools);
    mockSelect.mockResolvedValueOnce("operator");
  }
  mockSelect.mockResolvedValueOnce(o.transport ?? "stdio");
  mockConfirm.mockResolvedValueOnce(o.writeEnv ?? false);
  mockConfirm.mockResolvedValueOnce(o.desktop ?? false);
}

let tmpDir: string;
const configDir = () => join(tmpDir, ".mikromcp");
const envFile = () => join(configDir(), ".env");

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(bcrypt.hash).mockResolvedValue("$2a$12$mockhash" as never);
  vi.mocked(randomBytes).mockReturnValue(Buffer.from("a".repeat(32)) as never);
  tmpDir = mkdtempSync(join(tmpdir(), "mikromcp-test-"));
  mockHomedirRef.value = tmpDir;
});

describe("runInit — router-only flow", () => {
  beforeEach(() => {
    queueRouter({ id: "core-01", prefix: "ROUTER_CORE_01" });
    queueRest({});
  });

  it("writes ~/.mikromcp/routers.yaml with correct structure", async () => {
    await runInit();

    const parsed = yamlParse(readFileSync(join(configDir(), "routers.yaml"), "utf-8")) as {
      routers: Record<string, unknown>;
    };
    expect(parsed.routers["core-01"]).toEqual({
      host: "192.168.1.1",
      port: 80,
      tls: { enabled: false, rejectUnauthorized: false },
      credentials: { source: "env", envPrefix: "ROUTER_CORE_01" },
      tags: [],
      rosVersion: "7",
    });
  });

  it("does not create identities.yaml when identity not requested", async () => {
    await runInit();
    expect(existsSync(join(configDir(), "identities.yaml"))).toBe(false);
  });

  it("does not create .env when writeEnv is declined", async () => {
    await runInit();
    expect(existsSync(envFile())).toBe(false);
  });
});

describe("runInit — SwOS switch", () => {
  it("writes a swos entry with no tls or rosVersion", async () => {
    mockSelect.mockResolvedValueOnce("swos").mockResolvedValueOnce("env");
    mockInput
      .mockResolvedValueOnce("switch-01")
      .mockResolvedValueOnce("10.0.0.2")
      .mockResolvedValueOnce("80")
      .mockResolvedValueOnce("SWITCH_SWITCH_01")
      .mockResolvedValueOnce("admin")
      .mockResolvedValueOnce("access");
    mockPassword.mockResolvedValueOnce("");
    mockConfirm.mockResolvedValueOnce(false); // test the connection
    queueRest({ writeEnv: true });

    await runInit();

    const parsed = yamlParse(readFileSync(join(configDir(), "routers.yaml"), "utf-8")) as {
      routers: Record<string, unknown>;
    };
    expect(parsed.routers["switch-01"]).toEqual({
      host: "10.0.0.2",
      port: 80,
      deviceType: "swos",
      credentials: { source: "env", envPrefix: "SWITCH_SWITCH_01" },
      tags: ["access"],
    });
    const env = dotenvParse(readFileSync(envFile(), "utf-8"));
    expect(env.SWITCH_SWITCH_01_PASS).toBe("");
  });
});

describe("runInit — identity creation", () => {
  beforeEach(() => {
    queueRouter({
      id: "edge-01",
      host: "10.0.0.1",
      port: "443",
      prefix: "ROUTER_EDGE01",
      tags: "edge",
      ros: "7.14",
    });
    queueRest({ identity: { id: "claude", routers: "*", tools: "*" } });
  });

  it("writes ~/.mikromcp/identities.yaml with bcrypt hash", async () => {
    await runInit();

    const parsed = yamlParse(readFileSync(join(configDir(), "identities.yaml"), "utf-8")) as {
      identities: Record<string, { token: string; role: string }>;
    };
    expect(parsed.identities["claude"]).toMatchObject({
      token: "$2a$12$mockhash",
      role: "operator",
      allowedRouters: [],
      allowedToolPatterns: [],
    });
  });

  it("calls bcrypt.hash with the generated token and cost 12", async () => {
    await runInit();
    expect(bcrypt.hash).toHaveBeenCalledWith(expect.any(String), 12);
  });
});

describe("runInit — .env write path", () => {
  it("writes ~/.mikromcp/.env with the credentials, owner-only", async () => {
    queueRouter({ id: "home-gw", prefix: "ROUTER_HOME_GW" });
    queueRest({ writeEnv: true });
    await runInit();

    const content = readFileSync(envFile(), "utf-8");
    expect(content).toContain("ROUTER_HOME_GW_USER=admin");
    expect(content).toContain("ROUTER_HOME_GW_PASS=secret");
    expect(statSync(envFile()).mode & 0o777).toBe(0o600);
  });

  it("writes an active MIKROMCP_DEFAULT_ROUTER when set as default", async () => {
    queueRouter({ id: "home-gw", prefix: "ROUTER_HOME_GW" });
    queueRest({ writeEnv: true });
    await runInit();

    expect(readFileSync(envFile(), "utf-8")).toMatch(/^MIKROMCP_DEFAULT_ROUTER=home-gw$/m);
  });

  it("writes MIKROMCP_DEFAULT_ROUTER commented out when not set as default", async () => {
    queueRouter({ id: "home-gw", prefix: "ROUTER_HOME_GW" });
    queueRest({ setAsDefault: false, writeEnv: true });
    await runInit();

    const content = readFileSync(envFile(), "utf-8");
    expect(content).toMatch(/^# MIKROMCP_DEFAULT_ROUTER=home-gw$/m);
    expect(content).not.toMatch(/^MIKROMCP_DEFAULT_ROUTER=home-gw$/m);
  });

  it("quotes a password dotenv would otherwise cut short", async () => {
    queueRouter({ id: "home-gw", prefix: "ROUTER_HOME_GW", pass: "p#ss word" });
    queueRest({ writeEnv: true });
    await runInit();

    const env = dotenvParse(readFileSync(envFile(), "utf-8"));
    expect(env.ROUTER_HOME_GW_PASS).toBe("p#ss word");
  });
});

describe("runInit — an existing .env is merged, not replaced", () => {
  beforeEach(() => {
    mkdirSync(configDir(), { recursive: true });
    writeFileSync(
      envFile(),
      [
        "# my notes",
        "ROUTER_OLD_USER=old-user",
        "ROUTER_OLD_PASS=old-pass",
        "MIKROMCP_CONFIRMATION_SECRET=keep-me",
        "MIKROMCP_LOG_LEVEL=debug",
        "",
      ].join("\n"),
    );
    mockConfirm.mockResolvedValueOnce(true); // existing files: continue?
  });

  it("keeps an earlier device's credentials and the user's settings", async () => {
    queueRouter({ id: "new-router", prefix: "ROUTER_NEW" });
    queueRest({ writeEnv: true });
    await runInit();

    const content = readFileSync(envFile(), "utf-8");
    const env = dotenvParse(content);
    expect(content).toContain("# my notes");
    expect(env.ROUTER_OLD_USER).toBe("old-user");
    expect(env.ROUTER_OLD_PASS).toBe("old-pass");
    expect(env.ROUTER_NEW_USER).toBe("admin");
    expect(env.ROUTER_NEW_PASS).toBe("secret");
    expect(env.MIKROMCP_LOG_LEVEL).toBe("debug");
    expect(env.MIKROMCP_DEFAULT_ROUTER).toBe("new-router");
  });

  it("does not rotate an existing confirmation secret in HTTP mode", async () => {
    queueRouter({ id: "new-router", prefix: "ROUTER_NEW" });
    queueRest({ transport: "http", writeEnv: true });
    await runInit();

    const env = dotenvParse(readFileSync(envFile(), "utf-8"));
    expect(env.MIKROMCP_CONFIRMATION_SECRET).toBe("keep-me");
    expect(env.MIKROMCP_TRANSPORT).toBe("http");
  });
});

describe("runInit — Claude Desktop registration", () => {
  it("patches claude_desktop_config.json and creates a backup", async () => {
    queueRouter({ id: "wan-01", host: "10.1.1.1", prefix: "ROUTER_WAN_01" });
    queueRest({ desktop: true });

    const fakeConfigDir = join(tmpDir, "Library", "Application Support", "Claude");
    mkdirSync(fakeConfigDir, { recursive: true });
    const fakeConfigPath = join(fakeConfigDir, "claude_desktop_config.json");
    writeFileSync(fakeConfigPath, JSON.stringify({ mcpServers: {} }, null, 2));

    await runInit();

    const updated = JSON.parse(readFileSync(fakeConfigPath, "utf-8")) as {
      mcpServers: Record<string, unknown>;
    };
    expect(updated.mcpServers["mikromcp"]).toMatchObject({ command: "mikromcp", args: ["serve"] });
    const backups = readdirSync(fakeConfigDir).filter((f) =>
      f.startsWith("claude_desktop_config.json.backup-"),
    );
    expect(backups.length).toBeGreaterThanOrEqual(1);
  });
});

describe("runInit — existing routers.yaml merge", () => {
  it("adds the new router and keeps the existing entry and comments", async () => {
    mkdirSync(configDir(), { recursive: true });
    writeFileSync(
      join(configDir(), "routers.yaml"),
      `# fleet\nrouters:\n  old-router:\n    host: "1.2.3.4" # office\n    port: 443\n    tls:\n      enabled: true\n      rejectUnauthorized: true\n    credentials:\n      source: env\n      envPrefix: ROUTER_OLD\n    tags: []\n    rosVersion: "7"\n`,
    );
    mockConfirm.mockResolvedValueOnce(true); // existing files: continue?
    queueRouter({ id: "new-router", host: "10.0.0.2", prefix: "ROUTER_NEW" });
    queueRest({});

    await runInit();

    const raw = readFileSync(join(configDir(), "routers.yaml"), "utf-8");
    const parsed = yamlParse(raw) as { routers: Record<string, { host: string }> };
    expect(parsed.routers["old-router"].host).toBe("1.2.3.4");
    expect(parsed.routers["new-router"].host).toBe("10.0.0.2");
    expect(raw).toContain("# fleet");
    expect(raw).toContain("# office");
  });
});

describe("runInit — allowedRouters / allowedToolPatterns mapping", () => {
  function identities() {
    return (
      yamlParse(readFileSync(join(configDir(), "identities.yaml"), "utf-8")) as {
        identities: Record<string, { allowedRouters: string[]; allowedToolPatterns: string[] }>;
      }
    ).identities;
  }

  it('maps "*" input to [] for both allowedRouters and allowedToolPatterns', async () => {
    queueRouter({ id: "r-01", prefix: "ROUTER_R_01" });
    queueRest({ identity: { id: "myid", routers: "*", tools: "*" } });
    await runInit();

    expect(identities()["myid"].allowedRouters).toEqual([]);
    expect(identities()["myid"].allowedToolPatterns).toEqual([]);
  });

  it("maps comma-separated input to individual strings", async () => {
    queueRouter({ id: "r-01", prefix: "ROUTER_R_01" });
    queueRest({ identity: { id: "myid", routers: "r1, r2", tools: "list_*, get_*" } });
    await runInit();

    expect(identities()["myid"].allowedRouters).toEqual(["r1", "r2"]);
    expect(identities()["myid"].allowedToolPatterns).toEqual(["list_*", "get_*"]);
  });
});
