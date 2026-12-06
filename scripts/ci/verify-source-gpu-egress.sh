#!/usr/bin/env bash
set -euo pipefail
# Disposable GitHub-hosted runner only; never touch its default network rules.
test "$EUID" -eq 0
test "$GITHUB_ACTIONS" = true
test "$RUNNER_ENVIRONMENT" = github-hosted
test "$#" -eq 2
root="$(realpath "$1")"
nodebin="$(realpath "$2")"
tmp="$(mktemp -d)"
chmod 0755 "$tmp"
gpu="saeg-g-$$"
worker="saeg-w-$$"
other="saeg-o-$$"
uid=61001
other_uid=61002
created=()
pids=()
cleanup() {
  rc=$?
  trap - EXIT
  if [ "$rc" -ne 0 ]; then
    for log in "$tmp"/*.log; do [ ! -f "$log" ] || { echo "=== $log ==="; cat "$log"; }; done
    for ns in "${created[@]}"; do ip netns exec "$ns" nft list ruleset || true; done
  fi
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  for pid in "${pids[@]}"; do wait "$pid" 2>/dev/null || true; done
  for ns in "${created[@]}"; do ip netns del "$ns" || true; done
  rm -rf -- "$tmp"
  exit "$rc"
}
trap cleanup EXIT
nft --stateless list ruleset > "$tmp/host-before"
ip -4 route show default > "$tmp/route4-before"
ip -6 route show default > "$tmp/route6-before"
for ns in "$gpu" "$worker" "$other"; do
  ip netns add "$ns"
  created+=("$ns")
  ip -n "$ns" link set lo up
done
ip -n "$gpu" link add gpuin0 type veth peer name worker0 netns "$worker"
ip -n "$gpu" link add gpuout0 type veth peer name outsider0 netns "$other"
ip -n "$gpu" addr add 192.168.250.1/24 dev gpuin0
ip -n "$gpu" addr add 192.168.250.4/24 dev gpuin0
ip -n "$worker" addr add 192.168.250.2/24 dev worker0
ip -n "$worker" addr add 192.168.250.3/24 dev worker0
ip -n "$gpu" addr add 192.168.251.1/24 dev gpuout0
ip -n "$other" addr add 192.168.251.2/24 dev outsider0
ip -n "$gpu" -6 addr add fd00:250::1/64 dev gpuin0 nodad
ip -n "$worker" -6 addr add fd00:250::2/64 dev worker0 nodad
ip -n "$gpu" link set gpuin0 up
ip -n "$gpu" link set gpuout0 up
ip -n "$worker" link set worker0 up
ip -n "$other" link set outsider0 up
for ns in "$gpu" "$worker" "$other"; do
  test -z "$(ip -n "$ns" -4 route show default)"
  test -z "$(ip -n "$ns" -6 route show default)"
done
as_uid() {
  local ns="$1" id="$2"; shift 2
  ip netns exec "$ns" setpriv --reuid="$id" --regid="$id" --clear-groups \
    --inh-caps=-all --ambient-caps=-all --bounding-set=-all --no-new-privs "$@"
}
as_uid "$gpu" "$uid" python3 -c 'import os; assert os.getuid()==61001 and os.geteuid()==61001; d=dict(line.split(":",1) for line in open("/proc/self/status") if ":" in line); assert all(int(d[k],16)==0 for k in ["CapEff","CapPrm","CapBnd","CapAmb"]); assert int(d["NoNewPrivs"])==1'
"$nodebin" "$root/infra/gpu/source-ai-firewall-policy.cjs" --render-v2 192.168.250.1 192.168.250.2 gpuin0 18443 18080 "$uid" > "$tmp/policy.nft"
ip netns exec "$gpu" nft --check --file "$tmp/policy.nft"
cat > "$tmp/fixture.py" <<'PY'
import socket, socketserver, sys, threading, time, os, struct, errno
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

class Echo(socketserver.BaseRequestHandler):
    def handle(self):
        while True:
            data = self.request.recv(4096)
            if not data:
                return
            self.request.sendall(data)

class Datagram(socketserver.BaseRequestHandler):
    def handle(self):
        data, sock = self.request
        sock.sendto(data, self.client_address)

class TCP(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

class TCP6(TCP):
    address_family = socket.AF_INET6

class UDP(socketserver.ThreadingUDPServer):
    daemon_threads = True

class Model(BaseHTTPRequestHandler):
    def do_GET(self):
        assert self.path == '/v1/models'
        data = b'{"data":[{"id":"ci-model"}]}'
        self.send_response(200)
        self.send_header('Content-Type','application/json')
        self.send_header('Content-Length',str(len(data)))
        self.end_headers()
        self.wfile.write(data)

def serve(role):
    if role == 'gpu':
        servers = [
            ThreadingHTTPServer(('127.0.0.1',18080), Model),
            TCP(('127.0.0.1',18081), Echo),
            TCP(('127.0.0.2',18080), Echo),
            TCP(('192.168.250.1',18081), Echo),
            TCP6(('::1',18081), Echo),
        ]
    elif role == 'worker':
        servers = [
            TCP(('192.168.250.2',18082), Echo),
            TCP6(('fd00:250::2',18082), Echo),
            UDP(('192.168.250.2',53), Datagram),
            UDP(('192.168.250.2',18082), Datagram),
        ]
    else:
        servers = [TCP(('192.168.251.2',18082), Echo)]
    for server in servers:
        threading.Thread(target=server.serve_forever, daemon=True).start()
    print('READY', flush=True)
    threading.Event().wait()

def probe(proto, host, port, expected, source='-', sport='0'):
    family = socket.AF_INET6 if ':' in host else socket.AF_INET
    with socket.socket(family, socket.SOCK_DGRAM if proto=='udp' else socket.SOCK_STREAM) as sock:
        sock.settimeout(1.5)
        if source != '-':
            sock.bind((source, int(sport)))
        try:
            sock.connect((host, int(port)))
            if proto == 'udp':
                try:
                    sock.send(b'ping')
                except PermissionError as exc:
                    # Linux OUTPUT NF_DROP can return EPERM synchronously for UDP.
                    # Accept only this exact errno on the negative send path.
                    # The caller must also prove the dedicated drop counter grew.
                    if expected == 'drop' and exc.errno == errno.EPERM:
                        print('UDP send blocked with EPERM', flush=True)
                        return
                    raise
                assert sock.recv(4)==b'ping'
        except TimeoutError:
            if expected == 'drop':
                return
            raise
        assert expected == 'allow', 'unexpected allowed connection'
        # Avoid TIME_WAIT for the explicit source-port baseline fixture.
        if proto == 'tcp' and source != '-':
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack('ii',1,0))

def hold(flag):
    with socket.create_connection(('192.168.250.2',18082),timeout=2) as sock:
        sock.sendall(b'before')
        assert sock.recv(6)==b'before'
        print('READY',flush=True)
        deadline=time.monotonic()+90
        while not os.path.exists(flag):
            assert time.monotonic()<deadline
            time.sleep(.05)
        sock.sendall(b'after')
        try:
            sock.recv(5)
        except TimeoutError:
            print('BLOCKED',flush=True)
            return
        raise AssertionError('pre-existing unauthorized TCP flow remained usable')

if sys.argv[1]=='serve':
    serve(sys.argv[2])
elif sys.argv[1]=='hold':
    hold(sys.argv[2])
else:
    probe(*sys.argv[2:])
PY
ready() {
  local pid="$1" log="$2" marker="$3"
  for i in $(seq 1 100); do
    if grep -Fxq "$marker" "$log"; then return; fi
    kill -0 "$pid"
    sleep .1
  done
  echo "fixture_not_ready: $log" >&2
  return 1
}
for role in gpu worker other; do
  case "$role" in gpu) ns="$gpu";; worker) ns="$worker";; other) ns="$other";; esac
  ip netns exec "$ns" python3 "$tmp/fixture.py" serve "$role" > "$tmp/$role.log" 2>&1 &
  pids+=("$!")
  ready "$!" "$tmp/$role.log" READY
done
# Generate ephemeral credentials. Only the proxy fixture UID can read its key.
mkdir "$tmp/server"
chmod 0755 "$tmp/server"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=CI egress CA' \
  -addext basicConstraints=critical,CA:TRUE -keyout "$tmp/ca.key" -out "$tmp/server/ca.crt" 2>/dev/null
for name in server worker; do
  cn="$name"; [ "$name" != server ] || cn=gpu.internal
  openssl req -newkey rsa:2048 -nodes -subj "/CN=$cn" -keyout "$tmp/$name.key" -out "$tmp/$name.csr" 2>/dev/null
  openssl x509 -req -in "$tmp/$name.csr" -CA "$tmp/server/ca.crt" -CAkey "$tmp/ca.key" \
    -CAcreateserial -days 1 -out "$tmp/$name.crt" 2>/dev/null
done
install -m 0644 "$tmp/server.crt" "$tmp/server/server.crt"
install -o "$uid" -g "$uid" -m 0600 "$tmp/server.key" "$tmp/server/server.key"
chmod 0600 "$tmp/ca.key" "$tmp/worker.key" "$tmp/server.key"
chmod 0644 "$tmp/server/ca.crt"
install -m 0755 "$nodebin" "$tmp/node"
install -m 0644 "$root/infra/gpu/source-ai-reverse-proxy.cjs" "$tmp/proxy.cjs"
pin="$("$nodebin" -e 'const fs=require("node:fs"),{X509Certificate}=require("node:crypto");process.stdout.write(new X509Certificate(fs.readFileSync(process.argv[1])).fingerprint256.replace(/:/g,"").toLowerCase())' "$tmp/worker.crt")"
ip netns exec "$gpu" setpriv --reuid="$uid" --regid="$uid" --clear-groups \
  --inh-caps=-all --ambient-caps=-all --bounding-set=-all --no-new-privs env SOURCE_AI_GPU_CERT_DIR="$tmp/server" SOURCE_AI_GPU_BIND_ADDRESS=192.168.250.1 \
  SOURCE_AI_GPU_TLS_PORT=18443 SOURCE_AI_GPU_UPSTREAM_PORT=18080 SOURCE_AI_GPU_MODEL=ci-model \
  SOURCE_AI_GPU_CLIENT_SHA256="$pin" "$tmp/node" "$tmp/proxy.cjs" --serve > "$tmp/proxy.log" 2>&1 &
proxy_pid=$!
pids+=("$proxy_pid")
ready "$proxy_pid" "$tmp/proxy.log" gpu_proxy_ready
mtls() {
  ip netns exec "$worker" curl --silent --show-error --fail --noproxy '*' --connect-timeout 3 --max-time 8 \
    --resolve gpu.internal:18443:192.168.250.1 --cacert "$tmp/server/ca.crt" --cert "$tmp/worker.crt" \
    --key "$tmp/worker.key" https://gpu.internal:18443/v1/models | "$nodebin" -e \
    'const a=require("node:assert/strict");let s="";process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>a.equal(JSON.parse(s).data[0].id,"ci-model"))'
}
probe() {
  local id="$1"; shift
  as_uid "$gpu" "$id" timeout 8s python3 "$tmp/fixture.py" probe "$@"
}
# All negative endpoints must be live before applying the candidate policy.
cases=(
  'tcp 127.0.0.1 18081'
  'tcp 127.0.0.2 18080'
  'tcp 192.168.250.1 18081'
  'tcp ::1 18081'
  'tcp 192.168.250.2 18082'
  'tcp 192.168.251.2 18082'
  'tcp fd00:250::2 18082'
  'udp 192.168.250.2 53'
  'udp 192.168.250.2 18082'
)
for entry in "${cases[@]}"; do
  read -r proto addr port <<< "$entry"
  probe "$uid" "$proto" "$addr" "$port" allow
done
probe "$uid" tcp 192.168.250.2 18082 allow 192.168.250.4 18443
probe "$uid" tcp 192.168.251.2 18082 allow 192.168.251.1 18443
probe "$uid" tcp 127.0.0.1 18080 allow
mtls
ip netns exec "$gpu" setpriv --reuid="$uid" --regid="$uid" --clear-groups \
  --inh-caps=-all --ambient-caps=-all --bounding-set=-all --no-new-privs timeout 100s python3 "$tmp/fixture.py" hold "$tmp/hold-go" > "$tmp/hold.log" 2>&1 &
hold_pid=$!
pids+=("$hold_pid")
ready "$hold_pid" "$tmp/hold.log" READY
# Preserve a foreign table; apply only the candidate table in the GPU namespace.
ip netns exec "$gpu" nft add table inet ci_unrelated
ip netns exec "$gpu" nft --stateless list table inet ci_unrelated > "$tmp/foreign-before"
ip netns exec "$gpu" nft --file "$tmp/policy.nft"
ip netns exec "$gpu" nft --stateless list table inet source_ai_gpu > "$tmp/candidate-before"
cat "$tmp/candidate-before"
# Cross-check the journal snapshot contract against actual kernel output.
"$nodebin" -e 'const assert=require("node:assert/strict"),fs=require("node:fs");const {expectedSnapshotV2,normalizeSnapshot}=require(process.argv[1]);const cfg={version:2,address:"192.168.250.1",workerAddress:"192.168.250.2",iface:"gpuin0",tlsPort:"18443",upstreamPort:"18080",proxyUid:process.argv[3]};assert.equal(normalizeSnapshot(fs.readFileSync(process.argv[2],"utf8")),expectedSnapshotV2(cfg));console.log("SOURCE-04AC-009 V2 journal kernel snapshot: PASS")' "$root/tests/source-ai-gpu-firewall-v2-transaction.support.cjs" "$tmp/candidate-before" "$uid"
drop_count() {
  ip netns exec "$gpu" nft -j list chain inet source_ai_gpu gpu_proxy_egress |
    python3 -c 'import json,sys; rules=[x["rule"] for x in json.load(sys.stdin)["nftables"] if "rule" in x]; d=[r for r in rules if any("drop" in e for e in r["expr"])]; assert len(d)==1; print(next(e["counter"]["packets"] for e in d[0]["expr"] if "counter" in e))'
}
# Authorized request traverses both allowed directions using the actual Node proxy.
mtls
probe "$uid" tcp 127.0.0.1 18080 allow
for entry in "${cases[@]}"; do
  read -r proto addr port <<< "$entry"
  before="$(drop_count)"
  probe "$uid" "$proto" "$addr" "$port" drop
  test "$(drop_count)" -gt "$before"
  probe "$other_uid" "$proto" "$addr" "$port" allow
  printf 'UID-scoped rejection and unrelated UID allowance: %s\n' "$entry"
done
# A matching source port must not grant outbound authorization.
before="$(drop_count)"
# Both exact source-port test tuples were reachable before applying the rules.
probe "$uid" tcp 192.168.251.2 18082 drop 192.168.251.1 18443
test "$(drop_count)" -gt "$before"
before="$(drop_count)"
probe "$uid" tcp 192.168.250.2 18082 drop 192.168.250.4 18443
test "$(drop_count)" -gt "$before"
before="$(drop_count)"
touch "$tmp/hold-go"
wait "$hold_pid"
grep -Fxq BLOCKED "$tmp/hold.log"
test "$(drop_count)" -gt "$before"
mtls
ip netns exec "$gpu" nft --stateless list table inet source_ai_gpu > "$tmp/candidate-after"
cmp "$tmp/candidate-before" "$tmp/candidate-after"
ip netns exec "$gpu" nft delete table inet source_ai_gpu
ip netns exec "$gpu" nft --stateless list table inet ci_unrelated > "$tmp/foreign-after"
cmp "$tmp/foreign-before" "$tmp/foreign-after"
for entry in "${cases[@]}"; do
  read -r proto addr port <<< "$entry"
  probe "$uid" "$proto" "$addr" "$port" allow
done
mtls
nft --stateless list ruleset > "$tmp/host-after"
cmp "$tmp/host-before" "$tmp/host-after"
ip -4 route show default > "$tmp/route4-after"
ip -6 route show default > "$tmp/route6-after"
cmp "$tmp/route4-before" "$tmp/route4-after"
cmp "$tmp/route6-before" "$tmp/route6-after"
printf 'SOURCE-04AC-008 isolated nftables UID egress and live mTLS acceptance: PASS\n'
