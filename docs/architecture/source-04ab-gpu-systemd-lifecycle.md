# SOURCE-04AB-001 — Ubuntu 24.04 systemd lifecycle and live mTLS acceptance

The CI API-container job builds an Ubuntu 24.04 image with Node 22 and starts a disposable systemd PID 1 container. The container has its own network namespace and is destroyed after the test. The test uses the real Ubuntu systemd manager, not the 04AA systemctl shim.

Acceptance coverage:

- Root-owned bootstrap, approved manifest snapshot and the actual first-install procedure.
- Real `systemctl daemon-reload`, `start`, `restart` and `stop`.
- Confirm the unit remains disabled (installation does not enable it).
- Confirm the running MainPID has the dedicated `source-ai-gpu` UID, `NoNewPrivs=1`, and an empty capability bounding set.
- Confirm the service listens only on the configured private IPv4 address.
- Exercise the actual HTTPS proxy against a loopback-only test upstream.
- Verify a valid client certificate and pinned fingerprint, reject a different client certificate, reject a missing client certificate, accept a valid chat-completion request, and reject an invalid model request.
- Confirm the listener closes after systemd stops the service.

The container is launched privileged only so systemd can manage its own service cgroups and mount namespaces. The container has a separate network namespace, is ephemeral, and does not mount or modify the user's GPU host. No host firewall rules are changed, no production credentials are used, and no real GPU/llama.cpp process is contacted.

This proves a real systemd lifecycle and live mTLS path inside Ubuntu 24.04 container isolation. It does not prove behavior on the physical GPU host, its firewall/NAT/WireGuard configuration, GPU inference availability, or hardware-specific kernel policy. Production deployment remains blocked until the actual target host is independently inspected and approved. iOS development remains paused.
