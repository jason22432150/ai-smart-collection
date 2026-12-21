/**
 * GitHub Actions（.github/workflows/ci.yml）與 Origin CI（origin.ci.ts、apps/web/origin.ci.ts）
 * 的共用步驟契約。新增或變更 CI 步驟時：
 * 1. 更新此檔對應 job 的 steps
 * 2. 讓 origin.ci.ts / apps/web/origin.ci.ts 透過 paritySteps 引用
 * 3. 同步修改 .github/workflows/ci.yml
 * 4. 執行 npm run check:origin-ci
 */

/** @typedef {{ name: string; githubJobId: string; originJobId: string; originFile: 'origin.ci.ts' | 'apps/web/origin.ci.ts'; steps: string[] }} MirroredJob */

/** @type {MirroredJob[]} */
export const mirroredJobs = [
  {
    name: 'Baseline / dependency-free tests',
    githubJobId: 'baseline',
    originJobId: 'baseline',
    originFile: 'origin.ci.ts',
    steps: [
      'npm run check',
      'bash tests/android-gradle-build.test.sh',
      'node --test tests/source-https.test.cjs',
      'bash scripts/ci/verify-source-tls.sh',
      'node --test tests/source-egress-policy.test.cjs',
      'node --test tests/source-egress-snapshot-ipc.test.cjs',
      'node --test tests/source-ai-analysis.test.cjs',
      'node --test tests/source-ai-job-scheduler.test.cjs',
      'node --test tests/source-ai-job-runner.test.cjs',
      'node --test tests/source-ai-model-readiness.test.cjs',
      'node --test tests/source-ai-tls-transport.test.cjs',
      'node --test tests/source-ai-gpu-proxy.test.cjs',
      'node --test tests/source-ai-gpu-pki.test.cjs',
      'node --test tests/source-ai-gpu-service.test.cjs',
      'node --test tests/source-ai-gpu-install-bundle.test.cjs',
      'node --test tests/source-ai-gpu-host-preflight.test.cjs',
      'node --test tests/source-ai-gpu-install-disabled.test.cjs',
      'node --test tests/source-ai-gpu-root-snapshot.test.cjs',
      'bash scripts/ci/verify-source-egress-firewall.sh',
      'bash scripts/ci/verify-source-egress-docker.sh',
      'node --test tests/source-egress-ipc.test.cjs',
      'node --test tests/source-snapshot-maintenance.test.cjs',
      'node --test tests/auth-email-verification.unit.test.cjs',
      'node --test tests/auth-rate-limit.unit.test.cjs',
      'node --test tests/auth-password-policy.unit.test.cjs',
    ],
  },
  {
    name: 'TypeScript / Expo config',
    githubJobId: 'typecheck',
    originJobId: 'typecheck',
    originFile: 'origin.ci.ts',
    steps: [
      'npm ci --no-audit --no-fund',
      'node --test tests/source-article.test.cjs',
      'node --test tests/source-web-capture.test.cjs',
      'node --test tests/source-runtime.test.cjs',
      'node --test tests/source-review-runner.test.cjs',
      'node --test tests/source-read-evidence.test.cjs',
      'node --test tests/source-egress-validation.test.cjs',
      'npm run typecheck',
      'npx expo config --type public --json > /tmp/expo-config.json',
      'node --experimental-strip-types scripts/private-mobile-build.mjs export-check android https://api.collection-ci.example.net.au false',
    ],
  },
  {
    name: 'Nuxt Web / locked build and HTTP smoke',
    githubJobId: 'web-preview',
    originJobId: 'preview',
    originFile: 'apps/web/origin.ci.ts',
    steps: [
      'git ls-files --error-unmatch package-lock.json',
      'npm ci --workspaces=false --no-audit --no-fund',
      'npm run build --workspaces=false',
      'node ../../scripts/ci/web-preview-smoke.mjs',
      'npm install --prefix "$RUNNER_TEMP/collection-browser" --no-save --package-lock=false --ignore-scripts --no-audit --no-fund playwright-core@1.56.1',
      'node scripts/ci/web-browser-integration.mjs',
    ],
  },
];

/**
 * 僅在 GitHub Actions 執行（Docker／sudo／runner services），Origin 不自動鏡射。
 * 變更時仍應在 PR 說明中標註，避免以為 Origin 已涵蓋。
 */
export const githubOnlyJobs = [
  { githubJobId: 'api-container', reason: 'Docker build、private Compose 與長時間 egress 驗收' },
  { githubJobId: 'gpu-firewall', reason: 'ubuntu-24.04 上 sudo nftables 真實驗收' },
  { githubJobId: 'gpu-systemd', reason: 'native systemd 與 mTLS 生命週期驗收' },
  { githubJobId: 'api-integration', reason: 'PostgreSQL／Redis Compose 與完整整合測試' },
  { githubJobId: 'auth-transport', reason: 'GitHub services.redis 與 TLS SMTP 整合' },
];

/** @param {string[]} steps @param {Record<string, string>} [timeouts] */
export function paritySteps(steps, timeouts = {}) {
  return steps.map((run) => {
    const key = run.split(/\s+/).slice(0, 3).join(' ');
    const timeout = timeouts[run] ?? timeouts[key];
    return timeout ? { run, timeout } : run;
  });
}

const baselineTimeouts = {
  'bash scripts/ci/verify-source-tls.sh': '3m',
  'node --test tests/source-egress-snapshot-ipc.test.cjs': '3m',
  'bash scripts/ci/verify-source-egress-firewall.sh': '3m',
  'bash scripts/ci/verify-source-egress-docker.sh': '5m',
  'node --test tests/source-egress-ipc.test.cjs': '2m',
};

const typecheckTimeouts = {
  'node --test tests/source-runtime.test.cjs': '2m',
  'node --test tests/source-egress-validation.test.cjs': '2m',
  'node --experimental-strip-types scripts/private-mobile-build.mjs export-check android https://api.collection-ci.example.net.au false':
    '12m',
};

export const originBaselineSteps = paritySteps(
  mirroredJobs.find((j) => j.githubJobId === 'baseline').steps,
  baselineTimeouts,
);

export const originTypecheckTestSteps = paritySteps(
  mirroredJobs
    .find((j) => j.githubJobId === 'typecheck')
    .steps.filter((s) => s !== 'npm ci --no-audit --no-fund'),
  typecheckTimeouts,
);