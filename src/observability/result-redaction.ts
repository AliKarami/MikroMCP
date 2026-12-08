// RouterOS returns secrets in plain text over REST (PPPoE/OVPN client password, IPsec
// ppk-secret, WireGuard private-key, ...), and many tools pass whole records through.
// Every result and error is redacted here on its way to the client, so a new tool
// cannot leak one by echoing a record.

export const REDACTED = "<redacted>";

// Matched against the field name lowercased with separators removed, so "private-key",
// "privateKey" and "security.passphrase" all normalise to something these catch.
const SECRET_SUFFIXES = [
  "password",
  "passphrase",
  "privatekey",
  "presharedkey",
  "secret",
  "community",
];
const SECRET_NAMES = new Set(["psk"]);
// These hold the name of a MIKROMCP_SECRET_/MIKROMCP_PASSWORD_ variable, not its value.
const REFERENCE_NAMES = new Set(["passwordsecret", "newpasswordsecret"]);
// A SwOS config may say `${NAME}` instead of a value; the reference is meant to show.
const SECRET_REFERENCE = /^\$\{[A-Z0-9_]+\}$/;

export function isSecretField(name: string): boolean {
  const norm = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (REFERENCE_NAMES.has(norm)) return false;
  return SECRET_NAMES.has(norm) || SECRET_SUFFIXES.some((suffix) => norm.endsWith(suffix));
}

function hidden(value: unknown): unknown {
  if (typeof value === "number") return REDACTED;
  if (typeof value !== "string" || value === "" || SECRET_REFERENCE.test(value)) return value;
  return REDACTED;
}

// Diff entries name the field in a value rather than a key:
// { property: "password", before, after } and SwOS { setting, from, to }.
const DIFF_SHAPES: Array<[string, string[]]> = [
  ["property", ["before", "after"]],
  ["setting", ["from", "to"]],
];

function redactValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactValue);
  if (value === null || typeof value !== "object") return value;

  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(record)) {
    out[key] = isSecretField(key) ? hidden(v) : redactValue(v);
  }
  for (const [nameKey, valueKeys] of DIFF_SHAPES) {
    const name = record[nameKey];
    if (typeof name === "string" && isSecretField(name)) {
      for (const k of valueKeys) if (k in out) out[k] = hidden(out[k]);
    }
  }
  return out;
}

export function redactResult<T extends Record<string, unknown> | undefined>(value: T): T {
  return redactValue(value) as T;
}
