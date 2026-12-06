#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
IMAGE="source-ai-gpu-systemd-ci"
CID="source-ai-gpu-systemd-${GITHUB_RUN_ID:-local}-$$"

cleanup() {
  docker rm -f "$CID" >/dev/null 2>&1 || true
}
trap cleanup EXIT

# Ubuntu 24.04 with the Node 22 runtime copied from the official Node image.
docker build --tag "$IMAGE" --file - "$ROOT" <<'DOCKERFILE'
FROM node:22-bookworm AS node_runtime
FROM ubuntu:24.04
COPY --from=node_runtime /usr/local/bin/node /usr/local/bin/node
RUN apt-get update -qq \
 && apt-get install -y --no-install-recommends systemd systemd-sysv openssl iproute2 passwd util-linux ca-certificates libstdc++6 \
 && ln -sf /usr/local/bin/node /usr/bin/node \
 && apt-get clean \
 && rm -rf /var/lib/apt/lists/*
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
DOCKERFILE

# This is an ephemeral, privileged container with its own network namespace.
# The GitHub-hosted runner is disposable; no user GPU host is touched.
docker run --detach \
  --name "$CID" \
  --privileged \
  --cgroupns=private \
  --tmpfs /run \
  --tmpfs /run/lock \
  --tmpfs /tmp \
  --volume /sys/fs/cgroup:/sys/fs/cgroup:rw \
  --volume "$ROOT:/workspace:ro" \
  "$IMAGE" >/dev/null

ready=0
for i in $(seq 1 45); do
  if docker exec "$CID" systemctl show --property=Version --value >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 2
done
if [ "$ready" -ne 1 ]; then
  docker logs "$CID" || true
  exit 1
fi

docker exec -i "$CID" bash -euo pipefail -s <<'CONTAINER'
test "$(cat /proc/1/comm)" = systemd
systemd_version="$(systemctl show --property=Version --value)"
printf "Ubuntu systemd version: %s\n" "$systemd_version"

useradd --create-home --home-dir /home/gpu-stage --shell /bin/bash gpu-stage
chmod 0700 /home/gpu-stage
stage_uid="$(id -u gpu-stage)"

bind_address="$(/usr/bin/node -e 'const os=require("node:os");const xs=Object.values(os.networkInterfaces()).flat().filter(x=>x&&x.family==="IPv4"&&!x.internal&&/^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(x.address));if(!xs.length)process.exit(1);process.stdout.write(xs[0].address)')"
test -n "$bind_address"

# Create independent server and client credentials. The configured pin is
# the actual fingerprint of the authorized client certificate.
runuser -u gpu-stage -- /usr/bin/node /workspace/infra/gpu/source-ai-pki.cjs init-ca /home/gpu-stage/ca 365 >/dev/null
runuser -u gpu-stage -- /usr/bin/node /workspace/infra/gpu/source-ai-pki.cjs issue /home/gpu-stage/ca /home/gpu-stage/server server gpu.internal 30 >/dev/null
client_json="$(runuser -u gpu-stage -- /usr/bin/node /workspace/infra/gpu/source-ai-pki.cjs issue /home/gpu-stage/ca /home/gpu-stage/client-good client gpu-client.internal 30)"
runuser -u gpu-stage -- /usr/bin/node /workspace/infra/gpu/source-ai-pki.cjs issue /home/gpu-stage/ca /home/gpu-stage/client-wrong client gpu-wrong.internal 30 >/dev/null
client_fingerprint="$(/usr/bin/node -e 'process.stdout.write(JSON.parse(process.argv[1]).fingerprint256)' "$client_json")"
test "${#client_fingerprint}" -eq 64

cat > /home/gpu-stage/gpu.env <<EOF
SOURCE_AI_GPU_BIND_ADDRESS=$bind_address
SOURCE_AI_GPU_TLS_PORT=18443
SOURCE_AI_GPU_UPSTREAM_PORT=18080
SOURCE_AI_GPU_MODEL=ci-model
SOURCE_AI_GPU_CLIENT_SHA256=$client_fingerprint
EOF
chown gpu-stage:gpu-stage /home/gpu-stage/gpu.env
chmod 0600 /home/gpu-stage/gpu.env

stage_output="$(runuser -u gpu-stage -- /usr/bin/node /workspace/infra/gpu/source-ai-install-bundle.cjs --stage /home/gpu-stage/gpu.env /home/gpu-stage/server /home/gpu-stage/bundle)"
manifest_hash="$(/usr/bin/node -e 'process.stdout.write(JSON.parse(process.argv[1]).manifestSha256)' "$stage_output")"
test "${#manifest_hash}" -eq 64

# Copy the exact trusted runtime into a root-owned, non-writable bootstrap.
install -d -o root -g root -m 0755 /opt/source-ai-bootstrap
for name in \
  source-ai-root-snapshot.cjs \
  source-ai-verify-bundle.cjs \
  source-ai-host-preflight.cjs \
  source-ai-reverse-proxy.cjs \
  source-ai-install-disabled.cjs \
  source-ai-gpu-proxy.service
do
  install -o root -g root -m 0644 "/workspace/infra/gpu/$name" "/opt/source-ai-bootstrap/$name"
done
install -d -o root -g root -m 0700 /var/lib/source-ai-gpu
install -d -o root -g root -m 0700 /var/lib/source-ai-gpu/snapshots
snapshot_output="$(/usr/bin/node /opt/source-ai-bootstrap/source-ai-root-snapshot.cjs --capture /home/gpu-stage/bundle "$stage_uid" /var/lib/source-ai-gpu/snapshots approved-gpu-ci "$manifest_hash")"
snapshot="$(/usr/bin/node -e 'process.stdout.write(JSON.parse(process.argv[1]).snapshot)' "$snapshot_output")"
# Real local-only upstream used by the systemd-managed proxy.
cat > /run/source-ai-test-upstream.cjs <<'UPSTREAM'
'use strict';
const http=require('node:http');
http.createServer((req,res)=>{
 const chunks=[];
 req.on('data',c=>chunks.push(c));
 req.on('end',()=>{
  let body={};
  try{body=chunks.length?JSON.parse(Buffer.concat(chunks).toString('utf8')):{};}catch{}
  res.setHeader('Content-Type','application/json');
  if(req.method==='GET'&&req.url==='/v1/models'){
   res.end(JSON.stringify({data:[{id:'ci-model',object:'model'}]}));return;
  }
  if(req.method==='POST'&&req.url==='/v1/chat/completions'){
   res.end(JSON.stringify({id:'ci-response',object:'chat.completion',model:body.model,choices:[{index:0,message:{role:'assistant',content:'{"ok":true}'},finish_reason:'stop'}]}));return;
  }
  res.statusCode=404;res.end('{"error":"not_found"}');
 });
}).listen(18080,'127.0.0.1');
UPSTREAM
systemd-run --unit=source-ai-test-upstream.service --property=Restart=no /usr/bin/node /run/source-ai-test-upstream.cjs >/dev/null
ready=0
for i in $(seq 1 30); do
  if ss -H -ltn | grep -Eq '127\.0\.0\.1:18080([[:space:]]|$)'; then ready=1; break; fi
  sleep 1
done
test "$ready" -eq 1

/usr/bin/node /opt/source-ai-bootstrap/source-ai-install-disabled.cjs --install-disabled "$snapshot" "$manifest_hash"

systemctl daemon-reload
systemd-analyze verify /etc/systemd/system/source-ai-gpu-proxy.service
enabled="$(systemctl is-enabled source-ai-gpu-proxy.service 2>/dev/null || true)"
test "$enabled" = disabled

systemctl start source-ai-gpu-proxy.service
ready=0
for i in $(seq 1 30); do
  if systemctl is-active --quiet source-ai-gpu-proxy.service && ss -H -ltn | grep -Fq "$bind_address:18443"; then
    ready=1; break
  fi
  sleep 1
done
if [ "$ready" -ne 1 ]; then
  systemctl status --no-pager source-ai-gpu-proxy.service || true
  journalctl -u source-ai-gpu-proxy.service --no-pager -n 80 || true
  exit 1
fi

service_uid="$(id -u source-ai-gpu)"
pid="$(systemctl show --property=MainPID --value source-ai-gpu-proxy.service)"
test "$pid" -gt 1
process_uid="$(awk '/^Uid:/ {print $2}' "/proc/$pid/status")"
no_new_privs="$(awk '/^NoNewPrivs:/ {print $2}' "/proc/$pid/status")"
cap_bnd="$(awk '/^CapBnd:/ {print $2}' "/proc/$pid/status")"
test "$process_uid" = "$service_uid"
test "$no_new_privs" = 1
test "$cap_bnd" = 0000000000000000
test "$(systemctl show --property=User --value source-ai-gpu-proxy.service)" = source-ai-gpu
test "$(systemctl show --property=NoNewPrivileges --value source-ai-gpu-proxy.service)" = yes
test "$(systemctl show --property=ProtectSystem --value source-ai-gpu-proxy.service)" = strict

cat > /run/source-ai-test-client.cjs <<'CLIENT'
'use strict';
const assert=require('node:assert/strict');
const https=require('node:https');
const fs=require('node:fs');
const ca=fs.readFileSync('/home/gpu-stage/ca/ca.crt');
const bind=process.env.BIND_ADDRESS;
function request({identity='good',method='GET',path='/v1/models',payload}={}){
 const headers={};
 let body;
 if(payload!==undefined){
  body=Buffer.from(JSON.stringify(payload));
  headers['Content-Type']='application/json';
  headers['Content-Length']=String(body.length);
 }
 const options={
  hostname:'gpu.internal',port:18443,path,method,headers,ca,
  lookup:(hostname,opts,callback)=>{
   if(opts.all)return callback(null,[{address:bind,family:4}]);
   callback(null,bind,4);
  }
 };
 if(identity==='good'){
  options.cert=fs.readFileSync('/home/gpu-stage/client-good/client.crt');
  options.key=fs.readFileSync('/home/gpu-stage/client-good/client.key');
 }else if(identity==='wrong'){
  options.cert=fs.readFileSync('/home/gpu-stage/client-wrong/client.crt');
  options.key=fs.readFileSync('/home/gpu-stage/client-wrong/client.key');
 }
 return new Promise((resolve,reject)=>{
  const req=https.request(options,res=>{
   const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(chunks).toString('utf8')}));
  });
  req.setTimeout(5000,()=>req.destroy(new Error('client_timeout')));
  req.on('error',reject);
  if(body)req.write(body);
  req.end();
 });
}
(async()=>{
 const models=await request();
 assert.equal(models.status,200);
 assert.equal(JSON.parse(models.body).data[0].id,'ci-model');

 const payload={model:'ci-model',messages:[{role:'system',content:'Return JSON only.'},{role:'user',content:'health check'}],stream:false,temperature:0,max_tokens:2048,response_format:{type:'json_object'}};
 const completion=await request({method:'POST',path:'/v1/chat/completions',payload});
 assert.equal(completion.status,200);
 assert.equal(JSON.parse(completion.body).choices[0].message.content,'{"ok":true}');

 const invalid=await request({method:'POST',path:'/v1/chat/completions',payload:{...payload,model:'wrong-model'}});
 assert.equal(invalid.status,400);

 const wrong=await request({identity:'wrong'});
 assert.equal(wrong.status,403);

 let noCertificateRejected=false;
 try{
  const noCertificate=await request({identity:'none'});
  noCertificateRejected=noCertificate.status===403;
 }catch{noCertificateRejected=true;}
 assert.equal(noCertificateRejected,true);

 console.log('mTLS valid client, certificate pin, invalid request and missing-client rejection: PASS');
})().catch(e=>{console.error(e);process.exitCode=1;});
CLIENT

BIND_ADDRESS="$bind_address" /usr/bin/node /run/source-ai-test-client.cjs
systemctl restart source-ai-gpu-proxy.service
ready=0
for i in $(seq 1 30); do
  if systemctl is-active --quiet source-ai-gpu-proxy.service && ss -H -ltn | grep -Fq "$bind_address:18443"; then ready=1; break; fi
  sleep 1
done
test "$ready" -eq 1
BIND_ADDRESS="$bind_address" /usr/bin/node /run/source-ai-test-client.cjs

systemctl stop source-ai-gpu-proxy.service
ready=0
for i in $(seq 1 20); do
  if ! ss -H -ltn | grep -Fq "$bind_address:18443"; then ready=1; break; fi
  sleep 1
done
test "$ready" -eq 1
! systemctl is-active --quiet source-ai-gpu-proxy.service
systemctl stop source-ai-test-upstream.service

printf "SOURCE-04AB-001 Ubuntu 24.04 systemd lifecycle and live mTLS acceptance: PASS\n"
printf "systemd_pid1=verified\n"
printf "service_user_and_sandbox=verified\n"
printf "systemd_start_restart_stop=verified\n"
printf "mTLS_client_pin_and_proxy_routes=verified\n"
printf "service_enablement=disabled\n"
printf "firewall_changes=not_performed\n"
CONTAINER
