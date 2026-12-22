#!/usr/bin/env bash
# 對齊 .github/workflows/ci.yml 的 auth-transport job。Origin 沒有 services.redis，改在本 job 啟動一次性 Redis。
set -euo pipefail
cd "$(dirname "$0")/../.."

redis_cid=""
cleanup() {
  if [ -n "$redis_cid" ]; then
    docker stop "$redis_cid" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

npm ci --workspace @smart-collection/api --include-workspace-root --no-audit --no-fund

redis_cid="$(docker run --rm -d -p 6379:6379 redis:7-alpine)"
ready=0
for _ in $(seq 1 30); do
  if docker exec "$redis_cid" redis-cli ping | grep -qx PONG; then
    ready=1
    break
  fi
  sleep 1
done
test "$ready" -eq 1

AUTH_TEST_REDIS_URL=redis://127.0.0.1:6379 node tests/auth-redis-adapter.integration.cjs

d="$(mktemp -d)"
trap 'rm -rf "$d"; cleanup' EXIT
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -addext subjectAltName=DNS:localhost -keyout "$d/key.pem" -out "$d/cert.pem" 2>/dev/null
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -addext subjectAltName=DNS:localhost -keyout "$d/untrusted-key.pem" -out "$d/untrusted-cert.pem" 2>/dev/null
NODE_EXTRA_CA_CERTS="$d/cert.pem" AUTH_TEST_TLS_KEY="$d/key.pem" AUTH_TEST_TLS_CERT="$d/cert.pem" AUTH_TEST_UNTRUSTED_KEY="$d/untrusted-key.pem" AUTH_TEST_UNTRUSTED_CERT="$d/untrusted-cert.pem" node tests/auth-mailer.integration.cjs

echo "Origin auth-transport checks: PASS"
