#!/usr/bin/env node
// Local backup/verification and isolated restore drill. Never restores into live DB.
import {spawnSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {createReadStream,openSync,closeSync} from 'node:fs';
import {realpath,mkdtemp,writeFile,readFile,lstat,chmod,rename,rm} from 'node:fs/promises';
import {dirname,join,resolve,relative,isAbsolute} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const DB='smart_collection',PROJECT='ai-smart-collection-private',MAJOR=17;
const ARCHIVE='collection.pgdump',MANIFEST='manifest.json';
function fail(code){throw Error(code);}
function docker(args,{input,output,timeout=600000}={}){
 const result=spawnSync('docker',args,{encoding:'utf8',timeout,maxBuffer:1024*1024,stdio:[input??'ignore',output??'pipe','pipe']});
 if(result.error||result.status!==0)fail('docker_operation_failed');
 return result.stdout?.trim()??'';
}
function id(value){if(!/^[0-9a-f]{64}$/.test(value))fail('invalid_container_id');return value;}
function query(cid,sql){
 return docker(['exec',id(cid),'psql','-X','-w','-v','ON_ERROR_STOP=1','-U',DB,'-d',DB,'-At','-c',sql],{timeout:30000});
}
async function digest(path){
 const h=createHash('sha256');let bytes=0;
 for await(const chunk of createReadStream(path)){h.update(chunk);bytes+=chunk.length;if(!Number.isSafeInteger(bytes))fail('invalid_archive_size');}
 return {bytes,sha256:h.digest('hex')};
}
async function safeFile(path){
 const s=await lstat(path);
 if(!s.isFile()||s.isSymbolicLink()||(s.mode&0o077)!==0||s.nlink!==1)fail('unsafe_backup_file');
 return s;
}
export async function privateDir(path){
 const s=await lstat(path);
 if(!s.isDirectory()||s.isSymbolicLink()||(s.mode&0o077)!==0)fail('unsafe_backup_directory');
 return realpath(path);
}
export async function outsideRepository(path){
 const dir=await realpath(path),repo=await realpath(ROOT),rel=relative(repo,dir);
 if(rel===''||(!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('../')))fail('backup_directory_inside_repository');
 return dir;
}
function sourceCheck(cid,project){
 const labels=docker(['inspect','--format','{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}',id(cid)],{timeout:10000});
 if(labels!==project+'|postgres')fail('unexpected_backup_source');
 const version=Number(query(cid,'SHOW server_version_num'));
 if(!Number.isSafeInteger(version)||Math.floor(version/10000)!==MAJOR)fail('unsupported_postgres_version');
 return version;
}
// CI may exercise this core with an explicitly identified disposable project.
// The public CLI below never accepts a project override.
export async function backupFromContainer(cid,project,parent){
 const version=sourceCheck(cid,project),dest=await outsideRepository(await privateDir(parent));
 const temp=await mkdtemp(join(dest,'.collection-partial-'));
 await chmod(temp,0o700);
 try{
  const path=join(temp,ARCHIVE),fd=openSync(path,'wx',0o600);
  try{docker(['exec',id(cid),'pg_dump','-w','-U',DB,'-d',DB,'--format=custom','--no-owner','--no-privileges'],{output:fd});}
  finally{closeSync(fd);}
  const hash=await digest(path);if(hash.bytes<1)fail('empty_archive');
  const manifest={format:'collection-postgres-v1',database:DB,serverVersion:version,createdAt:new Date().toISOString(),archive:ARCHIVE,...hash};
  await writeFile(join(temp,MANIFEST),JSON.stringify(manifest,null,2)+'\n',{mode:0o600,flag:'wx'});
  await verifyBundle(temp);
  const final=join(dest,'collection-'+manifest.createdAt.replace(/[:.]/g,'-')+'-'+randomUUID());
  await rename(temp,final);
  return {directory:final,...manifest};
 }catch(e){await rm(temp,{recursive:true,force:true});throw e;}
}
export async function verifyBundle(directory){
 const dir=await privateDir(directory),mp=join(dir,MANIFEST),ap=join(dir,ARCHIVE);
 const ms=await safeFile(mp),as=await safeFile(ap);
 if(ms.size>4096)fail('invalid_manifest');
 let m;try{m=JSON.parse(await readFile(mp,'utf8'));}catch{fail('invalid_manifest');}
 if(!m||Object.keys(m).sort().join(',')!=='archive,bytes,createdAt,database,format,serverVersion,sha256'||
    m.format!=='collection-postgres-v1'||m.database!==DB||m.archive!==ARCHIVE||
    !Number.isSafeInteger(m.serverVersion)||Math.floor(m.serverVersion/10000)!==MAJOR||
    !Number.isSafeInteger(m.bytes)||m.bytes<1||m.bytes!==as.size||
    typeof m.sha256!=='string'||!/^[0-9a-f]{64}$/.test(m.sha256)||
    typeof m.createdAt!=='string'||!Number.isFinite(Date.parse(m.createdAt))||
    new Date(m.createdAt).toISOString()!==m.createdAt)fail('invalid_manifest');
 const actual=await digest(ap);
 if(actual.bytes!==m.bytes||actual.sha256!==m.sha256)fail('backup_checksum_mismatch');
 return {directory:dir,...m};
}
// Counts from a stable CI database can be compared; a live dump is a single
// consistent snapshot, not necessarily the same instant as later live queries.
export function inspectRestored(cid){
 const sql="SELECT json_build_object('users',(SELECT count(*) FROM auth_users),'identities',(SELECT count(*) FROM auth_identities),'bookmarks',(SELECT count(*) FROM bookmarks),'requests',(SELECT count(*) FROM bookmark_ingest_requests),'sessions',(SELECT count(*) FROM auth_sessions),'invitations',(SELECT count(*) FROM auth_invitations),'events',(SELECT count(*) FROM auth_security_events),'ownerConstraint',EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='bookmarks'::regclass AND conname='bookmarks_auth_owner_fk' AND convalidated),'operatorConstraint',EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='auth_security_events'::regclass AND conname='auth_security_events_type_v2_check' AND convalidated AND pg_get_constraintdef(oid) LIKE '%OPERATOR_SESSIONS_REVOKED%'))";
 const result=JSON.parse(query(cid,sql));
 if(result.ownerConstraint!==true||result.operatorConstraint!==true)fail('restore_schema_check_failed');
 return result;
}
// Recovery operations are deliberately private to the restore-drill lifecycle.
// No public API accepts a destination database or container for these mutations.
function recoveryState(cid){
 return JSON.parse(query(cid,"SELECT json_build_object('eligibleAccounts',(SELECT count(*) FROM auth_users WHERE admission_status<>'SUSPENDED'),'unrevokedSessions',(SELECT count(*) FROM auth_sessions WHERE revoked_at IS NULL),'unusedInvitations',(SELECT count(*) FROM auth_invitations WHERE revoked_at IS NULL AND consumed_at IS NULL),'unusedTokens',(SELECT count(*) FROM auth_one_time_tokens WHERE consumed_at IS NULL),'mailRequests',(SELECT count(*) FROM auth_mail_requests),'oidcAttempts',(SELECT count(*) FROM auth_oidc_attempts),'invitationChallenges',(SELECT count(*) FROM auth_invitation_email_challenges),'reauthGrants',(SELECT count(*) FROM auth_reauth_grants),'emailLinkChallenges',(SELECT count(*) FROM auth_email_link_challenges))"));
}
function assertDrillBoundary(cid){
 const actual=docker(['inspect','--format','{{.HostConfig.NetworkMode}}|{{len .HostConfig.PortBindings}}|{{len .HostConfig.Binds}}|{{index .Config.Labels "smart-collection.restore"}}|{{index .Config.Labels "com.docker.compose.project"}}',id(cid)]);
 if(actual!=='none|0|0|drill|')fail('unsafe_restore_container');
}
function sourceRecoveryState(cid){
 const present=name=>query(cid,"SELECT to_regclass('public."+name+"') IS NOT NULL")==='t';
 const count=name=>present(name)?Number(query(cid,'SELECT count(*) FROM public.'+name)):null;
 const guardPresent=present('source_storage_restore_guard');
 return {jobs:count('source_capture_jobs'),snapshots:count('content_snapshots'),
  guardRows:guardPresent?count('source_storage_restore_guard'):null,
  openGuard:guardPresent?Number(query(cid,'SELECT count(*) FROM public.source_storage_restore_guard WHERE singleton AND quarantined_at IS NULL')):null,
  closedGuard:guardPresent?Number(query(cid,'SELECT count(*) FROM public.source_storage_restore_guard WHERE singleton AND quarantined_at IS NOT NULL')):null};
}
function sanitizeDrill(cid){
 assertDrillBoundary(cid);
 const before=recoveryState(cid),durableBefore=inspectRestored(cid),sourceBefore=sourceRecoveryState(cid);
 if((sourceBefore.jobs!==null||sourceBefore.snapshots!==null)&&sourceBefore.guardRows!==1)fail('restore_source_guard_missing');
 // Use the existing audit event shape; preserve account IDs, credentials,
 // invitation/session history, collection and request ledger. Password hashes
 // may be stale: accounts stay suspended until manual security reconciliation.
 query(cid,`BEGIN;
 SET LOCAL statement_timeout='20s';
 SET LOCAL lock_timeout='2s';
 WITH suspended AS (
   UPDATE auth_users SET admission_status='SUSPENDED',updated_at=clock_timestamp()
   WHERE admission_status<>'SUSPENDED' RETURNING id
 ) INSERT INTO auth_security_events(user_id,event_type) SELECT id,'ADMISSION_SUSPENDED' FROM suspended;
 UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE revoked_at IS NULL;
 UPDATE auth_invitations SET revoked_at=clock_timestamp() WHERE consumed_at IS NULL AND revoked_at IS NULL;
 UPDATE auth_one_time_tokens SET consumed_at=clock_timestamp() WHERE consumed_at IS NULL;
 DELETE FROM auth_mail_requests;
 DELETE FROM auth_oidc_attempts;
 DELETE FROM auth_invitation_email_challenges;
 DELETE FROM auth_reauth_grants;
 DELETE FROM auth_email_link_challenges;
 DO $source$
 BEGIN
  IF to_regclass('public.source_storage_restore_guard') IS NOT NULL THEN
   UPDATE public.source_storage_restore_guard SET quarantined_at=clock_timestamp() WHERE singleton AND quarantined_at IS NULL;
  END IF;
  IF to_regclass('public.source_capture_jobs') IS NOT NULL THEN DELETE FROM public.source_capture_jobs; END IF;
  IF to_regclass('public.content_snapshots') IS NOT NULL THEN DELETE FROM public.content_snapshots; END IF;
 END $source$;
 COMMIT;`);
 const after=recoveryState(cid),durableAfter=inspectRestored(cid),sourceAfter=sourceRecoveryState(cid);
 if((sourceAfter.jobs!==null&&sourceAfter.jobs!==0)||(sourceAfter.snapshots!==null&&sourceAfter.snapshots!==0)||
 (sourceAfter.guardRows!==null&&(sourceAfter.guardRows!==1||sourceAfter.closedGuard!==1||sourceAfter.openGuard!==0)))fail('recovery_source_authorization_remaining');
 if(Object.values(after).some(n=>n!==0))fail('recovery_authorization_remaining');
 for(const k of ['users','identities','bookmarks','requests','sessions','invitations','ownerConstraint','operatorConstraint']){
  if(durableBefore[k]!==durableAfter[k])fail('recovery_durable_data_changed');
 }
 if(durableAfter.events!==durableBefore.events+before.eligibleAccounts)fail('recovery_audit_count_changed');
 return {before,after,durableBefore,durableAfter,sourceBefore,sourceAfter,requiresManualAccountReview:true};
}
export async function drillRestore(directory,{recovery=false}={}){
 if(typeof recovery!=='boolean')fail('invalid_recovery_mode');
 const verified=await verifyBundle(directory);
 let cid;
 try{
  // No host paths, published ports, external network, or production credentials.
  // Anonymous PGDATA volume is removed by --rm; use only locally available image.
  cid=id(docker(['run','--pull=never','--rm','-d','--network','none','--name','collection-restore-drill-'+randomUUID(),'--label','smart-collection.restore=drill','-e','POSTGRES_HOST_AUTH_METHOD=trust','-e','POSTGRES_USER='+DB,'-e','POSTGRES_DB='+DB,'postgres:17-alpine'],{timeout:60000}));
  assertDrillBoundary(cid);
  let ready=false;
  for(let i=0;i<60;i++){
   try{docker(['exec',cid,'pg_isready','-h','127.0.0.1','-U',DB,'-d',DB],{timeout:3000});ready=true;break;}catch{await delay(1000);}
  }
  if(!ready)fail('restore_database_unavailable');
  if(Math.floor(Number(query(cid,'SHOW server_version_num'))/10000)!==MAJOR)fail('unsupported_postgres_version');
  const fd=openSync(join(verified.directory,ARCHIVE),'r');
  try{docker(['exec','-i',cid,'pg_restore','-w','-U',DB,'-d',DB,'--no-owner','--no-privileges','--exit-on-error','--single-transaction'],{input:fd});}
  finally{closeSync(fd);}
  const counts=inspectRestored(cid);
  return {restored:true,isolated:true,counts,...(recovery?{recovery:sanitizeDrill(cid)}:{})};
 }finally{
  if(cid)docker(['rm','-f','-v',cid],{timeout:60000});
 }
}
export async function backupPrivate(directory){
 const envFile=join(ROOT,'.env.private');await safeFile(envFile);
 const cid=docker(['compose','--project-name',PROJECT,'--env-file',envFile,'-f',join(ROOT,'infra/compose.private.yaml'),'ps','-q','postgres'],{timeout:10000});
 return backupFromContainer(cid,PROJECT,directory);
}
async function main(){
 const [action,directory,...extra]=process.argv.slice(2);
 if(extra.length||!directory||!['backup','verify','drill','recovery-drill'].includes(action))fail('usage: private-backup.mjs backup|verify|drill|recovery-drill DIRECTORY');
 let result;
 if(action==='backup'){
  result=await backupPrivate(directory);
 }else if(action==='verify')result=await verifyBundle(directory);
 else result=await drillRestore(directory,{recovery:action==='recovery-drill'});
 process.stdout.write(JSON.stringify(result)+'\n');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 main().catch(e=>{console.error(/^([a-z_]+|usage: private-backup\.mjs backup\|verify\|drill\|recovery-drill DIRECTORY)$/.test(e.message)?e.message:'backup_operation_failed');process.exitCode=1;});
}
