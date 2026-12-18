# MikroMCP Roadmap

This document describes what has been built and what is planned. Milestones are intentionally scoped so each one ships working, testable software on its own.

---

## ✅ v0.1 — Foundation

**Goal:** Prove the architecture end-to-end with a small set of useful tools.

- **Transport:** stdio (JSON-RPC 2.0 over stdin/stdout)
- **Infrastructure:** circuit breaker (per-router), retry engine (exponential backoff + jitter), connection pool, env-var credential source, structured logging (pino), correlation IDs
- **Tools:** `get_system_status`, `list_interfaces`, `create_vlan`, `manage_ip_address`

---

## ✅ v0.2 — Routing, Firewall & DHCP

**Goal:** Cover the most-changed parts of a router config.

- **Transport:** HTTP/SSE added (`MIKROMCP_TRANSPORT=http`, stateless StreamableHTTPServerTransport)
- **Tools:**
  - `list_dhcp_leases` — DHCP lease table with server/status/MAC filtering
  - `list_routes`, `manage_route` — static routes with idempotency, routing table support, plain-IP auto-CIDR
  - `list_firewall_rules`, `manage_firewall_rule` — filter and NAT tables, comment-based idempotency key

---

## ✅ v0.3 — Diagnostics & Day-to-Day Operations

**Goal:** Everything an operator reaches for first when something breaks, plus an escape hatch for tools not yet covered.

- **`run_command`** — general-purpose RouterOS console command tool via SSH; safety guardrails: command allowlist/denylist, output length cap, dry-run preview
- **`ping`** — send ICMP echo from the router (`/tool/ping`), return RTT stats and packet loss
- **`traceroute`** — path tracing from the router (`/tool/traceroute`)
- **`torch`** — real-time traffic monitor snapshot for an interface (`/tool/torch`)
- **`get_log`** — read and filter system log (`/log`); filter by topic, prefix, time range
- **`get_system_clock`**, **`set_system_clock`** — read/set system time and timezone (`/system/clock`)
- **`reboot`** — controlled router reboot with optional delay and dry-run
- **Existing tool improvements:** `list_interfaces` gained running-only filter and MAC address filter; `manage_firewall_rule` gained src/dst port ranges and in/out interface for NAT, plus CONFLICT detection on port/interface mismatch; `manage_ip_address` network auto-calculate edge cases hardened

---

## ✅ v0.4 — Network Services

**Goal:** WiFi, bridging, WireGuard, and DNS — the next most-configured subsystems after routing and firewall.

- **Infrastructure fixes (pre-existing bugs):**
  - RouterOS boolean/number values are returned as strings in some endpoints and as native types in others; audit all idempotency comparisons for type consistency (`=== "true"` not `=== true`) — currently causes false conflict reports in `interface-tools`, `route-tools`, and `ip-tools`
  - `ZodError` falls through `enrichError` as `INTERNAL`; map it to `VALIDATION` category so callers can distinguish bad input from server faults
  - Circuit breaker increments its failure count for `VALIDATION`, `NOT_FOUND`, `CONFLICT`, and `COMMAND_DENIED` errors — only router/network failures should trip the breaker
  - Retry engine wraps circuit execution; one read call can accumulate multiple failure counts — restructure so the circuit wraps the final retry attempt, not each individual attempt
  - Router registry silently swallows YAML parse errors; validate the loaded config with a Zod schema at startup and exit fast with a descriptive message on bad config
  - IP/CIDR regex in `ip-tools` and `route-tools` accepts values like `999.999.999.999/99`; replace with a proper CIDR parser
  - Verify `.proplist`/`.query` filter behavior in RouterOS REST — may require `POST /<path>/print` instead of `GET /<path>` for complex queries
- **Housekeeping:** Align `package.json` version, `McpServer` version string, README tool count, and wiki Roadmap page — currently all report different values
- **Bridge:**
  - `list_bridges` — bridge interfaces and their port members
  - `manage_bridge` — create/remove bridge interfaces
  - `manage_bridge_port` — add/remove ports from a bridge
- **WiFi / Wireless:**
  - `list_wifi_interfaces` — AP interfaces, bands, SSIDs, current clients (`/interface/wifi` or `/interface/wireless`)
  - `list_wifi_clients` — connected stations with signal, TX/RX rates
  - `manage_wifi_interface` — enable/disable, change SSID/band settings
- **WireGuard:**
  - `list_wireguard_interfaces` — WireGuard interfaces and their status
  - `list_wireguard_peers` — peer list with last handshake, transfer stats
  - `manage_wireguard_peer` — add/remove peers (idempotent by public key)
- **DNS:**
  - `list_dns_entries` — static DNS entries (`/ip/dns/static`)
  - `manage_dns_entry` — add/remove static DNS records (idempotent by name+type)
  - `get_dns_settings` — resolver config (upstream servers, cache TTL, allow remote requests)

---

## ✅ v0.5 — Advanced Firewall, Policy Routing & Security Hardening

**Goal:** Complete the firewall surface, add advanced routing primitives, and close the security gaps in the HTTP transport and `run_command`.

