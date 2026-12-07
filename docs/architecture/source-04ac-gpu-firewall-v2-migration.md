# SOURCE-04AC-011 — Proposed V1-to-V2 migration and proxy quiescence

Status: PROPOSED / operator design approval required. This document does not
authorize implementation of a production migration path, installation,
service activation, or any change to the target GPU host. The production
controller and systemd restore remain V1-only. iOS development remains paused.

## Baseline and problem

PR #208, SOURCE-04AC-010-R03, commit
`2c20f2c7066efb147d6174bf5adae6fb5a343c9d`, passed CI #474 (eight jobs).
The isolated systemd fixture verifies V1 restore-before-proxy and drift
refusal. The V2 candidate remains in test support. The existing atomic
directory lock serializes cooperating transaction controllers; it cannot
exclude a concurrent systemd start or an independent privileged nft writer.
A UID scan alone is a point-in-time observation.

## Proposed design (not approved)

Evaluate a host-wide cooperative maintenance protocol based on Linux flock,
with distinct roles:

- A maintenance coordinator lock serializes operators, marker publication
  and recovery. A persistent root-controlled maintenance marker is published
  durably before stopping the proxy and remains across a crash or reboot.
- A separate runtime admission lock is shared by normal proxy operation
  (held for its full process lifetime) and taken exclusively during a
  maintenance transaction. Normal restore and other cooperating service
  entry paths must also participate in the admission protocol. A startup
  checks the persistent marker while holding its shared admission lock,
  before opening any listener or restoring rules.
- The existing transaction directory lock remains authoritative for journal
  and nft operations. Proposed acquisition order is coordinator, admission,
  then transaction; no path may attempt to acquire a preceding lock while
  holding a later one. Stable lock inodes, a trusted root-owned parent,
  permissions, descriptor inheritance/lifetime and mount namespace identity
  must be verified. Never unlink/recreate a live flock lock file to clear it.
- Do not wait for an exclusive admission lock while a running proxy still
  owns its shared lock. Publish the marker, request stop, then acquire
  exclusive admission with a bounded timeout. A startup already admitted
  before marker publication may delay exclusive acquisition; that is a
  maintenance failure, not permission to bypass the lock.
- A durable marker is a fail-closed recovery gate, not a timeout lease.
  Missing/corrupt/unreadable required metadata, unexpected paths, ambiguous
  lock ownership or uncertain service state must refuse maintenance or
  startup as appropriate. Initial legacy V1 no-marker startup behavior
  must remain supported before any migration feature is installed.

The implementation must specify how systemd service identity and lifetime
hold the shared descriptor without granting the proxy root privileges, how
a skipped restore condition interacts with admission, and how the journal
version selects a compatible restore controller. No production V2 service
routing is approved by this proposal. A persistent marker alone cannot
serialize running processes; flock alone cannot preserve a hold across
reboot. Neither is a security boundary against arbitrary root or independent
firewall managers.

## Proposed migration sequence

1. Obtain separate operator approval for implementation and, later, for
   target-host execution. Audit real host firewall managers, routes, NSS,
   UID, proxy service and llama.cpp listener; review exact policy digests.
2. Acquire coordinator, durably publish maintenance marker, stop proxy.
   Confirm systemd inactive/stopped, MainPID=0, no dedicated UID processes
   and no proxy listeners; acquire exclusive admission, then repeat checks.
   Any timeout or competing start leaves the marker in place.
3. Acquire transaction lock, validate V1 journal, exact live V1 snapshot,
   host identity and policy digests. Preserve a root-only, durable V1
   recovery record with integrity metadata; do not overwrite existing
   terminal/old journals or treat a backup as permission to delete rules.
4. Only an explicitly authorized, reviewed migration controller may
   perform a V2 transition. The exact journal publication protocol,
   atomic kernel batch, rollback eligibility and crash-point recovery
   need separate design and tests. Never infer a safe rollback from the
   journal alone; reconcile actual kernel state and identity.
