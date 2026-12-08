import { describe, it, expect, vi } from "vitest";
import {
  computeRestorePlan,
  applyRestorePlan,
} from "../../../../src/domain/snapshot/diff-engine.js";
import type { RouterOSRestClient } from "../../../../src/adapter/rest-client.js";
import type { RouterOSRecord } from "../../../../src/types.js";

const ROUTE_A: RouterOSRecord = {
  ".id": "*1",
  "dst-address": "10.0.0.0/8",
  gateway: "192.168.1.1",
  "routing-table": "main",
  distance: "1",
};
const ROUTE_B: RouterOSRecord = {
  ".id": "*2",
  "dst-address": "172.16.0.0/12",
  gateway: "192.168.1.1",
  "routing-table": "main",
  distance: "1",
};

describe("computeRestorePlan", () => {
  it("identifies records to create (in before, not in current)", () => {
    const plan = computeRestorePlan("ip/route", [ROUTE_A], []);
    expect(plan.toCreate).toHaveLength(1);
    expect(plan.toCreate[0]["dst-address"]).toBe("10.0.0.0/8");
    expect(plan.toRemove).toHaveLength(0);
    expect(plan.toUpdate).toHaveLength(0);
  });

  it("identifies records to remove (in current, not in before)", () => {
    const plan = computeRestorePlan("ip/route", [], [ROUTE_B]);
    expect(plan.toRemove).toEqual(["*2"]);
    expect(plan.toCreate).toHaveLength(0);
  });

  it("identifies records to update (same key, different values)", () => {
    const changed: RouterOSRecord = { ...ROUTE_A, distance: "10" };
    const plan = computeRestorePlan("ip/route", [ROUTE_A], [changed]);
    expect(plan.toUpdate).toHaveLength(1);
    expect(plan.toUpdate[0].currentId).toBe("*1");
    expect(plan.toUpdate[0].data["distance"]).toBe("1");
  });

  it("no-op when before and current are identical", () => {
    const plan = computeRestorePlan("ip/route", [ROUTE_A], [ROUTE_A]);
    expect(plan.toCreate).toHaveLength(0);
    expect(plan.toRemove).toHaveLength(0);
    expect(plan.toUpdate).toHaveLength(0);
  });

  it("falls back to full-record key for unknown paths", () => {
    const rec: RouterOSRecord = { ".id": "*1", name: "foo", value: "bar" };
    const plan = computeRestorePlan("some/unknown/path", [rec], []);
    expect(plan.toCreate).toHaveLength(1);
  });

  it("treats a changed property on a keyed certificate as an update, not delete+create", () => {
    const before: RouterOSRecord = { ".id": "*1", name: "my-ca", trusted: "yes" };
    const current: RouterOSRecord = { ".id": "*9", name: "my-ca", trusted: "no" };
    const plan = computeRestorePlan("certificate", [before], [current]);
    expect(plan.toUpdate).toHaveLength(1);
    expect(plan.toCreate).toHaveLength(0);
    expect(plan.toRemove).toHaveLength(0);
  });

  it("treats a changed property on a keyed file as an update, not delete+create", () => {
    const before: RouterOSRecord = { ".id": "*1", name: "flash/script.rsc", size: "100" };
    const current: RouterOSRecord = { ".id": "*9", name: "flash/script.rsc", size: "200" };
    const plan = computeRestorePlan("file", [before], [current]);
    expect(plan.toUpdate).toHaveLength(1);
    expect(plan.toCreate).toHaveLength(0);
    expect(plan.toRemove).toHaveLength(0);
  });

  it("treats a changed property on a keyed interface/vrrp as an update, not delete+create", () => {
    const before: RouterOSRecord = { ".id": "*1", name: "vrrp1", priority: "100" };
    const current: RouterOSRecord = { ".id": "*9", name: "vrrp1", priority: "150" };
    const plan = computeRestorePlan("interface/vrrp", [before], [current]);
    expect(plan.toUpdate).toHaveLength(1);
    expect(plan.toCreate).toHaveLength(0);
    expect(plan.toRemove).toHaveLength(0);
  });

  it("treats a changed property on a keyed ip/dhcp-server as an update, not delete+create", () => {
    const before: RouterOSRecord = { ".id": "*1", name: "dhcp1", disabled: "false" };
    const current: RouterOSRecord = { ".id": "*9", name: "dhcp1", disabled: "true" };
    const plan = computeRestorePlan("ip/dhcp-server", [before], [current]);
    expect(plan.toUpdate).toHaveLength(1);
    expect(plan.toCreate).toHaveLength(0);
    expect(plan.toRemove).toHaveLength(0);
  });

  it("treats a changed property on a keyed ip/ipsec/peer as an update, not delete+create", () => {
    const before: RouterOSRecord = { ".id": "*1", name: "peer1", address: "10.0.0.1" };
    const current: RouterOSRecord = { ".id": "*9", name: "peer1", address: "10.0.0.2" };
    const plan = computeRestorePlan("ip/ipsec/peer", [before], [current]);
    expect(plan.toUpdate).toHaveLength(1);
    expect(plan.toCreate).toHaveLength(0);
    expect(plan.toRemove).toHaveLength(0);
  });

  it("treats a changed property on a keyed ip/pool as an update, not delete+create", () => {
    const before: RouterOSRecord = {
      ".id": "*1",
      name: "dhcp-pool",
      ranges: "192.168.1.10-192.168.1.100",
    };
    const current: RouterOSRecord = {
      ".id": "*9",
      name: "dhcp-pool",
      ranges: "192.168.1.10-192.168.1.200",
    };
    const plan = computeRestorePlan("ip/pool", [before], [current]);
    expect(plan.toUpdate).toHaveLength(1);
    expect(plan.toCreate).toHaveLength(0);
    expect(plan.toRemove).toHaveLength(0);
  });

  it("treats a changed property on a keyed queue/simple as an update, not delete+create", () => {
    const before: RouterOSRecord = { ".id": "*1", name: "client-limit", "max-limit": "10M/10M" };
    const current: RouterOSRecord = { ".id": "*9", name: "client-limit", "max-limit": "20M/20M" };
    const plan = computeRestorePlan("queue/simple", [before], [current]);
    expect(plan.toUpdate).toHaveLength(1);
    expect(plan.toCreate).toHaveLength(0);
    expect(plan.toRemove).toHaveLength(0);
  });

  it("treats a changed property on a keyed tool/netwatch as an update, not delete+create", () => {
    const before: RouterOSRecord = { ".id": "*1", host: "8.8.8.8", interval: "00:01:00" };
    const current: RouterOSRecord = { ".id": "*9", host: "8.8.8.8", interval: "00:05:00" };
    const plan = computeRestorePlan("tool/netwatch", [before], [current]);
    expect(plan.toUpdate).toHaveLength(1);
    expect(plan.toCreate).toHaveLength(0);
    expect(plan.toRemove).toHaveLength(0);
  });

  it("treats a changed property on a keyed user as an update, not delete+create", () => {
    const before: RouterOSRecord = { ".id": "*1", name: "admin2", group: "write" };
    const current: RouterOSRecord = { ".id": "*9", name: "admin2", group: "read" };
    const plan = computeRestorePlan("user", [before], [current]);
    expect(plan.toUpdate).toHaveLength(1);
    expect(plan.toCreate).toHaveLength(0);
    expect(plan.toRemove).toHaveLength(0);
  });

  describe("hardening", () => {
    it("ignores records that differ only in runtime fields (bytes/packets)", () => {
      const before: RouterOSRecord = {
        ".id": "*1",
        comment: "web",
        action: "accept",
        bytes: "10",
        packets: "1",
      };
      const current: RouterOSRecord = {
        ".id": "*1",
        comment: "web",
        action: "accept",
        bytes: "9999",
        packets: "42",
      };
      const plan = computeRestorePlan("ip/firewall/filter", [before], [current]);
      expect(plan.toCreate).toHaveLength(0);
      expect(plan.toRemove).toHaveLength(0);
      expect(plan.toUpdate).toHaveLength(0);
    });

    it("ignores dynamic records on both sides", () => {
      const before: RouterOSRecord = {
        ".id": "*1",
        "dst-address": "10.0.0.0/8",
        gateway: "1.1.1.1",
        "routing-table": "main",
        dynamic: true,
      };
      const current: RouterOSRecord = {
        ".id": "*2",
        "dst-address": "10.0.0.0/8",
        gateway: "1.1.1.1",
        "routing-table": "main",
        dynamic: true,
      };
      const plan = computeRestorePlan("ip/route", [before], [current]);
      expect(plan.toCreate).toHaveLength(0);
      expect(plan.toRemove).toHaveLength(0);
      expect(plan.toUpdate).toHaveLength(0);
    });

    it("does not drop uncommented firewall rules that collide on the semantic key", () => {
      // Two uncommented rules → both semantic key "" → must fall back to
      // signature diff instead of Map-collapsing to one.
      const ruleA: RouterOSRecord = {
        ".id": "*1",
        chain: "input",
        action: "accept",
        protocol: "tcp",
      };
      const ruleB: RouterOSRecord = {
        ".id": "*2",
        chain: "input",
        action: "drop",
        protocol: "udp",
      };
      const plan = computeRestorePlan("ip/firewall/filter", [ruleA, ruleB], [ruleA, ruleB]);
      expect(plan.toRemove).toHaveLength(0);
      expect(plan.toCreate).toHaveLength(0);
    });

    it("warns that order is not restored for order-sensitive paths", () => {
      const plan = computeRestorePlan("ip/firewall/filter", [], []);
      expect(plan.warnings.join(" ")).toMatch(/order/i);
    });

    it("never recreates deleted users; warns instead", () => {
      const before: RouterOSRecord = { ".id": "*1", name: "admin2", group: "full" };
      const plan = computeRestorePlan("user", [before], []);
      expect(plan.toCreate).toHaveLength(0);
      expect(plan.warnings.join(" ")).toMatch(/password/i);
    });
  });

  describe("set-menu singletons (no .id)", () => {
    const DNS_BEFORE: RouterOSRecord = {
      servers: "1.1.1.1",
      "allow-remote-requests": "true",
      "cache-size": "2048",
    };
    const DNS_CURRENT: RouterOSRecord = {
      servers: "8.8.8.8",
      "allow-remote-requests": "false",
      "cache-size": "2048",
    };

    it("restores a changed singleton via toSet, never create/remove/update", () => {
      const plan = computeRestorePlan("ip/dns", [DNS_BEFORE], [DNS_CURRENT]);

      expect(plan.toSet).toEqual({
        servers: "1.1.1.1",
        "allow-remote-requests": "true",
        "cache-size": "2048",
      });
      expect(plan.toCreate).toHaveLength(0);
      expect(plan.toRemove).toHaveLength(0);
      expect(plan.toUpdate).toHaveLength(0);
    });

    it("never emits an undefined id for a singleton", () => {
      const plan = computeRestorePlan("system/ntp/client", [DNS_BEFORE], [DNS_CURRENT]);

      expect(plan.toRemove).not.toContain(undefined);
      expect(plan.toUpdate.every((u) => u.currentId !== undefined)).toBe(true);
    });

    it("no-op when the singleton is unchanged", () => {
      const plan = computeRestorePlan("container/config", [DNS_BEFORE], [DNS_BEFORE]);

      expect(plan.toSet).toBeUndefined();
      expect(plan.toCreate).toHaveLength(0);
      expect(plan.toRemove).toHaveLength(0);
      expect(plan.toUpdate).toHaveLength(0);
    });

    it("warns rather than deleting when the snapshot predates the singleton", () => {
      const plan = computeRestorePlan("ip/dns", [], [DNS_CURRENT]);

      expect(plan.toRemove).toHaveLength(0);
      expect(plan.warnings.join(" ")).toMatch(/singleton/i);
    });

    it("still uses create/remove for .id-bearing records on an unkeyed path", () => {
      const a: RouterOSRecord = { ".id": "*1", foo: "a" };
      const b: RouterOSRecord = { ".id": "*1", foo: "b" };
      const plan = computeRestorePlan("some/unkeyed/path", [a], [b]);

      expect(plan.toSet).toBeUndefined();
      expect(plan.toCreate).toHaveLength(1);
      expect(plan.toRemove).toEqual(["*1"]);
    });
  });
});

