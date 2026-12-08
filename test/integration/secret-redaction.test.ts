import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createHarness, liveResource, runTool } from "./helpers/harness.js";
import { formatToolResult } from "../../src/mcp/response-formatter.js";

// RouterOS sends these passwords back in plain text over REST; this pins that the
// response a client receives never carries them, whatever the tool echoes.
const harness = createHarness();
const PPPOE_PASSWORD = "itest-pppoe-secret-7Qw";
const OVPN_PASSWORD = "itest-ovpn-secret-3Zk";

const pppoe = liveResource(harness.context, "interface/pppoe-client", { name: "itest-pppoe" });
const ovpn = liveResource(harness.context, "interface/ovpn-client", { name: "itest-ovpn" });

async function cleanup(): Promise<void> {
  await pppoe.removeLeftover();
  await ovpn.removeLeftover();
}

beforeAll(cleanup);
afterAll(async () => {
  await cleanup();
  harness.close();
});

describe("secret redaction against a live router", () => {
  it("RouterOS returns the PPPoE password in plain text (the reason redaction exists)", async () => {
    await runTool(harness.context, "manage_pppoe_client", {
      routerId: "itest",
      action: "add",
      name: "itest-pppoe",
      interface: "ether1",
      user: "itest",
      password: PPPOE_PASSWORD,
      dryRun: false,
    });
    const raw = await pppoe.find();
    expect(raw?.password).toBe(PPPOE_PASSWORD);
  });

  it("list_pppoe_clients and manage_pppoe_client responses carry no PPPoE password", async () => {
    const listed = formatToolResult(
      await runTool(harness.context, "list_pppoe_clients", { routerId: "itest" }),
    );
    expect(JSON.stringify(listed)).not.toContain(PPPOE_PASSWORD);

    const again = formatToolResult(
      await runTool(harness.context, "manage_pppoe_client", {
        routerId: "itest",
        action: "add",
        name: "itest-pppoe",
        interface: "ether1",
        user: "itest",
        dryRun: false,
      }),
    );
    expect(again.structuredContent?.action).toBe("already_exists");
    expect(JSON.stringify(again)).not.toContain(PPPOE_PASSWORD);
  });

  it("list_ovpn_clients and manage_ovpn_client responses carry no OpenVPN password", async () => {
    const created = formatToolResult(
      await runTool(harness.context, "manage_ovpn_client", {
        routerId: "itest",
        action: "add",
        name: "itest-ovpn",
        connectTo: "192.0.2.9",
        user: "itest",
        password: OVPN_PASSWORD,
        dryRun: false,
      }),
    );
    expect(JSON.stringify(created)).not.toContain(OVPN_PASSWORD);

    const listed = formatToolResult(
      await runTool(harness.context, "list_ovpn_clients", { routerId: "itest" }),
    );
    expect(JSON.stringify(listed)).not.toContain(OVPN_PASSWORD);
  });
});
