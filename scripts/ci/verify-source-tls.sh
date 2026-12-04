#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
d="$(mktemp -d)"
trap 'rm -rf "$d"' EXIT
umask 077
# Ephemeral test trust anchor; never install in host or application trust store.
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 1 \
 -subj '/CN=Collection TLS CI Root' \
 -addext 'basicConstraints=critical,CA:TRUE' \
 -addext 'keyUsage=critical,keyCertSign,cRLSign' \
 -keyout "$d/ca.key" -out "$d/ca.crt" >/dev/null 2>&1
for name in valid wrong-host; do
 host=article.example.org
 if [ "$name" = wrong-host ]; then host=other.example.org; fi
 openssl req -new -newkey rsa:2048 -nodes -sha256 -subj "/CN=$host" \
  -keyout "$d/$name.key" -out "$d/$name.csr" >/dev/null 2>&1
 printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:%s\n' "$host" > "$d/$name.ext"
 openssl x509 -req -in "$d/$name.csr" -CA "$d/ca.crt" -CAkey "$d/ca.key" -CAcreateserial \
  -days 1 -sha256 -extfile "$d/$name.ext" -out "$d/$name.crt" >/dev/null 2>&1
done
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 1 \
 -subj '/CN=article.example.org' -addext 'subjectAltName=DNS:article.example.org' \
 -keyout "$d/untrusted.key" -out "$d/untrusted.crt" >/dev/null 2>&1
node_bin="$(command -v node)"
# A fresh namespace has no host interfaces, external routes, or default gateway.
# Use a public-looking fixture address ONLY on its own loopback interface;
# the production private-IP policy is not altered to accommodate the test.
sudo unshare --net -- bash -euc '
 ip link set lo up
 ip addr add 93.184.216.34/32 dev lo
 test "$(ip -o link show | wc -l)" -eq 1
 test -z "$(ip -4 route show default)"
 test -z "$(ip -6 route show default)"
 export NODE_EXTRA_CA_CERTS="$1/ca.crt"
 export SOURCE_TLS_FIXTURE_DIR="$1"
 unset NODE_TLS_REJECT_UNAUTHORIZED
 exec "$2" --test tests/source-tls.integration.cjs
' source-tls "$d" "$node_bin"