- ✅ **Firewall Mangle:**
  - `list_mangle_rules` — mangle rules in evaluation order
  - `manage_mangle_rule` — add/remove/disable/enable mangle rules (comment as idempotency key)
- ✅ **Firewall Address Lists:**
  - `list_address_list_entries` — entries across all address lists (`/ip/firewall/address-list`)
  - `manage_address_list_entry` — add/remove entries (idempotent by list+address)
- ✅ **Policy Routing:**
  - `list_routing_rules` — routing rules (`/routing/rule`)
  - `manage_routing_rule` — add/remove/enable/disable routing rules (composite key)
  - `list_routing_tables` — custom routing tables (`/routing/table`)
  - `manage_routing_table` — create/remove routing tables
- ✅ **Routing Protocols (read-only first):**
  - `list_bgp_peers` — BGP sessions with state, prefix counts, uptime (RouterOS 7+)
  - `list_ospf_neighbors` — OSPF neighbor state and adjacency info (RouterOS 7+)
- ✅ **Security hardening (v0.5b):**
  - HTTP transport: body size limit (`MIKROMCP_HTTP_MAX_BODY_BYTES`, default 1 MB), bind host (`MIKROMCP_BIND_HOST`, default `127.0.0.1`), per-IP rate limiting (`MIKROMCP_HTTP_RATE_LIMIT_RPM`, default 60 req/min, 0 = disabled)
  - `run_command` policy modes documented in `routers.example.yaml`: default-allow with builtin denylist, strict allowlist mode (`cmdAllow`), per-router additional deny patterns
  - SSH: per-command timeout (`MIKROMCP_SSH_COMMAND_TIMEOUT_MS`, default 30 s), output cap (`MIKROMCP_SSH_MAX_OUTPUT_BYTES`, default 512 KB with `[OUTPUT TRUNCATED]` marker), guaranteed `conn.end()` cleanup on all error paths, host-key fingerprint pinning (`sshFingerprint` per router, SHA256 hex)
  - TLS: certificate fingerprint pinning (`tls.fingerprint` per router, SHA256 hex), startup warning logged when `rejectUnauthorized=false`

---

## ✅ v0.6 — Automation & System Management

**Goal:** The scripting, scheduling, and lifecycle management layer — what separates a managed router from an automated one.

- **Scripts:**
  - `list_scripts` — RouterOS scripts (`/system/script`)
  - `manage_script` — create/update/remove scripts
  - `run_script` — execute a named script with dry-run support and output capture
- **Scheduler:**
  - `list_scheduled_jobs` — scheduler entries with next-run time (`/system/scheduler`)
  - `manage_scheduled_job` — create/update/remove scheduled jobs
- **Packages:**
  - `list_packages` — installed packages with version and enabled status (`/system/package`)
  - `manage_package` — enable/disable packages (changes take effect after reboot)
- **Files:**
  - `list_files` — router filesystem listing (`/file`)
  - `get_file_content` — read a text file's contents
  - `upload_file` — upload content as a router file (for scripts, config snippets)
- **Containers:**
  - `list_containers` — container instances with status and resource usage (`/container`)
  - `manage_container` — start/stop/remove containers

---

## ✅ v0.7 — Identity, Auth & Audit

**Goal:** Establish trust boundaries before expanding dangerous or admin-level surfaces. Nothing from this milestone onward ships without these foundations.

- **HTTP bearer token authentication** — bcrypt token verification (cost 12); HTTP transport requires `Authorization: Bearer <token>`; stdio falls back to a built-in `superadmin` identity
- **RBAC identity enforcement** — per-identity `allowedRouters` and `allowedToolPatterns` (wildcard `*` supported); `authz.ts` middleware enforces at call time
- **Dual-sink audit log** — every write/destructive call logged to pino (structured) and an NDJSON file with identity, tool, router, params (credentials redacted), and outcome
- **Two-step confirmation gate** — destructive tools require a `confirmationToken` (HMAC-SHA256, 5-min TTL, single-use); `operator` and `readonly` roles must confirm; `admin`/`superadmin` bypass
- **Credential surface reduction** — SSH and FTP adapters (`SshClient`, `FtpClient`) wrap credentials in a closure; tool handlers never touch secrets directly

---

## ✅ v0.8 — Change Safety & Rollback

**Goal:** Move "backup before write" and `plan/apply` here, where identity and audit already exist to make them meaningful.

- **Snapshot engine** — capture the full state of a RouterOS section (firewall chain, routing table, IP addresses, DHCP config) before any write
- **Before/after diff normalization** — structured diff of RouterOS payloads using the same field-normalization logic as idempotency checks
- **Write journal** — append-only record of every write with the before-snapshot path and enough metadata for rollback
- **`plan_changes`, `apply_plan`, `rollback_change`** — dry-run a set of writes against a live snapshot, apply with confirmation, roll back by ID
- **Maintenance-window guardrails** — block disruptive actions (reboot, firewall flush, route removal) outside a declared window

---

## ✅ v0.9 — Fleet Operations & Remaining RouterOS Surface

**Goal:** After RBAC and snapshots exist, safely expand to the remaining dangerous surfaces and fleet-level operations.

