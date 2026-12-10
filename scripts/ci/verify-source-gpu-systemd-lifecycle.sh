#!/usr/bin/env bash
set -euo pipefail
# Only the dedicated, disposable GitHub-hosted Ubuntu VM may run this test.
test "$EUID" -eq 0
test "$#" -eq 2
test "$GITHUB_ACTIONS" = true
test "$RUNNER_ENVIRONMENT" = github-hosted
test "$(cat /proc/1/comm)" = systemd
. /etc/os-release
test "$ID" = ubuntu
test "$VERSION_ID" = 24.04
root="$(realpath "$1")"
nodebin="$(realpath "$2")"
fw_ns=sourceaifw
fw_host=sourceaifw0
fw_peer=sourceaifw1
fw_listener_pid=''
fw_state_created=0
fw_override_dir=/run/systemd/system/source-ai-gpu-firewall-restore.service.d
# R18: assert the actual restore unit terminal snapshot, not only lock availability.
assert_restore_terminal() {
  local expected_active="$1" expected_sub="$2" expected_result="$3"
  local unit=source-ai-gpu-firewall-restore.service snapshot expected
  snapshot="$(systemctl show --no-pager --property=ActiveState,SubState,Result,MainPID,ControlPID,Job "$unit")"
  for expected in "ActiveState=$expected_active" "SubState=$expected_sub" "Result=$expected_result" "MainPID=0" "ControlPID=0" "Job="; do
    if ! grep -Fxq "$expected" <<< "$snapshot"; then
      printf 'Unexpected restore terminal state: expected %s\n%s\n' "$expected" "$snapshot" >&2
      return 1
    fi
  done
}

proxy_override_dir=/run/systemd/system/source-ai-gpu-proxy.service.d
test "$("$nodebin" -p 'process.versions.node.split(".")[0]')" = 22
# Fail before modifying anything if fixed resources already exist.
for p in /opt/source-ai-bootstrap /opt/source-ai-gpu /etc/source-ai-gpu /var/lib/source-ai-gpu /var/lib/source-ai-gpu-ci-stage /etc/systemd/system/source-ai-gpu-proxy.service /etc/systemd/system/source-ai-gpu-firewall-restore.service /var/lib/source-ai-gpu-firewall /run/source-ai-test-upstream.cjs /run/source-ai-firewall-test-upstream.cjs /run/source-ai-firewall-test-upstream.ready /run/source-ai-firewall-test-policy.nft /run/systemd/system/source-ai-gpu-firewall-restore.service.d /run/systemd/system/source-ai-gpu-proxy.service.d /run/source-ai-firewall-proxy.env /run/source-ai-firewall-drift-before /run/source-ai-firewall-drift-after /run/source-ai-test-client.cjs /run/source-ai-gpu /usr/bin/node.source-ai-ci-backup; do
  if [ -e "$p" ] || [ -L "$p" ]; then echo "fixture_path_conflict" >&2; exit 1; fi
done
for u in gpu-stage source-ai-gpu; do
  for database in passwd group; do
    if getent "$database" "$u" >/dev/null; then echo "fixture_identity_conflict" >&2; exit 1; else test "$?" -eq 2; fi
  done
done
for unit in source-ai-test-upstream.service source-ai-gpu-proxy.service source-ai-gpu-firewall-restore.service; do
  state="$(systemctl show --property=LoadState --value "$unit")"
  test "$state" = not-found
done
for link in sourceaici0 sourceaici1 "$fw_host" "$fw_peer"; do
  if ip link show "$link" >/dev/null 2>&1; then echo "fixture_link_conflict" >&2; exit 1; fi
done
if ip netns list | awk '{print $1}' | grep -Fxq "$fw_ns"; then echo "fixture_namespace_conflict" >&2; exit 1; fi
addresses="$(ip -4 addr show)"
listeners="$(ss -H -ltn)"
if grep -Fq '192.168.254.253/' <<< "$addresses" || grep -Eq ':(18080|18443)([[:space:]]|$)' <<< "$listeners"; then
  echo "fixture_address_or_port_conflict" >&2; exit 1
