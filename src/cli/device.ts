import { confirm, input, password, select } from "@inquirer/prompts";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse as yamlParse } from "yaml";
import chalk from "chalk";
import { HttpError, RouterOSRestClient } from "../adapter/rest-client.js";
import { SwosClient } from "../adapter/swos-client.js";
import { loadAppConfig } from "../config/app-config.js";
import { RouterRegistry, INLINE_ROUTERS_VAR } from "../config/router-registry.js";
import { getCredentials } from "../config/secrets.js";
import type { RouterConfig } from "../types.js";
import { readEnvValue, updateEnvFile } from "./env-file.js";
import { type DeviceEntry, deleteDevice, putDevice } from "./routers-file.js";

export type DeviceKind = "routeros" | "swos";

export interface NewDevice {
  id: string;
  kind: DeviceKind;
  entry: DeviceEntry;
  /**
   * Undefined when the env prefix is shared with a device whose credentials are
   * already set, or when the password comes from a `passwordCommand`.
   */
  credentials?: { username: string; password: string };
}

const DEFAULT_ROUTER_VAR = "MIKROMCP_DEFAULT_ROUTER";
const PROBE_TIMEOUT_MS = 10_000;

/**
 * Run a command action and turn a thrown error into a one-line message and
 * exit code 1 instead of a stack trace. Ctrl+C inside a prompt ends quietly.
 */
export function cliAction<A extends unknown[]>(
  action: (...args: A) => void | Promise<void>,
): (...args: A) => Promise<void> {
  return async (...args: A) => {
    try {
      await action(...args);
    } catch (err) {
      if (err instanceof Error && err.name === "ExitPromptError") {
        console.log(chalk.dim("\n  Cancelled; nothing was written."));
      } else {
        console.error(chalk.red(err instanceof Error ? err.message : String(err)));
      }
      process.exitCode = 1;
    }
  };
}

export function mikromcpEnvPath(): string {
  return join(homedir(), ".mikromcp", ".env");
}

export function parseDeviceKind(value: string): DeviceKind {
  if (value === "routeros") return "routeros";
  if (value === "swos" || value === "swos-lite") return "swos";
  throw new Error(`Unknown device type "${value}": use routeros or swos`);
}

function suggestEnvPrefix(kind: DeviceKind, id: string): string {
  const base = kind === "swos" ? "SWITCH" : "ROUTER";
  const name = id.toUpperCase().replace(/-/g, "_");
  return name.startsWith(`${base}_`) ? name : `${base}_${name}`;
}

