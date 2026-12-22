#!/usr/bin/env bash
# 對齊 .github/workflows/ci.yml 的 api-integration job。只在一次性 Origin／CI Docker 環境執行。
set -euo pipefail
cd "$(dirname "$0")/../.."

compose=(docker compose --env-file .env -f infra/compose.yaml)
cleanup() {
  "${compose[@]}" --profile snapshot-maintenance down -v --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT

printf 'POSTGRES_PASSWORD=ci_local_password_not_for_production_12345\nDEMO_BEARER_TOKEN=ci_local_test_only_bearer_token_0123456789\nALLOW_DEMO_AUTH=true\n' > .env

docker compose --env-file .env -f infra/compose.yaml --profile snapshot-maintenance config --quiet
private_fixture="$(mktemp)"
node scripts/ci/private-compose-fixture.cjs > "$private_fixture"
docker compose --env-file "$private_fixture" -f infra/compose.private.yaml --profile snapshot-maintenance --profile auth-operator config --quiet
rm -f "$private_fixture"

bash scripts/ci/seed-legacy-postgres.sh
docker compose --env-file .env -f infra/compose.yaml up --build -d

export CI_RUNTIME_DB_PASSWORD
CI_RUNTIME_DB_PASSWORD="$(openssl rand -hex 32)"
db=(docker compose --env-file .env -f infra/compose.yaml exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection)
docker compose --env-file .env -f infra/compose.yaml exec -T -e CI_RUNTIME_DB_PASSWORD postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection <<'SQL'
\getenv runtime_password CI_RUNTIME_DB_PASSWORD
SET password_encryption='scram-sha-256';
ALTER ROLE collection_api_runtime LOGIN PASSWORD :'runtime_password';
SQL
docker compose --env-file .env -f infra/compose.yaml exec -T -e CI_RUNTIME_DB_PASSWORD api node - < tests/api-runtime-role.integration.cjs
"${db[@]}" -c "ALTER ROLE collection_api_runtime NOLOGIN PASSWORD NULL" >/dev/null

DEMO_BEARER_TOKEN=ci_local_test_only_bearer_token_0123456789 API_BASE_URL=http://127.0.0.1:3000 \
  node --test tests/api.integration.test.cjs

psql_smoke() {
  docker compose --env-file .env -f infra/compose.yaml exec -T postgres psql -U smart_collection -d smart_collection -v ON_ERROR_STOP=1 < "$1"
}
api_test() {
  docker compose --env-file .env -f infra/compose.yaml exec -T api node - < "$1"
}

psql_smoke tests/sql/auth_identity.smoke.sql
api_test tests/auth-session.integration.cjs
api_test tests/auth-email-verification.integration.cjs
api_test tests/auth-email-password.integration.cjs
api_test tests/auth-email-activation.integration.cjs
api_test tests/auth-password-reset.integration.cjs
node tests/auth-rate-limit.redis.integration.cjs
api_test tests/auth-mail-queue.integration.cjs
api_test tests/auth-password-policy.integration.cjs
api_test tests/auth-email-login.integration.cjs
api_test tests/auth-access-token.integration.cjs
api_test tests/auth-session-manager.integration.cjs
api_test tests/auth-session-logout.integration.cjs
api_test tests/auth-security-events.integration.cjs
api_test tests/auth-retention.integration.cjs
api_test tests/auth-token-issuance.integration.cjs
api_test tests/auth-session-delivery.integration.cjs
api_test tests/auth-oidc-attempt.integration.cjs
api_test tests/auth-google-oidc.integration.cjs
api_test tests/auth-oidc-login.integration.cjs
api_test tests/auth-invitations.integration.cjs
api_test tests/auth-invited-email.integration.cjs
api_test tests/auth-admission.integration.cjs
api_test tests/auth-operator.integration.cjs
api_test tests/auth-reauth.integration.cjs
api_test tests/auth-google-link.integration.cjs
api_test tests/auth-email-link.integration.cjs
api_test tests/auth-unlink.integration.cjs
api_test tests/auth-ephemeral-retention.integration.cjs
api_test tests/auth-eligibility.integration.cjs
psql_smoke tests/sql/bookmark_ownership.smoke.sql
api_test tests/bookmark-jwt-preview.integration.cjs
api_test tests/auth-native-http.integration.cjs

tls_dir="$(mktemp -d)"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -addext subjectAltName=DNS:localhost -keyout "$tls_dir/key.pem" -out "$tls_dir/cert.pem" 2>/dev/null
export AUTH_TEST_TLS_KEY_B64 AUTH_TEST_TLS_CERT_B64
AUTH_TEST_TLS_KEY_B64="$(base64 -w0 "$tls_dir/key.pem")"
AUTH_TEST_TLS_CERT_B64="$(base64 -w0 "$tls_dir/cert.pem")"
docker compose --env-file .env -f infra/compose.yaml exec -T -e AUTH_TEST_TLS_KEY_B64 -e AUTH_TEST_TLS_CERT_B64 api node - < tests/auth-invite-http.integration.cjs
api_test tests/auth-google-http.integration.cjs
docker compose --env-file .env -f infra/compose.yaml exec -T -e AUTH_TEST_TLS_KEY_B64 -e AUTH_TEST_TLS_CERT_B64 api sh -c 'd="$(mktemp -d)"; trap "rm -rf \"$d\"" EXIT; printf "%s" "$AUTH_TEST_TLS_CERT_B64" | base64 -d > "$d/cert.pem"; NODE_EXTRA_CA_CERTS="$d/cert.pem" node -' < tests/auth-email-link-http.integration.cjs
rm -rf "$tls_dir"

cross_dir="$(mktemp -d)"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=127.0.0.1 -addext subjectAltName=IP:127.0.0.1 -keyout "$cross_dir/key.pem" -out "$cross_dir/cert.pem" 2>/dev/null
AUTH_TEST_TLS_KEY_B64="$(base64 -w0 "$cross_dir/key.pem")"
AUTH_TEST_TLS_CERT_B64="$(base64 -w0 "$cross_dir/cert.pem")"
tar -cf - apps/web/server/lib apps/mobile/src/auth-client.ts apps/mobile/src/share-utils.ts tests/auth-cross-platform.integration.cjs | docker compose --env-file .env -f infra/compose.yaml exec -T -e AUTH_TEST_TLS_KEY_B64 -e AUTH_TEST_TLS_CERT_B64 api sh -ec 'd="$(mktemp -d)"; trap "rm -rf \"$d\"" EXIT; tar -xf - -C "$d"; printf "%s" "$AUTH_TEST_TLS_KEY_B64" | base64 -d > "$d/key.pem"; printf "%s" "$AUTH_TEST_TLS_CERT_B64" | base64 -d > "$d/cert.pem"; AUTH_CROSS_PLATFORM_DIR="$d" NODE_EXTRA_CA_CERTS="$d/cert.pem" node --experimental-strip-types - < "$d/tests/auth-cross-platform.integration.cjs"'
rm -rf "$cross_dir"

api_test tests/auth-private-runtime.integration.cjs
psql_smoke tests/sql/content_snapshots.smoke.sql
psql_smoke tests/sql/source_storage_rights.smoke.sql
bash scripts/ci/verify-snapshot-backup-restore.sh

tar -cf - apps/api/src/source-capture-grant.cjs apps/api/src/source-web-capture.cjs apps/api/src/source-snapshot-writer.cjs apps/api/src/source-snapshot-reader.cjs apps/api/src/source-snapshot-retention.cjs apps/api/src/source-storage-rights.cjs apps/api/src/source-article.cjs apps/api/src/source-resolver.cjs apps/api/src/auth-eligibility.cjs apps/api/src/url.cjs tests/source-snapshot-writer.integration.cjs | docker compose --env-file .env -f infra/compose.yaml exec -T api sh -ec 'd="$(mktemp -d)"; trap "rm -rf \"$d\"" EXIT; tar -xf - -C "$d"; SOURCE_TEST_DISPOSABLE=1 SOURCE_TEST_DIR="$d/apps/api/src" NODE_PATH=/workspace/node_modules:/workspace/apps/api/node_modules node - < "$d/tests/source-snapshot-writer.integration.cjs"'

printf 'SNAPSHOT_MAINTENANCE_DB_PASSWORD=%s\n' "$(openssl rand -hex 32)" >> .env
docker compose --env-file .env -f infra/compose.yaml --profile snapshot-maintenance run --rm --no-deps -T snapshot-maintenance-provision
docker compose --env-file .env -f infra/compose.yaml --profile snapshot-maintenance run --rm --no-deps --build -T snapshot-maintenance node - < tests/snapshot-maintenance-role.integration.cjs
docker compose --env-file .env -f infra/compose.yaml exec -T postgres psql -U smart_collection -d smart_collection -v ON_ERROR_STOP=1 < tests/sql/snapshot_maintenance.fixture.sql
docker compose --env-file .env -f infra/compose.yaml --profile snapshot-maintenance run --rm --no-deps --build -T snapshot-maintenance node apps/api/dist/source-snapshot-maintenance.cjs --once > /tmp/snapshot-maintenance-once.log
cat /tmp/snapshot-maintenance-once.log
grep -Fq '"event":"snapshot_maintenance_cycle","expired":1,"revoked":1,"aiJobs":0,"busy":0,"failed":0,"attempted":3' /tmp/snapshot-maintenance-once.log
docker compose --env-file .env -f infra/compose.yaml exec -T postgres psql -U smart_collection -d smart_collection -v ON_ERROR_STOP=1 < tests/sql/snapshot_maintenance.verify.sql
docker compose --env-file .env -f infra/compose.yaml --profile snapshot-maintenance up -d --no-deps snapshot-maintenance
ready=0
for _ in $(seq 1 30); do
  if docker compose --env-file .env -f infra/compose.yaml --profile snapshot-maintenance logs --no-color snapshot-maintenance | grep -Fq '"event":"snapshot_maintenance_cycle","expired":0,"revoked":0,"aiJobs":0,"busy":0,"failed":0,"attempted":3'; then
    ready=1
    break
  fi
  sleep 1
done
test "$ready" -eq 1
docker compose --env-file .env -f infra/compose.yaml --profile snapshot-maintenance stop -t 45 snapshot-maintenance
id="$(docker compose --env-file .env -f infra/compose.yaml --profile snapshot-maintenance ps -aq snapshot-maintenance)"
test "$(docker inspect --format '{{.State.ExitCode}}' "$id")" = 0
docker compose --env-file .env -f infra/compose.yaml --profile snapshot-maintenance logs --no-color snapshot-maintenance | grep -Fq '"event":"snapshot_maintenance_stopped"'

DEMO_BEARER_TOKEN=ci_local_test_only_bearer_token_0123456789 API_BASE_URL=http://127.0.0.1:3000 \
  bash scripts/ci/verify-migration-restart.sh
DEMO_BEARER_TOKEN=ci_local_test_only_bearer_token_0123456789 API_BASE_URL=http://127.0.0.1:3000 \
  node --test tests/api.after-restart.test.cjs

psql_smoke tests/sql/content_snapshots.smoke.sql
result="$(docker compose --env-file .env -f infra/compose.yaml exec -T postgres psql -U smart_collection -d smart_collection -v ON_ERROR_STOP=1 -Atc "SELECT count(*) FROM source_storage_restore_guard WHERE singleton=true AND quarantined_at IS NOT NULL")"
test "$result" = 1
psql_smoke tests/sql/source_storage_rights.smoke.sql
psql_smoke tests/sql/bookmark_ownership.smoke.sql
psql_smoke tests/sql/auth_identity.after-restart.sql
psql_smoke tests/sql/auth_email.after-restart.sql
psql_smoke tests/sql/auth_security_events.after-restart.sql

echo "Origin api-integration checks: PASS"
