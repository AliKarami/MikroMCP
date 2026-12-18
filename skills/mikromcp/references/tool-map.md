# Tool map

Every MikroMCP tool, grouped by RouterOS area. Columns: what you want →
tool → REST path it hits → safety class (read / write / destructive).
The quick index in `SKILL.md` covers the common cases; this is the full set.

Multi-tool patterns:
- **Expose an internal service** = NAT dst-nat rule (`manage_firewall_rule` table
  `nat`, `ruleAction` `dst-nat` with `toAddresses`/`toPorts`, usually
  `inInterfaceList` `WAN`) + an allow rule in `filter` + optionally an
  `address-list` entry.
- **New subnet on a port** = `manage_ip_address` + `manage_dhcp_server` (+ pool
  via `manage_ip_pool`) + a firewall rule.

## Contents
- Firewall & NAT
- System
- Interfaces & Bridges
- IP, DNS & Addressing
- DHCP
- Routing
- VPN — WireGuard
- VPN — OpenVPN
- VPN — IPSec
- VPN — PPP & PPPoE
- Wireless (WiFi)
- Queues
- Users & Access
- Files, Scripts & Scheduler
- Containers
- Diagnostics
- Change Management & Fleet
- Logging
- Certificates
- Packages & Upgrade
- Network Services & Monitoring
- VRRP
- VLAN
- SwOS

## Firewall & NAT
| Intent | Tool | REST path | Class |
|---|---|---|---|
| List filter/nat/raw rules (IPv4 or IPv6) | `list_firewall_rules` | `ip/firewall/{filter,nat,raw}`, `ipv6/firewall/{filter,nat,raw}` | read |
| Add/remove/toggle/move a filter, NAT or raw rule | `manage_firewall_rule` | `ip/firewall/{filter,nat,raw}`, `ipv6/firewall/{filter,nat,raw}` | destructive |
| List mangle rules | `list_mangle_rules` | `ip/firewall/mangle`, `ipv6/firewall/mangle` | read |
| Add/remove/toggle/move a mangle rule | `manage_mangle_rule` | `ip/firewall/mangle`, `ipv6/firewall/mangle` | destructive |
| List address-list entries | `list_address_list_entries` | `ip/firewall/address-list`, `ipv6/firewall/address-list` | read |
| Add/remove an address-list entry | `manage_address_list_entry` | `ip/firewall/address-list`, `ipv6/firewall/address-list` | destructive |
| List active connections | `list_connections` | `ip/firewall/connection` | read |

Pass `family: "ipv6"` for the `/ipv6 firewall` menus (ICMP there is `protocol: "icmpv6"`), and
`table: "raw"` for pre-conntrack rules (`notrack`). To reorder a rule, list the table, then call
`manage_firewall_rule` (or `manage_mangle_rule`) with `action: "move"`, the rule's `.id` as
`ruleId` and the `.id` of the rule it should precede (or `end`) as `destination`; `no_change`
means it is already there. Jump rules need `jumpTarget`; reject rules may set `rejectWith`.

## System
| Intent | Tool | REST path | Class |
|---|---|---|---|
| Get CPU, memory, uptime, version | `get_system_status` | `system/identity`, `system/resource` | read |
| Get current system clock | `get_system_clock` | `system/clock` | read |
| Set system clock | `set_system_clock` | `system/clock` | destructive |
| Reboot the router | `reboot` | `system/reboot`, `system/scheduler` (delayed) | destructive |
| Run an arbitrary RouterOS console command via SSH | `run_command` | SSH | destructive |

