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
    "${compose[@]}" --profile source-review --profile source-ai down --volumes --remove-orphans >/dev/null 2>&1 || true
  fi
  rm -rf "$d"
}
trap cleanup EXIT
umask 077
node scripts/ci/private-compose-fixture.cjs > "$PRIVATE_ENV_FILE"
node --env-file="$PRIVATE_ENV_FILE" scripts/private-deployment-preflight.cjs --runtime-compose
"${compose[@]}" config --quiet
"${compose[@]}" up -d --build --wait --wait-timeout 120 api
for service in api redis postgres; do
  cid="$("${compose[@]}" ps -q "$service")"
  test -n "$cid"
  test "$(docker inspect --format '{{json .HostConfig.PortBindings}}' "$cid")" = '{}' || test "$(docker inspect --format '{{json .HostConfig.PortBindings}}' "$cid")" = 'null'
done
test "$(docker network inspect --format '{{.Internal}}' "${project}_backend")" = true
"${compose[@]}" exec -T api node - < tests/auth-private-compose.integration.cjs
# Exact fixture IDs are cleaned by the disposable DB administrator, not API.
# Administrator-only evidence of durable rows after the Nest test context has closed.
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection <<'SQL'
DO $verify$
BEGIN
 IF (SELECT count(*) FROM public.source_capture_jobs)<>16
 OR EXISTS(
  SELECT 1 FROM public.source_capture_jobs j
  LEFT JOIN public.bookmarks b ON b.id=j.bookmark_id AND b.owner_id=j.owner_id
  LEFT JOIN public.auth_sessions s ON s.id=j.session_id AND s.user_id=j.owner_id
  WHERE b.id IS NULL OR s.id IS NULL OR s.revoked_at IS NULL
  OR j.source_url_sha256<>encode(sha256(convert_to(b.canonical_url,'UTF8')),'hex')
  OR j.status<>'AWAITING_POLICY' OR j.expires_at>s.expires_at
 )
 OR EXISTS(SELECT 1 FROM public.content_snapshots)
 THEN RAISE EXCEPTION 'invalid persisted capture intent fixture'; END IF;
END $verify$;
SQL
# Re-apply the migration while rows exist. Do not reset queued intent data.
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection < apps/api/db/029_source_capture_jobs.sql
test "$("${compose[@]}" exec -T postgres psql -X -Atq -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection -c 'SELECT count(*) FROM public.source_capture_jobs')" = 16
# SOURCE-04b2b: preserve the revoked intent fixtures and seed three valid
# offline review intents plus an abandoned lease. All are disposable.
export CI_REVIEW_DB_PASSWORD="$(openssl rand -hex 32)"
"${compose[@]}" exec -T -e CI_REVIEW_DB_PASSWORD postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection <<'SQL'
\getenv worker_password CI_REVIEW_DB_PASSWORD
BEGIN;
SET LOCAL password_encryption='scram-sha-256';
ALTER ROLE source_review_worker LOGIN PASSWORD :'worker_password';
WITH base AS (SELECT owner_id FROM public.source_capture_jobs LIMIT 1)
INSERT INTO public.auth_sessions(id,user_id,refresh_token_hash,refresh_family_id,expires_at)
SELECT ('e1000000-0000-4000-8000-00000000010'||i)::uuid,owner_id,encode(gen_random_bytes(32),'hex'),gen_random_uuid(),clock_timestamp()+interval '10 minutes'
FROM base CROSS JOIN generate_series(1,3) AS i;
WITH base AS (SELECT owner_id,bookmark_id,source_url_sha256 FROM public.source_capture_jobs LIMIT 1)
INSERT INTO public.source_capture_jobs(id,owner_id,session_id,bookmark_id,request_id,source_url_sha256,operation,consent,created_at,expires_at,status,lease_id,lease_until)
SELECT ('e1000000-0000-4000-8000-00000000000'||i)::uuid,owner_id,
 ('e1000000-0000-4000-8000-00000000010'||LEAST(i,3))::uuid,bookmark_id,gen_random_uuid(),source_url_sha256,
 'INITIAL_CAPTURE','INITIAL_CAPTURE_PERMISSION',clock_timestamp()-interval '10 seconds',clock_timestamp()+interval '4 minutes',
 CASE WHEN i=4 THEN 'POLICY_REVIEW' ELSE 'AWAITING_POLICY' END,
 CASE WHEN i=4 THEN gen_random_uuid() END,
 CASE WHEN i=4 THEN clock_timestamp()-interval '1 second' END
FROM base CROSS JOIN generate_series(1,4) AS i;
COMMIT;
SQL
"${compose[@]}" exec -T -e CI_REVIEW_DB_PASSWORD api node - < tests/source-review-worker.integration.cjs
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection <<'SQL'
ALTER ROLE source_review_worker NOLOGIN PASSWORD NULL;
DO $verify$
BEGIN
 IF (SELECT count(*) FROM public.source_capture_jobs WHERE id IN ('e1000000-0000-4000-8000-000000000001','e1000000-0000-4000-8000-000000000003') AND status='POLICY_DENIED')<>2
 OR (SELECT count(*) FROM public.source_capture_jobs WHERE id IN ('e1000000-0000-4000-8000-000000000002','e1000000-0000-4000-8000-000000000004') AND status='CANCELLED')<>2
 OR EXISTS(SELECT 1 FROM public.source_capture_jobs WHERE status='POLICY_REVIEW' OR lease_id IS NOT NULL OR lease_until IS NOT NULL)
 THEN RAISE EXCEPTION 'offline review fixture invalid'; END IF;
END $verify$;
SQL
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection < apps/api/db/030_source_capture_review_lease.sql
unset CI_REVIEW_DB_PASSWORD
# SOURCE-04b2c: actual opt-in offline worker, not a child of API.
export SOURCE_REVIEW_MODE=deny-only SOURCE_REVIEW_DB_PASSWORD="$(openssl rand -hex 32)" SOURCE_REVIEW_INTERVAL_SECONDS=5
node --env-file="$PRIVATE_ENV_FILE" scripts/private-deployment-preflight.cjs --runtime-compose
review=("${compose[@]}" --profile source-review)
# Reject reused admin password without changing the review login.
admin_password="$(node --env-file="$PRIVATE_ENV_FILE" -p 'process.env.PRIVATE_POSTGRES_PASSWORD')"
if SOURCE_REVIEW_DB_PASSWORD="$admin_password" "${review[@]}" run --rm --no-deps -T source-review-provision >/dev/null 2>&1; then
 echo 'review provisioning accepted admin credential' >&2; exit 1
fi
unset admin_password
"${review[@]}" run --rm --no-deps -T source-review-provision
"${review[@]}" build source-review-worker
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection <<'SQL'
-- Clear any remaining revoked waiting fixture, so the one-shot has one valid candidate.
DELETE FROM public.source_capture_jobs j USING public.auth_sessions s
 WHERE j.session_id=s.id AND s.revoked_at IS NOT NULL AND j.status='AWAITING_POLICY';
INSERT INTO public.source_capture_jobs(id,owner_id,session_id,bookmark_id,request_id,source_url_sha256,operation,consent,created_at,expires_at)
SELECT 'e1000000-0000-4000-8000-000000000005',owner_id,session_id,bookmark_id,gen_random_uuid(),source_url_sha256,
 operation,consent,clock_timestamp(),clock_timestamp()+interval '2 minutes'
FROM public.source_capture_jobs WHERE id='e1000000-0000-4000-8000-000000000003';
SQL
"${review[@]}" run --rm --no-deps -T source-review-worker node apps/api/dist/source-review-runner.cjs --once > "$d/source-review-once.log"
grep -q '"outcome":"denied"' "$d/source-review-once.log"
test "$("${compose[@]}" exec -T postgres psql -X -Atq -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection -c "SELECT status FROM public.source_capture_jobs WHERE id='e1000000-0000-4000-8000-000000000005'")" = POLICY_DENIED
"${review[@]}" up -d --no-deps source-review-worker
worker_id="$("${review[@]}" ps -q source-review-worker)"
test -n "$worker_id"
test "$(docker network inspect --format '{{.Internal}}' "${project}_source-review-db")" = true
test "$(docker inspect --format '{{len .NetworkSettings.Networks}}' "$worker_id")" = 1
test "$(docker inspect --format '{{.HostConfig.ReadonlyRootfs}}|{{.Config.User}}|{{.HostConfig.Memory}}|{{.HostConfig.PidsLimit}}' "$worker_id")" = 'true|node|201326592|64'
test "$(docker inspect --format '{{len .HostConfig.PortBindings}}|{{len .Mounts}}' "$worker_id")" = '0|0'
# Controlled cross-network target: actual disposable API, no public internet probe.
api_id="$("${compose[@]}" ps -q api)"
api_ip="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$api_id")"
"${review[@]}" exec -T source-review-worker node - "$api_ip" <<'JS'
const assert=require('node:assert/strict'),net=require('node:net'),dns=require('node:dns/promises');
const {readConfig}=require('./apps/api/dist/source-review-runner.cjs');
const {Pool}=require('pg');
(async()=>{
 const {password}=readConfig(process.env);
 assert.equal(Object.keys(process.env).filter(k=>k.startsWith('AUTH_PRIVATE_')).length,0);
 const pool=new Pool({host:'postgres',user:'source_review_worker',database:'smart_collection',password,connectionTimeoutMillis:3000});
 try{assert.equal((await pool.query('SELECT current_user AS who')).rows[0].who,'source_review_worker');}
 finally{await pool.end();}
 for(const host of ['api','redis'])await assert.rejects(dns.lookup(host));
 await new Promise((resolve,reject)=>{
  const s=net.connect({host:process.argv[2],port:3000});
  s.setTimeout(2000);s.once('connect',()=>{s.destroy();reject(Error('cross-network API reachable'));});
  s.once('timeout',()=>{s.destroy();resolve();});s.once('error',()=>resolve());
 });
 console.log('SOURCE-04b2c PASS: isolated worker DB access and controlled cross-network denial');
})().catch(e=>{console.error(e.name,e.message);process.exitCode=1;});
JS
for i in $(seq 1 30); do
 if "${review[@]}" logs --no-color source-review-worker 2>&1 | grep -q '"event":"source_review_started"'; then break; fi
 sleep 1
