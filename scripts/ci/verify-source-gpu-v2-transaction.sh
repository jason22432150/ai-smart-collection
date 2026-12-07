#!/usr/bin/env bash
set -euo pipefail
# Disposable hosted runner only. Network mutations occur exclusively in new netns.
test "$EUID" -eq 0
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test "$#" -eq 2
root="$(realpath "$1")"
nodebin="$(realpath "$2")"
tmp="$(mktemp -d)"
gpu="satx-g-$$"
worker="satx-w-$$"
created=()
server_pid=
cleanup() {
  rc=$?
  trap - EXIT
  if [ "$rc" -ne 0 ]; then
    for ns in "${created[@]}"; do ip netns exec "$ns" nft list ruleset || true; done
    [ ! -f "$tmp/server.log" ] || cat "$tmp/server.log"
  fi
  if [ -n "$server_pid" ]; then kill "$server_pid" 2>/dev/null || true; wait "$server_pid" 2>/dev/null || true; fi
  for ns in "${created[@]}"; do ip netns del "$ns" || true; done
  rm -rf -- "$tmp"
  exit "$rc"
}
trap cleanup EXIT
# The named account is provided only through private mount namespace fixtures.
# Do not change the runner's real passwd/group or create host accounts.
for key in source-ai-gpu 61001; do
  if getent passwd "$key" || getent group "$key"; then
    echo "fixture identity collision: $key" >&2; exit 1
  fi
done
cp /etc/passwd "$tmp/passwd"
cp /etc/group "$tmp/group"
printf 'source-ai-gpu:x:61001:61001::/nonexistent:/usr/sbin/nologin\n' >> "$tmp/passwd"
printf 'source-ai-gpu:x:61001:\n' >> "$tmp/group"
sed -E 's/^(passwd|group):.*/\1: files/' /etc/nsswitch.conf > "$tmp/nsswitch.conf"
sha256sum /etc/passwd /etc/group /etc/nsswitch.conf > "$tmp/identity-before"
nft --stateless list ruleset > "$tmp/host-before"
ip -4 route show default > "$tmp/route4-before"
ip -6 route show default > "$tmp/route6-before"
host_net="$(readlink /proc/self/ns/net)"
for ns in "$gpu" "$worker"; do
  ip netns add "$ns"
  created+=("$ns")
  ip -n "$ns" link set lo up
done
ip -n "$gpu" link add gpuin0 type veth peer name worker0 netns "$worker"
ip -n "$gpu" addr add 192.168.250.1/24 dev gpuin0
ip -n "$worker" addr add 192.168.250.2/24 dev worker0
ip -n "$gpu" link set gpuin0 up
ip -n "$worker" link set worker0 up
for ns in "$gpu" "$worker"; do
  test -z "$(ip -n "$ns" -4 route show default)"
  test -z "$(ip -n "$ns" -6 route show default)"
done
ip netns exec "$gpu" python3 -u -c 'import socket,threading; s=socket.socket(); s.bind(("127.0.0.1",18080)); s.listen(); print("READY",flush=True); threading.Event().wait()' > "$tmp/server.log" 2>&1 &
server_pid=$!
for i in $(seq 1 100); do
  if grep -Fxq READY "$tmp/server.log"; then break; fi
  kill -0 "$server_pid"
  sleep .1
done
grep -Fxq READY "$tmp/server.log"
ip netns exec "$gpu" nft add table inet ci_unrelated
# ip netns exec already creates a mount namespace. Explicitly isolate the
# additional identity mounts, and verify their scope inside the test process.
ip netns exec "$gpu" unshare --mount --propagation private bash -eu -c '
  tmp="$1"; nodebin="$2"; root="$3"; host_net="$4"
  test "$(readlink /proc/self/ns/net)" != "$host_net"
  for name in passwd group nsswitch.conf; do
    mount --bind "$tmp/$name" "/etc/$name"
    test "$(stat -c "%d:%i" "$tmp/$name")" = "$(stat -c "%d:%i" "/etc/$name")"
  done
  getent passwd source-ai-gpu
  exec "$nodebin" "$root/scripts/ci/verify-source-gpu-v2-transaction.cjs" "$root" "$tmp" "$host_net"
' bash "$tmp" "$nodebin" "$root" "$host_net"
sha256sum --check "$tmp/identity-before"
nft --stateless list ruleset > "$tmp/host-after"
cmp "$tmp/host-before" "$tmp/host-after"
ip -4 route show default > "$tmp/route4-after"
ip -6 route show default > "$tmp/route6-after"
cmp "$tmp/route4-before" "$tmp/route4-after"
cmp "$tmp/route6-before" "$tmp/route6-after"
printf 'SOURCE-04AC-009 isolated nftables V2 transaction acceptance: PASS\n'