- **IPSec/VPN:** `list_ipsec_peers`, `list_ipsec_policies`, `manage_ipsec_peer`
- **Certificates:** `list_certificates`, `manage_certificate`
- **Users:** `list_users`, `manage_user`
- **DHCP Servers & Pools:** `list_dhcp_servers`, `manage_dhcp_server`, `list_dhcp_pools`, `manage_dhcp_pool`
- **Queues/QoS:** `list_queues`, `manage_queue`
- **VRRP:** `list_vrrp_instances`, `manage_vrrp_instance`
- **SNMP & NTP:** `get_snmp_settings`, `get_ntp_settings`
- **Netwatch:** `list_netwatch_entries`, `manage_netwatch_entry`
- **Discovery & ARP:** `list_neighbors`, `list_arp_entries`
- **Fleet operations:** `bulk_execute` — fan-out a tool call across multiple routers by ID or tag with configurable concurrency; aggregates results with per-router status and partial-failure handling
- **Health checks:** `check_router_health` — router reachability probe, REST/SSH capability detection, RouterOS version compatibility check

---

## ✅ v1.0 — Production Release

**Goal:** Distribution, operability, and ecosystem milestone. v1.0 is about making MikroMCP production-ready for teams and accessible to individual users — not adding new router surfaces.

- **Prometheus metrics** — `/metrics`, `/healthz`, `/readyz` endpoints: tool call latency, circuit breaker state, error rates per router, router availability
- **RouterOS CHR integration test harness** — CHR in Docker for end-to-end CI without real hardware; REST adapter tests with real parsed payloads; idempotency edge-case coverage — *shipped in v1.10*
- **`mikromcp doctor` (expanded)** — interactive setup wizard: detect missing env vars and config, generate a starter `routers.yaml`, test router connectivity, verify API credentials, configure and register with Claude Desktop / Claude Code, check for MikroMCP updates, and summarise overall health with actionable fix suggestions
- **Onboarding for non-experts** — step-by-step wiki guides (RouterOS API enable, credential setup, `routers.yaml` authoring, connecting to Claude Desktop / Claude Code / Codex / Cursor); `mikromcp init` wizard as the CLI entry point for first-time setup
- **GitHub Releases + multi-arch binaries** — automated release workflow triggered by version tags: build standalone binaries (Linux x64/arm64, macOS x64/arm64, Windows x64) via `pkg` or `bun build --compile`; attach to the GitHub Release; generate a changelog from conventional commits
- **Docker Hub & GHCR images** — CI publishes `mikromcp:latest` and `mikromcp:<version>` to both Docker Hub and GitHub Container Registry on each release tag; multi-arch manifest (linux/amd64, linux/arm64); updated `docker-compose.example.yml` referencing the public images (requires `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` secrets configured in GitHub repo settings → Secrets and variables → Actions)
- **Release artifact automation in CI/CLAUDE.md** — CI workflow enforces that every release tag triggers: version bump, binary builds, Docker pushes, GitHub Release creation, and wiki sync; `CLAUDE.md` documents the release checklist so future contributors know what to update
- **Stability policy** — tool schema stability contract and compatibility matrix
- **Security docs** — least-privilege RouterOS policy templates, threat model, deployment guide

---

## ✅ v1.1 — Correctness, Security Hardening & New Orchestration Features

**Goal:** Deliver the correctness fixes, security hardening, and orchestration improvements deferred from v1.0.

- **Correctness:** retry engine now honours `MikroMCPError.recoverability` and retries on HTTP 5xx / timeout / busy; circuit breaker half-open state admits a single recovery probe at a time; `apply_plan` records real per-step duration and runs sub-steps through the per-router circuit breaker
- **Security hardening:** audit log and write journal redact VPN/crypto secrets (WireGuard private keys, IPSec PSK, SNMP community strings); `MIKROMCP_AUDIT_LOG_PATH` via dotenv now activates the file sink; HTTP rate-limiter sweeps stale windows to bound memory; pooled REST client is evicted on auth failure
- **Operability:** `GET /healthz` probe endpoint (unauthenticated, not rate-limited); `GET /metrics` Prometheus endpoint (`mikromcp_tool_calls_total`); snapshot retention pruning (`MIKROMCP_SNAPSHOT_RETENTION_DAYS`); async file I/O for snapshots, write journal, and audit log
- **Orchestration:** fleet-confirmed destructive `bulk_execute` (two-step HMAC flow); expanded snapshot semantic keys so `rollback_change` produces in-place updates for certificates, files, VRRP, DHCP servers, IPSec peers, IP pools, simple queues, netwatch entries, and users; `bulk_execute` fleet operations now produce an audit trail
- **Config & tooling:** server version derived from `package.json`; `mikromcp init` fixed to write `[]` (allow-all sentinel) instead of `["*"]`; unused `pagination` config block removed

---

## ✅ v1.2 — DHCP & Interface Completeness

**Goal:** Fill the remaining DHCP gaps, unify VLAN management under a single tool, and expose IP services for management.

