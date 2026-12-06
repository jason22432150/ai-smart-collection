# SOURCE-04AB-001 — Ubuntu 24.04 systemd lifecycle and live mTLS acceptance

A dedicated GitHub-hosted ubuntu-24.04 VM runs the native systemd PID 1 manager with Node 22. The former nested systemd container timed out at manager readiness in CI #420; exact boot cause was not logged. No privileged Docker container or host cgroup mount is needed. The script checks the disposable runner environment, checks fixed paths/accounts/ports, copies trusted test files, and uses an isolated veth pair with private test address.

Acceptance coverage:

- Root-owned bootstrap, approved manifest snapshot and the actual first-install procedure.
- Real `systemctl daemon-reload`, `start`, `restart` and `stop`.
- Confirm the unit remains disabled (installation does not enable it).
- Confirm the running MainPID has the dedicated `source-ai-gpu` UID, `NoNewPrivs=1`, and an empty capability bounding set.
- Confirm the service listens only on the configured private IPv4 address.
- Exercise the actual HTTPS proxy against a loopback-only test upstream.
- Verify a valid client certificate and pinned fingerprint, reject a different client certificate, reject a missing client certificate, accept a valid chat-completion request, and reject an invalid model request.
- Confirm the listener closes after systemd stops the service.

The dedicated runner performs root-only test installation with disposable credentials, uses a private test-only interface, and stops services/removes the interface/restores any replaced Node executable on exit. Other fixture accounts/files are destroyed with the VM. No production credentials, firewall changes or physical GPU are involved. Do not run this script on a self-hosted or production host. CI requires the final PASS marker.

A successful test proves a real systemd lifecycle and live mTLS path on the disposable Ubuntu 24.04 VM. SOURCE-04AC-005 additionally verifies the optional firewall restore unit remains disabled after installation and can restore a transaction only inside a disposable network namespace. It does not prove behavior on the physical GPU host, its firewall/NAT/WireGuard configuration, GPU inference availability, or hardware-specific kernel policy. Production deployment remains blocked until the actual target host is independently inspected and approved. iOS development remains paused.

R04: CI #422 passed actual Debian root installation (including the required PASS marker), but native Ubuntu reached systemd and the private interface then rejected the root snapshot with a generic error. The exact rejected check was not logged. The dedicated VM now reports only fixed-path ownership/modes, uses a root-controlled staging parent under /var/lib rather than /home, establishes root ownership and removes group/other write access on /opt only for the disposable fixture (restoring its original metadata on exit), and explicitly checks other fixed ancestors. Root snapshot rejection emits an allowlisted stage code without credential data. The underlying security checks remain unchanged. Acceptance requires a new CI run.