describe("computeRestorePlan wire-value normalisation", () => {
  // Records reach the diff parsed or raw: true, "true" and "yes" are one value, and so
  // are 2048 and "2048". A difference in form alone must not produce a restore step.
  function expectNoOp(plan: ReturnType<typeof computeRestorePlan>): void {
    expect(plan.toSet).toBeUndefined();
    expect(plan.toCreate).toHaveLength(0);
    expect(plan.toRemove).toHaveLength(0);
    expect(plan.toUpdate).toHaveLength(0);
  }

  it("keyed path: yes equals a parsed true", () => {
    const before: RouterOSRecord = { ".id": "*1", name: "my-ca", trusted: "yes" };
    const current = { ".id": "*1", name: "my-ca", trusted: true } as unknown as RouterOSRecord;
    expectNoOp(computeRestorePlan("certificate", [before], [current]));
  });

  it("unkeyed path: no equals a parsed false and a numeric string equals a number", () => {
    const before: RouterOSRecord = { ".id": "*1", foo: "no", size: "100" };
    const current = { ".id": "*1", foo: false, size: 100 } as unknown as RouterOSRecord;
    expectNoOp(computeRestorePlan("some/unkeyed/path", [before], [current]));
  });

  it("singleton: true and yes are the same setting", () => {
    const before: RouterOSRecord = { "allow-remote-requests": "true", "cache-size": "2048" };
    const current = {
      "allow-remote-requests": "yes",
      "cache-size": 2048,
    } as unknown as RouterOSRecord;
    expectNoOp(computeRestorePlan("ip/dns", [before], [current]));
  });
});