done
"${review[@]}" logs --no-color source-review-worker > "$d/source-review-loop.log" 2>&1
grep -q '"event":"source_review_started"' "$d/source-review-loop.log"
"${review[@]}" stop -t 45 source-review-worker
test "$(docker inspect --format '{{.State.ExitCode}}' "$worker_id")" = 0
"${review[@]}" logs --no-color source-review-worker > "$d/source-review-loop.log" 2>&1
grep -q '"event":"source_review_stopped"' "$d/source-review-loop.log"
"${review[@]}" rm -f source-review-worker
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection -c 'ALTER ROLE source_review_worker NOLOGIN PASSWORD NULL'
unset SOURCE_REVIEW_MODE SOURCE_REVIEW_DB_PASSWORD SOURCE_REVIEW_INTERVAL_SECONDS
echo 'SOURCE-04b2c PASS: actual offline worker provisioning, once/loop, network isolation and shutdown'
# SOURCE-04b2d1: controlled evidence fixtures. No real network or production login.
export CI_FETCH_DB_PASSWORD="$(openssl rand -hex 32)"
"${compose[@]}" exec -T -e CI_FETCH_DB_PASSWORD postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection <<'SQL'
\getenv fetch_password CI_FETCH_DB_PASSWORD
BEGIN;
SET LOCAL password_encryption='scram-sha-256';
ALTER ROLE source_fetch_worker LOGIN PASSWORD :'fetch_password';
INSERT INTO public.bookmarks(id,owner_id,canonical_url,original_url)
SELECT 'e2000000-0000-4000-8000-000000000003',user_id,'https://article.example.org/read-fixture','https://article.example.org/read-fixture'
FROM public.auth_sessions WHERE id='e1000000-0000-4000-8000-000000000103' AND revoked_at IS NULL;
INSERT INTO public.source_capture_jobs(id,owner_id,session_id,bookmark_id,request_id,source_url_sha256,operation,consent,created_at,expires_at,status,lease_id,lease_until)
SELECT 'e2000000-0000-4000-8000-000000000001',b.owner_id,'e1000000-0000-4000-8000-000000000103',b.id,gen_random_uuid(),
 encode(sha256(convert_to(b.canonical_url,'UTF8')),'hex'),'INITIAL_CAPTURE','INITIAL_CAPTURE_PERMISSION',
 clock_timestamp()-interval '10 seconds',clock_timestamp()+interval '2 minutes','POLICY_REVIEW','e2000000-0000-4000-8000-000000000002',clock_timestamp()+interval '30 seconds'
FROM public.bookmarks b WHERE b.id='e2000000-0000-4000-8000-000000000003';
-- A revoked session with an otherwise fresh lease cannot use valid evidence.
INSERT INTO public.source_capture_jobs(id,owner_id,session_id,bookmark_id,request_id,source_url_sha256,operation,consent,created_at,expires_at,status,lease_id,lease_until)
SELECT 'e2000000-0000-4000-8000-000000000006',owner_id,'e1000000-0000-4000-8000-000000000102',bookmark_id,gen_random_uuid(),
 source_url_sha256,operation,consent,created_at,expires_at,status,'e2000000-0000-4000-8000-000000000007',lease_until
FROM public.source_capture_jobs WHERE id='e2000000-0000-4000-8000-000000000001';
INSERT INTO public.source_read_evidence(owner_id,canonical_url_sha256,target_url_sha256,operation,basis,evidence_reference,issued_at,valid_until,revoked_at)
SELECT b.owner_id,encode(sha256(convert_to(b.canonical_url,'UTF8')),'hex'),
 encode(sha256(convert_to('https://article.example.org/'||v.target,'UTF8')),'hex'),
 v.operation,'LICENSE_PERMITS_TRANSIENT_READ','ci-fixture:read-evidence',clock_timestamp()-interval '2 hours',
 clock_timestamp()+v.lifetime,v.revoked
FROM public.bookmarks b CROSS JOIN (VALUES
 ('read-fixture','INITIAL_CAPTURE',interval '1 hour',NULL::timestamptz),
 ('redirect','INITIAL_CAPTURE',interval '1 hour',NULL::timestamptz),
 ('expired','INITIAL_CAPTURE',interval '-1 hour',NULL::timestamptz),
 ('revoked','INITIAL_CAPTURE',interval '1 hour',clock_timestamp()-interval '1 hour'),
 ('refresh-only','REFRESH_SOURCE',interval '1 hour',NULL::timestamptz)
) v(target,operation,lifetime,revoked)
WHERE b.id='e2000000-0000-4000-8000-000000000003';
INSERT INTO public.source_read_evidence(owner_id,canonical_url_sha256,target_url_sha256,operation,basis,evidence_reference,issued_at,valid_until)
SELECT u.id,encode(sha256(convert_to(b.canonical_url,'UTF8')),'hex'),
 encode(sha256(convert_to('https://article.example.org/other-owner','UTF8')),'hex'),
 'INITIAL_CAPTURE','OWNER_AUTHORIZED','ci-fixture:other-owner',clock_timestamp()-interval '1 minute',clock_timestamp()+interval '1 hour'
FROM public.bookmarks b JOIN public.auth_users u ON u.id<>b.owner_id
WHERE b.id='e2000000-0000-4000-8000-000000000003' LIMIT 1;
COMMIT;
SQL
"${compose[@]}" exec -T -e CI_FETCH_DB_PASSWORD api node - < tests/source-read-evidence.integration.cjs
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection <<'SQL'
DO $verify$
BEGIN
 BEGIN
  UPDATE public.source_read_evidence SET valid_until=valid_until+interval '1 minute' WHERE evidence_reference='ci-fixture:read-evidence' AND revoked_at IS NULL;
  RAISE EXCEPTION 'evidence mutation allowed';
 EXCEPTION WHEN check_violation THEN NULL; END;
 UPDATE public.source_read_evidence SET revoked_at=clock_timestamp()
 WHERE canonical_url_sha256=target_url_sha256 AND evidence_reference='ci-fixture:read-evidence';
 BEGIN
  UPDATE public.source_read_evidence SET revoked_at=NULL WHERE evidence_reference='ci-fixture:read-evidence' AND revoked_at IS NOT NULL;
  RAISE EXCEPTION 'evidence revocation reversible';
 EXCEPTION WHEN check_violation THEN NULL; END;
END $verify$;
-- Independent fresh test lease after revocation; no timeout false positive.
INSERT INTO public.source_capture_jobs(id,owner_id,session_id,bookmark_id,request_id,source_url_sha256,operation,consent,created_at,expires_at,status,lease_id,lease_until)
SELECT 'e2000000-0000-4000-8000-000000000004',owner_id,session_id,bookmark_id,gen_random_uuid(),
 source_url_sha256,operation,consent,clock_timestamp(),clock_timestamp()+interval '2 minutes','POLICY_REVIEW','e2000000-0000-4000-8000-000000000005',clock_timestamp()+interval '30 seconds'
FROM public.source_capture_jobs WHERE id='e2000000-0000-4000-8000-000000000001';
DO $live$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.source_capture_jobs j WHERE j.id='e2000000-0000-4000-8000-000000000004' AND public.source_review_live(j))
 THEN RAISE EXCEPTION 'revocation fixture not live'; END IF;
