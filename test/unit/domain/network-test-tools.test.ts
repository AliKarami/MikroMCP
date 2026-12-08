import { describe, it, expect, vi } from "vitest";
import { networkTestTools } from "../../../src/domain/tools/network-test-tools.js";
import type { ToolContext } from "../../../src/domain/tools/tool-definition.js";
import type { RouterOSRestClient } from "../../../src/adapter/rest-client.js";
import { lastSection } from "../../../src/adapter/response-parser.js";
import type { RouterConfig } from "../../../src/types.js";
import type { SshClient } from "../../../src/adapter/ssh-client.js";
import type { FtpClient } from "../../../src/adapter/ftp-client.js";

const BW_RESULT = { "tx-current": "100000000", "rx-current": "50000000", "lost-packets": "0" };
const FETCH_RESULT = [
  { ".section": "0", status: "connecting" },
  {
    ".section": "1",
    status: "finished",
    code: "200",
    data: "Hello World",
    downloaded: "1",
    total: "1",
    duration: "0s",
  },
];
const CONN1 = {
  ".id": "*1",
  "src-address": "10.0.0.1:12345",
  "dst-address": "8.8.8.8:443",
  protocol: "tcp",
};

function makeContext(executeResult: unknown = {}, getResult: unknown[] = []) {
  return {
    routerId: "test-router",
    correlationId: "test-corr",
    routerConfig: {} as RouterConfig,
    sshClient: {} as SshClient,
    ftpClient: {} as FtpClient,
    identity: {
      id: "superadmin-builtin",
      role: "superadmin" as const,
      allowedRouters: [],
      allowedToolPatterns: [],
    },
    routerClient: {
      // Progress-reporting commands must go through executeFinal, never raw execute.
      execute: vi.fn().mockRejectedValue(new Error("unexpected raw execute() call")),
      executeFinal: vi.fn(async () =>
        lastSection(executeResult as Record<string, string> | Array<Record<string, string>>),
      ),
      get: vi.fn().mockResolvedValue(getResult),
    } as unknown as RouterOSRestClient,
  } as unknown as ToolContext;
}

const [bandwidthTestTool, fetchUrlTool, listConnectionsTool] = networkTestTools;