5. Verify V2 journal, actual nft snapshot, UID, compatibility and required
   service configuration. Keep proxy stopped and marker present for every
   uncertain result. Before clearing the marker, ensure the compatible
   restore path is ready and the durable journal is consistent. Release
   exclusive admission before starting a service that needs a shared
   lock; hold coordinator through the handoff. Do not report migration
   healthy until the proxy and an authorized end-to-end mTLS/llama.cpp
   request succeed. On post-handoff failure, re-enter maintenance,
   stop/quiesce, and reconcile; do not auto-delete rules.
6. Release coordinator after recording outcome. Any uncertain state
   requires an operator runbook and explicit recovery approval.

## Required acceptance before implementation is accepted

- Disposable Ubuntu systemd and real nft namespace tests: concurrent
  normal startup, maintenance stop/start races, simultaneous maintenance
  callers, lock timeout, abrupt process termination and reboot-equivalent
  persistent marker; no listener becomes active during an exclusive
  transaction or a durable hold.
- Verify full-lifetime shared descriptor, no leaked child descriptors,
  lock inode stability, trusted paths, unprivileged proxy identity,
  transaction-lock ordering, and failure/skip behavior of actual units.
- Test V1 compatibility and historical journal digest regression;
  explicit approval, exact live snapshot and identity checks, terminal
  and old-journal refusal, journal/fsync failure and every mutation crash
  point; preserve foreign tables and unrelated host rules.
- Verify recovery for prepared, failed, recovery_required, drifted and
  uncertain states; no automatic destructive recovery or V2 activation.
- Test successful handoff and failed post-handoff health check; no
  deadlock, no stale successful health state, and an operator recovery
  record. Use disposable fixtures only until separate host approval.
- Verify all required CI jobs against the exact implementation commit;
  real GPU host inspection, independent review and explicit deployment
  authorization remain additional release gates.

## Decision gate

Approve or revise the proposed coordinator + shared/exclusive admission
lock + durable maintenance marker protocol before production implementation.
The precise V1-to-V2 journal migration algorithm and recovery runbook are
still open. This document does not resolve those decisions and is not
evidence that a maintenance mechanism has been implemented or tested.


## R02 — Concurrency and crash review (proposed refinements)

R01 passed CI #484 (eight existing jobs) on
`0714a1e49c3dd509cdffd3abddd71e9ce302b699`. This is regression
evidence only; there is no maintenance implementation yet.
This section supersedes any inconsistent R01 wording. Design approval
and production deployment approval remain separate outstanding gates.

### Blocking findings

1. **Restore-to-proxy gap:** the current V1 restore oneshot is a required
   dependency but may skip on absent journal. Its completion does not keep
   an admission descriptor alive until the proxy opens its listener.
   A marker can be published or a transaction can finish in that gap.
   A future proxy admission path must acquire shared admission itself,
   re-read the durable state and verify the expected compatible journal/
   policy generation and readiness evidence before binding. Restore
   success alone is insufficient. Do not silently treat a skipped unit
   as success in an enrolled migration installation. A failed admission
   must be a service failure, not a successful condition skip. Preserve
   the existing no-journal behavior only in a verified legacy mode.
2. **Missing marker ambiguity:** absence of a hold file cannot distinguish
   normal operation from accidental deletion or an interrupted first
   installation. Propose one atomically replaced durable state record
   in an explicitly enrolled installation, with a schema version,
   transaction/generation identifier and a phase (NORMAL, HOLD,
   HANDOFF_PENDING). A missing, unreadable or unknown enrolled record
   must fail closed. Enrollment and uninstallation must themselves be
   separately reviewed, and old binaries/units must not be permitted to
   bypass enrollment. No automatic initialization on service start.
