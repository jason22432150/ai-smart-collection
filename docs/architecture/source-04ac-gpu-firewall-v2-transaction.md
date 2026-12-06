# SOURCE-04AC-009 — V2 transaction integration (in progress)

## Read-only audit slice (R01/R02)

The existing V1 audit and transaction remain unchanged in behavior. The new
explicit `auditV2(config)` / `--audit-v2` entry point accepts only version 2
and a canonical numeric proxy UID. It validates the V2 candidate using the
pure renderer. The V1 audit still checks the bind interface, listeners,
firewall managers and Docker published-port conflicts.

The V2 first-install audit additionally verifies the installed
`source-ai-gpu` identity against name and numeric NSS lookups and enumerated
passwd/group records, pinned UID, private primary group, expected non-login
shell and home path. It rejects visible processes with matching real,
effective, saved or filesystem UID, so the proxy must be stopped before this
first-install review. It checks the direct return route with the pinned UID
and source address. Any existing IP, bridge or netdev firewall rule or
non-accept base-chain policy is conservatively flagged for integration
review; the legacy iptables backend also needs review. This conservative
profile may require additional operator review on Docker/WireGuard hosts.
A review finding is not an authorization to apply.

The CLI does not create accounts, edit firewall rules, start services or
write a journal. Its report always has `applyAllowed:false`. Missing or
unparseable inspection results are not accepted as clean evidence.
NSS enumeration and ps are point-in-time, visible-namespace evidence only;
they cannot prove uniqueness in non-enumerable remote identity stores, detect
all socket delegation, or guarantee the identity remains unchanged. The
service unit's actual configured identity, complete NSS provenance, other
supplementary groups, routing/NAT/conntrack interaction and Unix socket
delegation still require operator review. The process-idle gate is not yet
an active-restore gate.

## Remaining implementation and acceptance

- Versioned journal/digest and exact stateless V2 snapshot, with V1 unchanged.
- Explicit first-install approval and controlled V1 migration, not automatic.
- Cooperative transaction serialization, crash/recovery behavior and drift refusal.
- Restore/status/rollback identity checks, including already-active restore.
- Real Ubuntu isolated V2 apply/restore/rollback and old journal regression.
- Separate SOURCE-04AC-010 service startup and boot lifecycle integration.

This slice deliberately leaves the V2 transaction unavailable. Do not use
the V2 renderer output on the production GPU host. No user host audit has
been run and no production activation or merge is authorized. iOS paused.
