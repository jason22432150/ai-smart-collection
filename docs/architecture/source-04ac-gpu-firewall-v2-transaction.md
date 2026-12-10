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

This is an explicit deployment hold, not an assertion that test-only APIs
are a security boundary against arbitrary root code. R28 moved the V2
controller and V2 journal validator into
`tests/source-ai-gpu-firewall-v2-transaction.support.cjs`. The production
transaction module no longer contains or exports V2 lifecycle methods.
Shared V1 primitives are exposed to the test adapter only when CI explicitly
sets `SOURCE_AI_GPU_TEST_SUPPORT=1`. This reduces accidental activation
surface but is not a defense against arbitrary root code. No V2 production
CLI, service command, or installer activation path is wired.
Do not activate V2 until target-host manager visibility, controlled
V1-to-V2 migration, operator approval, production proxy-quiescence
orchestration, and recovery procedures are implemented and independently
accepted.

## CI-only V2 controller separation (R28)

The real V2 controller now lives exclusively in the test support module
under `tests/`, while the installed transaction module retains V1-only
entry points. The CI-only adapter reuses the same V1 file, lock, nft snapshot
and policy-staging primitives through an environment-gated test interface.
The production deployment test verifies that V2 candidate methods,
constants and V2 snapshot validation are absent from the production module,
and that the offline installer/bundle never references the test adapter.
This is code-path separation, not a defense against arbitrary root code.

R29 updated the egress acceptance harness to load the V2 snapshot helper
from the test-only module. CI #471 passed all eight jobs against R29 commit
`0586fcb16d0659b8e5dad1784cd56a64f8a2727f`. CI #470 had exposed that stale
harness import; its V2 egress step was skipped and that run is not accepted.

## Proxy/restore dependency lifecycle acceptance (SOURCE-04AC-010 R01/R02)

The native Ubuntu 24.04 systemd acceptance now exercises the actual proxy
service and restore dependency together, not just the two unit files in
isolation:

- With no journal, `ConditionPathExists` skips the restore oneshot and the
  existing proxy can still start.
- With an approved V1 journal and missing table, starting the proxy pulls in
  the required restore unit. The test compares systemd monotonic activation
  timestamps, verifies the table before proxy availability, and sends live
  mTLS requests across an isolated veth.
- With deliberate table drift, the restore command refuses the existing
  table, the proxy remains stopped with no listener, and a before/after
  nftables snapshot proves the drift was not changed automatically.
- The test-only namespace, credentials, drop-ins, state and listeners are
  removed with the disposable GitHub-hosted Ubuntu VM. No physical GPU host
  or host firewall is modified.

CI #472 exposed a fixture protocol mismatch: the isolated upstream initially
served raw TCP rather than the HTTP JSON API expected by the proxy. R02
replaced it with a matching HTTP fixture and added a direct endpoint preflight.
CI #473 passed all eight jobs against
`3d7c7536c557ea6ab8bb34bc9c0f7fa7e961c6b0`, including the new
SOURCE-04AC-010 acceptance. The systemd integration is verified in the
disposable VM; it does not authorize target-host activation.

## Remaining implementation and acceptance

- Define an explicit first-install approval and controlled V1-to-V2 migration; never migrate or replace a terminal/old journal automatically.
- Design and approve production orchestration that serializes service transitions, stops the proxy, verifies process/socket quiescence, performs the V2 transaction, and starts the proxy only after a verified restore. The test-only UID scan is point-in-time evidence and cannot prevent concurrent service starts or unrelated root writers.
- Complete target-host firewall-manager visibility, actual read-only host audit, old-journal regression and llama.cpp connectivity validation before production activation.
- Define operator recovery procedures for prepared, failed, recovery_required, drifted and uncertain transaction states.

This slice deliberately leaves the V2 transaction unavailable. Do not use
the V2 renderer output on the production GPU host. No user host audit has
been run and no production activation or merge is authorized. iOS paused.


## SOURCE-04AC-011-R01 — Service-aware maintenance lock

The previous transaction directory lock serialized cooperating firewall
controller calls, but did not coordinate with the long-running proxy process.
R01 adds a second, kernel-managed advisory lock at
`/run/source-ai-gpu/maintenance.lock`:

