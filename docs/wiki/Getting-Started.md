# Getting Started with MikroMCP

## Overview

MikroMCP is a [Model Context Protocol](https://modelcontextprotocol.io) server that connects AI assistants like Claude, Cursor, and Codex directly to your MikroTik RouterOS infrastructure. Instead of copying CLI snippets from chat into a terminal, your AI assistant calls typed, validated tools that talk to the router's REST API — with dry-run previews, idempotency checks, and audit logs built in.

This guide takes you from zero to a working AI ↔ router connection in about 15 minutes. With one router, the [environment-variable setup](#fastest-environment-variables-only-one-router) needs no config file at all.

---

## Prerequisites

- **MikroTik router running RouterOS 7.x** (the REST API requires ROS 7)
- **Node.js 22 or newer** — download from [nodejs.org](https://nodejs.org)
- **An AI assistant**: Claude Desktop, Claude Code, Cursor, or Codex

---

## Step 1 — Enable the RouterOS REST API

The REST API must be enabled on your router before MikroMCP can connect. See [RouterOS-API-Setup.md](RouterOS-API-Setup.md) for the full walkthrough including TLS, firewall rules, and user policies.

Quick version using the RouterOS CLI: HTTPS REST uses the `www-ssl` web service and requires a server certificate, which RouterOS does not create for you. The commands below make a self-signed one; replace `10.0.0.1` with the router address MikroMCP will connect to. To use a certificate you already have, skip the `/certificate` lines and put its name in place of `rest-cert`.

```
/certificate add name=rest-cert common-name=10.0.0.1 subject-alt-name=IP:10.0.0.1 key-usage=digital-signature,key-encipherment,tls-server days-valid=825
/certificate sign rest-cert
/ip service set www-ssl certificate=rest-cert port=443 disabled=no
/user add name=mcp-api group=full password=choose-a-strong-password
```

For a read-only setup (list/inspect tools only), use `group=read` instead.

This certificate is self-signed, so MikroMCP connects with `rejectUnauthorized: false` (as in the config in Step 3); pin its fingerprint with `tls.fingerprint` before production use. To verify it against a CA instead, see [TLS Configuration](RouterOS-API-Setup.md#tls-configuration).

---

## Step 2 — Install MikroMCP

### Option A: npm (recommended)

```bash
npm install -g mikromcp
```

After installation, `mikromcp` is available as a global command.

### Option B: Standalone binary (no Node.js)

Download the binary for your platform from the [latest GitHub release](https://github.com/AliKarami/MikroMCP/releases/latest) — Linux (x64/arm64), macOS (x64/arm64), and Windows (x64) are published. Make it executable and run it in place of the `mikromcp` command:

```bash
chmod +x mikromcp-linux-x64
./mikromcp-linux-x64 doctor
```

### Option C: Docker

```bash
docker pull ghcr.io/alikarami/mikromcp:latest
```

See [Connecting to AI Assistants](Connecting-to-AI-Assistants#using-docker) for a full Docker run example (HTTP mode, config mounting).

### Option D: Clone from source

```bash
git clone https://github.com/AliKarami/MikroMCP.git
cd MikroMCP
npm install
npm run build
```

With the source install, replace `mikromcp` with `node /path/to/MikroMCP/dist/main.js` in all commands below.

---

## Step 3 — Point MikroMCP at Your Router

Pick one of three ways. They can't be mixed: if more than one is set, the first one in this order wins and MikroMCP logs a warning naming what it ignored — `MIKROMCP_ROUTERS`, then `routers.yaml`, then the `MIKROMCP_ROUTER_*` variables. See [Routers from environment variables](Configuration.md#routers-from-environment-variables).

### Fastest: environment variables only (one router)

No config file at all. Put the router in your MCP client's config. For Claude Desktop, add this to `claude_desktop_config.json` (Settings → Developer → Edit Config) and restart Claude:

```json
{
  "mcpServers": {
    "mikromcp": {
      "command": "npx",
      "args": ["-y", "mikromcp"],
      "env": {
        "MIKROMCP_ROUTER_HOST": "10.0.0.1",
        "MIKROMCP_ROUTER_USER": "mcp-api",
        "MIKROMCP_ROUTER_PASS": "choose-a-strong-password"
      }
    }
  }
}
```

That is one router with id `default`, over HTTPS on port 443, with the certificate verified against the system CA store. It is the only router, so tool calls can leave out `routerId`.

The certificate from Step 1 is self-signed and will not verify that way. Pin it instead: add `"MIKROMCP_ROUTER_TLS_FINGERPRINT": "AA:BB:CC:..."` (its SHA-256 fingerprint — see [Fingerprint pinning](RouterOS-API-Setup.md#fingerprint-pinning-recommended-with-self-signed-certs)) and `"MIKROMCP_ROUTER_TLS_INSECURE": "true"`, which turns off CA validation while the pin still refuses any other certificate. The other variables (port, plain HTTP, id, tags, RouterOS version) are in the [variable table](Configuration.md#routers-from-environment-variables).

With this setup, run `mikromcp doctor` (Step 4) with the same three variables exported in your shell. Then skip to [Step 5](#step-5--connect-to-your-ai-assistant).

### Guided: the setup wizard

For several devices, SSH keys or HTTP identities, the interactive wizard writes your config files and tests the connection:

```bash
mikromcp init
```

The wizard will:
1. Ask whether the device is a RouterOS router or a SwOS / SwOS Lite switch
2. Ask for its ID (e.g. `core-01`), address, TLS settings (RouterOS only) and credentials
3. Test the connection, and let you go back before anything is written if it fails
4. Write `~/.mikromcp/routers.yaml` and `~/.mikromcp/.env` (including `MIKROMCP_DEFAULT_ROUTER` set to your device ID). Existing files are merged: devices, identities and `.env` settings already there are kept
5. Optionally create an HTTP identity and register the server with Claude Desktop
6. Print next-step instructions including a pointer to the usage skill

Once complete, skip to [Step 5](#step-5--connect-to-your-ai-assistant).

> **Tip:** Because the wizard sets `MIKROMCP_DEFAULT_ROUTER`, you can omit `routerId` in tool calls for single-router setups. MikroMCP will route to your configured router automatically.

### Adding more devices

`mikromcp device` manages the devices in `routers.yaml` (the file `MIKROMCP_CONFIG_PATH` names, `~/.mikromcp/routers.yaml` by default) without running the whole wizard again:

```bash
mikromcp device add                # asks for the device type
mikromcp device add --type swos    # a SwOS / SwOS Lite switch; --type routeros for a router
mikromcp device list               # id, type, address, tags, default, whether credentials are set
mikromcp device remove core-02     # asks first; -y skips the questions
```

`device add` asks the same questions as the wizard, offers a connection test, and checks the result against the server's own schema before it writes anything. Comments and formatting in `routers.yaml` are kept. Credentials go into `~/.mikromcp/.env` (created owner-only, `0600`) next to the ones already there, or, if you answer that the password is *printed by a command*, they stay in your OS credential store or password manager and `routers.yaml` holds the command that reads it (see [Password from a command](Configuration.md#password-from-a-command-os-credential-store)). If the credential prefix you give is already used by another device, it offers to share that device's credentials instead of asking again. An ID that already exists is only replaced after you confirm.

`device remove` deletes the entry and offers to remove its `_USER` / `_PASS` lines from `.env` unless another device still uses them. If the device was `MIKROMCP_DEFAULT_ROUTER`, that line is removed too.

A running server reads `routers.yaml` again on `SIGHUP` or `reload_config` (see [Reloading without a restart](Configuration.md#reloading-without-a-restart)), but `.env` only at startup. So after adding a device with new credentials, restart your MCP client; a device that shares existing credentials only needs a reload.

### Manual config (alternative)

If you prefer to configure by hand, create `~/.mikromcp/routers.yaml` (or any path, and point `MIKROMCP_CONFIG_PATH` at it):

```yaml
routers:
  core-01:
    host: "10.0.0.1"
    port: 443
    tls:
      enabled: true
      rejectUnauthorized: false   # set true once you have a valid cert
    credentials:
      source: "env"
      envPrefix: "ROUTER_CORE01"  # env vars: ROUTER_CORE01_USER / ROUTER_CORE01_PASS
    tags: ["core"]
    rosVersion: "7.14"
```

And a `.env` file:

```bash
ROUTER_CORE01_USER=mcp-api
ROUTER_CORE01_PASS=choose-a-strong-password
```

---

## Step 4 — Verify Your Connection

Use the built-in doctor command to check everything is working:

```bash
mikromcp doctor
```

This probes your router for REST API availability, tests authentication, and reports any issues with fix suggestions.

For a SwOS switch (`deviceType: "swos"`), doctor reads `sys.b` over the switch's `.b` HTTP API instead and reports its identity, model and firmware. It skips the REST, SSH and FTP checks, which don't apply to SwOS. A wrong password is reported as an authentication failure, not as an unreachable switch.

You can also test directly against the RouterOS REST API:

```bash
curl -sk https://10.0.0.1/rest/system/resource \
  --user mcp-api:your-password | python3 -m json.tool
```

**Common issues:**

| Symptom | Cause | Fix |
|---|---|---|
| `Connection refused` | REST API not enabled or wrong port | Run `/ip service print detail where name=www-ssl`; check the certificate, port, and `disabled=no` |
| `SSL handshake failed` | Missing certificate or TLS trust mismatch | Check that `www-ssl` has a certificate assigned. For a self-signed cert set `tls.rejectUnauthorized: false` and pin `tls.fingerprint`; with `rejectUnauthorized: true`, trust its CA with `tls.ca` and make sure its SAN covers `host`. See [TLS Configuration](RouterOS-API-Setup.md#tls-configuration) |
| `401 Unauthorized` | Wrong credentials | Double-check `ROUTER_CORE01_USER` and `ROUTER_CORE01_PASS` |
| `403 Forbidden` | User lacks `rest-api` policy | See [RouterOS-API-Setup.md](RouterOS-API-Setup.md) — required policies table |

---

## Step 5 — Connect to Your AI Assistant

- **Claude Desktop** → see [Connecting-to-Claude-Desktop.md](Connecting-to-Claude-Desktop.md)
- **Claude Code (CLI)** → see [Connecting-to-AI-Assistants.md](Connecting-to-AI-Assistants.md#claude-code-cli)
- **Cursor** → see [Connecting-to-AI-Assistants.md](Connecting-to-AI-Assistants.md#cursor)
- **Codex** → see [Connecting-to-AI-Assistants.md](Connecting-to-AI-Assistants.md#codex)
- **Remote / Docker / service deployment** → see [Connecting-to-AI-Assistants.md](Connecting-to-AI-Assistants.md#generic-http-transport-for-remoteservice-deployments)

---

## Step 5b — Install the Usage Skill (recommended)

The MikroMCP usage skill teaches your AI assistant how to use all 140 tools safely — dry-run before write, rollback patterns, fleet operations, and more. It ships in the repository (not the npm package), so link it into Claude Code from a clone:

```bash
git clone https://github.com/AliKarami/MikroMCP.git
ln -s "$PWD/MikroMCP/skills/mikromcp" ~/.claude/skills/mikromcp
```

Restart Claude Code; the skill activates automatically when you work with MikroTik routers, and `/mikromcp` invokes it directly. See [Using-the-Skill](Using-the-Skill) for details.

---

## Step 6 — Try It Out

Once connected, paste these prompts into your AI assistant to confirm everything works:

```
List all interfaces on my router
```

```
Show me the firewall rules on core-01
```

```
What's the CPU and memory usage right now?
```

```
Are there any active DHCP leases?
```

```
Ping 8.8.8.8 from core-01 and tell me the round-trip time
```

You should see the assistant call MikroMCP tools and return real data from your router. Each tool call appears in the assistant's tool-use panel so you can see exactly what was sent.

---

## Troubleshooting

**"Connection refused" on port 443**
The RouterOS HTTPS REST service (`www-ssl`) is not running, its port differs from `routers.yaml`, or a firewall is blocking the port. On the router: `/ip service print detail where name=www-ssl` — confirm `disabled=no`, the configured certificate, and the matching port. See [RouterOS-API-Setup.md](RouterOS-API-Setup.md#firewall--allow-api-access) for firewall access.

**"Authentication failed" / 401**
Check that `ROUTER_CORE01_USER` and `ROUTER_CORE01_PASS` are exported in the environment where MikroMCP runs. Variable names must match the `envPrefix` in `routers.yaml` — prefix `ROUTER_CORE01` → variables `ROUTER_CORE01_USER` and `ROUTER_CORE01_PASS`.

**"Router not found"**
The `routerId` you used in the prompt (`core-01`) does not match a key in `routers.yaml`. Router IDs are case-sensitive.

**"Permission denied" / 403**
The RouterOS user lacks the `rest-api` policy, or the specific tool requires additional policies (e.g. `write`, `test`, `ssh`). See the [Required Policies table](RouterOS-API-Setup.md#required-policies-by-tool-category) in RouterOS-API-Setup.md.

**Tools not appearing in the assistant**
The MCP server did not register successfully. Check the server logs for startup errors. For Claude Desktop, make sure you fully quit and reopened the app after editing the config — `Cmd+Q` on macOS, not just closing the window.
