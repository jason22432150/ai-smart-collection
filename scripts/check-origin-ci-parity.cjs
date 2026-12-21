const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const workflowPath = path.join(ROOT, '.github/workflows/ci.yml');

async function loadParity() {
  return import(path.join(ROOT, 'scripts/ci/github-origin-parity.mjs'));
}

/**
 * @param {string} yaml
 * @param {string} jobId
 */
function extractGithubJobBody(yaml, jobId) {
  const needle = new RegExp(`^  ${jobId}:$`, 'm');
  const match = needle.exec(yaml);
  assert.ok(match, `GitHub workflow 找不到 job: ${jobId}`);
  const start = match.index;
  const rest = yaml.slice(start + match[0].length);
  const next = rest.search(/^  [a-z0-9-]+:\s*$/m);
  return next === -1 ? rest : rest.slice(0, next);
}

/** @param {string} body @param {string} command */
function githubJobContains(body, command) {
  if (body.includes(command)) return true;
  // multi-line run blocks may wrap commands
  const core = command.replace(/\s+/g, ' ').trim();
  return body.replace(/\s+/g, ' ').includes(core);
}

/** @type {Record<string, string[]>} */
const ORIGIN_STEP_ALIASES = {
  'npm ci --no-audit --no-fund': ['npmCi({ workingDirectory: "." })', 'npm ci --no-audit --no-fund'],
};

const PARITY_MODULE = 'scripts/ci/github-origin-parity.mjs';

/** @param {string} filePath @param {string} command */
function originFileContains(filePath, command) {
  const paths = [path.join(ROOT, filePath)];
  if (filePath === 'origin.ci.ts' || filePath === 'apps/web/origin.ci.ts') {
    paths.push(path.join(ROOT, PARITY_MODULE));
  }
  const text = paths.map((p) => fs.readFileSync(p, 'utf8')).join('\n');
  const candidates = ORIGIN_STEP_ALIASES[command] ?? [command];
  for (const c of candidates) {
    if (text.includes(c)) return true;
    const core = c.replace(/\s+/g, ' ').trim();
    if (text.replace(/\s+/g, ' ').includes(core)) return true;
  }
  return false;
}

async function main() {
  const { mirroredJobs, githubOnlyJobs } = await loadParity();
  const workflow = fs.readFileSync(workflowPath, 'utf8');

  for (const job of mirroredJobs) {
    const body = extractGithubJobBody(workflow, job.githubJobId);
    assert.equal(
      workflow.includes(`name: ${job.name}`) || body.includes(`name: ${job.name}`),
      true,
      `job ${job.githubJobId} 顯示名稱應為: ${job.name}`,
    );
    for (const step of job.steps) {
      assert.ok(
        githubJobContains(body, step),
        `GitHub job ${job.githubJobId} 缺少步驟命令: ${step}`,
      );
      assert.ok(
        originFileContains(job.originFile, step),
        `Origin（${job.originFile}）缺少步驟命令: ${step}`,
      );
    }
  }

  for (const only of githubOnlyJobs) {
    assert.ok(
      workflow.includes(`  ${only.githubJobId}:`),
      `GitHub workflow 應保留僅 GitHub 的 job: ${only.githubJobId}`,
    );
  }

  assert.ok(fs.existsSync(path.join(ROOT, 'origin.ci.ts')), '缺少 origin.ci.ts');
  assert.ok(
    fs.existsSync(path.join(ROOT, 'apps/web/origin.ci.ts')),
    '缺少 apps/web/origin.ci.ts',
  );

  const rootOrigin = fs.readFileSync(path.join(ROOT, 'origin.ci.ts'), 'utf8');
  assert.match(rootOrigin, /originBaselineSteps/, 'origin.ci.ts 應使用 originBaselineSteps');
  assert.match(rootOrigin, /originTypecheckTestSteps/, 'origin.ci.ts 應使用 originTypecheckTestSteps');
  assert.match(
    fs.readFileSync(path.join(ROOT, 'apps/web/origin.ci.ts'), 'utf8'),
    /mirroredJobs\.find\(\(j\) => j\.githubJobId === "web-preview"\)/,
    'apps/web/origin.ci.ts 應從 mirroredJobs 載入 web-preview 步驟',
  );

  console.log(
    `Origin／GitHub CI 對照通過：${mirroredJobs.length} 個鏡射 job、` +
      `${githubOnlyJobs.length} 個 GitHub-only job。`,
  );
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});