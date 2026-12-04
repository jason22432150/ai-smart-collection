#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
d="$(mktemp -d)"
trap 'rm -rf "$d"' EXIT
node_bin="$(command -v node)"
command -v nft >/dev/null
# Never apply policy on the host, API network or a production namespace.
sudo unshare --net -- bash -euc '
 node_bin="$1"; d="$2"; uid="$3"; gid="$4"
 client_pid=; server_pid=
 cleanup(){
  if [ -n "$server_pid" ]; then kill "$server_pid" 2>/dev/null || true; wait "$server_pid" 2>/dev/null || true; fi
  if [ -n "$client_pid" ]; then kill "$client_pid" 2>/dev/null || true; wait "$client_pid" 2>/dev/null || true; fi
 }
 trap cleanup EXIT
 test "$(ip -o link show | wc -l)" -eq 1
 test -z "$(ip -4 route show default)"
 test -z "$(ip -6 route show default)"
 ip link set lo up
 for addr in 93.184.216.34 93.184.216.35 10.20.30.1 169.254.169.254; do ip addr add "$addr/32" dev lo; done
 unshare --net -- sleep 180 & client_pid=$!
 for i in $(seq 1 50); do
  if [ "$(readlink /proc/$client_pid/ns/net)" != "$(readlink /proc/self/ns/net)" ]; then break; fi
  sleep 0.1
 done
 test -n "$(readlink /proc/$client_pid/ns/net)"
 test "$(readlink /proc/$client_pid/ns/net)" != "$(readlink /proc/self/ns/net)"
 client(){ nsenter -t "$client_pid" -n -- "$@"; }
 test "$(client ip -o link show | wc -l)" -eq 1
 ip link add egress-peer type veth peer name egress-client
 ip link set egress-client netns "$client_pid"
 ip addr add 198.18.0.1/30 dev egress-peer
 ip link set egress-peer up
 ip -6 addr add fd42:504::1/64 dev egress-peer nodad
 client ip link set lo up
 client ip addr add 198.18.0.2/30 dev egress-client
 client ip link set egress-client up
 client ip -6 addr add fd42:504::2/64 dev egress-client nodad
 for addr in 93.184.216.34 93.184.216.35 10.20.30.1 169.254.169.254; do
  client ip route add "$addr/32" via 198.18.0.1
 done
 test -z "$(client ip -4 route show default)"
 test -z "$(client ip -6 route show default)"
 "$node_bin" tests/source-egress-firewall.integration.cjs serve "$d/ready" & server_pid=$!
 for i in $(seq 1 50); do test ! -f "$d/ready" || break; sleep 0.1; done
 test -f "$d/ready"
 probe(){
  client setpriv --reuid "$uid" --regid "$gid" --clear-groups --no-new-privs --bounding-set=-all --inh-caps=-all --ambient-caps=-all "$node_bin" tests/source-egress-firewall.integration.cjs probe "$1"
 }
 # Establish all forbidden fixtures are genuinely reachable before filtering.
 probe unfiltered
 "$node_bin" tests/source-egress-firewall.integration.cjs rules > "$d/rules.nft"
 client nft -c -f "$d/rules.nft"
 client nft -f "$d/rules.nft"
 client nft list table inet collection_egress
 probe filtered
' source-egress "$node_bin" "$d" "$(id -u)" "$(id -g)"