3. **Handoff crash window:** R01 clears the marker before health is
   verified. A coordinator killed in this interval can leave the proxy
   running and the record appearing healthy. Do not publish NORMAL
   merely because nft and journal match. Use a durable HANDOFF_PENDING
   phase instead; ordinary startup must refuse it. A separately designed
   controlled health-check admission path (e.g. coordinator-owned
   supervision, with bounded lifetime and automatic process teardown on
   supervisor loss) is required. Test authorization expiry, coordinator
   death and reboot before accepting this path. No general bypass flag
   or root-writable arbitrary command invocation in the installed service.
   Until this path is designed and proved, keep HOLD and do not activate V2.
4. **Lock lifetime / identity:** all participants must reference the same
   local filesystem inode and compatible flock semantics. Use a trusted
   root-owned directory and stable precreated files; reject symlink,
   replacement, wrong owner/mode or unsupported filesystem. Shared
   ownership lasts until the final duplicate open-file-description
   reference closes. Verify inheritance and cleanup of fork/exec children
   and ensure the descriptor cannot disappear while a listener survives.
   File readability is not a privilege boundary for flock; a process
   with file access may be able to hold or contend for locks. Treat this
   as cooperative admission, not a security boundary against arbitrary
   code running under the proxy identity or root.
5. **Writers and stop semantics:** stop alone does not exclude pending
   starts, dependency-triggered starts, direct executable invocation,
   independent nft writers or an old installed controller. Inventory all
   supported service/CLI paths including apply, restore, rollback,
   installer/update, status and recovery. Define whether each acquires
   admission or is explicitly read-only; the exclusive owner must not
   reenter a shared-acquisition wrapper. Verify systemd job/cgroup state,
   child processes, listeners and UID scan under exclusive admission.
   An unrelated root writer remains outside the guarantee; require
   actual host manager review, not an assumption that locks exclude it.

### Proposed durable state transitions

| Durable state | Ordinary startup | Mutation | Recovery evidence |
| --- | --- | --- | --- |
| Legacy, verified unenrolled V1 | Existing behavior | Existing V1 rules only | Existing V1 journal |
| NORMAL (enrolled) | Shared admission plus exact generation validation | No V2 migration | Validated state and journal |
| HOLD | Refuse | Only approved exclusive owner after all preflights | State, journal, live nft, service identity |
| HANDOFF_PENDING | Refuse | None; controlled health probe not yet implemented | State, journal, live nft and supervisor evidence |
| Missing/corrupt/unknown enrolled state | Refuse | None | Independent operator investigation |

Persist HOLD before any migration mutation, then acquire exclusive
admission and revalidate quiescence. A start admitted before HOLD may
temporarily remain live; that is why no mutation is permitted until
exclusive admission and quiescence are both proven. Publish changes
via same-directory atomic replacement, fsync of the record and parent,
and validated ownership and mode. An fsync error is uncertain
persistence, not success; no further mutation based on that assumption.
Never publish NORMAL after a failed or uncertain handoff. A reboot drops
runtime locks but must not clear persistent HOLD or HANDOFF_PENDING.
Record the exact transaction identity when reconciling journal and
kernel evidence. The detailed migration/rollback protocol remains open.

### Acceptance additions

- Hold publication between restore completion and proxy admission,
  between proxy admission and bind, and during a normal restart.
  Demonstrate that mutation never overlaps a surviving admitted listener;
  do not claim HOLD publication alone immediately stops all listeners.
- Exercise missing/corrupt enrolled state, stale generation, old binary
  refusal, symlink/inode substitution, descriptor leakage and unexpected
  child survival; preserve explicit unenrolled V1 behavior.
- Kill the coordinator at each state publication and handoff boundary,
  including after the health probe starts but before durable completion.
  Test reboot-equivalent recovery and persistence errors. Require proof
  of the controlled health process teardown or retain the deployment hold.
- Test ordinary manual and dependency starts, simultaneous maintenance
  callers, direct supported CLI calls, timeouts and lock-order violations.
  Confirm no blocking recursion or stale success after an aborted attempt.
- Keep all experiments isolated. The current production V1-only
  installer and service units remain unchanged.

R02 does not approve the new durable-state schema, supervision mechanism
or service admission wrapper. Those are design decisions proposed for
operator review. The handoff supervision and journal migration algorithm
are release blockers, not completed features.