// Fields RouterOS 7.23.2 reports on /ip/route but rejects on create ("unknown
// parameter inactive"), so rolling back a route removal failed.
describe("computeRestorePlan read-only route fields", () => {
  const removedRoute: RouterOSRecord = {
    ".id": "*80000009",
    disabled: false,
    distance: 1,
    "dst-address": "198.51.100.0/24",
    dynamic: false,
    gateway: "192.0.2.254",
    "immediate-gw": "",
    inactive: true,
    "routing-table": "main",
    scope: 30,
    static: true,
    "target-scope": 10,
  };

  it("re-creates a removed route without inactive, static or immediate-gw", () => {
    const plan = computeRestorePlan("ip/route", [removedRoute], []);
    expect(plan.toCreate).toHaveLength(1);
    expect(plan.toCreate[0]).not.toHaveProperty("inactive");
    expect(plan.toCreate[0]).not.toHaveProperty("static");
    expect(plan.toCreate[0]).not.toHaveProperty("immediate-gw");
    expect(plan.toCreate[0]).toMatchObject({ gateway: "192.0.2.254", distance: 1 });
  });

  it("does not count a route going active as a change to restore", () => {
    const now = { ...removedRoute, inactive: false, "immediate-gw": "192.0.2.254%ether1" };
    const plan = computeRestorePlan("ip/route", [removedRoute], [now]);
    expect(plan.toUpdate).toEqual([]);
    expect(plan.toCreate).toEqual([]);
    expect(plan.toRemove).toEqual([]);
  });
});

