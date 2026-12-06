#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# Run the privileged acceptance inside an ephemeral Debian
# container. No host /etc, /opt, users, services, firewall or GPU are modified.
output="$(docker run --rm -i \
  --volume "$ROOT:/workspace:ro" \
  --workdir /workspace \
  node:22-bookworm \
  bash -euo pipefail -s <<'CONTAINER'
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends openssl iproute2 passwd util-linux systemd ca-certificates
test -x /usr/local/bin/node
if [ ! -x /usr/bin/node ]; then ln -s /usr/local/bin/node /usr/bin/node; fi

# The installer only needs to inspect a systemd manager. Keep the manager
# deliberately unavailable and provide a narrow read-only probe shim. The
# actual unit syntax is independently checked with systemd-analyze below.
rm -f /usr/bin/systemctl
cat > /usr/bin/systemctl <<'SH'
#!/bin/sh
printf "%s\n" "$*" >> /run/source-ai-systemctl.log
case "$*" in
  "show --property=Version --value") printf "255\n" ;;
  "show --property=LoadState --value source-ai-gpu-proxy.service") printf "not-found\n" ;;
  "show --property=LoadState --value source-ai-gpu-firewall-restore.service") printf "not-found\n" ;;
  *) printf "unexpected_systemctl_operation\n" >&2; exit 64 ;;
esac
SH
chmod 0755 /usr/bin/systemctl

# Prepare a dedicated unprivileged operator and private staging workspace.
useradd --create-home --home-dir /home/gpu-stage --shell /bin/bash gpu-stage
chmod 0700 /home/gpu-stage
stage_uid="$(id -u gpu-stage)"
stage_gid="$(id -g gpu-stage)"

bind_address="$(node -e 'const os=require("node:os");const xs=Object.values(os.networkInterfaces()).flat().filter(x=>x&&x.family==="IPv4"&&!x.internal&&/^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(x.address));if(!xs.length)process.exit(1);process.stdout.write(xs[0].address)')"
test -n "$bind_address"

# Simulate a local llama.cpp upstream listener, bound only to loopback.
node -e 'const net=require("node:net");const s=net.createServer(c=>c.end("test"));s.listen(18080,"127.0.0.1");process.on("SIGTERM",()=>s.close(()=>process.exit(0)))' >/run/source-ai-upstream.log 2>&1 &
upstream_pid=$!
trap "kill $upstream_pid 2>/dev/null || true" EXIT
ready=0
for i in $(seq 1 30); do
  if ss -H -ltn | grep -Eq "127\.0\.0\.1:18080([[:space:]]|$)"; then ready=1; break; fi
  sleep 1
done
test "$ready" -eq 1

# Generate disposable CA/server credentials as the unprivileged staging user.
runuser -u gpu-stage -- /usr/bin/node /workspace/infra/gpu/source-ai-pki.cjs init-ca /home/gpu-stage/ca 365 >/run/source-ai-ca.json
runuser -u gpu-stage -- /usr/bin/node /workspace/infra/gpu/source-ai-pki.cjs issue /home/gpu-stage/ca /home/gpu-stage/cert server gpu.internal 30 >/run/source-ai-cert.json
cat > /home/gpu-stage/gpu.env <<EOF
SOURCE_AI_GPU_BIND_ADDRESS=$bind_address
SOURCE_AI_GPU_TLS_PORT=18443
SOURCE_AI_GPU_UPSTREAM_PORT=18080
SOURCE_AI_GPU_MODEL=ci-model
SOURCE_AI_GPU_CLIENT_SHA256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
EOF
chown gpu-stage:gpu-stage /home/gpu-stage/gpu.env
chmod 0600 /home/gpu-stage/gpu.env

stage_output="$(runuser -u gpu-stage -- /usr/bin/node /workspace/infra/gpu/source-ai-install-bundle.cjs --stage /home/gpu-stage/gpu.env /home/gpu-stage/cert /home/gpu-stage/bundle)"
manifest_hash="$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).manifestSha256)' "$stage_output")"
test "${#manifest_hash}" -eq 64

# Provision a pinned, root-owned copy of the trusted runtime. Never execute
# privileged helpers directly from the writable checkout or user bundle.
install -d -o root -g root -m 0755 /opt/source-ai-bootstrap
for name in \
  source-ai-root-snapshot.cjs \
  source-ai-verify-bundle.cjs \
  source-ai-host-preflight.cjs \
  source-ai-reverse-proxy.cjs \
  source-ai-install-disabled.cjs \
  source-ai-gpu-proxy.service \
  source-ai-firewall-transaction.cjs \
  source-ai-firewall-policy.cjs \
  source-ai-firewall-audit.cjs \
  source-ai-gpu-firewall-restore.service
do
  install -o root -g root -m 0644 "/workspace/infra/gpu/$name" "/opt/source-ai-bootstrap/$name"
done

install -d -o root -g root -m 0700 /var/lib/source-ai-gpu
install -d -o root -g root -m 0700 /var/lib/source-ai-gpu/snapshots
snapshot_output="$(/usr/bin/node /opt/source-ai-bootstrap/source-ai-root-snapshot.cjs --capture /home/gpu-stage/bundle "$stage_uid" /var/lib/source-ai-gpu/snapshots approved-gpu-ci "$manifest_hash")"
snapshot="$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).snapshot)' "$snapshot_output")"
test -d "$snapshot"
test "$(stat -c "%u:%g:%a" "$snapshot")" = "0:0:700"
test "$(stat -c "%u:%g:%a" "$snapshot/tls")" = "0:0:700"
test "$(stat -c "%u:%g:%a" "$snapshot/tls/server.key")" = "0:0:600"

