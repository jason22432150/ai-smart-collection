#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
d="$(mktemp -d)"
tag="collection-egress-validation:ci-$$"
anchor=; peer=
cleanup(){
 if [ -n "$peer" ]; then docker rm -f "$peer" >/dev/null 2>&1 || true; fi
 if [ -n "$anchor" ]; then docker rm -f "$anchor" >/dev/null 2>&1 || true; fi
 docker image rm "$tag" >/dev/null 2>&1 || true
 rm -rf "$d"
}
trap cleanup EXIT
# This is a disposable Linux Docker CI fixture, never a production installer.
test "${GITHUB_ACTIONS:-}" = true
test "$(uname -s)" = Linux
command -v nft >/dev/null
mkdir "$d/peer"
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 1 -subj '/CN=Docker Egress CI Root' \
 -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign' \
 -keyout "$d/ca.key" -out "$d/ca.crt" >/dev/null 2>&1
openssl req -new -newkey rsa:2048 -nodes -sha256 -subj '/CN=article.example.org' \
 -keyout "$d/peer/server.key" -out "$d/server.csr" >/dev/null 2>&1
printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:article.example.org\n' > "$d/server.ext"
openssl x509 -req -in "$d/server.csr" -CA "$d/ca.crt" -CAkey "$d/ca.key" -CAcreateserial \
 -days 1 -sha256 -extfile "$d/server.ext" -out "$d/peer/server.crt" >/dev/null 2>&1
# Only ephemeral fixture certificates; the CA private key stays on CI host.
chmod 755 "$d/peer"
chmod 644 "$d/ca.crt" "$d/peer/server.crt" "$d/peer/server.key"
docker build -f infra/source-egress/Dockerfile.validation -t "$tag" .
common=(--user 1000:1000 --cap-drop ALL --security-opt no-new-privileges:true --read-only --pids-limit 64 --memory 192m --cpus 0.5)
anchor="$(docker run -d --network none "${common[@]}" "$tag")"
peer="$(docker run -d --network none "${common[@]}" --tmpfs /tmp:rw,noexec,nosuid,nodev,size=1m --mount "type=bind,src=$d/peer,dst=/fixture,readonly" "$tag")"
ap="$(docker inspect --format '{{.State.Pid}}' "$anchor")"
pp="$(docker inspect --format '{{.State.Pid}}' "$peer")"
test "$ap" -gt 1 && test "$pp" -gt 1
hostns="$(readlink /proc/self/ns/net)"
ans="$(sudo readlink /proc/$ap/ns/net)"
pns="$(sudo readlink /proc/$pp/ns/net)"
test "$ans" != "$hostns" && test "$pns" != "$hostns" && test "$ans" != "$pns"
a(){ sudo nsenter -t "$ap" -n -- "$@"; }
p(){ sudo nsenter -t "$pp" -n -- "$@"; }
# Check both namespaces before any network administration.
test "$(docker inspect --format '{{.HostConfig.NetworkMode}}' "$anchor")" = none
test "$(docker inspect --format '{{.HostConfig.NetworkMode}}' "$peer")" = none
test "$(a ip -o link show | wc -l)" -eq 1
test "$(p ip -o link show | wc -l)" -eq 1
p ip link set lo up
a ip link set lo up
p ip link add egress-peer type veth peer name egress-client
p ip link set egress-client netns "$ap"
p ip addr add 198.18.0.1/30 dev egress-peer
p ip link set egress-peer up
a ip addr add 198.18.0.2/30 dev egress-client
a ip link set egress-client up
p sysctl -w net.ipv4.ip_unprivileged_port_start=0 >/dev/null
for addr in 93.184.216.34 93.184.216.35 10.20.30.1 169.254.169.254; do
 p ip addr add "$addr/32" dev lo
 a ip route add "$addr/32" via 198.18.0.1
done
for fn in a p; do
 test -z "$("$fn" ip -4 route show default)"
 test -z "$("$fn" ip -6 route show default)"
done
docker exec -d "$peer" node fixture.cjs serve
for i in $(seq 1 50); do
 if docker exec "$peer" test -f /tmp/ready; then break; fi
 sleep 0.1
done
docker exec "$peer" test -f /tmp/ready
# A trusted disposable probe first confirms targets really are reachable.
probe(){
 docker run --rm --network "container:$anchor" "${common[@]}" \
  --mount "type=bind,src=$d/ca.crt,dst=/fixture-ca.crt,readonly" \
  -e NODE_EXTRA_CA_CERTS=/fixture-ca.crt "$tag" node fixture.cjs "$1"
}
probe baseline
docker run --rm --network none "${common[@]}" "$tag" node fixture.cjs rules > "$d/rules.nft"
test "$(sudo readlink /proc/$ap/ns/net)" = "$ans"
a nft -c -f "$d/rules.nft"
a nft -f "$d/rules.nft"
# Compare the installed, stateless table before and after the probe.
a nft -s list table inet collection_egress > "$d/installed.nft"
test -s "$d/installed.nft"
test "$(grep -c 'policy drop' "$d/installed.nft")" -eq 3
grep -F '93.184.216.34' "$d/installed.nft" >/dev/null
grep -F 'tcp dport 443' "$d/installed.nft" >/dev/null
test "$(sudo readlink /proc/$ap/ns/net)" = "$ans"
probe filtered
a nft -s list table inet collection_egress > "$d/after.nft"
cmp "$d/installed.nft" "$d/after.nft"
echo 'SOURCE-04b2d3d PASS: isolated Docker namespace, real TLS and unchanged kernel firewall'
