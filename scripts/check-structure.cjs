const fs=require('node:fs');
const assert=require('node:assert/strict');
const required=['README.md','AGENTS.md','docs/PRD-v1.9.1.md','docs/m0-acceptance.md','.github/workflows/ci.yml','apps/mobile/app.json','apps/mobile/app/index.tsx','apps/mobile/app/handle-share.tsx','apps/mobile/app/+native-intent.ts','apps/api/src/main.ts','apps/api/db/001_init.sql','infra/compose.yaml'];
for(const f of required)assert.ok(fs.existsSync(f),'Missing: '+f);
console.log('Verified '+required.length+' required project files.');
