import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createHarness, liveResource, runTool, ITEST_ROUTER_ID } from "./helpers/harness.js";

// RouterOS reports inactive, static and immediate-gw on /ip/route but rejects them
// on create, so rolling back a route removal used to fail with "unknown parameter".
const harness = createHarness();
const DST = "198.51.100.0/24";
const GATEWAY = "192.0.2.254";
const route = liveResource(harness.context, "ip/route", { "dst-address": DST });

beforeAll(route.removeLeftover);
afterAll(async () => {
  await route.removeLeftover();
  harness.close();
});

describe("rollback_change re-creates a removed route", () => {
  it("restores the route a journaled remove deleted", async () => {
    await runTool(harness.context, "manage_route", {
      action: "add",
      dstAddress: DST,
      gateway: GATEWAY,
    });
    const removed = await runTool(harness.context, "apply_plan", {
      routerId: ITEST_ROUTER_ID,
      steps: [
        { tool: "manage_route", params: { action: "remove", dstAddress: DST, gateway: GATEWAY } },
      ],
    });
    expect(await route.find()).toBeUndefined();
    const [step] = removed.structuredContent.steps as {
      journalId: string;
      rollbackable: boolean;
    }[];
    expect(step.rollbackable).toBe(true);

    await runTool(harness.context, "rollback_change", {
      routerId: ITEST_ROUTER_ID,
      journalId: step.journalId,
    });

    const restored = await route.find();
    expect(restored?.gateway).toBe(GATEWAY);
  });
});
