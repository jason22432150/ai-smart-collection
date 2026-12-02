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
