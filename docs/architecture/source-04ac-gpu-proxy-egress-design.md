# SOURCE-04AC-006-R01 — GPU proxy scoped egress design

Status: design research only; no runtime implementation or production approval. Depends on SOURCE-04AC-004/005 (stacked PRs #203/#204). Baseline: 452d8fe067ca62dc3c8beaf690844ac7141d6f95, CI #440. iOS remains paused.

## Objective and boundaries

Limit locally generated IP traffic attributable to the dedicated source-ai-gpu socket UID. Preserve the proxy's authenticated inbound TLS response path and its sole application upstream, HTTP over IPv4 loopback at the reviewed dedicated port. Do not impose a host-wide OUTPUT drop policy. Do not change the source-fetch worker's existing isolated egress implementation, Docker forwarding, host SSH, package updates, other GPU consumers, or the model server's own outbound policy. Existing private bind, mTLS, certificate pin and request validation remain mandatory. No actual host addresses, interface, ports or UID are assumed here.

## Candidate rules (not deployable commands)

Use a separate output base chain within the managed inet source_ai_gpu table, with priority -10 (after conntrack, before conventional filter priority 0) and policy accept for unrelated traffic. A dispatch match on numeric meta skuid selects only the dedicated proxy UID. Within its regular chain:

1. Allow IPv4 TCP original-direction new/established traffic to exactly 127.0.0.1, the approved upstream port, and loopback output interface.
2. Allow established TCP reply-direction traffic only for the reviewed inbound TLS flow: original source is the observed authorized worker IPv4, original destination is the GPU private bind IPv4, original destination port is the dedicated TLS port; current packet source/destination, source port and output interface must also correspond to the reviewed reverse path. Require verified direct/non-translated flow in the initial profile; other NAT or routing cases are not silently accepted.
3. Drop all other matching UID IPv4/IPv6 traffic, including DNS, UDP, unrelated local TCP, unrelated established connections and outbound connections using the TLS source port. Do not use an unrestricted established/related accept. Neither generic loopback access nor a source port alone establishes authorization.
4. Other socket UIDs are not selected. Preserve unrelated base chains, and recognize that an accept in this chain cannot override another base chain's drop.

The exact nft syntax, conntrack state of SYN-ACK and subsequent packets, stateless snapshot representation, and output behavior must be tested on supported Ubuntu before implementation acceptance. Kernel-generated packets without a matching socket owner are outside the UID claim. nft meta skuid matches socket ownership, not an arbitrary process's effective UID or all possible delegated network activity. This is defense in depth, not a complete process isolation or data-loss-prevention boundary. AF_UNIX, passed sockets, local helper services, and the upstream model process may offer indirect paths; do not claim those are covered. Evaluate removing AF_UNIX from the proxy's allowed families only after testing Node/systemd requirements, separately from this design. Do not use broad IPAddressDeny as a port-aware substitute.

## Identity and compatibility

Resolve the dedicated static system account via trusted getent/NSS at review time; verify UID is numeric, nonzero, unique to the expected account, not shared, and matches the actual service identity and group/account constraints. Pin numeric UID into a newly reviewed policy/config digest rather than a mutable username lookup at restore. Refuse missing, changed, ambiguous or reused UID; do not silently re-render or auto-approve. Audit other local services running as that UID; reassess any identity change. The current installer creates this account before production activation; preserve its disabled-install boundary. UID rules do not control container forwarding or a separate UID's socket.

The current version-1 journal validates the digest against the existing ingress-only renderer and expected snapshot. Adding output rules must not change v1 rendering or interpretation. A later implementation should use an explicit versioned config/policy/journal path, with separate approval of the exact combined ingress+egress snapshot. Do not infer a new UID or silently upgrade a v1 active transaction. Preserve old status/restore/rollback semantics and explicitly test old journals. Require an operator-approved migration plan before introducing any replacement transaction; no flush, overwrite of foreign tables, automatic enablement, or unapproved deletion. Serialize cooperating transaction operations and fail closed on ambiguous state; separate privileged writers remain an operational risk.

## Audit, boot and lifecycle gates

Extend read-only audit only in subsequent implementation: verify account/UID, loopback upstream, interface and return route, existing output chains, conntrack exceptions (notrack, zones, NAT and routing), firewall managers, Docker/NAT conflict and relevant Unix-socket delegation. Unknown or conflicting conditions block automated activation; no generic host policy changes. Revalidate pinned UID at every restore, including already-active fast paths. Proxy startup must not treat an ingress-only journal as egress-protected. Review service dependency and failure behavior for missing, drifted, rolled-back or stale state, including RemainAfterExit behavior and live rule removal. Disable/stop and rollback do not automatically prove continued egress enforcement. Production rollout requires independently reviewed enforcement/startup order, operator recovery and existing service compatibility. No systemd service is enabled by this design.

## Proposed staged acceptance (not yet executed)

- SOURCE-04AC-007-R01 (proposed): pure version-aware renderer, input validation, explicit UID and snapshot contract; preserve v1 bytes. No nft invocation or host changes. Unit test malformed/missing/zero/out-of-range UID, unsafe inputs, deterministic output, original/reply separation and lack of broad accepts.
- SOURCE-04AC-008-R01 (proposed): isolated real nftables behavior in disposable GitHub-hosted Ubuntu network namespaces. Establish positive reachability for all test endpoints before filtering. Exercise actual unprivileged UID (no capabilities), approved mTLS request and response, exact local upstream, unrelated loopback ports, remote TCP, wrong source/destination/interface/port, UDP/DNS, IPv6, pre-existing unauthorized established connections, source-port tricks, unrelated UID traffic, and pre/post table snapshots. Verify no default routes or host rules touched. Use bounded timeouts, dedicated fixtures and mandatory success marker. Test both no-socket kernel behavior and explicit coverage limits without claiming universal isolation.
- SOURCE-04AC-009-R01 (proposed): audit and versioned transaction compatibility; apply/check/restore/rollback, journal pinning, identity drift, failed migration, foreign table preservation, crash/locking behavior and exact old v1 regression.
- SOURCE-04AC-010-R01 (proposed): optional disabled-install and native systemd integration, failed-restore blocking proxy startup, boot dependency review, active-state drift behavior and explicit rollback/recovery tests. No production changes.
- Host-specific validation and activation require explicit operator approval after these steps; no production acceptance from design-only CI.

These proposed IDs are a subdivision of the existing SOURCE-04AC track, not evidence that any implementation has started. Review them against subsequent repository changes before use.

## References checked 2026-12-06

- nftables wiki, Quick reference (meta skuid): https://wiki.nftables.org/wiki-nftables/index.php/Quick_reference-nftables_in_10_minutes
- nftables wiki, Matching conntrack metadata: https://wiki.nftables.org/wiki-nftables/index.php/Matching_connection_tracking_stateful_metainformation
- nftables wiki, Data types (ct_dir and uid): https://wiki.nftables.org/wiki-nftables/index.php/Data_types
- Debian trixie nft(8) reference (meta and conntrack expressions): https://manpages.debian.org/trixie/nftables/nft.8.en.html

## Current acceptance

Design and test plan documented. No renderer, journal, unit, workflow, or deployment configuration changed. CI for this documentation commit is a regression check, not evidence of the proposed egress implementation.