# This is the actual root installer, useradd, chown/chmod and O_EXCL
# publication path, inside this disposable container only.
install_output="$(/usr/bin/node /opt/source-ai-bootstrap/source-ai-install-disabled.cjs --install-disabled "$snapshot" "$manifest_hash")"
printf "%s\n" "$install_output" | grep -Fq "\"installed\":true"
printf "%s\n" "$install_output" | grep -Fq "\"activated\":false"
printf "%s\n" "$install_output" | grep -Fq "\"daemonReloaded\":false"

service_uid="$(id -u source-ai-gpu)"
service_gid="$(id -g source-ai-gpu)"
passwd_entry="$(getent passwd source-ai-gpu)"
printf "%s\n" "$passwd_entry" | awk -F: '$6=="/nonexistent" && $7=="/usr/sbin/nologin" {ok=1} END {exit !ok}'
test "$(stat -c "%u:%g:%a" /opt/source-ai-gpu)" = "0:0:755"
test "$(stat -c "%u:%g:%a" /etc/source-ai-gpu)" = "0:$service_gid:750"
test "$(stat -c "%u:%g:%a" /etc/source-ai-gpu/tls)" = "0:$service_gid:750"
test "$(stat -c "%u:%g:%a" /etc/source-ai-gpu/proxy.env)" = "0:0:600"
test "$(stat -c "%u:%g:%a" /etc/source-ai-gpu/tls/ca.crt)" = "0:$service_gid:640"
test "$(stat -c "%u:%g:%a" /etc/source-ai-gpu/tls/server.crt)" = "0:$service_gid:640"
test "$(stat -c "%u:%g:%a" /etc/source-ai-gpu/tls/server.key)" = "$service_uid:$service_gid:600"
test "$(stat -c "%u:%g:%a" /etc/systemd/system/source-ai-gpu-proxy.service)" = "0:0:644"
test "$(stat -c "%u:%g:%a" /etc/systemd/system/source-ai-gpu-firewall-restore.service)" = "0:0:644"
for name in source-ai-firewall-transaction.cjs source-ai-firewall-policy.cjs source-ai-firewall-audit.cjs; do
  test "$(stat -c "%u:%g:%a" "/opt/source-ai-gpu/$name")" = "0:0:644"
done

# Check that the service identity can read its credentials and validate the
# real TLS chain/config without opening a listening socket.
mapfile -t proxy_env < <(grep "^SOURCE_AI_GPU_" /etc/source-ai-gpu/proxy.env)
runuser -u source-ai-gpu -- env "${proxy_env[@]}" /usr/bin/node /opt/source-ai-gpu/source-ai-reverse-proxy.cjs --check

# Static systemd validation only: the systemd manager is intentionally not
# running, and the shim records that no reload/enable/start was attempted.
systemd-analyze verify /etc/systemd/system/source-ai-gpu-proxy.service /etc/systemd/system/source-ai-gpu-firewall-restore.service
test ! -e /etc/systemd/system/multi-user.target.wants/source-ai-gpu-proxy.service
test ! -e /etc/systemd/system/multi-user.target.wants/source-ai-gpu-firewall-restore.service
if grep -Eiq "daemon-reload|enable|start|restart|stop" /run/source-ai-systemctl.log; then
  printf "unexpected_service_activation\n" >&2
  exit 1
fi
if ss -H -ltn | grep -Eq "(:18443)([[:space:]]|$)"; then
  printf "proxy_unexpectedly_listening\n" >&2
  exit 1
fi

# A repeated installation must fail closed and preserve the first installation.
before="$(sha256sum /etc/systemd/system/source-ai-gpu-proxy.service | cut -d" " -f1)"
before_firewall="$(sha256sum /etc/systemd/system/source-ai-gpu-firewall-restore.service | cut -d" " -f1)"
if /usr/bin/node /opt/source-ai-bootstrap/source-ai-install-disabled.cjs --install-disabled "$snapshot" "$manifest_hash" >/run/source-ai-repeat-install.out 2>&1; then
  printf "repeat_install_unexpectedly_succeeded\n" >&2
  exit 1
fi
after="$(sha256sum /etc/systemd/system/source-ai-gpu-proxy.service | cut -d" " -f1)"
after_firewall="$(sha256sum /etc/systemd/system/source-ai-gpu-firewall-restore.service | cut -d" " -f1)"
test "$before" = "$after"
test "$before_firewall" = "$after_firewall"

printf "SOURCE-04AA-001 isolated root install acceptance: PASS\n"
printf "root_snapshot=verified\n"
printf "dedicated_account=verified\n"
printf "file_ownership_and_modes=verified\n"
printf "service_config_check=verified\n"
printf "systemd_unit_syntax=verified\n"
printf "service_activation=not_performed\n"
printf "firewall_changes=not_performed\n"
CONTAINER
)"
printf '%s\n' "$output"
grep -Fxq 'SOURCE-04AA-001 isolated root install acceptance: PASS' <<< "$output"
