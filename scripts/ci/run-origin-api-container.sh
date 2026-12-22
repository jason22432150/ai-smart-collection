#!/usr/bin/env bash
# 對齊 .github/workflows/ci.yml 的 api-container job，以及 baseline 的 Docker egress 驗收。
set -euo pipefail
cd "$(dirname "$0")/../.."

export GITHUB_ACTIONS="${GITHUB_ACTIONS:-true}"

echo "== baseline Docker egress =="
bash scripts/ci/verify-source-egress-docker.sh

echo "== API Docker build =="
docker build --tag collection-api-ci --file apps/api/Dockerfile .

echo "== SOURCE-04b2d3g PostgreSQL broker and isolated Docker TLS =="
SOURCE_EGRESS_API_IMAGE=collection-api-ci bash scripts/ci/verify-source-egress-docker.sh

echo "== Web runtime image =="
docker build --file apps/web/Dockerfile --tag collection-web-ci .
docker run --rm --entrypoint id collection-web-ci -u | grep -x 1000
cid="$(docker run --rm -d -p 127.0.0.1:3099:3000 collection-web-ci)"
trap 'docker stop "$cid" >/dev/null 2>&1 || true' EXIT
node scripts/ci/web-preview-smoke.mjs
docker stop "$cid" >/dev/null 2>&1 || true
trap - EXIT

echo "== private Compose / operator / recovery =="
bash scripts/ci/verify-private-compose.sh

echo "== private GPU Compose overlay =="
bash scripts/ci/verify-private-gpu-compose.sh

echo "== isolated Ubuntu root installation acceptance =="
bash scripts/ci/verify-source-gpu-root-install.sh

echo "Origin api-container checks: PASS"
