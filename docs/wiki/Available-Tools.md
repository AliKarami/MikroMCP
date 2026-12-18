# Available Tools

All 140 tools exposed by MikroMCP. Each router-scoped tool accepts a `routerId` parameter (string) matching an entry in your `routers.yaml`. `routerId` is optional: when omitted, the server uses `MIKROMCP_DEFAULT_ROUTER`, or the sole configured router when only one exists.

Read tools are safe to call freely — they carry auto-retry with exponential backoff. Write tools are idempotent unless noted, and all write tools support `dryRun: true` to preview changes without applying them. Every write-tool response states what happened in an `applied` boolean: `true` when the call ran its write path, `false` on a dry run — and a dry run's text always starts with `NOT APPLIED — dry run only. Pass dryRun: false to write this change.`, so a preview cannot be mistaken for a write. Note that `write_swos_blob` and the SwOS maintenance tools default to `dryRun: true` (preview first); the RouterOS write tools default to `false`.

---

## System

### `get_system_status` — Read

CPU load, memory, uptime, firmware version, and router identity in one call. The `health` section is a list with one entry per sensor the router reports (`name`, `value`, and the unit in `type`, such as `cpu-temperature`, `31`, `C`); a router without sensors, such as a CHR, returns an empty list.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `sections` | string[] | `["all"]` | Sections to include: `resource`, `identity`, `license`, `routerboard`, `health`, `clock`, or `all` |

**Example prompt:** "What's the CPU and memory usage on core-01?"

**Example prompt (health):** "What is the CPU temperature and supply voltage on core-01?"

---

### `get_system_clock` — Read

Read the current date, time, and timezone from the router.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |

**Example prompt:** "What time does edge-01 think it is?"

---

### `set_system_clock` — Write · Destructive · Idempotent

Set the system date, time, and/or timezone. Returns `already_set` if no change is needed.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `date` | string | — | RouterOS date format: `jan/02/2006` |
| `time` | string | — | RouterOS time format: `15:04:05` |
| `timeZoneName` | string | — | IANA timezone name e.g. `Europe/London`, `UTC` |
| `dryRun` | boolean | `false` | Preview changes without applying |

At least one of `date`, `time`, or `timeZoneName` must be provided.

**Example prompt:** "Set the timezone on core-01 to Europe/Helsinki."

---

### `reboot` — Write · Destructive

Trigger a controlled router reboot with an optional delay. Use this instead of `run_command` for reboots — `run_command`'s built-in deny list blocks `/system reboot` commands.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `delay` | integer | `0` | Seconds before rebooting (0–3600). `0` reboots now; above `0` adds a one-shot `mikromcp-reboot` scheduler entry whose first run is set from the router clock to now + `delay` — calling again replaces it, removing it cancels the reboot |
| `dryRun` | boolean | `false` | Preview without executing |

**Example prompt:** "Schedule a reboot of edge-01 in 5 minutes."

---

### `run_command` — Write · Destructive

Execute an arbitrary RouterOS console command via SSH. Protected by a configurable allow/deny policy. Output is capped at 4000 characters. Use dedicated tools (`reboot`, etc.) for controlled operations — prefer this only for gaps in tool coverage. Journaled for audit like every write (see `list_journal`), but **never snapshotted**: arbitrary commands touch unknown config sections, so it cannot be rolled back via `rollback_change` — note the manual undo command yourself when writing through it.

### `run_command` — Write · Destructive

Execute an arbitrary RouterOS console command via SSH. Protected by a configurable allow/deny policy. Output is capped at 4000 characters. Use dedicated tools (`reboot`, etc.) for controlled operations — prefer this only for gaps in tool coverage. Journaled for audit like every write (see `list_journal`), but **never snapshotted**: arbitrary commands touch unknown config sections, so it cannot be rolled back via `rollback_change` — note the manual undo command yourself when writing through it.

`dryRun` checks the allow/deny policy and nothing else. The result says so (`validated: "policy"`, `syntaxChecked: false`, and the text starts with a reminder): the syntax, the names the command refers to and what a `[find ...]` would match are not checked, so a dry run that passes does not show the command will work. A malformed command, for example a port name containing brackets that is not quoted, passes a dry run and may do nothing when run.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `command` | string | — | RouterOS console command |
| `dryRun` | boolean | `false` | Validate allow/deny policy without executing |

**Allow/deny policy:** Per-router `cmdAllow`/`cmdDeny` lists in `routers.yaml` take precedence; `MIKROMCP_CMD_ALLOW` / `MIKROMCP_CMD_DENY` env vars apply globally. Built-in deny list blocks `/system reboot*` and other destructive commands.

**Requires `ssh` policy** on the RouterOS user group.

**Example prompt:** "Run `/ip route print detail` on core-01."

---

## Packages

### `list_packages` — Read

List installed RouterOS packages with version and enabled status.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `name` | string | — | Filter by exact package name |

**Example prompt:** "Which packages are installed on core-01 and are any disabled?"

---

### `manage_package` — Write · Destructive · Idempotent

Enable or disable a RouterOS package. Changes take effect only after a router reboot — use `reboot` to apply. No-op if already in the target state.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `enable` \| `disable` | — | Operation to perform |
| `name` | string | — | Package name |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Disable the `ipv6` package on edge-01, then reboot."

---

## Upgrade

### `get_upgrade_status` — Read

Check available RouterOS/firmware upgrades, current channel, and routerboard firmware versions.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router identifier |

**Example prompt:** "Is there a RouterOS upgrade available for router core-sw?"

---

### `manage_upgrade` — Write · Destructive

Trigger a RouterOS package update check or start an upgrade installation. The `install` action causes a router reboot.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router identifier |
| `action` | enum | — | `check` (non-destructive) or `install` (destructive, reboots) |
| `dryRun` | boolean | false | Preview without executing |

**Example prompt:** "Check for RouterOS upgrades on router border-r1, then install if a newer version is available"

---

## Backup & Config Export

### `create_backup` — Write · Destructive

Create a binary RouterOS configuration backup file on the router filesystem. Optionally encrypt it. Prefer `passwordSecret`: it names a `MIKROMCP_SECRET_<NAME>` on the server that is bound to the router by its `secrets` list in `routers.yaml`, so the password never enters the conversation or the client's tool history. A literal `password` is redacted from MikroMCP's audit log and journal, but stays in the client's history. A secret that is not bound to the router (`BACKUP_SECRET_NOT_BOUND`), or whose variable is unset or empty (`BACKUP_SECRET_MISSING`), is refused, in a dry run too, so a dry run shows that the secret resolves. The result reports `encrypted` and never the password.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router identifier |
| `name` | string | `backup` | Backup file name (without .backup extension) |
| `password` | string | — | Literal encryption password; prefer `passwordSecret` |
| `passwordSecret` | string | — | Name of a router-bound `MIKROMCP_SECRET_<NAME>` to encrypt with (`[A-Z0-9_]+`); not with `password` |
| `dryRun` | boolean | false | Preview without creating |

**Example prompt:** "Create an encrypted backup named 'pre-upgrade' on router home-gw using the BACKUP password secret"

---

### `export_config` — Write · Destructive

Export the running RouterOS configuration as a RouterOS script (equivalent to `/export`). Returns the full config text inline, or saves to a router file.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router identifier |
| `compact` | boolean | false | Export only non-default settings |
| `file` | string | — | Save to a router file instead of returning inline (filename without extension) |

**Example prompt:** "Export the full running config from router core-sw as a script"

---

## Scripts

### `list_scripts` — Read

List RouterOS scripts with optional name filter.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `name` | string | — | Filter by script name (substring match) |

**Example prompt:** "List all scripts on core-01 that have 'backup' in the name."

---

### `manage_script` — Write · Destructive · Idempotent

Add, update, or remove a RouterOS script. `add` throws `CONFLICT` if a script with the same name already exists; `update` throws `NOT_FOUND` if it does not.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `update` \| `remove` | — | Operation to perform |
| `name` | string | — | Script name (idempotency key) |
| `source` | string | — | Script body (required for `add` and `update`) |
| `comment` | string | — | Optional comment |
| `dontRequirePermissions` | boolean | — | Allow script to run without elevated permissions |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Create a script named 'daily-log-clear' on core-01 that clears the system log."

---

### `run_script` — Write · Destructive

Execute a named RouterOS script. Fire-and-forget — the script runs asynchronously and output is written to the router system log. Use `get_log` after calling this tool to see results.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `name` | string | — | Name of the script to execute |

**Example prompt:** "Run the 'daily-log-clear' script on core-01 and show me the resulting log entries."

---

## Scheduler

### `list_scheduled_jobs` — Read

List RouterOS scheduler entries with next-run time, interval, and disabled state.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `name` | string | — | Filter by exact job name |

**Example prompt:** "Show all scheduled jobs on core-01."

---

### `manage_scheduled_job` — Write · Destructive · Idempotent

Add, update, remove, enable, or disable a RouterOS scheduler entry. `add` throws `CONFLICT` if the name already exists; `update` throws `NOT_FOUND` if it does not.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `update` \| `remove` \| `enable` \| `disable` | — | Operation to perform |
| `name` | string | — | Job name (idempotency key) |
| `onEvent` | string | — | Script name or inline command to run (required on `add`) |
| `startDate` | string | — | Start date (e.g. `jan/01/2000`) |
| `startTime` | string | — | Start time (e.g. `00:00:00`) |
| `interval` | string | — | Run interval (e.g. `00:05:00` for every 5 minutes) |
| `comment` | string | — | Optional comment |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Schedule the 'daily-log-clear' script to run every day at 03:00 on core-01."

---

## Files

### `list_files` — Read

List files on a MikroTik router filesystem. Supports filtering by name and type.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `name` | string | — | Filter by file name (substring match) |
| `type` | string | — | Filter by file type (e.g. `script`, `backup`, `package`) |

**Example prompt:** "List all backup files on core-01."

---

### `get_file_content` — Read

Read a text file's contents from a MikroTik router. Only suitable for text files — binary files will return garbled content. Content is capped at 65536 characters; larger files are truncated with a marker and `structuredContent.truncated: true` (plus `totalLength`).

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `name` | string | — | Exact file name on the router (e.g. `flash/script.rsc`) |

**Example prompt:** "Show me the contents of flash/my-script.rsc on core-01."

---

### `upload_file` — Write · Destructive

Upload a text file to a MikroTik router. Overwrites if the file already exists. Prefers **SFTP** (encrypted, over SSH) and falls back to plaintext **FTP** only if SFTP is unavailable; the result's `structuredContent.transport` reports which was used.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `name` | string | — | Target filename on the router (e.g. `flash/my-script.rsc`) |
| `content` | string | — | File content to upload (text only) |
| `dryRun` | boolean | `false` | Validate connectivity (SFTP, then FTP) without writing the file |

**Requires `ssh` policy** (recommended, for SFTP) or `ftp` policy on the RouterOS user group.

**Example prompt:** "Upload this RouterOS script to core-01 as flash/my-script.rsc."

---

## Containers

### `list_containers` — Read

List RouterOS containers with image, status, and resource usage.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |

**Example prompt:** "List all containers running on core-01."

---

### `manage_container` — Write · Destructive · Idempotent

Create, start, stop, or remove a RouterOS container. Idempotent by `name`.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `create` \| `start` \| `stop` \| `remove` | — | Operation to perform |
| `name` | string | — | Container name (idempotency key) |
| `remoteImage` | string | — | Image to pull (required for `create`, e.g. `alpine:latest`) |
| `interface` | string | — | veth interface to attach (required for `create`; must already exist in RouterOS) |
| `rootDir` | string | — | Root directory for the container's files |
| `envlist` | string | — | RouterOS environment list name (manage its entries with `manage_container_env`) |
| `comment` | string | — | Optional comment |
| `dryRun` | boolean | `false` | Preview without applying |

Mounts are managed separately with `manage_container_mount`.

**Example prompt:** "Stop the container named 'mon-agent' on core-01."

---

## Interfaces

### `list_interfaces` — Read

List network interfaces with optional filtering and pagination.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `type` | `ether` \| `vlan` \| `bridge` \| `bonding` \| `wireguard` \| `gre` \| `all` | `all` | Filter by interface type |
| `status` | `up` \| `down` \| `all` | `all` | Filter by running status |
| `macAddress` | string | — | Filter by exact MAC address (case-insensitive) |
| `includeCounters` | boolean | `false` | Include traffic counters (tx-byte, rx-byte, etc.) |
| `limit` | integer | `100` | Results per page (1–500) |
| `offset` | integer | `0` | Pagination offset |

**Example prompt:** "Show me all running interfaces on core-01."

---

### `manage_vlan` — Write · Destructive · Idempotent

Add, remove, enable, or disable a VLAN sub-interface. Idempotent by `name`. `add` returns `already_exists` when the interface already exists with matching config; throws `CONFLICT` if it exists with different config.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `remove` \| `enable` \| `disable` | — | Operation to perform |
| `name` | string | — | Interface name — idempotency key. `add`: letters/digits/`.`/`-`/`_`, max 64 chars; `remove`/`enable`/`disable`: any existing name verbatim |
| `vlanId` | integer | — | VLAN ID (1–4094); required for `add` |
| `parentInterface` | string | — | Parent interface (e.g. `ether1`); required for `add` |
| `mtu` | `number` | `1500` | MTU size (68–9000; applies on add only) |
| `disabled` | `boolean` | `false` | Create the VLAN in disabled state (add only) |
| `comment` | string | — | Optional comment |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Create VLAN 100 on ether1 of core-01 named vlan100, then disable it for maintenance."

---

## Bridge

### `list_bridges` — Read

List bridge interfaces and their port members.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `limit` | integer | `100` | Results per page (1–500) |
| `offset` | integer | `0` | Pagination offset |

**Example prompt:** "List all bridges on core-01 and show which ports are members."

---

### `manage_bridge` — Write · Destructive · Idempotent

Create, update, or remove a bridge interface, and turn bridge VLAN filtering on or off. `create` returns `already_exists` if the bridge already exists (`CONFLICT` if `vlanFiltering` is given and differs); `update` returns `no_change` when nothing differs and `NOT_FOUND` for a missing bridge.