fi
node_changed=0
node_saved=0
opt_changed=0
opt_owner=''
opt_mode=''
cleanup() {
  rc=$?
  trap - EXIT
  if [ "$rc" -ne 0 ]; then
    systemctl status --no-pager source-ai-gpu-proxy.service source-ai-gpu-firewall-restore.service source-ai-test-upstream.service || true
    journalctl -u source-ai-gpu-proxy.service -u source-ai-gpu-firewall-restore.service -u source-ai-test-upstream.service --no-pager -n 160 || true
  fi
  systemctl stop source-ai-gpu-firewall-restore.service source-ai-gpu-proxy.service source-ai-test-upstream.service >/dev/null 2>&1 || true
  if [ -n "$fw_listener_pid" ]; then kill "$fw_listener_pid" 2>/dev/null || true; wait "$fw_listener_pid" 2>/dev/null || true; fi
  rm -rf -- "$fw_override_dir" "$proxy_override_dir"
  systemctl daemon-reload >/dev/null 2>&1 || true
  ip netns del "$fw_ns" >/dev/null 2>&1 || true
  ip link del "$fw_peer" >/dev/null 2>&1 || true
  if [ "$fw_state_created" = 1 ]; then rm -rf -- /var/lib/source-ai-gpu-firewall; fi
  rm -f /run/source-ai-firewall-test-upstream.cjs /run/source-ai-firewall-test-upstream.ready /run/source-ai-firewall-test-policy.nft /run/source-ai-firewall-proxy.env /run/source-ai-firewall-drift-before /run/source-ai-firewall-drift-after
  rm -rf -- /run/source-ai-gpu
  ip link del sourceaici0 >/dev/null 2>&1 || true
  if [ "$node_changed" = 1 ]; then rm -f /usr/bin/node; fi
  if [ "$node_saved" = 1 ]; then mv /usr/bin/node.source-ai-ci-backup /usr/bin/node; fi
  if [ "$opt_changed" = 1 ]; then
    chown "$opt_owner" /opt
    chmod "$opt_mode" /opt
  fi
  # Remaining fixture files/accounts are destroyed with this dedicated VM.
  exit "$rc"
}
trap cleanup EXIT
# The production installer correctly rejects untrusted parent directories.
# Hosted images can have developer-writable /opt; only on this disposable VM,
# establish a root-controlled top-level /opt and restore its metadata on exit.
test "$(realpath /opt)" = /opt
test -d /opt
opt_owner="$(stat -c '%u:%g' /opt)"
opt_mode="$(stat -c '%a' /opt)"
printf 'CI ancestor metadata before fixture setup:\n'
stat -c '%n uid=%u gid=%g mode=%a' / /opt /var /var/lib /etc /etc/systemd /etc/systemd/system
opt_changed=1
chown root:root /opt
chmod go-w /opt
# Do not weaken the installer's checks or alter other shared directories.
for p in / /opt /var /var/lib /etc /etc/systemd /etc/systemd/system; do
  test "$(realpath "$p")" = "$p"
  test "$(stat -c '%u' "$p")" = 0
  mode="$(stat -c '%a' "$p")"
  if (( (8#$mode & 022) != 0 )); then echo "unsafe_fixture_ancestor: $p" >&2; exit 1; fi
done
install -d -o root -g root -m 0755 /var/lib/source-ai-gpu-ci-stage
if [ "$(readlink -f /usr/bin/node || true)" != "$nodebin" ]; then
  if [ -e /usr/bin/node ] || [ -L /usr/bin/node ]; then
    mv /usr/bin/node /usr/bin/node.source-ai-ci-backup
    node_saved=1
  fi
  node_changed=1
  install -o root -g root -m 0755 "$nodebin" /usr/bin/node
fi
test "$(/usr/bin/node -p 'process.versions.node.split(".")[0]')" = 22
install -d -o root -g root -m 0755 /opt/source-ai-bootstrap
for name in source-ai-root-snapshot.cjs source-ai-verify-bundle.cjs source-ai-host-preflight.cjs source-ai-reverse-proxy.cjs source-ai-install-disabled.cjs source-ai-gpu-proxy.service source-ai-firewall-transaction.cjs source-ai-firewall-policy.cjs source-ai-firewall-audit.cjs source-ai-gpu-firewall-restore.service source-ai-pki.cjs source-ai-install-bundle.cjs; do
  install -o root -g root -m 0644 "$root/infra/gpu/$name" "/opt/source-ai-bootstrap/$name"
done

test "$(cat /proc/1/comm)" = systemd
systemd_version="$(systemctl show --property=Version --value)"
printf "Ubuntu systemd version: %s\n" "$systemd_version"

useradd --create-home --home-dir /var/lib/source-ai-gpu-ci-stage/operator --shell /bin/bash gpu-stage
chmod 0700 /var/lib/source-ai-gpu-ci-stage/operator
stage_uid="$(id -u gpu-stage)"

bind_address=192.168.254.253
ip link add sourceaici0 type veth peer name sourceaici1
ip addr add "$bind_address/32" dev sourceaici0
ip link set sourceaici0 up
ip link set sourceaici1 up
printf 'CI-only private interface ready\n'

# Create independent server and client credentials. The configured pin is
# the actual fingerprint of the authorized client certificate.
runuser -u gpu-stage -- /usr/bin/node /opt/source-ai-bootstrap/source-ai-pki.cjs init-ca /var/lib/source-ai-gpu-ci-stage/operator/ca 365 >/dev/null
runuser -u gpu-stage -- /usr/bin/node /opt/source-ai-bootstrap/source-ai-pki.cjs issue /var/lib/source-ai-gpu-ci-stage/operator/ca /var/lib/source-ai-gpu-ci-stage/operator/server server gpu.internal 30 >/dev/null
client_json="$(runuser -u gpu-stage -- /usr/bin/node /opt/source-ai-bootstrap/source-ai-pki.cjs issue /var/lib/source-ai-gpu-ci-stage/operator/ca /var/lib/source-ai-gpu-ci-stage/operator/client-good client gpu-client.internal 30)"
runuser -u gpu-stage -- /usr/bin/node /opt/source-ai-bootstrap/source-ai-pki.cjs issue /var/lib/source-ai-gpu-ci-stage/operator/ca /var/lib/source-ai-gpu-ci-stage/operator/client-wrong client gpu-wrong.internal 30 >/dev/null
client_fingerprint="$(/usr/bin/node -e 'process.stdout.write(JSON.parse(process.argv[1]).fingerprint256)' "$client_json")"
test "${#client_fingerprint}" -eq 64

cat > /var/lib/source-ai-gpu-ci-stage/operator/gpu.env <<EOF
SOURCE_AI_GPU_BIND_ADDRESS=$bind_address
SOURCE_AI_GPU_TLS_PORT=18443
SOURCE_AI_GPU_UPSTREAM_PORT=18080
SOURCE_AI_GPU_MODEL=ci-model
SOURCE_AI_GPU_CLIENT_SHA256=$client_fingerprint
EOF
chown gpu-stage:gpu-stage /var/lib/source-ai-gpu-ci-stage/operator/gpu.env
chmod 0600 /var/lib/source-ai-gpu-ci-stage/operator/gpu.env

stage_output="$(runuser -u gpu-stage -- /usr/bin/node /opt/source-ai-bootstrap/source-ai-install-bundle.cjs --stage /var/lib/source-ai-gpu-ci-stage/operator/gpu.env /var/lib/source-ai-gpu-ci-stage/operator/server /var/lib/source-ai-gpu-ci-stage/operator/bundle)"
manifest_hash="$(/usr/bin/node -e 'process.stdout.write(JSON.parse(process.argv[1]).manifestSha256)' "$stage_output")"
test "${#manifest_hash}" -eq 64

install -d -o root -g root -m 0700 /var/lib/source-ai-gpu
install -d -o root -g root -m 0700 /var/lib/source-ai-gpu/snapshots
printf 'CI snapshot ancestor metadata:\n'
stat -c '%n uid=%u gid=%g mode=%a' /opt /opt/source-ai-bootstrap /var/lib/source-ai-gpu-ci-stage /var/lib/source-ai-gpu-ci-stage/operator /var/lib/source-ai-gpu-ci-stage/operator/bundle /var/lib/source-ai-gpu /var/lib/source-ai-gpu/snapshots
snapshot_output="$(/usr/bin/node /opt/source-ai-bootstrap/source-ai-root-snapshot.cjs --capture /var/lib/source-ai-gpu-ci-stage/operator/bundle "$stage_uid" /var/lib/source-ai-gpu/snapshots approved-gpu-ci "$manifest_hash")"
snapshot="$(/usr/bin/node -e 'process.stdout.write(JSON.parse(process.argv[1]).snapshot)' "$snapshot_output")"
printf 'Root snapshot capture verified\n'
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
systemd-analyze verify /etc/systemd/system/source-ai-gpu-proxy.service /etc/systemd/system/source-ai-gpu-firewall-restore.service
fw_enabled="$(systemctl is-enabled source-ai-gpu-firewall-restore.service 2>/dev/null || true)"
test "$fw_enabled" = disabled
if systemctl is-active --quiet source-ai-gpu-firewall-restore.service; then echo "unexpected_active_firewall_restore" >&2; exit 1; fi
enabled="$(systemctl is-enabled source-ai-gpu-proxy.service 2>/dev/null || true)"
test "$enabled" = disabled
if systemctl is-active --quiet source-ai-gpu-proxy.service; then echo "unexpected_active_service" >&2; exit 1; fi
listeners="$(ss -H -ltn)"
if grep -Eq "(:18443)([[:space:]]|$)" <<< "$listeners"; then echo "unexpected_proxy_listener" >&2; exit 1; fi
printf "Disabled installation verified\n"

printf "Starting systemd-managed proxy\n"
systemctl start source-ai-gpu-proxy.service
test "$(systemctl show --property=ConditionResult --value source-ai-gpu-firewall-restore.service)" = no
assert_restore_terminal inactive dead success
test "$(systemctl show --property=ActiveState --value source-ai-gpu-firewall-restore.service)" = inactive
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

maintenance_lock=/run/source-ai-gpu/maintenance.lock
service_gid="$(getent group source-ai-gpu | cut -d: -f3)"
test "$(stat -c '%u:%g:%a' /run/source-ai-gpu)" = "0:$service_gid:750"
test "$(stat -c '%u:%g:%a' "$maintenance_lock")" = "0:$service_gid:640"
set +e
/usr/bin/flock --exclusive --nonblock --conflict-exit-code 75 "$maintenance_lock" /usr/bin/true
lock_conflict=$?
set -e
test "$lock_conflict" -eq 75
pid="$(systemctl show --property=MainPID --value source-ai-gpu-proxy.service)"
test "$pid" -gt 1
listeners="$(ss -H -ltn | awk '$4 ~ /:18443$/ {print $4}')"
test "$listeners" = "$bind_address:18443"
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
const ca=fs.readFileSync('/var/lib/source-ai-gpu-ci-stage/operator/ca/ca.crt');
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
  agent:false,hostname:'gpu.internal',port:18443,path,method,headers,ca,
  lookup:(hostname,opts,callback)=>{
   if(opts.all)return callback(null,[{address:bind,family:4}]);
   callback(null,bind,4);
  }
 };
 if(identity==='good'){
  options.cert=fs.readFileSync('/var/lib/source-ai-gpu-ci-stage/operator/client-good/client.crt');
  options.key=fs.readFileSync('/var/lib/source-ai-gpu-ci-stage/operator/client-good/client.key');
 }else if(identity==='wrong'){
  options.cert=fs.readFileSync('/var/lib/source-ai-gpu-ci-stage/operator/client-wrong/client.crt');
  options.key=fs.readFileSync('/var/lib/source-ai-gpu-ci-stage/operator/client-wrong/client.key');
 }
 return new Promise((resolve,reject)=>{
  const req=https.request(options,res=>{
   const chunks=[];res.on('error',reject);res.on('data',c=>chunks.push(c));res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(chunks).toString('utf8')}));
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
old_pid="$pid"
systemctl restart source-ai-gpu-proxy.service
ready=0
for i in $(seq 1 30); do
  if systemctl is-active --quiet source-ai-gpu-proxy.service && ss -H -ltn | grep -Fq "$bind_address:18443"; then ready=1; break; fi
  sleep 1
done
test "$ready" -eq 1
new_pid="$(systemctl show --property=MainPID --value source-ai-gpu-proxy.service)"
test "$new_pid" -gt 1
test "$new_pid" != "$old_pid"
BIND_ADDRESS="$bind_address" /usr/bin/node /run/source-ai-test-client.cjs

systemctl stop source-ai-gpu-proxy.service
ready=0
for i in $(seq 1 20); do
  if ! ss -H -ltn | grep -Fq "$bind_address:18443"; then ready=1; break; fi
  sleep 1
done
test "$ready" -eq 1
test "$(systemctl show --property=ActiveState --value source-ai-gpu-proxy.service)" = inactive
systemctl stop source-ai-test-upstream.service

# SOURCE-04AC-005: exercise the installed oneshot through systemd while its
# process is placed in a disposable network namespace. The host ruleset is untouched.
ip netns add "$fw_ns"
ip link add "$fw_host" type veth peer name "$fw_peer"
ip link set "$fw_host" netns "$fw_ns"
ip -n "$fw_ns" link set lo up
ip -n "$fw_ns" addr add 192.168.252.1/24 dev "$fw_host"
ip addr add 192.168.252.2/24 dev "$fw_peer"
ip -n "$fw_ns" link set "$fw_host" up
ip link set "$fw_peer" up
cat > /run/source-ai-firewall-test-upstream.cjs <<'UPSTREAM'
'use strict';
const fs=require('node:fs'),http=require('node:http');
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
}).listen(18080,'127.0.0.1',()=>fs.writeFileSync('/run/source-ai-firewall-test-upstream.ready','ready'));
UPSTREAM
ip netns exec "$fw_ns" /usr/bin/node /run/source-ai-firewall-test-upstream.cjs &
fw_listener_pid=$!
ready=0
for i in $(seq 1 30); do
  if [ -f /run/source-ai-firewall-test-upstream.ready ]; then ready=1; break; fi
  kill -0 "$fw_listener_pid"
  sleep 0.1
done
test "$ready" -eq 1
ip netns exec "$fw_ns" /usr/bin/node -e 'const assert=require("node:assert/strict");fetch("http://127.0.0.1:18080/v1/models").then(async r=>{assert.equal(r.status,200);assert.equal((await r.json()).data[0].id,"ci-model")}).catch(e=>{console.error(e);process.exitCode=1})'
install -d -o root -g root -m 0700 /var/lib/source-ai-gpu-firewall
fw_state_created=1
/usr/bin/node "$root/infra/gpu/source-ai-firewall-policy.cjs" --render 192.168.252.1 192.168.252.2 "$fw_host" 18443 18080 > /run/source-ai-firewall-test-policy.nft
fw_policy_sha="$(sha256sum /run/source-ai-firewall-test-policy.nft | awk '{print $1}')"
ip netns exec "$fw_ns" /usr/bin/node /opt/source-ai-gpu/source-ai-firewall-transaction.cjs --apply 192.168.252.1 192.168.252.2 "$fw_host" 18443 18080 "$fw_policy_sha" APPLY-SOURCE-AI-GPU-FIREWALL
ip netns exec "$fw_ns" nft delete table inet source_ai_gpu
fw_bind_address=192.168.252.1
fw_worker_address=192.168.252.2
mkdir -p "$fw_override_dir" "$proxy_override_dir"
cat > "$fw_override_dir/ci.conf" <<EOF
[Service]
NetworkNamespacePath=/run/netns/$fw_ns
EOF
cat > "$proxy_override_dir/ci.conf" <<EOF
[Service]
EnvironmentFile=
EnvironmentFile=/run/source-ai-firewall-proxy.env
NetworkNamespacePath=/run/netns/$fw_ns
EOF
cat > /run/source-ai-firewall-proxy.env <<EOF
SOURCE_AI_GPU_BIND_ADDRESS=$fw_bind_address
SOURCE_AI_GPU_TLS_PORT=18443
SOURCE_AI_GPU_UPSTREAM_PORT=18080
SOURCE_AI_GPU_MODEL=ci-model
SOURCE_AI_GPU_CLIENT_SHA256=$client_fingerprint
SOURCE_AI_GPU_CERT_DIR=/etc/source-ai-gpu/tls
EOF
chown root:root /run/source-ai-firewall-proxy.env
chmod 0600 /run/source-ai-firewall-proxy.env
systemctl daemon-reload
systemd-analyze verify /etc/systemd/system/source-ai-gpu-proxy.service /etc/systemd/system/source-ai-gpu-firewall-restore.service

# Starting the real proxy must pull in the required restore oneshot. The
# journal exists and the table is absent, so restoration must finish first.
if ! systemctl start source-ai-gpu-proxy.service; then
  systemctl status --no-pager source-ai-gpu-firewall-restore.service source-ai-gpu-proxy.service || true
  journalctl -u source-ai-gpu-firewall-restore.service -u source-ai-gpu-proxy.service --no-pager -n 160 || true
  exit 1
fi
ready=0
for i in $(seq 1 30); do
  if systemctl is-active --quiet source-ai-gpu-proxy.service && ip netns exec "$fw_ns" ss -H -ltn | grep -Fq "$fw_bind_address:18443"; then
    ready=1; break
  fi
  sleep 1
done
if [ "$ready" -ne 1 ]; then
  systemctl status --no-pager source-ai-gpu-proxy.service source-ai-gpu-firewall-restore.service || true
  journalctl -u source-ai-gpu-proxy.service -u source-ai-gpu-firewall-restore.service --no-pager -n 100 || true
  exit 1
fi
test "$(systemctl show --property=Result --value source-ai-gpu-firewall-restore.service)" = success
assert_restore_terminal active exited success
systemctl is-active --quiet source-ai-gpu-firewall-restore.service
test "$(systemctl is-enabled source-ai-gpu-firewall-restore.service 2>/dev/null || true)" = disabled
restore_enter="$(systemctl show --property=ActiveEnterTimestampMonotonic --value source-ai-gpu-firewall-restore.service)"
proxy_enter="$(systemctl show --property=ActiveEnterTimestampMonotonic --value source-ai-gpu-proxy.service)"
test "$restore_enter" -gt 0
test "$proxy_enter" -gt "$restore_enter"
ip netns exec "$fw_ns" nft list table inet source_ai_gpu | grep -F 'tcp dport 18443'
BIND_ADDRESS="$fw_bind_address" /usr/bin/node /run/source-ai-test-client.cjs

status_json="$(ip netns exec "$fw_ns" /usr/bin/node /opt/source-ai-gpu/source-ai-firewall-transaction.cjs --status)"
/usr/bin/node -e 'const assert=require("node:assert/strict");assert.equal(JSON.parse(process.argv[1]).status,"active")' "$status_json"
set +e
rollback_output="$(ip netns exec "$fw_ns" /usr/bin/node /opt/source-ai-gpu/source-ai-firewall-transaction.cjs --rollback 2>&1)"
rollback_status=$?
set -e
test "$rollback_status" -eq 2
test "$rollback_output" = gpu_firewall_maintenance_busy
printf "Proxy shared lease blocks V1 rollback; read-only status remains available: PASS\n"
printf "Proxy started only after successful firewall restore; live mTLS over isolated veth: PASS\n"

systemctl stop source-ai-gpu-proxy.service
ready=0
for i in $(seq 1 20); do
  if ! ip netns exec "$fw_ns" ss -H -ltn | grep -Fq "$fw_bind_address:18443"; then ready=1; break; fi
  sleep 1
done
test "$ready" -eq 1
test "$(systemctl show --property=ActiveState --value source-ai-gpu-proxy.service)" = inactive
/usr/bin/flock --exclusive --nonblock --conflict-exit-code 75 "$maintenance_lock" /usr/bin/true
systemctl stop source-ai-gpu-firewall-restore.service
assert_restore_terminal inactive dead success

# R21: run the actual CI-only coordinator in the proxy network namespace.
# A conservative TIME-WAIT result may persist after live mTLS; retry only
# that socket condition, never a failed service or an ambiguous inspection.
run_quiescence() {
  ip netns exec "$fw_ns" /usr/bin/node - "$root" "$maintenance_lock" "$service_uid" "$fw_host" "$1" <<'NODE'
const assert=require('node:assert/strict');
const [root,lock,uid,iface,expected]=process.argv.slice(2);
const {inspectProxyQuiescence,probeExclusiveLease}=require(root+'/tests/source-ai-gpu-maintenance-coordinator.support.cjs');
const config={version:2,proxyUid:uid,address:'192.168.252.1',workerAddress:'192.168.252.2',iface,tlsPort:'18443',upstreamPort:'18080'};
if(expected==='verified'){
 assert.equal(inspectProxyQuiescence(lock,config),'verified');
}else{
 assert.throws(()=>inspectProxyQuiescence(lock,config),e=>e.message===expected);
}
assert.equal(probeExclusiveLease(lock),'verified');
NODE
}
# The earlier live mTLS session can leave a TIME-WAIT socket for about a
# minute. Wait for the actual kernel port filter to become empty, bounded.
ready=0
for i in $(seq 1 90); do
  rows="$(ip netns exec "$fw_ns" /usr/bin/ss -H -n -t -a state all sport = :18443)"
  if [ -z "$rows" ]; then ready=1; break; fi
  sleep 1
done
test "$ready" -eq 1
run_quiescence verified

# R22: keep the restore oneshot active/exited so the next proxy start
# exercises its own shared lease, rather than the restore exclusive lease.
systemctl start source-ai-gpu-firewall-restore.service
assert_restore_terminal active exited success
(
  exec 9<"$maintenance_lock"
  /usr/bin/flock --exclusive --nonblock 9
  # A competing inspection must report contention without inspecting units.
  /usr/bin/node - "$root" "$maintenance_lock" <<'NODE'
const assert=require('node:assert/strict');
const [root,lock]=process.argv.slice(2);
const {inspectUnderExclusiveLease}=require(root+'/tests/source-ai-gpu-maintenance-coordinator.support.cjs');
assert.equal(inspectUnderExclusiveLease(lock,()=>assert.fail('inspection during contention')),'busy');
NODE
  # Type=simple may report start success before flock exits.
  systemctl start source-ai-gpu-proxy.service || true
  failed=0
  for i in $(seq 1 20); do
    if [ "$(systemctl show --property=ActiveState --value source-ai-gpu-proxy.service)" = failed ]; then failed=1; break; fi
    sleep 1
  done
  test "$failed" -eq 1
  test "$(systemctl show --property=ExecMainStatus --value source-ai-gpu-proxy.service)" = 75
  test "$(systemctl show --property=MainPID --value source-ai-gpu-proxy.service)" = 0
  test "$(systemctl show --property=NRestarts --value source-ai-gpu-proxy.service)" = 0
  rows="$(ip netns exec "$fw_ns" /usr/bin/ss -H -n -t -l sport = :18443)"
  test -z "$rows"
)
# After release, the supported proxy must be able to start normally.
systemctl reset-failed source-ai-gpu-proxy.service
systemctl start source-ai-gpu-proxy.service
ready=0
for i in $(seq 1 30); do
  if systemctl is-active --quiet source-ai-gpu-proxy.service && ip netns exec "$fw_ns" ss -H -ltn | grep -Fq "$fw_bind_address:18443"; then ready=1; break; fi
  sleep 1
done
test "$ready" -eq 1
# Exercise the candidate retry logic with the real service holding its lease.
ip netns exec "$fw_ns" /usr/bin/node - "$root" "$maintenance_lock" "$service_uid" "$fw_host" <<'NODE'
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const [root,lock,uid,iface]=process.argv.slice(2);
const {coordinateMaintenance,probeExclusiveLease,inspectProxyQuiescence}=require(root+'/tests/source-ai-gpu-maintenance-coordinator.support.cjs');
const config={version:2,proxyUid:uid,address:'192.168.252.1',workerAddress:'192.168.252.2',iface,tlsPort:'18443',upstreamPort:'18080'};
assert.equal(probeExclusiveLease(lock),'busy');
let attempts=0;
coordinateMaintenance({
 stop(){
  for(const unit of ['source-ai-gpu-proxy.service','source-ai-gpu-firewall-restore.service']){
   const r=spawnSync('/usr/bin/systemctl',['stop',unit],{encoding:'utf8',timeout:45000});
   assert.equal(r.status,0,r.stderr);
  }
 },
 attempt(){attempts++;return inspectProxyQuiescence(lock,config);},
 delay(){Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100);},
 maxAttempts:5
});
assert.ok(attempts>=1&&attempts<=5);
assert.equal(probeExclusiveLease(lock),'verified');
NODE
assert_restore_terminal inactive dead success
printf "SOURCE-04AC-011-R22 native maintenance contention and recovery: PASS\n"

