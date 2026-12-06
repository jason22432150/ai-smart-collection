# SOURCE-04AA-001 — Isolated Ubuntu root installation acceptance

The CI API-container job runs `scripts/ci/verify-source-gpu-root-install.sh` in an ephemeral `node:22-bookworm` container. The test creates an unprivileged staging account, issues disposable TLS credentials, stages the bundle as that account, copies the trusted helper/runtime files into a root-owned bootstrap directory, captures a root-owned snapshot, and invokes the real installer as UID 0 inside the disposable container.

Acceptance checks:

- Root snapshot ownership/modes and approved manifest SHA-256 binding.
- Real `useradd` creation of the locked `source-ai-gpu` service identity.
- Real `chown`, `chmod`, exclusive file creation and publication at the fixed paths.
- Exact owner/group/mode checks for program, config, certificates, private key and systemd unit.
- Proxy `--check` as the dedicated service identity, proving it can read installed credentials and validate TLS material.
- `systemd-analyze verify` against the installed unit.
- Repeated installation is rejected and cannot overwrite the first installation.

The test deliberately replaces `/usr/bin/systemctl` inside the disposable container with a read-only probe shim. Therefore no systemd manager is started, no daemon-reload/enable/start/stop is issued, no firewall is changed, and no proxy listener is opened. The dummy upstream listener is loopback-only and exists only inside the container.

This is genuine UID 0 filesystem/account installation testing, not simulated ownership. It is not proof of a live systemd lifecycle, host firewall enforcement, GPU model connectivity, or production Ubuntu host compatibility. The user's GPU server remains untouched. Next acceptance stage must use a dedicated disposable Ubuntu VM with a real systemd PID 1, then separately validate firewall rules and llama.cpp mTLS connectivity before production deployment. iOS development remains paused.


R02 correction: CI #418 did not print the expected PASS marker; Docker stdin was not attached, so its successful exit was not evidence of the root install. Attach stdin, remove stale outer-shell quote escapes, and require the final PASS marker. Actual acceptance remains pending the corrected run.