- **Breaking renames:** `create_vlan` → `manage_vlan`; `list_dhcp_pools` → `list_ip_pools`; `manage_dhcp_pool` → `manage_ip_pool`
- **`manage_vlan`** — add, remove, enable, or disable VLAN interfaces (full lifecycle, idempotent by name)
- **`list_ip_pools`, `manage_ip_pool`** — semantically accurate rename; pools serve any subsystem, not only DHCP
- **DHCP improvements:** `manage_dhcp_lease` (MAC-keyed; make-static action with idempotent no-op when already static); `leaseType` filter on `list_dhcp_leases`; `offset` on `list_dhcp_servers`
- **DHCP clients:** `list_dhcp_clients`, `manage_dhcp_client` — configure which interfaces obtain IP via DHCP
- **IP services:** `list_ip_services`, `manage_ip_service` — enable/disable api, api-ssl, ssh, telnet, www, www-ssl, winbox, ftp (port changes excluded to prevent lockout)

---

## ✅ v1.3 — PPPoE & OpenVPN

PPPoE client: `list_pppoe_clients`, `manage_pppoe_client` (add/update/remove; idempotent; no_change guard on update; password always written when provided).
OpenVPN client: `list_ovpn_clients`, `manage_ovpn_client` (add/update/remove; idempotent; certificate references).
OpenVPN server: `get_ovpn_server` (read singleton config), `manage_ovpn_server` (enable/disable/set; idempotent).

---

## ✅ v1.4 — System Administration Depth

**Goal:** Move beyond read-only monitoring to full system lifecycle management: firmware, backup/restore, log targets, NTP write, and user group management.

- **User Groups:**
  - `list_user_groups` — user groups with policy bitmask (`/user/group`)
  - `manage_user_group` — create/update/remove user groups (idempotent by name; complements `manage_user`)
- **Firmware Upgrade:**
  - `get_upgrade_status` — check for available RouterOS/firmware upgrades and current channel (`/system/upgrade`, `/system/routerboard`)
  - `manage_upgrade` — trigger package download or schedule upgrade (dry-run required; destructive — requires confirmation token)
- **Config Backup & Restore:**
  - `create_backup` — create a router config backup file (binary or plaintext export) and return the file path (`/system/backup`)
  - `export_config` — export the running config as a RouterOS script (equivalent to `/export`)
- **Log Rule Management:**
  - `list_log_rules` — log rules with topics, action, and prefix (`/system/logging`)
  - `manage_log_rule` — add/remove/disable log rules (idempotent by topic+action)
  - `list_log_actions` — log action targets (memory, disk, remote syslog) (`/system/logging/action`)
  - `manage_log_action` — create/update log action targets
- **NTP Management:**
  - `manage_ntp_client` — configure NTP client: enable/disable, set servers, and VLAN source address (`/system/ntp/client`); complements the existing `get_ntp_settings`

---

## ✅ v1.5 — Container Depth & Diagnostics (99 → 117 tools)

**Goal:** Complete the container management surface with config/env/mount tooling, and add the bandwidth-test diagnostic that is missing from the current tool suite.

- **Container Configuration:**
  - `get_container_config` — read global container configuration (registry URL, RAM limit, veth interface) (`/container/config`)
  - `manage_container_config` — update global container settings
- **Container Environment Variables:**
  - `list_container_envs` — environment variables for a container or across all containers (`/container/envs`)
  - `manage_container_env` — add/remove environment variable entries (idempotent by name+key)
- **Container Mounts:**
  - `list_container_mounts` — volume mount definitions with source, destination, and container association (`/container/mounts`)
  - `manage_container_mount` — add/remove container mount entries (idempotent by name)
- **Bandwidth Test:**
  - `bandwidth_test` — run a RouterOS bandwidth test from the router to a remote host and return throughput in both directions (`/tool/bandwidth-test`); read-only hint, configurable duration and protocol (TCP/UDP)

---

## ✅ v1.6.0 — Hardening & Developer Experience

After v1.5 shipped, a focused four-phase hardening effort was completed to improve correctness, performance, developer experience, and documentation quality — released as v1.6.0.

### Phase 1 — Code Review Hardening

Bug fixes and refactors surfaced by a thorough code-review pass:

- **Bug fixes:**
  - Audit log redaction recursion: nested credential objects were not fully scrubbed — fixed with a recursive walk.
  - Firewall idempotency: address and protocol comparisons used loose equality; hardened to strict string comparison to prevent false conflict reports.
  - `bulk_execute`: snapshot and journal entries were created even on dry-run paths — now gated correctly.
- **Refactors:**
  - Shared `paginate` helper extracted to eliminate copy-paste pagination logic across list tools.
  - Shared `toolError` helper centralises `enrichError` + re-throw pattern.
  - Circuit breaker state getter made side-effect-free (no longer resets half-open probe count on read).

### Phase 2 — Token & UX Optimisation

- **Slimmer tool catalog:** schema descriptions trimmed and redundant fields pruned — approximately 14% fewer tokens in the tool manifest.
- **Optional `routerId` + default-router resolution:** tools no longer require `routerId` when `MIKROMCP_DEFAULT_ROUTER` is set or when exactly one router is configured; `mikromcp init` and `mikromcp doctor` updated to write the env var.
- **De-duplicated list output:** list tools deduplicate records by `.id` before returning, preventing duplicate entries from REST pagination edge cases.

### Phase 3 — MikroMCP Usage Skill

