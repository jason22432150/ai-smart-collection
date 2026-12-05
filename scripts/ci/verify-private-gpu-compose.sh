#!/usr/bin/env bash
# Disposable project only: render config and exercise real container with synthetic TLS.
set -euo pipefail
cd "$(dirname "$0")/../.."
d="$(mktemp -d)"
project="collection-gpu-ci-$$"
base=(docker compose --project-name "$project" --env-file "$d/private.env" -f infra/compose.private.yaml)
gpu=("${base[@]}" -f infra/compose.private.gpu.yaml --profile source-ai)
cleanup(){
  "${gpu[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  sudo rm -rf "$d"
}
trap cleanup EXIT
umask 077
node scripts/ci/private-compose-fixture.cjs > "$d/private.env"
export SOURCE_AI_WORKER_MODE=private-mtls SOURCE_AI_WORKER_DB_PASSWORD="$(openssl rand -hex 32)"
export SOURCE_AI_WORKER_MODEL=ci-no-matching-job SOURCE_AI_WORKER_TLS_ADDRESS=192.168.255.254
export SOURCE_AI_WORKER_TLS_PORT=18443 SOURCE_AI_WORKER_TLS_SERVER_NAME=gpu.internal
export SOURCE_AI_WORKER_TLS_CERT_DIR="$d/client"
mkdir -m 700 "$d/client"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=Disposable CI CA' -keyout "$d/ca.key" -out "$d/client/ca.crt" -addext basicConstraints=critical,CA:TRUE >/dev/null 2>&1
openssl req -newkey rsa:2048 -nodes -subj '/CN=Worker' -keyout "$d/client/client.key" -out "$d/client.csr" >/dev/null 2>&1
openssl x509 -req -in "$d/client.csr" -CA "$d/client/ca.crt" -CAkey "$d/ca.key" -CAcreateserial -days 1 -out "$d/client/client.crt" >/dev/null 2>&1
# Use a private CI host address; no TLS listener is started.
export SOURCE_AI_WORKER_TLS_ADDRESS="$(node -e 'const os=require("os");const a=Object.values(os.networkInterfaces()).flat().find(n=>n.family==="IPv4"&&!n.internal&&(/^(10\.|192\.168\.)/.test(n.address)||/^172\.(1[6-9]|2\d|3[01])\./.test(n.address)));if(!a)process.exit(1);process.stdout.write(a.address)')"
node --env-file="$d/private.env" scripts/private-deployment-preflight.cjs --runtime-compose
"${base[@]}" config --quiet
"${gpu[@]}" config --format json > "$d/compose.json"
node - "$d/compose.json" <<'NODE'
const assert=require('node:assert/strict'),fs=require('node:fs');
const c=JSON.parse(fs.readFileSync(process.argv[2]));
const w=c.services['source-ai-worker'];
assert.equal(w.environment.SOURCE_AI_WORKER_MODE,'private-mtls');
assert.equal(w.environment.SOURCE_AI_WORKER_ORIGIN,'');
assert.deepEqual(Object.keys(w.networks).sort(),['source-ai-db','source-ai-egress']);
assert.equal(c.networks['source-ai-db'].internal,true);
assert.ok(!c.networks['source-ai-egress'].internal);
assert.equal(w.volumes.length,1);
assert.equal(w.volumes[0].read_only,true);
assert.equal(w.volumes[0].bind.create_host_path,false);
assert.ok(!w.ports?.length);
assert.ok(!c.services.postgres.networks['source-ai-egress']);
assert.ok(!c.services.api.networks['source-ai-egress']);
assert.ok(!c.services['source-ai-provision'].volumes.some(v=>v.target==='/run/source-ai-tls'));
NODE
# Container UID 1000 must own the key; CI runner owns disposable source files.
sudo chown -R 1000:1000 "$d/client"
sudo chmod 700 "$d/client"
sudo chmod 600 "$d/client/client.key"
# Wait only for the persistent database; one-shot services must exit successfully.
"${gpu[@]}" up -d --wait --wait-timeout 120 postgres
"${gpu[@]}" run --rm --no-deps -T migrate
"${gpu[@]}" run --rm --no-deps -T source-ai-provision
"${gpu[@]}" build source-ai-worker
"${gpu[@]}" run --rm --no-deps -T source-ai-worker node apps/api/dist/source-ai-job-runner.cjs --check
# No model listener is started; verify safe refusal to consume a job.
if "${gpu[@]}" run --rm --no-deps -T source-ai-worker node apps/api/dist/source-ai-job-runner.cjs --once > "$d/once.log"; then
  echo 'GPU offline worker unexpectedly succeeded' >&2; exit 1
fi
grep -Fq '"outcome":"PROVIDER_UNAVAILABLE"' "$d/once.log"
echo 'SOURCE-04r-001 PASS: explicit GPU overlay, read-only credentials, restricted role and offline gate.'
