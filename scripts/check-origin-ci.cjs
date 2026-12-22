const fs = require('node:fs');
const assert = require('node:assert/strict');

const root = fs.readFileSync('origin.ci.ts', 'utf8');
const web = fs.readFileSync('apps/web/origin.ci.ts', 'utf8');
const workflow = fs.readFileSync('.github/workflows/ci.yml', 'utf8');

for (const job of ['baseline', 'typecheck', 'api-container', 'api-integration', 'auth-transport']) {
  assert.match(root, new RegExp(`["']?${job}["']?:`), `origin.ci.ts 缺少 job: ${job}`);
  assert.match(workflow, new RegExp(`^  ${job}:$`, 'm'), `ci.yml 缺少 job: ${job}`);
}

assert.match(web, /preview:/);
assert.match(workflow, /^  web-preview:$/m);
assert.match(root, /capabilities: \["docker"\]/);
assert.match(root, /scripts\/ci\/origin-dind-bootstrap\.sh/);
assert.match(root, /sh scripts\/ci\/origin-dind-bootstrap\.sh/);
assert.match(root, /scripts\/ci\/run-origin-api-container\.sh/);
assert.match(root, /scripts\/ci\/run-origin-api-integration\.sh/);
assert.match(root, /scripts\/ci\/run-origin-auth-transport\.sh/);
assert.doesNotMatch(root, /verify-source-gpu-systemd-lifecycle\.sh/);
assert.doesNotMatch(root, /verify-source-gpu-firewall\.sh/);

for (const file of [
  'scripts/ci/origin-dind-bootstrap.sh',
  'scripts/ci/run-origin-api-container.sh',
  'scripts/ci/run-origin-api-integration.sh',
  'scripts/ci/run-origin-auth-transport.sh',
]) {
  assert.ok(fs.existsSync(file), `缺少 ${file}`);
}

console.log('Origin CI 設定已涵蓋 GitHub CI 的 Docker／PostgreSQL／Redis／Web job；GPU systemd／nftables 仍僅在 GitHub Actions。');
