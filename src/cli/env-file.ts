import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface EnvFileChanges {
  /** Written whether or not the key is already there. */
  set?: Record<string, string>;
  /** Written only when the key has no active line yet. */
  setIfAbsent?: Record<string, string>;
  /** Active lines for these keys are dropped. */
  remove?: string[];
}

const BARE_VALUE = /^[A-Za-z0-9_@%+=:,./~-]*$/;

/**
 * Quote `value` so dotenv reads it back unchanged. dotenv has no escape
 * sequences inside quotes, so pick a quote character the value does not
 * contain; double quotes also expand `\n`, so they are only used when the
 * value has no backslash.
 */
export function formatEnvValue(value: string): string {
  if (/[\r\n]/.test(value)) {
    throw new Error("A value in .env cannot contain a line break");
  }
  if (BARE_VALUE.test(value)) return value;
  if (!value.includes("'")) return `'${value}'`;
  if (!value.includes('"') && !value.includes("\\")) return `"${value}"`;
  if (!value.includes("`")) return `\`${value}\``;
  throw new Error(
    "This value contains every quote character dotenv accepts (' \" `) and cannot be written to .env",
  );
}

function activeKey(line: string): string | undefined {
  return /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1];
}

/**
 * Apply `changes` to the .env file at `path`, keeping every other line,
 * comment and blank line as it was. A key already set is replaced in place;
 * a new key goes at the end. Created with mode 0600 because it holds
 * device passwords.
 */
export function updateEnvFile(path: string, changes: EnvFileChanges): void {
  const set = changes.set ?? {};
  const setIfAbsent = changes.setIfAbsent ?? {};
  const remove = new Set(changes.remove ?? []);

  const original = existsSync(path) ? readFileSync(path, "utf-8") : "";
  const lines = original === "" ? [] : original.replace(/\r?\n$/, "").split(/\r?\n/);

  const present = new Set<string>();
  const kept: string[] = [];
  for (const line of lines) {
    const key = activeKey(line);
    if (key === undefined) {
      kept.push(line);
      continue;
    }
    if (remove.has(key)) continue;
    if (present.has(key) && key in set) continue;
    present.add(key);
    kept.push(key in set ? `${key}=${formatEnvValue(set[key])}` : line);
  }

  for (const [key, value] of Object.entries(set)) {
    if (!present.has(key)) kept.push(`${key}=${formatEnvValue(value)}`);
    present.add(key);
  }
  for (const [key, value] of Object.entries(setIfAbsent)) {
    if (!present.has(key)) kept.push(`${key}=${formatEnvValue(value)}`);
  }

  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, kept.join("\n") + "\n", { mode: 0o600 });
  renameSync(tmp, path);
}

/** The active value of `key` in the .env file at `path`, as dotenv would read it. */
export function readEnvValue(path: string, key: string): string | undefined {
  if (!existsSync(path)) return undefined;
  let value: string | undefined;
  for (const line of readFileSync(path, "utf-8").split(/\r?\n/)) {
    if (activeKey(line) !== key) continue;
    const raw = line.slice(line.indexOf("=") + 1).trim();
    const quoted = /^(['"`])(.*)\1$/.exec(raw);
    value = quoted ? quoted[2] : raw.replace(/\s+#.*$/, "");
  }
  return value;
}
