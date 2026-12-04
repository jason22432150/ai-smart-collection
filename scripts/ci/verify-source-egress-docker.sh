#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
d="$(mktemp -d)"
tag="collection-egress-validation:ci-$$"
broker_tag="collection-egress-broker-validation:ci-$$"
anchor=; peer=; broker=; egress=; database=
cleanup(){
 if [ -n "$broker" ]; then docker rm -f "$broker" >/dev/null 2>&1 || true; fi
 if [ -n "$egress" ]; then docker rm -f "$egress" >/dev/null 2>&1 || true; fi
 if [ -n "$database" ]; then docker rm -fv "$database" >/dev/null 2>&1 || true; fi
 docker image rm "$broker_tag" >/dev/null 2>&1 || true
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
docker build -f infra/source-egress/Dockerfile.broker-validation -t "$broker_tag" .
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
# SOURCE-04b2d3f: two distinct containers, no shared network between them.
# The host relay attaches only to stdin/stdout; Docker logging is disabled
# for both protocol endpoints. Only the disposable broker uses a fake pool.
for mode in allow deny disconnect; do
 test "$(sudo readlink /proc/$ap/ns/net)" = "$ans"
 a nft -s list table inet collection_egress > "$d/pre-ipc.nft"
 cmp "$d/installed.nft" "$d/pre-ipc.nft"
 before="$(docker exec "$peer" cat /tmp/requests)"
 [[ "$before" =~ ^[0-9]+$ ]]
 egress_mode=ipc
 if [ "$mode" = disconnect ]; then egress_mode=disconnect; fi
 broker="$(docker create -i --log-driver none --network none "${common[@]}" "$broker_tag" node broker-fixture.cjs "$mode")"
 egress="$(docker create -i --log-driver none --network "container:$anchor" "${common[@]}" \
  --mount "type=bind,src=$d/ca.crt,dst=/fixture-ca.crt,readonly" \
  -e NODE_EXTRA_CA_CERTS=/fixture-ca.crt "$tag" node fixture.cjs "$egress_mode")"
 node scripts/ci/source-egress-docker-relay.cjs "$broker" "$egress" "$mode"
 after="$(docker exec "$peer" cat /tmp/requests)"
 if [ "$mode" = allow ]; then test "$after" = "$((before+1))"; else test "$after" = "$before"; fi
 docker rm "$broker" "$egress" >/dev/null
 broker=; egress=
 a nft -s list table inet collection_egress > "$d/post-ipc.nft"
 cmp "$d/installed.nft" "$d/post-ipc.nft"
done
echo 'SOURCE-04b2d3f PASS: cross-container IPC, real HTTPS, denied authorization and disconnect cleanup'


# SOURCE-04b2d3g: run only in the API build job using its locked runtime image.
# The default baseline suite above remains dependency-free.
if [ -n "${SOURCE_EGRESS_API_IMAGE:-}" ]; then
 test "${SOURCE_EGRESS_API_IMAGE:-}" = collection-api-ci
 docker image inspect "${SOURCE_EGRESS_API_IMAGE:-}" >/dev/null
 export POSTGRES_PASSWORD="$(openssl rand -hex 32)"
 export CI_FETCH_DB_PASSWORD="$(openssl rand -hex 32)"
 test "$POSTGRES_PASSWORD" != "$CI_FETCH_DB_PASSWORD"
 database="$(docker run -d --network none --log-driver none \
  -e POSTGRES_PASSWORD -e POSTGRES_USER=smart_collection -e POSTGRES_DB=smart_collection \
  -e POSTGRES_HOST_AUTH_METHOD=scram-sha-256 \
  -e 'POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256 --auth-local=scram-sha-256' \
  postgres:17-alpine -c listen_addresses=127.0.0.1)"
 test "$(docker inspect --format '{{.HostConfig.NetworkMode}}' "$database")" = none
 dp="$(docker inspect --format '{{.State.Pid}}' "$database")"
 test "$dp" -gt 1
 dns="$(sudo readlink /proc/$dp/ns/net)"
 test "$dns" != "$hostns" && test "$dns" != "$ans" && test "$dns" != "$pns"
 test "$(sudo nsenter -t "$dp" -n -- ip -o link show | wc -l)" -eq 1
 test -z "$(sudo nsenter -t "$dp" -n -- ip -4 route show default)"
 test -z "$(sudo nsenter -t "$dp" -n -- ip -6 route show default)"
 db(){
  docker exec -i "$database" sh -ec 'export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -U smart_collection -d smart_collection "$@"' psql "$@"
 }
 ready=false
 for i in $(seq 1 60); do
  if db -Atc 'SELECT 1' >/dev/null 2>&1; then ready=true; break; fi
  sleep 1
 done
 test "$ready" = true
 # initdb creates its own loopback rules ahead of the image-appended host rule.
 # Require SCRAM for every parsed host/local entry, not merely the last rule.
 test "$(db -Atc "SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL OR auth_method IS DISTINCT FROM 'scram-sha-256'")" = 0
 test "$(db -Atc "SELECT count(*) FROM pg_hba_file_rules WHERE type='host' AND auth_method='scram-sha-256'")" -gt 0
 # All numbered migrations, exactly as committed. No real data or API process.
 for migration in apps/api/db/[0-9][0-9][0-9]_*.sql; do db < "$migration"; done
 docker exec -i -e CI_FETCH_DB_PASSWORD "$database" sh -ec 'export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -U smart_collection -d smart_collection' < tests/sql/source-egress-docker-fixture.sql
 # Verify host auth does not permit the worker password to authenticate as admin.
 if docker exec -e CI_FETCH_DB_PASSWORD "$database" sh -ec 'PGPASSWORD="$CI_FETCH_DB_PASSWORD" psql -X -q -h 127.0.0.1 -U smart_collection -d smart_collection -c "SELECT 1"' >/dev/null 2>&1; then
  echo 'unexpected privileged login' >&2; exit 1
 fi
 # Both directions must reject a mismatched password; the positive worker
 # authentication is verified by the actual Broker in each case.
 if docker exec "$database" sh -ec 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -q -h 127.0.0.1 -U source_fetch_worker -d smart_collection -c "SELECT 1"' >/dev/null 2>&1; then
  echo 'unexpected worker login using admin credential' >&2; exit 1
 fi
 echo 'SOURCE-04b2d3g PASS: explicit SCRAM policy and cross-role password rejection'
 for mode in allow deny disconnect idle; do
  test "$(sudo readlink /proc/$ap/ns/net)" = "$ans"
  test "$(sudo readlink /proc/$dp/ns/net)" = "$dns"
  a nft -s list table inet collection_egress > "$d/pre-db-ipc.nft"
  cmp "$d/installed.nft" "$d/pre-db-ipc.nft"
  bookmark=e5000000-0000-4000-8000-000000000003
  egress_mode=ipc
  if [ "$mode" = deny ]; then bookmark=e5000000-0000-4000-8000-000000000004; fi
  if [ "$mode" = disconnect ]; then egress_mode=disconnect; fi
  if [ "$mode" = idle ]; then bookmark=e5000000-0000-4000-8000-000000000005; fi
  job="$(db -At -v bookmark="$bookmark" <<'SQL'
INSERT INTO public.source_capture_jobs(owner_id,session_id,bookmark_id,request_id,source_url_sha256,operation,consent,created_at,expires_at)
SELECT owner_id,'e5000000-0000-4000-8000-000000000002',id,gen_random_uuid(),
 encode(sha256(convert_to(canonical_url,'UTF8')),'hex'),'INITIAL_CAPTURE','INITIAL_CAPTURE_PERMISSION',
 clock_timestamp(),clock_timestamp()+interval '4 minutes'
FROM public.bookmarks WHERE id=:'bookmark'::uuid RETURNING id;
SQL
)"
  [[ "$job" =~ ^[0-9a-f-]{36}$ ]]
  before="$(docker exec "$peer" cat /tmp/requests)"
  [[ "$before" =~ ^[0-9]+$ ]]
  broker="$(docker create -i --log-driver none --network "container:$database" "${common[@]}" \
   -e CI_FETCH_DB_PASSWORD --mount "type=bind,src=$PWD/tests/source-egress-postgres-docker.fixture.cjs,dst=/workspace/ci-broker.cjs,readonly" \
   --entrypoint node "${SOURCE_EGRESS_API_IMAGE:-}" /workspace/ci-broker.cjs "$mode")"
  egress="$(docker create -i --log-driver none --network "container:$anchor" "${common[@]}" \
   --mount "type=bind,src=$d/ca.crt,dst=/fixture-ca.crt,readonly" \
   -e NODE_EXTRA_CA_CERTS=/fixture-ca.crt "$tag" node fixture.cjs "$egress_mode")"
  node scripts/ci/source-egress-docker-relay.cjs "$broker" "$egress" "$mode" "$database"
  after="$(docker exec "$peer" cat /tmp/requests)"
  if [ "$mode" = allow ] || [ "$mode" = deny ]; then test "$after" = "$((before+1))"; else test "$after" = "$before"; fi
  expected=CANCELLED
  if [ "$mode" = idle ]; then expected=AWAITING_POLICY; fi
  test "$(db -At -v job="$job" <<'SQL'
