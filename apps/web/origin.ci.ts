import { origin } from "@origin/ci";

// apps/web 使用獨立 package-lock。使用 Origin 預設 Ubuntu 映像，才能呼叫預裝的 Chrome。

const webDir = "apps/web";

origin({
  on: {
    pull_request: true,
    push: { branches: ["main"] },
  },
  jobs: {
    preview: {
      name: "Nuxt Web / locked build and HTTP smoke",
      inputs: ["**", "../../scripts/ci/web-preview-smoke.mjs", "../../scripts/ci/web-browser-integration.mjs"],
      timeout: "25m",
      env: { NUXT_TELEMETRY_DISABLED: "1", RUNNER_TEMP: "/tmp" },
      steps: [
        {
          run: "git ls-files --error-unmatch package-lock.json",
          workingDirectory: webDir,
        },
        {
          run: "npm ci --workspaces=false --no-audit --no-fund",
          workingDirectory: webDir,
        },
        {
          run: "npm run build --workspaces=false",
          workingDirectory: webDir,
        },
        {
          run: `WEB_AUTH_PREVIEW=false NITRO_HOST=127.0.0.1 NITRO_PORT=3099 node .output/server/index.mjs > /tmp/web-preview.log 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
node ../../scripts/ci/web-preview-smoke.mjs || { cat /tmp/web-preview.log; exit 1; }`,
          workingDirectory: webDir,
        },
        {
          run: 'npm install --prefix "$RUNNER_TEMP/collection-browser" --no-save --package-lock=false --ignore-scripts --no-audit --no-fund playwright-core@1.56.1',
        },
        {
          run: `export WEB_BROWSER_MODULE="$RUNNER_TEMP/collection-browser/node_modules/playwright-core/index.mjs"
export CHROME_PATH="$(command -v google-chrome || command -v chromium)"
test -n "$CHROME_PATH"
node scripts/ci/web-browser-integration.mjs`,
          timeout: "5m",
        },
      ],
    },
  },
});