Enabling `vlanFiltering` is the classic management lock-out: traffic to the router's own address on the bridge stops unless the bridge itself is a tagged member of the management VLAN (for a VLAN interface on the bridge) or the management VLAN is untagged with a PVID that matches the bridge's. Configure the VLAN table (`manage_bridge_vlan`) and port PVIDs (`manage_bridge_port`) first and enable filtering last. The dry run and the real result of an `update` that enables it carry `warnings`: a general lock-out warning, plus specific gaps found in the current setup (no static bridge VLAN entries; a VLAN interface on the bridge whose VLAN does not list the bridge as tagged; ports whose PVID does not reach an address on the bridge).

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `create` \| `update` \| `remove` | — | Operation to perform |
| `name` | string | — | Bridge interface name. `create`: letters/digits/`.`/`-`/`_`, max 64 chars; `update`/`remove`: any existing name verbatim |
| `vlanFiltering` | boolean | — | Turn bridge VLAN filtering on or off (`create`/`update`) |
| `comment` | string | — | Optional comment (`create`/`update`) |
| `disabled` | boolean | — | Disable the bridge. `create`: defaults to `false`; `update`: unchanged when omitted |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Dry-run enabling VLAN filtering on bridge1 on core-01 and tell me whether I would lose access to the router."

---

### `manage_bridge_port` — Write · Destructive · Idempotent

Add, update, or remove an interface as a bridge port, and set its VLAN-filtering port settings. `add` returns `already_exists` if the interface is already a member with the requested settings (`CONFLICT` if a given `pvid`/`frameTypes`/`ingressFiltering` differs; use `update`). `update` returns `no_change` when nothing differs and `NOT_FOUND` when the interface is not a port of that bridge; dynamic ports are refused. Results warn when the bridge has vlan-filtering off (the settings take effect once it is on) or on (changing the PVID or frame types of the port you manage the router through can cut the session).

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `update` \| `remove` | — | Operation to perform |
| `bridge` | string | — | Bridge interface name |
| `interface` | string | — | Interface to add, update or remove |
| `pvid` | integer | — | Port VLAN ID for untagged ingress traffic, 1–4094 (`add`/`update`) |
| `frameTypes` | `admit-all` \| `admit-only-untagged-and-priority-tagged` \| `admit-only-vlan-tagged` | — | Which frames the port admits on ingress (`add`/`update`) |
| `ingressFiltering` | boolean | — | Drop ingress frames for VLANs the port is not a member of (`add`/`update`) |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Add ether2 and ether3 to bridge1 on core-01, then make ether2 an access port with PVID 20 that only admits untagged frames."

---

### `list_bridge_ports` — Read

List bridge port entries: interface membership, PVID, frame types, STP role and status. The per-port `debug-info` STP dump is omitted.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `bridge` | string | — | Only ports of this bridge |
| `interface` | string | — | Only the port entry for this interface |
| `limit` | integer | `100` | Results per page (1–500) |
| `offset` | integer | `0` | Pagination offset |

**Example prompt:** "Is ether5 a port of bridge1 on core-01, and what is its PVID?"

---

### `list_bridge_vlans` — Read

List the bridge VLAN table (`/interface/bridge/vlan`): per entry the bridge, `vlan-ids`, configured `tagged`/`untagged` ports, the `current-tagged`/`current-untagged` ports RouterOS actually applies, and whether the entry is dynamic (derived from port PVIDs).

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `bridge` | string | — | Only entries of this bridge |
| `vlanId` | integer | — | Only entries whose `vlan-ids` include this VLAN (1–4094; matched inside ranges and lists) |
| `limit` | integer | `100` | Results per page (1–500) |
| `offset` | integer | `0` | Pagination offset |

**Example prompt:** "Which ports carry VLAN 20 on bridge1 of core-01, tagged and untagged?"

---

### `manage_bridge_vlan` — Write · Destructive · Idempotent

Add, update, or remove a bridge VLAN table entry: which ports carry which VLANs tagged or untagged. Idempotent by `bridge` + `vlanIds`, compared as a set of VLAN ids (`10,20` equals `20,10`; `100-102` equals `100,101,102`), with port lists compared order-insensitively. `add` returns `already_exists` for an equal entry, and `CONFLICT` when the entry exists with different ports (`BRIDGE_VLAN_CONFLICT`) or overlaps another static entry's VLANs (`BRIDGE_VLAN_OVERLAP`). `update` returns `no_change` when nothing differs; `update` and `remove` return `NOT_FOUND` when no static entry has exactly those VLANs. Dynamic entries are refused (`BRIDGE_VLAN_DYNAMIC`). A port listed as both tagged and untagged is rejected (`BRIDGE_VLAN_PORT_OVERLAP`), as RouterOS rejects it. Results carry `warnings` when the bridge has vlan-filtering off (the entry has no effect until it is on) and when a change drops the bridge itself from a VLAN while filtering is on. Workflow: create the VLAN entries, set access-port PVIDs with `manage_bridge_port`, then enable vlan-filtering with `manage_bridge` last.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `update` \| `remove` | — | Operation to perform |
| `bridge` | string | — | Bridge interface name |
| `vlanIds` | integer \| string | — | A VLAN id (1–4094), a range (`100-110`) or a comma list (`10,20,100-110`). With `bridge`, the idempotency key; sent to RouterOS normalised (sorted, runs collapsed to ranges) |
| `tagged` | string[] | — | Interfaces that carry these VLANs tagged (trunks). Include the bridge itself when the router has a VLAN interface on it. On `update`, replaces the list; `[]` clears it |
| `untagged` | string[] | — | Interfaces that carry these VLANs untagged (access ports; set their PVID to match with `manage_bridge_port`). On `update`, replaces the list; `[]` clears it |
| `comment` | string | — | Optional comment |
| `disabled` | boolean | — | Disable the entry (unchanged on `update` when omitted) |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Put ether2 as an untagged access port in VLAN 20 on bridge1 and trunk VLANs 10 and 20 on ether5, on core-01. Dry-run it first."

---

## WiFi / Wireless

> Path is version-aware: `/interface/wifi` on RouterOS 7.13+, `/interface/wireless` on older versions.

### `list_wifi_interfaces` — Read

List WiFi/wireless interfaces with SSID and enabled/disabled status.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `limit` | integer | `100` | Results per page (1–500) |
| `offset` | integer | `0` | Pagination offset |

**Example prompt:** "Show me all WiFi interfaces on edge-01."

---

### `list_wifi_clients` — Read

List currently connected WiFi stations with signal strength and transfer rates.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `interface` | string | — | Filter by WiFi interface name |
| `limit` | integer | `100` | Results per page (1–500) |
| `offset` | integer | `0` | Pagination offset |

**Example prompt:** "How many clients are connected to wlan1 on edge-01 and what's their signal strength?"

---

### `manage_wifi_interface` — Write · Destructive · Idempotent

Enable, disable, or change SSID on a WiFi interface. Returns `no_change` if already in the requested state. At least one of `disabled` or `ssid` must be provided.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `name` | string | — | WiFi interface name (e.g. `wifi1`, `wlan1`) |
| `disabled` | boolean | — | `true` to disable, `false` to enable |
| `ssid` | string | — | New SSID to set (max 32 chars) |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Disable the wifi1 interface on edge-01."

---

## WireGuard

### `list_wireguard_interfaces` — Read

List WireGuard interfaces and their listen port and running state.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `limit` | integer | `100` | Results per page (1–500) |
| `offset` | integer | `0` | Pagination offset |

**Example prompt:** "List WireGuard interfaces on core-01."

---

### `list_wireguard_peers` — Read

List WireGuard peers with configured endpoint address and port, last handshake time and transfer statistics.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `interface` | string | — | Filter by WireGuard interface name |
| `limit` | integer | `100` | Results per page (1–500) |
| `offset` | integer | `0` | Pagination offset |

**Example prompt:** "Show all WireGuard peers on wg0 of core-01 and when they last connected."

---

### `manage_wireguard_peer` — Write · Destructive · Idempotent

Add or remove a WireGuard peer. `add` returns `already_exists` when the same public key exists on the interface and all explicitly requested endpoint/port and allowed addresses match. A different requested setting returns `CONFLICT` without modifying the peer; inspect and remove the existing peer before adding different settings. Omitted settings are not compared. Equivalent IPv6 spelling, DNS case/trailing dot, allowed-address list order and host `/32` or `/128` notation do not cause a conflict.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `remove` | — | Operation to perform |
| `interface` | string | — | WireGuard interface name (e.g. `wg0`) |
| `publicKey` | string | — | Peer public key in base64 format (44 chars) |
| `allowedAddress` | string | — | Allowed IP/CIDR for this peer (e.g. `10.0.0.2/32`) |
| `endpoint` | string | — | For `add`: `IPv4:port`, `hostname:port` or `[IPv6]:port`, with port `1–65535` (e.g. `192.0.2.1:51820`, `wg_gw.corp.example:51820`, `[2001:db8::1]:51820`). Hostname labels may contain underscores. Address-only IPv4/hostname/IPv6 is accepted, including `2001:db8::1` and `[2001:db8::1]`; a valid bare IPv6 is always an address, never split into a port. Without a port, RouterOS keeps its default: this does not guarantee a nonzero endpoint port or outbound initiation. Supply a port to initiate to a known endpoint; omit for a roaming peer. `remove` ignores this field, even if its string is malformed. |
| `comment` | string | — | Optional comment |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Add a WireGuard peer with public key ABC123... on wg0 of core-01, allowed address 10.8.0.5/32."

---

## IP Addresses

### `list_ip_addresses` — Read

List IPv4 addresses assigned to interfaces, including dynamic ones (DHCP client, PPP).

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `interface` | string | — | Only addresses on this interface |
| `disabled` | `true` \| `false` \| `all` | `all` | Filter by disabled state |
| `limit` | integer | `100` | Results per page (1–500) |
| `offset` | integer | `0` | Pagination offset |

**Example prompt:** "Which IP addresses are configured on bridge1 on core-01?"

---

### `manage_ip_address` — Write · Destructive · Idempotent

Add, update, or remove an IP address on an interface.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `remove` \| `update` | — | Operation to perform |
| `address` | string | — | IP address in CIDR notation (e.g. `192.168.1.1/24`) |
| `interface` | string | — | Interface name |
| `network` | string | — | Network address (auto-calculated if omitted) |
| `comment` | string | — | Optional comment |
| `disabled` | boolean | `false` | Whether the address should be disabled |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Add 10.0.0.1/24 to ether2 on core-01."

---

## IPv6

### `list_ipv6_addresses` — Read

List IPv6 addresses (`/ipv6/address`), including dynamic ones (link-local, SLAAC, DHCPv6), with their EUI-64, advertise and from-pool settings.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `interface` | string | — | Only addresses on this interface |
| `disabled` | `true` \| `false` \| `all` | `all` | Filter by disabled state |
| `limit` | integer | `100` | Results per page (1–500) |
| `offset` | integer | `0` | Pagination offset |

**Example prompt:** "Which IPv6 addresses does core-01 have on bridge?"

---

### `manage_ipv6_address` — Write · Destructive · Idempotent

Add, update, or remove a static IPv6 address. Idempotent by address and interface, compared in canonical form (`2001:DB8:0::1/64` equals `2001:db8::1/64`): an identical add returns `already_exists`, the same address with other settings or on another interface is a `CONFLICT`, an update with nothing to change returns `no_change`, and updating or removing a missing address is `NOT_FOUND`. With `eui64`, `address` is the prefix and RouterOS generates the interface ID from the MAC; the address is matched by that prefix. With `fromPool`, `address` is only the suffix (e.g. `::1/64`, prefix bits zero) and the prefix comes from the pool, typically one a DHCPv6 client fills by prefix delegation; the address is matched by that suffix. An address read back from `list_ipv6_addresses` can always be updated or removed as printed, without `eui64` or `fromPool`. Dynamic addresses (link-local, SLAAC, DHCPv6) are refused. `eui64` and `fromPool` cannot be changed by `update`: remove and re-add.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `update` \| `remove` | — | Operation to perform |
| `address` | string | — | IPv6 address with prefix length (e.g. `2001:db8::1/64`); with `eui64` the prefix (`2001:db8:1::/64`); with `fromPool` the suffix (`::1/64`) |
| `interface` | string | — | Interface name |
| `eui64` | boolean | `false` | Generate the last 64 bits from the interface MAC; prefix length must be 64 or shorter |
| `fromPool` | string | — | IPv6 pool that supplies the prefix (e.g. filled by DHCPv6-PD) |
| `advertise` | boolean | — | Advertise the prefix in router advertisements (SLAAC); omit to keep RouterOS's default |
| `noDad` | boolean | — | Skip duplicate address detection; omit to keep RouterOS's default |
| `comment` | string | — | Optional comment |
| `disabled` | boolean | `false` | Whether the address should be disabled |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Add 2001:db8:10::1/64 to bridge on core-01 and advertise it to clients." / "Give vlan10 on core-01 the address ::1/64 from the pd-pool prefix."

---

### `list_ipv6_neighbors` — Read

List the IPv6 neighbor table (`/ipv6/neighbor`), the IPv6 counterpart of ARP: address, MAC, interface, state, and whether the neighbor is a router.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `interface` | string | — | Only neighbors on this interface |
| `status` | string | — | Only neighbors in this state (e.g. `reachable`, `stale`, `delay`, `probe`, `failed`, `noarp`) |
| `limit` | integer | `100` | Results per page (1–500) |
| `offset` | integer | `0` | Pagination offset |

**Example prompt:** "Which IPv6 routers does core-01 see on ether1?"

---

### `list_dhcpv6_clients` — Read

List DHCPv6 clients (`/ipv6/dhcp-client`): what each requests, its status, the delegated prefix, the pool it fills and its prefix length, and whether it adds a default route or uses the peer's DNS.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `interface` | string | — | Only the client on this interface |
| `status` | string | — | Only clients in this state (e.g. `bound`, `searching`, `stopped`) |
| `limit` | integer | `100` | Results per page (1–500) |
| `offset` | integer | `0` | Pagination offset |

**Example prompt:** "What IPv6 prefix did core-01's ISP delegate on ether1?"

---

## DNS

### `list_dns_entries` — Read

List static DNS entries with optional filtering by hostname and record type.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `name` | string | — | Filter by hostname (partial match) |
| `type` | `A` \| `CNAME` \| `TXT` \| `all` | `all` | Filter by record type |
| `limit` | integer | `100` | Results per page (1–500) |
| `offset` | integer | `0` | Pagination offset |

**Example prompt:** "List all static DNS A records on core-01."

---

### `manage_dns_entry` — Write · Destructive · Idempotent

