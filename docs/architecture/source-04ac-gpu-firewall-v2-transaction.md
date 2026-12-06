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

## Versioned journal and snapshot slice (R04–R06)

The pure `validateJournal(state, expectedVersion)` helper requires explicit
version 2 selection and validates the exact V2 configuration, numeric UID,
policy SHA-256, journal lifecycle state, and (when present) the SHA-256 of
the expected stateless table. Active journals require both digests. The
V2 snapshot contract reflects the actual Ubuntu nftables representation
observed in CI #444, including canonical conntrack state order and chain
priority. The isolated egress acceptance now compares the actual kernel
table to this contract. A different nftables representation is not silently
accepted; investigate compatibility before activation.

The V1 renderer and snapshot digests remain unchanged. Historical CI
digests are pinned by regression tests. The existing V1 controller
explicitly rejects V2 configs and V2 journals before invoking nft, rather
than applying ingress-only policy under a V2 claim. No production V2
apply/restore/rollback command is exposed, and no automatic journal
migration is performed. The V2 validation helper is not authorization
or proof of the live account identity.

The versioned journal and snapshot checks passed CI #449. Future integration must
revalidate the identity, coordinate transaction writers and compare live
snapshots before any V2 mutation. UID display and canonical nft output
must also be tested with a real named service account.

## Cooperative transaction lock (R08/R09)

All public controller entry points (apply, restore, rollback, status) now
acquire the same atomic directory lock at
`/run/source-ai-gpu-firewall.lock` on Linux. It is deliberately independent
of the selected journal directory. The trusted root-owned /run parent must
be canonical and non-writable by group/others. The lock is mode 0700 and
released only by the acquiring process after checking directory identity
(device and inode) and ownership. Existing paths are never repaired or
recursively deleted. Contention returns `gpu_firewall_transaction_busy`
before journal or nft access. Status does not modify the journal or
firewall, but now briefly creates the same runtime lock for a consistent
cooperative read. It refuses a busy/stale lock rather than reporting active.

A normal exception releases the acquired lock. A killed process, host
service timeout, or crash may leave the lock behind until operator recovery
or reboot clears the volatile /run filesystem. Do not automatically remove
a lock based on PID, time or age. Before manually recovering, stop/quiesce
all cooperating callers (including the boot restore service and proxy),
verify that no controller or child nft operation is still running, inspect
the root-only journal and dedicated nft table independently, and reconcile
any incomplete transaction. Only an authorized operator may remove a
verified empty stale directory; unexpected files, symlinks, or identity
changes require investigation. A reboot is not a substitute for reviewing
any persistent journal. A release failure may occur after a transaction
has already changed the kernel or journal, so inspect state before retrying.

This is host-runtime cooperative serialization, not a kernel-wide firewall
lock: older controller binaries, independent privileged nft writers, other
mount namespaces with distinct /run and external firewall managers can
bypass it. Use the same installed controller version and shared /run; do
not run parallel management tooling. No lock protects against an
independent root actor. Unit tests cover actual competing child processes
using different journal paths, SIGKILL, normal errors, and unexpected lock
paths. Real native systemd and isolated nft regression tests remain
mandatory. The V2 mutation entry points remain unavailable.

## V2 atomic apply candidate (R11/R12)

The lock regression passed CI #452. The V2 first-install transaction core
is now available only via an explicitly injected test API, with no production
CLI entry point or default real nft command. A separate V2 confirmation and
exact reviewed renderer digest are required. The candidate refuses every
existing journal, including terminal V1/V2 records; migration is not implicit.
It requires a matching V2 audit report and repeats the preflight immediately
before publication of the prepared journal. The staged batch adds an
exclusive table creation command before the reviewed policy; actual kernel
exclusive-create semantics and the batch format still need isolated tests.
The reviewed policy digest covers the renderer output; the fixed exclusive
creation prefix is part of this transaction implementation, not user input.

The candidate writes a durable prepared record before the single mutation
attempt and verifies the exact expected snapshot before declaring active.
Uncertain command/snapshot outcomes and mismatches require recovery.
If active journal publication fails, it attempts to record recovery_required;
it does not automatically delete a potentially changed table. If persistent
storage fails entirely the prepared or last durable journal may remain,
and the operator must reconcile it with the actual table. The test-only
dependency injection is not a privilege/security boundary against arbitrary
code already running as root. No production command or service uses it.

The latest acceptance still requires actual Linux exclusive-create and
named-account checks, identity revalidation for active restore, versioned
status and rollback, and operator-approved migration. No production
activation is authorized.

## Remaining implementation and acceptance

- Validate V2 candidate atomic batch in real Linux, including exclusive-create collision and named-account kernel output; keep production CLI unavailable until all gates pass.
- Explicit first-install approval and controlled V1 migration, not automatic.
- Extend the shared lock to V2 restore, status and rollback; verify crash/recovery journal behavior and drift refusal after mutation.
- Restore/status/rollback identity checks, including already-active restore.
- Real Ubuntu isolated V2 apply/restore/rollback and old journal regression.
- Separate SOURCE-04AC-010 service startup and boot lifecycle integration.

This slice deliberately leaves the V2 transaction unavailable. Do not use
the V2 renderer output on the production GPU host. No user host audit has
been run and no production activation or merge is authorized. iOS paused.
