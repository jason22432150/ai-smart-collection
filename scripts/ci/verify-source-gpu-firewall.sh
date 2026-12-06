#!/usr/bin/env bash
set -euo pipefail
# Only run on a disposable GitHub-hosted Linux VM. All nft rules are in a
# dedicated network namespace; the runner's default ruleset is untouched.
test "$EUID" -eq 0
test "$GITHUB_ACTIONS" = true
test "$RUNNER_ENVIRONMENT" = github-hosted
test "$#" -eq 2
root="$(realpath "$1")"
nodebin="$(realpath "$2")"
tmp="$(mktemp -d)"
server="sagpu-s-$$"
client="sagpu-c-$$"
other="sagpu-o-$$"
server_pid=''
tls_pid=''
maintenance_identity_created=0
created=()
cleanup() {
  rc=$?
  trap - EXIT
  if [ -n "$tls_pid" ]; then kill "$tls_pid" 2>/dev/null || true; wait "$tls_pid" 2>/dev/null || true; fi
  if [ -n "$server_pid" ]; then kill "$server_pid" 2>/dev/null || true; wait "$server_pid" 2>/dev/null || true; fi
  for ns in "$server" "$client" "$other"; do
    if printf '%s\n' "${created[@]}" | grep -Fxq "$ns"; then ip netns del "$ns" || true; fi
  done
  rm -rf -- "$tmp"
  if [ "$maintenance_identity_created" = 1 ]; then
    rm -rf -- /run/source-ai-gpu
    userdel source-ai-gpu >/dev/null 2>&1 || true
    groupdel source-ai-gpu >/dev/null 2>&1 || true
  fi
  exit "$rc"
}
trap cleanup EXIT
if getent passwd source-ai-gpu >/dev/null 2>&1 || getent group source-ai-gpu >/dev/null 2>&1; then
  echo "source-ai-gpu service identity unexpectedly exists on disposable runner" >&2
  exit 1
fi
maintenance_identity_created=1
useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin source-ai-gpu
for ns in "$server" "$client" "$other"; do
  ip netns add "$ns"
  created+=("$ns")
  ip -n "$ns" link set lo up
done
# Create each veth directly inside the two namespaces, not in host networking.
ip -n "$server" link add gpuin0 type veth peer name worker0 netns "$client"
ip -n "$server" link add gpuout0 type veth peer name outsider0 netns "$other"
ip -n "$server" addr add 192.168.250.1/24 dev gpuin0
ip -n "$server" addr add 192.168.250.4/24 dev gpuin0
ip -n "$client" addr add 192.168.250.2/24 dev worker0
ip -n "$client" addr add 192.168.250.3/24 dev worker0
ip -n "$server" addr add 192.168.251.1/24 dev gpuout0
ip -n "$other" addr add 192.168.251.2/24 dev outsider0
ip -n "$server" -6 addr add fd00:250::1/64 dev gpuin0 nodad
ip -n "$client" -6 addr add fd00:250::2/64 dev worker0 nodad
ip -n "$server" link set gpuin0 up
ip -n "$server" link set gpuout0 up
ip -n "$client" link set worker0 up
ip -n "$other" link set outsider0 up
"$nodebin" "$root/infra/gpu/source-ai-firewall-policy.cjs" --render 192.168.250.1 192.168.250.2 gpuin0 18443 18080 > "$tmp/policy.nft"
ip netns exec "$server" nft --check --file "$tmp/policy.nft"
cat > "$tmp/listen.py" <<'PY'
import socket, selectors, sys
s = selectors.DefaultSelector()
for fam, host in [(socket.AF_INET, '0.0.0.0'), (socket.AF_INET6, '::')]:
    for port in [18443, 18080, 18081]:
        listener = socket.socket(fam, socket.SOCK_STREAM)
        if fam == socket.AF_INET6:
            listener.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind((host, port))
        listener.listen(16)
        s.register(listener, selectors.EVENT_READ)
