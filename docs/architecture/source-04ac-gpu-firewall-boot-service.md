# SOURCE-04AC-005 — Optional systemd GPU firewall boot restore

## Purpose

Provide an opt-in systemd oneshot that restores the previously approved `inet source_ai_gpu` transaction after reboot. It reuses the same `--restore` implementation; it does not introduce a second policy renderer or a separate ruleset.

## Default safety behavior

- The offline install bundle includes the unit and the exact transaction/policy/audit modules it needs.
- The root installer publishes the unit at `/etc/systemd/system/source-ai-gpu-firewall-restore.service`.
- Installation does not call `systemctl daemon-reload`, `enable` or `start`. The unit remains disabled and inactive.
- The unit runs only when the root-owned transaction journal exists. The journal must still describe an active, previously approved policy.
- It does not create a transaction, infer addresses, change ports, flush rules, or touch unrelated nftables tables.
- A failed host audit, changed interface/source route, occupied port, missing upstream, Docker port conflict, malformed journal or drifted table causes a nonzero service result. No automatic retry is configured.
- It is ordered after `network-online.target` and before `source-ai-gpu-proxy.service`. The proxy unit declares it as a required dependency: if an approved transaction journal exists and restoration fails, the proxy will not start. If no journal exists, the restore unit's condition skips it, so the existing private-bind/mTLS proxy can still be started without an approved firewall transaction. The restore unit is also ordered after the common Docker/UFW/firewalld units when present.
- The service runs as root with `CAP_NET_ADMIN` only, `NoNewPrivileges=yes`, restricted address families including `AF_NETLINK`, strict filesystem protection and write access limited to `/run` and `/var/lib/source-ai-gpu-firewall`.

## Operator-controlled enablement

Do not run these commands until the actual GPU host's interface, worker source IP as observed by the GPU, bind address, TLS/upstream ports, current firewall managers and active transaction journal have been independently reviewed.

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now source-ai-gpu-firewall-restore.service
sudo systemctl status source-ai-gpu-firewall-restore.service
```

The installer never runs these commands. Enabling the unit is an explicit operator decision and causes the oneshot to run on subsequent boots. Starting the proxy also pulls the restore unit as a required dependency when a transaction journal exists; a failed restore blocks proxy startup.

To disable boot-time activation of both the proxy and restore units:

```sh
sudo systemctl disable --now source-ai-gpu-proxy.service source-ai-gpu-firewall-restore.service
```

This stops both units and removes their boot-time activation links. It does **not** remove firewall rules already applied to the running kernel. The proxy's `Requires=source-ai-gpu-firewall-restore.service` dependency is independent of whether the restore unit is enabled: manually starting the proxy while a transaction journal exists still pulls in the restore unit. Do not use `disable` as a way to run the proxy without its approved firewall policy.

### Retiring an approved firewall transaction

If the firewall transaction must be retired, stop both services first, inspect the transaction, then perform the explicit rollback:

```sh
sudo systemctl disable --now source-ai-gpu-proxy.service source-ai-gpu-firewall-restore.service
sudo /usr/bin/node /opt/source-ai-gpu/source-ai-firewall-transaction.cjs --status
sudo /usr/bin/node /opt/source-ai-gpu/source-ai-firewall-transaction.cjs --rollback
sudo /usr/bin/node /opt/source-ai-gpu/source-ai-firewall-transaction.cjs --status
```

Only proceed with rollback after confirming the dedicated table and journal are in an expected state; drifted or unmanaged tables require manual review. Rollback removes only the dedicated `inet source_ai_gpu` table and retains the root-only journal with status `rolled_back`. Because the proxy requires the restore unit, a later attempt to start the proxy with this terminal journal fails closed until a new transaction is explicitly approved and installed. This is intentional: do not delete the journal to bypass the dependency. Never flush the host ruleset.

## CI acceptance boundary

The dedicated Ubuntu 24.04 systemd CI job installs the units in a disposable VM and verifies installation leaves both disabled/inactive. It first starts the proxy without a journal and verifies the restore unit is skipped by its condition while the proxy remains available. It then creates an approved V1 transaction in a disposable network namespace, deletes the dedicated table, and starts the actual proxy through systemd. A runtime drop-in places both services in that namespace and supplies fixture-only proxy settings. The test verifies the restore oneshot completes before the proxy becomes active, the table is restored, and a live mTLS request traverses the isolated veth interface. Finally it adds a deliberate rule drift and attempts another proxy start: restore must fail, the proxy must remain stopped with no listener, and the nftables snapshot must remain unchanged. The deliberately drifted table is confined to the disposable namespace, which is destroyed during cleanup; no production rollback or host firewall mutation is performed. The host runner's default firewall rules and the user's physical GPU host are not changed.

CI #473 passed the systemd dependency ordering, no-journal skip path, restore-before-proxy path, live mTLS connectivity, and fail-closed table-drift behavior in the disposable Ubuntu fixture. This does not approve enabling the service on the user's GPU host. iOS development remains paused.

## SOURCE-04AC-011-R01 — Service-aware maintenance lock

The supported proxy and V1 transaction CLI now coordinate through the
kernel-managed advisory lock `/run/source-ai-gpu/maintenance.lock`.
The runtime directory is `root:source-ai-gpu 0750`; the lock file is
`root:source-ai-gpu 0640`. The root-only prepare operation validates the
dedicated NSS account/group and rejects unsafe existing paths rather than
repairing them.

The proxy prepares the lock in `ExecStartPre` and runs under
`flock --shared --nonblock --no-fork` for its lifetime. V1 apply/restore/
rollback take an exclusive lock; read-only status takes a shared lock.
An exclusive operation attempted while the proxy is active fails with
`gpu_firewall_maintenance_busy`. The existing transaction directory lock
continues to serialize journal mutations.

### Restore Unit process budget

The restore oneshot also prepares the lock before execution. It runs the
transaction controller through `flock --exclusive --nonblock --no-fork`
and passes `SOURCE_AI_GPU_MAINTENANCE_LOCK_HELD=1` to the locked entry
point. This avoids a nested Node → flock → Node process tree under the
unchanged `TasksMax=16` and `MemoryMax=128M` limits. No UFW, Docker,
nftables or systemd security check was relaxed.

CI #482 passed all eight jobs, including the native Ubuntu systemd lifecycle
and isolated nftables acceptance. This is CI-only evidence; it does not
authorize enabling the proxy or restore unit on the user's GPU host.

## SOURCE-04AC-011-R24 — Maintenance candidate verification

CI #502 (Run ID 47797743686, R23 commit
`5c2714ea963cc794ed40e8d4e0cc118fe4a1aab6`) passed all eight jobs.
The disposable Ubuntu runner exercised real proxy/restore unit terminal
states, UID/socket quiescence, lock-contention exit 75 without automatic
restart, recovery after lock release, and bounded contention retries.
The inspection releases its exclusive lease before returning, so it
must never be treated as authority for a subsequent firewall mutation.
The production restore service remains V1-only and disabled by default.
See [V2 transaction safety review](source-04ac-gpu-firewall-v2-transaction.md)
for remaining continuous-lease, migration, and recovery requirements.
