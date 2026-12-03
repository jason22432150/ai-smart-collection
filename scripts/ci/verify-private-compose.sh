#!/usr/bin/env bash
# Disposable CI project only. Never use this script to test a live volume.
set -euo pipefail
cd "$(dirname "$0")/../.."
d="$(mktemp -d)"
project="collection-private-ci-$$"
export PRIVATE_ENV_FILE="$d/private.env"
compose=(docker compose --project-name "$project" --env-file "$PRIVATE_ENV_FILE" -f infra/compose.private.yaml)
cleanup(){
  if [[ -f "$PRIVATE_ENV_FILE" ]]; then
    "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  fi
  rm -rf "$d"
}
trap cleanup EXIT
umask 077
node scripts/ci/private-compose-fixture.cjs > "$PRIVATE_ENV_FILE"
node --env-file="$PRIVATE_ENV_FILE" scripts/private-deployment-preflight.cjs
"${compose[@]}" config --quiet
"${compose[@]}" up -d --build --wait --wait-timeout 120 api
for service in api redis postgres; do
  cid="$("${compose[@]}" ps -q "$service")"
  test -n "$cid"
  test "$(docker inspect --format '{{json .HostConfig.PortBindings}}' "$cid")" = '{}' || test "$(docker inspect --format '{{json .HostConfig.PortBindings}}' "$cid")" = 'null'
done
test "$(docker network inspect --format '{{.Internal}}' "${project}_backend")" = true
"${compose[@]}" exec -T api node - < tests/auth-private-compose.integration.cjs
echo 'AUTH-08c1 PASS: no published host ports and isolated backend network.'

# Extend the same disposable project with the opt-in gateway. No live cert/ACME.
export PRIVATE_GATEWAY_CADDYFILE="$d/Caddyfile.ci"
export PRIVATE_GATEWAY_HTTP_PORT=18080 PRIVATE_GATEWAY_HTTPS_PORT=18443 PRIVATE_GATEWAY_BIND=127.0.0.1
sed '/^{$PRIVATE_.*_ORIGIN} {/a\    tls internal' infra/Caddyfile.private > "$PRIVATE_GATEWAY_CADDYFILE"
test "$(grep -c 'tls internal' "$PRIVATE_GATEWAY_CADDYFILE")" = 2
compose+=(-f infra/compose.private.gateway.yaml)
"${compose[@]}" config --quiet
"${compose[@]}" up -d --wait --wait-timeout 120 api gateway
"${compose[@]}" exec -T gateway caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
for i in $(seq 1 40); do
  if "${compose[@]}" exec -T gateway cat /data/caddy/pki/authorities/local/root.crt > "$d/ca.pem" 2>/dev/null && test -s "$d/ca.pem"; then break; fi
  sleep 1
done
test -s "$d/ca.pem"
api=(curl --silent --show-error --noproxy '*' --max-time 15 --cacert "$d/ca.pem" --resolve api.example.com:18443:127.0.0.1)
web=(curl --silent --show-error --noproxy '*' --max-time 15 --cacert "$d/ca.pem" --resolve collection.example.com:18443:127.0.0.1)
url=https://api.example.com:18443
for i in $(seq 1 30); do
  if [ "$("${api[@]}" -o /dev/null -w '%{http_code}' "$url/api/v1/me" 2>/dev/null || true)" = 401 ]; then break; fi
  sleep 1
done
test "$("${api[@]}" -o /dev/null -w '%{http_code}' "$url/api/v1/me")" = 401
test "$("${api[@]}" -o /dev/null -w '%{http_code}' "$url/health")" = 404
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d '{}' "$url/api/v1/auth/web/google/begin")" = 404
test "$("${web[@]}" -o /dev/null -w '%{http_code}' https://collection.example.com:18443/)" = 503
test "$(curl --silent --noproxy '*' --resolve api.example.com:18080:127.0.0.1 -o /dev/null -w '%{http_code}' http://api.example.com:18080/api/v1/me)" = 308
for service in api postgres redis; do
  cid="$("${compose[@]}" ps -q "$service")"
  test "$(docker inspect --format '{{json .HostConfig.PortBindings}}' "$cid")" = '{}' || test "$(docker inspect --format '{{json .HostConfig.PortBindings}}' "$cid")" = 'null'
done
test "$(docker network inspect --format '{{.Internal}}' "${project}_ingress")" = true
test "$(docker network inspect --format '{{.Internal}}' "${project}_backend")" = true
gateway_id="$("${compose[@]}" ps -q gateway)"
test "$(docker inspect --format '{{len .NetworkSettings.Networks}}' "$gateway_id")" = 2
"${compose[@]}" exec -T api node - < tests/auth-private-gateway-fixture.cjs
"${compose[@]}" exec -T api cat /tmp/collection-gateway-ci-account > "$d/account.json"
node -e 'const {email,password}=JSON.parse(require("fs").readFileSync(process.argv[1]));process.stdout.write(JSON.stringify({email,password,deviceLabel:"Gateway CI"}))' "$d/account.json" > "$d/login.json"
test "$("${api[@]}" -o "$d/session.json" -w '%{http_code}' -H 'Content-Type: application/json' -H 'X-Collection-Client-IP: 203.0.113.42' -H 'X-Forwarded-For: 203.0.113.42' -H 'Forwarded: for=203.0.113.42' --data-binary @"$d/login.json" "$url/api/v1/auth/login")" = 200
node -e 'const t=JSON.parse(require("fs").readFileSync(process.argv[1])).accessToken;if(!t)process.exit(1);process.stdout.write("Authorization: Bearer "+t+"\n")' "$d/session.json" > "$d/auth-header"
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H @"$d/auth-header" "$url/api/v1/me")" = 200
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H @"$d/auth-header" -H 'Content-Type: application/json' -d '{"url":"https://example.test/gateway-ci"}' "$url/api/v1/bookmarks")" = 201
"${compose[@]}" exec -T api node - < tests/auth-private-gateway-check.cjs
