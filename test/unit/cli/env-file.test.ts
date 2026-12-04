import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as dotenvParse } from "dotenv";
import { formatEnvValue, readEnvValue, updateEnvFile } from "../../../src/cli/env-file.js";

describe("formatEnvValue", () => {
  it.each([
    "plain",
    "",
    "/home/user/.mikromcp/routers.yaml",
    "p#ss word",
    "it's",
    `it's "quoted"`,
    `a'b"c\\d`,
    "trailing ",
    "$HOME",
  ])("round-trips %j through dotenv", (value) => {
    expect(dotenvParse(`KEY=${formatEnvValue(value)}\n`).KEY).toBe(value);
  });

  it("refuses a line break", () => {
    expect(() => formatEnvValue("a\nb")).toThrow(/line break/);
  });

  it("refuses a value holding every quote character", () => {
    expect(() => formatEnvValue(`'"\``)).toThrow(/quote/);
  });
});

describe("updateEnvFile", () => {
  let path: string;

  beforeEach(() => {
    path = join(mkdtempSync(join(tmpdir(), "mikromcp-env-")), ".env");
  });

  it("creates the file owner-only", () => {
    updateEnvFile(path, { set: { A: "1" } });
    expect(readFileSync(path, "utf-8")).toBe("A=1\n");
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("replaces a key in place and keeps comments, blank lines and other keys", () => {
    writeFileSync(path, "# head\nA=1\n\n# B=commented\nB=2\n");
    updateEnvFile(path, { set: { A: "9", C: "3" } });
    expect(readFileSync(path, "utf-8")).toBe("# head\nA=9\n\n# B=commented\nB=2\nC=3\n");
  });

  it("setIfAbsent leaves a present key alone, even an empty one", () => {
    writeFileSync(path, "A=\n");
    updateEnvFile(path, { setIfAbsent: { A: "x", B: "y" } });
    expect(dotenvParse(readFileSync(path, "utf-8"))).toEqual({ A: "", B: "y" });
  });

  it("removes keys and collapses duplicates of a key it sets", () => {
    writeFileSync(path, "A=1\nB=2\nA=3\n");
    updateEnvFile(path, { set: { A: "4" }, remove: ["B"] });
    expect(readFileSync(path, "utf-8")).toBe("A=4\n");
  });
});

describe("readEnvValue", () => {
  it("reads quoted and bare values, last one winning", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mikromcp-env-")), ".env");
    writeFileSync(path, "A=1\nB='x y'\nA=2 # note\n# C=no\n");
    expect(readEnvValue(path, "A")).toBe("2");
    expect(readEnvValue(path, "B")).toBe("x y");
    expect(readEnvValue(path, "C")).toBeUndefined();
  });

  it("reads a quoted value followed by a comment as dotenv does", () => {
    const path = join(mkdtempSync(join(tmpdir(), "mikromcp-env-")), ".env");
    writeFileSync(path, 'MIKROMCP_DEFAULT_ROUTER="core-01" # default router\n');
    expect(readEnvValue(path, "MIKROMCP_DEFAULT_ROUTER")).toBe("core-01");
  });

  it("returns undefined for a missing file", () => {
    expect(readEnvValue(join(tmpdir(), "does-not-exist", ".env"), "A")).toBeUndefined();
  });
});
