#!/usr/bin/env node
// Local host scheduler entry point. No automatic deletion or live restore.
import {mkdir,readdir,rmdir,lstat,rename} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {backupPrivate,verifyBundle,privateDir,outsideRepository} from './private-backup.mjs';
const DAY=86400000,LOCK='.collection-maintenance.lock';
const NAME=/^collection-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const RETENTION=Object.freeze({minimumCopies:7,days:30});
const fail=code=>{throw Error(code);};
async function root(directory){return outsideRepository(await privateDir(directory));}
async function locked(directory,work){
 const dir=await root(directory),lock=join(dir,LOCK);
 try{await mkdir(lock,{mode:0o700});}
 catch(e){if(e.code==='EEXIST')fail('maintenance_busy_or_stale_lock');throw e;}
 try{return await work(dir);}
 finally{await rmdir(lock);}
}
// Any invalid recognized bundle blocks rotation. Ignore unrelated files,
// partial directories and quarantined copies. Do not follow symbolic links.
export async function retentionPlan(directory,{now=Date.now()}={}){
 const dir=await root(directory);
 if(!Number.isSafeInteger(now)||now<=0)fail('invalid_clock');
 const records=[],invalid=[];
 for(const name of (await readdir(dir)).sort()){
  if(!NAME.test(name))continue;
  try{
   const m=await verifyBundle(join(dir,name)),time=Date.parse(m.createdAt);
   if(!name.startsWith('collection-'+m.createdAt.replace(/[:.]/g,'-')+'-')||time>now+300000)fail('invalid_backup_timestamp');
   const children=(await readdir(m.directory)).sort();
   if(children.join(',')!=='collection.pgdump,manifest.json')fail('unexpected_backup_contents');
   records.push({name,createdAt:m.createdAt,sha256:m.sha256,bytes:m.bytes,time});
  }catch{invalid.push(name);}
 }
 records.sort((a,b)=>b.time-a.time||a.name.localeCompare(b.name));
 const kept=[],candidates=[];
 for(const [i,r] of records.entries()){
  const {time,...item}=r;
  if(i<RETENTION.minimumCopies||time>=now-RETENTION.days*DAY)kept.push(item);
  else candidates.push(item);
 }
 return {policy:RETENTION,blocked:invalid.length>0,invalid,kept,candidates:invalid.length?[]:candidates};
}
export async function scheduledBackup(directory,{create=backupPrivate,now=Date.now()}={}){
 return locked(directory,async dir=>{
  const created=await create(dir);
  await verifyBundle(created.directory);
  // Use at least the actual completion time, not a stale scheduler start.
  const plan=await retentionPlan(dir,{now:Math.max(now,Date.now())});
  if(plan.blocked)fail('backup_created_but_retention_blocked');
  return {backup:created,retention:plan,deleted:0};
 });
}
// Explicit opt-in move only: never unlink backup contents. Re-verify under lock.
// Same-filesystem rename to a fresh private quarantine batch; no overwrite.
export async function quarantineExpired(directory,{now=Date.now()}={}){
 return locked(directory,async dir=>{
  const plan=await retentionPlan(dir,{now});
  if(plan.blocked)fail('retention_blocked_invalid_backup');
  if(plan.candidates.length===0)return {moved:0,deleted:0};
  const q=join(dir,'quarantine');
  try{await mkdir(q,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
  if(await privateDir(q)!==q)fail('unsafe_quarantine_directory');
  const batch=await import('node:fs/promises').then(m=>m.mkdtemp(join(q,'batch-')));
  let moved=0;
  for(const item of plan.candidates){
   const source=join(dir,item.name),m=await verifyBundle(source);
   if(m.sha256!==item.sha256||m.createdAt!==item.createdAt||m.bytes!==item.bytes)fail('backup_changed');
   if((await readdir(source)).sort().join(',')!=='collection.pgdump,manifest.json')fail('unexpected_backup_contents');
   const target=join(batch,item.name);
   try{await lstat(target);fail('quarantine_target_exists');}catch(e){if(e.code!=='ENOENT')throw e;}
   await rename(source,target);moved++;
  }
  return {moved,deleted:0,quarantine:batch};
 });
}
async function main(){
 const [action,directory,...rest]=process.argv.slice(2);
 if(rest.length||!directory||!['daily','plan','quarantine'].includes(action))fail('invalid_command');
 const result=action==='daily'?await scheduledBackup(directory):action==='plan'?await retentionPlan(directory):await quarantineExpired(directory);
 process.stdout.write(JSON.stringify(result)+'\n');
 if(result.blocked)process.exitCode=1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 main().catch(e=>{console.error(/^[a-z_]+$/.test(e.message)?e.message:'maintenance_failed');process.exitCode=1;});
}