describe("networkTestTools", () => {
  describe("metadata", () => {
    it("exports 3 tools", () => expect(networkTestTools).toHaveLength(3));
    it("has correct names", () => {
      expect(bandwidthTestTool.name).toBe("bandwidth_test");
      expect(fetchUrlTool.name).toBe("fetch_url");
      expect(listConnectionsTool.name).toBe("list_connections");
    });
    it("bandwidth_test and list_connections are read-only; fetch_url is not (side effects)", () => {
      expect(bandwidthTestTool.annotations.readOnlyHint).toBe(true);
      expect(fetchUrlTool.annotations.readOnlyHint).toBe(false);
      expect(listConnectionsTool.annotations.readOnlyHint).toBe(true);
    });
    it("only fetch_url is destructive (outputFile overwrites router files)", () => {
      expect(bandwidthTestTool.annotations.destructiveHint).toBe(false);
      expect(fetchUrlTool.annotations.destructiveHint).toBe(true);
      expect(listConnectionsTool.annotations.destructiveHint).toBe(false);
    });
    it("bandwidth_test and fetch_url are openWorld; bandwidth_test opts out of retry", () => {
      expect(bandwidthTestTool.annotations.openWorldHint).toBe(true);
      expect(fetchUrlTool.annotations.openWorldHint).toBe(true);
      expect(bandwidthTestTool.retryable).toBe(false);
    });
    it("bandwidth_test and fetch_url are not idempotent", () => {
      expect(bandwidthTestTool.annotations.idempotentHint).toBe(false);
      expect(fetchUrlTool.annotations.idempotentHint).toBe(false);
    });
    it("list_connections is idempotent", () => {
      expect(listConnectionsTool.annotations.idempotentHint).toBe(true);
    });
  });

  describe("bandwidth_test input schema", () => {
    it("requires address", () =>
      expect(bandwidthTestTool.inputSchema.safeParse({ routerId: "r1" }).success).toBe(false));
    it("defaults protocol tcp", () =>
      expect(
        bandwidthTestTool.inputSchema.parse({ routerId: "r1", address: "10.0.0.1" }).protocol,
      ).toBe("tcp"));
    it("defaults direction both", () =>
      expect(
        bandwidthTestTool.inputSchema.parse({ routerId: "r1", address: "10.0.0.1" }).direction,
      ).toBe("both"));
    it("defaults duration 5", () =>
      expect(
        bandwidthTestTool.inputSchema.parse({ routerId: "r1", address: "10.0.0.1" }).duration,
      ).toBe(5));
    it("rejects duration above 30", () =>
      expect(
        bandwidthTestTool.inputSchema.safeParse({
          routerId: "r1",
          address: "10.0.0.1",
          duration: 60,
        }).success,
      ).toBe(false));
    it("rejects extra fields", () =>
      expect(
        bandwidthTestTool.inputSchema.safeParse({
          routerId: "r1",
          address: "10.0.0.1",
          extra: true,
        }).success,
      ).toBe(false));
  });

  describe("bandwidth_test handler", () => {
    it("calls tool/bandwidth-test and returns throughput", async () => {
      const ctx = makeContext(BW_RESULT);
      const result = await bandwidthTestTool.handler(
        { routerId: "test-router", address: "10.0.0.2" },
        ctx,
      );
      const sc = result.structuredContent as Record<string, unknown>;
      expect(sc.txMbps).toBeDefined();
      expect(sc.rxMbps).toBeDefined();
      expect(sc.lostPackets).toBe("0");
      expect(ctx.routerClient.executeFinal).toHaveBeenCalledWith(
        "tool/bandwidth-test",
        expect.objectContaining({ address: "10.0.0.2", protocol: "tcp", direction: "both" }),
      );
    });

    it("reads throughput from the final section of the REST result", async () => {
      // Shape documented for POST /rest/tool/bandwidth-test: one record per update.
      const ctx = makeContext([
        { ".section": "0", status: "connecting", "tx-current": "0", "rx-current": "0" },
        { ".section": "1", status: "running", "tx-current": "50000000", "rx-current": "0" },
        {
          ".section": "2",
          status: "done testing",
          "tx-current": "100000000",
          "rx-current": "50000000",
          "lost-packets": "3",
        },
      ]);
      const result = await bandwidthTestTool.handler(
        { routerId: "test-router", address: "10.0.0.2" },
        ctx,
      );
      expect(result.structuredContent).toMatchObject({ txMbps: 100, rxMbps: 50, lostPackets: "3" });
    });

    it("prints lost packets in the text", async () => {
      const ctx = makeContext([
        {
          ".section": "0",
          status: "done testing",
          "tx-current": "1000000",
          "rx-current": "0",
          "lost-packets": "3",
        },
      ]);
      const result = await bandwidthTestTool.handler(
        { routerId: "test-router", address: "10.0.0.2" },
        ctx,
      );
      expect(result.content).toContain("lost=3");
    });

    it("fails instead of reporting 0 Mbps when RouterOS returns no result", async () => {
      const ctx = makeContext([]);
      await expect(
        bandwidthTestTool.handler({ routerId: "test-router", address: "10.0.0.2" }, ctx),
      ).rejects.toMatchObject({ code: "BANDWIDTH_TEST_NO_RESULT" });
    });

    it("propagates errors", async () => {
      const ctx = makeContext();
      (ctx.routerClient.executeFinal as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error("net"),
      );
      await expect(
        bandwidthTestTool.handler({ routerId: "test-router", address: "10.0.0.2" }, ctx),
      ).rejects.toThrow();
    });
  });

  describe("fetch_url input schema", () => {
    it("requires url", () =>
      expect(fetchUrlTool.inputSchema.safeParse({ routerId: "r1" }).success).toBe(false));
    it("defaults method GET", () =>
      expect(
        fetchUrlTool.inputSchema.parse({ routerId: "r1", url: "http://example.com" }).method,
      ).toBe("GET"));
    it("rejects extra fields", () =>
      expect(
        fetchUrlTool.inputSchema.safeParse({ routerId: "r1", url: "http://x.com", extra: true })
          .success,
      ).toBe(false));
  });

  describe("fetch_url handler", () => {
    it("calls tool/fetch and returns status + body", async () => {
      const ctx = makeContext(FETCH_RESULT);
      const result = await fetchUrlTool.handler(
        { routerId: "test-router", url: "http://example.com" },
        ctx,
      );
      const sc = result.structuredContent as Record<string, unknown>;
      expect(sc.statusCode).toBe("200");
      expect(sc.body).toBe("Hello World");
      expect(ctx.routerClient.executeFinal).toHaveBeenCalledWith(
        "tool/fetch",
        expect.objectContaining({
          url: "http://example.com",
          "http-method": "get",
          output: "user",
        }),
      );
    });

    it("returns outputFile path instead of body when outputFile provided", async () => {
      const ctx = makeContext([{ ".section": "0", status: "finished", code: "200" }]);
      const result = await fetchUrlTool.handler(
        { routerId: "test-router", url: "http://example.com", outputFile: "flash/response.txt" },
        ctx,
      );
      const sc = result.structuredContent as Record<string, unknown>;
      expect(sc.outputFile).toBe("flash/response.txt");
      expect(sc.body).toBeUndefined();
      expect(ctx.routerClient.executeFinal).toHaveBeenCalledWith(
        "tool/fetch",
        expect.objectContaining({ output: "file", "dst-path": "flash/response.txt" }),
      );
    });

    it('reports the final update even when it is not "finished"', async () => {
      const ctx = makeContext([
        { ".section": "0", status: "connecting" },
        { ".section": "1", status: "failed", code: "500" },
      ]);
      const result = await fetchUrlTool.handler(
        { routerId: "test-router", url: "http://example.com" },
        ctx,
      );
      expect((result.structuredContent as Record<string, unknown>).statusCode).toBe("500");
    });

    it.each(["007", "true", "1d2h", "3.14"])(
      "returns a body of %s verbatim, without value parsing",
      async (body) => {
        const ctx = makeContext([{ ".section": "1", status: "finished", code: "200", data: body }]);
        const result = await fetchUrlTool.handler(
          { routerId: "test-router", url: "http://example.com" },
          ctx,
        );
        expect((result.structuredContent as Record<string, unknown>).body).toBe(body);
      },
    );

    it("truncates body over 64KB", async () => {
      const bigBody = "x".repeat(70000);
      const ctx = makeContext([
        { ".section": "0", status: "finished", code: "200", data: bigBody },
      ]);
      const result = await fetchUrlTool.handler(
        { routerId: "test-router", url: "http://example.com" },
        ctx,
      );
      const sc = result.structuredContent as Record<string, unknown>;
      expect((sc.body as string).length).toBeLessThanOrEqual(65537 + 15);
      expect(sc.body as string).toContain("[TRUNCATED]");
      expect(sc.bodyLength).toBe(70000);
      expect(sc.truncated).toBe(true);
      expect(result.content).toContain("body_length=70000 (truncated to 65536)");
    });

    // Some clients hand the model only the text content, so the body must be there too.
    it("puts the response body in the text content", async () => {
      const body = '{"status":"ok","uptime":42}';
      const ctx = makeContext([{ ".section": "1", status: "finished", code: "200", data: body }]);
      const result = await fetchUrlTool.handler(
        { routerId: "test-router", url: "http://example.com/status" },
        ctx,
      );
      expect(result.content).toContain("status=200 body_length=27");
      expect(result.content).toContain(`\n\n${body}`);
      const sc = result.structuredContent as Record<string, unknown>;
      expect(sc.bodyLength).toBe(27);
      expect(sc.truncated).toBe(false);
    });

    it("says the body is empty rather than leaving the text blank", async () => {
      const ctx = makeContext([{ ".section": "1", status: "finished", code: "204" }]);
      const result = await fetchUrlTool.handler(
        { routerId: "test-router", url: "http://example.com" },
        ctx,
      );
      expect(result.content).toContain("(empty body)");
    });
  });

  describe("list_connections", () => {
    it("returns all connections without filter", async () => {
      const ctx = makeContext({}, [
        CONN1,
        {
          ".id": "*2",
          "src-address": "10.0.0.2:9000",
          "dst-address": "1.1.1.1:80",
          protocol: "tcp",
        },
      ]);
      const result = await listConnectionsTool.handler({ routerId: "test-router" }, ctx);
      expect(
        ((result.structuredContent as Record<string, unknown>).connections as unknown[]).length,
      ).toBe(2);
    });

    it("filters by protocol", async () => {
      const ctx = makeContext({}, [
        CONN1,
        {
          ".id": "*2",
          "src-address": "10.0.0.2:9000",
          "dst-address": "1.1.1.1:53",
          protocol: "udp",
        },
      ]);
      const result = await listConnectionsTool.handler(
        { routerId: "test-router", protocol: "tcp" },
        ctx,
      );
      expect(
        ((result.structuredContent as Record<string, unknown>).connections as unknown[]).length,
      ).toBe(1);
    });

    it("filters by srcAddress substring", async () => {
      const ctx = makeContext({}, [
        CONN1,
        {
          ".id": "*2",
          "src-address": "192.168.1.5:8080",
          "dst-address": "1.1.1.1:80",
          protocol: "tcp",
        },
      ]);
      const result = await listConnectionsTool.handler(
        { routerId: "test-router", srcAddress: "192.168" },
        ctx,
      );
      expect(
        ((result.structuredContent as Record<string, unknown>).connections as unknown[]).length,
      ).toBe(1);
    });
  });
});