# R23: deterministic kernel flock contention, with both services stopped.
# Hold an independent open file description and release it only on a chosen
# retry boundary; no scheduler-dependent sleeps are needed.
ip netns exec "$fw_ns" /usr/bin/node - "$root" "$maintenance_lock" "$service_uid" "$fw_host" <<'NODE'
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {spawnSync}=require('node:child_process');
const [root,lock,uid,iface]=process.argv.slice(2);
const {coordinateMaintenance,probeExclusiveLease,inspectProxyQuiescence}=require(root+'/tests/source-ai-gpu-maintenance-coordinator.support.cjs');
const config={version:2,proxyUid:uid,address:'192.168.252.1',workerAddress:'192.168.252.2',iface,tlsPort:'18443',upstreamPort:'18080'};
function scenario(releaseAfter){
 let fd=fs.openSync(lock,'r');
 let attempts=0,delays=0,stops=0;
 const outcomes=[];
 try{
  const held=spawnSync('/usr/bin/flock',['--exclusive','--nonblock','3'],{stdio:['ignore','pipe','pipe',fd],timeout:3000});
  assert.equal(held.status,0,held.stderr?.toString());
  const run=()=>coordinateMaintenance({
   stop(){
    stops++;
    for(const unit of ['source-ai-gpu-proxy.service','source-ai-gpu-firewall-restore.service']){
     const r=spawnSync('/usr/bin/systemctl',['stop',unit],{encoding:'utf8',timeout:45000});
     assert.equal(r.status,0,r.stderr);
    }
   },
   attempt(){attempts++;const outcome=inspectProxyQuiescence(lock,config);outcomes.push(outcome);return outcome;},
   delay(){
    delays++;
    if(delays===releaseAfter){fs.closeSync(fd);fd=undefined;}
   },
   maxAttempts:3
  });
  if(releaseAfter===2){
   run();
   assert.deepEqual(outcomes,['busy','busy','verified']);
  }else{
   assert.throws(run,e=>e.message==='maintenance_busy');
   assert.deepEqual(outcomes,['busy','busy','busy']);
   assert.equal(probeExclusiveLease(lock),'busy');
  }
  assert.equal(stops,1);assert.equal(attempts,3);assert.equal(delays,2);
 }finally{if(fd!==undefined)fs.closeSync(fd);}
 assert.equal(probeExclusiveLease(lock),'verified');
 assert.equal(inspectProxyQuiescence(lock,config),'verified');
}
scenario(2);
scenario(null);
NODE
assert_restore_terminal inactive dead success
printf "SOURCE-04AC-011-R23 bounded native maintenance retries: PASS\n"