## Interfaces & Bridges
| Intent | Tool | REST path | Class |
|---|---|---|---|
| List all interfaces | `list_interfaces` | `interface` | read |
| List bridge interfaces and settings | `list_bridges` | `interface/bridge` | read |
| Create/update/remove a bridge; turn VLAN filtering on or off | `manage_bridge` | `interface/bridge` | destructive |
| Add/update/remove a bridge port; set PVID, frame types, ingress filtering | `manage_bridge_port` | `interface/bridge/port` | destructive |
| List bridge ports (membership, PVID, STP role) | `list_bridge_ports` | `interface/bridge/port` | read |
| List the bridge VLAN table (tagged/untagged ports per VLAN) | `list_bridge_vlans` | `interface/bridge/vlan` | read |
| Add/update/remove a bridge VLAN entry | `manage_bridge_vlan` | `interface/bridge/vlan` | destructive |
| List interface lists | `list_interface_lists` | `interface/list` | read |
| Add/remove an interface list | `manage_interface_list` | `interface/list` | destructive |
| Add/remove a member from an interface list | `manage_interface_list_member` | `interface/list/member` | destructive |
| List interface list members | `list_interface_list_members` | `interface/list/member` | read |
| List ARP table entries | `list_arp_entries` | `ip/arp` | read |
| List LLDP/CDP neighbors | `list_neighbors` | `ip/neighbor` | read |

## IP, DNS & Addressing
| Intent | Tool | REST path | Class |
|---|---|---|---|
| List IP addresses on interfaces | `list_ip_addresses` | `ip/address` | read |
| Add/remove an IP address on an interface | `manage_ip_address` | `ip/address` | destructive |
| List IPv6 addresses (static, link-local, SLAAC, DHCPv6) | `list_ipv6_addresses` | `ipv6/address` | read |
| Add/update/remove an IPv6 address (plain, EUI-64, or suffix from a DHCPv6-PD pool) | `manage_ipv6_address` | `ipv6/address` | destructive |
| List IPv6 neighbors (the IPv6 ARP table) | `list_ipv6_neighbors` | `ipv6/neighbor` | read |
| Get DNS resolver settings | `get_dns_settings` | `ip/dns` | read |
| Manage DNS resolver settings | `manage_dns_settings` | `ip/dns` | destructive |
| List static DNS entries | `list_dns_entries` | `ip/dns/static` | read |
| Add/remove a static DNS entry | `manage_dns_entry` | `ip/dns/static` | destructive |
| List IP service ports (ssh, api, www…) | `list_ip_services` | `ip/service` | read |
| Enable/disable/change port of an IP service | `manage_ip_service` | `ip/service` | destructive |
| List IP pools | `list_ip_pools` | `ip/pool` | read |
| Add/remove an IP pool | `manage_ip_pool` | `ip/pool` | destructive |

## DHCP
| Intent | Tool | REST path | Class |
|---|---|---|---|
| List DHCP server leases | `list_dhcp_leases` | `ip/dhcp-server/lease` | read |
| Add/remove/toggle a DHCP lease | `manage_dhcp_lease` | `ip/dhcp-server/lease` | destructive |
| List DHCP servers | `list_dhcp_servers` | `ip/dhcp-server` | read |
| Add/remove/toggle a DHCP server | `manage_dhcp_server` | `ip/dhcp-server` | destructive |
| List DHCP clients (WAN-side) | `list_dhcp_clients` | `ip/dhcp-client` | read |
| Add/remove/toggle a DHCP client | `manage_dhcp_client` | `ip/dhcp-client` | destructive |
| List DHCPv6 clients and delegated prefixes | `list_dhcpv6_clients` | `ipv6/dhcp-client` | read |

## Routing
| Intent | Tool | REST path | Class |
|---|---|---|---|
| List static routes (`family: ipv6` for IPv6) | `list_routes` | `ip/route`, `ipv6/route` | read |
| Add/remove a static route (`family: ipv6` for IPv6) | `manage_route` | `ip/route`, `ipv6/route` | destructive |
| List routing rules (policy routing) | `list_routing_rules` | `routing/rule` | read |
| Add/remove a routing rule | `manage_routing_rule` | `routing/rule` | destructive |
| List routing tables | `list_routing_tables` | `routing/table` | read |
| Add/remove a routing table | `manage_routing_table` | `routing/table` | destructive |
| List BGP peers | `list_bgp_peers` | `routing/bgp/session` | read |
| List OSPF neighbors | `list_ospf_neighbors` | `routing/ospf/neighbor` | read |