SELECT status||'|'||(lease_id IS NULL)::text||'|'||(lease_until IS NULL)::text
FROM public.source_capture_jobs WHERE id=:'job'::uuid;
SQL
)" = "$expected|true|true"
  test "$(db -Atc 'SELECT count(*) FROM public.content_snapshots')" = 0
  docker rm "$broker" "$egress" >/dev/null
  broker=; egress=
  a nft -s list table inet collection_egress > "$d/post-db-ipc.nft"
  cmp "$d/installed.nft" "$d/post-db-ipc.nft"
 done
 # SOURCE-04b3: real DB outcome state and bounded retry, synthetic HTTP only.
 for mode in retry success permanent retry-after schedule; do
  job="$(db -At <<'SQL'
INSERT INTO public.source_capture_jobs(owner_id,session_id,bookmark_id,request_id,source_url_sha256,operation,consent,created_at,expires_at)
SELECT owner_id,'e5000000-0000-4000-8000-000000000002',id,gen_random_uuid(),
 encode(sha256(convert_to(canonical_url,'UTF8')),'hex'),'INITIAL_CAPTURE','INITIAL_CAPTURE_PERMISSION',
 clock_timestamp(),clock_timestamp()+interval '4 minutes'
FROM public.bookmarks WHERE id='e5000000-0000-4000-8000-000000000003' RETURNING id;
SQL
)"
  [[ "$job" =~ ^[0-9a-f-]{36}$ ]]
  docker run --rm --network "container:$database" "${common[@]}" --log-driver none \
   -e CI_FETCH_DB_PASSWORD --mount "type=bind,src=$PWD/tests/source-fetch-outcomes.integration.cjs,dst=/workspace/ci-outcomes.cjs,readonly" \
   --entrypoint node "${SOURCE_EGRESS_API_IMAGE:-}" /workspace/ci-outcomes.cjs "$mode"
  expected='FAILED|3|HTTP_503|true|true|true'
  case "$mode" in
   success) expected='VALIDATED|1|VALIDATED|true|true|true';;
   permanent|retry-after) expected='FAILED|1|HTTP_PERMANENT|true|true|true';;
   schedule) expected='RETRY_WAIT|1|HTTP_429|true|true|false';;
  esac
  test "$(db -At -v job="$job" <<'SQL'
