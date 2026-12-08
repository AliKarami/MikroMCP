import { describe, it, expect, vi } from "vitest";
import { interfaceTools } from "../../../src/domain/tools/interface-tools.js";
import type { ToolContext } from "../../../src/domain/tools/tool-definition.js";
import type { RouterOSRestClient } from "../../../src/adapter/rest-client.js";
import type { RouterConfig } from "../../../src/types.js";
import type { SshClient } from "../../../src/adapter/ssh-client.js";
import type { FtpClient } from "../../../src/adapter/ftp-client.js";

const listInterfacesTool = interfaceTools[0];

function makeRouterConfig(): RouterConfig {
  return {
    id: "test-router",
    host: "192.168.1.1",
    port: 443,
    tls: { enabled: true, rejectUnauthorized: false },
    credentials: { source: "env", envPrefix: "ROUTER_TEST" },
    tags: [],
    rosVersion: "7",
  };
}

function makeContext(ifaces: Record<string, unknown>[]): ToolContext {
  return {
    routerId: "test-router",
    correlationId: "test-corr",
    routerConfig: makeRouterConfig(),
    identity: {
      id: "superadmin-builtin",
      role: "superadmin" as const,
      allowedRouters: [],
      allowedToolPatterns: [],
    },
    sshClient: { execute: vi.fn().mockResolvedValue("") } as unknown as SshClient,
    ftpClient: {
      upload: vi.fn().mockResolvedValue(undefined),
      connect: vi.fn().mockResolvedValue(undefined),
    } as unknown as FtpClient,
    routerClient: {
      get: vi.fn().mockResolvedValue(ifaces),
    } as unknown as RouterOSRestClient,
  };
}

const listInterfacesInputSchema = listInterfacesTool.inputSchema;