## VPN — WireGuard
| Intent | Tool | REST path | Class |
|---|---|---|---|
| List WireGuard interfaces | `list_wireguard_interfaces` | `interface/wireguard` | read |
| Add/remove a WireGuard interface | `manage_wireguard_interface` | `interface/wireguard` | destructive |
| List WireGuard peers | `list_wireguard_peers` | `interface/wireguard/peers` | read |
| Add/remove a WireGuard peer | `manage_wireguard_peer` | `interface/wireguard/peers` | destructive |

## VPN — OpenVPN
| Intent | Tool | REST path | Class |
|---|---|---|---|
| Get OpenVPN server settings | `get_ovpn_server` | `interface/ovpn-server/server` | read |
| Configure OpenVPN server | `manage_ovpn_server` | `interface/ovpn-server/server` | destructive |
| List OpenVPN clients | `list_ovpn_clients` | `interface/ovpn-client` | read |
| Add/remove an OpenVPN client | `manage_ovpn_client` | `interface/ovpn-client` | destructive |

## VPN — IPSec
| Intent | Tool | REST path | Class |
|---|---|---|---|
| List IPSec peers | `list_ipsec_peers` | `ip/ipsec/peer` | read |
| Add/remove an IPSec peer | `manage_ipsec_peer` | `ip/ipsec/peer` | destructive |
| List IPSec policies | `list_ipsec_policies` | `ip/ipsec/policy` | read |
| Add/remove an IPSec policy | `manage_ipsec_policy` | `ip/ipsec/policy` | destructive |

## VPN — PPP & PPPoE
| Intent | Tool | REST path | Class |
|---|---|---|---|
| List PPP profiles | `list_ppp_profiles` | `ppp/profile` | read |
| Add/remove/update a PPP profile | `manage_ppp_profile` | `ppp/profile` | destructive |
| List PPPoE clients | `list_pppoe_clients` | `interface/pppoe-client` | read |
| Add/remove a PPPoE client | `manage_pppoe_client` | `interface/pppoe-client` | destructive |

## Wireless (WiFi)
| Intent | Tool | REST path | Class |
|---|---|---|---|
| List WiFi interfaces | `list_wifi_interfaces` | `interface/wifi` | read |
| Enable/disable/update a WiFi interface | `manage_wifi_interface` | `interface/wifi` | destructive |
| List associated WiFi clients | `list_wifi_clients` | `interface/wifi` | read |

## Queues
| Intent | Tool | REST path | Class |
|---|---|---|---|
| List simple queues | `list_queues` | `queue/simple` | read |
| Add/remove/update a simple queue | `manage_queue` | `queue/simple` | destructive |

## Users & Access
| Intent | Tool | REST path | Class |
|---|---|---|---|
| List users | `list_users` | `user` | read |
| Add/remove/update a user | `manage_user` | `user` | destructive |
| List user groups | `list_user_groups` | `user/group` | read |
| Add/remove a user group | `manage_user_group` | `user/group` | destructive |

## Files, Scripts & Scheduler
| Intent | Tool | REST path | Class |
|---|---|---|---|
| List files on the router | `list_files` | `file` | read |
| Read a file's contents | `get_file_content` | `file` | read |
| Upload a file to the router | `upload_file` | `file` | destructive |
| Delete a file | `delete_file` | `file` | destructive |
| List scripts | `list_scripts` | `system/script` | read |
| Add/remove/update a script | `manage_script` | `system/script` | destructive |
| Run a script by name | `run_script` | `system/script` | destructive |
| List scheduled jobs | `list_scheduled_jobs` | `system/scheduler` | read |
| Add/remove/update a scheduled job | `manage_scheduled_job` | `system/scheduler` | destructive |

## Containers
| Intent | Tool | REST path | Class |
|---|---|---|---|
| List containers | `list_containers` | `container` | read |
| Add/remove/start/stop a container | `manage_container` | `container` | destructive |
| Get container registry/network config | `get_container_config` | `container/config` | read |
| Update container global config | `manage_container_config` | `container/config` | destructive |
| List container environment variables | `list_container_envs` | `container/envs` | read |
| Add/remove a container env var | `manage_container_env` | `container/envs` | destructive |
| List container volume mounts | `list_container_mounts` | `container/mounts` | read |
| Add/remove a container mount | `manage_container_mount` | `container/mounts` | destructive |