function splitTags(val: string): string[] {
  return val
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

/** The devices already in routers.yaml, as written there. */
export function readDevices(path: string): Record<string, Partial<DeviceEntry>> {
  if (!existsSync(path)) return {};
  const data = yamlParse(readFileSync(path, "utf-8")) as {
    routers?: Record<string, Partial<DeviceEntry>> | null;
  } | null;
  return data?.routers ?? {};
}

function envPrefixOf(entry: Partial<DeviceEntry>): string | undefined {
  const creds = entry.credentials;
  return creds?.source === "env" ? creds.envPrefix : undefined;
}

/**
 * Split a typed command line into program and arguments. Single and double
 * quotes group; a backslash is an ordinary character, so Windows paths type
 * as they are written.
 */
export function splitCommandLine(line: string): string[] {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: string | undefined;
  for (const ch of line) {
    if (quote) {
      if (ch === quote) quote = undefined;
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inWord = true;
    } else if (/\s/.test(ch)) {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
    } else {
      word += ch;
      inWord = true;
    }
  }
  if (quote) throw new Error(`Unclosed ${quote} quote in the command`);
  if (inWord) words.push(word);
  return words;
}

/**
 * Ask for one device: type, id, address, TLS (RouterOS only), credentials and
 * tags. An id that is already in `existing` is only accepted after the user
 * agrees to replace it.
 */
export async function promptDevice(options: {
  kind?: DeviceKind;
  existing: Record<string, Partial<DeviceEntry>>;
}): Promise<NewDevice> {
  const kind =
    options.kind ??
    (await select<DeviceKind>({
      message: "Device type:",
      choices: [
        { value: "routeros", name: "RouterOS router (REST API)" },
        { value: "swos", name: "SwOS / SwOS Lite switch (CSS series)" },
      ],
      default: "routeros",
    }));

  let id = "";
  for (;;) {
    id = (
      await input({
        message: `${kind === "swos" ? "Switch" : "Router"} ID (e.g. ${kind === "swos" ? "switch-01" : "core-01"}):`,
        validate: (v) => /^[a-zA-Z0-9-]+$/.test(v.trim()) || "Use only letters, digits and hyphens",
      })
    ).trim();
    if (!(id in options.existing)) break;
    const replace = await confirm({
      message: `"${id}" is already configured. Replace it?`,
      default: false,
    });
    if (replace) break;
  }

  const host = (
    await input({
      message: "Host / IP (e.g. 192.168.88.1):",
      validate: (v) => (v.trim().length > 0 ? true : "Host is required"),
    })
  ).trim();

  let tls: DeviceEntry["tls"];
  let defaultPort = "80";
  if (kind === "routeros") {
    const https = await confirm({
      message: "Use HTTPS (the www-ssl service)?",
      default: true,
    });
    defaultPort = https ? "443" : "80";
    tls = { enabled: https, rejectUnauthorized: false };
    if (https) {
      tls.rejectUnauthorized = await confirm({
        message: "Verify the certificate against the system CA store? (No for a self-signed one)",
        default: false,
      });
      if (!tls.rejectUnauthorized) {
        const fingerprint = (
          await input({
            message: "SHA-256 fingerprint of the certificate to pin (blank to skip):",
            default: "",
            validate: (v) =>
              v.trim() === "" ||
              /^[0-9a-fA-F]{64}$/.test(v.trim().replace(/:/g, "")) ||
              "A SHA-256 fingerprint is 64 hex characters (colons allowed)",
          })
        ).trim();
        if (fingerprint) {
          tls.fingerprint = fingerprint;
        } else {
          console.log(
            chalk.yellow(
              "  ⚠  The certificate will not be checked at all. Pin its fingerprint to refuse an impostor.",
            ),
          );
        }
      }
    } else {
      console.log(
        chalk.yellow("  ⚠  Plain HTTP sends the router password in the clear on every request."),
      );
    }
  }

  const port = Number(
    await input({
      message: "Port:",
      default: defaultPort,
      validate: (v) => {
        const n = Number(v);
        return Number.isInteger(n) && n >= 1 && n <= 65535 ? true : "Port must be 1–65535";
      },
    }),
  );

  const storage = await select<"env" | "command">({
    message: "Where is the password kept?",
    choices: [
      { value: "env", name: `In ${mikromcpEnvPath()} (plain text, readable by your user)` },
      {
        value: "command",
        name: "Printed by a command (OS credential store, password manager)",
      },
    ],
    default: "env",
  });
  if (storage === "command") {
    const username = (
      await input({
        message: "Username:",
        ...(kind === "swos" ? { default: "admin" } : {}),
        validate: (v) => (v.trim().length > 0 ? true : "Username is required"),
      })
    ).trim();
    const passwordCommand = splitCommandLine(
      await input({
        message: "Command that prints the password (quote arguments that contain spaces):",
        validate: (v) => {
          try {
            return splitCommandLine(v).length > 0 || "A command is required";
          } catch (err) {
            return (err as Error).message;
          }
        },
      }),
    );
    const tags = splitTags(
      await input({ message: "Tags (comma-separated, optional):", default: "" }),
    );
    const entry: DeviceEntry = {
      host,
      port,
      ...(kind === "swos" ? { deviceType: "swos" as const } : { tls }),
      credentials: { source: "command", username, passwordCommand },
      tags,
    };
    if (kind === "routeros") entry.rosVersion = await askRosVersion();
    return { id, kind, entry };
  }

  let envPrefix = "";
  let reuse = false;
  for (;;) {
    envPrefix = (
      await input({
        message: "Credential env prefix:",
        default: suggestEnvPrefix(kind, id),
        validate: (v) =>
          /^[A-Za-z_][A-Za-z0-9_]*$/.test(v.trim()) ||
          "Use letters, digits and underscores (an environment variable name)",
      })
    ).trim();
    const sharedWith = Object.entries(options.existing).find(
      ([otherId, entry]) => otherId !== id && envPrefixOf(entry) === envPrefix,
    )?.[0];
    if (sharedWith === undefined) break;
    reuse = await confirm({
      message: `${envPrefix} is already used by "${sharedWith}". Use the same credentials?`,
      default: true,
    });
    if (reuse) break;
  }

  let credentials: NewDevice["credentials"];
  if (!reuse) {
    const username = (
      await input({
        message: `Username (${envPrefix}_USER):`,
        ...(kind === "swos" ? { default: "admin" } : {}),
        validate: (v) => (v.trim().length > 0 ? true : "Username is required"),
      })
    ).trim();
    const pass = await password({
      message:
        kind === "swos"
          ? `Password (${envPrefix}_PASS, empty for the factory login):`
          : `Password (${envPrefix}_PASS):`,
      mask: true,
      validate: (v) => kind === "swos" || v.length > 0 || "Password is required",
    });
    credentials = { username, password: pass };
  }

  const tags = splitTags(
    await input({ message: "Tags (comma-separated, optional):", default: "" }),
  );

  const entry: DeviceEntry = {
    host,
    port,
    ...(kind === "swos" ? { deviceType: "swos" as const } : { tls }),
    credentials: { source: "env", envPrefix },
    tags,
  };
  if (kind === "routeros") entry.rosVersion = await askRosVersion();

  return { id, kind, entry, credentials };
}

async function askRosVersion(): Promise<string> {
  return (
    await input({
      message: "RouterOS version (e.g. 7.16):",
      default: "7",
      validate: (v) => (v.trim().length > 0 ? true : "Version is required"),
    })
  ).trim();
}

function routerConfigOf(device: NewDevice): RouterConfig {
  return {
    id: device.id,
    host: device.entry.host,
    port: device.entry.port,
    deviceType: device.kind,
    tls: device.entry.tls ?? { enabled: false, rejectUnauthorized: true },
    credentials: device.entry.credentials,
    tags: device.entry.tags,
    rosVersion: device.entry.rosVersion ?? "swos",
  };
}

type ProbeCredentials = { username: string; password: string } | { error: string };

function credentialsOf(device: NewDevice): ProbeCredentials {
  if (device.credentials) return device.credentials;
  const creds = device.entry.credentials;
  if (creds.source === "command") {
    try {
      return getCredentials(routerConfigOf(device));
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }
  const prefix = creds.envPrefix;
  const username = process.env[`${prefix}_USER`];
  const pass = process.env[`${prefix}_PASS`];
  return username !== undefined && pass !== undefined
    ? { username, password: pass }
    : { error: `${prefix}_USER / ${prefix}_PASS are not set in this shell` };
}

/** Reach the device the way the server would and say what answered. */
export async function probeDevice(device: NewDevice): Promise<{ ok: boolean; message: string }> {
  const credentials = credentialsOf(device);
  if ("error" in credentials) return { ok: false, message: credentials.error };
  const config = routerConfigOf(device);
  const started = Date.now();
  const elapsed = () => `${Date.now() - started}ms`;
  const failure = (err: unknown) =>
    err instanceof HttpError && err.statusCode === 401
      ? `authentication failed (HTTP 401) — check the username and password`
      : `not reachable after ${elapsed()} — ${err instanceof Error ? err.message : String(err)}`;

  if (device.kind === "swos") {
    const client = new SwosClient(config.host, config.port, credentials, PROBE_TIMEOUT_MS);
    try {
      const sys = (await client.get("sys.b")) as Record<string, unknown>;
      const details = [sys.identity, sys.model, sys.version ? `SwOS ${String(sys.version)}` : ""]
        .filter((d) => typeof d === "string" && d !== "")
        .concat(elapsed());
      return { ok: true, message: `SwOS API answered (${details.join(", ")})` };
    } catch (err) {
      return { ok: false, message: failure(err) };
    } finally {
      client.close();
    }
  }

  const client = new RouterOSRestClient(config, credentials);
  try {
    const [resource] = await client.get<{ version?: string }>("system/resource");
    const version = resource?.version ? `RouterOS ${resource.version}, ` : "";
    return { ok: true, message: `REST API answered (${version}${elapsed()})` };
  } catch (err) {
    return { ok: false, message: failure(err) };
  } finally {
    client.close();
  }
}

/**
 * Offer a connection test. Returns false only when the test failed and the
 * user chose not to save the device.
 */
export async function offerProbe(device: NewDevice): Promise<boolean> {
  const test = await confirm({ message: "Test the connection now?", default: true });
  if (!test) return true;
  const result = await probeDevice(device);
  if (result.ok) {
    console.log(chalk.green(`  ✔  ${result.message}`));
    return true;
  }
  console.log(chalk.red(`  ✘  ${result.message}`));
  return confirm({ message: "Save the device anyway?", default: false });
}

function envVarsOf(device: NewDevice): Record<string, string> {
  const prefix = envPrefixOf(device.entry);
  if (!device.credentials || prefix === undefined) return {};
  return {
    [`${prefix}_USER`]: device.credentials.username,
    [`${prefix}_PASS`]: device.credentials.password,
  };
}

/** `mikromcp device add` */
export async function runDeviceAdd(options: { type?: string }): Promise<void> {
  const { configPath } = loadAppConfig();
  const envPath = mikromcpEnvPath();

  console.log(chalk.bold.cyan("\n➕  Add a device to MikroMCP\n"));
  console.log(chalk.dim(`  Devices file: ${configPath}\n`));
  if (process.env[INLINE_ROUTERS_VAR]) {
    console.log(
      chalk.yellow(
        `  ⚠  ${INLINE_ROUTERS_VAR} is set, so the server ignores ${configPath} until it is unset.\n`,
      ),
    );
  }

  const kind = options.type === undefined ? undefined : parseDeviceKind(options.type);
  const existing = readDevices(configPath);
  const device = await promptDevice({ kind, existing });
  if (!(await offerProbe(device))) {
    console.log(chalk.dim("  Nothing was saved."));
    return;
  }

  const currentDefault = process.env[DEFAULT_ROUTER_VAR];
  const makeDefault = await confirm({
    message: currentDefault
      ? `Make "${device.id}" the default device instead of "${currentDefault}"?`
      : `Make "${device.id}" the default device? (tool calls may then omit routerId)`,
    default: !currentDefault,
  });

  const envVars = envVarsOf(device);
  const saveEnv =
    (Object.keys(envVars).length > 0 || makeDefault) &&
    (await confirm({
      message: `Save ${Object.keys(envVars).length > 0 ? "the credentials" : "the default"} to ${envPath}?`,
      default: true,
    }));

  putDevice(configPath, device.id, device.entry);
  console.log(chalk.green(`\n  ✔  ${device.id} saved to ${configPath}`));

  if (saveEnv) {
    updateEnvFile(envPath, {
      set: { ...envVars, ...(makeDefault ? { [DEFAULT_ROUTER_VAR]: device.id } : {}) },
    });
    console.log(chalk.green(`  ✔  ${envPath} updated`));
  } else {
    const names = [...Object.keys(envVars), ...(makeDefault ? [DEFAULT_ROUTER_VAR] : [])];
    if (names.length > 0) {
      console.log(chalk.yellow(`  ⚠  Set ${names.join(", ")} in the server's environment.`));
    }
  }

  console.log(chalk.bold("\nNext steps:"));
  if (Object.keys(envVars).length > 0 || makeDefault) {
    console.log(chalk.dim("  • Restart your MCP client (or the server) to load the new settings."));
  } else {
    console.log(
      chalk.dim(
        "  • A running server picks the device up on reload: kill -HUP <pid>, or reload_config.",
      ),
    );
  }
  console.log(chalk.dim("  • Run: mikromcp doctor"));
  console.log();
}

/** `mikromcp device list` */
export function runDeviceList(): void {
  const { configPath, defaultRouter } = loadAppConfig();
  if (process.env[INLINE_ROUTERS_VAR]) {
    console.log(
      chalk.yellow(`⚠  ${INLINE_ROUTERS_VAR} is set; the server uses it instead of this file.`),
    );
  }
  if (!existsSync(configPath)) {
    console.log(`No devices: ${configPath} does not exist. Add one with: mikromcp device add`);
    return;
  }

  const devices = RouterRegistry.validate(
    yamlParse(readFileSync(configPath, "utf-8")) as unknown,
    `at ${configPath}`,
  );
  console.log(chalk.dim(`${configPath}\n`));
  if (devices.length === 0) {
    console.log("No devices. Add one with: mikromcp device add");
    return;
  }

  const effectiveDefault = defaultRouter ?? (devices.length === 1 ? devices[0].id : undefined);
  for (const device of devices) {
    const { envPrefix: prefix, passwordCommand } = device.credentials;
    const hasCreds =
      prefix !== undefined &&
      process.env[`${prefix}_USER`] !== undefined &&
      process.env[`${prefix}_PASS`] !== undefined;
    const credStatus = passwordCommand
      ? chalk.green(`password from ${passwordCommand[0]}`)
      : hasCreds
        ? chalk.green("credentials set")
        : chalk.yellow(`${prefix ?? "credentials"} not set`);
    const kind = device.deviceType === "swos" ? "SwOS" : `RouterOS ${device.rosVersion}`;
    const scheme = device.tls.enabled ? "https" : "http";
    const line = [
      chalk.bold(device.id) + (device.id === effectiveDefault ? chalk.cyan(" (default)") : ""),
      kind,
      `${scheme}://${device.host}:${device.port}`,
      device.tags.length > 0 ? `tags: ${device.tags.join(", ")}` : "",
      credStatus,
    ].filter(Boolean);
    console.log(line.join(chalk.dim("  ·  ")));
  }
}

/** `mikromcp device remove <id>` */
export async function runDeviceRemove(id: string, options: { yes?: boolean }): Promise<void> {
  const { configPath } = loadAppConfig();
  const envPath = mikromcpEnvPath();
  const devices = readDevices(configPath);
  const entry = devices[id];
  if (!entry) {
    const known = Object.keys(devices);
    console.error(
      chalk.red(`No device "${id}" in ${configPath}.`) +
        (known.length > 0 ? ` Configured: ${known.join(", ")}` : ""),
    );
    process.exitCode = 1;
    return;
  }

  const sure =
    options.yes === true ||
    (await confirm({ message: `Remove "${id}" (${entry.host ?? "?"})?`, default: false }));
  if (!sure) {
    console.log(chalk.dim("  Nothing was removed."));
    return;
  }

  deleteDevice(configPath, id);
  console.log(chalk.green(`  ✔  ${id} removed from ${configPath}`));

  const envChanges: string[] = [];
  const prefix = envPrefixOf(entry);
  const sharedPrefix = Object.entries(devices).some(
    ([otherId, other]) => otherId !== id && envPrefixOf(other) === prefix,
  );
  const credKeys = prefix ? [`${prefix}_USER`, `${prefix}_PASS`] : [];
  const credsInFile = credKeys.some((key) => readEnvValue(envPath, key) !== undefined);
  if (credsInFile && !sharedPrefix) {
    const dropCreds =
      options.yes === true ||
      (await confirm({
        message: `Also remove ${credKeys.join(" and ")} from ${envPath}?`,
        default: true,
      }));
    if (dropCreds) envChanges.push(...credKeys);
  }
  if (readEnvValue(envPath, DEFAULT_ROUTER_VAR) === id) {
    envChanges.push(DEFAULT_ROUTER_VAR);
    console.log(
      chalk.yellow(`  ⚠  "${id}" was the default device; ${DEFAULT_ROUTER_VAR} is cleared.`),
    );
  }
  if (envChanges.length > 0) {
    updateEnvFile(envPath, { remove: envChanges });
    console.log(chalk.green(`  ✔  ${envPath} updated`));
  }
}