- The transaction controller's root-only `--prepare-lock` operation
  validates the dedicated NSS account/group by name, numeric ID and
  enumeration, rejects supplementary groups, and creates the runtime
  directory as `root:source-ai-gpu 0750` with a lock file
  `root:source-ai-gpu 0640`. Existing unsafe paths are rejected, never
  repaired or replaced.
- The proxy unit prepares the runtime path in a root-only `ExecStartPre`,
  then starts Node through `flock --shared --nonblock --no-fork`. The
  shared lock remains held for the lifetime of the proxy process. A
  conflicting start exits with status 75 and systemd does not enter an
  automatic restart loop for that intentional contention.
- The installed V1 transaction CLI now takes an exclusive lock for
  apply/restore/rollback and a shared lock for read-only status. The
  restore oneshot therefore cannot mutate firewall state while the proxy
  holds its shared lease. The existing atomic directory lock remains in
  place for journal/controller serialization and stale-lock recovery.
- Kernel file-lock ownership is released when the process exits, including
  an unexpected process termination. This does not make the advisory lock
  a kernel-wide firewall lock: arbitrary root nft writers and older
  binaries can still bypass it.

CI checks the helper's identity and path validation, actual shared vs.
exclusive flock behavior, the native Ubuntu systemd proxy's live lock lease,
read-only status while the proxy is active, refusal of V1 rollback while the
proxy is active, and exclusive-lock availability after the proxy stops.
This is an isolated CI acceptance only; no target GPU host is changed.

R01 is a prerequisite, not the complete maintenance orchestrator. The next
slice must stop the proxy, repeatedly attempt a nonblocking exclusive lock
to close the stop/start race, verify MainPID/process/socket quiescence while
holding that lock, and only then implement operator-approved V1-to-V2
migration. It must also verify restore-oneshot behavior after terminal
journal transitions before any production activation. V2 remains test-only,
and no production migration or activation is authorized.


### Restore Unit process-budget correction (SOURCE-04AC-011-R07)

The native restore service is deliberately constrained by
`TasksMax=16` and `MemoryMax=128M`. Running the transaction CLI as a Node
parent which spawned `flock`, which then forked a second Node process,
exhausted the constrained task budget during the audit's UFW/Docker probes:
the Go-based Docker CLI could not create a pthread, and UFW could not
determine the iptables version. The preflight correctly failed closed.

R07 removes that nested process tree for the systemd restore path. The
restore unit now prepares the lock as root, then starts the transaction
controller directly through `flock --exclusive --nonblock --no-fork` with
`SOURCE_AI_GPU_MAINTENANCE_LOCK_HELD=1`. The flock process is replaced by
Node, so the same Node PID performs the restore while retaining the kernel
lock. The controller still verifies the internal entry mode; ordinary CLI
operations continue to use the parent-process-verified flock wrapper.
The original task and memory limits are unchanged. This is not a relaxation
of the firewall audit or systemd sandbox.


## SOURCE-04AC-011-R01 acceptance closeout

CI #482 passed all eight required jobs against implementation commit
`39fe0a63d4a648b251fa2a810c95f2ec0c99b6eb` (Run ID
`47673490434`, Attempt 1). The native Ubuntu systemd job verified the
maintenance-lock unit tests, proxy shared lease, concurrent read-only status,
V1 rollback refusal while the proxy is active, exclusive-lock release after
proxy stop, restore-before-proxy ordering, live mTLS, and fail-closed table
drift behavior. The isolated nftables ingress, V2 deployment gate, Docker
build, PostgreSQL E2E, web build, TypeScript/Expo, and AUTH integration jobs
also passed.

This acceptance applies to the CI commit and disposable runner only. PR #209
remains open and unmerged; no target GPU host was audited, migrated, or
activated. The next implementation slice is the maintenance quiescence
orchestrator; V2 remains test-only.

## SOURCE-04AC-011-R24 — CI candidate acceptance and remaining gates