// RouterOS reports these fields but rejects them in a create or a set ("unknown
// parameter"), probed on RouterOS 7.23.2. Several are real settings on another path,
// so they are dropped per path.
describe("computeRestorePlan per-path read-only fields", () => {
  it("drops a WireGuard interface's public-key but keeps a peer's", () => {
    const iface = { ".id": "*1", name: "wg0", "listen-port": 13231, "public-key": "K=" };
    const peer = { ".id": "*2", interface: "wg0", "public-key": "K=", rx: 10, tx: 20 };
    const [ifaceCreate] = computeRestorePlan("interface/wireguard", [iface], []).toCreate;
    const [peerCreate] = computeRestorePlan("interface/wireguard/peers", [peer], []).toCreate;
    expect(ifaceCreate).not.toHaveProperty("public-key");
    expect(peerCreate).toMatchObject({ "public-key": "K=" });
    expect(peerCreate).not.toHaveProperty("rx");
  });

  it("drops a bridge's mac-address and l2mtu but keeps a DHCP lease's mac-address", () => {
    const bridge = {
      ".id": "*1",
      name: "br",
      "mac-address": "02:00:00:00:00:01",
      l2mtu: 65535,
      "actual-mtu": 1500,
    };
    const lease = {
      ".id": "*2",
      address: "10.0.0.5",
      "mac-address": "02:00:00:00:00:02",
      status: "waiting",
    };
    const [bridgeCreate] = computeRestorePlan("interface/bridge", [bridge], []).toCreate;
    const [leaseCreate] = computeRestorePlan("ip/dhcp-server/lease", [lease], []).toCreate;
    expect(Object.keys(bridgeCreate!)).toEqual([".id", "name"]);
    expect(leaseCreate).toMatchObject({ "mac-address": "02:00:00:00:00:02" });
    expect(leaseCreate).not.toHaveProperty("status");
  });

  // Option 82 matching on a static lease is configuration; only what the last
  // request carried (active-agent-*) is status.
  it("keeps a lease's Option 82 match fields and drops the observed ones", () => {
    const lease = {
      ".id": "*1",
      address: "10.0.0.5",
      "mac-address": "02:00:00:00:00:02",
      "agent-circuit-id": "0102",
      "agent-remote-id": "0A0B",
      "active-agent-circuit-id": "0102",
      "active-agent-remote-id": "0A0B",
    };
    const [created] = computeRestorePlan("ip/dhcp-server/lease", [lease], []).toCreate;
    expect(created).toMatchObject({ "agent-circuit-id": "0102", "agent-remote-id": "0A0B" });
    expect(created).not.toHaveProperty("active-agent-circuit-id");
    expect(created).not.toHaveProperty("active-agent-remote-id");
  });

  it("does not restore a scheduler's run bookkeeping, nor count it as a change", () => {
    const job = {
      ".id": "*1",
      name: "nightly",
      interval: "1d",
      "run-count": 3,
      "next-run": "x",
      owner: "admin",
    };
    const later = { ...job, "run-count": 4, "next-run": "y" };
    expect(computeRestorePlan("system/scheduler", [job], [later]).toUpdate).toEqual([]);
    const [created] = computeRestorePlan("system/scheduler", [job], []).toCreate;
    expect(Object.keys(created!)).toEqual([".id", "name", "interval"]);
  });

  it("writes a singleton back without its read-only fields", () => {
    const clock = { "time-zone-name": "UTC", "gmt-offset": "+00:00", "dst-active": false };
    const plan = computeRestorePlan(
      "system/clock",
      [clock],
      [{ ...clock, "time-zone-name": "Europe/Berlin" }],
    );
    expect(plan.toSet).toEqual({ "time-zone-name": "UTC" });
  });
});