Add or remove a static DNS entry, found by `name` (case-insensitive) and `type`. `add` returns `already_exists` if such a record has the requested value and `disabled` state (and `ttl`/`comment`, when given; TTLs are compared by duration, so `24h` equals `1d`), and throws `CONFLICT` if it differs; `add` never creates a second record with the same name and type. `remove` deletes the one matching record; when several share the name (round-robin), pass `address`/`cname`/`text` to pick one, otherwise it throws `DNS_ENTRY_AMBIGUOUS`. A value field that does not belong to `type` is rejected.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `remove` | — | Operation to perform |
| `name` | string | — | Hostname for the DNS record (e.g. `server.example.com`); matched case-insensitively |
| `type` | `A` \| `CNAME` \| `TXT` | `A` | DNS record type |
| `address` | string | — | IP address — required for A records; on `remove`, picks the record when several share the name |
| `cname` | string | — | Target hostname — required for CNAME records; on `remove`, picks the record when several share the name |
| `text` | string | — | Text value — required for TXT records; on `remove`, picks the record when several share the name |
| `ttl` | string | — | TTL value (e.g. `1d`, `00:05:00`); on `add`, part of the idempotency check when given |
| `comment` | string | — | Optional comment; on `add`, part of the idempotency check when given |
| `disabled` | boolean | `false` | Create the entry in disabled state; on `add`, part of the idempotency check |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Add a static DNS A record for printer.lan pointing to 192.168.1.50 on core-01."

---

### `get_dns_settings` — Read

Read DNS resolver configuration: upstream servers, cache size, cache TTL, and whether remote DNS requests are allowed.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |

**Example prompt:** "What DNS servers is core-01 using and is it allowing remote DNS requests?"

---

## DHCP

### `list_dhcp_leases` — Read

List DHCP leases with optional filtering.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `server` | string | — | Filter by DHCP server name |
| `status` | `bound` \| `waiting` \| `offered` | — | Filter by lease status |
| `macAddress` | string | — | Filter by client MAC address |
| `leaseType` | `dynamic` \| `static` \| `all` | `all` | Filter by lease type |
| `limit` | integer | `100` | Results per page (1–500) |
| `offset` | integer | `0` | Pagination offset |

**Example prompt:** "Show all static DHCP leases on edge-01."

---

### `list_dhcp_servers` — Read

List DHCP server instances with their interface, address pool, and enabled status.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `interface` | string | — | Filter by interface name (exact match) |
| `limit` | integer | `100` | Results per page (1–500) |
| `offset` | integer | `0` | Pagination offset |

**Example prompt:** "Show all DHCP servers on core-01."

---

### `manage_dhcp_server` — Write · Destructive · Idempotent

Add, remove, enable, or disable a DHCP server instance. Idempotent by `name`.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `remove` \| `enable` \| `disable` | — | Operation to perform |
| `name` | string | — | Server name (idempotency key) |
| `interface` | string | — | Interface the server listens on (required for `add`) |
| `addressPool` | string | — | IP pool name (required for `add`) |
| `leaseTime` | string | — | Lease duration (e.g. `1d`, `12h`) |
| `comment` | string | — | Optional comment |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Add a DHCP server on ether2 of core-01 using pool lan-pool."

---

### `list_ip_pools` — Read

List IP address pools and their ranges. Pools serve any subsystem (DHCP, PPP, hotspot), not only DHCP servers.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `name` | string | — | Filter by pool name (substring match) |
| `limit` | integer | `100` | Results per page (1–500) |
| `offset` | integer | `0` | Pagination offset |

**Example prompt:** "Show all IP pools on core-01."

---

### `manage_ip_pool` — Write · Destructive · Idempotent

Add or remove an IP address pool. Idempotent by `name`.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `remove` | — | Operation to perform |
| `name` | string | — | Pool name (idempotency key) |
| `ranges` | string | — | IP range (e.g. `192.168.1.100-192.168.1.200`; required for `add`) |
| `nextPool` | string | — | Pool to overflow into when this one is exhausted |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Create an IP pool named lan-pool with range 192.168.1.100–192.168.1.200 on core-01."

---

### `manage_dhcp_lease` — Write · Destructive · Idempotent

Convert a dynamic DHCP lease to static or remove a lease. Idempotent by MAC address — `make-static` is a no-op when the lease is already static.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `make-static` \| `remove` | — | Operation to perform |
| `macAddress` | string | — | Client MAC address (idempotency key) |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Make the DHCP lease for MAC aa:bb:cc:dd:ee:ff static on edge-01."

---

### `list_dhcp_clients` — Read

List DHCP client configurations — which interfaces obtain their IP address via DHCP.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `interface` | string | — | Filter by interface or display name (exact match) |
| `status` | `enum` | `"all"` | Filter by status: `bound`, `searching`, `requesting`, `init`, `all` |
| `limit` | integer | `100` | Results per page (1–500) |
| `offset` | integer | `0` | Pagination offset |

**Example prompt:** "Which interfaces on edge-01 are configured as DHCP clients?"

---

### `manage_dhcp_client` — Write · Destructive · Idempotent

Add, remove, enable, or disable a DHCP client on an interface. Idempotent by `interface`; for `remove`, `enable` and `disable` a client's display name (what RouterOS printouts show after an interface rename) also matches. `add` checks the interface only.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `remove` \| `enable` \| `disable` | — | Operation to perform |
| `interface` | string | — | Interface name (idempotency key); for `remove`/`enable`/`disable` a client's display name (e.g. `ether1[uplink]` on a renamed interface) also matches |
| `usePeerDns` | `boolean` | `true` | Use DNS servers advertised by DHCP server (add only) |
| `usePeerNtp` | `boolean` | `false` | Use NTP servers advertised by DHCP server (add only) |
| `addDefaultRoute` | `boolean` | `true` | Install default route from DHCP offer (add only) |
| `comment` | string | — | Optional comment |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Add a DHCP client on ether1 of edge-01 to obtain an IP from the upstream provider."

---

## IP Services

### `list_ip_services` — Read

List RouterOS IP services with their port, enabled/disabled status, and allowed address restrictions.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `name` | `enum` | — | Filter to a specific service (api, api-ssl, ssh, telnet, www, www-ssl, winbox, ftp) |
| `enabled` | `boolean` | — | When `true`, return only enabled services; when `false`, only disabled |

**Example prompt:** "Show me which IP services are enabled on core-01 and what ports they use."

---

### `manage_ip_service` — Write · Destructive · Idempotent

Enable or disable a RouterOS IP service. Port changes are intentionally excluded to prevent accidental lockout. Returns `no_change` when the service is already in the requested state.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `enable` \| `disable` | — | Operation to perform |
| `name` | `api` \| `api-ssl` \| `ssh` \| `telnet` \| `www` \| `www-ssl` \| `winbox` \| `ftp` | — | Service name to manage |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Disable telnet and FTP on core-01 — only SSH and API-SSL should be allowed."

---

## PPPoE & OpenVPN

### `list_pppoe_clients` — Read

List PPPoE client interfaces on a MikroTik router with connection state, assigned IP, and uptime. Supports filtering by parent interface and status.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `interface` | string | — | Filter by parent interface name (exact match) |
| `status` | enum | `all` | `connected`, `disconnected`, or `all` |
| `limit` | integer | `100` | Max results (1–500) |
| `offset` | integer | `0` | Pagination offset |

**Example prompt:** "List all connected PPPoE clients on core-router"

---

### `manage_pppoe_client` — Write · Destructive · Idempotent

Add, update, or remove a PPPoE client interface. Idempotent by name: add returns `already_exists` when the same name, interface, and user already exist. Update returns `no_change` when all specified fields already match. Password is always written when provided (RouterOS does not expose it in GET).

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | enum | — | `add`, `update`, or `remove` |
| `name` | string | — | PPPoE interface name — idempotency key |
| `interface` | string | — | Parent interface, e.g. `ether1` (required for add) |
| `user` | string | — | PPPoE username (required for add) |
| `password` | string | — | PPPoE password (write-only) |
| `serviceName` | string | — | PPPoE service name filter |
| `addDefaultRoute` | boolean | — | Install default route via this connection |
| `dialOnDemand` | boolean | — | Connect only when traffic is present |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Add a PPPoE client named pppoe-wan on ether1 with username myisp and password secret123"

---

### `list_ovpn_clients` — Read

List OpenVPN client interfaces on a MikroTik router with connection state and remote endpoint. Supports pagination.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `limit` | integer | `100` | Max results (1–500) |
| `offset` | integer | `0` | Pagination offset |

**Example prompt:** "List OpenVPN clients on branch-router"

---

### `manage_ovpn_client` — Write · Destructive · Idempotent

Add, update, or remove an OpenVPN client interface. Idempotent by name: add returns `already_exists` when the same name and `connectTo` already exist. Update returns `no_change` when all specified fields already match. Password is always written when provided.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | enum | — | `add`, `update`, or `remove` |
| `name` | string | — | OpenVPN interface name — idempotency key |
| `connectTo` | string | — | Remote server address (required for add) |
| `port` | integer | `1194` | Remote port |
| `mode` | enum | — | `ip` or `ethernet` |
| `protocol` | enum | — | `tcp-client` or `udp` |
| `certificate` | string | — | Certificate name from certificate store |
| `user` | string | — | OpenVPN username |
| `password` | string | — | OpenVPN password (write-only) |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Add an OpenVPN client named ovpn-hq connecting to 203.0.113.10 using certificate hq-cert"

---

### `get_ovpn_server` — Read

Read the OpenVPN server configuration from a MikroTik router, including enabled state, port, protocol, cipher, auth, and certificate.

On RouterOS 7.16+, throws `OVPN_SERVER_AMBIGUOUS` if multiple OpenVPN server instances exist (the tool expects a singleton).

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |

**Example prompt:** "Show the OpenVPN server configuration on core-router"

---

### `manage_ovpn_server` — Write · Destructive · Idempotent

Enable or disable the OpenVPN server, or update its configuration. Enable/disable are idempotent — returns `no_change` when already in the desired state. The `set` action returns `no_change` when all specified fields already match.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | enum | — | `enable`, `disable`, or `set` |
| `port` | integer | — | Listening port (set only) |
| `mode` | enum | — | `ip` or `ethernet` (set only) |
| `protocol` | enum | — | `tcp-server` or `udp` (set only) |
| `certificate` | string | — | Server certificate name (set only) |
| `cipher` | enum | — | `blowfish128`, `aes128-cbc`, `aes192-cbc`, `aes256-cbc`, `aes128-gcm`, `aes256-gcm`, or `none` (set only) |
| `auth` | enum | — | `md5`, `sha1`, `sha256`, `sha512`, or `null` (set only) |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Enable the OpenVPN server on core-router and set the certificate to server-cert"

---

## Routing

### `list_routes` — Read

List the routing table with optional filtering. IPv4 (`/ip/route`) by default; `family: ipv6` reads `/ipv6/route`.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `family` | `ip` \| `ipv6` | `ip` | Address family: IPv4 or IPv6 routing table |
| `activeOnly` | boolean | `false` | Only return active routes |
| `staticOnly` | boolean | `false` | Only return static routes |
| `limit` | integer | `100` | Results per page (1–500) |
| `offset` | integer | `0` | Pagination offset |

**Example prompt:** "Show me the active routes on core-01." / "List the IPv6 routes on core-01."

---

### `manage_route` — Write · Destructive · Idempotent

Add or remove a static route, IPv4 by default or IPv6 with `family: ipv6` (written to `/ipv6/route`). Plain addresses without a prefix become `/32` (IPv4) or `/128` (IPv6). IPv6 destinations and gateways are compared in canonical form, so `2001:DB8:0::/32` and `2001:db8::/32` are the same route. The destination and gateway must match `family`; a link-local IPv6 gateway needs its interface (`fe80::1%ether1`).

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `remove` | — | Operation to perform |
| `family` | `ip` \| `ipv6` | `ip` | Address family: `/ip/route` or `/ipv6/route` |
| `dstAddress` | string | — | Destination network in CIDR (e.g. `10.0.0.0/8`, `2001:db8::/32`); a plain address becomes `/32` or `/128` |
| `gateway` | string | — | Next hop: IPv4 address, IPv6 address, link-local address with interface (`fe80::1%ether1`), or interface name |
| `distance` | integer | `1` | Administrative distance (1–255) |
| `routingTable` | string | — | Routing table name (omit for main table) |
| `comment` | string | — | Optional comment |
| `disabled` | boolean | `false` | Whether the route should be disabled |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Add a static route for 10.10.0.0/16 via 192.168.1.254 on core-01." / "Add an IPv6 default route ::/0 via fe80::1%ether1 on core-01."

---

## Policy Routing

### `list_routing_rules` — Read

List policy routing rules in evaluation order. Supports filtering by table and disabled state.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `table` | string | — | Filter by routing table name |
| `disabled` | boolean | — | Filter by disabled state |

**Example prompt:** "Show all policy routing rules on core-01."

---

### `manage_routing_rule` — Write · Destructive · Idempotent

Add, remove, enable, or disable a policy routing rule. Idempotent by the composite key `srcAddress + dstAddress + interface + table`; a repeated `add` with an explicit, different `ruleAction` throws `CONFLICT`. At least one of `srcAddress`, `dstAddress`, or `interface` is required on `add`.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `remove` \| `enable` \| `disable` | — | Operation to perform |
| `table` | string | — | Routing table name (required for all actions) |
| `ruleAction` | `lookup` \| `lookup-only-in-table` | `lookup` on `add` | Rule action, `add` only (rejected otherwise). `lookup` falls through to later rules and `main` when the table has no route; `lookup-only-in-table` does not |
| `srcAddress` | string | — | Source CIDR to match |
| `dstAddress` | string | — | Destination CIDR to match |
| `interface` | string | — | Incoming interface to match |
| `priority` | integer | — | Unsupported: RouterOS 7 `/routing/rule` has no priority (rules apply in list order), so `add` rejects it with `PRIORITY_UNSUPPORTED` |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Add a policy routing rule that sends traffic from 10.10.0.0/24 to the 'vpn' routing table on core-01."

---

### `list_routing_tables` — Read

List custom routing tables.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |

**Example prompt:** "What custom routing tables are defined on core-01?"

---

### `manage_routing_table` — Write · Destructive · Idempotent

Create or remove a custom routing table. Idempotent by `name`.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `remove` | — | Operation to perform |
| `name` | string | — | Routing table name (idempotency key) |
| `fib` | boolean | `false` | Whether to sync this table with the FIB |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Create a routing table named 'vpn' on core-01."

---

## Routing Protocols (read-only)

### `list_bgp_peers` — Read