with open(sys.argv[1], 'x') as f:
    f.write('ready\n')
while True:
    for key, _ in s.select():
        conn, _ = key.fileobj.accept()
        with conn:
            conn.sendall(b'OK')
PY
cat > "$tmp/probe.py" <<'PY'
import socket, sys
host, port, source, expected = sys.argv[1:]
fam = socket.AF_INET6 if ':' in host else socket.AF_INET
with socket.socket(fam, socket.SOCK_STREAM) as s:
    s.settimeout(1.5)
    if source != '-':
        s.bind((source, 0))
    try:
        s.connect((host, int(port)))
    except TimeoutError:
        if expected == 'drop':
            sys.exit(0)
        raise
    if expected != 'allow':
        raise RuntimeError('unexpected permitted TCP connection')
    assert s.recv(2) == b'OK'
PY
ip netns exec "$server" python3 "$tmp/listen.py" "$tmp/ready" &
server_pid=$!
for i in $(seq 1 50); do
  if [ -f "$tmp/ready" ]; then break; fi
  kill -0 "$server_pid"
  sleep 0.1
done
test -f "$tmp/ready"
probe() {
  ns="$1"; shift
  ip netns exec "$ns" python3 "$tmp/probe.py" "$@"
}
# Establish connectivity before installing rules; a failed network fixture
# cannot masquerade as a successful firewall rejection.
probe "$client" 192.168.250.1 18443 192.168.250.2 allow
probe "$client" 192.168.250.1 18443 192.168.250.3 allow
probe "$client" 192.168.250.4 18443 192.168.250.2 allow
probe "$other" 192.168.251.1 18443 - allow
probe "$client" fd00:250::1 18443 - allow
probe "$client" 192.168.250.1 18080 - allow
probe "$client" fd00:250::1 18080 - allow
ip netns exec "$server" nft --file "$tmp/policy.nft"
ip netns exec "$server" nft list table inet source_ai_gpu
probe "$client" 192.168.250.1 18443 192.168.250.2 allow
probe "$client" 192.168.250.1 18443 192.168.250.3 drop
probe "$client" 192.168.250.4 18443 192.168.250.2 drop
probe "$other" 192.168.251.1 18443 - drop
probe "$client" fd00:250::1 18443 - drop
probe "$client" 192.168.250.1 18080 - drop
probe "$client" fd00:250::1 18080 - drop
probe "$server" 127.0.0.1 18080 - allow
probe "$server" ::1 18080 - allow
probe "$client" 192.168.250.1 18081 - allow
probe "$other" 192.168.251.1 18081 - allow
# Delete only the dedicated table, inside the isolated namespace.
ip netns exec "$server" nft delete table inet source_ai_gpu
probe "$client" 192.168.250.1 18080 - allow
probe "$client" 192.168.250.1 18443 192.168.250.3 allow

# SOURCE-04AC-003 transaction acceptance remains inside this disposable namespace.
kill "$server_pid" 2>/dev/null || true
wait "$server_pid" 2>/dev/null || true
server_pid=''
cat > "$tmp/loopback-listen.py" <<'PY'
import socket, selectors, sys
sel = selectors.DefaultSelector()
listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
listener.bind(('127.0.0.1', 18080))
listener.listen(16)
sel.register(listener, selectors.EVENT_READ)
with open(sys.argv[1], 'x') as f:
    f.write('ready\n')
while True:
    for key, _ in sel.select():
        conn, _ = key.fileobj.accept()
        with conn:
            conn.sendall(b'OK')
PY
ip netns exec "$server" python3 "$tmp/loopback-listen.py" "$tmp/loopback-ready" &
server_pid=$!
for i in $(seq 1 50); do
  if [ -f "$tmp/loopback-ready" ]; then break; fi
  kill -0 "$server_pid"
  sleep 0.1
