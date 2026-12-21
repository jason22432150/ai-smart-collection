import { origin } from "@origin/ci";
import { mirroredJobs } from "../../scripts/ci/github-origin-parity.mjs";

// apps/web 使用獨立 package-lock，由根 origin.ci.ts 的 packages 載入。

const webDir = "apps/web";
const webSteps = mirroredJobs.find((j) => j.githubJobId === "web-preview").steps;

const smokeRun = `WEB_AUTH_PREVIEW=false NITRO_HOST=127.0.0.1 NITRO_PORT=3099 node .output/server/index.mjs > /tmp/web-preview.log 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
node ../../scripts/ci/web-preview-smoke.mjs || { cat /tmp/web-preview.log; exit 1; }`;

const browserRun = `export WEB_BROWSER_MODULE="$RUNNER_TEMP/collection-browser/node_modules/playwright-core/index.mjs"
export CHROME_PATH="$(command -v google-chrome || command -v chromium)"
test -n "$CHROME_PATH"
node scripts/ci/web-browser-integration.mjs`;

origin({
  on: {
    pull_request: true,
    push: { branches: ["main"] },
  },
  jobs: {
    preview: {
      name: "Nuxt Web / locked build and HTTP smoke",
      image: "node:22",
      inputs: ["**", "../../scripts/ci/web-preview-smoke.mjs", "../../scripts/ci/web-browser-integration.mjs"],
      egress: { allow: ["registry.npmjs.org"] },
      timeout: "25m",
      env: { NUXT_TELEMETRY_DISABLED: "1" },
      steps: [
        {
          run: webSteps[0],
          workingDirectory: webDir,
        },
        {
          run: webSteps[1],
          workingDirectory: webDir,
        },
        {
          run: webSteps[2],
          workingDirectory: webDir,
        },
        {
          run: smokeRun,
          workingDirectory: webDir,
        },
        {
          run: webSteps[4],
          workingDirectory: ".",
        },
        {
          run: browserRun,
          workingDirectory: ".",
          timeout: "5m",
        },
      ],
    },
  },
});