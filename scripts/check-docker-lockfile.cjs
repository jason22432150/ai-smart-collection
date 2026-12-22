const fs = require('node:fs');
const assert = require('node:assert/strict');
const docker = fs.readFileSync('apps/api/Dockerfile', 'utf8');
const compose = fs.readFileSync('infra/compose.yaml', 'utf8');
const workflow = fs.readFileSync('.github/workflows/ci.yml', 'utf8');
const ignore = fs.readFileSync('.dockerignore', 'utf8');

assert.match(docker, /COPY package\.json package-lock\.json/);
assert.match(docker, /npm ci --workspace @smart-collection\/api/);
assert.doesNotMatch(docker, /\bnpm install\b/);
assert.match(docker, /USER node/);
assert.match(compose, /context:\s*\.\./);
assert.match(compose, /dockerfile:\s*apps\/api\/Dockerfile/);
assert.match(workflow, /^\s*run: docker build --tag collection-api-ci --file apps\/api\/Dockerfile \.$/m);
assert.match(fs.readFileSync('scripts/ci/run-origin-api-container.sh', 'utf8'), /docker build --tag collection-api-ci --file apps\/api\/Dockerfile \./);
assert.match(workflow, /^\s*SOURCE_EGRESS_API_IMAGE: collection-api-ci$/m);
assert.match(ignore, /\*\*\/node_modules/);
assert.match(ignore, /^\.env$/m);
console.log('Docker uses workspace lockfile, root context, non-root runtime and safe build exclusions.');

const web=fs.readFileSync('apps/web/Dockerfile','utf8');
assert.match(web,/COPY apps\/web\/package\.json apps\/web\/package-lock\.json/);
assert.match(web,/npm ci --workspaces=false/);
assert.doesNotMatch(web,/\bnpm install\b/);
assert.match(web,/USER node/);
assert.match(web,/WEB_AUTH_PREVIEW=false WEB_GOOGLE_PREVIEW=false/);
assert.match(workflow,/docker build --file apps\/web\/Dockerfile/);

// Both images preserve lockfile installs, isolate cache attempts and fail after bounded retries.
for(const file of [docker,web]){
 assert.match(file,/for attempt in 1 2; do/);
 assert.match(file,/cache="\$\(mktemp -d\)"/);
 assert.match(file,/--cache "\$cache" --fetch-retries=2 --fetch-timeout=120000/);
 assert.match(file,/done; exit 1/);
 assert.doesNotMatch(file,/npm (?:ci|cache clean)[^\n]*--force/);
}