END $live$;
SQL
"${compose[@]}" exec -T -e CI_FETCH_DB_PASSWORD -e CI_READ_EVIDENCE_REVOKED=1 api node - < tests/source-read-evidence.integration.cjs
# SOURCE-04b2d2a: trusted operator mutation fixtures with separate credential.
export CI_RIGHTS_DB_PASSWORD="$(openssl rand -hex 32)"
"${compose[@]}" exec -T -e CI_RIGHTS_DB_PASSWORD postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection <<'SQL'
\getenv rights_password CI_RIGHTS_DB_PASSWORD
BEGIN;
SET LOCAL password_encryption='scram-sha-256';
ALTER ROLE source_rights_operator LOGIN PASSWORD :'rights_password';
INSERT INTO public.bookmarks(id,owner_id,canonical_url,original_url)
SELECT 'e3000000-0000-4000-8000-000000000003',user_id,'https://article.example.org/rights-admin-fixture','https://article.example.org/rights-admin-fixture'
FROM public.auth_sessions WHERE id='e1000000-0000-4000-8000-000000000103' AND revoked_at IS NULL;
INSERT INTO public.source_capture_jobs(id,owner_id,session_id,bookmark_id,request_id,source_url_sha256,operation,consent,created_at,expires_at,status,lease_id,lease_until)
SELECT v.id::uuid,b.owner_id,'e1000000-0000-4000-8000-000000000103',b.id,gen_random_uuid(),
 encode(sha256(convert_to(b.canonical_url,'UTF8')),'hex'),v.operation,v.consent,clock_timestamp()-interval '10 seconds',clock_timestamp()+interval '2 minutes',
 v.status,v.lease::uuid,CASE WHEN v.lease IS NOT NULL THEN clock_timestamp()+interval '30 seconds' ELSE NULL END
FROM public.bookmarks b CROSS JOIN (VALUES
 ('e3000000-0000-4000-8000-000000000001','INITIAL_CAPTURE','INITIAL_CAPTURE_PERMISSION','POLICY_REVIEW','e3000000-0000-4000-8000-000000000002'),
 ('e3000000-0000-4000-8000-000000000004','INITIAL_CAPTURE','INITIAL_CAPTURE_PERMISSION','AWAITING_POLICY',NULL),
 ('e3000000-0000-4000-8000-000000000005','REFRESH_SOURCE','EXPLICIT_REFRESH_PERMISSION','AWAITING_POLICY',NULL)
) v(id,operation,consent,status,lease)
WHERE b.id='e3000000-0000-4000-8000-000000000003';
COMMIT;
SQL
"${compose[@]}" exec -T -e CI_RIGHTS_DB_PASSWORD -e CI_FETCH_DB_PASSWORD api node - < tests/source-read-evidence-admin.integration.cjs
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection <<'SQL'
ALTER ROLE source_rights_operator NOLOGIN PASSWORD NULL;
DO $verify$
BEGIN
 IF (SELECT count(*) FROM public.source_capture_jobs WHERE bookmark_id='e3000000-0000-4000-8000-000000000003' AND operation='INITIAL_CAPTURE' AND status='CANCELLED' AND lease_id IS NULL AND lease_until IS NULL)<>2
 OR NOT EXISTS(SELECT 1 FROM public.source_capture_jobs WHERE id='e3000000-0000-4000-8000-000000000005' AND status='AWAITING_POLICY')
 OR (SELECT count(*) FROM public.source_read_evidence WHERE evidence_reference='ci:trusted-approval' AND revoked_at IS NOT NULL)<>1
 OR (SELECT count(*) FROM public.source_read_evidence WHERE evidence_reference='ci:trusted-approval' AND revoked_at IS NULL)<>2
 THEN RAISE EXCEPTION 'invalid read evidence administration fixture'; END IF;
END $verify$;
SQL
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection < apps/api/db/032_source_read_evidence_admin.sql
# SOURCE-04b2d2b: isolated reservation fixtures, with no network transport.
# Prior cases have completed. Prevent old pending fixtures from being selected.
"${compose[@]}" exec -T -e CI_RIGHTS_DB_PASSWORD postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection <<'SQL'
\getenv rights_password CI_RIGHTS_DB_PASSWORD
BEGIN;
SET LOCAL password_encryption='scram-sha-256';
ALTER ROLE source_rights_operator LOGIN PASSWORD :'rights_password';
UPDATE public.source_capture_jobs SET status='CANCELLED',lease_id=NULL,lease_until=NULL
WHERE status IN ('AWAITING_POLICY','POLICY_REVIEW');
INSERT INTO public.bookmarks(id,owner_id,canonical_url,original_url)
SELECT 'e4000000-0000-4000-8000-000000000009',user_id,'https://article.example.org/fetch-lease-fixture','https://article.example.org/fetch-lease-fixture'
FROM public.auth_sessions WHERE id='e1000000-0000-4000-8000-000000000103' AND revoked_at IS NULL;
INSERT INTO public.source_read_evidence(owner_id,canonical_url_sha256,target_url_sha256,operation,basis,evidence_reference,issued_at,valid_until)
SELECT b.owner_id,encode(sha256(convert_to(b.canonical_url,'UTF8')),'hex'),encode(sha256(convert_to(v.target,'UTF8')),'hex'),
 'INITIAL_CAPTURE','LICENSE_PERMITS_TRANSIENT_READ','ci:fetch-reservation',clock_timestamp()-interval '1 minute',clock_timestamp()+interval '10 minutes'
FROM public.bookmarks b CROSS JOIN (VALUES ('https://article.example.org/fetch-lease-fixture'),('https://article.example.org/fetch-lease-next')) v(target)
WHERE b.id='e4000000-0000-4000-8000-000000000009';
INSERT INTO public.source_capture_jobs(id,owner_id,session_id,bookmark_id,request_id,source_url_sha256,operation,consent,created_at,expires_at,status,lease_id,lease_until)
SELECT ('e4000000-0000-4000-8000-00000000000'||v.i)::uuid,b.owner_id,'e1000000-0000-4000-8000-000000000103',b.id,gen_random_uuid(),
 encode(sha256(convert_to(b.canonical_url,'UTF8')),'hex'),v.operation,v.consent,
 clock_timestamp()-interval '20 seconds'+v.i*interval '1 second',clock_timestamp()+interval '2 minutes',v.status,
 CASE WHEN v.status='FETCH_LEASE' THEN gen_random_uuid() END,CASE WHEN v.status='FETCH_LEASE' THEN clock_timestamp()-interval '1 second' END
FROM public.bookmarks b CROSS JOIN (VALUES
 (1,'INITIAL_CAPTURE','INITIAL_CAPTURE_PERMISSION','AWAITING_POLICY'),
 (2,'INITIAL_CAPTURE','INITIAL_CAPTURE_PERMISSION','AWAITING_POLICY'),
 (3,'REFRESH_SOURCE','EXPLICIT_REFRESH_PERMISSION','AWAITING_POLICY'),
 (4,'REFRESH_SOURCE','EXPLICIT_REFRESH_PERMISSION','FETCH_LEASE'),
 (5,'REFRESH_SOURCE','EXPLICIT_REFRESH_PERMISSION','AWAITING_POLICY'),
 (6,'REFRESH_SOURCE','EXPLICIT_REFRESH_PERMISSION','AWAITING_POLICY'),
 (7,'REFRESH_SOURCE','EXPLICIT_REFRESH_PERMISSION','AWAITING_POLICY')
) v(i,operation,consent,status)
WHERE b.id='e4000000-0000-4000-8000-000000000009';
COMMIT;
SQL
# Existing migrations are reapplied at boot; preserve a distinct fetch lease.
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection < apps/api/db/030_source_capture_review_lease.sql
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection < apps/api/db/033_source_fetch_lease.sql
"${compose[@]}" exec -T -e CI_RIGHTS_DB_PASSWORD -e CI_FETCH_DB_PASSWORD api node - < tests/source-fetch-lease.integration.cjs
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection <<'SQL'
ALTER ROLE source_rights_operator NOLOGIN PASSWORD NULL;
DO $verify$
BEGIN
 IF (SELECT count(*) FROM public.source_capture_jobs WHERE bookmark_id='e4000000-0000-4000-8000-000000000009' AND status='CANCELLED' AND lease_id IS NULL AND lease_until IS NULL)<>7
 OR EXISTS(SELECT 1 FROM public.source_capture_jobs WHERE status='FETCH_LEASE')
 OR EXISTS(SELECT 1 FROM public.content_snapshots)
 THEN RAISE EXCEPTION 'invalid fetch reservation fixture'; END IF;
END $verify$;
SQL
unset CI_RIGHTS_DB_PASSWORD
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection -c 'ALTER ROLE source_fetch_worker NOLOGIN PASSWORD NULL'
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection < apps/api/db/031_source_read_evidence.sql
unset CI_FETCH_DB_PASSWORD
fixture_ids="$("${compose[@]}" exec -T api cat /tmp/collection-private-ci-ids)"
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -v fixture_ids="$fixture_ids" -U smart_collection -d smart_collection <<'SQL'
BEGIN;
DELETE FROM bookmarks WHERE owner_id=ANY(string_to_array(:'fixture_ids', ',')::uuid[]);
DELETE FROM auth_users WHERE id=ANY(string_to_array(:'fixture_ids', ',')::uuid[]);
COMMIT;
SQL
"${compose[@]}" exec -T api rm -f /tmp/collection-private-ci-ids
test "$("${compose[@]}" exec -T postgres psql -X -Atq -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection -c 'SELECT count(*) FROM public.source_capture_jobs')" = 0
# Actual separate local operator container, no full private env_file.
"${compose[@]}" --profile auth-operator build auth-operator
"${compose[@]}" --profile auth-operator run --rm --no-deps -T --entrypoint node auth-operator -e 'const e=process.env;if(Object.keys(e).some(k=>k.startsWith("AUTH_PRIVATE_")||["PRIVATE_POSTGRES_PASSWORD","PRIVATE_API_DB_PASSWORD","PRIVATE_REDIS_PASSWORD"].includes(k))||!e.PRIVATE_OPERATOR_DB_PASSWORD)process.exit(1)'
"${compose[@]}" --profile auth-operator run --rm --no-deps -T auth-operator users 1 > "$d/operator-isolated.json"
node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1]));if(!Array.isArray(r.items)||r.items.length>1)process.exit(1)' "$d/operator-isolated.json"
echo 'SOURCE-04a2c PASS: restricted private Compose runtime and standalone operator'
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

