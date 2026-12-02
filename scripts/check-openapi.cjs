const fs=require('node:fs');
const assert=require('node:assert/strict');
const api=JSON.parse(fs.readFileSync('docs/api/openapi.m0.json','utf8'));
assert.equal(api.openapi,'3.1.0');
assert.equal(api.components.securitySchemes.demoBearer.scheme,'bearer');
assert.deepEqual(api.paths['/health'].get.security,[]);
const get=api.paths['/api/v1/bookmarks'].get;
const post=api.paths['/api/v1/bookmarks'].post;
assert.ok(get.responses['200']&&get.responses['401']);
assert.equal(get.parameters.find(p=>p.name==='after').schema.format,'uuid');
assert.ok(api.components.schemas.BookmarkList.required.includes('nextCursor'));
assert.ok(post.responses['201']&&post.responses['400']&&post.responses['401']&&post.responses['409']);
const req=api.components.schemas.CreateBookmark;
assert.deepEqual(req.required,['url']);
assert.equal(req.properties.clientRequestId.maxLength,128);
assert.equal(req.properties.intent.maxLength,500);
const refs=[];
function collect(obj){if(!obj||typeof obj!=='object')return;if(typeof obj.$ref==='string')refs.push(obj.$ref);for(const value of Object.values(obj))collect(value);}
collect(api.paths);
for(const ref of refs){assert.ok(ref.startsWith('#/components/schemas/'),'unexpected reference '+ref);assert.ok(api.components.schemas[ref.slice('#/components/schemas/'.length)],'unresolved '+ref);}
console.log('OpenAPI M0: paths, bearer auth, request ID conflict, and '+refs.length+' references verified.');