// Restoring a record by remove and create gives it a new .id, and everything that
// referenced it (an IP address on a VLAN, a bridge port, a logging rule) is left
// pointing at the old one. Named records are matched by name and updated in place.
describe("computeRestorePlan updates named records in place", () => {
  it.each([
    ["interface/vlan", { name: "vlan10", interface: "br", "vlan-id": 10 }],
    ["interface/wireguard", { name: "wg0", "listen-port": 13231 }],
    ["system/logging/action", { name: "remote", target: "remote" }],
    ["ppp/profile", { name: "vpn" }],
    ["user/group", { name: "ops", policy: "read" }],
    ["ip/dhcp-client", { interface: "ether1", "add-default-route": "yes" }],
    ["interface/bridge/vlan", { bridge: "br", "vlan-ids": "10" }],
  ])("%s", (path, fields) => {
    const before = { ".id": "*1", ...fields, comment: "before" };
    const plan = computeRestorePlan(path, [before], [{ ...before, comment: "after" }]);
    expect(plan.toRemove).toEqual([]);
    expect(plan.toCreate).toEqual([]);
    expect(plan.toUpdate).toEqual([{ currentId: "*1", data: { ...fields, comment: "before" } }]);
  });
});

// RouterOS leaves an empty field out of a list record. A field set after the
// snapshot is absent from the snapshot record, and writing that record back would
// leave it set; restore writes it empty instead.
describe("computeRestorePlan clears fields set after the snapshot", () => {
  const script = { ".id": "*1", name: "backup", source: ":log info x" };

  it("writes an empty value for a field the snapshot record lacks", () => {
    const plan = computeRestorePlan("system/script", [script], [{ ...script, comment: "added" }]);
    expect(plan.toUpdate).toEqual([
      { currentId: "*1", data: { name: "backup", source: ":log info x", comment: "" } },
    ]);
  });

  it("treats an empty field and a missing one as the same", () => {
    const plan = computeRestorePlan("system/script", [script], [{ ...script, comment: "" }]);
    expect(plan.toUpdate).toEqual([]);
  });

  it("does not clear runtime or read-only fields", () => {
    const current = { ...script, comment: "added", "run-count": 4, "last-started": "x" };
    const [update] = computeRestorePlan("system/script", [script], [current]).toUpdate;
    expect(update!.data).toEqual({ name: "backup", source: ":log info x", comment: "" });
  });

  it("clears a singleton field the snapshot lacks", () => {
    const plan = computeRestorePlan(
      "snmp",
      [{ enabled: false }],
      [{ enabled: false, contact: "x" }],
    );
    expect(plan.toSet).toEqual({ enabled: "false", contact: "" });
  });
});