List BGP sessions with state, remote AS, prefix counts, and uptime. RouterOS 7+ only.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `state` | string | — | Filter by session state (e.g. `established`, `active`, `idle`) |

**Example prompt:** "Show all BGP sessions on core-01 — are any not established?"

---

### `list_ospf_neighbors` — Read

List OSPF neighbors with state, interface, DR/BDR, and uptime. RouterOS 7+ only.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `state` | string | — | Filter by neighbor state (e.g. `full`, `2-way`, `init`) |

**Example prompt:** "Show OSPF neighbors on core-01 — any stuck in 2-way state?"

---

## Firewall

### `list_firewall_rules` — Read

List firewall rules in evaluation order, from the IPv4 (`/ip firewall`) or IPv6 (`/ipv6 firewall`) filter, nat or raw table. Each rule's `.id` is what `manage_firewall_rule` `action: "move"` takes.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `family` | `ip` \| `ipv6` | `ip` | Address family: `ip` reads `ip/firewall/<table>`, `ipv6` reads `ipv6/firewall/<table>` |
| `table` | `filter` \| `nat` \| `raw` | `filter` | Firewall table (mangle rules: `list_mangle_rules`) |
| `chain` | string | — | Filter by chain name |
| `disabled` | `true` \| `false` \| `all` | `all` | Filter by disabled state |
| `limit` | integer | `100` | Results per page (1–500) |
| `offset` | integer | `0` | Pagination offset |

**Example prompt:** "Show me all forward chain rules on core-01."

**Example prompt:** "List the IPv6 raw prerouting rules on core-01."

---

### `manage_firewall_rule` — Write · Destructive · Idempotent

Add, remove, disable, enable, or move a firewall rule in the filter, nat or raw table, IPv4 (`family: "ip"`, the default, `/ip firewall`) or IPv6 (`family: "ipv6"`, `/ipv6 firewall`). Uses `comment` as the idempotency key. Throws `CONFLICT` if a rule with the same comment exists but with a different match, NAT-target config, jump target, reject reply, or `disabled` state (when only `disabled` differs, the error points to `action=enable`/`disable`); a host address with or without `/32`, a reordered `connectionState`, and numeric vs string ports count as the same. Rules in the `nat` table can set `toAddresses`/`toPorts`, so a dst-nat port forward needs no `run_command`. The `raw` table (chains `prerouting` and `output`) is evaluated before connection tracking and takes actions such as `notrack` and `drop`.

`chain` and `ruleAction` are required for `add`, `remove`, `enable` and `disable` (`PARAM_REQUIRED` otherwise). `ruleAction: "jump"` needs `jumpTarget` (`JUMP_TARGET_REQUIRED`), and `jumpTarget` with another action is refused (`JUMP_TARGET_NOT_APPLICABLE`). `rejectWith` applies only to `ruleAction: "reject"` and only with a reply of the rule's family (`REJECT_WITH_FAMILY_MISMATCH`): IPv4 `icmp-network-unreachable` (the default), `icmp-host-unreachable`, `icmp-port-unreachable`, `icmp-protocol-unreachable`, `icmp-network-prohibited`, `icmp-host-prohibited`, `icmp-admin-prohibited`, `tcp-reset`; IPv6 `icmp-no-route` (the default), `icmp-admin-prohibited`, `icmp-not-neighbour`, `icmp-address-unreachable`, `icmp-port-unreachable`, `tcp-reset`. On a repeated add of a reject rule, an omitted `rejectWith` and the family default count as the same. ICMP is `protocol: "icmp"` for IPv4 and `"icmpv6"` for IPv6; the other one is refused with `PROTOCOL_FAMILY_MISMATCH`. These checks run before any router call, so a dry run reports them.