- `skills/mikromcp/` — a Claude Code skill that guides LLMs in choosing the right MikroMCP tool, composing safe (dry-run → confirm → apply) workflows, and diagnosing common errors.
- `mikromcp init` and `mikromcp doctor` updated to register the skill automatically.
- MCP server `instructions` field populated so clients that surface server-level hints present them to the model at connection time.

### Phase 4 — Docs & Wiki Accuracy/Consistency Overhaul

- Full audit of `docs/wiki/` against the actual tool set (117 tools as of v1.5).
- Stale tool counts, version strings, and parameter tables corrected across Available-Tools.md, Architecture.md, Getting-Started.md, and Roadmap.md.
- `ROADMAP.md` milestone ordering fixed (v1.0 was listed after v1.1); all milestones through v1.5 marked shipped.
- Cross-file consistency pass: README, wiki, and CHANGELOG all agree on the current state.

---

## ✅ v1.7 — Router Discovery (117 → 118 tools)

**Goal:** Let an MCP client discover which routers it may target without reading the config file.

- `list_routers` — read-only enumeration of the routers configured in `routers.yaml`: id, host, port, TLS status, tags, RouterOS version, and which one is the default. Clients use it to resolve valid `routerId` values and the tags `bulk_execute` targets. Reflects local config only — no RouterOS API call, no credentials in the response — and results are scoped to the caller's `allowedRouters`.

---

## ✅ v1.8 — Security & Correctness Hardening

**Goal:** Close the gaps found in a full security review of the HTTP transport, the guard rails, and the change-safety subsystem. No new tools.

### Transport & authentication

- `GET /metrics` requires a bearer token whenever identities are configured (previously unauthenticated); 401s carry `WWW-Authenticate: Bearer`.
- Streamable HTTP sessions are bound to the identity that created them, so a token can no longer drive another identity's session; idle sessions are evicted after 30 minutes instead of growing unbounded.
- Token lookups are cached by `sha256(token)` so bcrypt runs once per token rather than per request.
- Non-integer numeric env vars (`MIKROMCP_PORT`, body/rate/ssh/retention) fail fast with a configuration error instead of silently becoming `NaN`.

### Guard rails

- `allowedToolPatterns` matches with an anchored glob. The previous prefix-only match meant a pattern like `*_wifi` had an empty prefix and silently allowed every tool.
- The `run_command` deny-list normalises path and space separators and checks every `;`/newline-separated segment; `:execute` and `:parse` are denied by default. Documented as best-effort defense-in-depth, not an authorization boundary.
- TLS certificate fingerprint pinning is enforced in the connection layer (post-handshake `fingerprint256` check), so it holds regardless of `rejectUnauthorized` — previously it was a silent no-op on exactly the self-signed setups the docs recommend pinning for.

### Change safety

- Confirmation tokens (single-tool and fleet) are self-verifying HMACs recomputed from the current call and secret, so a token issued before a restart still verifies afterwards. Single-use replay protection is kept in an in-memory cache.
- Snapshots store only restorable configuration: dynamic router-generated records are excluded and runtime/counter fields are stripped, so counters no longer produce spurious diffs and read-only fields are never written back mid-restore.
- Order-sensitive paths (firewall filter/nat/mangle, routing rules) warn that rule order is not restored; deleted users are never recreated, since passwords are not in snapshots.

### Correctness

- Tool risk annotations audited against a written rubric — 18 `manage_*` tools promoted to `destructiveHint: true`; `fetch_url`, `export_config` and `bandwidth_test` corrected.
- `bulk_execute` tag targeting matches routers carrying **all** requested tags (it previously matched any, over-targeting destructive fan-outs) and runs through the full per-router safety stack.
- Boolean record fields compared through a shared `isTrue()` helper — several `enable` actions previously reported "no change" without applying anything.
- 64-bit RouterOS counters above 2^53 stay strings instead of silently losing precision.

---

## ✅ v1.9 — SwOS Switch Support (118 → 122 tools)

**Goal:** Extend MikroMCP beyond RouterOS to MikroTik's switch firmware, without weakening the safety guarantees the RouterOS tools provide.

- **Transport:** devices declared with `deviceType: "swos"` (`"swos-lite"` is an accepted alias) speak the undocumented `.b` HTTP API with digest auth. The field-naming dialect is detected per field from the device's own response, so SwOS and SwOS Lite share one device type.
- **Tools:**
  - `list_swos_endpoints` — supported `.b` endpoints and their decoded field names (no device call)
  - `get_swos_status` — identity, model, firmware, uptime, per-port link/speed/duplex, PoE, SFP modules
  - `get_swos_endpoint` — fetch and decode any single `.b` endpoint; unknown keys preserved under `_raw`
  - `write_swos_blob` — merge fields and write the whole blob back, the only write the firmware accepts