## R03 — Proposed migration intent and recovery protocol

R02 passed CI #485 (eight existing jobs) against
`48a5b2f77d098133e9f048f851201d2a8e8d19ee`. This is regression
evidence, not an implementation or acceptance of this protocol.

### Existing journal contracts and compatibility

The production V1 controller accepts only version 1; its active record
requires a policy digest and table digest. The CI-only V2 validator
accepts only version 2, requires `previousTable:'absent'`, and rejects
unknown journal fields. Its candidate apply rejects existing journals.
Neither is an approved migration controller. In particular, do not
reuse V2 first-install semantics for an existing V1 table, add migration
fields to the current V2 journal, or let a legacy restore interpret a V2
journal as V1. The existing atomic file replace (file fsync, rename,
directory fsync) cannot make a filesystem write and an nft kernel
transaction atomic together.

Propose a separate root-only migration intent record and immutable
recovery artifacts; retain the old V1 journal and its original bytes
until a future version-aware activation protocol is approved. Do not
rename away the canonical V1 journal to make the candidate apply accept
the installation. The new version-aware journal selection and rollback
semantics require their own implementation/design approval. In particular
a migrated installation must not silently inherit a first-install
rollback-to-absent claim from the V2 validator.

### Proposed intent data and preconditions

Use a bounded, strictly validated schema, independent of the existing
V1/V2 journal format: schema version, unique migration identifier,
monotonic generation within the enrolled state, current phase, source
and target versions, exact source journal byte digest, independently
recomputed source policy and table digests, target config/policy/table
digests, reviewed approval bound to those values, and recovery artifact
identity. A generation is a local consistency check, not hardware-backed
anti-rollback; privileged disk or snapshot rollback is outside its
guarantee. Never trust a digest as authentication or authorization by
itself. Recompute policy and expected snapshots with pinned compatible
renderers; require exact normalized live table matching the approved V1
configuration and digest, plus strict source config/identity validation.
Check actual manager visibility, routes, identity, service state and
llama.cpp connectivity prerequisites. A failed or missing audit refuses
the transition. Reject ambiguous generations, foreign or malformed
records, terminal journals, missing/drifted source tables, configuration
changes beyond the explicitly reviewed scope, and existing unresolved
migration artifacts. A V1 journal may contain historical fields not
accepted by a future strict migration parser; inventory and test them
without rewriting old records or weakening existing validators.

Use the R02 durable enrolled HOLD state and lock order (coordinator,
admission, transaction). Before mutation, create exclusive immutable
recovery files for exact V1 journal bytes and reviewed canonical policy
evidence, with bounded reads, root ownership, mode 0600, single link,
no symlink following, trusted directory identity and directory fsync.
Never overwrite recovery evidence. No secrets in CI logs. If durable
publication or validation fails, stop; no kernel action is authorized.

### Proposed forward transaction boundary

1. Persist HOLD and acquire exclusive admission and transaction locks;
   prove proxy/cgroup/listener quiescence. Validate the exact V1 journal,
   live table and approved V2 candidate. Persist recovery artifacts and
   an intent phase PREPARED before mutation.
2. Persist MUTATION_PENDING before invoking any kernel change. A future
   reviewed nft batch must replace only the dedicated table atomically,
   with no separate delete/apply gap. Prove actual kernel behavior,
   source snapshot checks and foreign-table preservation in disposable
   namespaces; do not assume a read-before-write snapshot is kernel CAS.
   Independent privileged writers are outside the cooperative locks;
   require host manager review and refuse unexpected live state.
3. Attempt the reviewed batch at most once per authorized intent. Treat
   timeout, signal, unavailable inspection or nonmatching snapshot as
   uncertain, not proof that no mutation occurred. Inspect live state.
   Persist KERNEL_VERIFIED only when exact target snapshot and identity
   match; keep HOLD regardless. Never automatically rerun a pending
   mutation after a crash or a failed fsync.
