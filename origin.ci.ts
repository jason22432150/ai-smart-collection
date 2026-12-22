import { npmCi, origin } from "@origin/ci";

// 根目錄 Origin CI：對齊 .github/workflows/ci.yml。
// GPU nftables／systemd 驗收仍只在 GitHub-hosted Ubuntu 執行，因為腳本要求
// GITHUB_ACTIONS、RUNNER_ENVIRONMENT=github-hosted，且 systemd job 要求 PID 1 為 systemd。

const dindImage = "docker@sha256:aa3df78ecf320f5fafdce71c659f1629e96e9de0968305fe1de670e0ca9176ce";

origin({
  on: {
    pull_request: true,
    push: { branches: ["main"] },
  },
  concurrency: {
    group: "ci",
    cancelInProgress: true,
  },
  packages: ["apps/web/origin.ci.ts"],
  jobs: {
    baseline: {
      name: "Baseline / dependency-free tests",
      timeout: "45m",
      steps: [
        "sudo apt-get update -qq && sudo apt-get install -y --no-install-recommends nftables iproute2",
        "npm run check",
        "bash tests/android-gradle-build.test.sh",
        "node --test tests/source-https.test.cjs",
        { run: "bash scripts/ci/verify-source-tls.sh", timeout: "3m" },
        "node --test tests/source-egress-policy.test.cjs",
        { run: "node --test tests/source-egress-snapshot-ipc.test.cjs", timeout: "3m" },
        "node --test tests/source-ai-analysis.test.cjs",
        "node --test tests/source-ai-job-scheduler.test.cjs",
        "node --test tests/source-ai-job-runner.test.cjs",
        "node --test tests/source-ai-model-readiness.test.cjs",
        "node --test tests/source-ai-tls-transport.test.cjs",
        "node --test tests/source-ai-gpu-proxy.test.cjs",
        "node --test tests/source-ai-gpu-pki.test.cjs",
        "node --test tests/source-ai-gpu-service.test.cjs",
        "node --test tests/source-ai-gpu-install-bundle.test.cjs",
        "node --test tests/source-ai-gpu-host-preflight.test.cjs",
        "node --test tests/source-ai-gpu-install-disabled.test.cjs",
        "node --test tests/source-ai-gpu-root-snapshot.test.cjs",
        { run: "bash scripts/ci/verify-source-egress-firewall.sh", timeout: "3m" },
        { run: "node --test tests/source-egress-ipc.test.cjs", timeout: "2m" },
        "node --test tests/source-snapshot-maintenance.test.cjs",
        "node --test tests/auth-email-verification.unit.test.cjs",
        "node --test tests/auth-rate-limit.unit.test.cjs",
        "node --test tests/auth-password-policy.unit.test.cjs",
      ],
    },
    typecheck: {
      name: "TypeScript / Expo config",
      timeout: "25m",
      steps: [
        npmCi({ workingDirectory: "." }),
        "node --test tests/source-article.test.cjs",
        "node --test tests/source-web-capture.test.cjs",
        { run: "node --test tests/source-runtime.test.cjs", timeout: "2m" },
        "node --test tests/source-review-runner.test.cjs",
        "node --test tests/source-read-evidence.test.cjs",
        { run: "node --test tests/source-egress-validation.test.cjs", timeout: "2m" },
        "npm run typecheck",
        {
          run: "npx expo config --type public --json > /tmp/expo-config.json",
          workingDirectory: "apps/mobile",
        },
        {
          run: "node --experimental-strip-types scripts/private-mobile-build.mjs export-check android https://api.collection-ci.example.net.au false",
          timeout: "12m",
          env: { EXPO_OFFLINE: "1", CI: "1" },
        },
      ],
    },
    "api-container": {
      name: "API Docker build",
      image: dindImage,
      capabilities: ["docker"],
      timeout: "1h",
      env: { GITHUB_ACTIONS: "true" },
      steps: [
        { run: "sh scripts/ci/origin-dind-bootstrap.sh", timeout: "5m" },
        { run: "bash scripts/ci/run-origin-api-container.sh", timeout: "55m" },
      ],
    },
    "api-integration": {
      name: "NestJS + PostgreSQL E2E",
      image: dindImage,
      capabilities: ["docker"],
      timeout: "1h",
      steps: [
        { run: "sh scripts/ci/origin-dind-bootstrap.sh", timeout: "5m" },
        { run: "bash scripts/ci/run-origin-api-integration.sh", timeout: "55m" },
      ],
    },
    "auth-transport": {
      name: "AUTH Redis + TLS SMTP integration",
      image: dindImage,
      capabilities: ["docker"],
      timeout: "20m",
      steps: [
        { run: "sh scripts/ci/origin-dind-bootstrap.sh", timeout: "5m" },
        { run: "bash scripts/ci/run-origin-auth-transport.sh", timeout: "12m" },
      ],
    },
  },
});
