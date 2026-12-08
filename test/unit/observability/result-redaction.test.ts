import { describe, it, expect } from "vitest";
import {
  isSecretField,
  redactResult,
  REDACTED,
} from "../../../src/observability/result-redaction.js";

describe("isSecretField", () => {
  it.each([
    "password",
    "private-key",
    "preshared-key",
    "secret",
    "ppk-secret",
    "passphrase",
    "security.passphrase",
    "authentication-password",
    "encryption-password",
    "trap-community",
    "snmp.community",
    "psk",
    "privateKey",
  ])("treats %s as secret", (field) => expect(isSecretField(field)).toBe(true));

  it.each([
    "public-key",
    "name",
    "user",
    "confirmationToken",
    "secrets",
    "auth-method",
    "authentication-protocol",
    "bgp-communities",
    "passwordSecret",
    "newPasswordSecret",
  ])("does not treat %s as secret", (field) => expect(isSecretField(field)).toBe(false));
});

describe("redactResult", () => {
  it("redacts secret fields at any depth, keeping the key", () => {
    const out = redactResult({
      client: { name: "pp1", password: "PPPOE-SECRET" },
      clients: [{ name: "ov1", password: "OVPN-SECRET", user: "u" }],
    });
    expect(out).toEqual({
      client: { name: "pp1", password: REDACTED },
      clients: [{ name: "ov1", password: REDACTED, user: "u" }],
    });
  });

  it("leaves empty, null and boolean values so the model can tell none is set", () => {
    const out = redactResult({ a: { password: "" }, b: { secret: null }, c: { password: false } });
    expect(out).toEqual({ a: { password: "" }, b: { secret: null }, c: { password: false } });
  });

  it("redacts numeric secrets, which the response parser makes of digit-only passwords", () => {
    expect(redactResult({ password: 123456 })).toEqual({ password: REDACTED });
  });

  it("redacts before/after of a diff entry that names a secret property", () => {
    const out = redactResult({
      diff: [
        { property: "password", before: "old", after: "new" },
        { property: "user", before: "a", after: "b" },
        { setting: "snmp.community", from: "x", to: "y" },
      ],
    });
    expect(out).toEqual({
      diff: [
        { property: "password", before: REDACTED, after: REDACTED },
        { property: "user", before: "a", after: "b" },
        { setting: "snmp.community", from: REDACTED, to: REDACTED },
      ],
    });
  });

  it("does not touch the confirmation token", () => {
    const sc = { details: { confirmationToken: "tok.abc", params: { password: "p" } } };
    expect(redactResult(sc)).toEqual({
      details: { confirmationToken: "tok.abc", params: { password: REDACTED } },
    });
  });

  it("returns a new object and leaves the input untouched", () => {
    const input = { client: { password: "p" } };
    const out = redactResult(input);
    expect(input.client.password).toBe("p");
    expect(out).not.toBe(input);
  });

  it("keeps a ${NAME} secret reference visible", () => {
    expect(redactResult({ snmp: { community: "${SNMP_COMMUNITY}" } })).toEqual({
      snmp: { community: "${SNMP_COMMUNITY}" },
    });
  });

  it("passes undefined through", () => {
    expect(redactResult(undefined)).toBeUndefined();
  });
});
