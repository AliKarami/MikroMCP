import { input, confirm, select } from "@inquirer/prompts";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse as yamlParse, Document, visit } from "yaml";
import bcrypt from "bcryptjs";
import chalk from "chalk";
import { type NewDevice, offerProbe, promptDevice, readDevices } from "./device.js";
import { formatEnvValue, readEnvValue, updateEnvFile } from "./env-file.js";
import { putDevice } from "./routers-file.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface IdentityYamlEntry {
  token: string;
  role: string;
  allowedRouters: string[];
  allowedToolPatterns: string[];
}

interface IdentitiesYaml {
  identities: Record<string, IdentityYamlEntry>;
}

interface CollectedData {
  device: NewDevice;
  createIdentity: boolean;
  identityId: string;
  role: string;
  allowedRouters: string;
  allowedToolPatterns: string;
  rawToken: string;
  tokenHash: string;
  transport: string;
  envPath: string;
  configDir: string;
  setAsDefault: boolean;
  writeEnv: boolean;
  writeRoutersYaml: boolean;
  writeIdentitiesYaml: boolean;
  registerClaudeDesktop: boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function mikromcpDir(): string {
  return join(homedir(), ".mikromcp");
}

function defaultAuditLogPath(): string {
  return join(mikromcpDir(), "audit.ndjson");
}

function toYaml(obj: unknown): string {
  const doc = new Document(obj);
  visit(doc, {
    Scalar(key, node) {
      if (key !== "key" && typeof node.value === "string") {
        node.type = "QUOTE_DOUBLE";
      }
    },
    Seq(_, node) {
      node.flow = true;
    },
  });
  return doc.toString();
}

function findClaudeDesktopConfig(): string | null {
  const candidates = [
    join(homedir(), "Library", "Application Support", "Claude", "claude_desktop_config.json"),
    join(homedir(), ".config", "Claude", "claude_desktop_config.json"),
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

async function collectDefaultRouterPreference(routerId: string): Promise<boolean> {
  return confirm({
    message: `Set "${routerId}" as the default router? (tools may then omit routerId)`,
    default: true,
  });
}

async function collectIdentityInfo(): Promise<{
  createIdentity: boolean;
  identityId: string;
  role: string;
  allowedRouters: string;
  allowedToolPatterns: string;
  rawToken: string;
  tokenHash: string;
}> {
  console.log(chalk.bold("\n── Identity / HTTP transport ────────────────────────────────────"));

  const createIdentity = await confirm({
    message: "Create an identity for HTTP transport?",
    default: false,
  });

  if (!createIdentity) {
    return {
      createIdentity: false,
      identityId: "",
      role: "",
      allowedRouters: "",
      allowedToolPatterns: "",
      rawToken: "",
      tokenHash: "",
    };
  }

  const identityId = await input({
    message: "Identity ID (e.g. claude):",
    validate: (v) => (v.trim().length > 0 ? true : "Identity ID is required"),
  });

  const role = await select({
    message: "Role:",
    choices: [
      { value: "superadmin", name: "superadmin" },
      { value: "admin", name: "admin" },
      { value: "operator", name: "operator (default)" },
      { value: "readonly", name: "readonly" },
    ],
    default: "operator",
  });

  const allowedRouters = await input({
    message: "Allowed routers (comma-separated or * for all):",
    default: "*",
  });

  const allowedToolPatterns = await input({
    message: "Allowed tool patterns (comma-separated or * for all):",
    default: "*",
  });

  const rawToken = randomBytes(32).toString("hex");
  console.log(chalk.green(`\n  Generated token: ${chalk.bold(rawToken)}`));
  console.log(chalk.yellow("  ⚠  Save this token — it will NOT be shown again.\n"));

  const tokenHash = await bcrypt.hash(rawToken, 12);

  return {
    createIdentity: true,
    identityId,
    role,
    allowedRouters,
    allowedToolPatterns,
    rawToken,
    tokenHash,
  };
}

async function collectTransport(): Promise<string> {
  console.log(chalk.bold("\n── Transport ────────────────────────────────────────────────────"));
  const transport = await select({
    message: "Transport mode:",
    choices: [
      {
        value: "stdio",
        name: "stdio  — launched by Claude Desktop or an MCP client (recommended)",
      },
      { value: "http", name: "http   — standalone HTTP server with bearer-token auth" },
    ],
    default: "stdio",
  });

  if (transport === "http") {
    console.log(
      chalk.yellow(
        "\n  ⚠  HTTP mode requires every request to include:\n" +
          "     Authorization: Bearer <token>\n" +
          "  Set MIKROMCP_CONFIRMATION_SECRET in ~/.mikromcp/.env and create an identity above.",
      ),
    );
  }

  return transport;
}

async function collectEnvPreference(): Promise<boolean> {
  return confirm({
    message: "Write credentials to ~/.mikromcp/.env? (No = inject env vars at runtime)",
    default: true,
  });
}

async function collectClaudeDesktopPreference(): Promise<boolean> {
  console.log(chalk.bold("\n── Claude Desktop integration ───────────────────────────────────"));
  return confirm({ message: "Register with Claude Desktop?", default: true });
}

// ---------------------------------------------------------------------------
// Write actions
// ---------------------------------------------------------------------------

function writeRoutersYaml(data: CollectedData): void {
  putDevice(join(data.configDir, "routers.yaml"), data.device.id, data.device.entry);
}

function writeIdentitiesYaml(data: CollectedData): boolean {
  const filePath = join(data.configDir, "identities.yaml");

  const newEntry: IdentityYamlEntry = {
    token: data.tokenHash,
    role: data.role,
    allowedRouters:
      data.allowedRouters === "*" ? [] : data.allowedRouters.split(",").map((s) => s.trim()),
    allowedToolPatterns:
      data.allowedToolPatterns === "*"
        ? []
        : data.allowedToolPatterns.split(",").map((s) => s.trim()),
  };

  let parsed: IdentitiesYaml = { identities: {} };

  if (existsSync(filePath)) {
    const raw = readFileSync(filePath, "utf-8");
    parsed = (yamlParse(raw) as IdentitiesYaml) ?? { identities: {} };
    if (!parsed.identities) parsed.identities = {};
  }

  parsed.identities[data.identityId] = newEntry;

  mkdirSync(data.configDir, { recursive: true });
  writeFileSync(filePath, toYaml(parsed));
  return true;
}

function credentialVars(device: NewDevice): Record<string, string> {
  const creds = device.entry.credentials;
  if (!device.credentials || creds.source !== "env") return {};
  const prefix = creds.envPrefix;
  return {
    [`${prefix}_USER`]: device.credentials.username,
    [`${prefix}_PASS`]: device.credentials.password,
  };
}

/**
 * An existing .env is merged, never replaced: it may hold the credentials of
 * devices added earlier, and replacing it would also rotate the HTTP
 * confirmation secret out from under running tokens.
 */
function mergeDotEnv(data: CollectedData): void {
  const set: Record<string, string> = {
    ...credentialVars(data.device),
    MIKROMCP_TRANSPORT: data.transport,
  };
  if (data.setAsDefault) set.MIKROMCP_DEFAULT_ROUTER = data.device.id;
  if (data.transport === "http" && !readEnvValue(data.envPath, "MIKROMCP_CONFIRMATION_SECRET")) {
    set.MIKROMCP_CONFIRMATION_SECRET = randomBytes(32).toString("hex");
  }
  updateEnvFile(data.envPath, {
    set,
    setIfAbsent: {
      MIKROMCP_CONFIG_PATH: join(data.configDir, "routers.yaml"),
      MIKROMCP_IDENTITIES_PATH: join(data.configDir, "identities.yaml"),
      MIKROMCP_LOG_LEVEL: "info",
      MIKROMCP_AUDIT_LOG_PATH: defaultAuditLogPath(),
    },
  });
}

function writeDotEnv(data: CollectedData): void {
  if (existsSync(data.envPath)) {
    mergeDotEnv(data);
    return;
  }

  const routerId = data.device.id;
  const auditLogPath = defaultAuditLogPath();
  const confirmationSecret = data.transport === "http" ? randomBytes(32).toString("hex") : "";
  const credentials = Object.entries(credentialVars(data.device)).map(
    ([key, value]) => `${key}=${formatEnvValue(value)}`,
  );

  const lines = [
    "# ── Device credentials ───────────────────────────────────────────────",
    ...credentials,
    "",
    "# ── Transport ────────────────────────────────────────────────────────",
    `# stdio  → launched directly by Claude Desktop or another MCP client`,
    `# http   → standalone server mode with bearer-token auth`,
    `MIKROMCP_TRANSPORT=${data.transport}`,
    "",
    "# ── Config paths ─────────────────────────────────────────────────────",
    `MIKROMCP_CONFIG_PATH=${formatEnvValue(join(data.configDir, "routers.yaml"))}`,
    `MIKROMCP_IDENTITIES_PATH=${formatEnvValue(join(data.configDir, "identities.yaml"))}`,
    "",
    "# ── Default router ───────────────────────────────────────────────────",
    "# Router used when a tool call omits routerId (handy for single-router setups).",
    data.setAsDefault
      ? `MIKROMCP_DEFAULT_ROUTER=${routerId}`
      : `# MIKROMCP_DEFAULT_ROUTER=${routerId}`,
    "",
    "# ── Logging ──────────────────────────────────────────────────────────",
    "# Levels: trace | debug | info | warn | error",
    "MIKROMCP_LOG_LEVEL=info",
    `MIKROMCP_AUDIT_LOG_PATH=${formatEnvValue(auditLogPath)}`,
    "",
    "# ── HTTP transport (only used when MIKROMCP_TRANSPORT=http) ──────────",
    "MIKROMCP_PORT=3000",
    `MIKROMCP_CONFIRMATION_SECRET=${confirmationSecret}`,
    "",
    "# ── RBAC (optional, for stdio with identity enforcement) ─────────────",
    "# MIKROMCP_STDIO_IDENTITY=",
  ];

  mkdirSync(data.configDir, { recursive: true });
  writeFileSync(data.envPath, lines.join("\n") + "\n", { mode: 0o600 });
}

function registerClaudeDesktop(): { registered: boolean; snippet?: string } {
  const configPath = findClaudeDesktopConfig();

  const entry = {
    command: "mikromcp",
    args: ["serve"],
  };

  if (!configPath) {
    const snippet = JSON.stringify({ mcpServers: { mikromcp: entry } }, null, 2);
    console.log(
      chalk.yellow(
        "\n  Could not find Claude Desktop config file. Add the following to your claude_desktop_config.json:\n",
      ),
    );
    console.log(chalk.dim(snippet));
    return { registered: false, snippet };
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = `${configPath}.backup-${timestamp}`;
  copyFileSync(configPath, backupPath);

  const raw = readFileSync(configPath, "utf-8");
  const config = JSON.parse(raw) as Record<string, unknown>;

  if (!config.mcpServers || typeof config.mcpServers !== "object") {
    config.mcpServers = {};
  }
  (config.mcpServers as Record<string, unknown>)["mikromcp"] = entry;

  writeFileSync(configPath, JSON.stringify(config, null, 2));
  console.log(chalk.dim(`  Backed up to ${backupPath}`));
  console.log(chalk.dim("  Restart Claude to apply."));

  return { registered: true };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

export async function runInit(): Promise<void> {
  console.log(chalk.bold.cyan("\n🔧  MikroMCP — Interactive Setup Wizard\n"));
  console.log(
    chalk.dim(
      "  One router? You can skip this wizard: set MIKROMCP_ROUTER_HOST, MIKROMCP_ROUTER_USER\n" +
        "  and MIKROMCP_ROUTER_PASS in your MCP client's env. A routers.yaml written here\n" +
        "  takes precedence over those variables.\n",
    ),
  );

  // Step 0: warn if ~/.mikromcp/ already has config files
  const configDir = mikromcpDir();
  const envPath = join(configDir, ".env");
  const existingFiles = [".env", "routers.yaml", "identities.yaml"].filter((f) =>
    existsSync(join(configDir, f)),
  );
  if (existingFiles.length > 0) {
    console.log(chalk.yellow(`  ⚠  Found existing files in ${configDir}:`));
    for (const f of existingFiles) console.log(chalk.yellow(`       ${f}`));
    console.log();
    if (existingFiles.includes("routers.yaml")) {
      console.log(chalk.dim("  To add another device only, run: mikromcp device add\n"));
    }
    const proceed = await confirm({
      message: "Continue? (existing devices, identities and .env settings are kept)",
      default: true,
    });
    if (!proceed) {
      console.log(chalk.dim("  Aborted."));
      return;
    }
  }

  // Step 1: first device
  console.log(chalk.bold("\n── Device ───────────────────────────────────────────────────────"));
  const device = await promptDevice({ existing: readDevices(join(configDir, "routers.yaml")) });
  if (!(await offerProbe(device))) {
    console.log(chalk.dim("  Aborted; nothing was written."));
    return;
  }

  // Step 2: default router
  const setAsDefault = await collectDefaultRouterPreference(device.id);

  // Step 3: identity
  const identityInfo = await collectIdentityInfo();

  // Step 4: transport mode
  const transport = await collectTransport();

  // Step 5: .env opt-in
  const writeEnv = await collectEnvPreference();

  // Step 6: Claude Desktop
  const registerDesktop = await collectClaudeDesktopPreference();

  // Assemble full data object
  const data: CollectedData = {
    device,
    ...identityInfo,
    transport,
    envPath,
    configDir,
    setAsDefault,
    writeEnv,
    writeRoutersYaml: true,
    writeIdentitiesYaml: identityInfo.createIdentity,
    registerClaudeDesktop: registerDesktop,
  };

  console.log(chalk.bold("\n── Writing files ────────────────────────────────────────────────"));

  const summary: string[] = [];

  if (data.writeRoutersYaml) {
    writeRoutersYaml(data);
    summary.push(`routers.yaml written to ${data.configDir}`);
    console.log(chalk.green(`  ✔  ${join(data.configDir, "routers.yaml")}`));
  }

  if (data.writeIdentitiesYaml) {
    writeIdentitiesYaml(data);
    summary.push(`identities.yaml written to ${data.configDir}`);
    console.log(chalk.green(`  ✔  ${join(data.configDir, "identities.yaml")}`));
  }

  if (data.writeEnv) {
    writeDotEnv(data);
    summary.push(`.env written to ${data.envPath}`);
    console.log(chalk.green(`  ✔  ${data.envPath}`));
    if (data.setAsDefault) {
      summary.push(`default router: ${data.device.id}`);
      console.log(chalk.green(`  ✔  Default router: ${data.device.id} (MIKROMCP_DEFAULT_ROUTER)`));
    }
  } else if (data.setAsDefault) {
    console.log(
      chalk.yellow(
        `  ⚠  Default router not persisted — set MIKROMCP_DEFAULT_ROUTER=${data.device.id} in your environment to use it.`,
      ),
    );
  }

  let desktopRegistered = false;
  if (data.registerClaudeDesktop) {
    const result = registerClaudeDesktop();
    desktopRegistered = result.registered;
    if (desktopRegistered) {
      summary.push("Claude Desktop registered");
      console.log(chalk.green("  ✔  Claude Desktop registered"));
    }
  }

  console.log(chalk.bold.cyan("\n✅  Setup complete!\n"));
  for (const item of summary) {
    console.log(chalk.green(`  ✅  ${item}`));
  }
  if (data.createIdentity && data.rawToken) {
    console.log(
      chalk.bold.yellow(
        `  ✅  Bearer token: ${data.rawToken} (save this — it won't be shown again)`,
      ),
    );
  }

  console.log(chalk.bold("\nNext steps:"));
  console.log(chalk.dim("  1. Run: mikromcp doctor"));
  console.log(chalk.dim("  2. Restart Claude Desktop to load the MCP server"));
  console.log(
    chalk.dim(
      "  3. (Optional) Install the usage skill so your AI assistant drives MikroMCP safely",
    ),
  );
  console.log(chalk.dim("     See: docs/wiki/Using-the-Skill.md"));
  console.log();
}
