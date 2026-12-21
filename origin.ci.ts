import { npmCi, origin } from "@origin/ci";
import { originBaselineSteps, originTypecheckTestSteps } from "./scripts/ci/github-origin-parity.mjs";

// 根目錄 Origin CI：與 .github/workflows/ci.yml 鏡射 job 共用 scripts/ci/github-origin-parity.mjs。
// Docker／GPU／PostgreSQL／Redis 等 job 僅在 GitHub Actions（見 githubOnlyJobs 清單）。

/** @param {string | { run: string; timeout?: string }} step */
function mapTypecheckStep(step) {
  const run = typeof step === "string" ? step : step.run;
  const timeout = typeof step === "object" ? step.timeout : undefined;
  if (run.startsWith("npx expo config")) {
    return { run, workingDirectory: "apps/mobile", ...(timeout ? { timeout } : {}) };
  }
  if (run.startsWith("node --experimental-strip-types scripts/private-mobile-build")) {
    return {
      run,
      workingDirectory: ".",
      timeout: timeout ?? "12m",
      env: { EXPO_OFFLINE: "1", CI: "1" },
    };
  }
  return typeof step === "string" ? step : step;
}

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
      image: "node:22",
      inputs: [
        "package.json",
        "package-lock.json",
        "scripts/**",
        "tests/**",
        "apps/api/src/**",
        "apps/api/db/**",
        "apps/api/Dockerfile",
        "apps/mobile/**",
        "apps/web/**",
        "docs/api/**",
        "infra/**",
        ".github/workflows/**",
      ],
      egress: { allow: [] },
      timeout: "45m",
      steps: originBaselineSteps,
    },
    typecheck: {
      name: "TypeScript / Expo config",
      image: "node:22",
      inputs: [
        "package.json",
        "package-lock.json",
        "scripts/**",
        "tests/**",
        "apps/api/**",
        "apps/mobile/**",
      ],
      egress: { allow: ["registry.npmjs.org"] },
      timeout: "25m",
      steps: [npmCi({ workingDirectory: "." }), ...originTypecheckTestSteps.map(mapTypecheckStep)],
    },
  },
});

void githubOnlySummary;