# SOURCE-04c real private bearer routes via HTTPS gateway, no external source traffic.
test "$("${api[@]}" -o /dev/null -w '%{http_code}' "$url/api/v1/source/snapshots")" = 401
test "$("${api[@]}" -o "$d/source-bookmark.json" -w '%{http_code}' -H @"$d/auth-header" -H 'Content-Type: application/json' -d '{"url":"https://article.example.org/source-http-ci"}' "$url/api/v1/bookmarks")" = 201
source_bookmark="$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1])).data.id)' "$d/source-bookmark.json")"
source_owner="$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1])).id)' "$d/account.json")"
source_request="$(node -e 'process.stdout.write(JSON.stringify({bookmarkId:process.argv[1],requestId:"e7000000-0000-4000-8000-000000000001",operation:"INITIAL_CAPTURE",consent:"INITIAL_CAPTURE_PERMISSION"}))' "$source_bookmark")"
test "$("${api[@]}" -o "$d/source-task.json" -D "$d/source-headers" -w '%{http_code}' -H @"$d/auth-header" -H 'Content-Type: application/json' --data-binary "$source_request" "$url/api/v1/source/tasks")" = 202
grep -qi '^cache-control: no-store' "$d/source-headers"
source_job="$(node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.status!=="AWAITING_POLICY"||v.created!==true||v.networkEnabled!==false)process.exit(1);process.stdout.write(v.jobId)' "$d/source-task.json")"
test "$("${api[@]}" -o "$d/source-replay.json" -w '%{http_code}' -H @"$d/auth-header" -H 'Content-Type: application/json' --data-binary "$source_request" "$url/api/v1/source/tasks")" = 202
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.created!==false||v.jobId!==process.argv[2])process.exit(1)' "$d/source-replay.json" "$source_job"
test "$("${api[@]}" -o "$d/source-status.json" -w '%{http_code}' -H @"$d/auth-header" "$url/api/v1/source/task?bookmarkId=$source_bookmark&jobId=$source_job")" = 200
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.jobId!==process.argv[2]||v.status!=="AWAITING_POLICY"||v.attemptCount!==0||v.networkEnabled!==false||"leaseId" in v||"ownerId" in v)process.exit(1)' "$d/source-status.json" "$source_job"
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H @"$d/auth-header" -H 'Content-Type: application/json' -d '{}' "$url/api/v1/source/tasks")" = 400
source_refresh="$(node -e 'const v=JSON.parse(process.argv[1]);v.requestId="e7000000-0000-4000-8000-000000000002";v.operation="REFRESH_SOURCE";v.consent="EXPLICIT_REFRESH_PERMISSION";process.stdout.write(JSON.stringify(v))' "$source_request")"
test "$("${api[@]}" -o "$d/source-refresh.json" -w '%{http_code}' -H @"$d/auth-header" -H 'Content-Type: application/json' --data-binary "$source_refresh" "$url/api/v1/source/tasks")" = 202
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.created!==true||v.status!=="AWAITING_POLICY"||v.jobId===process.argv[2])process.exit(1)' "$d/source-refresh.json" "$source_job"
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H @"$d/auth-header" -H 'Origin: https://other.example.org' "$url/api/v1/source/snapshots?bookmarkId=$source_bookmark")" = 403
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H @"$d/auth-header" "$url/api/v1/source/snapshots?bookmarkId=$source_bookmark&limit=51")" = 400
test "$("${api[@]}" -o "$d/source-empty.json" -w '%{http_code}' -H @"$d/auth-header" "$url/api/v1/source/snapshots?bookmarkId=$source_bookmark")" = 200
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.data.length||v.nextCursor!==null)process.exit(1)' "$d/source-empty.json"
# Seed only disposable, independently approved content. No user-provided production evidence.
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -v bookmark="$source_bookmark" -U smart_collection -d smart_collection <<'SQL'
INSERT INTO public.source_storage_rights(owner_id,canonical_url_sha256,raw_content_sha256,final_url_sha256,rights_basis,rights_reference,issued_at,valid_until,revoked_at)
SELECT b.owner_id,encode(sha256(convert_to(b.canonical_url,'UTF8')),'hex'),encode(sha256(convert_to(v.body,'UTF8')),'hex'),
 encode(sha256(convert_to(b.canonical_url,'UTF8')),'hex'),'OWNER_AUTHORIZED','ci:source-http',
 clock_timestamp()-interval '2 minutes',clock_timestamp()+interval '10 minutes',
 CASE WHEN v.body='revoked body' THEN clock_timestamp() END
FROM public.bookmarks b CROSS JOIN (VALUES('first body'),('second body'),('revoked body')) v(body) WHERE b.id=:'bookmark'::uuid;
INSERT INTO public.content_snapshots(id,owner_id,bookmark_id,canonical_url,operation,capture_method,parser_version,raw_content_sha256,
 captured_at,retention_until,rights_status,rights_basis,rights_reference,coverage,article_text,final_url_sha256)
SELECT v.id::uuid,b.owner_id,b.id,b.canonical_url,'INITIAL_CAPTURE','PLAIN_TEXT',1,encode(sha256(convert_to(v.body,'UTF8')),'hex'),
 clock_timestamp()-v.age*interval '1 second',clock_timestamp()+interval '5 minutes','STORAGE_APPROVED','OWNER_AUTHORIZED','ci:source-http','PARTIAL',
 v.body,encode(sha256(convert_to(b.canonical_url,'UTF8')),'hex')
FROM public.bookmarks b CROSS JOIN (VALUES
 ('e7000000-0000-4000-8000-000000000011','first body',30),
 ('e7000000-0000-4000-8000-000000000012','second body',20),
 ('e7000000-0000-4000-8000-000000000013','revoked body',10)
) v(id,body,age) WHERE b.id=:'bookmark'::uuid;
SQL
first=e7000000-0000-4000-8000-000000000011
second=e7000000-0000-4000-8000-000000000012
denied=e7000000-0000-4000-8000-000000000013
test "$("${api[@]}" -o "$d/source-page.json" -w '%{http_code}' -H @"$d/auth-header" "$url/api/v1/source/snapshots?bookmarkId=$source_bookmark&limit=1")" = 200
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.data.length!==1||v.data[0].snapshotId!==process.argv[2]||v.nextCursor!==process.argv[2]||"articleText" in v.data[0])process.exit(1)' "$d/source-page.json" "$second"
test "$("${api[@]}" -o "$d/source-page2.json" -w '%{http_code}' -H @"$d/auth-header" "$url/api/v1/source/snapshots?bookmarkId=$source_bookmark&limit=1&after=$second")" = 200
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.data.length!==1||v.data[0].snapshotId!==process.argv[2]||v.nextCursor!==null)process.exit(1)' "$d/source-page2.json" "$first"
test "$("${api[@]}" -o "$d/source-body.json" -D "$d/source-read-headers" -w '%{http_code}' -H @"$d/auth-header" "$url/api/v1/source/snapshot?bookmarkId=$source_bookmark&snapshotId=$second")" = 200
grep -qi '^cache-control: no-store' "$d/source-read-headers"
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.articleText!=="second body"||v.accessScope!=="PRIVATE"||v.aiProcessingAuthorized!==false||v.sharingAuthorized!==false||"rawContentSha256" in v)process.exit(1)' "$d/source-body.json"
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H @"$d/auth-header" "$url/api/v1/source/snapshot?bookmarkId=$source_bookmark&snapshotId=$denied")" = 404
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H @"$d/auth-header" "$url/api/v1/source/snapshots?bookmarkId=$source_bookmark&after=$denied")" = 404
# Second real account: same IDs must not disclose task, list or content.
"${compose[@]}" exec -T api node - < tests/auth-private-gateway-fixture.cjs
"${compose[@]}" exec -T api cat /tmp/collection-gateway-ci-account > "$d/source-other.json"
node -e 'const {email,password}=JSON.parse(require("fs").readFileSync(process.argv[1]));process.stdout.write(JSON.stringify({email,password,deviceLabel:"Source CI other"}))' "$d/source-other.json" > "$d/source-other-login.json"
test "$("${api[@]}" -o "$d/source-other-session.json" -w '%{http_code}' -H 'Content-Type: application/json' --data-binary @"$d/source-other-login.json" "$url/api/v1/auth/login")" = 200
node -e 'const t=JSON.parse(require("fs").readFileSync(process.argv[1])).accessToken;if(!t)process.exit(1);process.stdout.write("Authorization: Bearer "+t+"\n")' "$d/source-other-session.json" > "$d/source-other-header"
for source_path in "task?bookmarkId=$source_bookmark&jobId=$source_job" "snapshots?bookmarkId=$source_bookmark" "snapshot?bookmarkId=$source_bookmark&snapshotId=$second"; do
 test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H @"$d/source-other-header" "$url/api/v1/source/$source_path")" = 404