**Moving a rule.** `action: "move"` takes `ruleId` (the rule's `.id` from `list_firewall_rules`, e.g. `*1A`) and `destination`: the `.id` of the rule to place it before, or `end` for the bottom of the table. It runs RouterOS `move` (`POST <table>/move` with `numbers` and `destination`; for `end` without `destination`, which the RouterOS console `move` treats as the end of the list). It takes no `chain`, `ruleAction`, `comment` or match fields (`PARAM_NOT_APPLICABLE`). If the first static rule after `ruleId` is already `destination` (for `end`: no static rule follows it), it returns `no_change` and writes nothing. Dynamic rules cannot be moved or used as `destination` (`DYNAMIC_RULE_NOT_MOVABLE`, category `VALIDATION`); an unknown `ruleId` or `destination` is `FIREWALL_RULE_NOT_FOUND`. The result's `position` gives the rule's 0-based index in the table as listed (dynamic rules included) before and after the move; a dry run reports the same. `rollback_change` does not restore rule order (it re-creates rules at the end), so a move is undone by the auto-revert job or by moving the rule back.

**Auto-revert (dead-man switch).** RouterOS Safe Mode belongs to a terminal or Winbox session and cannot be used over REST, so every real write (not a dry run, `already_exists` or `no_change`) is guarded by a scheduler job instead. Before the change, MikroMCP adds a `mikromcp-autorevert-<id>` entry to `/system scheduler` that undoes it after `autoRevertSeconds` (default `60`): an `add` removes the new rule, a `remove` re-adds the rule as it was before the rule that followed it (also when other rules share its comment), `enable`/`disable` sets the flag back, and a `move` moves the rule back before the static rule that followed it (or to the end if it was last). The job runs in the menu of the table and family the call used (`/ip firewall filter`, `/ipv6 firewall raw`, ...). The job's first run is pinned to the router's clock plus `autoRevertSeconds` (`start-date`/`start-time`), since a scheduler entry otherwise first runs the moment it is added; a clock MikroMCP cannot read counts as an arm failure. After the change it waits 3 seconds for it to take effect, then opens a **new** REST connection to the router (a connection that is already open survives a rule that drops new ones). If the router answers, the job is removed and the result carries `autoRevert: { status: "disarmed" }`. If it does not, the job is left in place, the router reverts itself, and the call fails with `AUTO_REVERT_PENDING`. Other outcomes: `AUTO_REVERT_ARM_FAILED` (the job could not be added, so nothing was changed; the REST user needs write access to `/system scheduler`), `AUTO_REVERT_EXPIRED` (the change and the check took longer than `autoRevertSeconds`, so the job has already run), and `AUTO_REVERT_DISARM_FAILED` (the router answers but the job could not be removed, so it will still undo the change; remove it with `manage_scheduled_job`). A write that times out leaves the job armed. The job's state is in the result's `autoRevert` field, in the error's `details.autoRevert`, and in the write journal's outcome entry. Pass `autoRevertSeconds: 0` to write without it. The same applies to `manage_firewall_rule` steps in `apply_plan`: each step is guarded and checked on its own.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `remove` \| `disable` \| `enable` \| `move` | — | Operation to perform |
| `family` | `ip` \| `ipv6` | `ip` | Address family: `ip/firewall/<table>` or `ipv6/firewall/<table>` |
| `table` | `filter` \| `nat` \| `raw` | `filter` | Firewall table |
| `chain` | string | — | Chain name, required except for `move` (e.g. `input`, `forward`, `output`, `srcnat`; raw: `prerouting`, `output`) |
| `comment` | string | — | Comment used as idempotency key; at least one printable character, omit for none |
| `ruleAction` | string | — | RouterOS action, required except for `move` (e.g. `accept`, `drop`, `reject`, `jump`, `masquerade`; raw also `notrack`) |
| `srcAddress` | string | — | Source IP or CIDR |
| `dstAddress` | string | — | Destination IP or CIDR |
| `srcPort` | string | — | Source port or range (e.g. `80`, `8000-9000`) |
| `dstPort` | string | — | Destination port or range |
| `protocol` | `tcp` \| `udp` \| `icmp` \| `icmpv6` \| `gre` \| `ospf` \| `all` | — | Protocol to match; `icmp` for family `ip`, `icmpv6` for family `ipv6` |
| `inInterface` | string | — | Incoming interface |
| `outInterface` | string | — | Outgoing interface |
| `inInterfaceList` | string | — | Incoming interface list (e.g. `WAN`, `!LAN`) |
| `outInterfaceList` | string | — | Outgoing interface list |
| `connectionState` | string | — | Comma-separated states from `established`, `related`, `new`, `invalid`, `untracked`; optionally negated as a whole (`!invalid`) |
| `connectionNatState` | string | — | Connection NAT state: `srcnat`, `dstnat` or both, optionally negated (`!dstnat`) |
| `toAddresses` | string | — | NAT target address or range; `nat` table with `dst-nat`, `src-nat`, `netmap`, `same` |
| `toPorts` | string | — | NAT target port or range; `nat` table with `dst-nat`, `src-nat`, `netmap`, `same`, `redirect`, `masquerade` |
| `jumpTarget` | string | — | Chain to jump to (`jump-target`); required with `ruleAction: "jump"`, refused otherwise |
| `rejectWith` | string | family default | Reply sent by a reject rule (`reject-with`); `ruleAction: "reject"` only, values per family as listed above |
| `disabled` | boolean | `false` | Create the rule in disabled state; on `add`, part of the idempotency check |
| `placeBefore` | string | — | Place the new rule before this rule ID |
| `ruleId` | string | — | `move` only: the `.id` of the rule to move (e.g. `*1A`) |
| `destination` | string | — | `move` only: the `.id` of the rule to place it before, or `end` |
| `dryRun` | boolean | `false` | Preview without applying; the result's `autoRevert` says whether a real call would arm the job |
| `autoRevertSeconds` | integer | `60` | Seconds after which the scheduler job undoes the change unless the router still answers; `30`–`3600`, or `0` for no job |

**Example prompt:** "Add a drop rule for 1.2.3.4 on the input chain of core-01, comment it 'block-attacker'."

**Example prompt:** "On core-01, add an input-chain rule dropping TCP 8729 from the WAN interface list, with a 120-second auto-revert."

**Example prompt:** "Forward TCP 8443 arriving on the WAN interface list to 192.168.88.10:443 on core-01, comment it 'fwd-nas-https'."

**Example prompt:** "On core-01, move the rule that drops SSH above the accept-established rule in the input chain." (list the rules, then `action: "move"` with the drop rule's `.id` as `ruleId` and the accept rule's `.id` as `destination`)

**Example prompt:** "Add an IPv6 input rule on core-01 that accepts ICMPv6 echo requests, then one that drops all other ICMPv6." (`family: "ipv6"`, `protocol: "icmpv6"`)

**Example prompt:** "Add a raw prerouting rule on core-01 that sets notrack for traffic from 10.0.0.0/8." (`table: "raw"`, `ruleAction: "notrack"`)

---

## Mangle Rules

### `list_mangle_rules` — Read

List firewall mangle rules in evaluation order, IPv4 (`ip/firewall/mangle`) or IPv6 (`ipv6/firewall/mangle`). Supports filtering by chain, action, and disabled state.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `family` | `ip` \| `ipv6` | `ip` | Address family |
| `chain` | string | — | Filter by chain (e.g. `prerouting`, `forward`, `postrouting`) |
| `action` | string | — | Filter by mangle action (e.g. `mark-routing`, `mark-connection`) |
| `disabled` | boolean | — | Filter by disabled state |

**Example prompt:** "Show all mangle rules that set a routing mark on core-01."

---

### `manage_mangle_rule` — Write · Destructive · Idempotent

Add, remove, enable, disable, or move a mangle rule, IPv4 (`family: "ip"`, the default) or IPv6 (`family: "ipv6"`, `ipv6/firewall/mangle`). `action: "move"` takes `ruleId` and `destination` instead of `comment` and works as in `manage_firewall_rule` (`no_change` when the rule is already in place, dynamic rules refused, `MANGLE_RULE_NOT_FOUND` for an unknown id, dry run reports `position`); mangle writes have no auto-revert job. Each `new*` value belongs to one action: `newRoutingMark` → `mark-routing`, `newConnectionMark` → `mark-connection`, `newPacketMark` → `mark-packet`, `newDscpValue` → `change-dscp`, `newMss` → `change-mss`. `ruleAction` sets the rule's action; when it is omitted, the one `new*` value given implies its action, and with no value the action is `accept`, the RouterOS default. A `new*` value under another action, values of two different actions, and one of these actions without its value are rejected. `mark-routing` is rejected in the built-in chains `input`, `forward`, and `postrouting`, as RouterOS does (custom chains are allowed). `change-mss` needs `protocol: tcp` and `tcpFlags` with `syn`, and `tcpFlags` needs `protocol: tcp`, as RouterOS requires. Uses `comment` as the idempotency key. Throws `CONFLICT` if a rule with the same comment exists but with a different chain, match fields (addresses, address lists, protocol, ports, interfaces, TCP flags), marks, `newDscpValue`, `newMss`, `passthrough`, or the given or implied action. With neither `ruleAction` nor a `new*` value, the existing rule's action is not compared. `newDscpValue`, `newMss`, and `passthrough` are compared only when the router reports them for the rule's action; an omitted `passthrough` counts as the RouterOS default `yes`.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `remove` \| `enable` \| `disable` \| `move` | — | Operation to perform |
| `family` | `ip` \| `ipv6` | `ip` | Address family |
| `comment` | string | — | **Idempotency key** — required for every action except `move` (`PARAM_REQUIRED`), non-empty |
| `chain` | string | — | Mangle chain (required on `add`): `prerouting`, `input`, `forward`, `output`, `postrouting` |
| `ruleAction` | `accept` \| `passthrough` \| `mark-routing` \| `mark-connection` \| `mark-packet` \| `change-dscp` \| `change-mss` | implied by the `new*` value, else `accept` | Rule action, `add` only (rejected otherwise) |
| `srcAddress` | string | — | Source IP/CIDR to match |
| `dstAddress` | string | — | Destination IP/CIDR to match |
| `srcAddressList` | string | — | Source address list name to match |
| `dstAddressList` | string | — | Destination address list name to match |
| `protocol` | string | — | Protocol to match, by name or number (e.g. `tcp` or `6`); a number matches the name RouterOS stores for it |
| `srcPort` | string | — | Source port or range |
| `dstPort` | string | — | Destination port or range |
| `inInterface` | string | — | Incoming interface to match |
| `outInterface` | string | — | Outgoing interface to match |
| `tcpFlags` | string | — | TCP flags to match, comma-separated, `!` negates one (e.g. `syn`); needs `protocol: tcp` |
| `newRoutingMark` | string | — | Routing mark to set (`ruleAction: mark-routing`, chain `prerouting` or `output`) |
| `newConnectionMark` | string | — | Connection mark to set (`ruleAction: mark-connection`) |
| `newPacketMark` | string | — | Packet mark to set (`ruleAction: mark-packet`) |
| `newDscpValue` | integer | — | DSCP value to set, 0–63 (`ruleAction: change-dscp`) |
| `newMss` | integer \| `clamp-to-pmtu` | — | MSS to set, 0–65535 or `clamp-to-pmtu` (`ruleAction: change-mss`, `protocol: tcp`, `tcpFlags: syn`) |
| `passthrough` | boolean | — | Whether to continue matching subsequent rules |
| `ruleId` | string | — | `move` only: the `.id` of the rule to move |
| `destination` | string | — | `move` only: the `.id` of the rule to place it before, or `end` |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Add a mangle rule on core-01 that marks traffic from 10.10.0.0/24 with routing-mark 'vpn' in the prerouting chain." (`newRoutingMark: vpn`, which implies `ruleAction: mark-routing`)

---

## Address Lists

### `list_address_list_entries` — Read

List firewall address list entries, IPv4 (`ip/firewall/address-list`) or IPv6 (`ipv6/firewall/address-list`). Supports filtering by list name and address.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `family` | `ip` \| `ipv6` | `ip` | Address family |
| `list` | string | — | Filter by address list name |
| `address` | string | — | Filter by address (IP or CIDR) |

**Example prompt:** "Show all entries in the 'blocked-ips' address list on core-01."

---

### `manage_address_list_entry` — Write · Destructive · Idempotent

Add or remove a firewall address list entry, IPv4 or IPv6 (`family: "ipv6"` writes `ipv6/firewall/address-list`). Idempotent by list name + address.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `remove` | — | Operation to perform |
| `family` | `ip` \| `ipv6` | `ip` | Address family |
| `list` | string | — | Address list name |
| `address` | string | — | IP address or CIDR to add/remove (IPv6 address or prefix for `family: "ipv6"`) |
| `comment` | string | — | Optional comment |
| `timeout` | string | — | Expiry timeout (e.g. `1d`, `2h30m`) — omit for permanent |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Add 203.0.113.5 to the 'blocked-ips' address list on core-01 with a 24-hour timeout."

---

## IPSec / VPN

### `list_ipsec_peers` — Read

List IPSec peer configurations with state and connection status.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `address` | string | — | Filter by remote address (substring match) |
| `limit` | integer | `100` | Max results to return (1–500) |

**Example prompt:** "Show all IPSec peers on edge-01 and which ones are established."

---

### `list_ipsec_policies` — Read

List IPSec policy entries (traffic selectors).

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `srcAddress` | string | — | Filter by source address (substring match) |
| `dstAddress` | string | — | Filter by destination address (substring match) |
| `limit` | integer | `100` | Max results to return (1–500) |

**Example prompt:** "List all IPSec policies on core-01."

---

### `manage_ipsec_peer` — Write · Destructive · Idempotent

Add, remove, enable, or disable an IPSec peer. Idempotent by `name`. Throws `CONFLICT` if the peer exists with different config.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `remove` \| `enable` \| `disable` | — | Operation to perform |
| `name` | string | — | Peer name (idempotency key) |
| `address` | string | — | Remote gateway address (required for `add`) |
| `localAddress` | string | — | Local address |
| `exchange` | `ike1` \| `ike2` | `ike2` | IKE exchange mode |
| `profile` | string | — | IKE profile name |
| `comment` | string | — | Optional comment |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Add an IPSec peer named vpn-branch on edge-01 pointing at 203.0.113.5 using IKEv2."

---

## Certificates

### `list_certificates` — Read

List router certificates with validity, fingerprint, and usage flags.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `name` | string | — | Filter by certificate name (substring match) |
| `expired` | boolean | — | `true` for expired only, `false` for valid only; omit for all |
| `limit` | integer | `100` | Max results to return (1–500) |

**Example prompt:** "List all certificates on core-01 and show which ones are expiring soon."

---

### `manage_certificate` — Write · Destructive · Idempotent

Trust, untrust, or remove a certificate. Idempotent by `name`.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `trust` \| `untrust` \| `remove` | — | Operation to perform |
| `name` | string | — | Certificate name (idempotency key) |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Remove the expired certificate named old-vpn-cert from edge-01."

---

## Users

### `list_users` — Read

List RouterOS user accounts with group membership and last-login info.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `group` | string | — | Filter by group name (exact match) |
| `limit` | integer | `100` | Max results to return (1–500) |

**Example prompt:** "Show all users on core-01 and which groups they belong to."

---

### `manage_user` — Write · Destructive · Idempotent

Add, remove, enable, disable, or change the password of a RouterOS user account. Idempotent by `name`.

> **Required permissions:** The RouterOS credential used by MikroMCP must belong to the `full` group. Accounts in `write` or lower groups will receive HTTP 500 "not enough permissions" from RouterOS when attempting any write operation on `/user`.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `remove` \| `enable` \| `disable` \| `set-password` | — | Operation to perform |
| `name` | string | — | Username (idempotency key) |
| `group` | string | — | RouterOS group name (required for `add`; e.g. `read`, `write`, `full`) |
| `password` | string | — | Password (required for `add` and `set-password`) |
| `address` | string | — | Allowed source address or range |
| `comment` | string | — | Optional comment |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Add a read-only user named monitor on core-01."

---

## User Groups

### `list_user_groups` — Read

List local user groups on a MikroTik router with their policy bitmask.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router identifier |
| `limit` | number | 100 | Maximum groups to return (1–500) |

**Example prompt:** "List all user groups on router home-gw"

---

### `manage_user_group` — Write · Destructive

Add, update, or remove a RouterOS user group. Idempotent by name. `update` changes the policy string; returns `no_change` if unchanged.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router identifier |
| `action` | enum | — | `add`, `update`, or `remove` |
| `name` | string | — | Group name (idempotency key) |
| `policy` | string | — | Comma-separated policy list (e.g. `read,write,ftp`). Required for `add`. |
| `skin` | string | — | Winbox skin (optional) |
| `dryRun` | boolean | false | Preview without applying |

**Example prompt:** "Add a user group named 'ops' with read and write policies on router home-gw"

---

## Queues / QoS

### `list_queues` — Read

List simple queue entries with their targets, limits, and current rates.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `target` | string | — | Filter by target address (substring match) |
| `limit` | integer | `100` | Max results to return (1–500) |

**Example prompt:** "Show all bandwidth queues on edge-01."

---

### `manage_queue` — Write · Destructive · Idempotent

Add, remove, enable, or disable a simple queue. Idempotent by `name`.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `remove` \| `enable` \| `disable` | — | Operation to perform |
| `name` | string | — | Queue name (idempotency key) |
| `target` | string | — | Target IP address or CIDR (required for `add`) |
| `maxLimit` | string | — | Max rate as `upload/download` (e.g. `10M/10M`) |
| `limitAt` | string | — | Guaranteed rate as `upload/download` (e.g. `1M/1M`) |
| `comment` | string | — | Optional comment |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Limit the device at 192.168.1.50 to 10 Mbps on core-01."

---

## VRRP

### `list_vrrp_instances` — Read

List VRRP instances with their virtual IP, priority, and master/backup state.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `interface` | string | — | Filter by master interface name (exact match) |
| `limit` | integer | `100` | Max results to return (1–500) |

**Example prompt:** "Show VRRP instances on core-01 and which is master."

---

### `manage_vrrp_instance` — Write · Destructive · Idempotent

Add, remove, enable, or disable a VRRP instance. Idempotent by `name`. Assign the virtual IP afterwards with `manage_ip_address` on the VRRP interface.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `remove` \| `enable` \| `disable` | — | Operation to perform |
| `name` | string | — | VRRP interface name (idempotency key) |
| `interface` | string | — | Master interface (required for `add`) |
| `vrid` | integer | — | Virtual Router ID, 1–255 (required for `add`) |
| `priority` | integer | `100` | Router priority (1–254) |
| `interval` | integer | — | Advertisement interval in seconds |
| `version` | `2` \| `3` | `3` | VRRP protocol version |
| `comment` | string | — | Optional comment |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Add a VRRP instance named vrrp-lan on ether2 of core-01 with VRID 10 and priority 200."

---

## SNMP & NTP

### `get_snmp_settings` — Read

Read SNMP configuration: enabled state, community strings, and contact/location info.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |

**Example prompt:** "Is SNMP enabled on core-01 and what community string is configured?"

---

### `get_ntp_settings` — Read

Read NTP client configuration: enabled state, primary and secondary server addresses.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |

**Example prompt:** "What NTP servers is edge-01 using?"

---

### `manage_ntp_client` — Write · Destructive

Configure the RouterOS NTP client: enable/disable, set server addresses, mode, and optional VLAN source interface. Idempotent — no-op when values already match. Complements `get_ntp_settings`.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router identifier |
| `enabled` | boolean | — | Enable or disable the NTP client |
| `mode` | enum | — | `unicast`, `broadcast`, `multicast`, or `manycast` |
| `servers` | string | — | Comma-separated NTP server addresses or hostnames |
| `vlanInterface` | string | — | Source VLAN interface for NTP packets |
| `dryRun` | boolean | false | Preview without applying |

**Example prompt:** "Set the NTP servers to pool.ntp.org on router home-gw and enable the client"

---

## Netwatch

### `list_netwatch_entries` — Read

List Netwatch monitoring entries with their target hosts, probe intervals, and current status.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `host` | string | — | Filter by host (substring match) |
| `status` | `up` \| `down` \| `unknown` | — | Filter by current status |
| `limit` | integer | `100` | Max results to return (1–500) |

**Example prompt:** "Show all Netwatch entries on core-01 and which hosts are currently down."

---

### `manage_netwatch_entry` — Write · Destructive · Idempotent

Add, remove, enable, or disable a Netwatch monitoring entry. Idempotent by `host`.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add` \| `remove` \| `enable` \| `disable` | — | Operation to perform |
| `host` | string | — | Target IP address or hostname (idempotency key) |
| `port` | integer | — | TCP port to probe; ICMP when omitted |
| `interval` | string | — | Probe interval (e.g. `1m`; RouterOS default `1m`) |
| `timeout` | string | — | Probe timeout (e.g. `500ms`) |
| `comment` | string | — | Optional comment |
| `dryRun` | boolean | `false` | Preview without applying |

**Example prompt:** "Add a Netwatch entry for 8.8.8.8 on core-01 with a 30-second probe interval."

---

## Discovery & ARP

### `list_neighbors` — Read

List LLDP/CDP/MNDP neighbor discovery entries. Shows neighbor hostname, interface, platform, and IP.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `interface` | string | — | Filter by local interface name (substring match) |
| `limit` | integer | `100` | Max results to return (1–500) |

**Example prompt:** "What neighbors can core-01 see via LLDP?"

---

### `list_arp_entries` — Read

List ARP table entries with IP address, MAC, interface, and status.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `interface` | string | — | Filter by interface name (substring match) |
| `address` | string | — | Filter by IP address (substring match) |
| `macAddress` | string | — | Filter by MAC address (substring match) |
| `limit` | integer | `100` | Max results to return (1–500) |

**Example prompt:** "Show the ARP table on edge-01 for the ether2 interface."

---

## Diagnostics

> **SSH policy required for `ping` and `run_command`.** They connect via SSH, so the RouterOS user must have the `ssh` policy in its group in addition to the standard policies. `traceroute` and `torch` use the REST API (`POST /rest/tool/traceroute`, `/rest/tool/torch`) and need `test` and `rest-api` instead.
>
> **`torch` also requires the `sniff` policy.** RouterOS enforces packet-capture permissions separately.

### `ping` — Read

Send ICMP echo requests from the router to a target. 100% packet loss is a valid result, not an error.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `address` | string | — | Target IP address or hostname |
| `count` | integer | `4` | Number of ICMP echo requests (1–20) |
| `size` | integer | `56` | Packet size in bytes (14–65535) |
| `routingTable` | string | — | Routing table to use for the ping |

**Example prompt:** "Ping 8.8.8.8 from core-01 with 10 packets."

---

### `traceroute` — Read

Trace the network path from the router to a destination. Returns one entry per hop, numbered from 1, from RouterOS's final result: `address` (`null` when the hop did not answer), `loss` (%), `sent`, and `last`/`avg`/`best`/`worst`/`stdDev` in milliseconds (`last` is `"timeout"` for a lost probe). If the target is not reached within `maxHops`, each hop carries `error: "Too many hops"` and the text output says so. Timeouts and partial hops are valid results. RouterOS ends a REST command after 60 seconds; a trace that runs longer fails with `ROUTER_TIMEOUT` (`REST_SESSION_CLOSED`) — lower `count` or `maxHops`.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `address` | string | — | Target IP address or hostname |
| `count` | integer | `3` | Probes per hop (1–5) |
| `maxHops` | integer | `15` | Maximum number of hops (1–30) |

**Example prompt:** "Traceroute to 1.1.1.1 from edge-01."

---

### `torch` — Read

Capture a real-time traffic snapshot on an interface. RouterOS runs the capture for `duration` seconds; the call then returns the flows of the final update: addresses, ports, protocols, and `tx`/`rx` in bits per second and `txPackets`/`rxPackets` in packets per second.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `interface` | string | — | Interface name (e.g. `ether1`, `bridge1`) |
| `duration` | integer | `5` | Capture duration in seconds (1–30) |
| `srcAddress` | string | — | Filter flows by source IP |
| `dstAddress` | string | — | Filter flows by destination IP |

**Requires `test`, `rest-api` and `sniff` policies** on the RouterOS user group.

**Example prompt:** "Show me the top traffic flows on ether1 of core-01 for 10 seconds."

---

### `get_log` — Read

Read and filter the system log. Client-side filtering by topic, message prefix, and time window.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `limit` | integer | `100` | Maximum entries to return (1–500) |
| `offset` | integer | `0` | Pagination offset |
| `topics` | string[] | — | Include entries whose topics field contains any of these strings (e.g. `["firewall", "dhcp"]`) |
| `prefix` | string | — | Substring match against log message |
| `sinceMinutes` | integer | — | Only return entries from the last N minutes (1–1440), measured against the router's own clock (so it stays correct when the MikroMCP host is in a different timezone) |

**Example prompt:** "Show me firewall log entries from the last 30 minutes on core-01."

---

## Log Rules & Actions

### `list_log_rules` — Read

List RouterOS system logging rules with topics, action target, and enabled status.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router identifier |
| `topics` | string | — | Filter by topics (substring match) |
| `logAction` | string | — | Filter by action name (exact match) |
| `limit` | number | 100 | Maximum rules to return (1–500) |

**Example prompt:** "Show all log rules that send to disk on router home-gw"

---

### `manage_log_rule` — Write · Destructive

Add, remove, enable, or disable a RouterOS system logging rule. Idempotent by topics+action composite key.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router identifier |
| `action` | enum | — | `add`, `remove`, `enable`, or `disable` |
| `topics` | string | — | Log topics (e.g. `firewall`, `system,!debug`) |
| `logAction` | string | — | Log action name to route to (e.g. `memory`, `disk`) |
| `prefix` | string | — | Optional log entry prefix |
| `dryRun` | boolean | false | Preview without applying |

**Example prompt:** "Add a log rule to send firewall topics to the remote syslog action on router edge-r1"

---

### `list_log_actions` — Read

List RouterOS log action targets (memory, disk, remote syslog, etc.).

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router identifier |
| `type` | enum | — | Filter by type: `memory`, `disk`, `remote`, `echo`, `email` |
| `limit` | number | 100 | Maximum actions to return (1–500) |

**Example prompt:** "List all remote syslog action targets on router home-gw"

---

### `manage_log_action` — Write · Destructive

Add or remove a RouterOS log action target. Idempotent by name. `type` is required when adding.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router identifier |
| `action` | enum | — | `add` or `remove` |
| `name` | string | — | Action name (idempotency key) |
| `type` | enum | — | Action type (required for add): `memory`, `disk`, `remote`, `echo`, `email` |
| `remote` | string | — | Remote syslog server IP (for `type=remote`) |
| `remotePort` | number | — | Remote syslog UDP port (default 514) |
| `diskFileName` | string | — | Disk log file name (for `type=disk`) |
| `dryRun` | boolean | false | Preview without applying |

**Example prompt:** "Add a remote syslog action named 'central-syslog' pointing to 10.0.0.50 on router home-gw"

---

## Change Management

These tools work together as a workflow: `plan_changes` → `apply_plan` → `rollback_change` (if needed).

### `plan_changes` — Write (preview only)

Preview a sequence of write operations without applying them. Each step is run with `dryRun=true` against live router state, so the preview reflects actual current config. Use `apply_plan` to execute the same steps for real.

The result carries a `planFingerprint`, and each step a `stateFingerprint`. They are hashes of the configuration under the paths each step touches, read before the dry runs: dynamic records are dropped (except those a step acts on, such as the dynamic lease `manage_dhcp_lease` makes static), counters and status fields (`bytes`, `packets`, a lease's `expires-after`, a peer's `last-handshake`, and so on) are left out, and record order is kept. Pass `planFingerprint` to `apply_plan` so the plan is refused if any of that configuration changes in between. When the state cannot be read, the result has no `planFingerprint` and says so.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `steps` | object[] | — | Ordered list of operations to preview (1–10 steps) |
| `steps[].tool` | string | — | Name of the MikroMCP tool to invoke |
| `steps[].params` | object | — | Tool parameters (omit `routerId` and `dryRun` — injected automatically) |

**Example prompt:** "Plan these changes on core-01: add a firewall rule to drop 1.2.3.4, then add it to the blocked-ips address list."

---

### `apply_plan` — Write · Destructive

Execute a sequence of write operations in order. Takes a snapshot of affected RouterOS paths before applying, enabling rollback via `rollback_change`. Stops and reports on the first step that fails. A `manage_firewall_rule` step runs behind its own auto-revert job (see `manage_firewall_rule`); the step's result and its journal entry carry `autoRevert`, and a step that cuts off access stops the plan with `AUTO_REVERT_PENDING`.

With `planFingerprint`, before the first step runs, `apply_plan` checks that `routerId` and `steps` are the ones `plan_changes` previewed (`PLAN_MISMATCH` if not) and that the configuration each step touches is still what `plan_changes` read (`PLAN_STATE_CHANGED`, a `CONFLICT`, if not). Either way nothing is applied: run `plan_changes` again and review. This check runs for every role, admins included. A `confirmationToken` for `apply_plan` is also bound to the configuration of every step's paths when it was issued (see [Security](Security#change-safety)).

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `steps` | object[] | — | Ordered list of operations to apply (1–10 steps) |
| `steps[].tool` | string | — | Name of the MikroMCP tool to invoke |
| `steps[].params` | object | — | Tool parameters (omit `routerId` — injected automatically) |
| `planFingerprint` | string | — | The `planFingerprint` from `plan_changes`. Refuses the plan if the steps differ from the previewed ones or the configuration they touch changed since. Recommended |
| `confirmationToken` | string | — | HMAC confirmation token (required in HTTP mode) |

**Example prompt:** "Apply the plan we just previewed on core-01, with its planFingerprint, so it stops if anything changed since."

---

### `rollback_change` — Write · Destructive

Restore the state captured before a previous write. On RouterOS that is the section state before an `apply_plan` run; on a SwOS switch the `.b` endpoints `apply_swos_config` or `write_swos_blob` wrote (one whose write failed or went unanswered included, since it may have been applied), re-posted in a lockout-safe order (on full SwOS a VLAN table holding both the current and the old VLANs, then the per-port settings, then the old table). When one of those writes fails or is not answered, the rest are not sent and the result is `SWOS_ROLLBACK_INCOMPLETE`, naming what was restored and what was not. `apply_swos_config` snapshots six endpoints, but the ones it did not write are left alone, so changes made to them since are kept. A restored endpoint goes back as a whole, so a later change to another setting on that same endpoint is undone too. A journal entry from 1.21.0 or earlier, or one whose outcome was never recorded (the server stopped mid-write), does not say what was written: there every snapshotted endpoint is restored, so check the dry run first. An entry that wrote nothing returns `nothing_written`. Uses the snapshot stored in the write journal. The `journalId` comes from the write's result or from `list_journal`; a dry-run entry returns `dry_run_entry` and restores nothing, since its snapshot would undo any change made after the preview.

**Which writes can be undone.** Every real write response says whether `rollback_change` can undo it, in a `rollback` field. `{ available: true, journalId, snapshotted }` means the configuration under those paths was snapshotted before the write (and the text carries the `Journal ID`). `{ available: false, reason, detail }` means there is nothing to restore: `NO_SNAPSHOT` for a tool that takes no snapshot, `NOTHING_WRITTEN` for an `apply_swos_config` that found nothing to change, or `SNAPSHOT_FAILED` when the snapshot was attempted and failed (the write still ran). Dry runs, `plan_changes`, `apply_plan` (each step has its own `journalId`) and `rollback_change` carry no `rollback` field. These write tools take no snapshot, so their changes need an undo you note yourself: `run_command`, `run_script`, `reboot`, `manage_wifi_interface`, `manage_ip_service`, `manage_interface_list`, `manage_interface_list_member`, `manage_container_env`, `manage_container_mount`, `manage_upgrade`, `create_backup`, `export_config`, `delete_file`, `fetch_url` and the SwOS `save_swos_backup`, `restore_swos_backup`, `upgrade_swos_firmware` and `set_swos_password`. `write_swos_blob` and `apply_swos_config` snapshot the SwOS endpoints they write. Every other RouterOS write tool snapshots the section it changes. `run_command` is journaled for audit like every write (see `list_journal`) but is never snapshotted, whatever the command.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `journalId` | string | — | Journal entry ID from `write-journal.ndjson` to roll back |
| `dryRun` | boolean | `false` | Preview the restore plan without applying changes |

**Example prompt:** "Roll back the last change on core-01 — something broke after the firewall update."

> **Diffing behaviour:** rollback identifies which records to update, create, or remove by matching snapshot records to current records using a per-RouterOS-path semantic key (e.g. `name` for most named resources, `host` for netwatch entries). For singleton settings resources without a natural identity field — notably `system/clock` — no semantic key is defined and rollback falls back to whole-record signature matching, which may reapply a changed record as a delete-then-create rather than an in-place update.
>
> **Safety limits:** snapshots store only restorable configuration — dynamic (router-generated) records are excluded and runtime/counter fields (`bytes`, `packets`, `dynamic`, `rx-byte`, uptime, …) are stripped, so counters never cause spurious diffs and are never written back. For order-sensitive paths (`ip/firewall/filter`, `ip/firewall/nat`, `ip/firewall/mangle`, `routing/rule`) the restore re-creates removed entries at the **end** of the list — rule **order is not restored**, and the plan returns a warning to review ordering manually. Deleted **users are never recreated** (passwords are not stored in snapshots; recreation would produce a password-less login) — the plan warns instead. Warnings appear in both the dry-run and applied result.

---

### `list_journal` — Read

List recent entries from the server's write journal — every journaled write with its `journalId`, timestamp, tool, router, parameters (as redacted at write time), snapshot ids and outcome, newest first. Use it to recover a lost `journalId` for `rollback_change` or to audit what was written when. Each entry carries `dryRun` and `rollbackable`; only `rollbackable: true` entries can be rolled back — dry runs and writes without snapshots (`run_command`, `plan_changes`) cannot. Results are scoped to the caller's `allowedRouters`.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Only entries for this router id (filter, not target) |
| `tool` | string | — | Only entries written by this tool |
| `limit` | integer | `20` | Max entries to return (1–500) |

**Example prompt:** "Show me the last 10 writes on edge-01 — I lost the journal ID of the firewall change and need to roll it back."

---

## Fleet Operations

### `list_routers` — Read

List the routers configured in the registry (`routers.yaml`) so you can discover valid `routerId` values and tags for targeting other tools. Reflects local config only — no RouterOS API call, and no credentials in the response. Results are scoped to the caller's `allowedRouters` (an unrestricted identity sees the whole fleet). Each row includes `id`, `host`, `port`, `tlsEnabled`, `tags`, `rosVersion`, and `isDefault`. The `rosVersion` is what `routers.yaml` states — it can lag a router upgrade, and it is still what MikroMCP uses to choose version-dependent REST paths. Once `get_system_status` or `check_router_health` has reached a RouterOS router, its row also carries `rosVersionSeen` and `rosVersionSeenAt` (an ISO timestamp): the version the router reported to this server, so a stale `routers.yaml` shows up next to the live value. The observation lives in memory only, so it is absent after a restart, and it is not shown after the router's `host` changes. SwOS switches never carry it. Ask `get_system_status` when the live version matters (e.g. before version-dependent commands).

| Parameter | Type | Default | Description |
|---|---|---|---|
| `tags` | string[] | — | Only return routers having any of these tags (e.g. `["edge", "prod"]`) |

**Example prompt:** "What routers are configured, and which tags can I use with bulk_execute?"

---

### `reload_config` — Write · Destructive · Idempotent

Re-read `routers.yaml` and `identities.yaml` without restarting the server, and report which routers and identities were added, removed or changed — by id and, for routers, by field name, never by value. It does the same as sending the server `SIGHUP`, so a host changed in `routers.yaml` takes effect without a restart and without dropping the MCP connection.

Both files are read and checked first. If either is missing or invalid, nothing changes, the running configuration stays in force and the error names the problem (`RELOAD_REFUSED`). In HTTP mode a file with `readonly` or `operator` identities is refused unless `MIKROMCP_CONFIRMATION_SECRET` is set, the same rule as at startup. After a reload the pooled connection and circuit breaker of every changed or removed router are dropped, so the next call connects with the new settings, and cached identity tokens are cleared, so a revoked token stops working at once. A call already running when the reload happens finishes with the settings it started with.

Needs an `admin` or `superadmin` identity (`RELOAD_NOT_ALLOWED` otherwise); stdio without a configured identity is `superadmin`. Settings that come from `MIKROMCP_*` environment variables, including the HTTP port and rate limit, are not reloaded: restart the server for those. On Windows there is no `SIGHUP`; use this tool.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `dryRun` | boolean | `false` | Check both files and report what would change, without changing the running server |

**Example prompt:** "I changed the host of one switch in routers.yaml. Check the files with a dry run, then reload the configuration."

---

### `check_router_health` — Read

Probe one device — RouterOS routers via `system/resource`, SwOS switches via `sys.b` — and report health, firmware version, uptime, and (RouterOS only) CPU load and memory. Unlike other tools it never throws: an unreachable device is reported with `healthy: false`. It is itself a fleet tool, so `bulk_execute` and `bulk_read` refuse it (`BULK_SELF_REFERENCE`); to sweep a fleet, call `list_routers` and then `check_router_health` once per router.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router or switch |

**Example prompt:** "Is core-01 healthy right now?"

**Example prompt (fleet):** "List the routers tagged 'production', check the health of each one, and flag any that are unreachable."

---

### `bulk_execute` — Write · Destructive

Fan out any single-router tool call to multiple routers by ID or tag with configurable concurrency. Fleet tools cannot be used as the inner tool. Read-only tools fan out immediately. Write tools require a two-step confirmation flow from every role (see below). To fan out a read-only tool, prefer `bulk_read` (below): it cannot run writes, so a client can allow it without allowing `bulk_execute`.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `toolName` | string | — | Name of the single-router tool to fan out |
| `routerIds` | string[] | — | List of router IDs to target (use `tags` or `routerIds`, not both) |
| `tags` | string[] | — | Target all routers with ALL of these tags (mutually exclusive with `routerIds`) |
| `params` | object | — | Parameters for the tool call (omit `routerId` — injected per router) |
| `concurrency` | integer | `5` | Maximum simultaneous calls (1–20) |
| `confirmationToken` | string | — | Fleet confirmation token from a prior `APPROVAL_REQUIRED` response. Required to fan out any write tool. |

#### Fanning out write tools (two-step confirmation)

Any inner tool that is not read-only needs a fleet token. Tokens are signed with `MIKROMCP_CONFIRMATION_SECRET`, or with a random per-process secret when it is unset (such tokens stop working after a restart). The flow is:

1. Call `bulk_execute` with the desired `toolName`, `routerIds`/`tags`, and `params` — **without** `confirmationToken`. The server returns an `APPROVAL_REQUIRED` error containing a `confirmationToken` in its `details`.
2. Re-submit the **identical** call with `confirmationToken` set to the value from step 1. The tool fans out to all resolved routers.

Tokens expire after 5 minutes and are single-use. If the router set or params change between calls, the token is rejected. A token is also bound to the configuration the inner tool touches on every targeted router when it was issued: if that changes on any of them before the second call, the call is refused with `CONFIRMATION_STATE_CHANGED` and nothing runs. Get a fresh token and review again. A router whose state cannot be read is named in the `APPROVAL_REQUIRED` details (`unreadableRouterIds`) and, if it still cannot be read on the second call, is skipped with a `STATE_UNREADABLE` error instead of written. These reads run at most `concurrency` routers at a time.

Each per-router call runs through the same safety layers as a direct call: authorization, maintenance-window enforcement (destructive tools are blocked per-router outside a configured window and reported as that router's error), the per-router circuit breaker, and automatic retry for read-only inner tools. A failure or blocked window on one router does not stop the others — results are aggregated with per-router status.

**Example prompt (read-only):** "Run `list_interfaces` on all routers tagged 'branch' and summarize the results."

**Example prompt (write):** "Reboot all routers with tag 'maintenance-window'. First call `bulk_execute` with `toolName: reboot` to get a confirmation token, then re-submit with that token."

---

### `bulk_read` — Read

Fan out a read-only single-router tool to multiple routers by ID or tag — the same targeting, concurrency, and per-router safety layers as `bulk_execute`, restricted to reads. The server accepts an inner tool only if it is annotated `readOnlyHint: true` and is not one of the traffic-generating diagnostics `ping`, `traceroute`, `torch`, or `bandwidth_test`; anything else fails before any router is contacted with `BULK_READ_TOOL_NOT_READ_ONLY`, pointing at `bulk_execute`. Fleet tools are refused with `BULK_SELF_REFERENCE`. There is no confirmation token, snapshot, or journal entry, and, like a direct read, no audit record.

It runs one tool with one set of parameters on many routers in a single request; it does not batch different queries against one router. When the HTTP rate limit is the concern (see [Running](Running#http-transport)), many routers in one `bulk_read` cost one request, while many queries to one router are better combined into one filtered query.

Because the restriction is enforced by the server, a client that approves tools by name (for example a Claude Code permission rule for `mcp__mikromcp__bulk_read`) can allow fleet-wide reads without prompting, while `bulk_execute` stays behind a prompt.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `toolName` | string | — | Name of the read-only single-router tool to fan out (e.g. `list_interfaces`) |
| `routerIds` | string[] | — | List of router IDs to target (use `tags` or `routerIds`, not both) |
| `tags` | string[] | — | Target all routers with ALL of these tags (mutually exclusive with `routerIds`) |
| `params` | object | — | Parameters for the tool call (omit `routerId` — injected per router) |
| `concurrency` | integer | `5` | Maximum simultaneous calls (1–20) |

Each per-router call goes through authorization, the platform check, the per-router circuit breaker, and automatic retry. A failure on one router does not stop the others; results are aggregated with per-router status and succeeded/failed counts.

**Example prompt:** "Use bulk_read to run `list_ip_addresses` on every router tagged 'home' and flag any subnet configured on more than one router."

---

## DNS Settings

### `manage_dns_settings` — Write · Destructive · Idempotent

Update DNS resolver settings. Idempotent — returns `no_change` if nothing differs.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `servers` | string | — | Comma-separated upstream DNS server IPs |
| `allowRemoteRequests` | bool | — | Allow router to answer DNS queries from the network |
| `maxUdpPacketSize` | int (512–65535) | — | Maximum UDP packet size in bytes |
| `cacheMaxTtl` | string | — | Maximum cache TTL (e.g. `1d`) |
| `cacheSize` | int | — | DNS cache size in KiB |
| `dryRun` | boolean | `false` | Preview changes without applying |

**Example prompt:** "Set the DNS servers on router home-gw to 1.1.1.1 and 8.8.8.8"

---

## Files

### `delete_file` — Write · Destructive

Delete a file from the router filesystem by name. Idempotent — returns `not_found` gracefully if the file does not exist.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `name` | string | — | Exact file name (e.g. `flash/backup.backup`) |
| `dryRun` | boolean | `false` | Preview deletion without removing |

**Example prompt:** "Delete flash/old-backup.backup from router branch-1"

---

## IPSec Policies

### `manage_ipsec_policy` — Write · Destructive · Idempotent

Add, remove, enable, or disable an IPSec policy. Idempotent by composite key `srcAddress`+`dstAddress`+`tunnel`.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add`\|`remove`\|`enable`\|`disable` | — | Action to perform |
| `srcAddress` | string | — | Source CIDR |
| `dstAddress` | string | — | Destination CIDR |
| `tunnel` | bool | `false` | Tunnel mode (part of idempotency key) |
| `ipsecAction` | `encrypt`\|`discard`\|`none` | — | IPSec action (required for add) |
| `level` | `require`\|`use`\|`unique` | `require` | SA level |
| `saSourceAddress` | string | — | SA source IP for tunnel mode |
| `saDstAddress` | string | — | SA destination IP for tunnel mode |
| `dryRun` | boolean | `false` | Preview changes without applying |

**Example prompt:** "Add an IPSec encrypt policy from 10.0.0.0/24 to 192.168.1.0/24 in tunnel mode on router vpn-hub"

---

## WireGuard Interfaces

### `manage_wireguard_interface` — Write · Destructive · Idempotent

Add, remove, enable, or disable a WireGuard interface. Idempotent by name. RouterOS generates the private key on create — it is never passed in. The public key is returned after creation.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add`\|`remove`\|`enable`\|`disable` | — | Action to perform |
| `name` | string | — | Interface name (idempotency key) |
| `listenPort` | int (1–65535) | — | UDP listen port (RouterOS picks one if omitted) |
| `mtu` | int (1280–65535) | `1420` | MTU |
| `comment` | string | — | Optional comment |
| `dryRun` | boolean | `false` | Preview changes without applying |

**Example prompt:** "Create a new WireGuard interface named wg1 listening on port 51821 on router vpn-hub"

---

## Container Configuration

### `get_container_config` — Read

Read global container configuration: registry URL, RAM high-water mark, and veth interface name.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |

**Example prompt:** "Show me the container configuration on router core"

---

### `manage_container_config` — Write · Destructive · Idempotent

Update global container settings (registry URL, RAM high-water mark, veth interface). Idempotent — returns `no_change` if nothing differs.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `registryUrl` | string | — | Container registry URL |
| `ramHighMb` | int | — | RAM high-water mark in MB |
| `vethInterface` | string | — | Veth interface name |
| `dryRun` | boolean | `false` | Preview changes without applying |

**Example prompt:** "Set the container registry to https://my.registry.io on router core"

---

### `list_container_envs` — Read

List container environment variable entries, optionally filtered by container name.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `name` | string | — | Filter by container name (exact match) |
| `limit` | int (1–500) | `100` | Maximum entries to return |

**Example prompt:** "List all environment variables for container my-app on router core"

---

### `manage_container_env` — Write · Destructive · Idempotent

Add or remove a container environment variable. Idempotent by `name`+`key`. `add` returns `already_exists` if the entry matches; throws `CONFLICT` if the key exists with a different value.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add`\|`remove` | — | Action to perform |
| `name` | string | — | Container name |
| `key` | string | — | Environment variable name |
| `value` | string | — | Environment variable value (required for add) |
| `dryRun` | boolean | `false` | Preview changes without applying |

**Example prompt:** "Add environment variable DEBUG=true to container my-app on router core"

---

### `list_container_mounts` — Read

List container volume mount definitions with source path, destination path, and mount name.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `name` | string | — | Filter by mount name (exact match) |
| `limit` | int (1–500) | `100` | Maximum entries to return |

**Example prompt:** "Show me all container mounts on router core"

---

### `manage_container_mount` — Write · Destructive · Idempotent

Add or remove a container volume mount. Idempotent by `name`. `add` returns `already_exists` if mount exists with matching paths; throws `CONFLICT` if name exists with different paths.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add`\|`remove` | — | Action to perform |
| `name` | string | — | Mount name (idempotency key) |
| `src` | string | — | Host source path (required for add) |
| `dst` | string | — | Container destination path (required for add) |
| `dryRun` | boolean | `false` | Preview changes without applying |

**Example prompt:** "Add a mount named app-data mapping /mnt/data to /data for containers on router core"

---

## Network Diagnostics

### `bandwidth_test` — Read

Run a RouterOS bandwidth test from the router to a remote host running a RouterOS btest server. Returns TX/RX throughput in Mbps. Saturates the link and is not auto-retried.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `address` | string | — | Remote host running RouterOS btest server |
| `protocol` | `tcp`\|`udp` | `tcp` | Test protocol |
| `direction` | `send`\|`receive`\|`both` | `both` | Test direction |
| `duration` | int (1–20) | `5` | Test duration in seconds |

**Example prompt:** "Run a bandwidth test from router home-gw to 192.168.99.2 for 10 seconds"

---

### `fetch_url` — Write · Destructive

Send an HTTP/HTTPS GET or POST request from the router. The response body is returned inline in the text result (capped at 64 KB, with `[TRUNCATED]` appended; `body_length` gives the full size). Use `outputFile` to save to the router filesystem instead.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `url` | string | — | URL to fetch |
| `method` | `GET`\|`POST` | `GET` | HTTP method |
| `httpData` | string | — | Request body for POST |
| `outputFile` | string | — | Router file path to save response instead of returning inline |

**Example prompt:** "Fetch http://10.0.0.1/status from router core-sw and show me the response body"

---

### `list_connections` — Read

List active connection tracking entries from the router firewall table. Filters applied client-side.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `srcAddress` | string | — | Substring match on source address |
| `dstAddress` | string | — | Substring match on destination address |
| `protocol` | string | — | Exact match (e.g. `tcp`, `udp`) |
| `limit` | int (1–500) | `100` | Maximum connections to return |

**Example prompt:** "Show me all active TCP connections from 192.168.1.0/24 on router edge"

---

## Interface Lists

### `list_interface_lists` — Read

List all interface lists defined on the router.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `limit` | int (1–500) | `100` | Maximum lists to return |

**Example prompt:** "List all interface lists on router core"

---

### `list_interface_list_members` — Read

List interface list memberships — which interface belongs to which list (e.g. `WAN`, `LAN`), including dynamic members.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `list` | string | — | Only members of this interface list |
| `interface` | string | — | Only memberships of this interface |
| `limit` | integer | `100` | Results per page (1–500) |
| `offset` | integer | `0` | Pagination offset |

**Example prompt:** "Which interfaces are in the WAN list on router edge?"

---

### `manage_interface_list` — Write · Destructive · Idempotent

Add or remove an interface list. Idempotent by name. Removing a list that has members is blocked by RouterOS.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add`\|`remove` | — | Action to perform |
| `name` | string | — | Interface list name (idempotency key) |
| `comment` | string | — | Optional comment |
| `dryRun` | boolean | `false` | Preview changes without applying |

**Example prompt:** "Create an interface list named WAN on router edge"

---

### `manage_interface_list_member` — Write · Destructive · Idempotent

Add or remove an interface from an interface list. Idempotent by `list`+`interface` composite key.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add`\|`remove` | — | Action to perform |
| `list` | string | — | Interface list name |
| `interface` | string | — | Interface name to add/remove |
| `comment` | string | — | Optional comment |
| `dryRun` | boolean | `false` | Preview changes without applying |

**Example prompt:** "Add ether1 to the WAN interface list on router edge"

---

## PPP Profiles

### `list_ppp_profiles` — Read

List PPP profiles including the built-in `default` and `default-encryption` profiles.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `name` | string | — | Filter by profile name (exact match) |
| `limit` | int (1–500) | `100` | Maximum profiles to return |

**Example prompt:** "Show me all PPP profiles on router isp-edge"

---

### `manage_ppp_profile` — Write · Destructive · Idempotent

Add, update, or remove a PPP profile. Idempotent by name. `update` returns `no_change` when values already match. Built-in profiles cannot be removed.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target router |
| `action` | `add`\|`update`\|`remove` | — | Action to perform |
| `name` | string | — | Profile name (idempotency key) |
| `localAddress` | string | — | Local IP for router end of PPP link |
| `remoteAddress` | string | — | IP or pool name assigned to client |
| `dnsServer` | string | — | DNS server IP pushed to client |
| `rateLimit` | string | — | Rate limit string (e.g. `10M/10M`) |
| `sessionTimeout` | string | — | Session timeout (e.g. `1h`) |
| `comment` | string | — | Optional comment |
| `dryRun` | boolean | `false` | Preview changes without applying |

**Example prompt:** "Create a PPP profile named broadband with rate limit 10M/10M and session timeout 24h on router isp-edge"

---

## SwOS

> **Experimental.** These tools run only against devices configured with `deviceType: "swos"` in `routers.yaml` (MikroTik SwOS or SwOS Lite firmware, e.g. CSS318, CSS326, CSS610-8P-2S+). They speak the reverse-engineered `.b` HTTP API with digest auth — no RouterOS REST. RouterOS tools aimed at a switch fail with `PLATFORM_MISMATCH`, and vice versa. The SwOS Lite schema is pinned to a CSS610-8P-2S+ on SwOS Lite 2.21, the full SwOS keys to the field declarations of the SwOS 2.18 web UI and verified on a CSS318-16G-2S+ on SwOS 2.19 (export, apply, read-back); other models decode on a best-effort basis, with unrecognised keys preserved under `_raw`, and every write reports whether the switch's firmware is one the schema was verified against.

### `list_swos_endpoints` — Read

List the `.b` endpoints supported by this server with their decoded field names, and a `notes` entry for every field that needs one — for example on `sys.b`, `ip` is the live management address while `static_ip` and `addr_acq` are stored settings that do not move it by themselves, and `allow_from_*` restrict where the switch answers. Schema introspection only — no device call.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target switch |

**Example prompt:** "Which SwOS endpoints does the server know for the access switch?"

---

### `get_swos_status` — Read

Retrieve status from a SwOS switch: identity, model, firmware, uptime (as days/hours/minutes/seconds), temperatures and fans where the switch reports them, per-port link state with the negotiated speed and duplex (a forced speed is marked; a port without link shows only `down`), PoE mode/state/power, and SFP modules. The firmware line states whether the decode schema has been verified against that release.

A switch without PoE or SFP cages does not serve `poe.b` or `sfp.b`; those are listed under `notServed` instead of as failures. A failure to read `sys.b` or `link.b` is always reported as an error.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target switch |
| `include` | `link.b`\|`sys.b`\|`poe.b`\|`sfp.b`[] | all four | Which status endpoints to fetch |

**Example prompt:** "What's the status of the core switch — port links, PoE, and SFP modules?"

---

### `get_swos_endpoint` — Read

Fetch and decode a single SwOS `.b` endpoint (`link.b`, `sys.b`, `poe.b`, `lacp.b`, `rstp.b`, `snmp.b`, `fwd.b`, `vlan.b`, `!stats.b` on SwOS Lite or `stats.b` on full SwOS, `sfp.b`, `host.b`, `acl.b`, ...) as structured data. Unknown keys are preserved under `_raw`. Per-port bitmasks inside record lists (VLAN members, IGMP member ports, ACL source ports) decode to one flag per port; for those endpoints the tool also reads `link.b` to learn the port count. Long decodes are truncated in the text response only — `structuredContent` always carries the full result. On SwOS Lite, `vlan.b` rows decode to `vid` (the VLAN ID), `members` (one flag per port) and `igmp` (IGMP snooping on or off). The Lite layout was checked against the web UI on one CSS610 (SwOS Lite 2.21), not against a capture with VLANs. The table can be read there but not written (`write_swos_blob` takes no record lists, and `apply_swos_config` refuses `vlans` on SwOS Lite).

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target switch |
| `endpoint` | enum | — | `.b` endpoint to fetch (see `list_swos_endpoints`) |

**Example prompt:** "Show me the RSTP state of the switch — roles and root path costs."

---

### `write_swos_blob` — Write · Destructive · Idempotent

Mutate a SwOS `.b` endpoint. The full blob is read, the given fields are merged in, and the entire blob is written back (the firmware only accepts whole-blob writes). Untouched fields are re-sent byte-for-byte.

`dryRun` defaults to `true` — always preview first. Before a real write the pre-write blob is snapshotted, so the call can be undone with `rollback_change` using its journal ID. When every requested value already matches, the tool returns `no_change` and writes nothing.

Values are given by decoded field name (from `list_swos_endpoints`) or by a raw wire key already present in the blob; anything else — including a schema field this device's firmware does not send — is rejected rather than injected. Option fields take the enum name (e.g. `auto` for PoE out mode), encoded for the SwOS dialect the switch speaks. IP fields take a dotted quad (`192.168.88.1`) and MAC fields six hex pairs (`64:d1:54:00:00:01`); anything else is refused. A per-port field given a single value applies it to **every** port — the firmware has no per-port addressing here, so partial-port changes require passing an array covering every port. Per-port bitmasks (`enabled`, `flow_rx`, …) are one number, not a list of flags.

A real write to `sys.b` that changes how the switch is reached — the live address `ip`, `static_ip`, `addr_acq`, or any `allow_from_*` setting — is refused with `SWOS_MANAGEMENT_CHANGE_REFUSED` unless `includeManagement` is `true`, because it can cut the session that makes the write (the same gate `apply_swos_config` uses). A dry run previews it without the flag. Both the preview and the write return `warnings`: `static_ip` and `addr_acq` are stored configuration that did not move the live address on SwOS Lite 2.21 (writing `ip` did), so the warning names the live address and any stored one that differs; an `allow_from_*` change warns that a session not matching it, this one included, loses access.

A management write can end with the switch no longer answering this client, because it moved or now restricts where it answers. When such a write times out, the tool reads the endpoint back instead of failing. If the new values are there, the result is a normal `written`. If the switch does not answer at all, the result is `written_unverified`: the write has probably landed but is not confirmed, so update the router's host in `routers.yaml` if the address changed and check with `get_swos_status`. If the switch answers with the old values, the write did not land: the tool returns `SWOS_WRITE_NOT_APPLIED` (retrying is safe). Only a timeout or `ROUTER_UNREACHABLE` on the read-back counts as the switch not answering; any other read-back failure (authentication, an HTTP error, an undecodable answer) keeps the original `ROUTER_TIMEOUT` error. Any other write that times out stays an error.

Device-generated tables (`!stats.b`, `stats.b`, `!dhost.b`, `!igmp.b`, `!aclstats.b`) are read-only and cannot be targeted, and neither can record lists (`vlan.b`, `host.b`, `acl.b`) — a field merge cannot express "edit row 3", and writing one would replace the table rather than edit it.

Every result — dry run and real write — carries a `compatibility` verdict comparing the switch's model and firmware against the set the schema was validated on, plus any wire keys the schema does not map. It warns; it does not block. See [Configuration → Firmware compatibility](Configuration).

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target switch |
| `endpoint` | enum | — | `.b` endpoint to write (writable ones only) |
| `fields` | object | — | Values by decoded field name (or raw wire key) |
| `dryRun` | boolean | `true` | Preview the resulting blob without writing |
| `includeManagement` | boolean | `false` | Allow a real `sys.b` write that changes how the switch is reached (`ip`, `static_ip`, `addr_acq`, `allow_from_*`) |

**Example prompt:** "Preview setting PoE out mode to auto on all ports of the access switch, then apply it."

---

### `get_swos_config` — Read

Export the switch's configuration as one YAML document: system settings (including how the switch is reached), every port's name, enabled state, speed and negotiation, VLAN settings, isolation (`forward_to`), storm and flood control and LAG, the VLAN table (full SwOS) and SNMP. The SNMP community is never exported. The document is exactly the input of `apply_swos_config`, so it doubles as a backup you can read, diff and commit.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target switch |

**Example prompt:** "Export the core switch's config so I can commit it next to the network plan."

---

### `apply_swos_config` — Write · Destructive · Idempotent

Apply a switch config document (`version: 1`, then any of `system`, `ports`, `vlans`, `snmp`) to a SwOS switch. A port takes `name`, `enabled`, `vlan_mode`, `vlan_receive`, `default_vlan`, `force_vlan`, `forward_to` (its Port Isolation row), `storm_rate` (1-100 %), `limit_unknown_unicast`, `flood_unknown_multicast`, `lag_mode` and `lag_group` (full SwOS only for storm rate and LAG), `auto_negotiation`, and — with `auto_negotiation: false` on the same port — a forced `speed` and `full_duplex` (copper ports 10M or 100M, SFP+ cages 1G to 10G, as SwOS 2.19 allows). Only the settings the document names change, down to single VLAN fields; everything else on the switch is re-sent byte-for-byte. The tool reads the switch, plans every change, and writes only the endpoints that change: the VLAN table grows first (new VLANs and new members), then the per-port VLAN settings, port names/enabled and SNMP, then the table shrinks (removed VLANs and members), then the system settings. No port loses its default VLAN halfway through.

`dryRun` defaults to `true`. Two kinds of change can cut off the session applying them, each behind its own flag. Changes to how the switch is reached (`address_acquisition`, `static_ip`, `allow_from`, `allow_from_ports`, `allow_from_vlan`) are refused in a real apply unless `includeManagement` is `true`; a dry run previews them without the flag and says so in `warnings`. A plan whose `warnings` show a linked port being cut off is refused unless `acceptLockoutRisk` is `true`: its untagged traffic moved to another VLAN or dropped (a strict port outside its default VLAN, a filtering port whose default VLAN is gone), a trunk losing tagged VLANs or becoming an access port, a forced VLAN, a port that starts filtering VLANs (its VLAN mode leaving `disabled`), the allow-from VLAN pruned or an allow-from port leaving it, every linked port dropped from `allow_from_ports`, a port disabled, renegotiating, losing forwarding to another linked port, or moving in or out of a LAG. The checks run on the switch's state after the whole plan, ports the document does not name included, but only ports with a link count and only risks the plan introduces: a problem the switch already has does not block an unrelated change. A document that moves management to another VLAN (`allow_from_vlan`) and changes a port's VLAN settings (`vlan_mode`, `vlan_receive`, `default_vlan`, `force_vlan`, `forward_to`) or the VLAN table's membership at the same time is refused with `SWOS_MANAGEMENT_MOVE_UNORDERED` (a dry run shows it as a warning), because that cannot be written in a safe order: the system settings go last and cut the session the moment they take effect. Apply the VLAN changes first, check that the switch answers from the new VLAN, then move management in a second apply; a move together with names, storm or flood control, LAG or identity changes is fine. `${NAME}` may name only a secret bound to the switch by its `secrets` list in `routers.yaml` (`SWOS_CONFIG_SECRET_NOT_BOUND` otherwise); a switch without a list may reference no secret at all. `snmp.community` may be `${NAME}`, replaced by the server's `MIKROMCP_SECRET_<NAME>` value, so a committed config never holds it; no other field may reference a secret, and the community never appears in plans, errors or rollback previews. A community written out in the document is redacted before the call reaches the audit log and the write journal, and a YAML error names a line and column without quoting the line. A real apply snapshots all six endpoints first; the result names any endpoint whose snapshot failed, says so when none was recorded (a real apply through `bulk_execute` is snapshotted per switch like a direct call), and `rollback_change` restores the ones the apply wrote in a lockout-safe order (both VLAN tables, then per-port settings, then the old table). Writing the VLAN table needs full SwOS (SwOS Lite's `vlan.b` keys are unverified).

```yaml
version: 1
system:
  independent_vlan_lookup: true
  igmp_snooping: true
  igmp_querier: true
  dhcp_trusted_ports: [17]
ports:
  1:  { name: desk, vlan_mode: strict, vlan_receive: only_untagged, default_vlan: 20 }
  17: { name: uplink, vlan_mode: strict, vlan_receive: only_tagged, default_vlan: 1 }
vlans:
  - { id: 20, name: STAFF, members: [1, 17], igmp_snooping: true }
snmp:
  enabled: true
  community: ${SNMP_COMMUNITY}
```

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target switch |
| `config` | string \| object | — | The config as YAML text or as an object |
| `dryRun` | boolean | `true` | Plan and show every change without writing |
| `includeManagement` | boolean | `false` | Allow a real apply to change how the switch is reached (address, allow-from) |
| `acceptLockoutRisk` | boolean | `false` | Apply a plan whose warnings show a linked port being cut off |
| `pruneVlans` | boolean | `true` | With a `vlans` list, remove VLANs the list does not name |

**Example prompt:** "Plan applying the switch config in office-switch.yml to the core switch, show me every change, then apply it."

---

### `save_swos_backup` — Write

Download the switch's own configuration backup (`backup.swb`, what the web UI's Save Backup produces) into `<MIKROMCP_DATA_DIR>/swos/` (owner-only folder and file), named after the switch, model, firmware and time, with its SHA-256. The file is MikroTik's opaque format and restores only onto the same model. A switch on factory defaults has nothing to save. It changes nothing on the switch, but it writes a file on the server, so it is audited like a write.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target switch |

**Example prompt:** "Save a backup of the core switch before we change anything."

---

### `restore_swos_backup` — Write · Destructive

Restore a backup file from `<MIKROMCP_DATA_DIR>/swos/` onto the switch, as the web UI's Restore Backup does. The switch replaces its whole configuration, then MikroMCP reboots it, and it may come back on the address stored in the backup. The current configuration is saved first unless `saveCurrentFirst` is `false`. Files are given by name only, never as a path. When the switch does not confirm the upload, the result is `sent_unconfirmed` and no reboot is requested. If it takes the file but refuses the reboot, the error is `SWOS_REBOOT_REFUSED`: reboot it from its web UI.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target switch |
| `file` | string | — | Backup file name in the SwOS folder |
| `dryRun` | boolean | `true` | Check the file and the switch without restoring |
| `saveCurrentFirst` | boolean | `true` | Save the current backup before restoring |
| `force` | boolean | `false` | Restore a file from another switch or model, or one whose origin nothing says |

**Example prompt:** "Restore the golden backup onto the core switch."

---

### `upgrade_swos_firmware` — Write · Destructive · Idempotent

Upgrade the switch's firmware the way the web UI's Upgrade tab does. Without `version`, the latest stable release for the model comes from `download.mikrotik.com`; the image `swos-<board>-<version>.bin` is downloaded over HTTPS into the SwOS folder (or taken from `file` for an offline upgrade), checked, and flashed. MikroMCP then reboots the switch and waits up to about 40 seconds for it. The result is `upgraded` only when the switch runs the target version; otherwise it is `sent_unconfirmed`, with the version it last reported in `runningVersion` if it answered. When the switch does not confirm the upload, no reboot is requested, because it may still be writing the image. If it takes the image but refuses the reboot, the error is `SWOS_REBOOT_REFUSED`: reboot it from its web UI. The board name is derived from the model (CSS318-16G → `css318g`); a `board` that disagrees with the model is refused unless `force` is `true`. A local `file` must carry MikroTik's name, `swos-<board>-<version>.bin`, for this board; a `version` given with it must match the name. A dry run downloads and checks the image but writes nothing. Release candidates are refused unless `allowPrerelease` is `true`. A switch on its preinstalled backup firmware (a version ending in `p`, which cannot save configuration) counts as needing the upgrade.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target switch |
| `version` | string | latest stable | Target version, e.g. `2.19` |
| `file` | string | — | Firmware file name in the SwOS folder (offline upgrade) |
| `board` | string | from the model | Firmware board name, e.g. `css318g` |
| `allowPrerelease` | boolean | `false` | Allow a release candidate or beta |
| `force` | boolean | `false` | Flash a `board` that differs from the one derived from the model |
| `dryRun` | boolean | `true` | Resolve, download and check without flashing |

**Example prompt:** "Is the new switch on the latest SwOS? If not, upgrade it."

---

### `set_swos_password` — Write · Destructive

Change the switch's admin password, as the web UI's Password Change does. The new password is read from the server secret `MIKROMCP_PASSWORD_<newPasswordSecret>`, so it never appears in the conversation and no switch config can reference it; the current one is the router's configured credential. Passwords are printable ASCII, at most 15 characters, and the current and the new one together must fit the switch's 32-byte change buffer (current password, a separator, new password), otherwise `SWOS_PASSWORD_TOO_LONG`. After the change this call's client keeps working with the new password, but the server rebuilds the client from the router's configured credential (`<envPrefix>_PASS`) after any authentication failure or restart, so that variable must be updated right away. On SwOS Lite the switch does not answer the change; the result is confirmed by logging in with the new password. If that login fails too, the result is `SWOS_PASSWORD_UNCONFIRMED`: the switch may already take the new password while this server went back to the configured one, so check with `get_swos_status` and update `<envPrefix>_PASS` if it no longer authenticates. A switch that answers "wrong password" is reported as `SWOS_PASSWORD_WRONG`.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `routerId` | string | — | Target switch |
| `newPasswordSecret` | string | — | NAME of the `MIKROMCP_PASSWORD_<NAME>` holding the new password |
| `dryRun` | boolean | `true` | Check the secret and the switch without changing the password |

**Example prompt:** "Set the core switch's admin password from the SWITCH_NEW_PASS secret."
