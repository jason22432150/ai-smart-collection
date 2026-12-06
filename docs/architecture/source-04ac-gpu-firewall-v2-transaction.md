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

## V2 lifecycle candidates (R14–R18)

CI #455 passed the previous apply candidate tests. Identity and quiescence
inspection are now separate read-only helpers shared with first-install
audit. Identity-only checks intentionally do not certify routes, firewall
manager state, or whether a live process owns a particular socket.

Restore, rollback and status candidate APIs use the shared transaction
lock and require explicit injected test dependencies. They accept only a
validated version 2 journal. Already-active restore verifies identity and
the exact table, but is not a full live service health check. Missing-table
restore requires an active journal, fresh identity and two first-install
preflights, an exclusive creation batch and exact post-apply snapshot.
Before mutation it durably marks recovery_required, so uncertain outcomes
are not automatically retried. Identity is checked again after restore.

Rollback requires a separate V2 confirmation, active journal, verified
identity, and an exact live table. Before deleting an existing table it
also requires the UID quiescence check and repeats identity/snapshot
verification. A previously absent table can be recorded as rolled back
without a delete. An ambiguous, prepared, failed or recovery-required
journal is not sufficient authority to delete a live table. Any unexpected
table after rollback is refused. The recovery marker is durable before
deletion and remains if the outcome cannot be verified. Status never
reports active for an invalid identity or uncertain journal; it does not
modify the journal or kernel rules. These are conservative policies;
operators must reconcile uncertain transactions rather than retry blindly.

The shared lock does not serialize unrelated root writers or service
starts. Identity and process scans are point-in-time observations, and
a race between the final snapshot and delete remains possible with
external nft writers. Quiesce management and proxy processes for future
production operation. No V2 CLI or service entry point is exposed.
Production activation and controlled migration remain pending. The actual
isolated kernel lifecycle is accepted only inside the disposable hosted
runner namespaces; it does not substitute for target-host validation.

## Real isolated lifecycle acceptance (R20–R23)

CI #461 exposed a test fixture mismatch: a V1 apply was seeded with the
V2 snapshot. R20 corrected the fixture, preserved the V1 integrity checks
and added evidence that V2 rejection leaves V1 state intact. CI #462
passed all eight jobs.

The new mandatory Ubuntu hosted-runner step creates two isolated network
namespaces with no default route, a loopback listener, and a private
mount namespace containing named passwd/group/NSS fixtures. It uses the
actual audit functions with real ip, nft, ss, getent and ps commands,
and the candidate controller with real nft in the isolated namespace.
The runner host manager and Docker daemon probes are intentionally
substituted with not-installed fixture results; this is not a full
production host audit. The fixture tests named-UID canonical output,
identity drift, a real UID process blocking rollback, actual rule drift,
missing-table restore, rollback and terminal journal retention. It also
injects a real table collision immediately before atomic commit and
checks that exclusive creation preserves the existing table. A simulated
post-commit inspection failure must retain recovery_required while
leaving the real table intact. Foreign-table and host ruleset, default
route and identity-file comparisons are mandatory. Only the isolated
fixture is explicitly cleaned up.

CI #469 passed all eight required jobs, including this real isolated
kernel lifecycle. The test adapter is not a production CLI and does not
authorize V2 deployment. External manager integration, actual target host
audit, full service start ordering, controlled migration and operator
recovery remain separate gates.

## Production deployment gate review (R25–R27)

CI #466 passed all eight jobs. Its GPU firewall job ran the mandatory
SOURCE-04AC-009 isolated V2 lifecycle step; the logs show real Linux
kernel Apply, Restore, Rollback, UID identity drift, a live UID process
blocking rollback, table drift refusal, atomic table collision preservation,
and uncertain post-commit inspection recovery all passed. The job also
verified that the runner's host nftables ruleset, default routes, and
passwd/group/NSS fixture files were unchanged.

A deployment-entry review confirms the installed systemd restore unit
still invokes only the legacy V1 `--restore` CLI. The proxy unit requires
that restore oneshot to complete before startup. The offline bundle remains
`activation:false`; the privileged disabled installer publishes files
and units only, without calling systemctl, daemon-reload, enable, or start.
The V2 transaction APIs are not accepted by the production CLI, and the
policy CLI only renders a V2 candidate. A dedicated CI test now checks that
V2 Apply/Restore/Rollback/Status/Activate flags are rejected, no transaction
state is created, service ordering stays V1-only, and staging/install cannot
activate V2.

This is an explicit deployment hold, not an assertion that the V2 APIs are
a security boundary against arbitrary root code. The V2 candidate functions
remain exported for injected CI tests in the transaction module copied by
the offline bundle. Root can execute arbitrary code; the protection here is
that no V2 production CLI, service command, or installer activation path is
wired. If a stronger module-level separation is required before production,
move V2 candidate implementation into a CI-only module that is not shipped.
Do not activate V2 until target-host manager visibility, service lifecycle,
controlled V1-to-V2 migration, operator approval, and recovery procedures
are implemented and independently accepted.

## CI-only V2 controller separation (R28)

The real V2 controller now lives exclusively in the test support module
under `tests/`, while the installed transaction module retains V1-only
entry points. The CI-only adapter reuses the same V1 file, lock, nft snapshot
and policy-staging primitives through an environment-gated test interface.
The production deployment test verifies that V2 candidate methods,
constants and V2 snapshot validation are absent from the production module,
and that the offline installer/bundle never references the test adapter.
This is code-path separation, not a defense against arbitrary root code.

CI #469 is the last accepted validation of the pre-separation revision.
R28 requires a new CI run before this refactor can be considered verified.

## Remaining implementation and acceptance

- Keep the CI-only V2 controller and production V1 controller separated; validate the refactor with the next complete CI run.
- Explicit first-install approval and controlled V1 migration, not automatic.
- Verify candidate restore/status/rollback, identity revalidation and crash/recovery behavior against real Linux fixtures; production orchestration must enforce proxy quiescence.
- Complete target-host manager visibility, actual host audit and old-journal regression before production activation.
- Separate SOURCE-04AC-010 service startup and boot lifecycle integration.

This slice deliberately leaves the V2 transaction unavailable. Do not use
the V2 renderer output on the production GPU host. No user host audit has
been run and no production activation or merge is authorized. iOS paused.