done
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H @"$d/source-other-header" -H 'Content-Type: application/json' --data-binary "$source_request" "$url/api/v1/source/tasks")" = 404
# Revocation must immediately hide a snapshot, even before physical purge.
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -v owner="$source_owner" -U smart_collection -d smart_collection <<'SQL'
UPDATE public.source_storage_rights SET revoked_at=clock_timestamp()
WHERE owner_id=:'owner'::uuid AND rights_reference='ci:source-http' AND revoked_at IS NULL;
SQL
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H @"$d/auth-header" "$url/api/v1/source/snapshot?bookmarkId=$source_bookmark&snapshotId=$second")" = 404
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -v bookmark="$source_bookmark" -U smart_collection -d smart_collection <<'SQL'
DELETE FROM public.source_capture_jobs WHERE bookmark_id=:'bookmark'::uuid;
DELETE FROM public.content_snapshots WHERE bookmark_id=:'bookmark'::uuid;
SQL
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection < apps/api/db/036_source_private_queries.sql
echo 'SOURCE-04c PASS: real HTTPS tasks, pagination, content, revocation and cross-account isolation.'


# Opt-in production Web BFF: same real API, isolated network and temporary CA.
export PRIVATE_GATEWAY_CADDYFILE="$d/Caddyfile.web.ci"
sed '/^{$PRIVATE_.*_ORIGIN} {/a\    tls internal' infra/Caddyfile.private.web > "$PRIVATE_GATEWAY_CADDYFILE"
compose+=(-f infra/compose.private.web.yaml)
"${compose[@]}" config --quiet
"${compose[@]}" up -d --build --wait --wait-timeout 120 api web gateway
"${compose[@]}" exec -T gateway caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
weburl=https://collection.example.com:18443
for i in $(seq 1 30); do
  if [ "$("${web[@]}" -o /dev/null -w '%{http_code}' "$weburl/" 2>/dev/null || true)" = 200 ]; then break; fi
  sleep 1
done
test "$("${web[@]}" -o /dev/null -w '%{http_code}' "$weburl/")" = 200
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d '{}' "$url/api/v1/auth/web/google/begin")" = 404
test "$("${web[@]}" -o /dev/null -w '%{http_code}' -H 'X-Smart-Collection-Web: 1' "$weburl/api/web/session")" = 401
node -e 'const {email,password}=JSON.parse(require("fs").readFileSync(process.argv[1]));process.stdout.write(JSON.stringify({email,password}))' "$d/account.json" > "$d/web-login.json"
browser=(-H 'X-Smart-Collection-Web: 1' -H 'Origin: https://collection.example.com' -H 'Content-Type: application/json' -H 'Sec-Fetch-Site: same-origin')
test "$("${web[@]}" "${browser[@]}" -c "$d/web-cookie" -D "$d/web-headers" -o "$d/web-session.json" -w '%{http_code}' --data-binary @"$d/web-login.json" "$weburl/api/web/login")" = 200
node -e 'const fs=require("fs"),x=JSON.parse(fs.readFileSync(process.argv[1])),a=JSON.parse(fs.readFileSync(process.argv[2]));if(x.profile?.userId!==a.id||!x.csrfToken||"accessToken" in x||"refreshToken" in x)process.exit(1);process.stdout.write("X-CSRF-Token: "+x.csrfToken+"\n")' "$d/web-session.json" "$d/account.json" > "$d/web-csrf"
grep -qi '^set-cookie: __Host-smart_collection=.*Secure; HttpOnly; SameSite=Strict' "$d/web-headers"
test "$("${web[@]}" "${browser[@]}" -b "$d/web-cookie" -o /dev/null -w '%{http_code}' -d '{}' "$weburl/api/web/bookmarks/list")" = 403
test "$("${web[@]}" "${browser[@]}" -b "$d/web-cookie" -H @"$d/web-csrf" -o "$d/web-bookmarks.json" -w '%{http_code}' -d '{}' "$weburl/api/web/bookmarks/list")" = 200
node -e 'const x=JSON.parse(require("fs").readFileSync(process.argv[1]));if(!x.data?.some(v=>v.canonicalUrl==="https://example.test/gateway-ci"))process.exit(1)' "$d/web-bookmarks.json"
# SOURCE-04d: private BFF source routes, actual Cookie/CSRF and PostgreSQL.
web_source_body="$(node -e 'process.stdout.write(JSON.stringify({bookmarkId:process.argv[1]}))' "$source_bookmark")"
web_source=( "${web[@]}" "${browser[@]}" -b "$d/web-cookie" -H @"$d/web-csrf" )
test "$("${web[@]}" "${browser[@]}" -b "$d/web-cookie" -o /dev/null -w '%{http_code}' --data-binary "$web_source_body" "$weburl/api/web/source/snapshots")" = 403
test "$("${web_source[@]}" -o "$d/web-source-empty.json" -w '%{http_code}' --data-binary "$web_source_body" "$weburl/api/web/source/snapshots")" = 200
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.data.length!==0||v.nextCursor!==null)process.exit(1)' "$d/web-source-empty.json"
web_source_request="$(node -e 'const v=JSON.parse(process.argv[1]);v.requestId="e7100000-0000-4000-8000-000000000001";process.stdout.write(JSON.stringify(v))' "$source_request")"
test "$("${web_source[@]}" -o "$d/web-source-task.json" -w '%{http_code}' --data-binary "$web_source_request" "$weburl/api/web/source/tasks")" = 200
web_source_job="$(node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.status!=="AWAITING_POLICY"||!v.created||v.networkEnabled!==false)process.exit(1);process.stdout.write(v.jobId)' "$d/web-source-task.json")"
web_task_body="$(node -e 'process.stdout.write(JSON.stringify({bookmarkId:process.argv[1],jobId:process.argv[2]}))' "$source_bookmark" "$web_source_job")"
test "$("${web_source[@]}" -o "$d/web-source-status.json" -w '%{http_code}' --data-binary "$web_task_body" "$weburl/api/web/source/task")" = 200
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.status!=="AWAITING_POLICY"||v.attemptCount!==0||"sessionId" in v)process.exit(1)' "$d/web-source-status.json"
# Native and Web tasks use exact originating session, even for same account.
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H @"$d/auth-header" "$url/api/v1/source/task?bookmarkId=$source_bookmark&jobId=$web_source_job")" = 404
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -v bookmark="$source_bookmark" -U smart_collection -d smart_collection <<'SQL'
INSERT INTO public.source_storage_rights(owner_id,canonical_url_sha256,raw_content_sha256,final_url_sha256,rights_basis,rights_reference,issued_at,valid_until)
SELECT owner_id,encode(sha256(convert_to(canonical_url,'UTF8')),'hex'),encode(sha256(convert_to('Web fixture body <script>not executable</script>','UTF8')),'hex'),
 encode(sha256(convert_to(canonical_url,'UTF8')),'hex'),'OWNER_AUTHORIZED','ci:web-source',clock_timestamp()-interval '1 minute',clock_timestamp()+interval '10 minutes'
FROM public.bookmarks WHERE id=:'bookmark'::uuid;
INSERT INTO public.content_snapshots(id,owner_id,bookmark_id,canonical_url,operation,capture_method,parser_version,raw_content_sha256,captured_at,retention_until,rights_status,rights_basis,rights_reference,coverage,article_text,final_url_sha256)
SELECT 'e7100000-0000-4000-8000-000000000011',owner_id,id,canonical_url,'INITIAL_CAPTURE','PLAIN_TEXT',1,
 encode(sha256(convert_to('Web fixture body <script>not executable</script>','UTF8')),'hex'),
 clock_timestamp(),clock_timestamp()+interval '5 minutes','STORAGE_APPROVED','OWNER_AUTHORIZED','ci:web-source','PARTIAL',
 'Web fixture body <script>not executable</script>',encode(sha256(convert_to(canonical_url,'UTF8')),'hex')