## Diagnostics
| Intent | Tool | REST path | Class |
|---|---|---|---|
| Ping a host from the router | `ping` | `tool/ping` | read |
| Traceroute to a host | `traceroute` | `tool/traceroute` | read |
| Run a traffic capture (torch) | `torch` | `tool/torch` | read |
| Run a RouterOS bandwidth test | `bandwidth_test` | `tool/bandwidth-test` | read |
| Fetch a URL from the router | `fetch_url` | `tool/fetch` | destructive |
| Read the system log | `get_log` | `log` | read |

## Change Management & Fleet
| Intent | Tool | REST path | Class |
|---|---|---|---|
| Preview a sequence of write operations | `plan_changes` | (orchestration) | write |
| Execute a previewed plan | `apply_plan` | (orchestration) | destructive |
| Roll back a previous change | `rollback_change` | (orchestration) | destructive |
| Recover a journal ID or audit past writes | `list_journal` | (local journal) | read |
| Run the same tool against multiple routers | `bulk_execute` | (orchestration) | destructive |
| Run the same read-only tool against multiple routers | `bulk_read` | (orchestration) | read |
| Check health of a router | `check_router_health` | `system/resource` | read |
| Discover configured routers, tags, and the default | `list_routers` | (local config) | read |
| Pick up edited `routers.yaml` / `identities.yaml` without a restart (also `SIGHUP`) | `reload_config` | (local config) | destructive |
| Create a config backup/snapshot (encrypt with `passwordSecret`, not a literal `password`) | `create_backup` | `system/backup/save` | destructive |
| Export running config | `export_config` | `system/export` | destructive |

## Logging
| Intent | Tool | REST path | Class |
|---|---|---|---|
| List log actions (output targets) | `list_log_actions` | `system/logging/action` | read |
| Add/remove/update a log action | `manage_log_action` | `system/logging/action` | destructive |
| List log rules (topic → action mappings) | `list_log_rules` | `system/logging` | read |
| Add/remove/update a log rule | `manage_log_rule` | `system/logging` | destructive |

## Certificates
| Intent | Tool | REST path | Class |
|---|---|---|---|
| List certificates | `list_certificates` | `certificate` | read |
| Import/remove a certificate | `manage_certificate` | `certificate` | destructive |

## Packages & Upgrade
| Intent | Tool | REST path | Class |
|---|---|---|---|
| List installed packages | `list_packages` | `system/package` | read |
| Enable/disable a package | `manage_package` | `system/package` | destructive |
| Get pending upgrade status | `get_upgrade_status` | `system/package/update` | read |
| Check for updates / install upgrade | `manage_upgrade` | `system/package/update` | destructive |

## Network Services & Monitoring
| Intent | Tool | REST path | Class |
|---|---|---|---|
| Get SNMP settings | `get_snmp_settings` | `snmp` | read |
| Get NTP client settings | `get_ntp_settings` | `system/ntp/client` | read |
| Configure NTP client | `manage_ntp_client` | `system/ntp/client` | destructive |
| List netwatch entries | `list_netwatch_entries` | `tool/netwatch` | read |
| Add/remove/update a netwatch entry | `manage_netwatch_entry` | `tool/netwatch` | destructive |

## VRRP
| Intent | Tool | REST path | Class |
|---|---|---|---|
| List VRRP instances | `list_vrrp_instances` | `interface/vrrp` | read |
| Add/remove/toggle a VRRP instance | `manage_vrrp_instance` | `interface/vrrp` | destructive |

## VLAN
| Intent | Tool | REST path | Class |
|---|---|---|---|
| Add/remove/enable/disable a VLAN interface | `manage_vlan` | `interface/vlan` | destructive |
| List which bridge ports carry a VLAN, tagged or untagged | `list_bridge_vlans` | `interface/bridge/vlan` | read |
| Put ports in a VLAN on a bridge (trunk = tagged, access = untagged) | `manage_bridge_vlan` | `interface/bridge/vlan` | destructive |
| Set an access port's PVID / frame types | `manage_bridge_port` (`update`) | `interface/bridge/port` | destructive |
| Turn bridge VLAN filtering on | `manage_bridge` (`update`, `vlanFiltering`) | `interface/bridge` | destructive |

