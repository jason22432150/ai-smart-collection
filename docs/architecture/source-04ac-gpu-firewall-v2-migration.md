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