describe("list_interfaces", () => {
  describe("input schema", () => {
    it("accepts macAddress filter", () => {
      const r = listInterfacesInputSchema.parse({ routerId: "r", macAddress: "AA:BB:CC:DD:EE:FF" });
      expect(r.macAddress).toBe("AA:BB:CC:DD:EE:FF");
    });

    it("rejects extra fields", () => {
      expect(() => listInterfacesInputSchema.parse({ routerId: "r", unknown: 1 })).toThrow();
    });
  });

  describe("handler - running status", () => {
    it("computes status=up when running is boolean true", async () => {
      const ctx = makeContext([
        { ".id": "*1", name: "ether1", type: "ether", running: true, disabled: false },
      ]);
      const result = await listInterfacesTool.handler({ routerId: "test-router" }, ctx);
      const sc = result.structuredContent as Record<string, unknown>;
      const iface = (sc.interfaces as Record<string, unknown>[])[0];
      expect(iface.status).toBe("up");
    });

    it("computes status=up when running is string 'true'", async () => {
      const ctx = makeContext([
        { ".id": "*1", name: "ether1", type: "ether", running: "true", disabled: "false" },
      ]);
      const result = await listInterfacesTool.handler({ routerId: "test-router" }, ctx);
      const sc = result.structuredContent as Record<string, unknown>;
      const iface = (sc.interfaces as Record<string, unknown>[])[0];
      expect(iface.status).toBe("up");
    });

    it("computes status=down when running is boolean false", async () => {
      const ctx = makeContext([
        { ".id": "*1", name: "ether1", type: "ether", running: false, disabled: false },
      ]);
      const result = await listInterfacesTool.handler({ routerId: "test-router" }, ctx);
      const sc = result.structuredContent as Record<string, unknown>;
      const iface = (sc.interfaces as Record<string, unknown>[])[0];
      expect(iface.status).toBe("down");
    });

    it("computes status=disabled when disabled is true", async () => {
      const ctx = makeContext([
        { ".id": "*1", name: "ether1", type: "ether", running: false, disabled: true },
      ]);
      const result = await listInterfacesTool.handler({ routerId: "test-router" }, ctx);
      const sc = result.structuredContent as Record<string, unknown>;
      const iface = (sc.interfaces as Record<string, unknown>[])[0];
      expect(iface.status).toBe("disabled");
    });
  });

  describe("handler - counter stripping", () => {
    const ifaceWithFpCounters = {
      ".id": "*1",
      name: "ether1",
      type: "ether",
      running: true,
      disabled: false,
      "fp-rx-byte": 123456,
      "fp-tx-byte": 654321,
      "fp-rx-packet": 100,
      "fp-tx-packet": 200,
      "fp-rps-drop": 0,
      "tx-byte": 1000,
      "rx-byte": 2000,
    };

    it("strips fp-* counters when includeCounters is false (default)", async () => {
      const ctx = makeContext([ifaceWithFpCounters]);
      const result = await listInterfacesTool.handler({ routerId: "test-router" }, ctx);
      const sc = result.structuredContent as Record<string, unknown>;
      const iface = (sc.interfaces as Record<string, unknown>[])[0];
      expect(iface["fp-rx-byte"]).toBeUndefined();
      expect(iface["fp-tx-byte"]).toBeUndefined();
      expect(iface["fp-rps-drop"]).toBeUndefined();
      expect(iface["tx-byte"]).toBeUndefined();
    });

    it("includes fp-* counters when includeCounters is true", async () => {
      const ctx = makeContext([ifaceWithFpCounters]);
      const result = await listInterfacesTool.handler(
        { routerId: "test-router", includeCounters: true },
        ctx,
      );
      const sc = result.structuredContent as Record<string, unknown>;
      const iface = (sc.interfaces as Record<string, unknown>[])[0];
      expect(iface["fp-rx-byte"]).toBe(123456);
      expect(iface["fp-tx-byte"]).toBe(654321);
      expect(iface["tx-byte"]).toBe(1000);
    });

    // The counters are what the caller asked for, and some clients show the model only the text.
    it("prints the MAC address, and the counters when asked for", async () => {
      const iface = { ...ifaceWithFpCounters, "mac-address": "AA:BB:CC:00:00:01", "rx-error": 3 };
      const plain = await listInterfacesTool.handler(
        { routerId: "test-router" },
        makeContext([iface]),
      );
      expect(plain.content).toContain("mac-address=AA:BB:CC:00:00:01");
      expect(plain.content).not.toContain("rx-byte");

      const counted = await listInterfacesTool.handler(
        { routerId: "test-router", includeCounters: true },
        makeContext([iface]),
      );
      expect(counted.content).toContain("rx-byte=2000 tx-byte=1000 rx-error=3");
      expect(counted.content).not.toContain("fp-rx-byte");
    });
  });

  describe("handler - macAddress filter", () => {
    const sampleIfaces = [
      {
        ".id": "*1",
        name: "ether1",
        type: "ether",
        running: "true",
        "mac-address": "AA:BB:CC:DD:EE:FF",
      },
      {
        ".id": "*2",
        name: "ether2",
        type: "ether",
        running: "true",
        "mac-address": "11:22:33:44:55:66",
      },
    ];

    it("returns only matching interface when macAddress filter is set", async () => {
      const ctx = makeContext(sampleIfaces);
      const result = await listInterfacesTool.handler(
        {
          routerId: "test-router",
          macAddress: "AA:BB:CC:DD:EE:FF",
        },
        ctx,
      );
      const sc = result.structuredContent as Record<string, unknown>;
      expect((sc.interfaces as unknown[]).length).toBe(1);
    });

    it("macAddress match is case-insensitive", async () => {
      const ctx = makeContext(sampleIfaces);
      const result = await listInterfacesTool.handler(
        {
          routerId: "test-router",
          macAddress: "aa:bb:cc:dd:ee:ff",
        },
        ctx,
      );
      const sc = result.structuredContent as Record<string, unknown>;
      expect((sc.interfaces as unknown[]).length).toBe(1);
    });

    it("returns empty when no interface matches macAddress", async () => {
      const ctx = makeContext(sampleIfaces);
      const result = await listInterfacesTool.handler(
        {
          routerId: "test-router",
          macAddress: "FF:FF:FF:FF:FF:FF",
        },
        ctx,
      );
      const sc = result.structuredContent as Record<string, unknown>;
      expect((sc.interfaces as unknown[]).length).toBe(0);
    });
  });
});