Bridge VLAN filtering workflow — order matters, because enabling filtering is the
classic way to lock yourself out of a RouterOS router:
1. Create the bridge VLAN entries with `manage_bridge_vlan` (trunk ports tagged,
   access ports untagged). For every VLAN interface on the bridge (management VLAN
   included), list the bridge itself as `tagged`.
2. Set each access port's `pvid` (and `frameTypes`) with `manage_bridge_port` action
   `update`. A management address directly on the bridge is reached untagged only
   from ports whose PVID matches the bridge's.
3. Check the result with `list_bridge_vlans` and `list_bridge_ports`.
4. Enable `vlanFiltering` with `manage_bridge` action `update` **last**: dry-run it,
   read every entry in `warnings`, and keep another way in (a port outside the
   bridge, or MAC/serial console) before applying.

## SwOS
SwOS / SwOS Lite switches (`deviceType: "swos"`) have no RouterOS REST — they
speak the `.b` HTTP API. The `REST path` column shows the `.b` endpoint instead.
Check `list_routers` (`deviceType` column) before picking a tool: a RouterOS
tool aimed at a switch fails with `PLATFORM_MISMATCH`, and vice versa.

| Intent | Tool | .b endpoint | Class |
|---|---|---|---|
| List supported `.b` endpoints and fields | `list_swos_endpoints` | (schema) | read |
| Status overview: links, PoE, SFP, identity | `get_swos_status` | `link.b`, `sys.b`, `poe.b`, `sfp.b` | read |
| Read one endpoint decoded | `get_swos_endpoint` | any `.b` endpoint | read |
| Mutate one endpoint (whole-blob write) | `write_swos_blob` | any writable `.b` endpoint | destructive |
| Export the whole config as a YAML document | `get_swos_config` | `sys.b`, `link.b`, `fwd.b`, `lacp.b`, `vlan.b`, `snmp.b` | read |
| Apply a config document (VLAN table, ports, SNMP, system) | `apply_swos_config` | `vlan.b`, `fwd.b`, `link.b`, `lacp.b`, `snmp.b`, `sys.b` | destructive |
| Save the switch's backup.swb (writes a file on the server) | `save_swos_backup` | `backup.swb` | write |
| Restore a backup.swb (switch reboots) | `restore_swos_backup` | `backup.swb`, `reboot` | destructive |
| Upgrade firmware to the latest stable (switch reboots) | `upgrade_swos_firmware` | `pboot`, `upgrade`, `reboot` | destructive |
| Change the admin password (new one from a server secret) | `set_swos_password` | `!pwd.b` | destructive |

`write_swos_blob` defaults to `dryRun: true`, snapshots the pre-write blob, and
is undoable via `rollback_change`. A per-port field given one value applies it to
every port; per-port bitmasks take one number, not a list of flags. `!`-prefixed
endpoints (device-generated) and record lists (`vlan.b`, `host.b`, `acl.b`) are
not writable. Results carry a `compatibility` verdict: an unverified firmware is
a warning, not a block — read the dry-run diff before applying. A real `sys.b`
write that changes how the switch is reached (`ip`, `static_ip`, `addr_acq`,
`allow_from_*`) is refused without `includeManagement: true`; `static_ip` and
`addr_acq` are stored settings that do not move the live `ip` by themselves,
and `list_swos_endpoints` shows each field's notes.

For a whole switch, prefer `apply_swos_config` over many `write_swos_blob`
calls: start from `get_swos_config`, edit the document, dry-run it, and apply.
It grows the VLAN table before the per-port writes and shrinks it after them,
and refuses address/allow-from changes without `includeManagement: true` and
any plan that would cut a linked port off (its untagged VLAN moved or dropped,
a trunk losing tagged VLANs, the port disabled) without `acceptLockoutRisk:
true` — on the management port that is a lockout. A document that moves
`allow_from_vlan` and changes VLANs at once is refused: VLAN changes first, the
move second. Save a
backup with `save_swos_backup` before firmware or restore operations; both
reboot the switch.
