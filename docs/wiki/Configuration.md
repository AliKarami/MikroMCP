# Configuration

## Router Registry

MikroMCP reads router definitions from a YAML file. The default path is `~/.mikromcp/routers.yaml` (set by `mikromcp init`). Override with `MIKROMCP_CONFIG_PATH`. To add, list or remove a router or switch without editing the file by hand, use `mikromcp device add`, `device list` and `device remove` (see [Adding more devices](Getting-Started.md#adding-more-devices)).

```yaml
# ~/.mikromcp/routers.yaml
routers:
  core-01:
    host: "10.0.0.1"
    port: 443
    tls:
      enabled: true
      rejectUnauthorized: false   # set true when using a valid CA cert or Let's Encrypt
      # ca: "/etc/mikromcp/router-ca.pem"  # optional: trust a private CA instead of the system store
      # fingerprint: "AA:BB:CC:..."         # optional: pin the cert's SHA-256 fingerprint (colons optional)
    credentials:
      source: "env"
      envPrefix: "ROUTER_CORE01"  # reads ROUTER_CORE01_USER + ROUTER_CORE01_PASS
    tags: ["datacenter", "core"]
    rosVersion: "7.14"
    # sshPort: 22                                        # SSH/SFTP port
    # sshUsername: "automation"                          # optional; defaults to the REST username
    # sshPrivateKeyPath: "/home/mikromcp/.ssh/id_ed25519" # absolute; must be readable at startup
    # sshFingerprint: "SHA256:..."                       # optional: pin the SSH host key (SHA256:<base64> or hex)

  edge-01:
    host: "192.168.88.1"
    port: 80
    tls:
      enabled: false              # plaintext — lab/local only
      rejectUnauthorized: true
    credentials:
      source: "env"
      envPrefix: "ROUTER_EDGE01"
    tags: ["branch", "edge"]
    rosVersion: "7.12"
```

**`rejectUnauthorized: false`** accepts self-signed certificates. Combine with `fingerprint` to pin the exact certificate and prevent MITM attacks.

`tls` and `rosVersion` are **required** for RouterOS devices. They are deliberately not optional: a missing `tls` block would silently downgrade the router to plaintext HTTP and send credentials in the clear, and a missing `rosVersion` would make MikroMCP guess REST paths that differ between releases.

The file is validated strictly at startup — an unknown key or a missing required field aborts with `Invalid router config at <path>` naming the offending field. The shipped [`config/routers.example.yaml`](https://github.com/AliKarami/MikroMCP/blob/main/config/routers.example.yaml) shows every field with comments.

### Router fields

| Field | Required | Description |
|---|---|---|
| `host` | yes | IP address or hostname |
| `port` | yes | Match the RouterOS REST service port: default `443` for `www-ssl` (HTTPS), `80` for `www` (HTTP, RouterOS `7.9`+). SwOS uses `80` |
| `deviceType` | no | `routeros` (default) or `swos`; `swos-lite` is accepted as an alias of `swos` |
| `tls.enabled` | RouterOS | `true` for HTTPS. Must be `false` or omitted for SwOS |
| `tls.rejectUnauthorized` | with `tls` | Verify the server certificate against the system CA store (or `tls.ca`). `false` only for self-signed certificates |
| `tls.ca` | no | Path to a PEM file whose certificate(s) are trusted instead of the system store |
| `tls.fingerprint` | no | SHA-256 fingerprint of the server certificate to pin (hex, colons optional). The connection is refused on mismatch |
| `credentials.source` | yes | `env` — read `<envPrefix>_USER` / `<envPrefix>_PASS` from the environment. `command` — the password is what `passwordCommand` prints, so it can stay in an OS credential store (see [Password from a command](#password-from-a-command-os-credential-store)). (`vault` passes validation but is rejected at runtime; it is reserved) |
| `credentials.envPrefix` | with `env` | Prefix for the two credential variables |
| `credentials.username` | with `command` | The user name. It is not secret, so it lives in `routers.yaml` |
| `credentials.passwordCommand` | with `command` | Program and arguments as a list, run without a shell; its output is the password |
| `tags` | no | Free-form labels; used to target routers in `list_routers` and `bulk_execute` |
| `rosVersion` | RouterOS | RouterOS version string such as `"7.14"`; selects REST paths that differ between releases |
| `sshPort` | no | SSH/SFTP port (default `22`) |
| `sshUsername` | no | Separate SSH/SFTP username; defaults to the REST username |
| `sshPrivateKeyPath` | no | Absolute path to an unencrypted private key. When set, SSH/SFTP never fall back to the REST password. Checked for readability at startup |
| `sshFingerprint` | no | SHA-256 fingerprint of the SSH host key to pin: `SHA256:<base64>` as `ssh-keygen -l` prints it, or hex (colons optional). Checked at startup; SSH and SFTP refuse any other key — see [Pinning the SSH host key](#pinning-the-ssh-host-key) |
| `cmdAllow` / `cmdDeny` | no | Per-router `run_command` glob policy — see [Per-Router SSH, SFTP, and FTP](#per-router-ssh-sftp-and-ftp) |
| `maintenanceWindows` | no | Windows outside of which destructive tools are refused — see below |
| `secrets` | no | The `MIKROMCP_SECRET_<NAME>` names this device may use. On a SwOS switch, the names a switch config applied to it may reference as `${NAME}`, e.g. `[SNMP_COMMUNITY]` (any other is refused with `SWOS_CONFIG_SECRET_NOT_BOUND`). On a RouterOS router, the names `create_backup` may take as `passwordSecret`, e.g. `[BACKUP]` (any other is refused with `BACKUP_SECRET_NOT_BOUND`). A device without the list may use none |

### Maintenance windows

A router can declare when destructive tools (`reboot`, `manage_user`, and any other tool flagged `destructiveHint` — every write tool except `plan_changes`) are allowed to run. Outside every listed window such a call — including a `dryRun: true` preview — is rejected with `PERMISSION_DENIED`; read tools are unaffected.

```yaml
# under routers.<id>:
maintenanceWindows:
  - days: ["Sat", "Sun"]        # Mon … Sun
    startTime: "02:00"          # 24-hour HH:MM in `timezone`
    endTime: "06:00"
    timezone: "Europe/Helsinki" # IANA zone name
```

---

### Reloading without a restart

Edits to `routers.yaml` and `identities.yaml` take effect without restarting the server, so a changed `host` does not drop the MCP connection. Send the server process `SIGHUP` (`kill -HUP <pid>`, or `docker kill --signal=HUP <container>`), or call the `reload_config` tool (admin or superadmin; `dryRun: true` previews). Both files are checked before anything changes: if either is invalid, the running configuration stays in force and the server logs, or the tool returns, the problem. A file that was loaded at startup and has since been deleted is refused rather than treated as empty.

A reload drops the pooled connection and circuit breaker of every changed or removed router, so the next call connects with the new settings, and clears cached identity tokens, so a revoked or rotated token stops working at once. It reports router ids and changed field names, never values. `MIKROMCP_*` environment variables, including the HTTP port, are read at startup only; changing those needs a restart. With a read-only mount (`:ro`), edit the file on the host. Windows has no `SIGHUP`; use `reload_config`. Routers given in `MIKROMCP_ROUTERS` or the `MIKROMCP_ROUTER_*` variables are fixed with the environment, so a reload does not change them; a `routers.yaml` that appears later takes over from the `MIKROMCP_ROUTER_*` variables, as it would at startup. The tool list a stdio client received when it connected does not change on a reload; what each call may do does. Over stdio, the identity named by `MIKROMCP_STDIO_IDENTITY` is looked up on every call, so a reload that demotes it or narrows its `allowedToolPatterns` applies to the running session at once; if the reload removes it, every later call fails with `STDIO_IDENTITY_NOT_FOUND` until the identity is added back and reloaded.

## SwOS switches

> **Experimental.** MikroTik does not document the `.b` API; MikroMCP's schema was reverse-engineered from a **CSS610-8P-2S+ on SwOS Lite 2.21** (the device's own `engine.js` plus live captures). Full SwOS config writes are verified on a **CSS318-16G-2S+ on SwOS 2.19** (export, apply and read-back). Reads degrade gracefully on other models — unrecognised keys simply surface under `_raw`. Writes are model- and firmware-specific: preview with `dryRun` and keep the `rollback_change` journal ID before applying one to hardware this has not been tested on.

MikroTik switches running **SwOS** or **SwOS Lite** (CSS326, CSS610 and friends) have no RouterOS REST API. They expose a `.b` HTTP API with digest auth instead. `mikromcp device add --type swos` writes the entry below and tests the switch, or declare it by hand with `deviceType: "swos"`:

```yaml
routers:
  switch-01:
    host: "10.0.0.2"
    port: 80                      # SwOS serves plain HTTP on port 80
    deviceType: "swos"            # "swos-lite" is accepted as an alias
    credentials:
      source: "env"
      envPrefix: "SWITCH_CORE01"  # reads SWITCH_CORE01_USER + SWITCH_CORE01_PASS
    tags: ["access", "layer2"]
    secrets: ["SNMP_COMMUNITY"]  # the MIKROMCP_SECRET_<NAME> names a config applied here may reference
```

- One device type covers both firmware editions: SwOS and SwOS Lite speak the same API and differ only in how they name fields, which is detected per field from the device's own response. `deviceType: "swos-lite"` is accepted and normalised to `swos`.
- `tls` and `rosVersion` are omitted — the firmware speaks plain HTTP only, and setting `tls.enabled: true` is rejected at config load.
- Only the `swos_*` tools (plus `check_router_health`, `list_routers` and `rollback_change`) run against these devices. Any RouterOS tool aimed at a switch fails with `PLATFORM_MISMATCH`, and vice versa — including `plan_changes` and `apply_plan`, which are RouterOS-only. Preview a SwOS write with `write_swos_blob`'s `dryRun` (its default) instead.
- A switch on its factory login (`admin` with no password) is reached by setting the password variable to an empty string, e.g. `SWITCH_CORE01_PASS=`. An empty `_PASS` is a real password; only an unset variable counts as missing. `mikromcp doctor` warns about an empty password on a RouterOS router, where it is almost always a mistake.
- Credentials are never sent in the clear — digest auth hashes them — but the payload itself is unencrypted, and the digest is MD5. Keep switch management on a trusted VLAN.
- Writes are whole-blob: the endpoint is read, the requested fields are merged in, and everything else is re-sent byte-for-byte. Fields the device did not send are refused rather than injected, so a firmware that renames or drops a key fails loudly instead of writing junk.
- Every write and preview reports a **firmware compatibility** verdict — see below.

### Firmware compatibility

Because the API is undocumented, a firmware update can change it. MikroMCP handles the three kinds of drift differently:

| Drift | Behaviour |
|---|---|
| Field **removed or renamed** | The write is **refused** (`SWOS_UNKNOWN_FIELD`) — the key is not in the blob the device sent, so it cannot be written. |
| Field **added** | Preserved byte-for-byte across writes, listed under `_raw` on reads, and named in the write result as an unmapped key. |
| Field **meaning changed** under the same key | Cannot be detected structurally. This is what the version check is for. |

`get_swos_status` and `write_swos_blob` compare the switch's model and firmware against the set the schema was validated on, and report the verdict in `structuredContent.compatibility`:

```
⚠️  Firmware: CSS610-8P-2S+ runs 2.24; the schema was verified on 2.21.
    Field meanings may have changed — review the diff before applying.
```

This **warns, it does not block**: an allow-list of firmware versions cannot be kept current for hardware the project has never seen, and refusing everything unverified would make the feature useless on exactly the devices that need it. Treat an unverified verdict as a reason to read the dry-run diff rather than skim it. If a capture from another model or firmware has been diffed against the schema, add it to `VERIFIED_FIRMWARE` in `src/adapter/swos-protocol.ts`.

See [Available Tools](Available-Tools) for the SwOS tool reference.

---

## Routers from environment variables

A single router can be configured with environment variables alone, so an MCP client's `env` block is the whole setup and no `routers.yaml` is needed:

```json
{
  "mcpServers": {
    "mikromcp": {
      "command": "npx",
      "args": ["-y", "mikromcp"],
      "env": {
        "MIKROMCP_ROUTER_HOST": "192.168.88.1",
        "MIKROMCP_ROUTER_USER": "mcp",
        "MIKROMCP_ROUTER_PASS": "your-password"
      }
    }
  }
}
```

### Precedence

MikroMCP reads routers from exactly one source, the first of these that is set:

1. **`MIKROMCP_ROUTERS`** — the whole registry inline, as YAML or JSON, in the same shape as `routers.yaml` (`{ "routers": { "<id>": { ... } } }`). It is validated exactly like the file, SSH-key checks included, and errors name the variable (`Invalid router config in MIKROMCP_ROUTERS: ...`). Unparseable YAML fails at startup with the line and column, never the text.
2. **The config file** at `MIKROMCP_CONFIG_PATH` (default `~/.mikromcp/routers.yaml`), when it exists.
3. **The `MIKROMCP_ROUTER_*` variables**, when `MIKROMCP_ROUTER_HOST` is set: one router, described by the table below.

When a source wins while a lower one is also set, the lower one is ignored and the server logs a warning naming it (never its values). A `routers.yaml` left behind by `mikromcp init` therefore hides the `MIKROMCP_ROUTER_*` variables until you remove it. `mikromcp doctor` reports which source was used.

```bash
# The inline form, e.g. for a container or a CI job:
export MIKROMCP_ROUTERS='{"routers":{"lab":{"host":"10.0.0.1","port":443,"tls":{"enabled":true,"rejectUnauthorized":true},"credentials":{"source":"env","envPrefix":"ROUTER_LAB"},"rosVersion":"7"}}}'
export ROUTER_LAB_USER=mcp ROUTER_LAB_PASS=your-password
```

### Variables for a single router

| Variable | Default | Description |
|---|---|---|
| `MIKROMCP_ROUTER_HOST` | — | Router address. Setting it turns this source on |
| `MIKROMCP_ROUTER_USER` | — | REST API username (read the same way as `<PREFIX>_USER`, with prefix `MIKROMCP_ROUTER`) |
| `MIKROMCP_ROUTER_PASS` | — | REST API password. An empty value is a real (empty) password; only an unset variable counts as missing |
| `MIKROMCP_ROUTER_ID` | `default` | Router id used in tool calls and logs |
| `MIKROMCP_ROUTER_PORT` | `443` (`80` with TLS off) | REST API port, an integer from 1 to 65535 |
| `MIKROMCP_ROUTER_TLS` | `true` | `false` connects over plain HTTP (the `www` service); the password then crosses the network unencrypted, and the server logs a warning |
| `MIKROMCP_ROUTER_TLS_FINGERPRINT` | — | SHA-256 fingerprint of the router's certificate to pin (`tls.fingerprint`); the connection is refused on mismatch |
| `MIKROMCP_ROUTER_TLS_INSECURE` | `false` | `true` skips CA validation (`tls.rejectUnauthorized: false`) and logs a warning. Needed for a self-signed certificate; combine it with `MIKROMCP_ROUTER_TLS_FINGERPRINT`, which is still enforced |
| `MIKROMCP_ROUTER_ROS_VERSION` | `7` | RouterOS version (`rosVersion`), which picks version-dependent REST paths |
| `MIKROMCP_ROUTER_TAGS` | — | Comma-separated tags, e.g. `home,edge` |

Booleans accept `true`/`false`, `yes`/`no` or `1`/`0`. A bad value fails at startup with a message naming the variable, e.g. `MIKROMCP_ROUTER_PORT must be an integer from 1 to 65535`. `MIKROMCP_ROUTER_TLS=false` together with `MIKROMCP_ROUTER_TLS_FINGERPRINT` or `MIKROMCP_ROUTER_TLS_INSECURE=true` is refused, since neither can apply without TLS.

With one router configured, tool calls can omit `routerId` (see [Default router resolution](#default-router-resolution)). For several routers, SwOS switches, SSH settings or maintenance windows, use `MIKROMCP_ROUTERS` or `routers.yaml`.

---

## Credentials

Set environment variables matching each router's `envPrefix`:

```bash
export ROUTER_CORE01_USER=mcp-api
export ROUTER_CORE01_PASS=your-password

export ROUTER_EDGE01_USER=mcp-api
export ROUTER_EDGE01_PASS=your-password
```

Credentials are never logged or included in tool responses.

### Password from a command (OS credential store)

With `source: command`, MikroMCP runs `passwordCommand` and uses what it prints as the password, so the password never has to be in `.env`. Any store with a command-line reader works: Windows DPAPI or SecretManagement, the macOS Keychain, libsecret on Linux, or a password manager CLI such as `op`, `bw` or `pass`.

```yaml
routers:
  switch-01:
    host: "192.168.88.2"
    port: 80
    deviceType: swos
    credentials:
      source: command
      username: admin
      passwordCommand: ["secret-tool", "lookup", "service", "mikromcp", "device", "switch-01"]
    tags: ["access"]
```

- The first list entry is the program and the rest are its arguments, passed as written: there is no shell, so no quoting, pipes or `$VARIABLES`. On Windows the program must be an `.exe` (such as `powershell`); run a `.cmd` or `.bat` through `cmd /c`.
- The command must print the password and exit 0 without asking anything. Its stdin is closed, and it is stopped after 30 seconds. One trailing line break is removed; an empty output is an empty password (a factory-fresh SwOS switch).
- It runs as the user the server runs as, on a device's first tool call, and the result is kept in memory. After an authentication failure the server runs it again, so a password changed in the store takes effect on the next call. Editing the command in `routers.yaml` and reloading also runs it again.
- A non-zero exit, a missing program or a timeout fails the call with `PASSWORD_COMMAND_FAILED`. What the command printed is never included in the error or the logs. `mikromcp doctor` runs the command for each device, so check a new one there.
- Anyone who can edit `routers.yaml` (or set `MIKROMCP_ROUTERS`) can make the server run a program, so treat the file like a script: writable only by the account that runs the server. No tool writes it; `reload_config` only reads it.

`mikromcp device add` offers this choice: answer *Printed by a command* and type the command line, quoting arguments that contain spaces.

Recipes, one per store. Each stores the password once by hand and then reads it:

| Store | Store the password once | `passwordCommand` |
|---|---|---|
| Windows DPAPI file (readable only by your Windows account on that machine) | `Read-Host -AsSecureString \| ConvertFrom-SecureString \| Set-Content $HOME\.mikromcp\switch-01.pw` | `["powershell", "-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop'; Import-Module $PSHOME\\Modules\\Microsoft.PowerShell.Security; [Net.NetworkCredential]::new('', (Get-Content $HOME\\.mikromcp\\switch-01.pw \| ConvertTo-SecureString)).Password"]` |
| Windows, a credential saved with `Export-Clixml` | `Get-Credential admin \| Export-Clixml $HOME\.mikromcp\switch-01.xml` | `["powershell", "-NoProfile", "-NonInteractive", "-Command", "(Import-Clixml $HOME\\.mikromcp\\switch-01.xml).GetNetworkCredential().Password"]` |
| Windows SecretManagement (any registered vault; a SecretStore vault must be set not to ask for its password) | `Set-Secret mikromcp-switch-01` | `["powershell", "-NoProfile", "-NonInteractive", "-Command", "Get-Secret mikromcp-switch-01 -AsPlainText"]` |
| macOS Keychain | `security add-generic-password -s mikromcp -a switch-01 -w` | `["security", "find-generic-password", "-s", "mikromcp", "-a", "switch-01", "-w"]` |
| Linux Secret Service (GNOME Keyring, KWallet) | `secret-tool store --label="MikroMCP switch-01" service mikromcp device switch-01` | `["secret-tool", "lookup", "service", "mikromcp", "device", "switch-01"]` |
| `pass` | `pass insert mikromcp/switch-01` | `["pass", "show", "mikromcp/switch-01"]` |

In the DPAPI recipe, `$ErrorActionPreference='Stop'` makes a missing file an error; without it the command prints nothing and exits 0, which counts as an empty password.

On Windows, `powershell` is Windows PowerShell 5.1, and it inherits the module path of the program that started the server. When that is PowerShell 7:

- `ConvertTo-SecureString` fails to load unless its module is imported by path, which is why the DPAPI recipe has the `Import-Module`.
- `Get-Secret` is not found if SecretManagement was installed for the current user from Windows PowerShell 5.1. Start the server from something other than PowerShell 7 (an MCP client's own configuration, `cmd` or Windows PowerShell), and check with `mikromcp doctor` from the same place.

The keychain stores need an unlocked login session: a server started at boot as a service, before anyone logs in, cannot read them. `pass` prints the whole entry, so keep the password alone on its first and only line.

The `MIKROMCP_SECRET_<NAME>` and `MIKROMCP_PASSWORD_<NAME>` values (SNMP community, backup and new device passwords) still come from the environment.

---

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `MIKROMCP_TRANSPORT` | `stdio` | Transport mode: `stdio` or `http` |
| `MIKROMCP_CONFIG_PATH` | `~/.mikromcp/routers.yaml` | Path to router registry YAML |
| `MIKROMCP_READ_ONLY` | `false` | `true` registers only read-only tools: no client of this server can call a write tool, and the tool list is about a third the size. See [Tool catalogue](#tool-catalogue) |
| `MIKROMCP_TOOLSETS` | — (all) | Comma-separated toolsets to register, e.g. `firewall,dhcp`; `list_routers` and `check_router_health` are always kept. An unknown name stops the server at startup. See [Tool catalogue](#tool-catalogue) |
| `MIKROMCP_ROUTERS` | — | The router registry inline, as YAML or JSON in the `routers.yaml` shape. Takes precedence over the config file — see [Routers from environment variables](#routers-from-environment-variables) |
| `MIKROMCP_ROUTER_HOST`, `MIKROMCP_ROUTER_USER`, `MIKROMCP_ROUTER_PASS` | — | One router without a config file, used when neither `MIKROMCP_ROUTERS` nor the config file is present. Optional `MIKROMCP_ROUTER_ID`, `_PORT`, `_TLS`, `_TLS_FINGERPRINT`, `_TLS_INSECURE`, `_ROS_VERSION`, `_TAGS` — see [the variable table](#variables-for-a-single-router) |
| `MIKROMCP_DEFAULT_ROUTER` | — | Router id used when a tool call omits `routerId`; falls back to the sole configured router when only one exists |
| `MIKROMCP_DATA_DIR` | `~/.mikromcp/data` | Base directory for snapshots, the write journal and `swos/` (SwOS backups and firmware images, owner-only) |
| `MIKROMCP_LOG_LEVEL` | `info` | Log verbosity: `trace` `debug` `info` `warn` `error` |
| `MIKROMCP_PORT` | `3000` | HTTP listen port (HTTP transport only) |
| `MIKROMCP_BIND_HOST` | `127.0.0.1` | HTTP bind address (HTTP transport only) |
| `MIKROMCP_HTTP_MAX_BODY_BYTES` | `1048576` (1 MB) | Maximum request body size for HTTP transport |
| `MIKROMCP_HTTP_ALLOWED_HOSTS` | — (loopback names when bound to loopback) | Comma-separated `Host` header values the HTTP server answers to, e.g. `mcp.example.com,10.0.0.5:3000` (no port = any port). Unset and bound to a loopback address: only `localhost`, `127.0.0.1` and `[::1]`. Unset and bound elsewhere: no Host check, with a startup warning. `*` turns the check off. A mismatch gets `403 HOST_NOT_ALLOWED`. See [Running](Running#host-origin-and-client-ip-allow-lists) |
| `MIKROMCP_HTTP_ALLOWED_ORIGINS` | — (follows the host list) | Comma-separated browser origins allowed to call the server, e.g. `https://app.example.com`. Unset: an `Origin` is allowed when its host passes the Host check. Requests without an `Origin` header (non-browser clients) are not checked. `*` allows any origin. A mismatch gets `403 ORIGIN_NOT_ALLOWED` |
| `MIKROMCP_HTTP_ALLOWED_IPS` | — (any client) | Comma-separated client IPs and CIDRs, IPv4 or IPv6, e.g. `10.0.0.0/8,192.0.2.7`. Other clients get `403 CLIENT_IP_NOT_ALLOWED`. Behind a reverse proxy the server sees the proxy's address. A malformed entry stops the server at startup |
| `MIKROMCP_HTTP_RATE_LIMIT_RPM` | `60` | Requests allowed per 60 seconds for each client IP on `/mcp`, `/sse` and `/messages` (HTTP transport); every HTTP request counts, not only tool calls. `0` turns the limit off. Past it the server answers `429` with `Retry-After`; see [Running](Running#http-transport) |
| `MIKROMCP_IDENTITIES_PATH` | `~/.mikromcp/identities.yaml` | Path to identity/token registry (HTTP transport) |
| `MIKROMCP_STDIO_IDENTITY` | — | Named identity for stdio transport; omit for built-in superadmin |
| `MIKROMCP_CONFIRMATION_SECRET` | — | HMAC secret that signs confirmation tokens for destructive tools. **Required at startup in HTTP mode when any identity has role `readonly` or `operator`**; when unset, the per-router confirmation gate is off, and `bulk_execute` write fan-outs are still gated with tokens signed by a random per-process secret (valid only until restart, and only on the instance that issued them) |
| `MIKROMCP_AUDIT_LOG_PATH` | — | Path for NDJSON audit log file; omit to disable file sink |
| `MIKROMCP_SNAPSHOT_RETENTION_DAYS` | `30` | Age in days after which config snapshots, and the rotated write-journal segments that point to them, are pruned at startup |
| `MIKROMCP_SECRET_<NAME>` | — | A value a SwOS switch config may reference as `${NAME}` (e.g. `MIKROMCP_SECRET_SNMP_COMMUNITY` for `${SNMP_COMMUNITY}`), or a backup password `create_backup` may use as `passwordSecret: NAME`. Only this prefix is resolvable, and only the names on the device's `secrets` list in `routers.yaml` (none without the list) |
| `MIKROMCP_PASSWORD_<NAME>`         | —                             | A new device password for `set_swos_password`, named as `NAME` in the call. Its own namespace: a switch config's `${NAME}` cannot reach it |
| `MIKROMCP_SSH_COMMAND_TIMEOUT_MS` | `30000` | Timeout in milliseconds for SSH commands (`run_command`, `ping`, etc.) |
| `MIKROMCP_SSH_MAX_OUTPUT_BYTES` | `524288` (512 KB) | Maximum output size captured from SSH commands |
| `MIKROMCP_CMD_ALLOW` | — | Global command allowlist for `run_command` (comma-separated patterns) |
| `MIKROMCP_CMD_DENY` | — | Global command denylist for `run_command` (comma-separated patterns) |
| `ROUTER_<PREFIX>_USER` | — | Router username (matches `envPrefix` in YAML) |
| `ROUTER_<PREFIX>_PASS` | — | Router password (matches `envPrefix` in YAML). An empty value is a real (empty) password; only an unset variable counts as missing |

### Default router resolution

When a tool call omits `routerId`, MikroMCP resolves the target router in two steps: first it checks `MIKROMCP_DEFAULT_ROUTER`; if that is unset it falls back to the sole configured router (when exactly one is defined, in whichever [router source](#precedence) is used). If neither condition is met (multiple routers, no default set) the call is rejected with a `VALIDATION` error (`MISSING_ROUTER_ID`) that lists the available routers. `mikromcp init` writes `MIKROMCP_DEFAULT_ROUTER` into `~/.mikromcp/.env` automatically, so single-router setups work without specifying `routerId` in every prompt.

---

## Tool catalogue

Every registered tool is sent to the client in `tools/list`, and many clients put the whole list into the model's context. The full catalogue is about 150 KB of JSON (roughly 38k tokens), which is too much for many local models. Two variables shrink it:

| Setting | Tools | `tools/list` size |
|---|---|---|
| default | all | ~150 KB (~38k tokens) |
| `MIKROMCP_READ_ONLY=true` | read-only tools only | ~55 KB (~14k tokens) |
| `MIKROMCP_TOOLSETS=firewall` | one toolset, plus `list_routers` and `check_router_health` | ~13 KB (~3k tokens) |
| both | read-only tools of the selected toolsets | smaller still |

`MIKROMCP_READ_ONLY` is enforced, not cosmetic: write tools are not registered, so no client of that server can call one. `MIKROMCP_TOOLSETS` is about context size only. `bulk_read` and `plan_changes` still work with tools from other toolsets, and the executor's authorization checks stay as they are.

The toolset names:

| Toolset | Contains |
|---|---|
| `system` | System status and clock, reboot, `run_command`, packages, upgrade, backup and export |
| `automation` | Scripts, scheduler jobs, files |
| `containers` | Containers and their config, envs and mounts |
| `interfaces` | Interfaces, bridges, bridge ports and the bridge VLAN table, VLANs, interface lists |
| `wireless` | WiFi interfaces and clients |
| `ip` | IPv4 and IPv6 addresses, IPv6 neighbors, DHCPv6 clients, pools, IP services, DNS |
| `dhcp` | DHCP leases, servers and clients |
| `routing` | Routes, policy routing, routing tables, BGP/OSPF reads, VRRP |
| `firewall` | Filter and NAT rules, mangle rules, address lists |
| `vpn` | WireGuard, IPsec, PPPoE, OpenVPN, PPP profiles |
| `access` | Users, user groups, certificates |
| `queues` | Simple queues |
| `monitoring` | Ping, traceroute, torch, logs and log rules, SNMP/NTP, netwatch, neighbors, ARP, bandwidth test, connections |
| `swos` | SwOS / SwOS Lite switches |
| `change` | `plan_changes`, `apply_plan`, `rollback_change`, `list_journal` |
| `fleet` | `bulk_read`, `bulk_execute` |

In HTTP mode, `tools/list` also leaves out the tools a caller's identity may not call under its `allowedToolPatterns`. This only hides them: a call to a hidden tool is still refused, as before.

## Identities (HTTP transport)

In HTTP mode every request must carry a bearer token, and each token maps to an **identity**: a role plus the routers and tools it may touch. There is no anonymous access, so HTTP mode needs at least one identity. Identities are read from `~/.mikromcp/identities.yaml`; set `MIKROMCP_IDENTITIES_PATH` to use another location (the Docker examples use `/app/config/identities.yaml`). The shipped [`config/identities.example.yaml`](https://github.com/AliKarami/MikroMCP/blob/main/config/identities.example.yaml) is the reference copy of this format.

```yaml
# ~/.mikromcp/identities.yaml
identities:
  claude-desktop:                   # identity id is the map key — there is no `name` field
    token: "$2b$12$..."             # bcrypt hash of the bearer token, never the raw token
    role: operator
    allowedRouters: ["core-01", "edge-01"]
    allowedToolPatterns: ["list_*", "get_*", "ping", "traceroute"]

  automation:
    token: "$2b$12$..."
    role: admin
    allowedRouters: []              # empty = every router
    allowedToolPatterns: []         # empty = every tool
```

The file is validated strictly at startup: `identities` must be a map keyed by identity id, `token` and `role` are required, and any other key (for example `tokenHash` or `name`) aborts startup with `Invalid identity config at <path>`.

| Field | Required | Description |
|---|---|---|
| `token` | yes | bcrypt hash of the raw bearer token |
| `role` | yes | `readonly`, `operator`, `admin`, or `superadmin` — see [Roles](#roles) |
| `allowedRouters` | no | Router ids this identity may target. **An empty list (the default) means all routers.** Entries are matched exactly — `"*"` is not a wildcard here and would lock the identity out of every router |
| `allowedToolPatterns` | no | Tool-name globs this identity may call (`*` wildcard, case-insensitive). Empty list means all tools. Fleet tools are checked by their own name too — add `bulk_read` or `bulk_execute` to use them (`list_routers` and `list_journal` already match `list_*`); they then also check each tool they fan out |

### Roles

A role does **not** restrict which tools an identity can call — that is what `allowedToolPatterns` is for, so a `readonly` identity should still carry a pattern list such as `["list_*", "get_*"]`. The role decides whether the per-router confirmation gate for destructive tools applies:

| Role | Per-router confirmation gate | Typical use |
|---|---|---|
| `readonly` | Required | Dashboards and assistants that only read; pair with read-only tool patterns |
| `operator` | Required | Automation that makes routine changes |
| `admin` | Skipped | Trusted operators |
| `superadmin` | Skipped | The built-in stdio identity; equivalent to `admin` |

The gate is active whenever `MIKROMCP_CONFIRMATION_SECRET` is set. In HTTP mode the server refuses to start without that secret if any `readonly` or `operator` identity exists, so those roles are always gated. `bulk_execute` fan-outs of any write tool are gated for **every** role, `admin` included: they always need a fleet confirmation token. See [Security](Security#change-safety) for how the two-step confirmation works.

### Generating a token

The setup wizard can create an identity for you: `mikromcp init` prints the raw token once and writes the bcrypt hash into the identities file. To do it by hand:

```bash
# 1. Generate a raw token and store it in a password manager
openssl rand -hex 32

# 2. Hash it (bcrypt cost 12) — from a source checkout, or via a global npm install's own dependencies
node -e "const b=require('bcryptjs');b.hash(process.argv[1],12).then(console.log)" <raw-token>
NODE_PATH="$(npm root -g)/mikromcp/node_modules" node -e "const b=require('bcryptjs');b.hash(process.argv[1],12).then(console.log)" <raw-token>

# Docker: the image bundles bcryptjs
docker run --rm --entrypoint node ghcr.io/alikarami/mikromcp:latest -e "const b=require('bcryptjs');b.hash(process.argv[1],12).then(console.log)" <raw-token>
```

Paste the hash as `token`, and send the raw token with every request:

```
Authorization: Bearer <raw-token>
```

---

## HTTP Transport

Set `MIKROMCP_TRANSPORT=http` to run MikroMCP as a long-lived HTTP service instead of a stdio subprocess. Required for Docker, systemd, and multi-client setups.

```bash
export MIKROMCP_TRANSPORT=http
export MIKROMCP_PORT=3000
export MIKROMCP_BIND_HOST=127.0.0.1
export MIKROMCP_CONFIRMATION_SECRET="$(openssl rand -hex 32)"
export MIKROMCP_CONFIG_PATH=/etc/mikromcp/routers.yaml
export ROUTER_CORE01_USER=mcp-api
export ROUTER_CORE01_PASS=your-password
mikromcp serve
```

MikroMCP serves the Streamable HTTP transport at `/mcp` (`POST` for calls, `GET` for the event stream), the legacy SSE pair `/sse` + `/messages`, an unauthenticated `GET /healthz`, and `GET /metrics` for Prometheus (bearer token required once any identity is configured). See [Running](Running#http-transport) for the endpoint table.

Every MCP request must carry `Authorization: Bearer <token>` matching an [identity](#identities-http-transport).

For Docker and systemd deployment examples, see [Connecting to AI Assistants](Connecting-to-AI-Assistants#using-docker).

---

## Per-Router SSH, SFTP, and FTP

By default, the SSH adapter (`ping`, `run_command`, `export_config`) and
the SFTP path used by `upload_file` use the same username and password as the
REST API. A router can instead use a separate SSH/SFTP username and private
key:

```yaml
sshUsername: "automation"
sshPrivateKeyPath: "/home/mikromcp/.ssh/id_ed25519"
```

`sshPrivateKeyPath` must be absolute. When it is configured, MikroMCP sends the
private key to the SSH and SFTP clients and does not send the REST password to
either client. The file stays local: the registry stores only its path, and
`list_routers` does not return the path or key contents. Protect the file with
owner-only permissions such as `0600`. Encrypted private keys are not supported
by these fields.

### Pinning the SSH host key

With `sshFingerprint` set, the SSH and SFTP clients refuse any host key but the
pinned one. The value is the `SHA256:<base64>` form that `ssh-keygen -l` prints,
or the same SHA-256 digest as 64 hex characters (either case, colons optional).
Any other value fails at startup.

Read the fingerprint over a path you trust, such as a direct cable or the
management network:

```bash
ssh-keyscan -p 22 192.168.88.1 2>/dev/null | ssh-keygen -lf -
```

On a mismatch, every SSH-backed tool fails with `ROUTER_AUTH_FAILED` and code
`SSH_HOST_KEY_MISMATCH`, and `details` carries the pinned (`expected`) and
presented (`actual`) fingerprints. A reset, Netinstall or
`/ip ssh regenerate-host-key` changes the key, and so does another device on that
address or an intercepted connection. Confirm the new key over a trusted path
before you put it in `routers.yaml`: the value in the error is only what the other
end presented. If `ssh-keyscan` lists several keys, the error's `SHA256:` value
tells you which one MikroMCP was shown. On the router, `/ip ssh export-host-key`
also writes the private host key to a file (seen on 7.24.2), so delete both
files right after using it.

If SFTP is unavailable, `upload_file` can fall back to plaintext FTP using the
REST credentials. Ensure the relevant RouterOS users have the required policies
(`ssh`, `sniff`, `ftp`) described in
[RouterOS API Setup](RouterOS-API-Setup#required-policies-by-tool-category).

Per-router command allow/deny overrides:

```yaml
# under routers.<id>:
cmdAllow: ["/ip route print*", "/ip address print*"]
cmdDeny: ["/system reset*"]
```

Per-router overrides take precedence over `MIKROMCP_CMD_ALLOW` / `MIKROMCP_CMD_DENY` env vars.