4. Stage compatible target journal and service-generation selection only
   after kernel verification; preserve the V1 record as recovery evidence.
   Persist JOURNAL_VERIFIED only after the new selection, journal and
   kernel evidence are consistent and durable. The exact atomic selection
   design and version-aware restore/rollback contract are open blockers;
   no legacy service may start with a selected V2 journal.
5. A reviewed future controlled health-probe protocol may transition to
   HANDOFF_PENDING only after verified durable selection. Ordinary starts
   still refuse. Proposed supervision must bind the probe to the current
   migration ID, generation and live coordinator, with bounded lifetime,
   exact service identity and teardown on supervisor loss. Do not equate
   a heartbeat or a stale PID with ownership. Require real systemd cgroup
   and process/socket teardown tests including supervisor SIGKILL and
   reboot. No production bypass is supplied by this document.
6. Publish NORMAL only after successful bounded mTLS/llama.cpp health
   evidence, safe probe handoff/teardown and durable matching generation;
   revalidate on normal startup. Keep transaction evidence for recovery.
   Handoff supervision/atomic release semantics are not yet solved.
   No V2 deployment is authorized.

### Crash and recovery decision table (design, not executable)

| Last durable intent | Observed dedicated table | Required disposition |
| --- | --- | --- |
| No intent, enrolled HOLD | Exact V1 | Investigate incomplete preparation; no automatic start or mutation |
| PREPARED | Exact V1 | Preserve artifacts; review and explicitly authorize abort or a new attempt |
| PREPARED | Anything else | Unexpected mutation/drift; isolate and investigate |
| MUTATION_PENDING | Exact V1 | Outcome uncertain; reconcile, never blindly retry |
| MUTATION_PENDING | Exact V2 | Possible committed batch; reconcile, never blindly roll back |
| KERNEL_VERIFIED | Exact V2 | Verify durable journal selection; remain HOLD |
| JOURNAL_VERIFIED / HANDOFF_PENDING | Exact V2 | Revalidate generation and probe ownership; no automatic health success |
| Any unresolved phase | Absent, drifted, unknown or unreadable | Remain HOLD; no automatic create/delete/restore |
| Missing/corrupt intent or mismatched generations | Any | Remain blocked; inspect independent recovery artifacts |

After reboot the kernel table may legitimately be absent. This still
does not authorize automatic reconstruction during an unresolved
migration; only a separately approved recovery controller may restore
an exact reviewed version. For explicit abort or rollback, require a
new operator approval bound to observed state, current generation,
source and destination digests, identity, and verified quiescence.
A reverse transition must preserve the dedicated V1 policy, not delete
the table merely because first-install rollback normally deletes it.
Prove atomic replacement, independent snapshot verification, compatible
journal selection and durable state publication. If any of those cannot
be verified, retain HOLD and report recovery required. No automatic
rollback, stale-lock deletion, journal deletion or host ruleset flush.

### R03 acceptance additions

- Test every durable boundary before/after file fsync, rename, directory
  fsync, nft invocation, kernel commit, post-commit inspection, selection
  and health publication. Inject process termination and storage errors;
  real reboot/power-loss durability remains a separate test boundary.
- Use strict fixtures for historical V1 records and unchanged existing
  V2 first-install validation; ensure migration metadata cannot make
  either legacy controller accidentally accept a new lifecycle.
- Test exact V1, exact V2, absent, drifted, foreign and uninspectable
  table outcomes with both source and target journal selection and
  malformed/missing intent. Verify no automatic mutation on ambiguous
  state, no foreign-table modification, no stale approval reuse.
- Verify real isolated nft atomic replacement and failure semantics,
  including a conflicting external table change as a refusal/recovery
  case; do not claim protection against arbitrary root.
- Verify controlled probe cleanup and startup rejection for HOLD,
  HANDOFF_PENDING, malformed state and stale generation. The health
  probe must not publish NORMAL itself. Establish an independently
  accepted handoff protocol before any production entry point exists.