SELECT status||'|'||attempt_count||'|'||result_code||'|'||(lease_id IS NULL)::text||'|'||(lease_until IS NULL)::text||'|'||(next_attempt_at IS NULL)::text
FROM public.source_capture_jobs WHERE id=:'job'::uuid;
SQL
)" = "$expected"
 done
 # Revoke through a real separate restricted operator login; no admin impersonation.
 export CI_RIGHTS_DB_PASSWORD="$(openssl rand -hex 32)"
 docker exec -i -e CI_RIGHTS_DB_PASSWORD "$database" sh -ec 'export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -U smart_collection -d smart_collection' <<'SQL'
\getenv rights_password CI_RIGHTS_DB_PASSWORD
SET password_encryption='scram-sha-256';
ALTER ROLE source_rights_operator LOGIN PASSWORD :'rights_password';
SQL
 test "$(docker exec -i -e CI_RIGHTS_DB_PASSWORD "$database" sh -ec 'PGPASSWORD="$CI_RIGHTS_DB_PASSWORD" psql -X -Atq -v ON_ERROR_STOP=1 -h 127.0.0.1 -U source_rights_operator -d smart_collection' <<'SQL'
SELECT outcome||'|'||cancelled FROM public.revoke_source_read_evidence(
'e5000000-0000-4000-8000-000000000001',
encode(sha256(convert_to('https://article.example.org/fixture','UTF8')),'hex'),
encode(sha256(convert_to('https://article.example.org/fixture','UTF8')),'hex'),'INITIAL_CAPTURE');
SQL
)" = 'REVOKED|1'
 test "$(db -At -v job="$job" <<'SQL'