FROM public.bookmarks WHERE id=:'bookmark'::uuid;
SQL
test "$("${web_source[@]}" -o "$d/web-source-page.json" -w '%{http_code}' --data-binary "$web_source_body" "$weburl/api/web/source/snapshots")" = 200
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.data.length!==1||v.data[0].snapshotId!=="e7100000-0000-4000-8000-000000000011"||"articleText" in v.data[0])process.exit(1)' "$d/web-source-page.json"
web_detail_body="$(node -e 'process.stdout.write(JSON.stringify({bookmarkId:process.argv[1],snapshotId:"e7100000-0000-4000-8000-000000000011"}))' "$source_bookmark")"
test "$("${web_source[@]}" -o "$d/web-source-detail.json" -D "$d/web-source-detail-headers" -w '%{http_code}' --data-binary "$web_detail_body" "$weburl/api/web/source/snapshot")" = 200
grep -qi '^cache-control: no-store' "$d/web-source-detail-headers"
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.articleText!=="Web fixture body <script>not executable</script>"||v.contentTrust!=="UNTRUSTED_SOURCE"||v.sharingAuthorized!==false||v.aiProcessingAuthorized!==false||"rightsReference" in v)process.exit(1)' "$d/web-source-detail.json"
# SOURCE-04f: disposable grants, independent from storage permission, no actual model traffic.
export CI_AI_DB_PASSWORD="$(openssl rand -hex 32)"
export CI_AI_OWNER="$source_owner" CI_AI_BOOKMARK="$source_bookmark"
export CI_AI_SESSION="$("${compose[@]}" exec -T postgres psql -X -Atq -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection -c "SELECT session_id FROM public.source_capture_jobs WHERE id='$web_source_job'")"
[[ "$CI_AI_SESSION" =~ ^[0-9a-f-]{36}$ ]]
"${compose[@]}" exec -T -e CI_AI_DB_PASSWORD postgres psql -X -q -v ON_ERROR_STOP=1 -v job="$web_source_job" -U smart_collection -d smart_collection <<'SQL'
\getenv ai_password CI_AI_DB_PASSWORD
BEGIN;
SET LOCAL password_encryption='scram-sha-256';
ALTER ROLE source_ai_worker LOGIN PASSWORD :'ai_password';
INSERT INTO public.source_ai_grants(id,owner_id,session_id,bookmark_id,snapshot_id,provider_key,model_key,evidence_reference,consent,issued_at,valid_until,revoked_at)
SELECT v.id::uuid,j.owner_id,j.session_id,j.bookmark_id,'e7100000-0000-4000-8000-000000000011',
 'local-openai','ci-fixture','ci:ai-grant','EXPLICIT_AI_ANALYSIS_PERMISSION',clock_timestamp()-interval '1 second',clock_timestamp()+interval '3 minutes',
 CASE WHEN v.revoked THEN clock_timestamp() END
FROM public.source_capture_jobs j CROSS JOIN (VALUES
 ('e7200000-0000-4000-8000-000000000001',false),
 ('e7200000-0000-4000-8000-000000000002',true),
 ('e7200000-0000-4000-8000-000000000003',false)
) v(id,revoked) WHERE j.id=:'job'::uuid;
COMMIT;
SQL
"${compose[@]}" exec -T -e CI_AI_DB_PASSWORD -e CI_AI_OWNER -e CI_AI_BOOKMARK -e CI_AI_SESSION api node - < tests/source-ai-grants.integration.cjs
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection < apps/api/db/037_source_ai_grants.sql
test "$("${compose[@]}" exec -T postgres psql -X -Atq -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection -c "SELECT count(*) FROM public.source_ai_grants WHERE completed_at IS NOT NULL")" = 1
# SOURCE-04g: restricted operator issues persistent analysis grants.
export CI_AI_OPERATOR_PASSWORD="$(openssl rand -hex 32)"
"${compose[@]}" exec -T -e CI_AI_OPERATOR_PASSWORD postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection <<'SQL'
\getenv operator_password CI_AI_OPERATOR_PASSWORD
SET password_encryption='scram-sha-256';
ALTER ROLE source_ai_operator LOGIN PASSWORD :'operator_password';
SQL
ai_fixture=( "${compose[@]}" exec -T -e CI_AI_DB_PASSWORD -e CI_AI_OPERATOR_PASSWORD -e CI_AI_OWNER -e CI_AI_BOOKMARK -e CI_AI_SESSION api node - )
"${ai_fixture[@]}" < tests/source-ai-results.integration.cjs
test "$("${compose[@]}" exec -T postgres psql -X -Atq -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection -c 'SELECT count(*) FROM public.source_ai_results')" = 2
ai_path="$url/api/v1/source/analyses?bookmarkId=$source_bookmark&snapshotId=e7100000-0000-4000-8000-000000000011"
test "$("${api[@]}" -o /dev/null -w '%{http_code}' "$ai_path")" = 401
test "$("${api[@]}" -o "$d/ai-results.json" -D "$d/ai-result-headers" -w '%{http_code}' -H @"$d/auth-header" "$ai_path")" = 200
grep -qi '^cache-control: no-store' "$d/ai-result-headers"
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.data.length!==2||v.data[0].result.summary!=="第二版摘要"||v.data[1].result.summary!=="第一版摘要"||v.accessScope!=="PRIVATE"||v.sharingAuthorized!==false||v.data.some(r=>r.analysisTrust!=="UNVERIFIED_AI_OUTPUT"||"grantId" in r||"ownerId" in r))process.exit(1)' "$d/ai-results.json"
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H @"$d/source-other-header" "$ai_path")" = 404
# SOURCE-04h: real Web BFF reads identical private analysis results.
test "$("${web[@]}" "${browser[@]}" -b "$d/web-cookie" -o /dev/null -w '%{http_code}' --data-binary "$web_detail_body" "$weburl/api/web/source/analyses")" = 403
test "$("${web_source[@]}" -o "$d/web-ai-results.json" -D "$d/web-ai-headers" -w '%{http_code}' --data-binary "$web_detail_body" "$weburl/api/web/source/analyses")" = 200
grep -qi '^cache-control: no-store' "$d/web-ai-headers"
node -e 'const fs=require("fs"),a=JSON.parse(fs.readFileSync(process.argv[1])),b=JSON.parse(fs.readFileSync(process.argv[2]));if(a.snapshotId!==b.snapshotId||a.bookmarkId!==b.bookmarkId||a.data.length!==2||b.accessScope!=="PRIVATE"||b.sharingAuthorized!==false||a.data.some((r,i)=>r.analysisId!==b.data[i].analysisId||r.result.summary!==b.data[i].result.summary||"grantId" in b.data[i]))process.exit(1)' "$d/ai-results.json" "$d/web-ai-results.json"

"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection < apps/api/db/038_source_ai_results.sql
"${compose[@]}" exec -T -e CI_AI_DB_PASSWORD -e CI_AI_OPERATOR_PASSWORD -e CI_AI_OWNER -e CI_AI_BOOKMARK -e CI_AI_SESSION -e CI_AI_RESULT_REVOKE=1 api node - < tests/source-ai-results.integration.cjs
test "$("${api[@]}" -o "$d/ai-after-revoke.json" -w '%{http_code}' -H @"$d/auth-header" "$ai_path")" = 200
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.data.length!==1||v.data[0].result.summary!=="第二版摘要")process.exit(1)' "$d/ai-after-revoke.json"
test "$("${web_source[@]}" -o "$d/web-ai-revoked.json" -w '%{http_code}' --data-binary "$web_detail_body" "$weburl/api/web/source/analyses")" = 200
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.data.length!==1||v.data[0].result.summary!=="第二版摘要")process.exit(1)' "$d/web-ai-revoked.json"
# SOURCE-04i: real native submission/status, operator approval, worker + loopback model.
ai_job_body="$(node -e 'process.stdout.write(JSON.stringify({bookmarkId:process.argv[1],snapshotId:"e7100000-0000-4000-8000-000000000011",requestId:"e7400000-0000-4000-8000-000000000001",provider:"local-openai",model:"ci-job-model",consent:"EXPLICIT_AI_ANALYSIS_PERMISSION",resultConsent:"EXPLICIT_AI_RESULT_STORAGE_PERMISSION"}))' "$source_bookmark")"
ai_jobs_path="$url/api/v1/source/analysis-jobs"
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' --data-binary "$ai_job_body" "$ai_jobs_path")" = 401
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H @"$d/auth-header" -H 'Content-Type: application/json' --data-binary '{}' "$ai_jobs_path")" = 400
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H @"$d/source-other-header" -H 'Content-Type: application/json' --data-binary "$ai_job_body" "$ai_jobs_path")" = 404
test "$("${api[@]}" -o "$d/ai-job.json" -w '%{http_code}' -H @"$d/auth-header" -H 'Content-Type: application/json' --data-binary "$ai_job_body" "$ai_jobs_path")" = 202
export CI_AI_JOB="$(node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.status!=="AWAITING_APPROVAL"||v.created!==true||"grantId" in v)process.exit(1);process.stdout.write(v.jobId)' "$d/ai-job.json")"
[[ "$CI_AI_JOB" =~ ^[0-9a-f-]{36}$ ]]
test "$("${api[@]}" -o "$d/ai-job-replay.json" -w '%{http_code}' -H @"$d/auth-header" -H 'Content-Type: application/json' --data-binary "$ai_job_body" "$ai_jobs_path")" = 202
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.jobId!==process.argv[2]||v.created!==false)process.exit(1)' "$d/ai-job-replay.json" "$CI_AI_JOB"
ai_job_path="$url/api/v1/source/analysis-job?bookmarkId=$source_bookmark&snapshotId=e7100000-0000-4000-8000-000000000011&jobId=$CI_AI_JOB"
test "$("${api[@]}" -o "$d/ai-job-status.json" -w '%{http_code}' -H @"$d/auth-header" "$ai_job_path")" = 200
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.status!=="AWAITING_APPROVAL")process.exit(1)' "$d/ai-job-status.json"
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H @"$d/source-other-header" "$ai_job_path")" = 404
"${compose[@]}" exec -T -e CI_AI_DB_PASSWORD -e CI_AI_OPERATOR_PASSWORD -e CI_AI_OWNER -e CI_AI_JOB api node - < tests/source-ai-jobs.integration.cjs
test "$("${api[@]}" -o "$d/ai-job-done.json" -w '%{http_code}' -H @"$d/auth-header" "$ai_job_path")" = 200
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.status!=="COMPLETED"||"dispatchId" in v||"grantId" in v)process.exit(1)' "$d/ai-job-done.json"
test "$("${api[@]}" -o "$d/ai-job-results.json" -w '%{http_code}' -H @"$d/auth-header" "$ai_path")" = 200
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.data.length!==2||!v.data.some(a=>a.model==="ci-job-model"&&a.result.summary==="任務分析摘要"))process.exit(1)' "$d/ai-job-results.json"
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection < apps/api/db/039_source_ai_jobs.sql
unset CI_AI_JOB
echo 'SOURCE-04i PASS: native consent queue, restricted approval, loopback model, atomic result.'