# A drifted dedicated table must make the restore dependency fail. The
# proxy must not open its listener, and restore must leave the drift untouched.
ip netns exec "$fw_ns" nft add rule inet source_ai_gpu gpu_input counter drop
ip netns exec "$fw_ns" nft --stateless list table inet source_ai_gpu > /run/source-ai-firewall-drift-before
if systemctl start source-ai-gpu-proxy.service; then
  echo "proxy_started_with_drifted_firewall" >&2
  exit 1
fi
test "$(systemctl show --property=ActiveState --value source-ai-gpu-firewall-restore.service)" = failed
test "$(systemctl show --property=Result --value source-ai-gpu-firewall-restore.service)" = exit-code
test "$(systemctl show --property=ExecMainStatus --value source-ai-gpu-firewall-restore.service)" = 2
assert_restore_terminal failed failed exit-code
# The coordinator must refuse the actual failed restore even with a free lock.
test "$(systemctl show --property=ActiveState --value source-ai-gpu-proxy.service)" = inactive
run_quiescence maintenance_restore_not_stopped
# A released lock alone must not be mistaken for a successful restore.
/usr/bin/flock --exclusive --nonblock --conflict-exit-code 75 "$maintenance_lock" /usr/bin/true
if systemctl is-active --quiet source-ai-gpu-proxy.service; then echo "proxy_active_after_restore_failure" >&2; exit 1; fi
if ip netns exec "$fw_ns" ss -H -ltn | grep -Fq "$fw_bind_address:18443"; then echo "proxy_listener_open_after_restore_failure" >&2; exit 1; fi
ip netns exec "$fw_ns" nft --stateless list table inet source_ai_gpu > /run/source-ai-firewall-drift-after
cmp -s /run/source-ai-firewall-drift-before /run/source-ai-firewall-drift-after
status_json="$(ip netns exec "$fw_ns" /usr/bin/node /opt/source-ai-gpu/source-ai-firewall-transaction.cjs --status)"
/usr/bin/node -e 'const assert=require("node:assert/strict");assert.equal(JSON.parse(process.argv[1]).status,"drift")' "$status_json"
printf "Drifted firewall restore refused; proxy remained stopped and nftables unchanged: PASS\n"