SELECT status||'|'||attempt_count||'|'||(next_attempt_at IS NULL)::text
FROM public.source_capture_jobs WHERE id=:'job'::uuid;
SQL
)" = 'CANCELLED|1|true'
 docker run --rm --network "container:$database" "${common[@]}" --log-driver none \
  -e CI_FETCH_DB_PASSWORD --mount "type=bind,src=$PWD/tests/source-fetch-outcomes.integration.cjs,dst=/workspace/ci-outcomes.cjs,readonly" \
  --entrypoint node "${SOURCE_EGRESS_API_IMAGE:-}" /workspace/ci-outcomes.cjs idle
 db -c 'ALTER ROLE source_rights_operator NOLOGIN PASSWORD NULL'
 unset CI_RIGHTS_DB_PASSWORD
 test "$(db -Atc 'SELECT count(*) FROM public.content_snapshots')" = 0
 test "$(db -Atc "SELECT count(*) FROM public.source_capture_jobs WHERE status IN ('RETRY_WAIT','FETCH_LEASE')")" = 0
 echo 'SOURCE-04b3 PASS: real retry limits, terminal outcomes and revocation of scheduled retry'
 # SOURCE-04b4a: exact content storage rights and atomic job completion.
 db <<'SQL'
INSERT INTO public.bookmarks(id,owner_id,canonical_url,original_url)
VALUES('e6000000-0000-4000-8000-000000000003','e5000000-0000-4000-8000-000000000001',
 'https://article.example.org/snapshot-fixture','https://article.example.org/snapshot-fixture');
INSERT INTO public.source_read_evidence(owner_id,canonical_url_sha256,target_url_sha256,operation,basis,evidence_reference,issued_at,valid_until)
SELECT b.owner_id,encode(sha256(convert_to(b.canonical_url,'UTF8')),'hex'),encode(sha256(convert_to(b.canonical_url,'UTF8')),'hex'),
 v.op,'LICENSE_PERMITS_TRANSIENT_READ','ci:snapshot-read',clock_timestamp()-interval '1 minute',clock_timestamp()+interval '10 minutes'
FROM public.bookmarks b CROSS JOIN (VALUES('INITIAL_CAPTURE'),('REFRESH_SOURCE')) v(op)
WHERE b.id='e6000000-0000-4000-8000-000000000003';
INSERT INTO public.source_storage_rights(owner_id,canonical_url_sha256,raw_content_sha256,final_url_sha256,rights_basis,rights_reference,issued_at,valid_until,revoked_at)
SELECT b.owner_id,encode(sha256(convert_to(b.canonical_url,'UTF8')),'hex'),encode(sha256(convert_to(v.content,'UTF8')),'hex'),
 encode(sha256(convert_to(b.canonical_url,'UTF8')),'hex'),'LICENSE_PERMITS_STORAGE','ci:snapshot-storage',
 clock_timestamp()-interval '1 minute',clock_timestamp()+interval '10 minutes',
 CASE WHEN v.content='fixture revoked' THEN clock_timestamp() END
FROM public.bookmarks b CROSS JOIN (VALUES('fixture version one'),('fixture version two'),('fixture revoked')) v(content)
WHERE b.id='e6000000-0000-4000-8000-000000000003';
SQL
 for mode in created duplicate new-version missing revoked; do
  operation=REFRESH_SOURCE; consent=EXPLICIT_REFRESH_PERMISSION
  if [ "$mode" = created ]; then operation=INITIAL_CAPTURE; consent=INITIAL_CAPTURE_PERMISSION; fi
  job="$(db -At -v operation="$operation" -v consent="$consent" <<'SQL'
