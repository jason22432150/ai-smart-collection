// tsc emits controllers but not their require('./*.cjs') dependencies.
// Use one packaging step for both workspace builds and the private API image.
import {copyFileSync, readdirSync, mkdtempSync, rmdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const src = fileURLToPath(new URL('./', import.meta.url));
const dist = fileURLToPath(new URL('../dist/', import.meta.url));
for (const item of readdirSync(src, {withFileTypes:true})) {
  if (item.isFile() && item.name.endsWith('.cjs') && !/\.(test|spec)\.cjs$/.test(item.name)) {
    copyFileSync(join(src, item.name), join(dist, item.name));
  }
}

// Test the actual built entry point. No .env, credentials, network or listener:
// missing private configuration must fail before Nest initializes.
const cwd = mkdtempSync(join(tmpdir(), 'asc-api-check-'));
try {
  const result = spawnSync(process.execPath, [join(dist, 'main.js')], {
    // Cold Nest imports may take >15s alongside mobile builds on shared CI.
    // Bound the isolated child even if it accidentally installs signal handlers.
    cwd, encoding:'utf8', timeout:120_000, killSignal:'SIGKILL',
    env:{NODE_ENV:'production', AUTH_MODE:'private', ALLOW_DEMO_AUTH:'false'},
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 1, 'An unconfigured private API must not start');
  assert.equal(result.stderr.trim(), 'api_startup_failed', 'Unexpected API bootstrap error');
} finally {
  rmdirSync(cwd);
}