CI [#502](https://github.com/jason22432150/ai-smart-collection/actions/runs/47797743686)
passed all eight jobs against R23 commit
`5c2714ea963cc794ed40e8d4e0cc118fe4a1aab6`. Run attempt metadata was
not available in the queried response. The evidence covers the hosted
Ubuntu systemd lifecycle and isolated nftables jobs, alongside all six
other regression jobs. It is not a target-host audit or deployment approval.

The CI-only maintenance coordinator stops both services through its test
adapter, retries only actual flock contention with a bounded budget,
and checks both systemd units before and after NSS identity, visible UID
process and local TLS TCP socket inspection. The restore unit must be
inactive/dead with Result=success, zero PIDs and no queued job. Even
active/exited is rejected until explicitly stopped. All TCP states,
including TIME-WAIT, are conservatively blockers. Native tests cover
restart refusal with exit 75, no automatic restart, successful restart
after release, restore drift refusal, and exact three-attempt contention
success/exhaustion. These are candidate inspection tests only.

Security review: inspectUnderExclusiveLease closes its descriptor before
returning verified. That result is NOT a lease or permission to mutate;
a later operation would have a check/use race. Production orchestration
must retain the same verified lock across final preflight, transaction
directory lock acquisition, durable journal transition, nft mutation and
post-verification, without nested reacquisition or an unlocked handoff.
Both lock ordering and crash/recovery paths need isolated acceptance.
The test adapter does not independently validate all lock-path ownership
and inode invariants; production must reuse trusted path validation.
The proxy snapshot currently does not reject nonempty stderr (unlike the
restore snapshot); harmonize fail-closed command validation before
production use. Repeated snapshots are not atomic. A reset-failed action
can erase evidence of prior restore failure; a clean unit state must not
substitute for independent journal/table reconciliation. NSS and socket
visibility are namespace limited, and external privileged writers or
noncooperating binaries can bypass advisory locks.

Candidate acceptance is complete through R23 within its tested scope;
production coordinator integration and V2 mutation remain blocked.
Next: harden inspection diagnostics, design continuous lease ownership,
explicit migration approval, journal recovery and target-host review.
No production host changes, V2 activation, merge or iOS development.

## SOURCE-04AC-011-R34 — Lease replacement regression evidence

CI [#513](https://github.com/jason22432150/ai-smart-collection/actions/runs/47847611712)
(Run ID 47847611712, Attempt 1) completed successfully with all eight jobs
on PR #209 head `ab3fd419c7d04d4318ad1693b768e81bf566de1b`.
R34 adds Linux non-root fault-injection cases for lock-file replacement
before apply and after apply, restore, or rollback. The tests assert no
mutation before apply, preservation of recovery_required after uncertain
mutation, read-only status, refusal of blind restore/rollback, and release
of the transaction directory lock. These are fixture-based transaction
regressions, not proof against arbitrary privileged writers or a target-host
acceptance. The overall CI result does not independently establish that a
platform-conditional test executed; verify its log before claiming that.

Next gate: independently reconcile V1/V2 journal and actual table state,
then define explicit operator-approved migration and recovery procedures.
V2 remains test-only; no production CLI, service activation, host changes,
merge or iOS development is authorized by this evidence.


## SOURCE-04AC-011-R38 — Migration and recovery design gates

**Design only; not an executable production runbook.** R37 CI #516
(Run ID 47871161675) passed all eight jobs at
`a80c0d470eb0207e14cd9d12663ad55df216f700`. The cross-version test
checks matched, incompatible and absent tables without mutation and
rejects incompatible journal versions. This does not implement migration.

### Admission and approval

- Require an active, validated V1 journal and an exact live V1 table,
  including an independently recomputed expected snapshot digest and
  equality with the recorded digest. A missing table, terminal journal,
  unknown version or inspection failure is not a migration source.
- Bind a fresh, explicit operator approval to the host identity, installed
  controller/unit versions, source journal bytes and digest, source table
  digest, exact V2 config (including pinned UID), target policy and snapshot
  digests, reviewed migration batch digest, maintenance window and unique
  operation ID. Recheck all bindings under the locks; reject stale or
  reused approvals. Approval format and replay prevention remain to be
  implemented and reviewed.
- Require a target-host review of routing, firewall managers, Docker,
  NSS, proxy listeners and llama.cpp connectivity, with an independent
  recovery access path. An existing managed V1 table needs a dedicated
  migration audit, not a bypass of the first-install collision checks.
- Preserve root-only durable evidence of the source journal, exact
  reviewed policies and observed table, service state, approval and
  operation ID before mutation. Verify backup readability and digests;
  do not include credentials or private keys in the evidence.

### Proposed transaction contract

1. Prevent service starts through a separately verified persistent
   maintenance interlock, including across reboot. Stop both units,
   inspect their terminal state and process/socket quiescence. Merely
   disabling units is insufficient; the existing no-journal condition
   can skip restore. The interlock must block startup even if the journal
   is missing, corrupt or incompatible. This interlock does not exist yet.
2. Acquire the verified exclusive maintenance lease, then the transaction
   directory lock, in that order. Retain the same lease and validate
   path/inode identity through preflight, mutation and durable publication.
   Repeat identity, quiescence, journal and live snapshot checks under
   both locks. No unlocked handoff or nested reacquisition.
3. Durably publish a separate migration intent/recovery record with source
   and target digests and the operation ID, without removing the current
   journal. Use a bounded, validated schema and atomic file replacement
   with file and directory fsync. A failed or uncertain write stops the
   operation. Neither old nor new service/controller may bypass this
   record; the required production gate is not implemented yet.
4. The proposed migration must replace only the dedicated table in one
   atomic nft transaction, never a separate delete followed by create.
   Validate the exact batch and expected snapshots with real isolated
   nftables tests first. Do not flush unrelated tables or permit a
   permissive intermediate state. Recheck source ownership immediately
   before mutation. Advisory locks cannot exclude unrelated root writers;
   external writers must be quiesced and reviewed.
5. Verify the exact target table and identity, then durably publish a
   validated V2 active journal, preserving the V1 evidence. Kernel and
   filesystem commits are not atomic together: an interruption at any
   boundary leaves the interlock in force and requires reconciliation.
   Never infer completion from a successful nft exit code alone.
6. Revalidate the journal, target table and intent, and durably record
   completion before releasing locks. Service restart requires a separate
   approved, V2-aware restore/start gate and a verified handoff to the
   proxy shared lease. Check live mTLS and upstream health before declaring
   availability. Failed health checks retain the maintenance hold.
   The installed V1 restore unit cannot perform this handoff.

### Recovery decision table (read-only classification first)

| Durable evidence | Observed dedicated table | Required disposition |
| --- | --- | --- |
| Valid active V1 journal, no pending intent | Exact V1 | Eligible for fresh migration review only |
| Valid active V2 journal, no pending intent | Exact V2 | Eligible for future V2 health/start review only |
| Pending intent or uncertain commit | Exact V1 or exact V2 | Keep both services blocked; reconcile approval, backup and digests; require explicit recovery decision |
| Prepared, failed or recovery_required journal | Any | Preserve evidence; no automatic restore, rollback or retry |
| Active journal | Absent or mismatched | Block migration/start; independently review missing state or drift |
| Terminal rolled_back journal | Absent | Retain terminal evidence; fresh installation requires separate approval |
| Terminal journal | Present | Block; unexpected table requires investigation |
| No journal | Absent or present | Not a migration source; present table is unmanaged |
| Invalid/unknown journal, unsafe path, unreadable table or lost lease | Any/unknown | Block and preserve; never equate inspection failure with absence |

Use the raw validated journal state together with the live snapshot and
migration intent: the legacy V1 status can report missing or drift even
for an uncertain journal. A status label alone is not recovery authority.
A V1/V2 mismatch must not be fixed by relabeling the journal. Never remove
the journal to let ConditionPathExists skip restore, replay a backup over
an unverified live table, blindly delete a table, reset failure evidence
before capture, or automatically remove a stale transaction directory.
A reboot may release volatile locks but does not resolve persistent intent.

### Required future acceptance

- Test a persistent service interlock against start, dependency start,
  reboot and older-controller paths, including absent/corrupt journals.
- Test wrong host, stale/replayed approval, modified source/target digests,
  unsafe backups, incompatible versions and changed identity/route.
- Inject interruption before/after intent fsync, nft commit, journal
  rename/directory fsync and completion publication; independently
  classify exact V1, exact V2, absent, foreign and unreadable tables.
- Verify atomic replacement in a disposable Linux network namespace,
  unchanged unrelated tables, continuous lease and lock ordering,
  contention/replacement, no blind mutation and explicit recovery.
- Verify V2-aware restore/start ordering, failure containment and live
  mTLS/upstream acceptance; repeat target-host review before requesting
  production authorization.

All of these are future implementation/acceptance gates. No migration
CLI, new journal schema, service interlock, activation, merge, target-host
operation or iOS development is authorized by this design document.


## SOURCE-04AC-011-R41 — Isolated hold/clear publication and interruption evidence

R40 CI #519 (Run ID 47883187661, Attempt 1) passed all eight jobs on
f1690f09e1bb3489c8f2a16e93c07a56624922a7. R41 is a **test-only fixture**
building on R39/R40; it is not a deployed persistent service interlock.

- A private fixture directory requires a single exact predecessor record with
  owner-only permissions. The writer creates an exclusive migration-intent
  marker, synchronizes the marker and directory, then creates and synchronizes
  a temporary hold/clear record, atomically renames it and synchronizes the
  directory. On the normal path it finally removes the intent and synchronizes
  the directory again.
- Child-process termination is injected at five publication checkpoints for
  both hold and clear transitions. A fresh process must classify every tested
  interrupted state as blocked, retain intent evidence and reject a blind
  retry. A completed clear transition is accepted only with no extra entries.
- Unsafe predecessor bytes/permissions and an unapproved direct clear-from-clear
  transition are rejected without repairs.

**Important limits:** These checks simulate process exit on local ephemeral
storage; they do not simulate physical power loss or establish filesystem
crash-consistency, concurrent writer safety, fully trusted approvals, or a
continuous lease. An interruption immediately after final intent removal but
before that removal's directory fsync is not injected or validated. Real
proxy/restore systemd units, production controller, V1-to-V2 migration,
persistent host storage and GPU host remain unchanged. R41 CI and deployment
acceptance are separate gates; no merge, production activation or iOS work.


## SOURCE-04AC-011-R42 — Final intent removal boundary

R41 CI #520 (Run ID 47970081814, Attempt 1) passed all eight jobs on
fbd3fde9f2b17ac095eda01a9e0812c4683c0634. Native GPU job logs confirm
both R41 cases executed, with 25 maintenance-lock tests passing and no skips.

R42 extends the isolated fixture with termination immediately after intent
unlink and after directory fsync. For either checkpoint, a new reader sees
the same namespace: clear for a clear transition and blocked for hold.
This is a **negative security finding**, not evidence of durable clearance:
the read-only classifier cannot distinguish unsynchronized removal from
synchronized removal. A process restart is not a filesystem power-loss test.

Production admission remains blocked pending a separately reviewed protocol:
continuous writer/startup coordination, durable completion and independent
journal/table/approval reconciliation, and explicit recovery when evidence
is uncertain. Do not infer approval from a clear record, remove unknown
markers, or authorize startup from this fixture. Concurrent writers, actual
power loss and service integration remain unverified. No production changes,
migration, merge or iOS work. R42 CI pending.


## SOURCE-04AC-011-R43 — Proposed startup admission and recovery protocol

R42 CI #521 (Run ID 47970930478) passed all eight jobs on
4d6f87acb954a27afd172f130736bfa6431e31bd. The native Ubuntu GPU job
confirmed the R42 case executed: 26 maintenance-lock tests passed, zero
failures/skips, plus four additional tests and lifecycle acceptance.
Run-attempt metadata was not exposed by the connector.

This is a design-only continuation. The R42 observation is not an
authorization signal: both sides of final directory fsync can expose
identical names and bytes. A successful process exit or a missing marker
cannot attest to the earlier writer's durable completion.

### Candidate admission invariants (not implemented)

- Use one stable maintenance lock inode, in the already reviewed runtime
  directory, to serialize supported writers, recovery and service admission.
  Take the exclusive maintenance lease before the transaction lock; keep both
  during reconciliation, mutation and durable publication. Reject lock/path
  replacement, inability to acquire a lease, or unexpected writers. Do not
  delete the lock to clear contention.
- Before mutation, persist an operation-scoped hold and intent containing
  source/target digests, host identity and an independently authenticated
  operator approval reference. Bind approval to the exact operation, host,
  versions and digests; reject reuse, expiry, mismatch and unknown schema.
  The approval representation and trusted storage are still to be reviewed.
- Retain a separate operation-scoped completion record, bound to the
  approved intent and validated active journal/table. Publish and sync its
  bytes and directory before retiring intent; never treat absence of intent
  as proof. Preserve evidence for recovery. A completion record by itself
  is not authority: a crash can expose it before its own directory fsync.
- Under a continuous lease, a startup/recovery reader must independently
  validate exact record schemas, file identities, approval, journal, actual
  nft table and UID/routing identity, and reject unresolved intent or
  inconsistent evidence. If the state is otherwise valid, a fresh
  successful file/directory synchronization and recheck may establish
  durability of the current filesystem namespace; it cannot attest to
  prior sync, physical storage guarantees, or atomicity with the kernel.
  Any uncertainty requires an explicitly approved recovery decision,
  never automatic deletion, relabeling or replay.
- Keep admission and the proxy lifetime shared lease connected without
  an unlocked interval. A future implementation must demonstrate a
  safe handoff (including failure and restart paths); an advisory flock
  conversion must not be assumed atomic. A check-then-start CLI that
  releases its lease first is not sufficient. Until an actual safe handoff
  is implemented and tested, do not start the service through this protocol.
- On reboot, volatile lease ownership is lost. Reconcile persistent
  operation evidence and live state anew; do not reuse a stale in-memory
  permit. The current V1 unit and older controllers must not bypass the
  future persistent gate. A legacy executable capable of bypassing it is
  a production blocker, not an acceptable fallback.

### Proposed isolated acceptance sequence

1. Exercise real shared/exclusive flock with separate processes, contention
   at every publication checkpoint, writer exit and competing writers;
   demonstrate that a raw clear record is never an admission permit.
2. With an isolated evidence fixture, reject missing/unsafe/duplicate
   records, stale or mismatched operation/approval/host/digests, pending
   intent and uncertain journal/table observations. No mutation on refusal.
3. Inject file/directory sync failures and interrupted retirement; verify
   a recovery-only disposition on uncertainty and preserve evidence.
   Distinguish process termination from power-loss testing.
4. Demonstrate lease continuity through actual service handoff, then
   repeat isolated nftables and native systemd lifecycle acceptance.
   Review filesystem crash behavior on supported storage independently.
5. Review target host and recovery runbook, and obtain explicit operator
   authorization before any production migration or activation.

No runtime files or CI requirements change in R43. CI is regression
evidence only; none of these proposed acceptance cases is claimed as
implemented by this document. No merge, deployment, V2 activation,
host mutation or iOS work is authorized.


## SOURCE-04AC-011-R59 — Installed-runtime integration gap review

Review baseline: R58 commit `84c8a8803d31036492275b35da889370faeb9e29`, CI #537
(Run ID 48057917155). All eight jobs passed; native GPU job 147448126924
emitted actual R48/R50/R52/R54/R56/R57 acceptance markers and independent
R49/R53/R55 cleanup markers, with 33/33 and 4/4 tests passing without
failure or skip. Run-attempt metadata unavailable. This is disposable
Ubuntu acceptance, not a review of the physical GPU host.

### Source inspection at the review baseline

| Boundary | Observed repository implementation | Missing production guarantee |
| --- | --- | --- |
| Proxy startup | infra/gpu/source-ai-gpu-proxy.service: Type=simple, config check before shared flock, direct Node --serve | No persistent V2 admission gate under lifetime shared lease; active state does not attest listener readiness |
| Actual listener | infra/gpu/source-ai-reverse-proxy.cjs:94–105 logs readiness in listen callback | No authenticated systemd readiness or admission evidence binding |
| Boot restore | infra/gpu/source-ai-gpu-firewall-restore.service: journal ConditionPathExists, V1 --_locked --restore, exclusive flock, RemainAfterExit | Missing journal skips dependency; cached oneshot success is not a fresh admission check; no V2 restore |
| Lock controller | infra/gpu/source-ai-firewall-transaction.cjs:33–79,118–145,315–350 | Existing lock preparation/CLI is cooperative; internal dispatch accepts parent executable or environment assertion rather than verified held descriptor; exported operations acquire only inner directory lock |
| V2 controller | tests/source-ai-gpu-firewall-v2-transaction.support.cjs:227–276 | Test-only injected non-root operations, no installed V2 CLI or real migration |
| Persistent evidence | tests/source-ai-gpu-maintenance-lock.test.cjs:715–751,785 onward | Synthetic trust inputs, consistency-only classification and injected fsync errors; no authenticated approval, persistent replay ledger or real admission |
| Installation | infra/gpu/source-ai-install-bundle.cjs:46–68; source-ai-install-disabled.cjs:18–47,56–72 | First-install disabled asset publication only, no coordinated upgrade/recovery of old executable and unit versions |

The existing V1 no-journal behavior is intentional for the current
private-bind/mTLS design. It must not be silently changed into a V2
approval claim. Existing root-only CLI checks and cooperative locks are
not a security boundary against arbitrary root execution. In particular,
an environment flag or parent executable name alone does not establish
lock ownership or mode; do not reuse that assertion as V2 admission proof.
A stale successful restore oneshot and a raw clear record are likewise
not startup authorization.

### Ordered remaining integration gates (review proposal)

These are gate labels, not newly numbered project tasks or completed
milestones. Preserve the R38/R43 approved design direction.

- G1: review the supported lock-owning entry-point contract, including
  verified FD identity, lock mode, all supported mutation entry points,
  and prevention of accidental legacy bypass. Start with a read-only
  design and call-site inventory; no production CLI exposure.
- G2: define trusted, operation-bound approval and persistent replay
  handling, durable evidence schemas and recovery-only dispositions.
  Resolve final-fsync uncertainty and independent journal/table checks.
- G3: implement and test a persistent startup hold covering both units
  and direct supported entry points, including absent/corrupt journal,
  reboot and upgrade interruptions. Preserve explicit legacy behavior
  until a reviewed migration boundary; no automatic fallback after
  migration intent. Do not use ConditionPathExists as the safety gate.
- G4: integrate V2-aware restore and actual proxy admission under a
  continuous shared lease. Require real listener readiness from the
  actual main process, not a subprocess or log marker. Resolve identity
  and privilege separation for root-owned evidence and live nft checks
  without granting NET_ADMIN to the proxy.
- G5: implement explicit migration/recovery and versioned asset upgrade
  only after G1–G4 contracts are reviewed; verify isolated atomic nft
  replacement, interruption, preserved evidence, and no unrelated changes.
- G6: review target-host storage, NSS, routing, firewall managers,
  llama.cpp connectivity, independent recovery access and obtain
  explicit operator approval. No target-host operation is authorized.

The next proposed revision R60 is a scoped G1 entry-point/lease contract
review, with concrete acceptance cases before runtime implementation.
Gates G2–G6 remain open. Do not count the above as a new task denominator
or claim production completion. No runtime files, installation behavior,
host, service enablement, V2 activation, merge or iOS work change in R59.


## SOURCE-04AC-011-R60 — G1 held-descriptor contract and entry-point review

Baseline R59 `406405d66453219f76e9861554f5b18ba8198458`: CI #538 (Run ID 48066149585)
passed all eight jobs. Native job 147476589046 emitted actual R48/R50/R52/
R54/R56/R57 and R49/R53/R55 PASS markers; 33/33 and 4/4 unit tests
passed without failures or skips. Attempt metadata unavailable.

### Entry-point inventory (current reviewed source)

| Entry point | Current outer maintenance lease | Proposed G1 constraint |
| --- | --- | --- |
| Transaction CLI apply/restore/rollback | runMaintenanceLocked exclusive; child --_locked | Controller must obtain and retain verified exclusive FD |
| Transaction CLI status | runMaintenanceLocked shared; inner directory lock | Verified shared FD, read-only state/table operations |
| --prepare-lock | Root-only path/account preparation | Preparation is not acquisition or admission; never replace existing lock inode |
| --_locked dispatch | Parent executable OR environment flag | Do not carry forward as a V2 authorization path |
| Exported apply/restore/rollback/status | Inner transaction directory lock only | Keep injected test seam separate from supported runtime; no production caller bypass |
| Restore systemd unit | flock exclusive --no-fork and environment assertion | Same verified exclusive FD across restore, no nested acquisition |
| Proxy systemd unit | flock shared --no-fork | Shared FD retained through admission, listener readiness and lifetime |
| Direct proxy --serve | Non-root/config validation only | Future supported V2 path must enforce admission itself |
| V2 support helpers | Explicit injected non-root fixture adapters | Remain test-only until all integration gates reviewed |

Sources: infra/gpu/source-ai-firewall-transaction.cjs:33–79,118–145,
315–350; both installed .service templates; source-ai-reverse-proxy.cjs:
94–105; tests/source-ai-gpu-maintenance-coordinator.support.cjs:26–95,
156–195; tests/source-ai-gpu-firewall-v2-transaction.support.cjs:227–276.
This is a targeted inventory of known reviewed paths, not a whole-repository
call graph or inspection of an installed physical host.

### Proposed held-descriptor contract (not implemented)

1. On supported local Linux storage, open the canonical root-controlled
   lock once with no symlink traversal at the final component; validate
   trusted ancestors, exact directory/file owner, group, permissions,
   regular-file type, link count, device and inode. Compare path and FD
   identity before and after acquisition. Reject unsafe or changed paths.
2. Acquire the requested flock on that open file description, nonblocking.
   Retain that descriptor throughout the operation. A trusted launcher
   may pass it explicitly to a bounded child, not reopen by filename.
   Verify descriptor identity and actual mode in the receiving process.
   Never convert an exclusive lock to shared as an assumed atomic handoff.
3. Investigate a strictly parsed /proc/self/fdinfo/<fd> FLOCK ADVISORY
   READ/WRITE record as Linux-specific corroboration. Require the exact
   expected device/inode and mode, whole-file range, unambiguous record
   and canonical FD identity. Do not equate a PID field with current
   ownership; a helper can exit while the description remains locked.
   Missing procfs, unsupported format or ambiguous evidence must fail
   closed. This is a candidate, not an approved portable parser.
4. Mutation requires exclusive mode and a continuous outer lease before
   taking the existing inner directory lock. Read-only status and service
   admission use shared mode. No independent second acquisition or
   unlock/relock gap. Checkpoint identity and mode around bounded
   inspection/mutation/publication; loss stops further mutation and
   requires reconciliation if anything changed.
5. Keep the descriptor lifetime and child inheritance explicit. Close
   unrelated inherited descriptors; do not leak the lease to descendants
   outside the intended lifetime. Never use LOCK_UN on a shared open file
   description during handoff; close the transferring duplicate instead.
   Release only after the final intended owner closes its descriptor.
6. Do not trust SOURCE_AI_GPU_MAINTENANCE_LOCK_HELD, an argv claim,
   parent executable, same path, same inode alone, or a global lock list
   as proof of this specific descriptor's lease. Do not probe ownership
   by changing lock mode. This is cooperative coordination, not a
   security boundary against arbitrary privileged code, a hostile
   descriptor-sharing process or independent root nft writers.

### Local exploratory evidence

On a disposable Linux container (kernel 6.18.64), an actual Python/
util-linux flock experiment passed 8/8 assertions: unlocked FD, shared
mode, independent FD to the same inode without a lock record, duplicated
FD, exec-inherited FD, explicit unlock, exclusive mode, and a locked wrong
inode. The helper-acquired shared/exclusive records remained observable
after helper exit; the owner PID field was 0 in this environment.
The experiment did not validate the production Node parser, Ubuntu 24.04
kernel compatibility, trusted path metadata, systemd sandbox, failure
handling or a production entry point. See Linux flock(2):
https://man7.org/linux/man-pages/man2/flock.2.html.

### Next concrete acceptance slice

Proposed R61: implement a strictly scoped CI-only held-FD validator and
real-kernel tests, including invalid/closed/reused FD, unlocked same inode,
wrong inode, wrong mode, malformed/ambiguous/missing fdinfo evidence,
descriptor inheritance, path replacement, contention and release.
Do not claim kernel-format portability or production readiness. Evaluate
actual Ubuntu fixture output before choosing any runtime integration.
Later G1 work must address all supported entry points and process budgets
before G2–G6. Keep existing V1 behavior, installed units, production
activation and iOS work unchanged; no host operation or merge authorized.