This R03 proposal selects neither an implemented journal-selector format
nor an implemented health supervisor. Both need operator design approval
and real acceptance. No production source, installer, service or target
host changes are made. iOS remains paused.


## R04 — Proposed version selection and bounded health-probe design

R03 passed CI #486 (eight existing jobs) on
`67bfabb0ad84c35629ccbe3d22de41a24769de13`. No migration tests or
production implementation are implied by this regression result.

### Prefer a single durable selection record

Propose one root-owned enrolled state record as the sole authority for
both the maintenance phase and selected generation. Do not introduce a
second independently writable current-version pointer or select the
newest file by timestamps. The fixed legacy path
`/var/lib/source-ai-gpu-firewall/transaction.json` remains unchanged;
its contents alone cannot authorize an enrolled service. A target
generation is staged separately, with a version-aware lifecycle contract
that distinguishes migration from first install. Existing V1/V2 readers
and journal formats are not modified by this proposal.

A proposed record binds enrollment/schema version, generation, phase,
selected policy version, exact journal byte digest and policy digest,
expected table digest, installed compatible controller/service bundle
identity, migration ID and reviewed evidence references. Use a fixed
generation-derived filename grammar, no arbitrary path from JSON, no
symlink or fallback to a previous generation. The referenced generation
must be complete and durable before publishing its selection by atomic
replace and parent-directory fsync. A selected generation must remain
immutable; future journal updates need an explicitly designed new
generation publication protocol. Do not treat this single-file commit
point as atomic with kernel nft or process state. Reject missing,
unknown, inconsistent or corrupt data and incomplete durable writes.

The root-owned record and journal must not become writable by the
unprivileged proxy. A proposed narrow trusted admission gate can pass
a minimal generation-bound readiness result to the proxy; no raw
root-only files, unrestricted privileged command execution or reusable
authorization token is needed. Precisely how admission acquires and
transfers a full-lifetime lock descriptor remains a prototype requirement.
Neither an environment variable nor a stale readiness file is authority.

Before enrollment, establish an independently verified installation
compatibility gate. The current V1 executable supports explicit state
directories and the current restore unit uses ConditionPathExists and
RemainAfterExit=yes; old binaries and already-active oneshots could
bypass a new selection rule. Enrollment, update, downgrade, removal
and legacy CLI invocation need coordinated refusal/transition design.
Do not delete the V1 journal or rely on a missing file to disable a
legacy service. Until those entry paths are proved, do not enroll or
activate a target host.

### Prefer a disposable probe over live process promotion

To avoid transferring a running privileged authorization between
maintenance and ordinary service modes, propose a bounded separate
probe that is stopped and fully quiesced before publishing NORMAL.
Do not promote the probe process into the ordinary proxy service.

The current proxy runs as source-ai-gpu, has no ambient capabilities,
uses Type=simple, and restarts on failure. The restore service is a
root CAP_NET_ADMIN oneshot with RemainAfterExit=yes. Its active state
does not prove current journal generation or live table readiness.
The proposed enrolled normal startup must revalidate the selected
generation and fresh restore evidence before binding, including when
a previously active restore unit would otherwise be reused. Reject
legacy condition-skipped restore in enrolled mode.

For a prototype only, evaluate a coordinator service with a fixed,
non-enabled, generation-bound probe service using BindsTo= and After=
on the coordinator, Restart=no, bounded RuntimeMaxSec/TimeoutStopSec,
and KillMode=control-group. The probe must run under the same
unprivileged identity and equivalent network/security restrictions as
the normal proxy; no automatic start, arbitrary root commands or
production bypass flag. Its activation must be confined to the
authorized migration and the supervisor's actual live ownership;
dependency directives are lifecycle tools, not instantaneous locks
or authentication. See systemd.unit(5), systemd.service(5) and
systemd.kill(5); validate behavior on the actual Ubuntu 24.04 runner.

Proposed sequence:

