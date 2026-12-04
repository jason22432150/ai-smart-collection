'use strict';
// Disposable Compose CI only; the network transport and rights policy are fixtures.
const assert=require('node:assert/strict');
const {randomBytes,randomUUID,generateKeyPairSync,createHash}=require('node:crypto');
const {Pool}=require('pg');
const {registerEmailAccount}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {approveAccount,suspendAccount}=require('./apps/api/dist/auth-admission.cjs');
const {createAccessTokenService}=require('./apps/api/dist/auth-access-token.cjs');
const {createCaptureGrantService}=require(process.env.SOURCE_TEST_DIR+'/source-capture-grant.cjs');
const {createWebArticleSnapshotWriter}=require(process.env.SOURCE_TEST_DIR+'/source-web-capture.cjs');
const {createPrivateSnapshotReader}=require(process.env.SOURCE_TEST_DIR+'/source-snapshot-reader.cjs');
if(process.env.SOURCE_TEST_DISPOSABLE!=='1')throw Error('disposable CI only');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:10,statement_timeout:15000,lock_timeout:8000});
const prefix='snap_'+randomBytes(5).toString('hex'),ids=[],password='violet comet orchard 47';
const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{format:'pem',type:'pkcs8'},publicKeyEncoding:{format:'pem',type:'spki'}});
const tokens=createAccessTokenService({pool,limiter:{check:async()=>({allowed:true})},issuer:'urn:smart-collection:ci',audience:'smart-collection-api',activeKid:'ci',privateKey:keys.privateKey,publicKeys:{ci:keys.publicKey}});
const grants=createCaptureGrantService({pool,accessTokens:tokens});
const url='https://article.example.org/'+prefix,expiry=Date.now()+86400000;
const body=Buffer.from('<title>測試標題</title><article><p>測試本文</p></article>');
const hash=createHash('sha256').update(body).digest('hex');
const policy=()=>({status:'STORAGE_APPROVED',basis:'LICENSE_PERMITS_STORAGE',reference:'fixture-license:1',retentionUntil:expiry});
async function user(label){
 const a=await registerEmailAccount(pool,{username:prefix+'_'+label,email:prefix+'_'+label+'@example.test',password});ids.push(a.userId);
 const v=await issueEmailVerificationToken(pool,a.userId);await activateEmailAccount(pool,v.token,password);await approveAccount(pool,a.userId);
 const s=await tokens.login({email:a.email,password,clientIp:'192.0.2.1'});await tokens.verify(s.accessToken);return s;
}
async function bookmark(s,suffix=''){
 const u=url+suffix;
 const r=await pool.query('INSERT INTO bookmarks(owner_id,original_url,canonical_url) VALUES($1,$2,$2) RETURNING id',[s.userId,u]);
 return {id:r.rows[0].id,url:u};
}
async function input(s,b){
 const i={accessToken:s.accessToken,bookmarkId:b.id,operation:'INITIAL_CAPTURE',stage:'ARTICLE',approved:true};
 return {...i,grant:(await grants.issue(i)).grant};
}
function writer({db=pool,storage=policy,transactionPolicy=async()=>policy(),content=body}={}){
 return createWebArticleSnapshotWriter({grants,pool:db,rightsPolicy:async()=>true,snapshotPolicy:storage,transactionRightsPolicy:transactionPolicy,transport:async(u,{beforeRequest})=>{
  assert.equal(await beforeRequest(u),true);
  return {finalUrl:u,body:content,contentType:'text/html'};
 }});
}
const rows=async b=>(await pool.query('SELECT * FROM content_snapshots WHERE bookmark_id=$1 ORDER BY id',[b.id])).rows;
async function waitBlocked(pid){
 const deadline=Date.now()+5000;
 while(Date.now()<deadline){
  const q=await pool.query("SELECT pid FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid)) AND query LIKE 'SELECT b.id FROM bookmarks%FOR UPDATE%'",[pid]);
  if(q.rowCount)return;
  await new Promise(r=>setTimeout(r,25));
 }
 throw Error('snapshot writer lock waiter not observed');
}
async function revocationRace(s,b){
 const i=await input(s,b);
 const held=await pool.connect();let pending;
 try{
  await held.query('BEGIN');
  await held.query('SELECT id FROM auth_sessions WHERE id=$1 FOR UPDATE',[s.sessionId]);
  const pid=(await held.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  pending=writer()(i).then(value=>({value}),error=>({error}));
  await waitBlocked(pid);
  await held.query('UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE id=$1',[s.sessionId]);
  await held.query('COMMIT');
  const result=await pending;
  assert.equal(result.error?.message,'snapshot_write_rejected');assert.equal((await rows(b)).length,0);
 }finally{try{await held.query('ROLLBACK');}finally{held.release();}if(pending)await pending;}
}
const readPolicy=async(c,p)=>({status:'READ_APPROVED',basis:p.rightsBasis,reference:p.rightsReference,expiresAt:expiry});
const reader=(transactionReadPolicy=readPolicy)=>createPrivateSnapshotReader({pool,accessTokens:tokens,transactionReadPolicy});
const readInput=(s,b,id)=>({accessToken:s.accessToken,bookmarkId:b.id,snapshotId:id});
async function readRevocationRace(s,b,id){
 const held=await pool.connect();let pending;
 try{
  await held.query('BEGIN');
  await held.query('SELECT id FROM auth_users WHERE id=$1 FOR UPDATE',[s.userId]);
  const pid=(await held.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  pending=reader()(readInput(s,b,id)).then(value=>({value}),error=>({error}));
  let observed=false;const end=Date.now()+1500;
  while(Date.now()<end){
   const q=await pool.query("SELECT pid FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid)) AND query='SELECT id FROM auth_users WHERE id=$1 FOR UPDATE'",[pid]);
   if(q.rowCount){observed=true;break;}await new Promise(r=>setTimeout(r,20));
  }
  assert.ok(observed,'snapshot reader lock waiter not observed');
  await held.query('UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE id=$1',[s.sessionId]);
  await held.query('COMMIT');
  const result=await pending;assert.equal(result.error?.message,'snapshot_read_rejected');assert.equal(result.value,undefined);
 }finally{try{await held.query('ROLLBACK');}finally{held.release();}if(pending)await pending;}
}
async function checkReader(a,b,ba,bb,first,other){
 assert.throws(()=>createPrivateSnapshotReader({pool,accessTokens:tokens}),{message:'invalid_snapshot_reader_configuration'});
 const own=readInput(a,ba,first.id);
 let policyCalls=0;
 const read=reader(async(c,p)=>{
  policyCalls++;assert.equal(typeof c.query,'function');
  assert.equal(p.userId,a.userId);assert.equal(p.sessionId,a.sessionId);assert.equal(p.snapshotId,first.id);
  assert.equal(p.rawContentSha256,hash);assert.equal(p.canonicalUrl,ba.url);
  assert.equal(Object.hasOwn(p,'articleText'),false);
  return readPolicy(c,p);
 });
 const d=await read({...own,ownerId:b.userId,sharingAuthorized:true});
 assert.equal(d.snapshotId,first.id);assert.equal(d.bookmarkId,ba.id);assert.equal(d.articleText,'測試本文');
 assert.equal(d.metadata.title,'測試標題');assert.equal(d.accessScope,'PRIVATE');assert.equal(d.coverage,'PARTIAL');
 assert.equal(d.contentTrust,'UNTRUSTED_SOURCE');assert.equal(d.aiProcessingAuthorized,false);assert.equal(d.sharingAuthorized,false);
 assert.equal(Object.isFrozen(d),true);assert.equal(Object.isFrozen(d.metadata),true);
 for(const key of ['rightsReference','rightsBasis','sessionId','accessToken','ownerId','canonicalUrl'])assert.equal(Object.hasOwn(d,key),false);
 for(const i of [readInput(b,ba,first.id),readInput(a,bb,other.snapshotId),readInput(a,ba,other.snapshotId),
  readInput(a,ba,randomUUID()),{...own,snapshotId:'invalid'},{...own,accessToken:'invalid'}]){
  await assert.rejects(read(i),{message:'snapshot_read_rejected'});
 }
 assert.equal(policyCalls,1);
 for(const policy of [async()=>true,async()=>null,async()=>{throw Error('private rights details');},
  async(c,p)=>({...await readPolicy(c,p),status:'STORAGE_APPROVED'}),
  async(c,p)=>({...await readPolicy(c,p),reference:'other'}),
  async(c,p)=>({...await readPolicy(c,p),expiresAt:Date.now()-1})]){
  await assert.rejects(reader(policy)(own),{message:'snapshot_read_rejected'});
 }
 // The row is eligible before policy evaluation but becomes expired inside the
 // transaction; final read must reject and rollback the injected mutation.
 await assert.rejects(reader(async(c,p)=>{
  await c.query("UPDATE content_snapshots SET captured_at=clock_timestamp()-interval '2 days',retention_until=clock_timestamp()-interval '1 day' WHERE id=$1",[p.snapshotId]);
  return readPolicy(c,p);
 })(own),{message:'snapshot_read_rejected'});
 assert.equal((await rows(ba))[0].retention_until.getTime(),expiry);
 const temp=await bookmark(a,'/reader-deleted');
 const tmp=await writer()(await input(a,temp));
 await pool.query('DELETE FROM bookmarks WHERE id=$1 AND owner_id=$2',[temp.id,a.userId]);
 await assert.rejects(reader()(readInput(a,temp,tmp.snapshotId)),{message:'snapshot_read_rejected'});
 const blocked=await user('readblocked'),blockBookmark=await bookmark(blocked);
 const blockSnap=await writer()(await input(blocked,blockBookmark));
 await suspendAccount(pool,blocked.userId);
 await assert.rejects(reader()(readInput(blocked,blockBookmark,blockSnap.snapshotId)),{message:'snapshot_read_rejected'});
}
async function main(){
 const a=await user('alice'),b=await user('bob'),race=await user('race');
 const ba=await bookmark(a),bb=await bookmark(b),br=await bookmark(race);
 const capture=writer();
 const inputs=await Promise.all(Array.from({length:4},()=>input(a,ba)));
 const results=await Promise.all(inputs.map(i=>capture(i)));
 assert.equal(results.filter(x=>x.status==='CREATED').length,1);
 assert.equal(results.filter(x=>x.status==='UNCHANGED').length,3);
 assert.equal(new Set(results.map(x=>x.snapshotId)).size,1);
 const [first]=await rows(ba);
 assert.equal(first.id,results[0].snapshotId);assert.equal(first.owner_id,a.userId);assert.equal(first.canonical_url,ba.url);
 assert.equal(first.raw_content_sha256,hash);assert.equal(first.article_text,'測試本文');assert.equal(first.title,'測試標題');
 assert.equal(first.retention_until.getTime(),expiry);
 const other=await capture(await input(b,bb));assert.equal(other.status,'CREATED');assert.notEqual(other.snapshotId,first.id);
 await assert.rejects(input(b,ba),{message:'capture_rejected'});
 await assert.rejects(capture(inputs[0]),{message:'web_capture_rejected'});
 const later=()=>({...policy(),retentionUntil:expiry+3600000});
 assert.equal((await writer({storage:later,transactionPolicy:async()=>later()})(await input(a,ba))).status,'UNCHANGED');
 assert.equal((await rows(ba))[0].retention_until.getTime(),expiry);
 const shorter=()=>({...policy(),retentionUntil:expiry-3600000});
 await assert.rejects(writer({transactionPolicy:async()=>shorter()})(await input(a,ba)),{message:'snapshot_write_rejected'});
 assert.equal((await rows(ba))[0].retention_until.getTime(),expiry);
 const denied=await bookmark(a,'/denied');
 await assert.rejects(writer({transactionPolicy:async()=>null})(await input(a,denied)),{message:'snapshot_write_rejected'});
 assert.equal((await rows(denied)).length,0);
 // Inject failure after the actual INSERT, before COMMIT; verify durable rollback.
 const failed=await bookmark(a,'/rollback');
 const db={connect:async()=>{
  const c=await pool.connect();let inserted=false;
  return {query:async(sql,params)=>{
   if(inserted&&sql.startsWith('SELECT b.id'))throw Error('fixture post-insert failure');
   const r=await c.query(sql,params);
   if(sql.startsWith('INSERT INTO content_snapshots')){assert.equal(r.rowCount,1);inserted=true;}
   return r;
  },release:destroy=>c.release(destroy)};
 }};
 await assert.rejects(writer({db})(await input(a,failed)),{message:'snapshot_write_rejected'});
 assert.equal((await rows(failed)).length,0);
 await revocationRace(race,br);
 await checkReader(a,b,ba,bb,first,other);
 await readRevocationRace(b,bb,other.snapshotId);
 // Expired rows are never revived. Set the original timestamp back in the disposable fixture.
 await pool.query("UPDATE content_snapshots SET captured_at=clock_timestamp()-interval '2 days',retention_until=clock_timestamp()-interval '1 day' WHERE id=$1",[first.id]);
 await assert.rejects(capture(await input(a,ba)),{message:'snapshot_write_rejected'});
 assert.equal((await rows(ba)).length,1);assert.ok((await rows(ba))[0].retention_until.getTime()<Date.now());
 assert.equal((await rows(bb))[0].id,other.snapshotId);
 await assert.rejects(reader()(readInput(a,ba,first.id)),{message:'snapshot_read_rejected'});
 console.log('SOURCE-03c1 PASS: private read ACL, explicit rights, expiry, deleted bookmark, suspension and locked session revocation.');
 console.log('SOURCE-03b3 PASS: real PostgreSQL writes, concurrent dedupe, private scope, expiry, policy rejection, post-insert rollback and locked session revocation.');
}
(async()=>{try{await main();}catch(e){console.error('SOURCE-03b3 FAIL:',e.name,e.message);process.exitCode=1;}finally{
 try{await pool.query('DELETE FROM bookmarks WHERE owner_id=ANY($1::uuid[])',[ids]);await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();
}})();
