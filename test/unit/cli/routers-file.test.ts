import { describe, it, expect, beforeEach } from "vitest";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as yamlParse } from "yaml";
import {
  type DeviceEntry,
  deleteDevice,
  deviceIds,
  putDevice,
} from "../../../src/cli/routers-file.js";

const router: DeviceEntry = {
  host: "10.0.0.1",
  port: 443,
  tls: { enabled: true, rejectUnauthorized: false, fingerprint: "ab".repeat(32) },
  credentials: { source: "env", envPrefix: "ROUTER_CORE_01" },
  tags: ["core"],
  rosVersion: "7.16",
};

const swosSwitch: DeviceEntry = {
  host: "10.0.0.2",
  port: 80,
  deviceType: "swos",
  credentials: { source: "env", envPrefix: "SWITCH_01" },
  tags: [],
};

describe("routers-file", () => {
  let path: string;

  beforeEach(() => {
    path = join(mkdtempSync(join(tmpdir(), "mikromcp-routers-")), "routers.yaml");
  });

  it("creates the file with the device", () => {
    putDevice(path, "core-01", router);
    expect(yamlParse(readFileSync(path, "utf-8"))).toEqual({ routers: { "core-01": router } });
    expect(deviceIds(path)).toEqual(["core-01"]);
  });

  it("adds a switch next to a router, keeping comments", () => {
    writeFileSync(
      path,
      "# my fleet\nrouters:\n  # the core\n  core-01:\n    host: 10.0.0.1\n    port: 443\n    tls: { enabled: true, rejectUnauthorized: true }\n    credentials: { source: env, envPrefix: R }\n    rosVersion: '7'\n",
    );
    putDevice(path, "switch-01", swosSwitch);
    const raw = readFileSync(path, "utf-8");
    expect(raw).toContain("# my fleet");
    expect(raw).toContain("# the core");
    expect(deviceIds(path)).toEqual(["core-01", "switch-01"]);
  });

  it("replaces an existing id", () => {
    putDevice(path, "core-01", router);
    putDevice(path, "core-01", { ...router, host: "10.9.9.9" });
    const parsed = yamlParse(readFileSync(path, "utf-8")) as {
      routers: Record<string, DeviceEntry>;
    };
    expect(parsed.routers["core-01"].host).toBe("10.9.9.9");
  });

  it("refuses an entry the server would reject and leaves the file untouched", () => {
    putDevice(path, "core-01", router);
    const before = readFileSync(path, "utf-8");
    expect(() =>
      putDevice(path, "switch-01", {
        ...swosSwitch,
        tls: { enabled: true, rejectUnauthorized: true },
      }),
    ).toThrow(/SwOS devices speak plain HTTP only/);
    expect(readFileSync(path, "utf-8")).toBe(before);
  });

  it("deletes a device and reports a missing one", () => {
    putDevice(path, "core-01", router);
    putDevice(path, "switch-01", swosSwitch);
    expect(deleteDevice(path, "core-01")).toBe(true);
    expect(deviceIds(path)).toEqual(["switch-01"]);
    expect(deleteDevice(path, "nope")).toBe(false);
  });

  it("treats a missing or empty file as no devices", () => {
    expect(deviceIds(path)).toEqual([]);
    writeFileSync(path, "");
    expect(deviceIds(path)).toEqual([]);
    expect(deleteDevice(path, "x")).toBe(false);
    expect(existsSync(path)).toBe(true);
  });
});
