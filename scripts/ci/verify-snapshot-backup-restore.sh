#!/usr/bin/env bash
# Disposable CI database only. Never run against production.
set -euo pipefail
umask 077
d="$(mktemp -d)"
cid=''
cleanup(){
 if [[ -n "$cid" ]]; then docker rm -f -v "$cid" >/dev/null 2>&1 || true; fi
 rm -rf -- "$d"
}
trap cleanup EXIT
db(){ docker compose --env-file .env -f infra/compose.yaml exec -T postgres psql -X -U smart_collection -d smart_collection -v ON_ERROR_STOP=1 "$@"; }
tool(){ bash scripts/ops/snapshot-backup-restore.sh "$@"; }
test "$(db -Atc 'SELECT count(*) FROM source_storage_restore_guard WHERE quarantined_at IS NULL')" = 1
db < tests/sql/snapshot_maintenance.fixture.sql
db <<'SQL'
BEGIN;
INSERT INTO auth_sessions(id,user_id,refresh_token_hash,refresh_family_id,expires_at)
VALUES('e0000000-0000-4000-8000-000000000306','e0000000-0000-4000-8000-000000000301',encode(gen_random_bytes(32),'hex'),gen_random_uuid(),clock_timestamp()+interval '10 minutes');
INSERT INTO source_capture_jobs(owner_id,session_id,bookmark_id,request_id,source_url_sha256,operation,consent,created_at,expires_at,status,lease_id,lease_until)
VALUES('e0000000-0000-4000-8000-000000000301','e0000000-0000-4000-8000-000000000306','e0000000-0000-4000-8000-000000000302',gen_random_uuid(),
 encode(sha256(convert_to('https://article.example.org/maintenance-ci','UTF8')),'hex'),'INITIAL_CAPTURE','INITIAL_CAPTURE_PERMISSION',
 clock_timestamp()-interval '1 minute',clock_timestamp()+interval '3 minutes','POLICY_REVIEW',gen_random_uuid(),clock_timestamp()+interval '30 seconds');
COMMIT;
SQL
backup="$(tool backup standard .env "$d")"
tool verify "$backup"
# A revocation occurs AFTER the backup: the older archive cannot know it.
db -c "UPDATE source_storage_rights SET revoked_at=clock_timestamp() WHERE owner_id='e0000000-0000-4000-8000-000000000301' AND raw_content_sha256=repeat('c',64)"
mkdir "$d/tampered"
cp "$backup/archive.dump" "$backup/archive.sha256" "$d/tampered/"
printf 'tampered' >> "$d/tampered/archive.dump"
if tool verify "$d/tampered"; then echo 'corrupt archive accepted' >&2; exit 1; fi
if tool restore-isolated "$d/tampered" "$d"; then echo 'corrupt restore accepted' >&2; exit 1; fi
recovered="$(tool restore-isolated "$backup" "$d")"
tool verify "$recovered"
test "$(cat "$recovered/RESTORE_STATUS")" = QUARANTINED_RECOVERY_ONLY
# Independently restore the exported artifact in another isolated database.
cid="$(docker run --rm -d --network none -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=smart_collection postgres:17-alpine)"
ready=0
for i in $(seq 1 60); do
 if docker exec "$cid" pg_isready -h 127.0.0.1 -U postgres -d smart_collection >/dev/null 2>&1; then ready=1; break; fi
 sleep 1
done
test "$ready" = 1
docker exec -i "$cid" pg_restore -U postgres -d smart_collection --no-owner --no-acl --exit-on-error --single-transaction < "$recovered/archive.dump"
docker exec -i "$cid" psql -X -v ON_ERROR_STOP=1 -U postgres -d smart_collection <<'SQL'
DO $test$
BEGIN
 IF (SELECT count(*) FROM source_storage_restore_guard WHERE singleton AND quarantined_at IS NOT NULL)<>1
 OR EXISTS(SELECT 1 FROM content_snapshots)
 OR EXISTS(SELECT 1 FROM source_capture_jobs)
 OR NOT EXISTS(SELECT 1 FROM bookmarks WHERE id='e0000000-0000-4000-8000-000000000302')
 OR NOT EXISTS(SELECT 1 FROM source_storage_rights WHERE owner_id='e0000000-0000-4000-8000-000000000301' AND raw_content_sha256=repeat('c',64) AND revoked_at IS NULL)
 THEN RAISE EXCEPTION 'quarantined recovery artifact invalid'; END IF;
 BEGIN
  UPDATE source_storage_restore_guard SET quarantined_at=NULL;
  RAISE EXCEPTION 'guard reopened';
 EXCEPTION WHEN check_violation THEN NULL; END;
END $test$;
SQL
# The live CI source remains unchanged by the restore.
test "$(db -Atc "SELECT count(*) FROM source_capture_jobs WHERE owner_id='e0000000-0000-4000-8000-000000000301' AND status='POLICY_REVIEW' AND lease_id IS NOT NULL")" = 1
test "$(db -Atc 'SELECT count(*) FROM source_storage_restore_guard WHERE quarantined_at IS NULL')" = 1
test "$(db -Atc "SELECT count(*) FROM content_snapshots WHERE owner_id='e0000000-0000-4000-8000-000000000301'")" = 3
test "$(db -Atc "SELECT count(*) FROM source_storage_rights WHERE owner_id='e0000000-0000-4000-8000-000000000301' AND raw_content_sha256=repeat('c',64) AND revoked_at IS NOT NULL")" = 1
db -c "DELETE FROM bookmarks WHERE owner_id='e0000000-0000-4000-8000-000000000301'; DELETE FROM auth_users WHERE id='e0000000-0000-4000-8000-000000000301';"
echo 'SOURCE-03e2 PASS: checksum denial, isolated restore, stale rights quarantine, exported artifact verification and source isolation'
