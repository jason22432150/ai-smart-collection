const {spawnSync} = require('node:child_process');
const assert = require('node:assert/strict');
const result = spawnSync(process.execPath, ['scripts/check-origin-ci.cjs'], {encoding: 'utf8'});
assert.equal(result.status, 0, result.stderr || result.stdout);
assert.match(result.stdout, /Origin CI 設定已涵蓋/);
