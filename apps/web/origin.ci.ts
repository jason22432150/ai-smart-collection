import { origin } from "@origin/ci";

// apps/web 使用獨立 package-lock，僅在 Web 目錄變更時由根 origin.ci.ts 的 packages 載入。

const webDir = "apps/web";

origin({
  on: {
    pull_request: true,
    push: { branches: ["main"] },
  },
  jobs: {
    preview: {
      name: "Nuxt Web / locked build and HTTP smoke",
      image: "node:22",
      inputs: [
        "**",
        "../../scripts/ci/web-preview-smoke.mjs",
      ],
      egress: { allow: ["registry.npmjs.org"] },
      timeout: "20m",
      env: { NUXT_TELEMETRY_DISABLED: "1" },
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
      ],
    },
  },
});