INSERT INTO public.source_capture_jobs(owner_id,session_id,bookmark_id,request_id,source_url_sha256,operation,consent,created_at,expires_at)
SELECT owner_id,'e5000000-0000-4000-8000-000000000002',id,gen_random_uuid(),
 encode(sha256(convert_to(canonical_url,'UTF8')),'hex'),:'operation',:'consent',clock_timestamp(),clock_timestamp()+interval '4 minutes'
FROM public.bookmarks WHERE id='e6000000-0000-4000-8000-000000000003' RETURNING id;
SQL
)"
  [[ "$job" =~ ^[0-9a-f-]{36}$ ]]
  docker run --rm --network "container:$database" "${common[@]}" --log-driver none \
   -e CI_FETCH_DB_PASSWORD --mount "type=bind,src=$PWD/tests/source-fetch-snapshot.integration.cjs,dst=/workspace/ci-snapshot.cjs,readonly" \
   --entrypoint node "${SOURCE_EGRESS_API_IMAGE:-}" /workspace/ci-snapshot.cjs "$mode"
  expected='CAPTURED|SNAPSHOT_STORED|true|true'
  if [ "$mode" = missing ] || [ "$mode" = revoked ]; then expected='CANCELLED||true|true'; fi
  test "$(db -At -v job="$job" <<'SQL'
SELECT status||'|'||coalesce(result_code,'')||'|'||(lease_id IS NULL)::text||'|'||(lease_until IS NULL)::text
FROM public.source_capture_jobs WHERE id=:'job'::uuid;
SQL
)" = "$expected"
  count=2
  if [ "$mode" = created ] || [ "$mode" = duplicate ]; then count=1; fi
  test "$(db -Atc 'SELECT count(*) FROM public.content_snapshots')" = "$count"
 done
 test "$(db -Atc "SELECT count(*) FROM public.content_snapshots WHERE article_text IN ('fixture version one','fixture version two') AND access_scope='PRIVATE' AND content_trust='UNTRUSTED_SOURCE' AND final_url_sha256 IS NOT NULL")" = 2
 # Check replay with terminal captured rows present.
 for migration in apps/api/db/030_source_capture_review_lease.sql apps/api/db/034_source_fetch_outcomes.sql apps/api/db/035_source_fetch_snapshot.sql; do db < "$migration"; done
 test "$(db -Atc "SELECT count(*) FROM public.source_capture_jobs WHERE status='CAPTURED'")" = 3
 echo 'SOURCE-04b4a PASS: atomic storage, duplicate, new version and storage-rights denial'
 # SOURCE-04b4b: actual TLS -> bounded IPC -> restricted DB snapshot.
 db <<'SQL'
INSERT INTO public.source_read_evidence(owner_id,canonical_url_sha256,target_url_sha256,operation,basis,evidence_reference,issued_at,valid_until)
SELECT owner_id,encode(sha256(convert_to(canonical_url,'UTF8')),'hex'),encode(sha256(convert_to(canonical_url,'UTF8')),'hex'),
 'REFRESH_SOURCE','LICENSE_PERMITS_TRANSIENT_READ','ci:snapshot-ipc-read',clock_timestamp()-interval '1 minute',clock_timestamp()+interval '10 minutes'
FROM public.bookmarks WHERE id='e5000000-0000-4000-8000-000000000003';
SQL
 for snapshot_case in snapshot-deny snapshot duplicate; do
  mode=snapshot
  if [ "$snapshot_case" = snapshot-deny ]; then mode=snapshot-deny; fi
  if [ "$snapshot_case" = snapshot ]; then
   db <<'SQL'
INSERT INTO public.source_storage_rights(owner_id,canonical_url_sha256,raw_content_sha256,final_url_sha256,rights_basis,rights_reference,issued_at,valid_until)
SELECT owner_id,encode(sha256(convert_to(canonical_url,'UTF8')),'hex'),
 encode(sha256(convert_to('isolated Docker TLS fixture','UTF8')),'hex'),encode(sha256(convert_to(canonical_url,'UTF8')),'hex'),
 'LICENSE_PERMITS_STORAGE','ci:snapshot-ipc-storage',clock_timestamp()-interval '1 minute',clock_timestamp()+interval '10 minutes'