- **Write safety.** The firmware has no partial write, so a whole-blob POST is the only option and a codec that is not byte-exact would silently rewrite fields nobody touched. `write_swos_blob` defaults to `dryRun: true`, refuses a field the device did not send, snapshots the pre-write blob for `rollback_change`, and asserts at runtime that parse→dump round-trips *this* device's blob byte-for-byte before writing.
- **Platform routing.** Every tool declares a `platform`; the executor and `bulk_execute` refuse a RouterOS tool aimed at a switch and vice versa (`PLATFORM_MISMATCH`).
- **Scope.** Experimental: the schema is reverse-engineered and validated against a CSS610-8P-2S+ on SwOS Lite 2.21. Firmware compatibility is reported on every status read and write, warning rather than blocking. `plan_changes` / `apply_plan` remain RouterOS-only.

Contributed by [@f0086](https://github.com/f0086).

---

## ✅ v1.10 — RouterOS CHR Integration Test Harness

**Goal:** Close the testing gap deferred at v1.0 — end-to-end tests against a real RouterOS, in CI, without real hardware. Mocks structurally cannot see wire-format bugs: RouterOS sends every value as a string, the response parser turns them into numbers and booleans, and a mock returns whatever the test author assumed.

- **CHR in Docker.** `docker-compose.test.yml` boots a Cloud Hosted Router (QEMU inside the container, KVM-accelerated where `/dev/kvm` exists). The free CHR licence tier covers CI use. Image pinned by digest.
- **Self-provisioning suite.** `npm run test:integration` (separate vitest config, excluded from `npm test`) polls the REST API until the router answers and sets the admin password on a fresh boot.
- **Handler-level coverage.** Tests build a real `ToolContext` through the executor's own `buildRouterToolContext` and drive tool handlers against the live REST API: the full idempotency lifecycle (dry-run → create → already_exists → conflict → remove → not-found) for IP addresses, routes, firewall rules, DNS entries, VLANs, and VRRP instances, and the complete change-safety cycle (`plan_changes` → `apply_plan` → snapshot → `rollback_change`).
- **Coverage that maintains itself.** A smoke sweep runs every parameter-less RouterOS read tool against the live router, so new list/get tools are covered without anyone writing a test. SSH-backed tools run over their real transport, one suite drives the full executor (retry, circuit breaker, snapshot + journal), and an opt-in second CHR covers fleet fan-out across two genuinely distinct routers.
- **Label-gated CI.** The `Integration` workflow runs the suite as CHR service containers on `workflow_dispatch` or the `integration` PR label, keeping regular CI Docker-free. Full run: ~40 seconds.
- **What it found.** Its first runs exposed a systematic comparison bug — RouterOS wire strings compared against already-parsed values, so idempotency checks across twelve tools were dead code that could never match. Beyond that class: `list_connections` was entirely broken (`.proplist` queries POSTed to the bare collection path instead of `/print`), three set-menu singletons could never write at all (`PATCH <path>/undefined`), `manage_ipsec_policy` never matched an existing policy so re-adds created duplicates, and RouterOS 7.16+ had silently broken the OVPN server tools by replacing the singleton's `enabled` flag with per-instance `disabled`. Fixing the singleton writes then exposed the matching defect in the rollback path. All fixed with regression tests; non-boolean comparisons now share a `sameValue()` helper beside `isTrue()`.

The harness was contributed by [@f0086](https://github.com/f0086), along with every fix it uncovered.

---

## ✅ v1.11 — SSH Private-Key Authentication

**Goal:** Let SSH-backed tools authenticate without the REST password, so operators can disable password SSH on the router and keep REST and SSH credentials separate.

- **Per-router key auth.** `sshUsername` and an absolute `sshPrivateKeyPath` on a router entry route `ping`, `traceroute`, `torch`, `run_command` and SFTP `upload_file` through public-key authentication; the REST password is not offered when a key is configured. Entries without a key keep password behaviour unchanged.
- **Fails closed.** An unreadable key rejects the call rather than falling back to the REST password. The path is never returned by `list_routers` or written to logs. Docker guidance mounts a single key read-only under `/run/secrets` rather than the whole `.ssh` directory.
- **Diagnostic command injection closed.** `ping`, `traceroute` and `torch` interpolated unvalidated parameters into a RouterOS command run over SSH, so a value like `127.0.0.1; /system reboot` executed a second command. Because the three tools are read-only, the injected command bypassed `allowedToolPatterns` scoping, the `run_command` allow/deny policy, the destructive-tool confirmation gate and the audit log. Diagnostic commands are now assembled by a builder that validates command and parameter names, quotes and escapes every string value, and rejects control characters at the input schema. Affected every published release; see the security advisory.

Contributed by [@anmaxx](https://github.com/anmaxx).

---

## ✅ v1.12 — Safety Gates, Fleet Reads & REST Diagnostics (122 → 126 tools)

**Goal:** Close a gap in the confirmation gate, let clients allow fleet-wide reads without allowing fleet-wide writes, and make the RouterOS 7 diagnostics actually work.

- **Confirmation gate closed.** `manage_scheduled_job` runs arbitrary RouterOS script, and `upload_file` can run a `*.auto.rsc` file over FTP, yet both were annotated non-destructive. They skipped the confirmation gate, and `bulk_execute` fanned them out with no fleet token. Every write tool that can remove, overwrite, reconfigure or run script is now destructive, and a unit test enforces it. `bulk_execute` gates every write fan-out for every role.
- **Fleet reads.** `bulk_read` fans out read-only tools only and refuses everything else on the server, so a client can allow it by name and keep `bulk_execute` behind a prompt.
- **Diagnostics over REST.** `traceroute` and `torch` moved from scraping console output over SSH to the REST API. `torch` returns flows instead of timing out, `traceroute` no longer repeats hops, and `bandwidth_test` reports real throughput.
- **Coverage and correctness.** New tools: `list_ip_addresses`, `list_bridge_ports` and `list_interface_list_members`. `manage_firewall_rule` gained interface lists, connection and NAT state, and NAT targets, so a dst-nat port forward no longer needs `run_command`. Also fixed: filters on values containing spaces matched nothing, re-adding a rule with a single port reported a false conflict, and a refused SSH login was reported as an internal error.

Contributed by [@akuzin87](https://github.com/akuzin87), who also reported the confirmation-gate gap privately.

---

## ✅ v1.13 — Write Tools That Do What They Report (126 tools)

**Goal:** Make every rule and DNS write tool either do what was asked or say why not, and let text-only clients complete confirmations.

- **Rules that take effect.** `manage_routing_rule` and `manage_mangle_rule` sent no `action`, so RouterOS kept routing rules inactive and created mangle rules as `accept` with their marks dropped. Both now send an action: routing rules default to `lookup`, and a mangle `new*` value implies its own action (`newRoutingMark` → `mark-routing`). New mangle parameters `newPacketMark`, `newMss` and `tcpFlags` cover packet marks and MSS clamping.
- **Honest idempotency.** A repeated `add` returned `already_exists` for a firewall rule that differed in `disabled`, a mangle rule that differed in most fields, and a DNS record that pointed elsewhere. These now report a `CONFLICT` naming both values. Numeric chain and table names, protocol numbers and free-text comments now compare correctly.
- **Input that can't work is refused.** Empty comments, empty match fields, out-of-range NAT ports and `priority` on routing rules are rejected before any router call.
- **Confirmations from any client.** An error's text now carries its code and details, including the confirmation token, so clients that show the model only the text, such as Claude Code, can complete fleet writes again.

Contributed by [@akuzin87](https://github.com/akuzin87).

---

## ✅ v1.14 — Full SwOS Support (126 → 132 tools)

**Goal:** Manage a full-SwOS switch (CSS318, CSS326) as safely as a router, not only read a SwOS Lite one.

- **Correct readings on full SwOS.** The full-SwOS dialect, taken from the SwOS 2.18 web UI and verified on a CSS318-16G-2S+ at 2.19: negotiated speeds, uptime, VLAN members, temperatures and fans now read right.
- **The whole switch as one document.** `get_swos_config` exports system settings, ports, VLANs and SNMP as YAML; `apply_swos_config` plans it against the switch, writes only what changes in a lockout-safe order, refuses changes that would cut a linked port off unless asked, and snapshots everything for `rollback_change`.
- **Maintenance.** `save_swos_backup` / `restore_swos_backup`, `upgrade_swos_firmware` (latest stable from MikroTik over HTTPS) and `set_swos_password`.
- **Secrets that stay put.** SNMP communities come from `MIKROMCP_SECRET_<NAME>` bound per switch in `routers.yaml` and never reach a response or the audit log; new passwords come from `MIKROMCP_PASSWORD_<NAME>`.

Contributed by [@karamble](https://github.com/karamble).

---

## ✅ v1.15 — Write Journal Visibility & Name Fixes (132 → 133 tools)

**Goal:** Never lose the way back from a write, and manage interfaces and DHCP clients by the names RouterOS actually shows.

- **Recoverable journal IDs.** `list_journal` lists the write journal (newest first, filterable by router and tool, scoped to the caller), marking each entry as a dry run and as rollbackable or not. A write that can be rolled back returns its `journalId` directly, in the structured and the text result.
- **Safer rollback.** The journal records whether a call was really a dry run (SwOS tools default to one), and `rollback_change` refuses a dry-run entry instead of restoring a stale snapshot.
- **Names as RouterOS has them.** `manage_vlan` and `manage_bridge` accept existing names of any length; `manage_dhcp_client` finds a client by its display name after an interface rename.
- **Honest version info.** `list_routers` marks `rosVersion` as config-time and points to `get_system_status` for the live value.

Contributed by [@f0086](https://github.com/f0086).

---

## ✅ v1.16 — Tighter Fleet Authz, Bounded Journal, Backup Secrets (133 tools)

**Goal:** Close the gaps found while reviewing v1.15: permissions that fleet tools skipped, a journal that grew forever, and backup passwords that had to pass through the conversation.

- **Fleet tools honour `allowedToolPatterns`.** `bulk_read`, `bulk_execute` and `list_routers` are now checked by their own name, like every other tool.
- **A bounded write journal, safely.** The journal rotates into dated segments, and segments past the snapshot retention period are deleted. No file another server process may be writing is ever rewritten, so no entry is lost; readers tolerate torn lines.
- **Encrypted backups without a pasted password.** `create_backup` takes `passwordSecret`, a `MIKROMCP_SECRET_<NAME>` bound to the router in `routers.yaml`; the value never reaches the conversation.

## ✅ v1.17 — Self-Reverting Firewall Writes, State-Bound Approvals (133 tools)

**Goal:** Make a write's outcome impossible to misread and an approval impossible to reuse on a different state, and make a firewall change that locks the server out undo itself.

- **Auto-revert for firewall writes.** `manage_firewall_rule` arms a scheduler job before a real write and removes it only if the router still answers afterwards, a dead-man switch in place of Safe Mode, which REST cannot use.
- **Approvals bound to state.** A confirmation token, and a `plan_changes` fingerprint passed to `apply_plan`, are refused if the configuration they touch changed since the preview.
- **Every write says what happened.** Write responses carry `applied` (dry runs lead with "NOT APPLIED") and `rollback` (whether `rollback_change` can undo it).
- **SwOS and fixes.** SwOS Lite `vlan.b` is decoded, `write_swos_blob` guards management-address changes, `list_routers` shows the version a router reported, and `manage_dhcp_lease` make-static works.

---

## ✅ v1.18 — IPv6, Raw Firewall, Bridge VLANs, Lean Catalogues (133 → 140 tools)

**Goal:** Close the largest RouterOS coverage gaps found in the competitive analysis, and make MikroMCP easier to start and cheaper to keep in context.

- **IPv6 and firewall depth.** IPv6 addresses, neighbors, DHCPv6 clients and IPv6 routes; the IPv4 and IPv6 filter, nat and raw tables; rule reordering with `move` (guarded by auto-revert); `jump-target` and `reject-with`.
- **Bridge VLAN filtering.** The bridge VLAN table, port PVID, frame types and ingress filtering, and `vlanFiltering` with lock-out warnings.
- **Easier to run.** A single router from three `MIKROMCP_ROUTER_*` variables with no `routers.yaml`; `reload_config` and `SIGHUP` re-read `routers.yaml` and `identities.yaml`; `MIKROMCP_READ_ONLY` and `MIKROMCP_TOOLSETS` shrink the tool list to fit small context windows, and HTTP `tools/list` follows the caller's identity.
- **Hardening.** Host, Origin and client-IP checks on the HTTP transport, and a read-back for SwOS management writes the switch no longer answers.

## ✅ v1.19 — Device CLI

**Goal:** Let users add routers and switches without writing YAML ([#170](https://github.com/AliKarami/MikroMCP/issues/170)).

- **`mikromcp device add`, `list`, `remove`.** One command for RouterOS routers and SwOS switches: type-specific questions, a connection test, the server's own schema check before writing, comments in `routers.yaml` kept, and credentials merged into `.env`.
- **`mikromcp init` on the same flow.** The wizard sets up a SwOS switch too, and no longer wipes an existing `.env` when run again.

## ✅ v1.20 — Text results and working rollback

**Goal:** Make every tool result usable by clients that show the model only the text, and make `rollback_change` restore what it snapshots ([#175](https://github.com/AliKarami/MikroMCP/issues/175), [#178](https://github.com/AliKarami/MikroMCP/issues/178), [#188](https://github.com/AliKarami/MikroMCP/issues/188)).

- **Everything in the text.** `fetch_url` bodies, every dry run's `Changes:`, fleet and plan results with journal IDs, rule IDs, settings, script source, WireGuard and WiFi fields, diagnostics.
- **Rollback that works.** Per-path read-only fields dropped, named records updated in place, fields set after the snapshot cleared; covered by a live-CHR round trip on every snapshotted path.

## ✅ v1.21 — Passwords from the OS credential store

**Goal:** Keep device passwords out of plain-text files for users who already keep them in an OS credential store ([#192](https://github.com/AliKarami/MikroMCP/issues/192)).

- **`credentials.source: command`.** The server runs a `passwordCommand` (no shell, stdin closed, time-limited) and uses its output as the password: Windows DPAPI or SecretManagement, macOS Keychain, libsecret, `pass`, or any password manager CLI. Cached in memory and re-read after an authentication failure; its output never reaches an error or a log.
- **In the device CLI.** `mikromcp device add` and `init` offer it, `device list` shows it, and `set_swos_password` points at the store.

### v1.21.1 — SwOS fixes from real switches

- **Scoped rollback.** Undoing an `apply_swos_config` restores only the endpoints it wrote, not all six ([#195](https://github.com/AliKarami/MikroMCP/issues/195)).
- **Status.** Correct SFP temperatures on full SwOS and all four fans; management changes can be previewed without `includeManagement`.
### v1.21.2 — SwOS firmware upgrades take effect

- **Reboot after upgrade.** `upgrade_swos_firmware` reboots the switch after the upload, waits for it and reports `upgraded` only when the new version runs; `restore_swos_backup` also requests the reboot ([#200](https://github.com/AliKarami/MikroMCP/issues/200)).

## Guiding principles

- **Each milestone ships working tools.** No half-finished features held open across versions.
- **Idempotency first.** Every write tool checks existing state before acting.
- **Dry-run on all write tools.** No exception.
- **Read-only before write.** New subsystems get list/read tools in one version, write tools in the next if needed.
- **`run_command` is a last resort.** Dedicated tools are always preferred; `run_command` exists for gaps, not for replacing proper tool coverage.
