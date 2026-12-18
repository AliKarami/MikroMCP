# Changelog

All notable changes to MikroMCP are documented here.  
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).  
Versioning follows [Semantic Versioning](https://semver.org/).

Each release section covers changes **since the previous release only**.

---

## [Unreleased]

## [1.21.2] - 2026-12-18

SwOS firmware upgrades take effect: `upgrade_swos_firmware` reboots the switch after the upload and confirms the new version ([#200](https://github.com/AliKarami/MikroMCP/issues/200)).

### Fixed
- `upgrade_swos_firmware` reboots the switch after the upload, as the web UI does. It used to stop after the upload and report `upgraded` while the switch kept running the old version. It now waits for the switch and reports `upgraded` only when the new version runs, otherwise `sent_unconfirmed` ([#200](https://github.com/AliKarami/MikroMCP/issues/200)).
- `restore_swos_backup` requests the reboot that follows a restore in the web UI; it used to assume that the switch restarts by itself ([#200](https://github.com/AliKarami/MikroMCP/issues/200)).

## [1.21.1] - 2026-12-14

SwOS fixes from testing on CRS312, CRS305, CSS326 and CSS318 switches. Undoing an `apply_swos_config` no longer rewrites endpoints the apply did not touch, and the switch status shows SFP temperatures and all four fans correctly ([#195](https://github.com/AliKarami/MikroMCP/issues/195)).

### Changed
- `apply_swos_config` previews management changes (address, allow-from) in a dry run without `includeManagement`, with a warning that a real apply needs it, as `write_swos_blob` already did. The real apply is still refused without the flag ([#195](https://github.com/AliKarami/MikroMCP/issues/195)).

### Fixed
- `rollback_change` of an `apply_swos_config` restores only the endpoints that apply wrote. It used to re-post all six, so undoing a LAG change also rewrote the port and system settings and undid any change made to them since. Journal entries from earlier versions do not record what was written and still restore every snapshotted endpoint ([#195](https://github.com/AliKarami/MikroMCP/issues/195)).
- The `apply_swos_config` warning for a link aggregation change says the port may stop forwarding, not that it does ([#195](https://github.com/AliKarami/MikroMCP/issues/195)).
- `get_swos_status` no longer reports an SFP module without temperature data as `4294901632°C` on full SwOS. The switch sends the value as 32 bits and it was decoded as 16; a missing reading (-128) is now left out of the summary on SwOS and SwOS Lite ([#195](https://github.com/AliKarami/MikroMCP/issues/195)).
- `get_swos_status` lists all four fans of switches that have them, such as the CRS312-4C+8XG; only the first two were shown ([#195](https://github.com/AliKarami/MikroMCP/issues/195)).
- Docs: the Windows DPAPI `passwordCommand` recipe works when the server is started from PowerShell 7, and a missing password file is now an error instead of an empty password. The Configuration page also says when the SecretManagement recipe cannot find `Get-Secret` ([#192](https://github.com/AliKarami/MikroMCP/issues/192)).

## [1.21.0] - 2026-12-10

Device passwords no longer have to sit in a plain-text `.env`. With `credentials.source: command`, MikroMCP runs a command you choose and uses what it prints, so a password can stay in the Windows DPAPI or SecretManagement store, the macOS Keychain, libsecret, or a password manager ([#192](https://github.com/AliKarami/MikroMCP/issues/192)). Existing `source: env` configurations are unchanged.

### Added
- `credentials.source: command` keeps a device's password out of `.env`. The server runs `passwordCommand` (a program and its arguments, no shell, stdin closed, 30-second limit) and uses what it prints, so the password can stay in the Windows DPAPI or SecretManagement store, the macOS Keychain, libsecret, or a password manager CLI. The user name goes in `routers.yaml` as `credentials.username`. The result is kept in memory and the command runs again after an authentication failure, including one that `bulk_read`, `bulk_execute`, `apply_plan` or `check_router_health` reports instead of throwing, so a password rotated in the store takes effect on the next call. The command's output never appears in an error or a log. `mikromcp device add` offers it as *Printed by a command*, `device list` shows it, and `set_swos_password` tells you to update the store instead of a `_PASS` variable. [Configuration](docs/wiki/Configuration.md#password-from-a-command-os-credential-store) has a recipe for each store ([#192](https://github.com/AliKarami/MikroMCP/issues/192)).

## [1.20.0] - 2026-12-09

Two themes. Clients that show the model only a tool's text result (Claude Desktop, Claude Code) now see what used to be only in `structuredContent`: `fetch_url`'s body, every dry run's changes, `bulk_execute` and `apply_plan` per-router and per-step results with their journal IDs, rule IDs, script source, and more ([#175](https://github.com/AliKarami/MikroMCP/issues/175), [#178](https://github.com/AliKarami/MikroMCP/issues/178)). And `rollback_change` works: it failed on most paths it snapshots, because RouterOS rejects read-only fields the snapshots kept. Every snapshotted path is now covered by a live-router round-trip test.

**Upgrading from 1.19.** `get_system_status` returns `sections.health` as a list of sensors instead of one object; a client that reads it from `structuredContent` needs the new shape. Snapshots taken by earlier versions restore correctly.

### Changed
- `get_system_status` returns `sections.health` as a list with one entry per sensor (`[{ name, value, type }, ...]`) instead of a single object. Clients that read `sections.health` from the structured output need to read a list.

### Fixed
- `get_system_status` reports every health sensor. RouterOS 7 lists `/system/health` as one row per sensor, and only the first was kept, so CPU temperature and supply voltage were missing on routers such as the RB5009, where the first row is PoE consumption. The text summary now prints one line per sensor, such as `cpu-temperature: 31 C`, and `No sensors reported` on a router without any (a CHR) ([#173](https://github.com/AliKarami/MikroMCP/issues/173)).
- `fetch_url` puts the response body in the text result, not only in `structuredContent`. Clients that give the model only the text (Claude Desktop, Claude Code) saw just `status=200 body_length=618` and never the body. `body_length` now reports the real size of a body over 64 KB instead of the truncated length plus the marker, and the structured result gains `bodyLength` and `truncated` ([#175](https://github.com/AliKarami/MikroMCP/issues/175)).
- `bulk_execute` and `bulk_read` put each router's own result in the text, along with its error and, for a write with a snapshot, its journal ID (now also `journalId` on each structured result). Before, the text gave only the succeeded/failed counts, so a client that shows the model only the text (Claude Desktop, Claude Code) never saw what `bulk_read` read ([#178](https://github.com/AliKarami/MikroMCP/issues/178)).
- `apply_plan` lists each step's result and journal ID in the text, or says that the step took no snapshot and cannot be rolled back. This also covers the steps that completed before a failure, whose error code is now in the text too. Each step in the structured result gains `rollbackable` ([#178](https://github.com/AliKarami/MikroMCP/issues/178)).
- `rollback_change` lists its plan in the text, for a dry run and for a real rollback: what each path would create, remove (with the record) and update (with each changed field, current → restored). Before, the text gave only an operation count ([#178](https://github.com/AliKarami/MikroMCP/issues/178)).
- `list_firewall_rules` and `list_mangle_rules` print each rule's `.id` in the text, which moving a rule with `manage_firewall_rule` / `manage_mangle_rule` needs. A client that shows the model only the text could not move a rule. `list_firewall_rules` also prints `src-port` and the address-list matches. `list_mangle_rules` now prints the match fields (addresses, address lists, ports, protocol, interfaces and interface lists, connection state, connection/packet/routing marks), `new-dscp` and `new-mss`; before, it printed only the chain, action and new marks. Adding a firewall or mangle rule gives the new rule's id in the text ([#178](https://github.com/AliKarami/MikroMCP/issues/178)).
- `get_snmp_settings`, `get_ntp_settings` and `get_ovpn_server` print every setting in the text, one per line; before, they printed only `enabled` (and, for the OpenVPN server, the port and protocol). `get_upgrade_status` adds the update channel and the RouterBOARD firmware versions, with whether a firmware upgrade is available. `check_router_health` adds the version, uptime, CPU load and memory its description promised ([#178](https://github.com/AliKarami/MikroMCP/issues/178)).
- `get_upgrade_status` no longer fails on a CHR or other x86 install. Those have no `/system/routerboard`, RouterOS answered 400, and the whole call failed; it now reports the package status without RouterBOARD details.
- `get_system_status` lists the sections that failed to load (such as `routerboard` on a CHR) in the text, where before it printed an empty header. It also prints a CPU load of `0%`, which it used to drop.
- Every write tool's dry run lists its changes in the text, one `property: before → after` line under `Changes:`, wherever the tool returns a diff. Before, about 95 dry runs (PPPoE, OpenVPN, NTP, DNS, bridge, scheduler, scripts, firewall, and more) gave the diff only in `structuredContent`, so a client that shows the model only the text could not show the user what would change. This is done once, for single calls, `plan_changes` step previews and `bulk_execute` router results, so a new tool gets it too ([#178](https://github.com/AliKarami/MikroMCP/issues/178)).
- `plan_changes` names a step that would fail once; it used to print `Step 1 (tool): Step 1 (tool): would fail — …`.
- More fields that list and diagnostic tools returned only in `structuredContent` now appear in the text ([#178](https://github.com/AliKarami/MikroMCP/issues/178)):
  - `list_scripts`: each script's source, the first 500 characters of each, or all of it when you pass `name`. No other tool reads a script's body.
  - `list_wireguard_interfaces`: the interface public key. `list_wireguard_peers`: `last-handshake`, `rx` and `tx`.
  - `list_interfaces`: the MAC address, and with `includeCounters: true` the byte, packet, drop and error counters that were asked for.
  - `list_wifi_interfaces`: the SSID, mode, band, channel and frequency (`configuration.*`/`channel.*` on RouterOS 7 WiFi, the bare names on `wireless`), and `running`.
  - `torch`: the 20 busiest flows, where it used to print the first 10 in capture order with no word about the rest; it now says how many more there are.
  - `ping`: min and max RTT. `bandwidth_test`: lost packets. `list_journal`: each entry's parameters (capped at 120 characters).
  - `get_swos_endpoint` no longer tells a text-only client to look in `structuredContent` when it cuts the text.
- `rollback_change` can restore a removed route. RouterOS reports `inactive`, `static` and `immediate-gw` on `/ip/route` but rejects them on create, and the snapshot kept them, so the rollback failed with `unknown parameter`. They are now treated as runtime state: never written back, and a route only going active is no longer counted as a change to restore. Snapshots taken before this fix are restored correctly too.
- `rollback_change` works on most paths it used to fail on. RouterOS reports fields on 22 of the menus MikroMCP snapshots that it rejects in a create or set (`public-key` on a WireGuard interface, `run-count` on a script, `actual-interface` on an address, the counters on a simple queue, `gmt-offset` on the clock, and more), and a snapshot kept them, so the rollback failed with `unknown parameter`. Each path now drops its own read-only fields: several are real settings elsewhere, such as a WireGuard peer's `public-key` or a DHCP lease's `mac-address`. Snapshots taken before this fix restore correctly too.
- `rollback_change` updates an edited VLAN, WireGuard interface, PPP profile, logging action, user group, DHCP client or bridge VLAN in place. It used to remove and re-create it, which gave it a new ID and left the IP addresses, bridge ports and rules that referenced it detached.
- Values with a leading zero, such as a DHCP lease's Option 82 `agent-circuit-id` (`0102`), are no longer read as numbers. The parser turned `0102` into `102`, which changed the value a tool reported, compared and wrote back.
- A confirmation for a DHCP lease write is invalidated when the lease's Option 82 match (`agent-circuit-id`, `agent-remote-id`) changes after `plan_changes`. The state fingerprint treated these settings as status and ignored them; it now ignores only the `active-agent-*` values the last request carried.
- `rollback_change` clears a field that was empty when the snapshot was taken and set afterwards, such as a comment added to a record that had none, or a route's `pref-src`. RouterOS leaves empty fields out of a read, so the snapshot record had no such field, and writing it back left the new value in place while the rollback reported success. The rollback plan shows these fields as `→ (unset)`. ([#188](https://github.com/AliKarami/MikroMCP/issues/188))

## [1.19.0] - 2026-12-04

Adding a router or switch no longer means editing YAML. `mikromcp device add` asks the questions for a RouterOS router or a SwOS switch, tests the connection, and writes `routers.yaml` and `.env`; `device list` and `device remove` manage what is there. Requested in [#170](https://github.com/AliKarami/MikroMCP/issues/170) by [@Laznology](https://github.com/Laznology). This release also fixes `mikromcp init` wiping an existing `.env` when run a second time.

**Upgrading from 1.18.** `mikromcp init` asks whether to use HTTPS before it asks for the port, and suggests 443 for HTTPS instead of 80. Scripts that drive its prompts need the new order. The server itself is unchanged.

### Added
- `mikromcp device add`, `device list` and `device remove` manage the RouterOS routers and SwOS switches in `routers.yaml` without editing it by hand or running the whole setup wizard again. `device add` asks for the device type (or takes `--type routeros|swos`), then only the questions that type needs: TLS, certificate pinning and RouterOS version for a router; none of them, port 80 and an allowed empty factory password for a switch. It offers a connection test (REST `system/resource`, or SwOS `sys.b`), validates the result with the server's own schema before writing, keeps the comments and formatting in `routers.yaml`, and adds the credentials to `~/.mikromcp/.env` next to the existing ones. A credential prefix another device already uses can share its credentials, and an existing id is replaced only after confirmation. `device list` shows each device's type, address, tags, the default, and whether its credentials are set. `device remove` also offers to remove credentials no other device uses, and clears `MIKROMCP_DEFAULT_ROUTER` when it named the removed device ([#170](https://github.com/AliKarami/MikroMCP/issues/170)).
- `mikromcp init` sets up a SwOS switch as well as a RouterOS router, and offers the same connection test before writing anything. It now asks whether to use HTTPS first, then suggests port 443 or 80 to match, and the password is no longer echoed as you type it.

### Fixed
- Running `mikromcp init` again with an existing `~/.mikromcp/.env` no longer replaces the file. Before, it deleted the credentials of every device added earlier, any setting you had changed, and generated a new `MIKROMCP_CONFIRMATION_SECRET`. The file is now merged: init sets the new device's credentials, the transport and (if chosen) the default router, and leaves everything else alone. `.env` is created owner-only (`0600`), and a password with spaces, `#` or quotes is quoted so dotenv reads it back intact.

## [1.18.0] - 2026-11-22

IPv6, the IPv4 and IPv6 raw and firewall tables, rule reordering, and bridge VLAN filtering close the largest gaps in RouterOS coverage (133 → 140 tools). MikroMCP can now run from three environment variables without a `routers.yaml`, reload `routers.yaml` and `identities.yaml` without a restart, and register a read-only or per-area tool catalogue that fits small context windows. The HTTP transport checks `Host`, `Origin` and client IP before authentication. `reload_config` and the SwOS read-back after a management-address change come from [@f0086](https://github.com/f0086).

**Upgrading from 1.17.** HTTP: An HTTP server bound to a loopback address (the default `127.0.0.1`) now answers only the `Host` names `localhost`, `127.0.0.1` and `[::1]`, and refuses browser requests from other origins. A client that reaches a loopback-bound server under another name (an SSH tunnel with a custom host alias, for example) needs that name in `MIKROMCP_HTTP_ALLOWED_HOSTS`. Servers bound elsewhere behave as before unless the new lists are set. Tools: `manage_firewall_rule` without `chain` or `ruleAction` (and `manage_mangle_rule` without `comment`) now fails with `PARAM_REQUIRED` rather than a schema error, and `manage_firewall_rule` snapshots and binds confirmation tokens only to the table and family it touches. `manage_bridge` create on an existing bridge whose `vlan-filtering` differs from a passed `vlanFiltering` returns `CONFLICT`, and `manage_bridge_port` add of an existing port with different PVID or frame settings does the same. Over stdio, the `MIKROMCP_STDIO_IDENTITY` identity is looked up on every call, so a removed identity fails calls with `STDIO_IDENTITY_NOT_FOUND`.

### Added
- `MIKROMCP_READ_ONLY=true` registers only read-only tools, so no client of that server can call a write tool, and `tools/list` drops from about 150 KB to about 55 KB of JSON. `MIKROMCP_TOOLSETS` (e.g. `firewall,dhcp`) registers only the named toolsets plus `list_routers` and `check_router_health`. A single toolset is around 13 KB, small enough for local models with short context windows. An unknown toolset name stops the server at startup with the valid names. The server instructions say when the catalogue is reduced. Toolset names are on the Configuration page.
- In HTTP mode, `tools/list` leaves out the tools a caller's identity may not call under its `allowedToolPatterns`. Calls to hidden tools are still refused by the executor, as before.
- MikroMCP runs without a `routers.yaml`. With one router, set `MIKROMCP_ROUTER_HOST`, `MIKROMCP_ROUTER_USER` and `MIKROMCP_ROUTER_PASS` in the MCP client's `env` block and run `npx -y mikromcp`: the server builds a router with id `default` (or `MIKROMCP_ROUTER_ID`), HTTPS on port 443 with the certificate verified, and RouterOS 7. Optional `MIKROMCP_ROUTER_PORT`, `MIKROMCP_ROUTER_TLS` (`false` for plain HTTP, port 80), `MIKROMCP_ROUTER_TLS_FINGERPRINT`, `MIKROMCP_ROUTER_TLS_INSECURE`, `MIKROMCP_ROUTER_ROS_VERSION` and `MIKROMCP_ROUTER_TAGS` change the rest. `MIKROMCP_ROUTERS` takes a whole registry inline as YAML or JSON in the `routers.yaml` shape, validated the same way. Routers come from one source, in this order: `MIKROMCP_ROUTERS`, then the config file, then the `MIKROMCP_ROUTER_*` variables. If a lower source is also set, the server logs a warning that names it, and `mikromcp doctor` reports which source it used. A bad value fails at startup with an error that names the variable and never shows its value.
- `manage_firewall_rule` and `manage_mangle_rule` take `action: "move"` with `ruleId` (a rule `.id`) and `destination` (the `.id` of the rule to place it before, or `end`), so a rule can be reordered without `run_command`. It runs RouterOS `move`, returns `no_change` when the first static rule after it is already `destination` (or, for `end`, none follows), refuses dynamic rules as the rule or the destination (`DYNAMIC_RULE_NOT_MOVABLE`), and reports the old and new `position`, also on a dry run. A real firewall move is guarded by the auto-revert job like every other firewall write: its new `move-back` revert moves the rule back before the static rule that followed it, or to the end if it was last.
- IPv6 core: four tools. `list_ipv6_addresses` and `manage_ipv6_address` (`/ipv6/address`) list and add, update or remove static IPv6 addresses, including EUI-64 addresses (`eui64: true`, `address` is the prefix) and addresses built from a DHCPv6 prefix-delegation pool (`fromPool`, `address` is the suffix such as `::1/64`), with `advertise` and `noDad`. Writes are idempotent by address and interface, compared in canonical form, so `2001:DB8:0::1/64` and `2001:db8::1/64` are the same address; an EUI-64 address is matched by its prefix and a pool address by its suffix, and an address read back from the list can be updated or removed as printed. Dynamic (link-local, SLAAC, DHCPv6) addresses are refused with `IPV6_ADDRESS_DYNAMIC`. `list_ipv6_neighbors` (`/ipv6/neighbor`) and `list_dhcpv6_clients` (`/ipv6/dhcp-client`, including the delegated prefix and the pool it fills) are read-only. `rollback_change` matches `/ipv6/address` and `/ipv6/route` records by address and interface, and by destination, gateway and table.
- `list_bridge_vlans` tool — lists the bridge VLAN table (`/interface/bridge/vlan`): bridge, `vlan-ids`, configured `tagged`/`untagged` ports, the `current-tagged`/`current-untagged` ports RouterOS applies, and whether an entry is dynamic. Filters by bridge and by a VLAN id, matched inside ranges and lists.
- `manage_bridge_vlan` tool — adds, updates or removes a bridge VLAN entry. `vlanIds` takes a VLAN id, a range (`100-110`) or a comma list; it is idempotent by bridge + VLAN set (`10,20` equals `20,10`, `100-102` equals `100,101,102`) with port lists compared order-insensitively. `add` returns `already_exists` for an equal entry and `CONFLICT` when the entry has different ports or overlaps another static entry; `update` returns `no_change` when nothing differs; `update`/`remove` return `NOT_FOUND` for a missing entry. Dynamic entries are refused, a port both tagged and untagged is rejected, and results warn when the bridge has vlan-filtering off (no effect yet) or a change drops the bridge itself from a VLAN while filtering is on.
- `reload_config` tool and `SIGHUP` handler: re-read `routers.yaml` and `identities.yaml` without restarting the server, so a changed router `host` no longer drops the MCP connection. The result lists the router and identity ids that were added, removed or changed, with the changed field names but never values. Both files are validated first; if either is invalid, or one that was loaded at startup has been deleted, nothing changes and the error names the problem. Pooled connections and circuit breakers of changed or removed routers are dropped, and cached identity tokens are cleared so a revoked or rotated token stops working at once. In HTTP mode a file with `readonly` or `operator` identities is refused without `MIKROMCP_CONFIRMATION_SECRET`, as at startup. The tool needs an `admin` or `superadmin` identity and takes `dryRun`; environment variables and the HTTP port are not reloaded. Over stdio, the identity named by `MIKROMCP_STDIO_IDENTITY` is looked up on every call, so a reload that demotes or removes it takes effect in the running session (a removed one fails every call with `STDIO_IDENTITY_NOT_FOUND`) ([#150](https://github.com/AliKarami/MikroMCP/issues/150)).

### Changed
- `list_firewall_rules` and `manage_firewall_rule` accept `table: "raw"` and a `family` parameter (`ip`, the default, or `ipv6`), so the IPv4 and IPv6 filter, nat and raw tables are all reachable (`ip/firewall/raw`, `ipv6/firewall/{filter,nat,raw}`). The auto-revert job runs in the menu of the table the call used (`/ipv6 firewall raw`, ...). `protocol` accepts `icmpv6`, for IPv6 only; `icmp` on an IPv6 rule is refused with `PROTOCOL_FAMILY_MISMATCH`.
- `manage_firewall_rule` takes `jumpTarget` (`jump-target`, required with `ruleAction: "jump"` and refused otherwise) and `rejectWith` (`reject-with`, `ruleAction: "reject"` only, with the replies of the rule's family). Both are part of the repeated-add comparison; an omitted `rejectWith` and the family default count as the same. `chain` and `ruleAction` are now checked by the handler instead of the schema, so a missing one fails with `PARAM_REQUIRED` (still before any router call) and `move` can go without them.
- `list_mangle_rules`, `manage_mangle_rule`, `list_address_list_entries` and `manage_address_list_entry` take `family` (`ip` or `ipv6`) for `ipv6/firewall/mangle` and `ipv6/firewall/address-list`. `manage_mangle_rule`'s `comment` is required by the handler (`PARAM_REQUIRED`) for every action except `move`.
- `manage_firewall_rule` snapshots, and binds confirmation tokens to, only the table and family the call touches, instead of always `ip/firewall/filter` and `ip/firewall/nat`; `manage_mangle_rule` and `manage_address_list_entry` follow `family` the same way. The rollback diff treats the raw and IPv6 firewall tables like their IPv4 counterparts (comment as key, order not restored).
- `list_routes` and `manage_route` take `family: "ip" | "ipv6"` (default `ip`, unchanged behaviour); `ipv6` works on `/ipv6/route`, and `manage_route` snapshots that path. With `ipv6`, the destination must be IPv6 (a plain address becomes `/128`) and is compared in canonical form; the gateway may be a global address, a link-local address with its interface (`fe80::1%ether1`; a bare link-local gateway is refused) or an interface name. Mixing families (an IPv6 destination or gateway with `family: ip`, or an IPv4 one with `ipv6`) is refused with `ROUTE_FAMILY_MISMATCH`.
- `manage_bridge` gains action `update` and a `vlanFiltering` parameter (also accepted on `create`). Enabling VLAN filtering is the classic management lock-out, so the dry run and the result of an `update` that turns it on carry `warnings`: a general lock-out warning, plus gaps found in the current setup (no static bridge VLAN entries, a VLAN interface on the bridge whose VLAN does not list the bridge as tagged, ports whose PVID does not reach an address on the bridge). `disabled` no longer defaults to `false` in the schema: `create` still creates an enabled bridge when it is omitted, and `update` leaves it unchanged.
- `manage_bridge_port` gains action `update` and the port settings `pvid`, `frameTypes` and `ingressFiltering` (also accepted on `add`). `update` returns `no_change` when nothing differs and `NOT_FOUND` when the interface is not a port of that bridge; `add` of an existing port returns `CONFLICT` when a given setting differs. Without the new parameters, `add` and `remove` behave as before.

### Fixed
- `docker-compose.example.yml` now sets `MIKROMCP_BIND_HOST: 0.0.0.0`. Without it the server inside the container listened on `127.0.0.1`, which the published port cannot reach, so the example compose file never answered.
- `write_swos_blob` no longer fails with `ROUTER_TIMEOUT` when a `sys.b` write that changes how the switch is reached (`ip`, `static_ip`, `addr_acq`, `allow_from_*`) leaves the switch not answering this client, which is the expected outcome of moving its address. It reads the endpoint back first: if the new values are there the result is `written`; if the switch does not answer, the result is the new `written_unverified` (probably applied, not confirmed; update the router's host in `routers.yaml` and check with `get_swos_status`); if the switch answers with the old values, the result is the new error `SWOS_WRITE_NOT_APPLIED` (the write did not land, retrying is safe). Only a timeout or `ROUTER_UNREACHABLE` on the read-back counts as the switch not answering; any other read-back failure keeps the original timeout error. Writes that do not change how the switch is reached still fail on a timeout ([#144](https://github.com/AliKarami/MikroMCP/issues/144)).

### Security
- The HTTP transport checks the `Host` and `Origin` headers before authentication, so a DNS-rebinding page in the user's browser can no longer reach a server bound to `localhost`. Bound to loopback, only `localhost` names are answered; for other binds, `MIKROMCP_HTTP_ALLOWED_HOSTS` and `MIKROMCP_HTTP_ALLOWED_ORIGINS` set the lists, and without a host list the server logs that the check is off. New `MIKROMCP_HTTP_ALLOWED_IPS` restricts client addresses (IPs and CIDRs). Refusals are `403` with `HOST_NOT_ALLOWED`, `ORIGIN_NOT_ALLOWED` or `CLIENT_IP_NOT_ALLOWED` and a hint naming the variable; `/healthz` is not checked. `mikromcp doctor` reports the lists.

## [1.17.0] - 2026-11-21

Change safety: firewall writes revert themselves if they cut the router off, confirmation tokens and plans are tied to the state that was previewed, and every write says whether it was applied and whether it can be undone. SwOS Lite VLAN decoding and a guard on management-address writes come from [@f0086](https://github.com/f0086)'s CSS610 lockout report.

**Upgrading from 1.16.** `manage_firewall_rule` real writes now add a `/system scheduler` job, so the router user needs write access to the scheduler; without it the call fails with `AUTO_REVERT_ARM_FAILED` and changes nothing. Pass `autoRevertSeconds: 0` to write without the job, as before. `write_swos_blob` now refuses a real `sys.b` write that changes how the switch is reached unless `includeManagement: true` is passed. Confirmation tokens issued by an older version are refused as expired; request a new one.

### Security
- A confirmation token now approves the state that was previewed, not just the request. The signed payload carries a fingerprint of the configuration under the tool's snapshot paths (dynamic records dropped unless the call acts on them, as `manage_dhcp_lease` make-static does; counters and status fields left out; record order kept), read when the token is issued and again when it is used. If someone edits, inserts or removes a record in that section in between, the call is refused with `CONFIRMATION_STATE_CHANGED` (category `CONFLICT`) and nothing is written; before, the old token still validated, so approving one preview could authorize a different diff. `bulk_execute` fleet tokens bind every targeted router's state the same way (a router whose state cannot be read is skipped with `STATE_UNREADABLE`, never written unpreviewed), and an `apply_plan` token binds every step's paths. SwOS switches and `set_system_clock` are not covered (their state changes on its own). Tokens issued before upgrading are refused as expired; request a new one.
- Confirmation tokens now carry a random nonce, so two identical requests in the same millisecond get distinct single-use tokens instead of one shared token the second caller finds already used.

### Added
- Every real write response now carries a `rollback` field saying whether `rollback_change` can undo it: `{ available: true, journalId, snapshotted }` after a snapshotted write, or `{ available: false, reason, detail }` with `NO_SNAPSHOT` (the tool takes no snapshot, as `run_command` never does) or `SNAPSHOT_FAILED`; the text adds a "Not undoable with rollback_change" line. Before, a missing `journalId` could mean either, so there was no way to tell whether an undo existed without trying it. Dry runs, `plan_changes`, `apply_plan` and `rollback_change` are left out. The Available-Tools page now lists the write tools that take no snapshot ([#156](https://github.com/AliKarami/MikroMCP/issues/156)).
- `list_routers` rows carry `rosVersionSeen` and `rosVersionSeenAt` once `get_system_status` or `check_router_health` has reached a RouterOS router: the version the router itself reported to this server, shown next to the `rosVersion` from `routers.yaml`, which can lag an upgrade and is still what picks version-dependent REST paths. The observation is kept in memory only (absent after a restart), is dropped when the router's `host` changes, and is never set for SwOS switches ([#152](https://github.com/AliKarami/MikroMCP/issues/152)).
- Every write-tool response now carries an `applied` boolean: `true` when the call ran its write path, `false` on a dry run, which also leads its text with `NOT APPLIED — dry run only. Pass dryRun: false to write this change.` The verdict is injected centrally in the tool executor, so it covers every write tool (RouterOS and SwOS) uniformly — including `write_swos_blob`, whose `dryRun` defaults to `true` (preview first) and whose dry-run output could otherwise be mistaken for a write ([#140](https://github.com/AliKarami/MikroMCP/issues/140)). `plan_changes`, which previews writes without making them, reports `applied: false` itself.
- `plan_changes` returns a `planFingerprint` (and a `stateFingerprint` per step), and `apply_plan` takes it as an optional `planFingerprint` parameter. With it, `apply_plan` checks before the first step that the steps are the previewed ones (`PLAN_MISMATCH`) and that the configuration they touch is unchanged since the preview (`PLAN_STATE_CHANGED`), for every role — the drift check admins get, since they skip confirmation tokens.
- Auto-revert for `manage_firewall_rule`, a dead-man switch that stands in for RouterOS Safe Mode, which the REST API cannot use. Before a real write, MikroMCP adds a `mikromcp-autorevert-<id>` scheduler job that undoes the change after `autoRevertSeconds` (default 60; `0` turns it off): it removes an added rule, re-adds a removed one at its old position, or flips `disabled` back. The job's first run is set from the router's clock, because a scheduler entry with only an `interval` first runs as soon as it is added. After the write, MikroMCP waits 3 seconds for the change to take effect (with connection tracking on `auto`, a CHR only starts tracking a moment after the first rule that needs it), then opens a new REST connection to the router. If the router answers, the job is removed; if it does not, the job stays, the router reverts itself, and the call fails with `AUTO_REVERT_PENDING`. The job's state is reported in the result's `autoRevert`, in error details, and in the write journal's outcome entry, including for `manage_firewall_rule` steps in `apply_plan`. Dry runs, `already_exists` and `no_change` arm nothing.

### Changed
- The HTTP rate limit now says what it is. Every response on `/mcp`, `/sse` and `/messages` carries `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`; a `429` adds a `Retry-After` header with the seconds left in the window (it used to say "retry after 60 seconds" whatever was left), and its JSON body now names the limit (`limit`, `retryAfterSeconds`) and a `hint`: raise `MIKROMCP_HTTP_RATE_LIMIT_RPM` (`0` turns it off), send one filtered query instead of many, or use `bulk_read` for many routers. No headers are sent when the limit is off. The limit itself is unchanged (60 requests per 60 seconds per client IP) and is now described in the Running and Configuration pages ([#148](https://github.com/AliKarami/MikroMCP/issues/148)).
- `run_command` with `dryRun: true` now says what it checked: the result carries `validated: "policy"` and `syntaxChecked: false`, and its text states that only the allow/deny policy was checked, not the syntax, the names the command refers to or what a `[find ...]` matches. Before, the response gave no hint, so a dry run that passed read as "this will work"; a command with an unquoted port name containing brackets passes it and may do nothing when run. The `dryRun` description and the Available-Tools entry say the same ([#154](https://github.com/AliKarami/MikroMCP/issues/154)).
- `write_swos_blob` refuses a real write to `sys.b` that changes how the switch is reached (`ip`, `static_ip`, `addr_acq`, `allow_from_ip`, `allow_from_mask`, `allow_from_vlan`, `allow_from_ports`) with `SWOS_MANAGEMENT_CHANGE_REFUSED` unless the new `includeManagement` parameter is `true`, the gate `apply_swos_config` already had. A dry run previews it without the flag. The preview and the write return `warnings`: `static_ip` and `addr_acq` are stored configuration that left the live address unchanged on SwOS Lite 2.21 (only writing `ip` moved it), and an `allow_from_*` change cuts off any session that does not match it, the writing one included. `list_swos_endpoints` now returns a `notes` entry per field that has one, such as `ip` (live) versus `static_ip` (stored). Calls that write these fields for real need `includeManagement: true` from now on ([#142](https://github.com/AliKarami/MikroMCP/issues/142)).
- `manage_firewall_rule` now needs write access to `/system scheduler` for real writes: if the auto-revert job cannot be added, the call fails with `AUTO_REVERT_ARM_FAILED` and changes nothing. Pass `autoRevertSeconds: 0` to write without the job, as before.

### Fixed
- `manage_dhcp_lease` with `action: "make-static"` now converts the lease. It used to patch the lease's `dynamic` flag, which RouterOS treats as read-only, so every real call failed with HTTP 400 "unknown parameter dynamic" and left the lease dynamic (the dry run looked fine). It now runs RouterOS's `make-static` command on the lease (`POST ip/dhcp-server/lease/make-static` with its `.id`) ([#158](https://github.com/AliKarami/MikroMCP/issues/158)).
- `get_swos_endpoint` now decodes `vlan.b` on SwOS Lite: each row gives `vid`, `members` (one flag per port) and `igmp` (IGMP snooping) instead of only raw keys. The layout (`i01` = VLAN ID, `i02` = member ports, `i03` = IGMP snooping) was matched against the web UI on one CSS610 running SwOS Lite 2.21. Reading the table also makes the lockout analysis in `apply_swos_config` see the real VLAN membership on SwOS Lite. Writing the VLAN table on SwOS Lite is still unsupported ([#146](https://github.com/AliKarami/MikroMCP/issues/146)).
- `reboot` with a `delay` above 0 now pins the `mikromcp-reboot` scheduler entry's first run instead of leaving it to the router: the entry had only an `interval`, and RouterOS documents a new entry's `start-date`/`start-time` as defaulting to the moment it is added (RouterOS 7.23 then runs it one interval later, but that placement is not documented). `start-date`/`start-time` are now set from the router clock plus `delay` (ISO and `mmm/dd/yyyy` date formats) and returned as `startDate`/`startTime`. If the clock cannot be read, the call fails with `REBOOT_CLOCK_UNREADABLE` and leaves any pending delayed reboot in place.

## [1.16.1] - 2026-11-04

### Fixed
- `reboot` failed on every call with `HTTP 400: unknown parameter delay`, because it sent a `delay` field that `/system/reboot` does not take (RouterOS 7.25 rejects it). An immediate reboot now sends an empty body. A `delay` above 0 now adds a one-shot `mikromcp-reboot` scheduler entry that removes itself and reboots the router when it fires; calling `reboot` again, with or without a delay, replaces a pending entry, and removing it cancels the reboot. The result's `action` for a delayed reboot is now `reboot_scheduled` ([#131](https://github.com/AliKarami/MikroMCP/issues/131)).

## [1.16.0] - 2026-10-24

Follow-ups to the 1.15.0 review: three issues found while reviewing #117 and #120, each reviewed with Codex before merging.

**Upgrading from 1.15.** An identity with a non-empty `allowedToolPatterns` list that uses `bulk_read` or `bulk_execute` must now list them, e.g. add `"bulk_read"` to the patterns. Identities with an empty list (all tools) are unaffected, and `list_*` already covers `list_routers`. Existing write journals are kept and rotate on the first start after their oldest entry is a day old. To encrypt backups without a literal password, bind a secret to the router (`secrets: [BACKUP]` in `routers.yaml`), set `MIKROMCP_SECRET_BACKUP`, and call `create_backup` with `passwordSecret: BACKUP`.

### Security
- `allowedToolPatterns` now applies to `bulk_read`, `bulk_execute` and `list_routers` by their own name. The executor skipped authorization for these fleet tools, so an identity limited to, say, `get_*` could still call them; `bulk_read`/`bulk_execute` already checked each tool they fan out, which they still do. `list_journal` checked itself and now relies on the same executor check. **Action needed:** an identity with a non-empty pattern list that uses `bulk_read` or `bulk_execute` must now list them (`list_*` already covers `list_routers`) ([#122](https://github.com/AliKarami/MikroMCP/issues/122)).

### Added
- `create_backup` takes `passwordSecret`, the name of a `MIKROMCP_SECRET_<NAME>` on the server, to encrypt a backup without the password entering the conversation or the client's tool history. A literal `password` was redacted from the audit log and journal but stayed in the client's history. The secret must be bound to the router by its `secrets` list in `routers.yaml` (`BACKUP_SECRET_NOT_BOUND` otherwise) and set (`BACKUP_SECRET_MISSING`), and both are checked in a dry run too. `password` and `passwordSecret` together are refused, and the result reports `encrypted` ([#124](https://github.com/AliKarami/MikroMCP/issues/124)).

### Changed
- The write journal (`write-journal.ndjson`) no longer grows without bound. At startup, once its oldest entry is a day old it is renamed to a dated segment (`write-journal.<time>-<random>.ndjson`) and a new file starts. Segments rotated and last written more than `MIKROMCP_SNAPSHOT_RETENTION_DAYS` ago (default 30) are deleted, the age at which their snapshots are gone and nothing in them can be rolled back. No file is ever rewritten, so an append from another server process sharing the data directory is never lost: one racing the rename lands in the segment. `list_journal` and `rollback_change` read the segments and the current file. The audit log remains the long-term record ([#123](https://github.com/AliKarami/MikroMCP/issues/123)).
- `routers.yaml` accepts a `secrets` list on RouterOS routers, not only SwOS switches. There it names the secrets `create_backup` may use as `passwordSecret`. `mikromcp doctor` warns about a bound name whose variable is unset or empty.

### Fixed
- `rollback_change` no longer fails on a write journal whose last line was torn by a crash, and reports `JOURNAL_ENTRY_NOT_FOUND` instead of an internal error when no journal exists yet. `list_journal` and `rollback_change` now share one tolerant journal parser.

## [1.15.0] - 2026-10-24

All four changes in this release come from [@f0086](https://github.com/f0086). Thank you.

**Upgrading from 1.14.** Nothing to change in config. A write that can be rolled back now returns its `journalId` (in `structuredContent` and as a `Journal ID: …` line in the text result), and `rollback_change` refuses a dry-run journal entry. An identity with `allowedToolPatterns` needs a matching pattern to call the new `list_journal`.

### Added
- `list_journal` tool — read the server's write journal: every journaled write with its `journalId`, timestamp, tool, router, redacted parameters, snapshot ids and outcome, newest first, filterable by router and tool. A lost `journalId` — previously unrecoverable from the client side — can now be looked up for `rollback_change`. Entries with empty snapshot ids (`run_command`, dry runs, `plan_changes`) cannot be rolled back. Scoped to the caller's `allowedRouters` and checked against its `allowedToolPatterns`.

### Changed
- `list_routers` no longer presents `rosVersion` as live fact: the description and a `note` in the result now state it comes from `routers.yaml` and may be stale, pointing to `get_system_status` for the live version.
- A write that can be rolled back — applied for real (not a dry run) with at least one snapshot taken — now returns its `journalId`, in `structuredContent` and as a line in the text result. Until now only `apply_plan` steps returned one, so a client that lost the ID of a directly-issued write had no way to recover it.
- Write-journal attempt entries now record `dryRun: true` when the call ran as a dry run, schema defaults applied (several SwOS tools default to a dry run), and `rollback_change` refuses a dry-run entry with `dry_run_entry` instead of restoring its snapshot — that snapshot shows the device at preview time, so restoring it would undo any change made since.
- `run_command`'s description now states explicitly that it is journaled for audit but never snapshotted — arbitrary commands touch unknown config sections, so it cannot be rolled back — and to prefer a dedicated tool where one exists. The usage skill was updated to match.

### Fixed
- `manage_dhcp_client` now resolves display names: a caller passing what RouterOS printouts show (a renamed interface's display name, e.g. `ether1[uplink]`) finds the client instead of a `not_found` that listed the very entry it was looking for. The underlying `interface` field matches first; the display name is the fallback for `remove`/`enable`/`disable` (`add` still checks the interface only), and `remove` that matches nothing now returns the existing clients as candidates. `list_dhcp_clients`'s `interface` filter matches both too, and its text output now shows each client's `name`.
- `manage_vlan` and `manage_bridge` no longer refuse names longer than 15 characters (or containing dots) on every action. The old schema limit blocked `remove`/`enable`/`disable` of existing VLANs and bridges RouterOS itself had accepted — e.g. a VLAN named `vlan200-office-iot` (18 chars) or a bridge named `bridge-lan.guest`. Name rules (letters, digits, dot, hyphen, underscore; max 64 chars) now apply only when creating (`add`/`create`), enforced with a typed `VLAN_NAME_INVALID`/`BRIDGE_NAME_INVALID` error; the referencing actions take any existing name verbatim.

## [1.14.1] - 2026-10-17

Both fixes in this release come from [@alexpostnik](https://github.com/alexpostnik). Thank you.

### Fixed
- `manage_wireguard_peer` now splits endpoints such as `192.0.2.1:51820`, `vpn.example.com:51820` and `[2001:db8::1]:51820` into RouterOS `endpoint-address` and `endpoint-port`. Dry-run previews the same fields. Repeated adds compare explicitly requested endpoint/port and allowed addresses and return `CONFLICT` for different settings; numeric ports and equivalent IPv6/allowed-address formatting compare correctly. `list_wireguard_peers` text output now includes `endpoint-port`.
- RouterOS REST setup documentation now uses the `www-ssl`/`www` web services instead of the binary `api-ssl`/`api` services, requires an explicitly configured HTTPS certificate, and notes that HTTP REST access starts with RouterOS `7.9`. The setup pages now include the commands that create the self-signed `rest-cert`, explain the hostname (SAN) check when trusting a CA with `rejectUnauthorized: true`, match the firewall example to the configured port, warn that the `www-ssl` address allowlist also limits WebFig, and drop the unneeded `api` policy from the least-privilege examples.

### Changed
- `manage_wireguard_peer` validates endpoints only for `add`, before peer lookup or mutation in the handler; `remove` ignores any carried endpoint string. Hostname labels with underscores and address-only IPv4/DNS/IPv6 (bare or bracketed) remain supported. IPv6 with a port must use brackets. Address-only inputs leave the RouterOS port default unchanged and do not guarantee a nonzero port or outbound initiation; supply a port when needed. Omitted settings do not conflict with an existing peer.
- `manage_ip_service` description now warns that disabling `www-ssl`/`www` cuts MikroMCP off from the router.

## [1.14.0] - 2026-10-15

This release is the work of [@karamble](https://github.com/karamble), who tested MikroMCP on a CSS318 running full SwOS, found that its readings were wrong, and then built full SwOS support: the dialect, six new tools that manage a switch's whole configuration, backups, firmware and password, and switch-bound secrets. The tools were checked on the device and went through four review rounds. Thank you, karamble.

**Upgrading from 1.13.** An empty `{envPrefix}_PASS` is now a real (empty) password instead of a missing one, for RouterOS routers too; `mikromcp doctor` warns about an empty password on a RouterOS router. Everything else is new or SwOS-only.

### Added
- `get_swos_config` and `apply_swos_config` tools — the whole SwOS switch configuration as one YAML document. `get_swos_config` exports system settings, every port's name, enabled state, speed and VLAN settings, isolation, storm and flood control, LAG, the VLAN table and SNMP (never the community). `apply_swos_config` plans a document against the switch (`dryRun` by default) and writes only what changes, in a lockout-safe order: the VLAN table grows first, then the per-port settings, port names and SNMP, then the table shrinks, then the system settings. Changes to how the switch is reached are refused without `includeManagement: true`; a plan that would cut a linked port off is refused without `acceptLockoutRisk: true` (judged on the state after the whole plan, with a trunk recognised from the state before: a port's untagged traffic moved or dropped, a trunk losing tagged VLANs or becoming an access port, a forced VLAN, a port that starts filtering VLANs, the allow-from VLAN pruned or every linked allow-from port dropped, a port disabled, renegotiating, isolated or moved in or out of a LAG; only risks the plan introduces, on ports with a link). All six endpoints are snapshotted before a real write for `rollback_change`; the result names the endpoints whose snapshot failed, or says that none was taken when the apply ran as a step of `bulk_execute` or `apply_plan`. Writing the VLAN table (full SwOS) was not possible before: `write_swos_blob` cannot target record lists.
- `apply_swos_config` also refuses a document that moves management to another VLAN (`allow_from_vlan`) and changes VLANs or per-port VLAN settings at the same time (`SWOS_MANAGEMENT_MOVE_UNORDERED`; a dry run shows it as a warning): the system settings are written last and cut the session, so the VLAN work before them can never be checked from the new VLAN. Apply the VLAN changes first, then the move.
- `set_swos_password` tool — changes a SwOS switch's admin password the way the web UI does (RC4-encoded change to `/!pwd.b`). The new password comes from a `MIKROMCP_PASSWORD_<NAME>` value named in the call, never from the conversation. On SwOS Lite, which does not answer the change, the result is confirmed by logging in with the new password; the router's `{PREFIX}_PASS` must be updated right away, because the server rebuilds the client from it after an authentication failure or a restart. A change whose current and new password do not fit the 32-byte change buffer is refused rather than truncated, and `SWOS_PASSWORD_UNCONFIRMED` reports a change the switch may or may not have taken.
- `save_swos_backup`, `restore_swos_backup` and `upgrade_swos_firmware` tools — the web UI's Save/Restore Backup and Upgrade for SwOS switches. Backups and firmware live in `<MIKROMCP_DATA_DIR>/swos/` (folder `0700`, files `0600`, made owner-only even when they existed before) and are named, never given as paths. Every backup gets a `.json` sidecar (switch, model, version, hash, reason); a restore checks the file against it, the tool's own pre-restore copies and renamed files included, and refuses a file whose origin nothing says, or that came from another switch or model, unless forced. The upgrade resolves the latest stable release for the model from `download.mikrotik.com`, downloads it over HTTPS (no redirects, streamed and stopped at 8 MB whatever the headers say, the `.LATEST` pointer capped as well), checks it and flashes it; a dry run writes nothing; a `board` that disagrees with the model, a local file not named `swos-<board>-<version>.bin`, or a `version` that disagrees with the file name are refused (`board` with `force: true` is taken before a board is derived from an odd model string); release candidates need `allowPrerelease: true`.
- `MIKROMCP_SECRET_<NAME>` environment variables, resolvable from a switch config's `snmp.community` as `${NAME}`, and `MIKROMCP_PASSWORD_<NAME>` for `set_swos_password`. Neither namespace can reach the other, and no other variable can be pulled into a config. A secret is bound to the switches that may use it: a switch's `secrets` list in `routers.yaml` names the `MIKROMCP_SECRET_<NAME>` values a config applied to it may reference, any other `${NAME}` is refused (`SWOS_CONFIG_SECRET_NOT_BOUND`, before the value is looked up, so an unbound name tells nothing about the secret), and a switch without a list may reference none. `mikromcp doctor` warns about a bound name whose variable is unset or empty, and about a SwOS switch with no list while secrets are configured. A community written out in an `apply_swos_config` document never reaches the audit log or the write journal: tools can scrub their own parameters (`redactParams`), the executor applies it before the first entry (a call refused by authz, the platform check, the maintenance window or confirmation is logged redacted too), and `bulk_execute`, `plan_changes` and `apply_plan` log each inner call through its tool's redaction; a text config is judged on the parsed document, and one that writes the community out in any YAML form, or does not parse, is logged as a placeholder; a YAML error names a line and column without quoting the source line.
- CSS318-16G-2S+ on SwOS 2.19 is a verified firmware: `sys.b`, `link.b`, `fwd.b`, `vlan.b`, `lacp.b` and `snmp.b` captured from the device (sanitized, `test/fixtures/swos-full-real/`) round-trip byte-for-byte, every key they carry is in the schema (the PSU, PoE, watchdog, QSFP and flow-control status keys included, those without a web UI label marked unknown), and the exported config applies back as no change.
- Full SwOS dialect for the SwOS tools (CSS318, CSS326 and the other switches that run full SwOS rather than SwOS Lite). The mnemonic keys come from the field declarations in the SwOS 2.18 web UI and were checked on a CSS318 at 2.19: `sys.b` gains Independent VLAN Lookup, ETH/BOOT port, board name, revision, root bridge MAC, CPU/board/PHY temperatures and fans; `fwd.b` gains port isolation (`fp1`…`fpN`, sized to the switch instead of ten ports), port lock, mirroring, storm control, flood control, ingress rate and the per-port VLAN settings (`vlan`, `vlni`, `dvid`, `fvid`); `link.b`, `lacp.b`, `rstp.b`, `sfp.b`, `host.b`, `!igmp.b` and `acl.b` gain their full-SwOS keys; the full-SwOS `stats.b` path is served next to SwOS Lite's `!stats.b`, with metric aliases for both. Where the two dialects encode a field differently (four VLAN modes instead of three, another speed list, percent instead of fraction for storm control) the schema declares it per dialect (`profiles`).
- `get_swos_status` shows the switch's temperatures and fans, marks ports with a forced speed, and lists an endpoint the switch does not serve (`poe.b` on a switch without PoE, `sfp.b` without cages) apart from failures, as `notServed` in the structured content.

### Security
- `get_swos_endpoint` and `write_swos_blob` redact the SNMP community (`snmp.b`) in their text and structured output.

### Changed
- `rollback_change` on SwOS restores the VLAN table and per-port settings in a lockout-safe order (on full SwOS a table holding both the current and the old VLANs, then the per-port settings, then the old table, `sys.b` last) and reports each write as a step; a write that fails partway reports the written and the pending steps (`SWOS_ROLLBACK_INCOMPLETE`); it never prints the SNMP blob, which holds the community, and a round-trip mismatch error withholds that blob too.
- An empty `{envPrefix}_PASS` is a password, not a missing one, for RouterOS routers as well as SwOS switches: a SwOS switch ships with `admin` and no password and could not be reached before. Only an unset variable is missing now; `mikromcp doctor` warns about an empty password on a RouterOS router.
- `write_swos_blob` encodes option fields against the dialect the switch speaks (`strict` is written as 3 on full SwOS and 2 on SwOS Lite), resolves a raw wire key present in the blob before a decoded field of the same name (`ip` on full SwOS is the static address, not the current one), and does not offer the full-SwOS counter table `stats.b` as a write target (like `!stats.b`, it is read-only).

### Fixed
- Full SwOS: the configured and negotiated speed keys were swapped (`spdc` is the configured speed, `spd` the negotiated one), the static IP was read from `sip` instead of `ip`, and MikroTik discovery from `dsc` instead of `pdsc`.
- Port bitmasks inside record lists (VLAN members, IGMP member ports, ACL source ports) always decoded to an empty list; `get_swos_endpoint` sizes them, and the masks in `sys.b`, to the switch's port count read from `link.b`.
- Signed 32-bit values decoded wrong: the sign extension used JavaScript bit shifts, which wrap at 32 bits, so a temperature of 42 °C read as 41.
- `get_swos_status` on full SwOS: uptime is counted in centiseconds, so it read 100 times too long (and is now shown as days, hours, minutes and seconds); a port without link printed a stale speed code ("down (7 half)"); board and PHY temperatures of 0 from a switch without those sensors were listed; a switch without PoE reported `poe.b` as a failed section (HTTP 303); and empty SFP cages printed a bare "SFP modules:" heading. On SwOS Lite too, uptime is now shown as days, hours, minutes and seconds, and a port without link shows only `down`.
- `write_swos_blob` wrote IP and MAC values given as text (`static_ip: "192.168.88.5"`) as the UTF-8 hex of the text, on SwOS Lite as well as full SwOS, so a write of `sys.b` sent a malformed management address. IP fields now take a dotted quad and MAC fields six hex pairs; anything else, including `1..2.3` or `1e2.0.0.1`, is refused. Field names inherited from JavaScript objects (`toString`) are no longer taken for wire keys.

## [1.13.2] - 2026-10-14

This patch comes from [@SamMHD](https://github.com/SamMHD) (Saman), who found that `mikromcp doctor` failed on every SwOS switch. Thank you, Saman.

### Fixed
- `mikromcp doctor` checked every registry entry as a RouterOS router, so a SwOS switch (`deviceType: "swos"`) always failed: the REST probe got the web UI's HTTP 303 redirect, and SSH and FTP were reported unreachable. Doctor now reads `sys.b` from a SwOS switch with the same `.b` API client the `swos_*` tools use. It reports the identity, model, firmware and latency, and skips the REST, SSH and FTP checks. A 401 is reported as an authentication failure, separately from an unreachable switch. RouterOS checks are unchanged. Closes #108.

## [1.13.1] - 2026-10-06

This patch again comes from [@akuzin87](https://github.com/akuzin87) (Alex). Right after 1.13.0 he found three things: `get_upgrade_status` showed RouterOS 7.20 as 7.2, a changed SSH host key was reported as an internal server error, and the usage skill sent assistants to a changelog page they could not read. Thank you, Alex.

**Upgrading from 1.13.0.** If a router in `routers.yaml` sets `sshFingerprint`, check that the value is 64 hex characters (colons allowed) or the `SHA256:<base64>` form. Any other value now stops the server at startup and names the router. It could never match a host key, so it already failed every SSH call.

### Changed
- Usage skill: release notes now come from MikroTik's upgrade server, which serves each release's changelog as plain text (`upgrade.mikrotik.com/routeros/<version>/CHANGELOG`), and the newest release of a channel from `NEWESTa7.<channel>`. `mikrotik.com/download/changelogs` renders its content with JavaScript, so a plain fetch of it returned no notes, and an assistant following the skill could not read the changelog it was told to check. The forum's release announcements stay a second source, and replies there are still treated as unverified user reports. The version check is now a short workflow in `SKILL.md` (exact version from `get_system_status`, then the release notes) instead of a pointer to the reference file. `SKILL.md` also names `plan_changes` → `apply_plan` for several dependent writes.

### Fixed
- The REST response parser turned a version with a single dot into a number, so a release ending in `0` lost it: `get_upgrade_status` showed RouterOS 7.20 as `7.2` and 7.10 as `7.1`, in both its text and `installedVersion`/`latestVersion`. The same applied to `minimum-version` and the routerboard `*-firmware` fields in `get_system_status`, so one field was a number or a string depending on the value (`7.8` vs `"7.14.2"`). Decimal values of `version`, `*-version` and `*-firmware` fields now stay strings. Integers there, such as a VRRP or IGMP protocol `version` of `3`, still parse as numbers. Closes #101.
- An SSH host key that did not match `sshFingerprint` made every SSH-backed tool (`run_command`, `export_config`, `ping`, SFTP uploads) fail as `INTERNAL` with ssh2's "Host denied (verification failed)" and the advice to check the server logs. The error did not say which key the router presented. It is now `ROUTER_AUTH_FAILED` with code `SSH_HOST_KEY_MISMATCH`. The message and `details` (`expected`, `actual`) name both fingerprints, in hex and in the `SHA256:` form. The hint says to confirm the router's key over a trusted path instead of copying the presented one. Closes #103.
- `sshFingerprint` also accepts the `SHA256:<base64>` form that `ssh-keygen -l` prints and hex with colons, like `tls.fingerprint`. Both used to fail every SSH call. A value in neither form now stops the server at startup and names the router, instead of failing each SSH call as `INTERNAL`.

## [1.13.0] - 2026-10-06

This release is again largely the work of [@akuzin87](https://github.com/akuzin87) (Alex). After 1.12.0 he ran a QA pass over the rule tools and their tests, and checked each fix against real routers and a CHR. He found that the firewall, mangle, routing-rule and DNS tools could report success for changes they had not made, that `manage_routing_rule` and `manage_mangle_rule` created rules that did nothing, and that Claude Code could not complete the fleet confirmation 1.12.0 introduced. Thank you again, Alex.

**Upgrading from 1.12.** Several write tools now refuse input, or report a conflict, where they used to report success without doing what was asked:
- **Repeated adds compare more.** `manage_firewall_rule` compares `disabled`, `manage_mangle_rule` compares every match field and the action, and `manage_dns_entry` compares the record's value. A repeated `add` that used to return `already_exists` for a rule or record that differs now throws `CONFLICT`.
- **Stricter input.** These are now `VALIDATION` errors: an empty `comment` on firewall and mangle rules, empty match fields and out-of-range `toPorts` on firewall rules, a mangle `new*` value under another action, and `priority` on routing rules. `manage_dns_entry` `remove` needs the value when several records share a name.
- **Rules from earlier versions.** Routing rules and mangle rules that 1.12 and earlier created have no action and do nothing. For mangle rules a repeated `add` now throws `CONFLICT`; routing rules show in `list_routing_rules` as `inactive=true`. Remove such rules and add them again.

### Changed
- `manage_firewall_rule` `add` now compares `disabled` in its comment-keyed idempotency check, as `manage_ip_address` already does. Before, `add` with `disabled: true` on an enabled rule (or the default `disabled: false` on a rule disabled by hand) returned `already_exists` and left the rule as it was. It now throws `FIREWALL_RULE_CONFLICT`; when only `disabled` differs, the message says so and the suggested action is `action=enable` or `action=disable` instead of remove and re-add. `disabled` is added to the CONFLICT `existing`/`requested` details.
- `manage_mangle_rule` `add` compared only the chain, addresses, address lists, and routing/connection marks of an existing rule with the same comment. A rule that differed in `protocol`, `srcPort`/`dstPort`, `inInterface`/`outInterface`, `newDscpValue`, or `passthrough` returned `already_exists` and was left as it was. These fields now take part in the check, so such an `add` throws `MANGLE_RULE_CONFLICT`, and the CONFLICT `existing`/`requested` details list every compared field. `newDscpValue` and `passthrough` are compared only when the router reports them: RouterOS reports them only for actions that use them. An omitted `passthrough` counts as the RouterOS default `yes`, and the details show that effective value.
- `manage_mangle_rule` takes an optional `ruleAction` (`accept`, `passthrough`, `mark-routing`, `mark-connection`, `mark-packet`, `change-dscp`, or `change-mss`), sent as the rule's `action` on `add`. Without it, the one `new*` value given implies its action (`newRoutingMark` → `mark-routing`, and so on), and with no value the tool sends `accept`, the RouterOS default. Two new value parameters complete the mark and change actions: `newPacketMark` for `mark-packet` and `newMss` (0–65535 or `clamp-to-pmtu`) for `change-mss`. A new match parameter, `tcpFlags` (e.g. `syn`), completes an MSS clamp; a repeated `add` compares it regardless of flag order. When `ruleAction` is given or implied and an existing rule with the same comment has a different action, `add` throws `MANGLE_RULE_CONFLICT`, and the CONFLICT details carry both actions; a stored rule without an `action` field counts as `accept`. With neither `ruleAction` nor a `new*` value the action is not compared and the details leave it out. A repeated `add` also compares `new-mss` when the router reports it, like `new-dscp`, so re-adding a `change-mss` rule without `newMss` now throws CONFLICT instead of returning `already_exists`. `ruleAction` on `remove`, `enable`, or `disable` is a `VALIDATION` error (`RULE_ACTION_ADD_ONLY`), because the comment alone identifies the rule.
- `manage_mangle_rule` `add` checks each value parameter against the action before any router call. A `new*` value under an explicit `ruleAction` other than its own, or values of two different actions without `ruleAction`, is `VALIDATION` / `MANGLE_FIELD_NOT_APPLICABLE`: `newRoutingMark` needs `mark-routing`, `newConnectionMark` needs `mark-connection`, `newPacketMark` needs `mark-packet`, `newDscpValue` needs `change-dscp`, and `newMss` needs `change-mss`. One of these actions without its value is `VALIDATION` / `MANGLE_ACTION_VALUE_REQUIRED`. RouterOS creates both kinds of rule without an error: it drops a value under another action, and keeps a mark or DSCP action without its value (checked on CHR 7.23.2 and 7.24.2). An empty `newRoutingMark`, `newConnectionMark`, `newPacketMark`, or `tcpFlags` fails schema validation; RouterOS would store an empty mark. Two more checks repeat a RouterOS rejection before any router call, so a dry run reports it: `mark-routing` in the built-in chains `input`, `forward`, or `postrouting` is `MANGLE_CHAIN_NOT_APPLICABLE` (RouterOS: HTTP 400 "routing-mark allowed only in output and prerouting chains"; documented in [Per connection classifier](https://help.mikrotik.com/docs/display/ROS/Per%2Bconnection%2Bclassifier); custom chains pass), and `change-mss` without `protocol: tcp` (or `6`) and `tcpFlags` with `syn`, or `tcpFlags` without TCP, is `MANGLE_TCP_REQUIRED` (RouterOS: "tcp mss change works only on tcp syn packets", "tcp-flags works only with tcp"). A caller that passes `newRoutingMark`, `newConnectionMark`, or `newDscpValue` alone gets the matching action, so such calls now create a rule that marks; one that passed two of them together is now rejected.
- `manage_dns_entry` `remove` with several records under one name and type (round-robin A) deleted whichever the router listed first. It now takes `address`/`cname`/`text` to pick the record. Without one, it throws `DNS_ENTRY_AMBIGUOUS` (`VALIDATION`) and lists the records; a value that matches none gives `DNS_ENTRY_NOT_FOUND` with the existing values in the message. A single record is removed as before.
- `manage_dns_entry` rejects `address`, `cname`, or `text` that does not belong to the record `type` (`cname` on an `A` record) with `DNS_FIELD_NOT_APPLICABLE` before any router call. Before, `add` sent every given field to RouterOS.
- `manage_routing_rule` takes an optional `ruleAction` (`lookup` or `lookup-only-in-table`), sent as the rule's `action` on `add` (default `lookup`). When it is given and an existing rule with the same composite key has a different action, `add` throws `ROUTING_RULE_CONFLICT`; without it, `add` still returns `already_exists` for a rule of any action. `ruleAction` on `remove`, `enable`, or `disable` is a `VALIDATION` error (`RULE_ACTION_ADD_ONLY`), because the composite key ignores the action. `list_routing_rules` shows `inactive` in its text output.
- Usage skill: router permissions by transport (`ssh` for `run_command`/`export_config`/`ping`; `traceroute`/`torch` over REST), a re-read step after every write, a version check against MikroTik's official changelog (the router's own check and `rosVersion` in `list_routers` can lag), with forum replies treated as unverified user reports, `get_log` diagnosis for `SSH_AUTH_FAILED`, a table of contents in `tool-map.md`, and a fix to `routeros-docs.md`: values come back parsed (JSON booleans and numbers), not as strings.

### Deprecated
- `manage_routing_rule` `priority`. RouterOS 7 `/routing/rule` has no such property, so `add` now rejects it (see Fixed). It stays in the schema until it is removed in a future major release.

### Fixed
- An error result's text now also carries the error `code`, its `details` as compact JSON, the alternative tools, and the retry hint, not only the category, message, and suggested action. Some MCP clients, Claude Code among them, give the model only the text of an error result, so it never saw `details.confirmationToken`: since 1.12.0 every `bulk_execute` write needs that token, and from such a client none could be confirmed. The same applied to destructive calls by `readonly`/`operator` identities, and to the `existing`/`requested` details of a `CONFLICT`. `structuredContent` is unchanged. Reported by [@akuzin87](https://github.com/akuzin87) in #90.
- `manage_firewall_rule` validated `toPorts` with a pattern only, so `99999`, `0`, and a descending range such as `9000-80` passed the schema and were sent to RouterOS as is. It now accepts a port 1–65535 or a range whose start is not above its end, and rejects anything else with a `VALIDATION` error before any router call.
- `manage_firewall_rule` accepted empty strings in its match and NAT-target fields. `toAddresses: ""` was sent to RouterOS as `to-addresses=""`, while the idempotency check treated the empty value as an absent field. `srcAddress`, `dstAddress`, `srcPort`, `dstPort`, `inInterface`, `outInterface`, `inInterfaceList`, `outInterfaceList`, and `toAddresses` now require at least one character. Omit a field to leave it unset.
- `manage_firewall_rule` accepted a `connectionState` that repeats a state (`new,new`) and sent it to RouterOS unchanged, while the idempotency check compared it as a set. A repeated state is now a `VALIDATION` error.
- An SSH handshake that did not finish within the 10-second connect timeout (ssh2 `Timed out while waiting for handshake`) was reported as `INTERNAL` with the advice to check the server logs. It is now `ROUTER_UNREACHABLE` with code `SSH_HANDSHAKE_TIMEOUT` and points to the router's SSH service, `available-from`, and input firewall rules. It is not auto-retried, because each attempt would wait the full timeout again.
- `manage_firewall_rule` and `manage_mangle_rule` accepted `comment: ""`, their idempotency key. A REST lookup with `?comment=` matches no rule, not even one without a comment (checked on RouterOS 7.24.2). So every repeated `add` with an empty comment created another rule that could not be found by its key afterwards. `remove` never found the rule: `manage_mangle_rule` reported `already_removed` without removing anything, and `manage_firewall_rule` reported it missing. An empty `comment` is now a `VALIDATION` error in both tools, and so is a comment that is empty after control characters are stripped (`COMMENT_EMPTY`), such as `"\n"`. `manage_mangle_rule` now strips control characters from `comment` before the lookup and the add, as `manage_firewall_rule` already did. Omit `comment` on a firewall rule that needs none.
- `manage_routing_rule` compared the table name with strict equality, while the REST response parser turns a numeric name such as `100` into a number. A rule in a table with a numeric name was never found: a repeated `add` created a duplicate, and `remove`/`enable`/`disable` reported it missing. `list_routing_rules` filtered such tables out for the same reason. Both now compare the table with `sameRuleValue`.
- `manage_firewall_rule`, `manage_mangle_rule`, `list_firewall_rules`, and `list_mangle_rules` compared the chain with strict equality, so a rule in a custom chain with a numeric name such as `100` was never matched: a repeated `add` threw CONFLICT and the `chain` filter dropped the rule. They now compare the chain with `sameRuleValue`.
- The comment-keyed idempotency check of `manage_mangle_rule` compared `protocol: "all"` with the empty protocol RouterOS reports for it, so a repeated `add` with `protocol: "all"` threw CONFLICT. `sameRuleValue` now treats `protocol=all` as no protocol, as `manage_firewall_rule` already did.
- The text `content` of list tools showed an impossible range such as `11-10 of 3` when `offset` was past the end of a non-empty list. It now reads `none of 3 (offset 10)`. `structuredContent` was already correct.
- `manage_dns_entry` `add` found an existing record by `name` and `type` and returned `already_exists` without comparing its value. With `router.lan A 192.168.1.1` on the router, `add router.lan A 192.168.1.2` answered `already_exists`, dry run included, and the caller believed the requested record was in place. `add` now compares `address`/`cname`/`text` and `disabled`, plus `ttl` and `comment` when given. A TTL is compared by duration, so `24h` matches the stored `1d`, `00:05:00` matches `5m`, and `2d1w` matches `1w2d`. If none of the records with that name and type matches, `add` throws `DNS_ENTRY_CONFLICT` with `existing` (one entry per record) and `requested` in the details; the message names the values on both sides. When several records share a name, any matching one counts as `already_exists`; `add` still never creates a second record with the same name and type. A missing `address`/`cname`/`text` is now rejected before the lookup.
- `manage_dns_entry` looked records up with an exact, case-sensitive `name` filter, so `add Router.LAN` next to `router.lan` created a second record for the same DNS name. The name is now compared case-insensitively.
- The REST response parser turned numeric-looking and boolean-looking free text into numbers and booleans: a `comment` or TXT `text` of `0123` read back as `123`, `1.50` as `1.5`, `true` as a boolean. `comment` and `text` now stay strings, so idempotency checks no longer report a false difference and list tools show the value as typed.
- `manage_routing_rule` `add` sent no `action`. RouterOS keeps such a rule inactive and drops its `table` (`.about: "action must be specified"`, seen on CHR 7.23.2), so every rule the tool created did nothing. A repeated `add` could not find it by its `table` key and created another one. The tool now always sends `action` (see `ruleAction` under Changed). Rules created by earlier versions have no `action` and no `table` and are not found by the composite key; `list_routing_rules` lists them with `inactive=true`, and they have to be removed by hand.
- `manage_routing_rule` `add` with `priority` always failed with `HTTP 400 unknown parameter priority`: RouterOS 7 `/routing/rule` has no such property, and rules apply in list order (checked on CHR 7.23.2). `add` now rejects `priority` with `VALIDATION` / `PRIORITY_UNSUPPORTED` before any router call. The parameter stays in the schema; `remove`, `enable`, and `disable` still ignore it.
- `manage_mangle_rule` compared `protocol` as text, but RouterOS stores 38 protocol numbers as names: `protocol=6` reads back as `tcp`, `17` as `udp` (read from RouterOS 7.24.2 for every number 0–255). A repeated `add` with a protocol number threw `MANGLE_RULE_CONFLICT` against the rule it had just created. `sameRuleValue` now maps those numbers to their names before comparing; the CHR integration test checks the whole table. `manage_firewall_rule` takes protocol names only and was not affected.
- `manage_mangle_rule` `add` sent no `action`, so RouterOS created every rule as `accept`, its default ([Mangle](https://help.mikrotik.com/docs/spaces/ROS/pages/48660587/Mangle)). RouterOS created such a rule without an error but dropped `new-routing-mark`, `new-connection-mark`, or `new-dscp`, so the rule marked nothing (checked on CHR 7.23.2 and 7.24.2, also on live ICMP traffic). The tool now always sends `action` (see `ruleAction` under Changed). Rules created by earlier versions read back with no `action` field and no mark; a repeated `add` of the same call throws `MANGLE_RULE_CONFLICT`, and such a rule has to be removed and added again.

## [1.12.0] - 2026-10-06

This release is largely the work of [@akuzin87](https://github.com/akuzin87) (Alex). He privately reported the confirmation-gate gap fixed under Security, and contributed `bulk_read`, the REST-based `traceroute` and `torch`, three new list tools, NAT and connection-state matching in `manage_firewall_rule`, and the filter-encoding and SSH-login fixes. Each came with a clear write-up and live verification against real routers. Thank you, Alex.

**Upgrading from 1.11.** This release changes behaviour in three places:
- **More tools are gated.** 18 more write tools are now destructive. `readonly` and `operator` identities confirm them with a token when `MIKROMCP_CONFIRMATION_SECRET` is set. On routers with `maintenanceWindows`, they run only inside a window, dry runs included.
- **Fleet writes take two steps.** `bulk_execute` needs a fleet confirmation token for every write tool, from every role. Use the new `bulk_read` for fleet-wide reads.
- **`traceroute` and `torch` run over REST.** They use the router's REST user, whose group needs `test` and `rest-api` (plus `sniff` for `torch`). Their structured output changed; see Fixed.

### Added
- `list_ip_addresses` — lists IPv4 addresses on interfaces (`ip/address`), filterable by interface and disabled state. Until now the only way to read addresses was `run_command` or `export_config`, both of which need SSH.
- `list_bridge_ports` — lists bridge port entries (`interface/bridge/port`) filterable by bridge and interface, without the per-port `debug-info` STP dump that makes `list_bridges` output large.
- `list_interface_list_members` — lists interface list memberships (`interface/list/member`), filterable by list and interface. `list_interface_lists` returns only the lists themselves.
- `bulk_read` fleet tool — fans a read-only tool out across routers by id or tag, like `bulk_execute`, but the server refuses any inner tool that is not annotated read-only, plus the traffic-generating `ping`, `traceroute`, `torch`, and `bandwidth_test` (`BULK_READ_TOOL_NOT_READ_ONLY`). Clients that approve tools by name can now allow fleet-wide reads without allowing `bulk_execute`, which can fan out writes. `bulk_execute` and `bulk_read` share one per-router execution path. Closes #79.

### Changed
- **Upgrade note:** `traceroute` and `torch` now run over the REST API instead of SSH, so they use the router's REST user, not `sshUsername`/`sshPrivateKeyPath`. Give that user's group `test` and `rest-api` (and `sniff` for `torch`); `ssh` is no longer needed for these two. Setups that granted `test`/`sniff` only to a separate SSH user see permission errors until the REST group has them. Checked on RouterOS 7.23 and 7.24.2; the REST permission error that made 1.x switch these tools to SSH did not occur there. The structured output of both tools changed as described under Fixed.
- Every write tool that can remove, overwrite, or reconfigure router state, or run RouterOS script, is now annotated `destructiveHint: true` — every write tool except the preview-only `plan_changes`. Newly destructive: `bulk_execute`, `create_backup`, `export_config`, `fetch_url`, `manage_container_config`, `manage_container_env`, `manage_container_mount`, `manage_dhcp_lease`, `manage_ip_pool`, `manage_log_action`, `manage_log_rule`, `manage_netwatch_entry`, `manage_ntp_client`, `manage_ppp_profile`, `manage_queue`, `manage_scheduled_job`, `set_system_clock`, and `upload_file`. When `MIKROMCP_CONFIRMATION_SECRET` is set, `readonly` and `operator` identities now confirm these with a token. On routers with `maintenanceWindows` they run only inside a window, dry runs included. A unit test enforces the rule for new tools.
- `bulk_execute` requires a fleet confirmation token for every write tool it fans out, not only destructive ones, from every role. Without `MIKROMCP_CONFIRMATION_SECRET` the token is signed with a random per-process secret instead of failing with `FLEET_CONFIRMATION_UNAVAILABLE` (removed); such tokens stop working after a restart.
- The server instructions and the usage skill now tell the assistant, on `APPROVAL_REQUIRED`, to show the user what will change before re-submitting with the token. The Security page states that a confirmation token proves deliberate intent, not human approval.
- `manage_firewall_rule` accepts `inInterfaceList`, `outInterfaceList`, `connectionState` (comma-separated, optionally negated: `!invalid`), `connectionNatState`, and `toAddresses`/`toPorts` — the latter only for `nat` rules whose action takes them (`dst-nat`, `src-nat`, `netmap`, `same`; `to-ports` also `redirect`, `masquerade`), rejected with `NAT_TARGET_NOT_APPLICABLE` before any router call otherwise. A dst-nat port forward or a defconf-style rule (`connection-state=new connection-nat-state=!dstnat in-interface-list=WAN`) no longer needs `run_command`. All new fields take part in the comment-keyed idempotency check and the `CONFLICT` details. `list_firewall_rules` shows the same fields in its text output.

### Security
- `manage_scheduled_job` runs arbitrary RouterOS script (`onEvent` becomes the scheduler's `on-event`) but was annotated non-destructive. So `readonly` and `operator` identities never received `APPROVAL_REQUIRED` for it, and `bulk_execute` fanned it out to every targeted router without a fleet token for any role, bypassing the `run_command` deny-list. `upload_file` had the same gap and could run code directly, because RouterOS runs a `*.auto.rsc` file as soon as it arrives over FTP, the transport `upload_file` falls back to without SFTP. Both are now destructive, and `bulk_execute` gates every write fan-out (see Changed). This does not widen what an identity's `allowedToolPatterns` permits; it restores the confirmation and fleet gates in front of it. Reported by @akuzin87.

### Fixed
- `torch` failed on every call with `ROUTER_UNREACHABLE: SSH command timed out` and returned nothing: it started `/tool torch` over SSH without a `duration` and relied on the SSH timeout, which discards the collected output. Its parser also expected columns RouterOS 7 does not print, and over SSH RouterOS drops columns that do not fit 80 characters. `torch` now calls `POST /rest/tool/torch` with `duration` and returns the flows of the last `.section`: RouterOS's fields in camelCase, parsed like other REST records, with `tx`/`rx` in bits per second and `txPackets`/`rxPackets` in packets per second. RouterOS errors (unknown interface, missing `sniff` policy) are reported as errors instead of an empty capture. The old `src`/`dst`/`txBytes`/`rxBytes` fields and `raw` are gone. `torch` is no longer auto-retried, so a timed-out capture is not silently repeated.
- `traceroute` repeated hops and shifted cells into the wrong fields (`address: "100%"`, `status: "1"`): it collected rows from every redraw of the RouterOS 7 console table and split them on whitespace. It now calls `POST /rest/tool/traceroute` and returns the last `.section`: hops numbered from 1, `address: null` for a hop that did not answer, and RouterOS 7's `loss` (%), `sent`, and `last`/`avg`/`best`/`worst`/`stdDev` (ms) as numbers instead of `status`/`rtt1`–`rtt3`; `last` is `"timeout"` for a lost probe. When the target is not reached within `maxHops`, the text output says so (`RouterOS: Too many hops`). `raw` is gone. `traceroute` is no longer auto-retried, so a run that hits a timeout is not silently repeated.
- `bandwidth_test` read the REST result as a single object, but RouterOS returns one record per update tagged with `.section`, so `txMbps`/`rxMbps` came out as 0. It now reads the final update, and an empty result is an error (`BANDWIDTH_TEST_NO_RESULT`) instead of 0 Mbps. `fetch_url` uses the same final-update helper (`RouterOSRestClient.executeFinal()`).
- A REST command that runs past RouterOS's 60-second REST limit came back as `VALIDATION` (`HTTP 400: Session closed`), suggesting bad parameters. It is now a non-retryable `ROUTER_TIMEOUT` (`REST_SESSION_CLOSED`) that asks for a shorter command. It does not count toward the router's circuit breaker, because the router did answer.
- A REST request that hit MikroMCP's own request timeout (undici `UND_ERR_HEADERS_TIMEOUT` / `UND_ERR_BODY_TIMEOUT`) was reported as a non-retryable `INTERNAL_ERROR`. It is now a retryable `ROUTER_TIMEOUT`.
- REST GET filters encoded spaces as `+`, which RouterOS does not decode back to a space, so every lookup on a value containing a space matched nothing. Comment-keyed tools were hit hardest: with a comment like `allow web`, `manage_firewall_rule` / `manage_mangle_rule` `add` created a duplicate instead of returning `already_exists`, and `remove` / `enable` / `disable` reported not-found. Filter values are now percent-encoded (`%20`).
- **Docs:** `Available-Tools.md` tags and the usage skill's tool-map safety classes disagreed with the tools' annotations — the skill listed `fetch_url` and `export_config` as read-only and `manage_script`, `run_script`, and `manage_user` as plain writes. Both now match, enforced by lockstep tests. `docs/security.md` also claimed that `bulk_execute` blocks destructive tools and that confirmation is a human-in-the-loop step.
- `manage_firewall_rule` reported `FIREWALL_RULE_CONFLICT` instead of `already_exists` when re-adding an identical rule with a single port (`dstPort: "53"`): the response parser turns `"53"` into the number `53`, which never equalled the requested string. Firewall, mangle and routing-rule idempotency checks now share `sameRuleValue` (`src/domain/tools/rule-match.ts`), which compares wire-normalized values, treats a host address with and without `/32` as equal, and compares `connection-state` / `connection-nat-state` as sets. `manage_ip_address` compares `comment`/`network` the same way (a numeric comment such as `2024` no longer conflicts). The value normalization formerly private to the snapshot diff engine is now the shared `normalizeWireValue` in `response-parser.ts`.
- **Docs:** the wiki's Configuration page documented `identities.yaml` in a shape the server has never accepted — an array with `name`/`tokenHash` and no `role`, `allowedRouters: ["*"]` (which is matched literally and would deny every router), and a hash command using the `bcrypt` package when MikroMCP depends on `bcryptjs`. The page now mirrors `config/identities.example.yaml`, documents the four roles and what they gate, states that an empty list means "all", and shows how to generate a token from a source checkout, a global install, or the Docker image. A new lockstep test loads every full `routers:` / `identities:` example on that page through the real registries so the two cannot drift again. Closes #75.
- **Docs:** parameter tables for 21 tools in `Available-Tools.md` had drifted from their input schemas — `check_router_health` described a fleet-sweep signature (`routerIds`, `tags`, `checkSsh`, `concurrency`) that does not exist, `manage_container` listed `image`/`envs`/`mounts` instead of `remoteImage`/`rootDir`/`envlist`, `manage_ipsec_peer` listed `authMethod`/`secret` instead of `localAddress`/`exchange`, several list tools documented an `offset` they do not accept, and a dozen filter parameters were missing. Every table now matches its schema, enforced by a new lockstep test.
- **Docs:** the Docker quick start never set `MIKROMCP_CONFIG_PATH` / `MIKROMCP_IDENTITIES_PATH`, so the container ignored the mounted `config/` directory and started with an empty registry; the Claude Code HTTP registration lacked the required `Authorization` header. Also corrected: when `MIKROMCP_CONFIRMATION_SECRET` is required and which roles the confirmation gate applies to (admins bypass only the per-router gate; destructive `bulk_execute` fan-outs need the secret and a fleet token from every role), that `bulk_execute` refuses `check_router_health` as an inner tool, `/metrics` authentication, `upload_file` policies (SFTP needs `ssh`), the usage-skill install steps, the Development page's source tree (now lists `middleware/`, `util/`, the SwOS adapters, and every tool file), the `run_command` per-router override example, and the wiki Roadmap's stale "v1.9 is the current release" line. The Configuration page gained a router-field reference and a maintenance-window example.
- `rollback_change`'s not-found hint referenced a `MIKROMCP_JOURNAL_PATH` variable that does not exist; it now points at the write journal under `MIKROMCP_DATA_DIR`.
- A misconfigured `sshPrivateKeyPath` (missing file, wrong Docker mount, unreadable permissions) now fails at startup with a config error naming the router and the path, instead of surfacing as `INTERNAL_ERROR: ENOENT …` on the first SSH-backed tool call. A key readable by group or others logs a warning at startup, and `mikromcp doctor` reports the status of every configured key.
- An SSH login the router refuses (no `ssh` policy in the user's group, a key in `/user ssh-keys` that blocks password login, a wrong `sshPrivateKeyPath`) was reported by every SSH-backed tool — `run_command`, `export_config`, `ping`, `traceroute`, `torch` — as `INTERNAL` / `INTERNAL_ERROR` with "Check the server logs", because the ssh2 error carries neither an HTTP status nor a network code. It is now `ROUTER_AUTH_FAILED` / `SSH_AUTH_FAILED` with `details.transport: "ssh"` and a hint that names the SSH-specific causes. Closes #81.

## [1.11.0] - 2026-09-05

### Added
- Router entries can use a separate SSH/SFTP username and an absolute private-key path; SSH-backed commands and SFTP uploads no longer require RouterOS password authentication when a key is configured.

### Security
- `ping`, `traceroute`, and `torch` built their RouterOS command by interpolating unvalidated string parameters and running it over SSH, so a value like `127.0.0.1; /system reboot` executed a second command. Because all three tools are read-only, this bypassed `allowedToolPatterns` scoping, the `run_command` allow/deny policy, the destructive-tool confirmation gate, and the audit log. Diagnostic commands are now assembled by a builder that validates command and parameter names, quotes every string value (escaping `\`, `"`, and `$`), and rejects control characters at the input schema as a validation error. Affects every published release; upgrade if any identity can call these tools.

## [1.10.0] - 2026-08-23

### Added
- **RouterOS CHR integration test harness.** `test/integration/` runs tool handlers against a real RouterOS instance — a Cloud Hosted Router booted in Docker via `docker-compose.test.yml` (QEMU, KVM-accelerated where available). The suite provisions a fresh CHR automatically (readiness poll + admin password setup) and covers REST response parsing, the full idempotency lifecycle (dry-run → create → already_exists → conflict → remove → not-found) for IP addresses, routes, firewall rules, DNS entries, VLANs, and VRRP instances, and the complete change-safety cycle (`plan_changes` → `apply_plan` → snapshot → `rollback_change`) against live state. A smoke sweep additionally runs every parameter-less RouterOS read tool (~50) against the live router, so new list/get tools are covered automatically; SSH-backed tools (`run_command`, `export_config`, `ping`) are exercised over their real transport, and one suite drives the full tool executor (retry, circuit breaker, snapshot + journal wiring). An opt-in second CHR (`docker compose --profile pair` + `MIKROMCP_ITEST_PAIR=1`; always on in CI) covers fleet operations — `list_routers` and `bulk_execute` fan-out across two genuinely distinct live routers. Runs via `npm run test:integration`; a new `Integration` GitHub Actions workflow runs it on demand (`workflow_dispatch` or the `integration` PR label). This closes the harness the v1.0 roadmap had deferred.

### Fixed
- `rollback_change` could not restore a set-menu singleton, and made things worse trying: `ip/dns`, `system/ntp/client`, `container/config`, and the pre-7.16 OVPN server have no `.id` and no semantic key, so the restore planner fell through to signature matching and emitted a `DELETE <path>/undefined` followed by a `PUT` that RouterOS rejects. Singletons are now detected structurally (at most one record per side, no `.id`) and restored as a whole-record `POST <path>/set`. The read-only `cache-used` and `dynamic-servers` fields join the runtime-field filter, since a whole-record write fails outright if it carries one. Reachable only since the singleton write fix above — before that, those tools could not write at all, so there was never anything to roll back.
- `manage_route` falsely reported a CONFLICT when re-adding an identical route: the idempotency check compared the record's `distance` (parsed to a number by the response parser) against a string with strict equality. Found by the new integration harness on its first run.
- `manage_ip_address` with `action=update` always reported `updated` (and re-sent `disabled`) even when nothing changed: the change detection compared the record's parsed boolean `disabled` against the string `"false"`. Also found by the integration harness.
- `manage_vrrp_instance` could never report `already_exists`: the idempotency check compared the record's `vrid` (parsed to a number) against a string, so every identical re-add threw a false CONFLICT. Same bug class as the two above, found by reviewing for the pattern.
- `manage_vlan` had the same false CONFLICT on an identical re-add (`vlan-id` parsed to a number, compared against a string). Confirmed and covered live by the integration harness.
- `manage_ovpn_server` with `action=disable` was a silent no-op on an enabled server: the state check compared the parsed boolean `enabled` field against the string `"yes"`, so the server always looked disabled. Enable/disable now use `isTrue()`; `set` no longer re-sends an unchanged `port`.
- `manage_ovpn_client` updates always re-sent (and reported a change for) an unchanged `port` — parsed number compared against a string.
- `manage_certificate` trust/untrust never recognised the current trust state (`trusted` compared against `"yes"`/`"no"` literals), so the idempotent short-circuit never fired.
- `manage_ntp_client` always reported (and re-applied) an `enabled` change even when the value already matched — parsed boolean compared against a stringified boolean.
- `manage_dns_settings` always reported (and re-applied) changes for unchanged `allow-remote-requests`, `max-udp-packet-size`, and `cache-size` — same comparison class, so every no-op call issued a phantom write. Found by a second audit pass; the non-boolean comparisons now go through a shared `sameValue()` helper next to `isTrue()` in the response parser so the rule lives in one place.
- `manage_ipsec_policy` never matched an existing policy: its composite key compared the parsed boolean `tunnel` against a string, so identical re-adds created duplicate IPSec policies and remove/enable/disable threw NOT_FOUND for policies that plainly exist.
- `manage_container_config` always reported (and re-applied) an unchanged `ram-high` — parsed number compared against a string.
- `get_ovpn_server` reported `enabled=undefined` on RouterOS 7.16+ (which sends `disabled` instead of `enabled`); it now derives the state through the same dialect detection as `manage_ovpn_server`.
- `list_connections` was completely broken: every call failed with HTTP 400. Queries carrying a `.proplist` were POSTed to the bare collection path, which RouterOS rejects — the REST client now targets the `/print` command endpoint. Found by the new read-tool smoke sweep on its first run; `list_connections` was the only tool using `.proplist`.
- A tool call naming an unknown `routerId` returned a generic `INTERNAL_ERROR` ("An unexpected internal error occurred") because the router registry threw a plain `Error`. It now returns a typed `NOT_FOUND` (`ROUTER_NOT_FOUND`) listing the available routers and pointing at `list_routers`.
- `manage_ovpn_server` enable/disable did not work on RouterOS 7.16+: that release replaced the singleton's `enabled` flag with per-instance `disabled`, so the tool read a field the device no longer sends and wrote a parameter the API rejects (`unknown parameter enabled`). The tool now detects which dialect the device speaks and reads/writes the matching field. Found while provisioning the OVPN server for the integration suite.
- `manage_dns_settings`, `manage_ntp_client`, and `manage_container_config` could never actually write: RouterOS set-menu singletons return no `.id`, so every non-dry-run change was PATCHed to `.../undefined` and failed with HTTP 500 (verified live against the CHR). Singleton writes now go through the `POST <path>/set` command endpoint. The pre-7.16 `manage_ovpn_server` write path had the same flaw and uses the same fix when the record carries no `.id`.
- `manage_ovpn_server` and `get_ovpn_server` acted on an arbitrary instance when a RouterOS 7.16+ router carried more than one OVPN server instance; they now throw a typed CONFLICT (`OVPN_SERVER_AMBIGUOUS`) naming the instances instead of silently picking the first.
- `manage_wifi_interface` always reported (and re-applied) a `disabled` change even when the value already matched — a parsed boolean compared against a string, the same bug class as the sweep above; `no_change` was unreachable. The `ssid` comparison had the numeric variant of the same bug (a purely numeric SSID parses to a number) and now goes through `sameValue()`.
- `manage_pppoe_client` updates always re-sent (and reported a change for) unchanged `add-default-route` and `dial-on-demand` flags — parsed booleans compared against `"yes"`/`"no"` literals.
- `manage_vlan`, `manage_ovpn_client`, and `manage_pppoe_client` could not find a resource with a purely numeric name (the parser turns a name like `"100"` into a number), so remove/enable/disable reported NOT_FOUND and identical re-adds mis-errored; identity matching now goes through `sameValue()`.

## [1.9.0] - 2026-08-16

SwOS support was contributed by [@f0086](https://github.com/f0086) — MikroMCP's first community feature contribution, and the first time the server reaches beyond RouterOS.

### Added
- **SwOS support (experimental).** Devices can now be declared with `deviceType: "swos"` in `routers.yaml` — MikroTik switch firmware, both SwOS and SwOS Lite (e.g. CSS326, CSS610-8P-2S+); `"swos-lite"` is accepted as an alias. These speak the `.b` HTTP API with digest auth instead of the RouterOS REST API, and the field-naming dialect is detected per field from the device's own response. MikroTik does not document that API: the schema is reverse-engineered and pinned to a CSS610-8P-2S+ on SwOS Lite 2.21, so other models decode best-effort (unrecognised keys are preserved under `_raw`) and writes should be dry-run first.
- `list_swos_endpoints` tool — lists the supported `.b` endpoints and their decoded field names (schema introspection, no device call)
- `get_swos_status` tool — identity, model, firmware, uptime, per-port link/speed/duplex, PoE mode/state/power, and SFP modules
- `get_swos_endpoint` tool — fetches and decodes any single `.b` endpoint; unknown keys are preserved under `_raw`
- `write_swos_blob` tool — merges fields into a `.b` endpoint and writes the whole blob back (the only write the firmware accepts). Defaults to `dryRun: true`, snapshots the pre-write blob, and is undoable via `rollback_change`. Untouched fields are re-sent byte-for-byte, and a field the device did not send is refused rather than injected, so a firmware that renames or drops a key fails loudly instead of writing junk.
- Firmware compatibility reporting for SwOS. `get_swos_status` and `write_swos_blob` compare the switch's model and firmware against the set the schema was validated on and report the verdict in `structuredContent.compatibility`; writes also name any wire keys the schema does not map. It warns rather than blocks — a version allow-list cannot be kept current for hardware the project has never seen, and the structural checks (a removed or renamed field is refused, an added one is preserved verbatim) already cover the drift that can be detected without one.
- Tools declare a `platform`; the executor and `bulk_execute` refuse to run a RouterOS tool against a switch and vice versa (`PLATFORM_MISMATCH`).

### Changed
- `check_router_health` now works on SwOS switches (reports firmware and uptime from `sys.b`); `list_routers` reports each device's `deviceType`.
- `rollback_change` restores SwOS writes by re-POSTing the exact pre-write blob.
- `snapshotPaths` accepts a function of the call's arguments, for tools whose write target is a parameter rather than a fixed path.
- mikromcp.com rebuilt around a cool brand ramp — teal `#2DD4BF` → cyan → blue → violet `#8B5CF6`, anchored on the logo teal. The page is now structured as alternating zones: full-bleed gradient colour fields for the hero and closing call to action, large rounded gradient panels for the problem statement and request pipeline, and plain ground between them. Geometric motifs (a fan of rounded squares, a node/edge mesh, radiating arcs) are authored as inline SVG in `site/src/components/Shapes.astro` rather than shipped as image assets, so they stay crisp and theme-aware. Feature tiles each sample a different span of the ramp; buttons are pills with a solid-white primary that holds up on a colour field. The orange accent is gone.
- mikromcp.com and docs.mikromcp.com share the ramp, and the docs header carries the same gradient rule, so the two read as one product.
- Landing page product facts (tool count, version, features, example prompts, FAQ) now come from a single source, `site/src/data/content.ts`; `/llms.txt` and `/llms-full.txt` are generated from it instead of being hand-maintained static files. Site documentation links point at docs.mikromcp.com rather than the GitHub wiki.
- `scripts/sync-version.mjs` also regenerates `site/src/data/version.ts`, so the version in the site footer follows `npm version` instead of being edited by hand (it had been stuck at v1.6.0 since the v1.6 release).
- The Open Graph share image is regenerated from the ramp and reads its tool count from `site/src/data/content.ts`, so it cannot state a different number from the page.

### Fixed
- SwOS writes are transported over `node:http` with a lenient parser: the CSS610 firmware terminates the status line of a POST response with a bare LF (`HTTP/1.0 200 OK\n`) instead of CRLF, which a strict parser rejects — reporting a write that had actually been applied as a failure. Verified against a CSS610-8P-2S+ on firmware 2.21. Note that this leniency is scoped to the SwOS client only: RouterOS connections still use a strict parser.
- A SwOS request that gets no response (the CSS610 firmware applies a POSTed `.b` blob without ever answering, and a longer wait does not help) is now classified as `ROUTER_TIMEOUT` with code `SWOS_REQUEST_TIMEOUT` instead of a generic internal error. For writes this triggers the existing ambiguous-outcome handling — the caller is told the change may already have been applied and to verify switch state before retrying, and the write is explicitly not retryable. Read timeouts stay retryable. The client timeout is now injectable for tests.
- Stale tool count corrected across the landing page, `/llms.txt`, `/llms-full.txt`, and the wiki pages published to docs.mikromcp.com (`Available-Tools`, `Connecting-to-AI-Assistants`, `Development`, `Getting-Started`, `RouterOS-API-Setup`) — the site had been stuck at 117.
- `ROADMAP.md` and `docs/wiki/Roadmap.md` stopped at v1.6.0; v1.7 and v1.8 are now documented, so the published roadmap reflects shipped releases.
- `test/unit/docs/tool-count-sync.test.ts` now also covers the landing page and the wiki pages that state a current tool count; a new `site-version-sync.test.ts` checks the site footer version and README badge against `package.json`.

## [1.8.0] - 2026-07-21

### Security
- HTTP transport hardening: `GET /metrics` now requires a bearer token when any identities are configured (was fully unauthenticated); 401 responses carry a `WWW-Authenticate: Bearer` header; Streamable HTTP sessions are bound to the identity that created them (a token can no longer drive another identity's session) and idle sessions are evicted after 30 minutes (previously the session map grew unbounded); token lookups are cached by `sha256(token)` so bcrypt runs once per token instead of on every request; and non-integer numeric env vars (`MIKROMCP_PORT`, body/rate/ssh/retention) now fail fast with a clear configuration error instead of silently becoming `NaN`.
- `allowedToolPatterns` in `identities.yaml` used prefix-only matching: it took the text before the first `*`, so a pattern like `*_wifi` had an empty prefix and silently allowed **every** tool. Matching now uses a proper anchored glob, so leading/mid-string wildcards (`*_wifi`, `manage_*_rule`) behave correctly.
- `run_command`'s deny-list guard was trivially bypassable: it matched patterns against the raw command string, so ROS7 slash-path syntax (`/system/reboot`), whitespace/case variation, command chaining (`:put 1; /system reboot`), and `:execute`/`:parse` indirection all slipped past. The guard now normalizes each command (path and space separators treated equally) and checks every `;`/newline-separated segment; `:execute`/`:parse` are denied by default. Documented explicitly as best-effort defense-in-depth, not an authorization boundary.
- TLS certificate fingerprint pinning (`tls.fingerprint` in `routers.yaml`) was a silent no-op: it was enforced via `tls.checkServerIdentity`, which Node ignores when `rejectUnauthorized` is false — exactly the self-signed setup the docs recommend pinning for. Pinning is now enforced in the connection layer (post-handshake `fingerprint256` check that destroys the socket on mismatch), so it holds regardless of `rejectUnauthorized`.

### Changed
- Tool risk annotations audited against a written rubric (destructive = removes resources, changes the authentication/authorization surface, or can sever connectivity/running services). `manage_user`, `manage_user_group`, `manage_script`, `run_script`, `manage_container`, `manage_vrrp_instance`, `manage_mangle_rule`, `manage_ipsec_policy`, `manage_dhcp_server`, `manage_wifi_interface`, `manage_package`, `manage_routing_rule`, `manage_routing_table`, `manage_dns_settings`, `manage_interface_list`, `manage_interface_list_member`, `manage_address_list_entry`, and `manage_wireguard_interface` are now `destructiveHint: true` (they gate confirmation, maintenance windows, and circuit-breaker tripping). `fetch_url` is no longer marked read-only (POSTs have side effects and `outputFile` writes to the router) and both `fetch_url` and `bandwidth_test` are marked open-world. `export_config` is no longer read-only (it writes a file when `file` is set). `bandwidth_test` no longer auto-retries and its `duration` cap dropped from 30s to 20s (it collided with the 30s REST timeout). A tool may now set `retryable: false` to opt a read tool out of automatic retry.
- `upload_file` now prefers SFTP (encrypted, over the existing SSH channel) and only falls back to plaintext FTP when SFTP is unavailable, avoiding sending router credentials and file contents in the clear. The result reports which transport was used; the FTP path is labeled as plaintext.
- Confirmation tokens (single-tool and fleet `bulk_execute`) are now self-verifying HMACs: validity is recomputed from the current call and secret rather than looked up in an in-memory pending map, so a token issued before a server restart still verifies afterward and the HMAC secret is actually load-bearing. Single-use replay protection is kept via an in-memory cache (single-instance; multi-instance replay within the TTL is a documented limitation).

### Fixed
- `bulk_execute` tag targeting now matches routers carrying **ALL** requested tags, as the schema documents (it previously matched ANY tag, over-targeting destructive fan-outs). Fanned-out calls also run through the full per-router safety stack — maintenance-window enforcement, per-router circuit breakers, and read-tool retry — which direct calls already had but the fleet path skipped.
- `get_file_content` now caps returned content at 65536 characters (with a truncation marker and `truncated`/`totalLength` in `structuredContent`) so a large file can't blow up the client context, and `list_connections` requests only the fields it renders to shrink large conntrack payloads.
- When a write tool fails with an ambiguous outcome (router timeout or unreachable), the error's suggested action now warns that the write may already have been applied and to verify router state before retrying, instead of implying a blind retry is safe.
- Fleet tools (`skipRouterContext`) received `null`-cast router-scoped capabilities; a tool that mistakenly touched `routerClient`/`sshClient`/`ftpClient`/`routerConfig` crashed with an opaque `TypeError`. These now raise a typed `FLEET_CONTEXT_UNAVAILABLE` error explaining to target a specific router.
- The REST connection pool keyed clients by router id only, so a client cached with old credentials kept being reused after credentials rotated. Clients are now also keyed by a credential hash and rebuilt (old one closed) when credentials change.
- `rollback_change`/snapshots are substantially safer: snapshots now store only restorable configuration (dynamic router-generated records excluded, runtime/counter fields like `bytes`/`packets`/`rx-byte`/uptime stripped), so counters no longer produce spurious diffs and read-only fields are never written back and rejected mid-restore. Semantic-key diffing falls back to whole-record matching when the key is not unique within a side (e.g. multiple uncommented firewall rules that previously collapsed to one and scheduled the rest for deletion). Order-sensitive paths (firewall filter/nat/mangle, routing rules) now emit a warning that rule order is not restored, and deleted users are never recreated (passwords aren't in snapshots) — a warning is returned instead.
- HTTP request bodies and SSH command output are now decoded once over the full byte stream instead of per chunk, so multi-byte UTF-8 characters split across chunk boundaries are no longer corrupted into replacement characters.
- SSH command timeouts (`run_command`, inline `export_config`) now reject with an `ETIMEDOUT` error instead of silently resolving with partial (or empty) output as if the command had succeeded — the command may still be running on the router, so the caller is told to verify.
- Maintenance windows spanning midnight (e.g. `22:00`–`02:00`) never matched, so destructive operations were blocked around the clock on routers configured with an overnight window. Overnight windows are now supported: `days` names the day the window opens and the window wraps past midnight into the following day.
- Boolean record fields (`disabled`, `running`, `dynamic`, `active`, …) are parsed into real JS booleans by the REST client, but several idempotency checks compared them against the string `"true"` — which is always false — so `enable` actions on `manage_scheduled_job`, `manage_firewall_rule`, `manage_mangle_rule`, `manage_routing_rule`/`manage_routing_table`, `manage_package`, and the `manage_ip_address` add idempotency check silently reported "no change" without applying anything. All boolean-field comparisons now go through a shared `isTrue()` helper. `RouterOSRecord` values are now typed `string | number | boolean` to reflect the parser's output.
- Numeric parsing kept 64-bit RouterOS counters (e.g. `rx-byte` above 2^53) as JS numbers, silently losing precision. Unsafe integers now stay strings.

## [1.7.0] - 2026-07-14

### Added
- `list_routers` tool — read-only enumeration of the routers configured in `routers.yaml` (id, host, port, TLS status, tags, ROS version, and which is the default), so MCP clients can discover valid `routerId` values and tags for targeting other tools (including `bulk_execute`) without opening the config file. Reflects local config only — no RouterOS API call and no credentials in the response; results are scoped to the caller's `allowedRouters` ([#53](https://github.com/AliKarami/MikroMCP/issues/53))

## [1.6.1] - 2026-07-11

### Fixed
- `get_log`'s `sinceMinutes` filter now recognises RouterOS full-date timestamps (`YYYY-MM-DD HH:MM:SS`), which routers use for entries older than the current day. Previously these timestamps were unparseable and kept regardless of the time window, so `sinceMinutes` appeared to have no effect on logs spanning multiple days ([#45](https://github.com/AliKarami/MikroMCP/issues/45))
- `get_log`'s `sinceMinutes` window is now measured against the router's own clock instead of the MikroMCP host clock. When the host and router were in different timezones, the window was offset by the difference; the tool now reads `system/clock` (only when `sinceMinutes` is set) and falls back to the host clock if it is unavailable
- All 44 `list_*` tools now serialize their rows into the human-readable `content` field (one compact `key=value` line per record) instead of returning only a summary count. Clients that render only `content` (not `structuredContent`) previously saw no itemized data — e.g. `list_firewall_rules` returned "Full records in structuredContent." with no rows. `structuredContent` still carries the full untruncated records ([#46](https://github.com/AliKarami/MikroMCP/issues/46))

## [1.6.0] - 2026-05-30

### Added
- `MIKROMCP_DEFAULT_ROUTER` environment variable — sets the router used when a tool call omits `routerId`
- MikroMCP usage skill (`skills/mikromcp/`) — a progressive-disclosure Claude Code skill for driving the tools safely (tool selection, dry-run/confirm/rollback flows, fleet ops, error recovery) with curated links to official MikroTik documentation. See `docs/wiki/Using-the-Skill.md`.
- MCP server now sends a concise `instructions` string in the initialize response (safety nudge: dry-run writes, confirmation tokens, prefer dedicated tools over `run_command`) so any client gets baseline guidance even without the usage skill

### Changed
- `routerId` is now optional on every router-scoped tool. When omitted, the server resolves it from `MIKROMCP_DEFAULT_ROUTER`, or the sole configured router when exactly one exists; otherwise it returns a `MISSING_ROUTER_ID` error listing available routers
- Slimmed the advertised tool catalog (`tools/list`) by reusing shared schema-field definitions and tightening the longest tool descriptions — roughly 14% fewer tokens per catalog with no change to tool behaviour
- List tools now return a concise summary in their text `content`; full per-item detail remains in `structuredContent`, avoiding duplicate payloads across both result fields
- `mikromcp init` now prompts whether to set the configured router as the default (`MIKROMCP_DEFAULT_ROUTER`), writes it into `.env` accordingly (active when accepted, commented-out otherwise), shows the choice in the summary, and points to the usage skill in its next-steps
- `mikromcp doctor` now validates default-router resolution (errors if `MIKROMCP_DEFAULT_ROUTER` names an unknown router, notes the implicit sole-router default, warns when multiple routers have no default) and checks whether the usage skill is installed
- Internal: extracted a shared `paginate()` helper for client-side pagination, a shared `toolError()` handler-error wrapper, and made the circuit breaker `state` getter side-effect-free (the open→half-open transition is now explicit). No user-facing behaviour change.

### Fixed
- Audit log redaction now recurses into arrays, so secrets nested in step arrays (e.g. `apply_plan` / `bulk_execute` step params) are stripped instead of leaking
- `manage_firewall_rule` idempotency now compares `src-address`, `dst-address`, and `protocol` in addition to chain/action/ports — previously rules differing only by address or protocol were treated as identical (returned `already_exists`) instead of raising a `CONFLICT`
- `bulk_execute` now takes config snapshots and writes journal entries for destructive sub-operations, matching single-router write tools (enables rollback of fleet changes)

---

## [1.5.0] - 2026-05-28

### Added
- `manage_dns_settings` tool — write upstream servers, cache TTL, allow-remote-requests
- `delete_file` tool — delete a file from the router filesystem by name
- `manage_ipsec_policy` tool — add/remove/enable/disable IPSec policies
- `manage_wireguard_interface` tool — add/remove/enable/disable WireGuard interfaces
- `get_container_config` tool — read global container registry/RAM/veth config
- `manage_container_config` tool — write global container config settings
- `list_container_envs` tool — list container environment variable entries
- `manage_container_env` tool — add/remove container environment variables
- `list_container_mounts` tool — list container volume mount definitions
- `manage_container_mount` tool — add/remove container volume mounts
- `bandwidth_test` tool — run RouterOS bandwidth test to a remote btest server
- `fetch_url` tool — send HTTP/HTTPS request from the router using /tool/fetch
- `list_connections` tool — list active firewall connection tracking entries
- `list_interface_lists` tool — list all interface lists
- `manage_interface_list` tool — add/remove interface lists
- `manage_interface_list_member` tool — add/remove interfaces from interface lists
- `list_ppp_profiles` tool — list PPP profiles including built-in defaults
- `manage_ppp_profile` tool — add/update/remove PPP profiles

### Fixed
- `fetch_url` — RouterOS requires `http-method` in lowercase; uppercase values (`GET`/`POST`) were rejected with HTTP 400
- `fetch_url` — added `output=user` for inline body response; fixed file-save mode to use `output=file` + `dst-path` (was incorrectly setting `output=<filepath>`)
- `fetch_url` — RouterOS `/tool/fetch` returns a streaming array of progress sections; handler now finds the `finished` section and reads `code` (HTTP status) and `data` (body) from it

---

## [1.4.0] - 2026-05-24

### Added
- `list_user_groups` — list local user groups with policy bitmask (`/user/group`)
- `manage_user_group` — create, update, or remove user groups; idempotent by name; update action changes the policy string
- `get_upgrade_status` — check RouterOS and routerboard firmware upgrade availability and current channel
- `manage_upgrade` — trigger a package update check (`action=check`) or install an upgrade (`action=install`, destructive, reboots)
- `create_backup` — create a binary router config backup file with optional encryption password
- `export_config` — export running config as a RouterOS script text (`/export`); compact mode supported; optionally save to router file
- `list_log_rules` — list system logging rules with topic substring and action name filters
- `manage_log_rule` — add, remove, enable, or disable log rules; idempotent by topics+action composite key
- `list_log_actions` — list log action targets (memory, disk, remote syslog, etc.) with type filter
- `manage_log_action` — add or remove log action targets; idempotent by name; type required for add
- `manage_ntp_client` — configure NTP client: enable/disable, set servers, mode, and VLAN source interface; complements `get_ntp_settings`

---

## [1.3.0] - 2026-05-24

### Added
- `list_pppoe_clients` — list PPPoE client interfaces with connection state; filters by parent interface and status (connected/disconnected/all); supports pagination
- `manage_pppoe_client` — add, update, or remove PPPoE client interfaces (idempotent by name+interface+user for add; no_change guard on update; password always written when provided since RouterOS does not expose it in GET)
- `list_ovpn_clients` — list OpenVPN client interfaces with connection state and remote endpoint; supports pagination
- `manage_ovpn_client` — add, update, or remove OpenVPN client interfaces (idempotent by name+connectTo for add; no_change guard on update; certificate and credential references)
- `get_ovpn_server` — read OpenVPN server configuration (port, mode, protocol, certificate, cipher, auth, enabled state)
- `manage_ovpn_server` — enable/disable the OpenVPN server or update its configuration (port, mode, protocol, certificate, cipher, auth); enable/disable are idempotent; set returns no_change when all fields already match

---

## [1.2.0] - 2026-05-23

### Added
- `manage_vlan` — add, remove, enable, or disable VLAN interfaces (idempotent by name; supersedes `create_vlan`)
- `list_ip_pools`, `manage_ip_pool` — IP address pool tools (renamed from `list_dhcp_pools`/`manage_dhcp_pool`; pools serve any subsystem, not only DHCP)
- `manage_dhcp_lease` — convert dynamic DHCP leases to static or remove leases (idempotent by MAC address; make-static is a no-op when lease is already static)
- `list_dhcp_clients`, `manage_dhcp_client` — DHCP client configuration per interface (which interfaces obtain IP via DHCP)
- `list_ip_services`, `manage_ip_service` — view and enable/disable RouterOS IP services (api, api-ssl, ssh, telnet, www, www-ssl, winbox, ftp; port changes excluded to prevent lockout)

### Changed
- `list_dhcp_leases` gains `leaseType` filter (`dynamic`, `static`, `all`) to distinguish lease types
- `list_dhcp_servers` gains `offset` parameter for consistent pagination across all list tools

### Removed
- `create_vlan` — replaced by `manage_vlan` which covers the full interface lifecycle
- `list_dhcp_pools`, `manage_dhcp_pool` — renamed to `list_ip_pools`, `manage_ip_pool`

---

## [1.1.0] - 2026-05-22

### Added
- `GET /healthz` endpoint on the HTTP transport for container liveness/readiness probes (unauthenticated, not rate-limited).
- `GET /metrics` Prometheus endpoint exposing per-tool call counters (`mikromcp_tool_calls_total`).
- `bulk_execute` can now fan out destructive tools when given a fleet confirmation token (two-step HMAC flow; requires `MIKROMCP_CONFIRMATION_SECRET`).
- `MIKROMCP_SNAPSHOT_RETENTION_DAYS` (default 30) — config snapshots older than this are pruned at server startup.
- Expanded snapshot semantic keys so `rollback_change` produces in-place updates (instead of delete-then-create) for certificates, files, VRRP, DHCP servers, IPSec peers, IP pools, simple queues, netwatch entries, and users.

### Changed
- Server version is derived from `package.json` (generated `src/version.ts`) instead of a hardcoded string.
- Snapshot, write-journal, and audit-log file writes are now asynchronous (non-blocking).

### Fixed
- Read tools now retry on transient HTTP 5xx / timeout / busy responses (the retry engine previously honoured only raw network errors).
- Circuit breaker half-open state now admits a single recovery probe at a time.
- `apply_plan` records real per-step duration in the write journal, and its sub-steps now run through the per-router circuit breaker so a plan fails fast against a router known to be down.
- Audit log and write journal now redact VPN/crypto secrets (WireGuard private keys, IPSec PSK, SNMP community strings).
- `MIKROMCP_AUDIT_LOG_PATH` set via `~/.mikromcp/.env` now activates the audit file sink (it was read before dotenv loaded and silently ignored).
- HTTP rate-limiter no longer leaks memory — stale per-IP windows are swept periodically.
- The pooled RouterOS REST client is now evicted after a router authentication failure.
- `bulk_execute` fleet operations are now written to the audit log (previously produced no audit trail).
- `mikromcp init` now writes empty `allowedRouters`/`allowedToolPatterns` (the documented "all" sentinel) instead of `["*"]`, which silently denied access to every router.

### Removed
- Unused `pagination` configuration block.

---

## [1.0.10] - 2026-05-20

### Fixed
- MCP Registry name casing corrected to `io.github.AliKarami/mikromcp` (was lowercase, causing 403 on publish).
- MCP Registry description trimmed to satisfy 100-character validation limit.

---

## [1.0.9] - 2026-05-20

### Added
- MCP Registry metadata and GitHub Actions publishing via `mcp-publisher` OIDC.

### Changed
- Add npm `mcpName` ownership marker for `io.github.alikarami/mikromcp`.

---

## [1.0.8] - 2026-05-20

### Fixed
- Suppress dotenv v17 stdout output in stdio transport (dotenv 17 writes to stdout on load, which corrupted the JSON-RPC stream)

---

## [1.0.7] - 2026-05-20

### Fixed
- `mikromcp init`: default router port to 80, set `rejectUnauthorized: false`, quote YAML string values to prevent parse errors

---

## [1.0.6] - 2026-05-20

### Fixed
- `mikromcp init`: overwrite `.env` instead of appending when re-running; warn upfront if config files already exist

---

## [1.0.5] - 2026-05-20

### Added
- `mikromcp update` CLI command — self-updates the installed package via npm

---

## [1.0.4] - 2026-05-20

### Fixed
- `mikromcp init`: add transport selection prompt; collect and write router credentials to `.env`

### Changed
- README quick-start rewritten for the `npm install / init / doctor` workflow

---

## [1.0.3] - 2026-05-20

### Fixed
- Default all config paths to `~/.mikromcp/` for consistent behaviour across install methods

---

## [1.0.2] - 2026-05-20

### Fixed
- Remove unused `platform` import and stray `data` parameter; add `lint` + `typecheck` to `npm test`

---

## [1.0.1] - 2026-05-20

### Fixed
- Bundle all dependencies for pkg binary and stub `node:sqlite`; use separate tsup config for pkg binaries to avoid native-addon conflicts
- Normalize `repository.url` to `git+https` format for npm provenance

---

## [1.0.0] - 2026-05-20

Initial stable release.

### Added
- 60+ RouterOS management tools across: system, interfaces, IP, DHCP, DNS, routing, firewall, IPSec, WireGuard, WiFi, VLANs, certificates, users, files, containers, queues, scripts, scheduler, and diagnostics
- stdio and HTTP/SSE transports
- Per-router circuit breaker and retry engine
- Role-based access control via `config/identities.yaml`
- HMAC confirmation tokens for destructive operations
- NDJSON audit log
- `mikromcp init` and `mikromcp doctor` CLI commands
- Docker image and pre-built binaries via CI release pipeline