# SOURCE-04j: submit through real Web cookie/CSRF, retain same-session identity.
web_ai_body="$(node -e 'const v=JSON.parse(process.argv[1]);v.requestId="e7500000-0000-4000-8000-000000000001";process.stdout.write(JSON.stringify(v))' "$ai_job_body")"
web_ai_url="$weburl/api/web/source/analysis-jobs"
test "$("${web[@]}" "${browser[@]}" -b "$d/web-cookie" -o /dev/null -w '%{http_code}' --data-binary "$web_ai_body" "$web_ai_url")" = 403
test "$("${web_source[@]}" -o /dev/null -w '%{http_code}' --data-binary '{}' "$web_ai_url")" = 400
test "$("${web_source[@]}" -o "$d/web-ai-job.json" -w '%{http_code}' --data-binary "$web_ai_body" "$web_ai_url")" = 200
export CI_AI_JOB="$(node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.status!=="AWAITING_APPROVAL"||v.created!==true||v.model!=="ci-job-model"||"grantId" in v)process.exit(1);process.stdout.write(v.jobId)' "$d/web-ai-job.json")"
[[ "$CI_AI_JOB" =~ ^[0-9a-f-]{36}$ ]]
test "$("${web_source[@]}" -o "$d/web-ai-replay.json" -w '%{http_code}' --data-binary "$web_ai_body" "$web_ai_url")" = 200
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.jobId!==process.argv[2]||v.created!==false)process.exit(1)' "$d/web-ai-replay.json" "$CI_AI_JOB"
web_ai_status="$(node -e 'process.stdout.write(JSON.stringify({bookmarkId:process.argv[1],snapshotId:"e7100000-0000-4000-8000-000000000011",jobId:process.argv[2]}))' "$source_bookmark" "$CI_AI_JOB")"
test "$("${web_source[@]}" -o "$d/web-ai-pending.json" -w '%{http_code}' --data-binary "$web_ai_status" "$weburl/api/web/source/analysis-job")" = 200
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.status!=="AWAITING_APPROVAL"||"dispatchId" in v)process.exit(1)' "$d/web-ai-pending.json"
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H @"$d/auth-header" "$url/api/v1/source/analysis-job?bookmarkId=$source_bookmark&snapshotId=e7100000-0000-4000-8000-000000000011&jobId=$CI_AI_JOB")" = 404
"${compose[@]}" exec -T -e CI_AI_DB_PASSWORD -e CI_AI_OPERATOR_PASSWORD -e CI_AI_OWNER -e CI_AI_JOB api node - < tests/source-ai-jobs.integration.cjs
test "$("${web_source[@]}" -o "$d/web-ai-done.json" -D "$d/web-ai-job-headers" -w '%{http_code}' --data-binary "$web_ai_status" "$weburl/api/web/source/analysis-job")" = 200
grep -qi '^cache-control: no-store' "$d/web-ai-job-headers"
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.status!=="COMPLETED"||v.jobId!==process.argv[2]||"grantId" in v)process.exit(1)' "$d/web-ai-done.json" "$CI_AI_JOB"
test "$("${web_source[@]}" -o "$d/web-ai-complete-results.json" -w '%{http_code}' --data-binary "$web_detail_body" "$weburl/api/web/source/analyses")" = 200
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.data.length!==2||!v.data.some(a=>a.model==="ci-job-model"&&a.result.summary==="任務分析摘要"))process.exit(1)' "$d/web-ai-complete-results.json"
unset CI_AI_JOB
echo 'SOURCE-04j PASS: Web consent, CSRF, session isolation, worker completion and shared analysis result.'

# SOURCE-04k-001: expired AI receipts free quota; retain recent receipts and
# durable results. All edits are to the disposable CI database only.
export CI_AI_MAINTENANCE_PASSWORD="$(openssl rand -hex 32)"
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection <<'SQL'
INSERT INTO public.source_ai_jobs(id,owner_id,session_id,bookmark_id,snapshot_id,request_id,provider_key,model_key,consent,result_consent,created_at,expires_at)
SELECT v.id::uuid,j.owner_id,j.session_id,j.bookmark_id,j.snapshot_id,gen_random_uuid(),j.provider_key,j.model_key,j.consent,j.result_consent,
 clock_timestamp()-v.age*interval '1 minute',clock_timestamp()-v.expiry*interval '1 minute'
FROM (SELECT * FROM public.source_ai_jobs LIMIT 1) j
CROSS JOIN (VALUES
 ('e7600000-0000-4000-8000-000000000001',124,120),
 ('e7600000-0000-4000-8000-000000000002',3,1)
) v(id,age,expiry);
SQL
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection < apps/api/db/040_source_ai_job_maintenance.sql
"${compose[@]}" exec -T -e CI_AI_MAINTENANCE_PASSWORD postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection <<'SQL'
\getenv maintenance_password CI_AI_MAINTENANCE_PASSWORD
BEGIN;
SET LOCAL password_encryption='scram-sha-256';
ALTER ROLE snapshot_maintenance LOGIN PASSWORD :'maintenance_password';
COMMIT;
SQL
"${compose[@]}" exec -T -e CI_AI_MAINTENANCE_PASSWORD api node - < tests/source-ai-job-maintenance.integration.cjs
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection <<'SQL'
DO $verify$
BEGIN
 IF EXISTS(SELECT 1 FROM public.source_ai_jobs WHERE id='e7600000-0000-4000-8000-000000000001')
 OR NOT EXISTS(SELECT 1 FROM public.source_ai_jobs WHERE id='e7600000-0000-4000-8000-000000000002')
 OR (SELECT count(*) FROM public.source_ai_results)<2
 THEN RAISE EXCEPTION 'AI job cleanup changed retained receipts or analysis results'; END IF;
END $verify$;
ALTER ROLE snapshot_maintenance NOLOGIN PASSWORD NULL;
SQL
unset CI_AI_MAINTENANCE_PASSWORD
echo 'SOURCE-04k-001 PASS: bounded expired AI receipts, restricted role and retained results.'
# SOURCE-04m-001: launch the actual CLI with a minimal child environment.
"${compose[@]}" exec -T -e CI_AI_DB_PASSWORD api node - <<'NODE'
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const env={SOURCE_AI_WORKER_MODE:'loopback-only',SOURCE_AI_WORKER_DB_PASSWORD:process.env.CI_AI_DB_PASSWORD,SOURCE_AI_WORKER_ORIGIN:'http://127.0.0.1:18888',SOURCE_AI_WORKER_MODEL:'ci-no-matching-job'};
for(const mode of ['--check','--once']){
 const r=spawnSync(process.execPath,['apps/api/dist/source-ai-job-runner.cjs',mode],{env,encoding:'utf8',timeout:15000});
 assert.equal(r.status,mode==='--check'?0:1,r.stdout);
 assert.ok(r.stdout.includes('"event":"source_ai_runner_ready"'));
 assert.ok(r.stdout.includes('"event":"source_ai_runner_stopped"'));
 if(mode==='--once')assert.ok(r.stdout.includes('"outcome":"PROVIDER_UNAVAILABLE"'));
 assert.ok(!r.stdout.includes(env.SOURCE_AI_WORKER_DB_PASSWORD));
}
const bad=spawnSync(process.execPath,['apps/api/dist/source-ai-job-runner.cjs','--check'],{env:{...env,DATABASE_URL:'forbidden'},encoding:'utf8',timeout:15000});
assert.equal(bad.status,1);assert.ok(!bad.stdout.includes('source_ai_runner_ready'));
NODE
echo 'SOURCE-04m-001 PASS: actual restricted role CLI check and offline one-shot rejection.'
# SOURCE-04n-001: independent isolated Compose service, no model listener.
export SOURCE_AI_WORKER_MODE=loopback-only SOURCE_AI_WORKER_DB_PASSWORD="$(openssl rand -hex 32)"
export SOURCE_AI_WORKER_ORIGIN=http://127.0.0.1:18888 SOURCE_AI_WORKER_MODEL=ci-no-matching-job
export SOURCE_AI_WORKER_INTERVAL_SECONDS=1
node --env-file="$PRIVATE_ENV_FILE" scripts/private-deployment-preflight.cjs --runtime-compose
ai_service=( "${compose[@]}" --profile source-ai )
test -z "$("${compose[@]}" ps -q source-ai-worker)"
admin_password="$(node --env-file="$PRIVATE_ENV_FILE" -p 'process.env.PRIVATE_POSTGRES_PASSWORD')"
if SOURCE_AI_WORKER_DB_PASSWORD="$admin_password" "${ai_service[@]}" run --rm --no-deps -T source-ai-provision >/dev/null 2>&1; then
 echo 'AI provisioning accepted admin credential' >&2; exit 1