systemctl stop source-ai-gpu-proxy.service source-ai-gpu-firewall-restore.service >/dev/null 2>&1 || true
systemctl reset-failed source-ai-gpu-proxy.service source-ai-gpu-firewall-restore.service >/dev/null 2>&1 || true
assert_restore_terminal inactive dead success
rm -rf -- "$fw_override_dir" "$proxy_override_dir"
rm -f /run/source-ai-firewall-proxy.env /run/source-ai-firewall-drift-before /run/source-ai-firewall-drift-after
systemctl daemon-reload

# R48: real systemd transient service with a synthetic, read-only admission
# check and shared open-file-description handoff. No installed unit changes.
(
  set -Eeuo pipefail
  trap 'rc=$?; printf "handoff fixture error: line=%s rc=%s command=%s\n" "$LINENO" "$rc" "$BASH_COMMAND" >&2; exit "$rc"' ERR
  handoff_dir="$(mktemp -d /run/source-ai-handoff-r48-XXXXXXXX)"
  handoff_unit="source-ai-handoff-r48-$(basename "$handoff_dir" | sed 's/^source-ai-handoff-r48-//').service"
  handoff_user=source-ai-handoff-ci
  handoff_user_created=0
  handoff_cleanup() {
    local rc=$?
    trap - EXIT
    if [ "$rc" -ne 0 ]; then
      systemctl status --no-pager "$handoff_unit" || true
      journalctl -u "$handoff_unit" --no-pager -n 80 || true
    fi
    systemctl stop "$handoff_unit" >/dev/null 2>&1 || true
    systemctl reset-failed "$handoff_unit" >/dev/null 2>&1 || true
    rm -rf -- "$handoff_dir" || rc=1
    if [ "$handoff_user_created" = 1 ]; then
      userdel "$handoff_user" || rc=1
      if getent group "$handoff_user" >/dev/null; then groupdel "$handoff_user" || rc=1; fi
      if getent passwd "$handoff_user" >/dev/null || getent group "$handoff_user" >/dev/null; then rc=1; fi
    fi
    exit "$rc"
  }
  trap handoff_cleanup EXIT
  test "$(systemctl show --property=LoadState --value "$handoff_unit")" = not-found
  # R52: separate disposable identity; never reuse the installed proxy account.
  for database in passwd group; do
    if getent "$database" "$handoff_user" >/dev/null; then echo 'R52 fixture identity conflict' >&2; exit 1; else test "$?" -eq 2; fi
  done
  useradd --system --user-group --no-create-home --shell /usr/sbin/nologin "$handoff_user"
  handoff_user_created=1
  handoff_uid="$(id -u "$handoff_user")"
  handoff_gid="$(id -g "$handoff_user")"
  test "$handoff_uid" -gt 0
  test "$handoff_gid" -gt 0
  test "$(id -G "$handoff_user")" = "$handoff_gid"
  chown root:"$handoff_user" "$handoff_dir"
  chmod 0750 "$handoff_dir"
  install -o root -g "$handoff_user" -m 0640 /dev/null "$handoff_dir/maintenance.lock"
  install -o root -g "$handoff_user" -m 0640 /dev/null "$handoff_dir/evidence"
  install -d -o "$handoff_user" -g "$handoff_user" -m 0700 "$handoff_dir/observations"
  printf 'clear\n' > "$handoff_dir/evidence"
  cat > "$handoff_dir/service.cjs" <<'NODE'
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {spawn,spawnSync}=require('node:child_process');
const [root,mode,uid,gid]=process.argv.slice(2);
assert.equal(process.getuid(),Number(uid));assert.equal(process.getgid(),Number(gid));
assert.notEqual(process.getuid(),0);
assert.deepEqual(process.getgroups(),[Number(gid)]);
const status=fs.readFileSync('/proc/self/status','utf8');
assert.match(status,/^NoNewPrivs:\s+1$/m);
assert.match(status,/^CapEff:\s+0+$/m);
assert.match(status,/^CapBnd:\s+0+$/m);
for(const name of ['maintenance.lock','evidence','service.cjs']){
 const p=path.join(root,name);
 assert.equal(fs.statSync(p).uid,0);
 assert.throws(()=>{const f=fs.openSync(p,fs.constants.O_WRONLY);fs.closeSync(f);},e=>['EACCES','EROFS'].includes(e.code));
}
assert.ok(process.env.NOTIFY_SOCKET);
const childEnv={...process.env};
delete childEnv.NOTIFY_SOCKET;
const lock=path.join(root,'maintenance.lock');
const fd=fs.openSync(lock,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
const identity=fs.fstatSync(fd);
const held=spawnSync('/usr/bin/flock',['--shared','--nonblock','--conflict-exit-code','75','3'],{stdio:['ignore','pipe','pipe',fd],env:childEnv,timeout:3000});
if(held.error||held.signal||held.status!==0){fs.closeSync(fd);process.exit(held.status===75?75:74);}
if(fs.readFileSync(path.join(root,'evidence'),'utf8')!=='clear\n'){fs.closeSync(fd);process.exit(73);}
const code='const fs=require("node:fs"),assert=require("node:assert/strict");const s=fs.fstatSync(3);assert.equal(String(s.dev),process.argv[1]);assert.equal(String(s.ino),process.argv[2]);assert.equal(process.getuid(),Number(process.argv[4]));assert.equal(process.getgid(),Number(process.argv[5]));assert.equal(process.env.NOTIFY_SOCKET,undefined);if(process.argv[3]==="fail-child")process.exit(73);if(process.argv[3]!=="no-ready"&&process.argv[3]!=="manager-timeout")process.stdout.write("ready\\n");setInterval(()=>{},1000);';
const child=spawn(process.execPath,['-e',code,String(identity.dev),String(identity.ino),mode,uid,gid],{stdio:['ignore','pipe','inherit',fd],env:childEnv});
let ready=false,closed=false,output='';
const release=()=>{if(!closed){fs.closeSync(fd);closed=true;}};
const fail=()=>{release();child.kill('SIGKILL');process.exit(74);};
const timer=setTimeout(fail,mode==="manager-timeout"?30000:5000);
child.once('error',fail);
child.once('exit',()=>{clearTimeout(timer);release();process.exit(74);});
child.stdout.on('data',chunk=>{
 if(ready)return;
 output+=chunk.toString('utf8');
 if(output!=='ready\n'){if(!'ready\n'.startsWith(output))fail();return;}
 const current=fs.lstatSync(lock);
 assert.equal(current.dev,identity.dev);assert.equal(current.ino,identity.ino);
 release(); // child still owns the same locked open file description
 fs.writeFileSync(path.join(root,'observations','ready'),String(child.pid)+'\n',{mode:0o600,flag:'wx'});
 const notify=spawnSync('/usr/bin/systemd-notify',['--ready'],{encoding:'utf8',timeout:3000});
 if(notify.error||notify.signal||notify.status!==0)fail();
 ready=true;clearTimeout(timer);
});
NODE
  chown root:"$handoff_user" "$handoff_dir/service.cjs"
  chmod 0640 "$handoff_dir/service.cjs"
  # Transient unit names are unique; start failures are not accepted as success.
  handoff_start() {
    local start_timeout=12s
    if [ "$1" = manager-timeout ]; then start_timeout=3s; fi
    systemd-run --quiet --unit="$handoff_unit" --property=Type=notify --property=NotifyAccess=all \
      --property=TimeoutStartSec="$start_timeout" --property=TimeoutStopSec=5s --property=Restart=no \
      --property=KillMode=control-group --property=NoNewPrivileges=yes \
      --property=User="$handoff_user" --property=Group="$handoff_user" \
      --property=CapabilityBoundingSet= --property=ProtectSystem=strict \
      --property=ReadWritePaths="$handoff_dir/observations" \
      /usr/bin/node "$handoff_dir/service.cjs" "$handoff_dir" "$1" "$handoff_uid" "$handoff_gid"
  }
  handoff_released() {
    /usr/bin/flock --exclusive --nonblock --conflict-exit-code 75 "$handoff_dir/maintenance.lock" /usr/bin/true
  }
  handoff_blocked() {
    local rc=0
    handoff_released || rc=$?
    test "$rc" -eq 75
  }
  handoff_wait_unloaded() {
    local i
    systemctl reset-failed "$handoff_unit" >/dev/null 2>&1 || true
    for i in $(seq 1 50); do
      if [ "$(systemctl show --property=LoadState --value "$handoff_unit")" = not-found ]; then return 0; fi
      sleep 0.1
    done
    return 1
  }
  # R56: a stopped unit may still be completing process/FD teardown.
  # Never retry an active service or an unexpected flock error.
  handoff_finish() {
    local state attempt rc
    state="$(systemctl show --property=ActiveState --value "$handoff_unit")"
    case "$state" in
      inactive|failed) ;;
      *) printf 'handoff teardown refused: unit=%s state=%s\n' "$handoff_unit" "$state" >&2; return 1 ;;
    esac
    handoff_wait_unloaded || { printf 'handoff unit did not unload: %s\n' "$handoff_unit" >&2; return 1; }
    for attempt in $(seq 1 50); do
      test "$(systemctl show --property=LoadState --value "$handoff_unit")" = not-found || return 1
      rc=0
      handoff_released || rc=$?
      case "$rc" in
        0) return 0 ;;
        75) if [ "$attempt" -lt 50 ]; then sleep 0.1; fi ;;
        *) printf 'handoff lock probe failed: unit=%s rc=%s\n' "$handoff_unit" "$rc" >&2; return "$rc" ;;
      esac
    done
    printf 'handoff lock still held after bounded teardown: %s\n' "$handoff_unit" >&2
    return 75
  }
  handoff_failed() {
    local expected="$1"
    test "$(systemctl show --property=ActiveState --value "$handoff_unit")" = failed
    test "$(systemctl show --property=Result --value "$handoff_unit")" = exit-code
    test "$(systemctl show --property=ExecMainStatus --value "$handoff_unit")" = "$expected"
    test ! -e "$handoff_dir/observations/ready"
    handoff_finish
  }
  handoff_start normal
  systemctl is-active --quiet "$handoff_unit"
  test -s "$handoff_dir/observations/ready"
  handoff_blocked
  /usr/bin/flock --shared --nonblock "$handoff_dir/maintenance.lock" /usr/bin/true
  main_pid="$(systemctl show --property=MainPID --value "$handoff_unit")"
  child_pid="$(cat "$handoff_dir/observations/ready")"
  for observed_pid in "$main_pid" "$child_pid"; do
    [[ "$observed_pid" =~ ^[1-9][0-9]*$ ]]
    test "$(awk '/^Uid:/ {print $2}' "/proc/$observed_pid/status")" = "$handoff_uid"
    test "$(awk '/^Gid:/ {print $2}' "/proc/$observed_pid/status")" = "$handoff_gid"
    test "$(awk '/^NoNewPrivs:/ {print $2}' "/proc/$observed_pid/status")" = 1
    test "$(awk '/^CapEff:/ {print $2}' "/proc/$observed_pid/status")" = 0000000000000000
    test "$(awk '/^CapBnd:/ {print $2}' "/proc/$observed_pid/status")" = 0000000000000000
  done
  test "$(stat -c '%u:%g:%a' "$handoff_dir/maintenance.lock")" = "0:$handoff_gid:640"
  test "$(stat -c '%u:%g:%a' "$handoff_dir/evidence")" = "0:$handoff_gid:640"
  systemctl stop "$handoff_unit"
  handoff_finish
  rm -- "$handoff_dir/observations/ready"

  # Contention must fail with 75 before readiness; do not release the writer
  # until the attempt is finished. The fixture lock is unrelated to production.
  exec 9<"$handoff_dir/maintenance.lock"
  /usr/bin/flock --exclusive --nonblock 9
  if handoff_start normal; then echo 'R48 unexpected startup under contention' >&2; exit 1; fi
  test "$(systemctl show --property=ExecMainStatus --value "$handoff_unit")" = 75
  test ! -e "$handoff_dir/observations/ready"
  exec 9<&-
  handoff_failed 75

  # A new start rechecks evidence, not a prior successful readiness signal.
  printf 'hold\n' > "$handoff_dir/evidence"
  if handoff_start normal; then echo 'R48 unexpected startup under hold' >&2; exit 1; fi
  handoff_failed 73
  printf 'clear\n' > "$handoff_dir/evidence"
  if handoff_start fail-child; then echo 'R48 unexpected startup after child failure' >&2; exit 1; fi
  handoff_failed 74

  # A new successful start followed by child death must release the lease.
  handoff_start normal
  systemctl is-active --quiet "$handoff_unit"
  handoff_blocked
  child_pid="$(cat "$handoff_dir/observations/ready")"
  [[ "$child_pid" =~ ^[1-9][0-9]*$ ]]
  test "$(awk '/^PPid:/ {print $2}' "/proc/$child_pid/status")" = "$(systemctl show --property=MainPID --value "$handoff_unit")"
  kill -KILL "$child_pid"
  for i in $(seq 1 50); do
    if [ "$(systemctl show --property=ActiveState --value "$handoff_unit")" = failed ]; then break; fi
    sleep 0.1
  done
  rm -- "$handoff_dir/observations/ready"
  handoff_failed 74

  # R50: a real restart must produce a new invocation and reacquire its
  # shared lease. The ready file is only a fixture observation, not authority.
  handoff_start normal
  handoff_blocked
  first_invocation="$(systemctl show --property=InvocationID --value "$handoff_unit")"
  [[ "$first_invocation" =~ ^[0-9a-f]{32}$ ]]
  rm -- "$handoff_dir/observations/ready"
  systemctl restart "$handoff_unit"
  systemctl is-active --quiet "$handoff_unit"
  second_invocation="$(systemctl show --property=InvocationID --value "$handoff_unit")"
  [[ "$second_invocation" =~ ^[0-9a-f]{32}$ ]]
  test "$first_invocation" != "$second_invocation"
  test -s "$handoff_dir/observations/ready"
  handoff_blocked

  # Deliberate synthetic out-of-protocol evidence drift while active:
  # restart must recheck it and fail, not reuse the old readiness.
  rm -- "$handoff_dir/observations/ready"
  printf 'hold\n' > "$handoff_dir/evidence"
  if systemctl restart "$handoff_unit"; then echo 'R50 restart accepted hold' >&2; exit 1; fi
  handoff_failed 73
  printf 'clear\n' > "$handoff_dir/evidence"

  # Application readiness deadline expires before systemd's start deadline.
  if handoff_start no-ready; then echo 'R50 unexpected readiness' >&2; exit 1; fi
  handoff_failed 74

  # Independently exercise the service manager's timeout: its deadline
  # precedes the fixture's own timer. The entire cgroup must be stopped.
  if handoff_start manager-timeout; then echo 'R50 unexpected manager readiness' >&2; exit 1; fi
  test "$(systemctl show --property=ActiveState --value "$handoff_unit")" = failed
  test "$(systemctl show --property=Result --value "$handoff_unit")" = timeout
  test "$(systemctl show --property=MainPID --value "$handoff_unit")" = 0
  test "$(systemctl show --property=ControlPID --value "$handoff_unit")" = 0
  test ! -e "$handoff_dir/observations/ready"
  handoff_finish

  # Fresh successful startup after both timeout modes, then clean stop.
  handoff_start normal
  systemctl is-active --quiet "$handoff_unit"
  test -s "$handoff_dir/observations/ready"
  handoff_blocked
  systemctl stop "$handoff_unit"
  handoff_finish
  rm -- "$handoff_dir/observations/ready"
  # R54: distinct transient unit, same disposable identity and fixture lease.
  # A direct AF_UNIX datagram preserves the kernel sender identity. Keep the
  # child alive after its send so rejection cannot be attributed to its exit.
  handoff_wait_unloaded
  handoff_unit="${handoff_unit%.service}-notify.service"
  test "$(systemctl show --property=LoadState --value "$handoff_unit")" = not-found
  cat > "$handoff_dir/notify.py" <<'PYTHON'