describe("applyRestorePlan", () => {
  it("calls create for toCreate records (strips .id)", async () => {
    const client = {
      create: vi.fn().mockResolvedValue({ ".id": "*99" }),
      remove: vi.fn(),
      update: vi.fn(),
    } as unknown as RouterOSRestClient;
    const plan = {
      path: "ip/route",
      toCreate: [ROUTE_A],
      toRemove: [],
      toUpdate: [],
      warnings: [],
    };
    await applyRestorePlan(plan, client);
    expect(client.create).toHaveBeenCalledWith("ip/route", {
      "dst-address": "10.0.0.0/8",
      gateway: "192.168.1.1",
      "routing-table": "main",
      distance: "1",
    });
  });

  it("calls remove for toRemove ids", async () => {
    const client = {
      create: vi.fn(),
      remove: vi.fn().mockResolvedValue(undefined),
      update: vi.fn(),
    } as unknown as RouterOSRestClient;
    const plan = { path: "ip/route", toCreate: [], toRemove: ["*2"], toUpdate: [], warnings: [] };
    await applyRestorePlan(plan, client);
    expect(client.remove).toHaveBeenCalledWith("ip/route", "*2");
  });

  it("calls update for toUpdate entries", async () => {
    const client = {
      create: vi.fn(),
      remove: vi.fn(),
      update: vi.fn().mockResolvedValue(undefined),
    } as unknown as RouterOSRestClient;
    const plan = {
      path: "ip/route",
      toCreate: [],
      toRemove: [],
      toUpdate: [{ currentId: "*1", data: { distance: "1" } }],
      warnings: [],
    };
    await applyRestorePlan(plan, client);
    expect(client.update).toHaveBeenCalledWith("ip/route", "*1", { distance: "1" });
  });

  it("writes a singleton through the /set command endpoint", async () => {
    const client = {
      create: vi.fn(),
      remove: vi.fn(),
      update: vi.fn(),
      execute: vi.fn().mockResolvedValue(undefined),
    } as unknown as RouterOSRestClient;
    const plan = {
      path: "ip/dns",
      toCreate: [],
      toRemove: [],
      toUpdate: [],
      toSet: { servers: "1.1.1.1" },
      warnings: [],
    };
    await applyRestorePlan(plan, client);

    expect(client.execute).toHaveBeenCalledWith("ip/dns/set", { servers: "1.1.1.1" });
    expect(client.update).not.toHaveBeenCalled();
    expect(client.create).not.toHaveBeenCalled();
    expect(client.remove).not.toHaveBeenCalled();
  });
});
