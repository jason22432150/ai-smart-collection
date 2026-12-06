# SOURCE-04AC-003/004 — Atomic GPU firewall transaction, rollback and manual restore

## Scope

This is an explicit first-install transaction for the dedicated `inet source_ai_gpu` table. It does not install a systemd persistence unit, enable nftables at boot, modify UFW/firewalld, flush a ruleset, or touch any other table. Production GPU host activation is not authorized by CI.

## Approval and preconditions

1. On the intended GPU host, first complete SOURCE-04AC-002 read-only audit as root. The transaction refuses any audit result other than `READY_FOR_OPERATOR_REVIEW`; existing firewall-manager/input-chain review findings must be resolved separately.
2. Render the exact policy with SOURCE-04AC-001 and review the private source/destination IPv4, interface, TLS port and loopback upstream port.
3. Calculate SHA-256 of the rendered file and pass that exact digest to `--apply`. The command also requires the literal confirmation `APPLY-SOURCE-AI-GPU-FIREWALL`.
4. The state directory defaults to `/var/lib/source-ai-gpu-firewall`. It must be root-owned, canonical and exactly mode 0700; its parent must be root-owned, owner-accessible and not group/world writable. Existing unsafe directories are rejected without chmod or repair. A different state directory may be passed for isolated testing.

## Transaction

The controller validates the digest and audit report, refuses an existing dedicated table or unfinished transaction, stages the policy in a root-only temporary directory, then runs `nft --check --file` before any change. It writes a `prepared` journal before applying the rules. The actual apply is one nftables batch via `nft --file`; nftables processes a file as an atomic ruleset transaction, so a rejected batch does not leave a partially applied sequence. The controller then reads the stateless dedicated table, verifies its exact expected policy and records a SHA-256 snapshot in a root-only journal.

If the apply command fails and the table remains absent, the journal is marked failed. If post-apply state cannot be proven to match the reviewed policy, the journal becomes `recovery_required`; the controller deliberately does not delete an unknown or drifted table.

## Rollback and drift protection

`--rollback` removes only `inet source_ai_gpu`, and only if its current stateless representation exactly matches the reviewed policy and recorded table digest. Any drift causes rollback to refuse without deleting the table. It verifies the table is absent after deletion and retains a `rolled_back` journal. A later installation archives a terminal journal before creating a new transaction. Coordinate with other privileged firewall managers: the transaction does not serialize independent root-level nftables edits.

`--status` is read-only and reports `not_installed`, `unmanaged_table`, `prepared`, `active`, `drift`, `missing`, `recovery_required` or `rolled_back`. Journal files are root-owned 0600, created/updated through exclusive temporary files and atomic rename, and fsynced with their directory. No private key, certificate or bearer credential is written to the journal.

## CLI

```sh
node infra/gpu/source-ai-firewall-policy.cjs --render GPU_PRIVATE_IPV4 OBSERVED_WORKER_SOURCE_IPV4 INGRESS_INTERFACE TLS_PORT LOOPBACK_UPSTREAM_PORT > /run/source-ai-gpu-policy.nft
sha256sum /run/source-ai-gpu-policy.nft
node infra/gpu/source-ai-firewall-transaction.cjs --apply GPU_PRIVATE_IPV4 OBSERVED_WORKER_SOURCE_IPV4 INGRESS_INTERFACE TLS_PORT LOOPBACK_UPSTREAM_PORT APPROVED_POLICY_SHA256 APPLY-SOURCE-AI-GPU-FIREWALL
node infra/gpu/source-ai-firewall-transaction.cjs --status
node infra/gpu/source-ai-firewall-transaction.cjs --restore
node infra/gpu/source-ai-firewall-transaction.cjs --rollback
```

Run the apply/restore/rollback commands only on the reviewed GPU host as root. Apply requires the exact independently checked policy digest; restore additionally requires the current read-only host audit to pass. The transaction is runtime-only: automatic firewall persistence across reboot is intentionally deferred. A reboot may remove the table; `--status` reports the missing state rather than silently reapplying it. After independently confirming the host network configuration, an operator may invoke `--restore` to reapply the previously approved policy. Do not manually edit the managed table while a transaction is active.

## Validation boundary

CI exercises the real `nft --check`, atomic apply, live ingress behavior, drift refusal, manual restore after deleting the dedicated table, and rollback only inside disposable Linux network namespaces on a GitHub-hosted runner. Unit tests inject the command boundary for error paths. These tests do not install firewall rules on the user's GPU host, prove the user's actual NAT/WireGuard source address, or authorize production activation. iOS remains paused.

## SOURCE-04AC-004 — Explicit manual runtime restore after reboot

The transaction CLI provides `--restore [STATE_DIR]` for a previously approved, journaled `active` transaction whose dedicated table is absent (for example, after reboot). It revalidates the stored policy digest, requires a fresh host audit result of `READY_FOR_OPERATOR_REVIEW`, stages the exact policy, runs `nft --check`, atomically applies only the dedicated table, verifies the stateless table snapshot and refreshes the active journal. An existing unmanaged/drifted table is never overwritten. A failed preflight or syntax check leaves the table absent. A post-apply mismatch becomes `recovery_required`.

This command remains manually invocable. SOURCE-04AC-005 adds an optional systemd oneshot unit to the offline install bundle; the installer publishes the unit but does not reload systemd, enable it or start it. Automatic boot restoration therefore remains disabled until an operator explicitly enables the unit. The unit does not modify firewall managers or authorize production host activation. Operators must independently verify that the approved network/interface/source/ports remain unchanged after reboot and decide whether/when to invoke restore. Do not enable unattended boot restore until a separate service lifecycle and host-specific failure/recovery review is complete.

CI simulates a reboot by deleting the dedicated table inside a disposable network namespace, then exercises `--restore`, active status and rollback. The user's GPU host remains untouched. iOS remains paused.

 
## SOURCE-04AC-005 — Optional systemd boot restore unit

The offline bundle now includes `source-ai-gpu-firewall-restore.service` and the transaction/audit modules it requires. The privileged installer publishes the unit at `/etc/systemd/system/source-ai-gpu-firewall-restore.service`, but deliberately does not run `systemctl daemon-reload`, `enable` or `start`. The service is therefore disabled after installation. It runs the existing `--restore` operation as root with only `CAP_NET_ADMIN`, a bounded oneshot lifecycle, restricted address families including `AF_NETLINK`, and write access limited to `/run` and the transaction state directory. It waits for `network-online.target` and is ordered before the GPU proxy unit when both are part of the same boot transaction.

An operator may enable the unit only after independently reviewing the actual GPU host interface, worker source IP as observed by the GPU, bind address, dedicated ports, existing firewall managers and the active transaction journal. If the host audit fails, the service fails closed; it does not flush or replace other tables and does not automatically retry. Stopping/disabling the unit does not remove an already applied table; use the explicit transaction rollback after reviewing the current rules. See [source-04ac-gpu-firewall-boot-service.md](source-04ac-gpu-firewall-boot-service.md).