FROM public.bookmarks WHERE id='e5000000-0000-4000-8000-000000000003';
SQL
  fi
  job="$(db -At <<'SQL'
INSERT INTO public.source_capture_jobs(owner_id,session_id,bookmark_id,request_id,source_url_sha256,operation,consent,created_at,expires_at)
SELECT owner_id,'e5000000-0000-4000-8000-000000000002',id,gen_random_uuid(),
 encode(sha256(convert_to(canonical_url,'UTF8')),'hex'),'REFRESH_SOURCE','EXPLICIT_REFRESH_PERMISSION',
 clock_timestamp(),clock_timestamp()+interval '4 minutes'
FROM public.bookmarks WHERE id='e5000000-0000-4000-8000-000000000003' RETURNING id;
SQL
)"
  [[ "$job" =~ ^[0-9a-f-]{36}$ ]]
  test "$(sudo readlink /proc/$ap/ns/net)" = "$ans"
  test "$(sudo readlink /proc/$dp/ns/net)" = "$dns"
  a nft -s list table inet collection_egress > "$d/pre-snapshot.nft"
  cmp "$d/installed.nft" "$d/pre-snapshot.nft"
  before="$(docker exec "$peer" cat /tmp/requests)"
  broker="$(docker create -i --log-driver none --network "container:$database" "${common[@]}" \
   -e CI_FETCH_DB_PASSWORD --mount "type=bind,src=$PWD/tests/source-egress-postgres-docker.fixture.cjs,dst=/workspace/ci-broker.cjs,readonly" \
   --entrypoint node "${SOURCE_EGRESS_API_IMAGE:-}" /workspace/ci-broker.cjs "$mode")"
  egress="$(docker create -i --log-driver none --network "container:$anchor" "${common[@]}" \
   --mount "type=bind,src=$d/ca.crt,dst=/fixture-ca.crt,readonly" \
   -e NODE_EXTRA_CA_CERTS=/fixture-ca.crt "$tag" node fixture.cjs snapshot)"
  node scripts/ci/source-egress-docker-relay.cjs "$broker" "$egress" "$mode" "$database"
  after="$(docker exec "$peer" cat /tmp/requests)"
  test "$after" = "$((before+1))"
  expected='CAPTURED|SNAPSHOT_STORED'
  count=1
  if [ "$mode" = snapshot-deny ]; then expected='CANCELLED|'; count=0; fi
  test "$(db -At -v job="$job" <<'SQL'
SELECT status||'|'||coalesce(result_code,'') FROM public.source_capture_jobs WHERE id=:'job'::uuid;
SQL
)" = "$expected"
  test "$(db -Atc "SELECT count(*) FROM public.content_snapshots WHERE bookmark_id='e5000000-0000-4000-8000-000000000003'")" = "$count"
  if [ "$count" = 1 ]; then
   test "$(db -Atc "SELECT article_text FROM public.content_snapshots WHERE bookmark_id='e5000000-0000-4000-8000-000000000003'")" = 'isolated Docker TLS fixture'
   version="$(db -Atc "SELECT id||'|'||retention_until::text FROM public.content_snapshots WHERE bookmark_id='e5000000-0000-4000-8000-000000000003'")"
   if [ "$snapshot_case" = snapshot ]; then first_version="$version"; else test "$version" = "$first_version"; fi
  fi
  docker rm "$broker" "$egress" >/dev/null
  broker=; egress=
  a nft -s list table inet collection_egress > "$d/post-snapshot.nft"
  cmp "$d/installed.nft" "$d/post-snapshot.nft"
 done
 echo 'SOURCE-04b4b PASS: isolated real TLS, bounded snapshot IPC, denied rights and deduplication'
 db -c 'ALTER ROLE source_fetch_worker NOLOGIN PASSWORD NULL'
 test "$(db -Atc "SELECT rolcanlogin FROM pg_roles WHERE rolname='source_fetch_worker'")" = f
 unset POSTGRES_PASSWORD CI_FETCH_DB_PASSWORD
 echo 'SOURCE-04b2d3g PASS: real restricted PostgreSQL leases through cross-container IPC and isolated TLS'
fi
