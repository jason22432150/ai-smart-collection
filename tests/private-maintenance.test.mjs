import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,readdir,appendFile,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {retentionPlan,quarantineExpired,scheduledBackup} from '../scripts/private-maintenance.mjs';
import {verifyBundle} from '../scripts/private-backup.mjs';
const NOW=Date.now(),DAY=86400000;
async function fixture(t){
 const dir=await mkdtemp(join(tmpdir(),'collection-retention-test-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 return dir;
}
async function bundle(parent,age){
 const createdAt=new Date(NOW-age*DAY).toISOString(),name='collection-'+createdAt.replace(/[:.]/g,'-')+'-'+randomUUID(),directory=join(parent,name);
 await mkdir(directory,{mode:0o700});
 const bytes=Buffer.from('synthetic fixture '+name);
 await writeFile(join(directory,'collection.pgdump'),bytes,{mode:0o600});
 const m={format:'collection-postgres-v1',database:'smart_collection',serverVersion:170006,createdAt,archive:'collection.pgdump',bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
 await writeFile(join(directory,'manifest.json'),JSON.stringify(m),{mode:0o600});
 return {directory,name,...m};
}
test('retention preserves all recent copies and at least seven valid backups',async t=>{
 const dir=await fixture(t);
 for(const age of [1,2,3,31,32,33,34,35,36])await bundle(dir,age);
 await mkdir(join(dir,'.collection-partial-unknown'));
 const plan=await retentionPlan(dir,{now:NOW});
 assert.equal(plan.kept.length,7);assert.equal(plan.candidates.length,2);assert.equal(plan.blocked,false);
 assert.equal((await readdir(dir)).length,10);
 const moved=await quarantineExpired(dir,{now:NOW});
 assert.equal(moved.moved,2);assert.equal(moved.deleted,0);
 assert.equal((await readdir(moved.quarantine)).length,2);
 for(const item of plan.candidates)assert.equal((await verifyBundle(join(moved.quarantine,item.name))).sha256,item.sha256);
 assert.equal((await retentionPlan(dir,{now:NOW})).kept.length,7);
 assert.equal((await quarantineExpired(dir,{now:NOW})).moved,0);
});
test('all recent copies retained even above minimum',async t=>{
 const dir=await fixture(t);
 for(let i=1;i<=12;i++)await bundle(dir,i);
 assert.equal((await retentionPlan(dir,{now:NOW})).kept.length,12);
 assert.equal((await retentionPlan(dir,{now:NOW})).candidates.length,0);
});
test('invalid checksum, extra files and symbolic links block quarantine',async t=>{
 const dir=await fixture(t);
 for(let i=0;i<8;i++)await bundle(dir,40+i);
 const bad=await bundle(dir,2);await appendFile(join(bad.directory,'collection.pgdump'),'bad');
 const extra=await bundle(dir,3);await writeFile(join(extra.directory,'unknown'),'keep');
 const good=await bundle(dir,4);const name=good.name.replace(/[0-9a-f]{12}$/,'123456789abc');
 await symlink(good.directory,join(dir,name));
 const p=await retentionPlan(dir,{now:NOW});
 assert.equal(p.blocked,true);assert.equal(p.invalid.length,3);assert.equal(p.candidates.length,0);
 await assert.rejects(quarantineExpired(dir,{now:NOW}),/retention_blocked/);
 assert.equal((await readdir(dir)).length,12);
});
test('daily backup never rotates/deletes, serializes scheduled runs, and releases lock on failure',async t=>{
 const dir=await fixture(t);
 let enter,release;const entered=new Promise(r=>enter=r),gate=new Promise(r=>release=r);
 const first=scheduledBackup(dir,{create:async d=>{enter();await gate;return bundle(d,0);}});
 await entered;
 await assert.rejects(scheduledBackup(dir,{create:()=>assert.fail()}),/maintenance_busy/);
 await assert.rejects(quarantineExpired(dir),/maintenance_busy/);
 release();assert.equal((await first).deleted,0);
 await assert.rejects(scheduledBackup(dir,{create:async()=>{throw Error('fixture_failure');}}),/fixture_failure/);
 assert.ok(!(await readdir(dir)).includes('.collection-maintenance.lock'));
 assert.equal((await scheduledBackup(dir,{create:d=>bundle(d,0)})).deleted,0);
});
test('future-dated and misplaced bundle timestamps block rotation',async t=>{
 const dir=await fixture(t);await bundle(dir,-1);
 assert.equal((await retentionPlan(dir,{now:NOW})).blocked,true);
});