1. Under durable HOLD, verify the exact target selection, kernel
   snapshot and identity. Publish HANDOFF_PENDING durably and record
   the approved probe identity, generation and bounded attempt.
2. To permit a shared-admission probe, release the transaction and
   exclusive admission locks in reverse order while retaining the
   maintenance coordinator lock. Ordinary startup still refuses
   HANDOFF_PENDING. All cooperating mutation paths must also refuse
   this phase, including recovery until the probe is stopped. The
   probe acquires and retains its own shared admission before binding
   and independently checks the selected generation and supervisor
   ownership. The actual authorization channel is an open design gate.
3. Exercise authenticated mTLS and a bounded llama.cpp request from
   the approved worker route. Check actual response semantics, not
   only open TCP. Record a generation-bound result without credentials,
   tokens, user prompt contents or response contents. Do not permit
   the probe to publish NORMAL.
4. Stop the probe, confirm its cgroup and all descendants are gone,
   its socket is closed and no matching UID processes survive.
   Reacquire exclusive admission and transaction locks in order,
   re-read the generation, verify the same live policy and identity,
   and verify that no start or mutation can intervene. Any failed
   check leaves HANDOFF_PENDING/HOLD; investigate, never auto-retry.
5. Only the coordinator may durably publish NORMAL with acceptance
   evidence for the selected generation, after all migration checks
   and probe teardown. Release locks in reverse order. Start the
   ordinary service through its independently guarded admission.
   Report service availability separately from migration commit:
   a crash after durable NORMAL may leave service stopped, but must
   not falsely report availability. A later normal start must repeat
   generation/readiness validation. If post-commit service health
   fails, enter HOLD through the coordinated protocol and report
   failure; no automatic rollback or ruleset mutation.

If the coordinator dies before NORMAL, the durable phase blocks all
ordinary starts. systemd dependency teardown may take time; do not
claim zero-duration listener shutdown. A surviving probe retains
shared admission, preventing exclusive mutation; if that cannot be
proved, deployment remains blocked. Recovery must verify teardown
and acquire exclusive admission, not infer safety from the coordinator
PID or unit result alone. A reboot invalidates runtime probe ownership.
Do not reuse old health evidence to authorize an unresolved attempt.

### Proposed acceptance slices (not yet implemented)

| Slice | Evidence required |
| --- | --- |
| A — selection | Pure bounded parser, exact generation/digest checks, rejected old/foreign paths and partial publication; preserved legacy bytes |
| B — durable publication | Temp/file/parent fsync and rename failure injection; old or new complete selection only, uncertain result blocks mutation |
| C — admission | Real shared/exclusive contention, full descriptor lifetime, stop/start races and old controller/oneshot bypass checks |
| D — probe lifecycle | Actual disposable systemd services, supervisor SIGKILL, expiry, stop timeout, failed mTLS/HTTP, cgroup/socket cleanup; no NORMAL on unresolved attempts |
| E — migration | Real isolated nft replacement, V1/V2 historical journal regression, crash matrix and foreign rules unchanged |
| F — integrated acceptance | Complete end-to-end generation handoff, ordinary restart and reboot-equivalent recovery; all required CI jobs on exact commit |

Acceptance slices A and B may be prototyped in test-only code after
approval, without wiring any production CLI. C through F depend on
previous slices and reviewed implementation decisions. Real power-loss
durability and actual target-host audit are separate from CI. A failed
or skipped mandatory test cannot be accepted as success.

### R04 decision gate

The recommended candidate is a single durable selection/phase record
plus a disposable, supervised health probe (no live promotion).
This reduces independent publication points and avoids transferring a
running probe's authorization. It adds a required trusted admission
channel, enrollment compatibility checks, and generation-aware
journal lifecycle. Exact schemas and service integration are not
approved or implemented. Obtain explicit architecture approval before
implementation, then separate target-host activation approval. Stop
expanding speculative design beyond this decision gate unless review
finds a concrete defect. The existing V1-only deployment hold, PR merge
hold and iOS pause remain unchanged.