fi
unset admin_password
"${ai_service[@]}" run --rm --no-deps -T source-ai-provision
"${ai_service[@]}" build source-ai-worker
"${ai_service[@]}" run --rm --no-deps -T source-ai-worker node apps/api/dist/source-ai-job-runner.cjs --check
"${ai_service[@]}" up -d --no-deps source-ai-worker
ai_id="$("${ai_service[@]}" ps -q source-ai-worker)"
test -n "$ai_id"
test "$(docker inspect --format '{{.Config.User}}' "$ai_id")" = node
test "$(docker inspect --format '{{.HostConfig.ReadonlyRootfs}}' "$ai_id")" = true
test "$(docker inspect --format '{{len .NetworkSettings.Networks}}' "$ai_id")" = 1
test "$(docker network inspect --format '{{.Internal}}' "${project}_source-ai-db")" = true
test "$(docker inspect --format '{{len .HostConfig.PortBindings}}' "$ai_id")" = 0
ready=0
for i in $(seq 1 30); do
 if "${ai_service[@]}" logs --no-color source-ai-worker | grep -Fq '"outcome":"PROVIDER_UNAVAILABLE"'; then ready=1; break; fi
 sleep 1
done
test "$ready" = 1
"${ai_service[@]}" stop -t 70 source-ai-worker
test "$(docker inspect --format '{{.State.ExitCode}}' "$ai_id")" = 0
"${ai_service[@]}" logs --no-color source-ai-worker | grep -Fq '"event":"source_ai_runner_stopped"'
# Restore existing disposable test credential for subsequent earlier-stage fixtures.
"${compose[@]}" exec -T -e CI_AI_DB_PASSWORD postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection <<'SQL'
\getenv ai_password CI_AI_DB_PASSWORD
SET password_encryption='scram-sha-256';
ALTER ROLE source_ai_worker LOGIN PASSWORD :'ai_password';
SQL
unset SOURCE_AI_WORKER_MODE SOURCE_AI_WORKER_DB_PASSWORD SOURCE_AI_WORKER_ORIGIN SOURCE_AI_WORKER_MODEL SOURCE_AI_WORKER_INTERVAL_SECONDS
echo 'SOURCE-04n-001 PASS: isolated Compose AI worker provisioning, offline loop and graceful stop.'






"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection -c 'ALTER ROLE source_ai_operator NOLOGIN PASSWORD NULL'
unset CI_AI_OPERATOR_PASSWORD

"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -v owner="$source_owner" -U smart_collection -d smart_collection <<'SQL'
UPDATE public.source_storage_rights SET revoked_at=clock_timestamp() WHERE owner_id=:'owner'::uuid AND rights_reference='ci:web-source';
SQL
test "$("${web_source[@]}" -o /dev/null -w '%{http_code}' --data-binary "$web_detail_body" "$weburl/api/web/source/snapshot")" = 404
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H @"$d/auth-header" "$ai_path")" = 404
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H @"$d/auth-header" "$ai_job_path")" = 404
test "$("${web_source[@]}" -o /dev/null -w '%{http_code}' --data-binary "$web_detail_body" "$weburl/api/web/source/analyses")" = 404
echo 'SOURCE-04h PASS: real Web BFF private AI history and revocation.'

"${compose[@]}" exec -T -e CI_AI_DB_PASSWORD -e CI_AI_OWNER -e CI_AI_BOOKMARK -e CI_AI_SESSION -e CI_AI_REVOKED=1 api node - < tests/source-ai-grants.integration.cjs
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection -c 'ALTER ROLE source_ai_worker NOLOGIN PASSWORD NULL'
unset CI_AI_DB_PASSWORD CI_AI_OWNER CI_AI_BOOKMARK CI_AI_SESSION
"${compose[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -v bookmark="$source_bookmark" -U smart_collection -d smart_collection <<'SQL'
DELETE FROM public.source_capture_jobs WHERE bookmark_id=:'bookmark'::uuid;
DELETE FROM public.content_snapshots WHERE bookmark_id=:'bookmark'::uuid;
SQL
test "$("${compose[@]}" exec -T postgres psql -X -Atq -v ON_ERROR_STOP=1 -U smart_collection -d smart_collection -c 'SELECT count(*) FROM public.source_ai_results')" = 0
echo 'SOURCE-04g PASS: durable AI result ACL, native HTTPS read, revocation and cascade cleanup.'
echo 'SOURCE-04d PASS: real Web BFF source tasks, CSRF, version read and revocation.'
test "$("${web[@]}" "${browser[@]}" -b "$d/web-cookie" -H @"$d/web-csrf" -o /dev/null -w '%{http_code}' -d '{}' "$weburl/api/web/logout")" = 200
test "$("${web[@]}" -b "$d/web-cookie" -H 'X-Smart-Collection-Web: 1' -o /dev/null -w '%{http_code}' "$weburl/api/web/session")" = 401
"${compose[@]}" exec -T web node -e 'Promise.all([fetch("http://172.30.239.3:3000/api/v1/me"),fetch("http://127.0.0.1:3000/api/web/session",{headers:{"X-Smart-Collection-Web":"1","X-Collection-Client-IP":"203.0.113.42"}})]).then(rs=>{if(rs.some(r=>r.status!==403))process.exit(1)}).catch(()=>process.exit(1))'
web_id="$("${compose[@]}" ps -q web)"
test "$(docker inspect --format '{{len .NetworkSettings.Networks}}' "$web_id")" = 1
test "$(docker inspect --format '{{json .HostConfig.PortBindings}}' "$web_id")" = '{}' || test "$(docker inspect --format '{{json .HostConfig.PortBindings}}' "$web_id")" = 'null'
echo 'AUTH-08c3 PASS: real private Web login, Cookie/CSRF, shared native bookmark, logout and trusted BFF peer.'

# Real private operator subprocess, preserving account and native bookmark.
operator=("${compose[@]}" --profile auth-operator run --rm --no-deps -T auth-operator)
owner="$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1])).id)' "$d/account.json")"
"${operator[@]}" user "$owner" > "$d/owner-before.json"
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.admission_status!=="APPROVED"||v.active_device_count<1)process.exit(1)' "$d/owner-before.json"
if "${operator[@]}" invite GOOGLE fixture@example.test > "$d/disabled-invite.json" 2>/dev/null; then exit 1; else test "$?" = 2; fi
test ! -s "$d/disabled-invite.json"
"${operator[@]}" revoke-sessions "$owner" > "$d/revoked.json"
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(v.revokedSessions<1)process.exit(1)' "$d/revoked.json"
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H @"$d/auth-header" "$url/api/v1/me")" = 401
"${operator[@]}" suspend "$owner" > /dev/null
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' --data-binary @"$d/login.json" "$url/api/v1/auth/login")" = 401
"${operator[@]}" approve "$owner" > /dev/null
test "$("${api[@]}" -o /dev/null -w '%{http_code}' -H @"$d/auth-header" "$url/api/v1/me")" = 401
test "$("${api[@]}" -o "$d/new-native-session.json" -w '%{http_code}' -H 'Content-Type: application/json' --data-binary @"$d/login.json" "$url/api/v1/auth/login")" = 200
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(!v.accessToken)process.exit(1);process.stdout.write("Authorization: Bearer "+v.accessToken+"\n")' "$d/new-native-session.json" > "$d/new-auth-header"
test "$("${api[@]}" -o "$d/new-native-bookmarks.json" -w '%{http_code}' -H @"$d/new-auth-header" "$url/api/v1/bookmarks")" = 200
node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1]));if(!v.data?.some(x=>x.canonicalUrl==="https://example.test/gateway-ci"))process.exit(1)' "$d/new-native-bookmarks.json"
echo 'AUTH-08d PASS: production CLI, provider guard, forced logout, suspend/approve and retained bookmark.'

# Offline restore drill of this disposable private project; no CI artifact.
# Quiesce fixture writers so mail worker cannot consume seeded recovery proofs.
"${compose[@]}" stop gateway web api
node scripts/ci/private-backup.integration.mjs "$("${compose[@]}" ps -q postgres)" "$project" "$d"