done
test -f "$tmp/loopback-ready"
policy_sha="$(sha256sum "$tmp/policy.nft" | awk '{print $1}')"
ip netns exec "$server" "$nodebin" "$root/infra/gpu/source-ai-firewall-transaction.cjs" \
  --apply 192.168.250.1 192.168.250.2 gpuin0 18443 18080 \
  "$policy_sha" APPLY-SOURCE-AI-GPU-FIREWALL "$tmp/state-drift"
ip netns exec "$server" nft add rule inet source_ai_gpu gpu_input tcp dport 18081 counter drop
if ip netns exec "$server" "$nodebin" "$root/infra/gpu/source-ai-firewall-transaction.cjs" --rollback "$tmp/state-drift"; then
  echo "drifted firewall rollback unexpectedly succeeded" >&2
  exit 1
fi
ip netns exec "$server" nft list table inet source_ai_gpu | grep -F 'tcp dport 18081'
ip netns exec "$server" nft delete table inet source_ai_gpu
rm -rf -- "$tmp/state-drift"
ip netns exec "$server" "$nodebin" "$root/infra/gpu/source-ai-firewall-transaction.cjs" \
  --apply 192.168.250.1 192.168.250.2 gpuin0 18443 18080 \
  "$policy_sha" APPLY-SOURCE-AI-GPU-FIREWALL "$tmp/state-clean"
ip netns exec "$server" "$nodebin" "$root/infra/gpu/source-ai-firewall-transaction.cjs" --status "$tmp/state-clean" | grep -F '"status":"active"'
ip netns exec "$server" nft delete table inet source_ai_gpu
ip netns exec "$server" "$nodebin" "$root/infra/gpu/source-ai-firewall-transaction.cjs" --status "$tmp/state-clean" | grep -F '"status":"missing"'
ip netns exec "$server" "$nodebin" "$root/infra/gpu/source-ai-firewall-transaction.cjs" --restore "$tmp/state-clean" | grep -F '"restored":true'
ip netns exec "$server" "$nodebin" "$root/infra/gpu/source-ai-firewall-transaction.cjs" --status "$tmp/state-clean" | grep -F '"status":"active"'
printf 'SOURCE-04AC-004 isolated nftables runtime restore acceptance: PASS\n'
cat > "$tmp/tls-listen.py" <<'PY'
import socket, selectors, sys
sel = selectors.DefaultSelector()
listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
listener.bind(('0.0.0.0', 18443))
listener.listen(16)
sel.register(listener, selectors.EVENT_READ)
with open(sys.argv[1], 'x') as f:
    f.write('ready\n')
while True:
    for key, _ in sel.select():
        conn, _ = key.fileobj.accept()
        with conn:
            conn.sendall(b'OK')
PY
ip netns exec "$server" python3 "$tmp/tls-listen.py" "$tmp/tls-ready" &
tls_pid=$!
for i in $(seq 1 50); do
  if [ -f "$tmp/tls-ready" ]; then break; fi
  kill -0 "$tls_pid"
  sleep 0.1
done
test -f "$tmp/tls-ready"
probe "$client" 192.168.250.1 18443 192.168.250.2 allow
probe "$client" 192.168.250.1 18443 192.168.250.3 drop
ip netns exec "$server" "$nodebin" "$root/infra/gpu/source-ai-firewall-transaction.cjs" --rollback "$tmp/state-clean"
ip netns exec "$server" "$nodebin" "$root/infra/gpu/source-ai-firewall-transaction.cjs" --status "$tmp/state-clean" | grep -F '"status":"rolled_back"'
if ip netns exec "$server" nft list ruleset | grep -Fq 'source_ai_gpu'; then exit 1; fi
probe "$client" 192.168.250.1 18443 192.168.250.3 allow
kill "$tls_pid" 2>/dev/null || true
wait "$tls_pid" 2>/dev/null || true
tls_pid=''
printf 'SOURCE-04AC-003 isolated nftables transaction and rollback acceptance: PASS\n'

printf 'SOURCE-04AC-001 isolated nftables ingress acceptance: PASS\n'