import fcntl
import os
import pathlib
import signal
import socket
import sys

root, mode, uid, gid = sys.argv[1:]
root = pathlib.Path(root)
assert mode in ("main", "child")
assert os.getuid() == int(uid) != 0
assert os.getgid() == int(gid) != 0
assert os.getgroups() == [int(gid)]
address = os.environ["NOTIFY_SOCKET"]
assert address.startswith(("/", "@"))
if address.startswith("@"):
    address = "\0" + address[1:]

def send_ready():
    message = b"READY=1"
    with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as sock:
        sock.settimeout(2)
        assert sock.sendto(message, address) == len(message)

fd = os.open(root / "maintenance.lock", os.O_RDONLY | os.O_NOFOLLOW)
fcntl.flock(fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
assert (root / "evidence").read_bytes() == b"clear\n"
identity = os.fstat(fd)
read_end, write_end = os.pipe()
child = os.fork()
if child == 0:
    os.close(read_end)
    inherited = os.fstat(fd)
    assert (inherited.st_dev, inherited.st_ino) == (identity.st_dev, identity.st_ino)
    if mode == "child":
        send_ready()
    assert os.write(write_end, b"1") == 1
    os.close(write_end)
    while True:
        signal.pause()
os.close(write_end)
assert os.read(read_end, 1) == b"1"
os.close(read_end)
os.close(fd)  # Only the child retains the locked open file description.
obs = root / "observations"
with (obs / "notify.tmp").open("x") as record:
    record.write(f"{os.getpid()} {child} {mode}\n")
os.replace(obs / "notify.tmp", obs / "notify.sent")
if mode == "main":
    send_ready()
while True:
    signal.pause()
PYTHON
  chown root:"$handoff_user" "$handoff_dir/notify.py"
  chmod 0640 "$handoff_dir/notify.py"
  /usr/bin/python3 -c 'import ast,sys; ast.parse(open(sys.argv[1]).read())' "$handoff_dir/notify.py"

  notify_start() {
    local policy="${2:-main}"
    case "$policy" in main|all) ;; *) return 1 ;; esac
    systemd-run --quiet --no-block --unit="$handoff_unit" --property=Type=notify --property=NotifyAccess="$policy" \
      --property=TimeoutStartSec=12s --property=TimeoutStopSec=5s --property=Restart=no \
      --property=KillMode=control-group --property=NoNewPrivileges=yes \
      --property=User="$handoff_user" --property=Group="$handoff_user" \
      --property=CapabilityBoundingSet= --property=ProtectSystem=strict \
      --property=ReadWritePaths="$handoff_dir/observations" \
      /usr/bin/python3 "$handoff_dir/notify.py" "$handoff_dir" "$1" "$handoff_uid" "$handoff_gid"
  }
  notify_observed() {
    local i reported_main reported_child reported_mode extra policy="${2:-main}"
    for i in $(seq 1 60); do
      if [ -s "$handoff_dir/observations/notify.sent" ]; then break; fi
      sleep 0.1
    done
    read -r reported_main reported_child reported_mode extra < "$handoff_dir/observations/notify.sent"
    [[ "$reported_main" =~ ^[1-9][0-9]*$ && "$reported_child" =~ ^[1-9][0-9]*$ ]]
    test -z "$extra"
    test "$reported_mode" = "$1"
    test "$reported_main" != "$reported_child"
    test "$reported_main" = "$(systemctl show --property=MainPID --value "$handoff_unit")"
    test "$(awk '/^PPid:/ {print $2}' "/proc/$reported_child/status")" = "$reported_main"
    test "$(awk '/^Uid:/ {print $2}' "/proc/$reported_main/status")" = "$handoff_uid"
    test "$(awk '/^Uid:/ {print $2}' "/proc/$reported_child/status")" = "$handoff_uid"
    test "$(systemctl show --property=NotifyAccess --value "$handoff_unit")" = "$policy"
    handoff_blocked
  }
  notify_start main
  notify_observed main
  for i in $(seq 1 50); do
    if systemctl is-active --quiet "$handoff_unit"; then break; fi
    sleep 0.1
  done
  systemctl is-active --quiet "$handoff_unit"
  handoff_blocked
  systemctl stop "$handoff_unit"
  handoff_finish
  rm -- "$handoff_dir/observations/notify.sent"

  # Child sent a real datagram and is still alive. The main process never
  # sends READY in this mode, so the unit must remain activating and time out.
  notify_start child
  notify_observed child
  test "$(systemctl show --property=ActiveState --value "$handoff_unit")" = activating
  for i in $(seq 1 180); do
    notify_state="$(systemctl show --property=ActiveState --value "$handoff_unit")"
    if [ "$notify_state" = failed ]; then break; fi
    if [ "$notify_state" = active ]; then echo 'R54 accepted child notification' >&2; exit 1; fi
    sleep 0.1
  done
  test "$(systemctl show --property=ActiveState --value "$handoff_unit")" = failed
  test "$(systemctl show --property=Result --value "$handoff_unit")" = timeout
  test "$(systemctl show --property=MainPID --value "$handoff_unit")" = 0
  test "$(systemctl show --property=ControlPID --value "$handoff_unit")" = 0
  handoff_finish
  rm -- "$handoff_dir/observations/notify.sent"

  # A fresh invocation must still accept main-origin readiness after failure.
  notify_start main
  notify_observed main
  for i in $(seq 1 50); do
    if systemctl is-active --quiet "$handoff_unit"; then break; fi
    sleep 0.1
  done
  systemctl is-active --quiet "$handoff_unit"
  systemctl stop "$handoff_unit"
  handoff_finish
  rm -- "$handoff_dir/observations/notify.sent"
  # R57: matched positive controls. Use exactly the same sender, account,
  # lease, unit name and timeout; only NotifyAccess changes. The child-only
  # mode never sends READY from the main process.
  for sender in child main; do
    notify_start "$sender" all
    notify_observed "$sender" all
    for i in $(seq 1 50); do
      if systemctl is-active --quiet "$handoff_unit"; then break; fi
      sleep 0.1
    done
    systemctl is-active --quiet "$handoff_unit"
    handoff_blocked
    systemctl stop "$handoff_unit"
    handoff_finish
    rm -- "$handoff_dir/observations/notify.sent"
  done

  # Restore the strict test policy and verify a fresh main-origin start.
  notify_start main main
  notify_observed main main
  for i in $(seq 1 50); do
    if systemctl is-active --quiet "$handoff_unit"; then break; fi
    sleep 0.1
  done
  systemctl is-active --quiet "$handoff_unit"
  handoff_blocked
  systemctl stop "$handoff_unit"
  handoff_finish
  rm -- "$handoff_dir/observations/notify.sent"
  printf 'SOURCE-04AC-011-R57 matched notification policy controls: PASS\n'
  printf 'SOURCE-04AC-011-R56 bounded terminal handoff cleanup: PASS\n'
  printf 'SOURCE-04AC-011-R54 main-only systemd notification boundary: PASS\n'
  printf 'SOURCE-04AC-011-R52 non-root handoff privilege boundary: PASS\n'
  printf 'SOURCE-04AC-011-R50 restart and readiness timeout: PASS\n'
  printf 'SOURCE-04AC-011-R48 transient systemd shared lease lifecycle: PASS\n'
)

printf "SOURCE-04AC-005 disabled-by-default systemd firewall restore acceptance: PASS\n"
printf "SOURCE-04AC-010 proxy firewall restore dependency lifecycle acceptance: PASS\n"
printf "SOURCE-04AC-011-R01 maintenance lock lifecycle acceptance: PASS\n"
printf "SOURCE-04AC-011-R18 restore oneshot terminal states: PASS\n"
printf "SOURCE-04AC-011-R21 native coordinator inspection: PASS\n"

printf "SOURCE-04AB-001 Ubuntu 24.04 systemd lifecycle and live mTLS acceptance: PASS\n"
printf "systemd_pid1=verified\n"
printf "service_user_and_sandbox=verified\n"
printf "systemd_start_restart_stop=verified\n"
printf "mTLS_client_pin_and_proxy_routes=verified\n"
printf "service_enablement=disabled\n"
printf "firewall_changes=not_performed\n"
