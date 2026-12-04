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
const {createPrivateSnapshotReader,createPrivateSnapshotLister}=require(process.env.SOURCE_TEST_DIR+'/source-snapshot-reader.cjs');
const {pruneExpiredSnapshots,pruneRevokedSnapshots}=require(process.env.SOURCE_TEST_DIR+'/source-snapshot-retention.cjs');
const {createDatabaseSourceRights,createDatabaseAuthorizedSnapshots,createSourceRightsAdministration}=require(process.env.SOURCE_TEST_DIR+'/source-storage-rights.cjs');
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
const lister=(transactionReadPolicy=readPolicy)=>createPrivateSnapshotLister({pool,accessTokens:tokens,transactionReadPolicy});
async function checkLister(a,b,bb,other){
 assert.throws(()=>createPrivateSnapshotLister({pool,accessTokens:tokens}),{message:'invalid_snapshot_lister_configuration'});
 const history=await bookmark(a,'/versions'),empty=await bookmark(a,'/empty');
 const base={accessToken:a.accessToken,bookmarkId:history.id};
 assert.deepEqual((await lister()({...base,bookmarkId:empty.id})).data,[]);
 const versions=[];
 for(let i=0;i<7;i++){
  const r=await writer({content:Buffer.from('<article>version '+i+'</article>')})(await input(a,history));
  versions.push(r.snapshotId);
 }
 // Timestamp ties and differences below JS Date precision; use SQL order as oracle.
 const stamp=new Date(Date.now()-60000).toISOString();
 for(let i=0;i<versions.length;i++){
  await pool.query("UPDATE content_snapshots SET captured_at=$2::timestamptz+($3::int*interval '1 microsecond') WHERE id=$1",[versions[i],stamp,i%3]);
 }
 const ordered=(await pool.query('SELECT id FROM content_snapshots WHERE bookmark_id=$1 ORDER BY captured_at DESC,id DESC',[history.id])).rows.map(r=>r.id);
 const denied=new Set([ordered[1],ordered[4]]);
 const visible=ordered.filter(id=>!denied.has(id));
 const list=lister(async(c,p)=>{
  assert.equal(p.userId,a.userId);assert.equal(p.bookmarkId,history.id);
  assert.equal(Object.hasOwn(p,'articleText'),false);
  return denied.has(p.snapshotId)?{status:'READ_DENIED'}:readPolicy(c,p);
 });
 let after=null,seen=[],pages=0;
 do{
  const page=await list({...base,after,limit:2,ownerId:b.userId});
  assert.equal(page.bookmarkId,history.id);assert.equal(page.accessScope,'PRIVATE');
  assert.equal(page.sharingAuthorized,false);assert.equal(page.aiProcessingAuthorized,false);
  assert.equal(Object.isFrozen(page.data),true);
  for(const d of page.data){
   assert.equal(Object.isFrozen(d),true);
   for(const key of ['articleText','title','rawContentSha256','rightsReference','canonicalUrl','ownerId','cursorStamp'])assert.equal(Object.hasOwn(d,key),false);
  }
  seen.push(...page.data.map(d=>d.snapshotId));after=page.nextCursor;pages++;
  if(after!==null)assert.equal(after,page.data.at(-1).snapshotId);
  assert.ok(pages<=3);
 }while(after!==null);
 assert.deepEqual(seen,visible);assert.equal(pages,3);
 for(const i of [{...base,accessToken:b.accessToken},{...base,bookmarkId:bb.id},{...base,after:other.snapshotId},
  {...base,after:denied.values().next().value},{...base,after:randomUUID()},{...base,after:'bad'},
  {...base,limit:0},{...base,limit:51},{...base,limit:1.5},{...base,limit:'2'}]){
  await assert.rejects(list(i),{message:'snapshot_read_rejected'});
 }
 for(const p of [async()=>null,async()=>true,async()=>{throw Error('private provider error');},
  async(c,r)=>({...await readPolicy(c,r),expiresAt:Date.now()-1})]){
  await assert.rejects(lister(p)(base),{message:'snapshot_read_rejected'});
 }
 assert.deepEqual((await lister(async()=>({status:'READ_DENIED'}))(base)).data,[]);
 // Expired cursor must not expose its position; expired versions never appear.
 const expired=visible[0];
 await pool.query("UPDATE content_snapshots SET captured_at=clock_timestamp()-interval '2 days',retention_until=clock_timestamp()-interval '1 day' WHERE id=$1",[expired]);
 await assert.rejects(list({...base,after:expired}),{message:'snapshot_read_rejected'});
 assert.deepEqual((await list({...base,limit:50})).data.map(d=>d.snapshotId),visible.slice(1));
 // Budget exhaustion is fail-closed instead of exposing a denied row as a cursor.
 const large=await bookmark(a,'/scan-budget');
 await pool.query("INSERT INTO content_snapshots(owner_id,bookmark_id,canonical_url,operation,capture_method,parser_version,raw_content_sha256,captured_at,retention_until,rights_status,rights_basis,rights_reference,coverage,article_text) SELECT $1,$2,$3,'INITIAL_CAPTURE','PLAIN_TEXT',1,md5(g::text)||md5(g::text),clock_timestamp(),clock_timestamp()+interval '1 day','STORAGE_APPROVED','LICENSE_PERMITS_STORAGE','fixture-license:1','PARTIAL','fixture' FROM generate_series(1,101) g",[a.userId,large.id,large.url]);
 await assert.rejects(lister(async()=>({status:'READ_DENIED'}))({...base,bookmarkId:large.id}),{message:'snapshot_read_rejected'});
 console.log('SOURCE-03c2 PASS: exact timestamp keyset, rights-filtered pages, cursor ACL, expiry, minimal fields and bounded scan.');
}
async function checkRetention(a,b,ba,bb,first,other){
 const temp=await bookmark(a,'/purge'),foreign=await bookmark(b,'/purge');
 const created=[];
 for(let i=0;i<3;i++){
  const q=await pool.query("INSERT INTO content_snapshots(owner_id,bookmark_id,canonical_url,operation,capture_method,parser_version,raw_content_sha256,captured_at,retention_until,rights_status,rights_basis,rights_reference,coverage,article_text) VALUES($1,$2,$3,'INITIAL_CAPTURE','PLAIN_TEXT',1,$4,clock_timestamp()-interval '12 days',clock_timestamp()-($5::int*interval '1 day'),'STORAGE_APPROVED','LICENSE_PERMITS_STORAGE','fixture-license:1','PARTIAL','fixture') RETURNING id",
   [i===2?b.userId:a.userId,i===2?foreign.id:temp.id,i===2?foreign.url:temp.url,createHash('sha256').update('purge'+i).digest('hex'),11-i]);
  created.push(q.rows[0].id);
 }
 const [oldest,second,third]=created;
 const exists=async id=>(await pool.query('SELECT id FROM content_snapshots WHERE id=$1',[id])).rowCount===1;
 for(const batchSize of [0,-1,1001,1.5,'2',Infinity]){
  await assert.rejects(pruneExpiredSnapshots(pool,{batchSize}),{message:'invalid_snapshot_retention_configuration'});
 }
 const held=await pool.connect();
 try{
  await held.query('BEGIN');await held.query('SELECT pg_advisory_xact_lock(245819,306)');
  assert.deepEqual(await pruneExpiredSnapshots(pool),{outcome:'busy',deleted:0});
  assert.ok(await exists(oldest));assert.ok(await exists(second));
  await held.query('ROLLBACK');
  await held.query('BEGIN');
  await held.query('SELECT id FROM content_snapshots WHERE id=$1 FOR UPDATE',[oldest]);
  assert.deepEqual(await pruneExpiredSnapshots(pool,{batchSize:1}),{outcome:'completed',deleted:1});
  assert.ok(await exists(oldest));assert.equal(await exists(second),false);assert.ok(await exists(third));
 }finally{try{await held.query('ROLLBACK');}finally{held.release();}}
 // Fail after actual DELETE but before COMMIT; no durable deletion may occur.
 const db={connect:async()=>{
  const c=await pool.connect();let removed=false;
  return {query:async(sql,params)=>{
   if(sql==='COMMIT'&&removed)throw Error('fixture commit failure');
   const r=await c.query(sql,params);
   if(sql.startsWith('WITH candidate AS')){assert.equal(r.rowCount,1);removed=true;}
   return r;
  },release:destroy=>c.release(destroy)};
 }};
 await assert.rejects(pruneExpiredSnapshots(db,{batchSize:1}),{message:'snapshot_retention_unavailable'});
 assert.ok(await exists(oldest));
 const expired=(await pool.query('SELECT id FROM content_snapshots WHERE retention_until<=clock_timestamp()')).rows.map(r=>r.id);
 assert.ok(expired.includes(oldest));assert.ok(expired.includes(third));assert.ok(expired.includes(first.id));
 const purged=await pruneExpiredSnapshots(pool,{batchSize:1000});
 assert.equal(purged.outcome,'completed');assert.equal(purged.deleted,expired.length);
 for(const id of expired)assert.equal(await exists(id),false);
 assert.ok(await exists(other.snapshotId));
 for(const id of [temp.id,foreign.id,ba.id,bb.id])assert.equal((await pool.query('SELECT id FROM bookmarks WHERE id=$1',[id])).rowCount,1);
 assert.deepEqual(await pruneExpiredSnapshots(pool),{outcome:'completed',deleted:0});
 await assert.rejects(reader()(readInput(a,ba,first.id)),{message:'snapshot_read_rejected'});
 console.log('SOURCE-03d1 PASS: bounded expired purge, advisory exclusion, skipped row locks, rollback, cross-owner expiry and live row preservation.');
}
async function checkDatabaseRights(a,b){
 const sha=v=>createHash('sha256').update(v).digest('hex');
 const rights=createDatabaseSourceRights({pool});
 const make=(content=body,final=null)=>createDatabaseAuthorizedSnapshots({pool,accessTokens:tokens,grants,rightsPolicy:async()=>true,
  transport:async(u,{beforeRequest})=>{
   assert.equal(await beforeRequest(u),true);
   if(final!==null)assert.equal(await beforeRequest(final),true);
   return {finalUrl:final??u,body:content,contentType:'text/html'};
  }
 });
 const add=async(s,bm,{final=bm.url,content=body,expired=false,reference='db-license:1'}={})=>{
  await pool.query("INSERT INTO source_storage_rights(owner_id,canonical_url_sha256,raw_content_sha256,final_url_sha256,rights_basis,rights_reference,issued_at,valid_until) VALUES($1,$2,$3,$4,'LICENSE_PERMITS_STORAGE',$5,clock_timestamp()-interval '2 days',$6)",
    [s.userId,sha(bm.url),sha(content),sha(final),reference,new Date(expired?Date.now()-86400000:expiry)]);
 };
 const revoke=async(s,bm,db=pool)=>db.query('UPDATE source_storage_rights SET revoked_at=clock_timestamp() WHERE owner_id=$1 AND canonical_url_sha256=$2 AND raw_content_sha256=$3',[s.userId,sha(bm.url),hash]);
 const mine=await bookmark(a,'/db-rights'),theirs=await bookmark(b,'/db-rights');
 const svc=make();
 await assert.rejects(svc.capture(await input(a,mine)),{message:'snapshot_draft_rejected'});
 assert.equal((await rows(mine)).length,0);
 await add(a,mine);
 // No grant or right is inherited from the other owner.
 await assert.rejects(svc.capture(await input(b,theirs)),{message:'snapshot_draft_rejected'});
 assert.equal((await rows(theirs)).length,0);
 const r=await svc.capture(await input(a,mine));
 const own=readInput(a,mine,r.snapshotId),base={accessToken:a.accessToken,bookmarkId:mine.id};
 assert.equal(r.status,'CREATED');
 const saved=(await rows(mine))[0];
 assert.equal(saved.rights_reference,'db-license:1');assert.equal(saved.retention_until.getTime(),expiry);
 assert.equal(saved.final_url_sha256,sha(mine.url));
 assert.equal((await svc.read(own)).articleText,'測試本文');
 assert.deepEqual((await svc.list(base)).data.map(v=>v.snapshotId),[r.snapshotId]);
 await assert.rejects(svc.read(readInput(b,mine,r.snapshotId)),{message:'snapshot_read_rejected'});
 assert.equal((await svc.capture(await input(a,mine))).status,'UNCHANGED');
 await assert.rejects(make(Buffer.from('<article>changed</article>')).capture(await input(a,mine)),{message:'snapshot_draft_rejected'});
 await assert.rejects(make(body,mine.url+'/redirect').capture(await input(a,mine)),{message:'snapshot_draft_rejected'});
 const probe={userId:a.userId,canonicalUrl:mine.url,finalUrl:mine.url,finalUrlSha256:sha(mine.url),rawContentSha256:hash,capturedAt:new Date().toISOString(),rightsBasis:'LICENSE_PERMITS_STORAGE',rightsReference:'wrong'};
 const tx=await pool.connect();
 try{
  await tx.query('BEGIN');
  assert.equal(await rights.transactionRightsPolicy(tx,probe),null);
  assert.deepEqual(await rights.transactionReadPolicy(tx,{...probe,retentionUntil:new Date(expiry).toISOString()}),{status:'READ_DENIED'});
 }finally{try{await tx.query('ROLLBACK');}finally{tx.release();}}
 const expired=await bookmark(a,'/db-rights-expired');await add(a,expired,{expired:true});
 await assert.rejects(svc.capture(await input(a,expired)),{message:'snapshot_draft_rejected'});
 // Legacy fixture snapshots without matching durable rights must not be readable.
 const orphan=await bookmark(a,'/db-rights-orphan');
 const old=await writer()(await input(a,orphan));
 await assert.rejects(svc.read(readInput(a,orphan,old.snapshotId)),{message:'snapshot_read_rejected'});
 assert.deepEqual((await svc.list({accessToken:a.accessToken,bookmarkId:orphan.id})).data,[]);
 // Independent capture provenance must match the authoritative final URL.
 const redirect=await bookmark(a,'/provenance-redirect'),final=redirect.url+'/final';
 await add(a,redirect,{final});
 const redirected=await make(body,final).capture(await input(a,redirect));
 assert.equal((await rows(redirect))[0].final_url_sha256,sha(final));
 assert.equal((await svc.read(readInput(a,redirect,redirected.snapshotId))).snapshotId,redirected.snapshotId);
 assert.equal((await svc.list({accessToken:a.accessToken,bookmarkId:redirect.id})).data.length,1);
 await assert.rejects(svc.capture(await input(a,redirect)),{message:'snapshot_draft_rejected'});
 assert.equal((await make(body,final).capture(await input(a,redirect))).status,'UNCHANGED');
 const legacy=await bookmark(a,'/provenance-legacy');await add(a,legacy);
 const legacyRows=await pool.query("INSERT INTO content_snapshots(owner_id,bookmark_id,canonical_url,operation,capture_method,parser_version,raw_content_sha256,captured_at,retention_until,rights_status,rights_basis,rights_reference,coverage,article_text,final_url_sha256) VALUES($1,$2,$3,'INITIAL_CAPTURE','PLAIN_TEXT',1,$4,clock_timestamp(),$5,'STORAGE_APPROVED','LICENSE_PERMITS_STORAGE','db-license:1','PARTIAL','legacy',NULL),($1,$2,$3,'INITIAL_CAPTURE','PLAIN_TEXT',2,$4,clock_timestamp(),$5,'STORAGE_APPROVED','LICENSE_PERMITS_STORAGE','db-license:1','PARTIAL','wrong redirect',$6) RETURNING id,final_url_sha256",[a.userId,legacy.id,legacy.url,hash,new Date(expiry),sha(legacy.url+'/wrong')]);
 for(const row of legacyRows.rows){
  await assert.rejects(svc.read(readInput(a,legacy,row.id)),{message:'snapshot_read_rejected'});
  await assert.rejects(svc.list({accessToken:a.accessToken,bookmarkId:legacy.id,after:row.id}),{message:'snapshot_read_rejected'});
  await assert.rejects(pool.query('UPDATE content_snapshots SET final_url_sha256=$2 WHERE id=$1',[row.id,sha(legacy.url)]),{code:'23514'});
 }
 assert.deepEqual((await svc.list({accessToken:a.accessToken,bookmarkId:legacy.id})).data,[]);
 // An existing NULL provenance duplicate cannot be silently upgraded or reused.
 await assert.rejects(svc.capture(await input(a,legacy)),{message:'snapshot_write_rejected'});
 assert.equal((await rows(legacy)).length,2);
 assert.equal((await rows(legacy)).filter(x=>x.final_url_sha256===null).length,1);
 await assert.rejects(pool.query('UPDATE content_snapshots SET final_url_sha256=NULL WHERE id=$1',[redirected.snapshotId]),{code:'23514'});
 console.log('SOURCE-03d2c2 PASS: redirect digest binding, immutable provenance, legacy and mismatched digest denial, cursor isolation and duplicate rejection.');
 // Commit a rights revocation while a real reader waits on the rights row.
 const held=await pool.connect();let pending;
 try{
  await held.query('BEGIN');await revoke(a,mine,held);
  const pid=(await held.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  pending=svc.read(own).then(value=>({value}),error=>({error}));
  let observed=false;const end=Date.now()+1500;
  while(Date.now()<end){
   const q=await pool.query("SELECT pid FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid)) AND query LIKE 'SELECT rights_basis,rights_reference,valid_until,final_url_sha256 FROM source_storage_rights%FOR UPDATE'",[pid]);
   if(q.rowCount){observed=true;break;}await new Promise(r=>setTimeout(r,20));
  }
  assert.ok(observed,'rights lock waiter not observed');await held.query('COMMIT');
  assert.equal((await pending).error?.message,'snapshot_read_rejected');
 }finally{try{await held.query('ROLLBACK');}finally{held.release();}if(pending)await pending;}
 assert.deepEqual((await svc.list(base)).data,[]);
 await assert.rejects(svc.capture(await input(a,mine)),{message:'snapshot_draft_rejected'});
 // No revocation deletion yet: the row exists but is not readable.
 assert.equal((await rows(mine)).length,1);
 await pool.query('DELETE FROM bookmarks WHERE id=$1 AND owner_id=$2',[mine.id,a.userId]);
 const recreated=await bookmark(a,'/db-rights');
 await assert.rejects(svc.capture(await input(a,recreated)),{message:'snapshot_draft_rejected'});
 await add(b,theirs);
 const independent=await svc.capture(await input(b,theirs));
 assert.equal((await svc.read(readInput(b,theirs,independent.snapshotId))).snapshotId,independent.snapshotId);
 console.log('SOURCE-03d2b PASS: durable rights capture/read/list, unknown and expired denial, final URL/content/reference binding, real rights lock revocation and owner isolation.');
}
async function checkRightsAdministration(a,b){
 const sha=v=>createHash('sha256').update(v).digest('hex');
 const err={message:'storage_rights_mutation_rejected'};
 const auth=async p=>Object.isFrozen(p)&&['APPROVE','REVOKE'].includes(p.action);
 const admin=createSourceRightsAdministration({pool,authorizeMutation:auth});
 const svc=createDatabaseAuthorizedSnapshots({pool,accessTokens:tokens,grants,rightsPolicy:async()=>true,
  transport:async(u,{beforeRequest})=>{
   assert.equal(await beforeRequest(u),true);return {finalUrl:u,body,contentType:'text/html'};
  }
 });
 const mine=await bookmark(a,'/admin-rights'),other=await bookmark(b,'/admin-rights');
 const grant=(s,bm)=>({userId:s.userId,canonicalUrl:bm.url,finalUrl:bm.url,rawContentSha256:hash,
  rightsBasis:'LICENSE_PERMITS_STORAGE',rightsReference:'admin-fixture:1',validUntil:expiry});
 const p=grant(a,mine),q=grant(b,other);
 const denied=createSourceRightsAdministration({pool,authorizeMutation:async()=>false});
 await assert.rejects(denied.approve({...p,approved:true}),err);
 await assert.rejects(denied.revoke({...p,approved:true}),err);
 await assert.rejects(admin.revoke(p),err);
 await assert.rejects(admin.approve({...p,finalUrl:'https://other.example.org/'}),err);
 await assert.rejects(admin.approve({...p,rightsReference:'https://example.org/secret'}),err);
 const record=async x=>(await pool.query('SELECT revoked_at,valid_until FROM source_storage_rights WHERE owner_id=$1 AND canonical_url_sha256=$2 AND raw_content_sha256=$3',[x.userId,sha(x.canonicalUrl),x.rawContentSha256])).rows[0];
 assert.equal(await record(p),undefined);
 const approvals=await Promise.all([admin.approve(p),admin.approve(p)]);
 assert.deepEqual(approvals.map(x=>x.outcome).sort(),['APPROVED','UNCHANGED']);
 await assert.rejects(admin.approve({...p,validUntil:expiry+1000}),err);
 await assert.rejects(admin.approve({...p,rightsReference:'admin-fixture:2'}),err);
 assert.deepEqual(await admin.approve(q),{outcome:'APPROVED'});
 const first=await svc.capture(await input(a,mine)),second=await svc.capture(await input(b,other));
 assert.equal((await svc.read(readInput(a,mine,first.snapshotId))).snapshotId,first.snapshotId);
 // A second parser version with the same source identity must also be removed.
 await pool.query("INSERT INTO content_snapshots(owner_id,bookmark_id,canonical_url,operation,capture_method,parser_version,raw_content_sha256,captured_at,retention_until,rights_status,rights_basis,rights_reference,coverage,article_text) SELECT owner_id,bookmark_id,canonical_url,operation,capture_method,2,raw_content_sha256,captured_at,retention_until,rights_status,rights_basis,rights_reference,coverage,article_text FROM content_snapshots WHERE id=$1",[first.snapshotId]);
 const broken={connect:async()=>{
  const c=await pool.connect();let deleted=false;
  return {query:async(sql,params)=>{
   if(sql==='COMMIT'&&deleted)throw Error('fixture before commit');
   const r=await c.query(sql,params);
   if(sql.startsWith('UPDATE source_storage_rights SET revoked_at')){assert.equal(r.rowCount,1);deleted=true;}
   return r;
  },release:destroy=>c.release(destroy)};
 }};
 await assert.rejects(createSourceRightsAdministration({pool:broken,authorizeMutation:auth}).revoke(p),err);
 assert.equal((await record(p)).revoked_at,null);assert.equal((await rows(mine)).length,2);
 assert.deepEqual(await admin.revoke(p),{outcome:'REVOKED',cleanupRequired:true});
 const revoked=(await record(p)).revoked_at.getTime();
 assert.deepEqual(await admin.revoke(p),{outcome:'ALREADY_REVOKED',cleanupRequired:true});
 assert.equal((await record(p)).revoked_at.getTime(),revoked);
 assert.equal((await rows(mine)).length,2);assert.equal((await rows(other)).length,1);
 // Read/list must deny even while the revoked snapshots remain physically present.
 await assert.rejects(svc.read(readInput(a,mine,first.snapshotId)),{message:'snapshot_read_rejected'});
 assert.deepEqual((await svc.list({accessToken:a.accessToken,bookmarkId:mine.id})).data,[]);
 const held=await pool.connect();
 try{
  await held.query('BEGIN');await held.query('SELECT pg_advisory_xact_lock(245819,306)');
  assert.deepEqual(await pruneRevokedSnapshots(pool),{outcome:'busy',deleted:0});
  await held.query('ROLLBACK');await held.query('BEGIN');
  await held.query('SELECT id FROM content_snapshots WHERE id=$1 FOR UPDATE',[first.snapshotId]);
  assert.deepEqual(await pruneRevokedSnapshots(pool,{batchSize:1}),{outcome:'completed',deleted:1});
  assert.equal((await rows(mine)).length,1);
  assert.equal((await rows(mine))[0].id,first.snapshotId);
  assert.deepEqual(await pruneRevokedSnapshots(pool,{batchSize:1}),{outcome:'completed',deleted:0});
 }finally{try{await held.query('ROLLBACK');}finally{held.release();}}
 // Force rollback after an actual revoked-row DELETE. The tombstone survives.
 const failedPurge={connect:async()=>{
  const c=await pool.connect();let deleted=false;
  return {query:async(sql,params)=>{
   if(sql==='COMMIT'&&deleted)throw Error('fixture before commit');
   const r=await c.query(sql,params);
   if(sql.startsWith('WITH candidate AS')){assert.equal(r.rowCount,1);deleted=true;}
   return r;
  },release:destroy=>c.release(destroy)};
 }};
 await assert.rejects(pruneRevokedSnapshots(failedPurge,{batchSize:1}),{message:'snapshot_retention_unavailable'});
 assert.equal((await rows(mine)).length,1);
 assert.equal((await record(p)).revoked_at.getTime(),revoked);
 assert.deepEqual(await pruneRevokedSnapshots(pool,{batchSize:1}),{outcome:'completed',deleted:1});
 assert.equal((await rows(mine)).length,0);assert.equal((await rows(other)).length,1);
 assert.deepEqual(await pruneRevokedSnapshots(pool),{outcome:'completed',deleted:0});
 await assert.rejects(admin.approve(p),err);
 await assert.rejects(svc.read(readInput(a,mine,first.snapshotId)),{message:'snapshot_read_rejected'});
 await assert.rejects(svc.capture(await input(a,mine)),{message:'snapshot_draft_rejected'});
 assert.equal((await svc.read(readInput(b,other,second.snapshotId))).snapshotId,second.snapshotId);
 // Writer has passed preflight, but revocation commits before the write begins.
 const race=await bookmark(a,'/admin-race'),rp=grant(a,race);
 await admin.approve(rp);
 const rights=createDatabaseSourceRights({pool});
 let signal,release;const ready=new Promise(r=>signal=r),gate=new Promise(r=>release=r);
 const delayed=writer({storage:async x=>{const result=await rights.snapshotPolicy(x);signal();await gate;return result;},transactionPolicy:rights.transactionRightsPolicy});
 const pending=delayed(await input(a,race)).then(value=>({value}),error=>({error}));
 try{
  await Promise.race([ready,pending.then(()=>{throw Error('preflight failed before gate');})]);
  assert.deepEqual(await admin.revoke(rp),{outcome:'REVOKED',cleanupRequired:true});
 }finally{release();await pending;}
 assert.equal((await pending).error?.message,'snapshot_write_rejected');
 assert.equal((await rows(race)).length,0);
 // Writer holds the transaction after INSERT. Revocation waits for its account
 // lock, then commits revocation. Maintenance later deletes the committed row.
 const race2=await bookmark(a,'/admin-race2'),rp2=grant(a,race2);
 await admin.approve(rp2);
 let signal2,release2;const ready2=new Promise(r=>signal2=r),gate2=new Promise(r=>release2=r);
 const heldPool={connect:async()=>{
  const c=await pool.connect();
  return {query:async(sql,params)=>{
   const r=await c.query(sql,params);
   if(sql.startsWith('INSERT INTO content_snapshots')){signal2((await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);await gate2;}
   return r;
  },release:destroy=>c.release(destroy)};
 }};
 const pendingWrite=writer({db:heldPool,storage:rights.snapshotPolicy,transactionPolicy:rights.transactionRightsPolicy})(await input(a,race2)).then(value=>({value}),error=>({error}));
 let pendingRevoke;
 try{
  const pid=await Promise.race([ready2,pendingWrite.then(()=>{throw Error('write failed before gate');})]);
  pendingRevoke=admin.revoke(rp2).then(value=>({value}),error=>({error}));
  let observed=false;const end=Date.now()+1500;
  while(Date.now()<end){
   const r=await pool.query("SELECT pid FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid)) AND query='SELECT id FROM auth_users WHERE id=$1 FOR UPDATE'",[pid]);
   if(r.rowCount){observed=true;break;}await new Promise(r=>setTimeout(r,20));
  }
  assert.ok(observed,'revocation did not wait on account lock');
 }finally{release2();await pendingWrite;if(pendingRevoke)await pendingRevoke;}
 assert.equal((await pendingWrite).value?.status,'CREATED');
 assert.deepEqual((await pendingRevoke).value,{outcome:'REVOKED',cleanupRequired:true});
 assert.equal((await rows(race2)).length,1);
 await assert.rejects(svc.read(readInput(a,race2,(await pendingWrite).value.snapshotId)),{message:'snapshot_read_rejected'});
 assert.deepEqual(await pruneRevokedSnapshots(pool,{batchSize:1}),{outcome:'completed',deleted:1});
 assert.equal((await rows(race2)).length,0);
 await assert.rejects(svc.capture(await input(a,race2)),{message:'snapshot_draft_rejected'});
 console.log('SOURCE-03d3a PASS: durable revoke before cleanup, bounded revoked purge, lock skip, rollback, owner isolation and both write/revoke orderings.');
}
async function checkRestoreQuarantine(a){
 // This intentionally permanently closes the guard in the disposable CI DB.
 // It must run after all normal database-backed policy tests.
 const bm=await bookmark(a,'/restore-guard'),fresh=await bookmark(a,'/restore-new');
 const admin=createSourceRightsAdministration({pool,authorizeMutation:async()=>true});
 const p={userId:a.userId,canonicalUrl:bm.url,finalUrl:bm.url,rawContentSha256:hash,
  rightsBasis:'LICENSE_PERMITS_STORAGE',rightsReference:'restore-fixture:1',validUntil:expiry};
 await admin.approve(p);
 const svc=createDatabaseAuthorizedSnapshots({pool,accessTokens:tokens,grants,rightsPolicy:async()=>true,
  transport:async(u,{beforeRequest})=>{
   assert.equal(await beforeRequest(u),true);return {finalUrl:u,body,contentType:'text/html'};
  }
 });
 const r=await svc.capture(await input(a,bm)),own=readInput(a,bm,r.snapshotId);
 const base={accessToken:a.accessToken,bookmarkId:bm.id};
 assert.equal((await svc.read(own)).snapshotId,r.snapshotId);
 assert.equal((await svc.list(base)).data.length,1);
 const rights=createDatabaseSourceRights({pool});
 const probe={...p,capturedAt:new Date().toISOString()};
 assert.equal((await rights.snapshotPolicy(probe)).status,'STORAGE_APPROVED');
 // The writer has already passed preflight. Quarantine must still defeat its
 // transactional policy, including a deduplicated existing row.
 let notify,release;const ready=new Promise(r=>notify=r),gate=new Promise(r=>release=r);
 const delayed=writer({storage:async x=>{const result=await rights.snapshotPolicy(x);notify();await gate;return result;},transactionPolicy:rights.transactionRightsPolicy});
 const pending=delayed(await input(a,bm)).then(value=>({value}),error=>({error}));
 try{
  await Promise.race([ready,pending.then(()=>{throw Error('preflight failed before gate');})]);
  await pool.query('UPDATE source_storage_restore_guard SET quarantined_at=clock_timestamp() WHERE singleton=true AND quarantined_at IS NULL');
 }finally{release();await pending;}
 assert.equal((await pending).error?.message,'snapshot_write_rejected');
 const guard=(await pool.query('SELECT quarantined_at FROM source_storage_restore_guard WHERE singleton=true')).rows[0];
 assert.ok(guard.quarantined_at instanceof Date);
 // A restored active rights record and its content may physically exist, but
 // the database-backed service denies reading and writing it.
 assert.equal((await rows(bm)).length,1);
 assert.equal((await pool.query('SELECT revoked_at FROM source_storage_rights WHERE owner_id=$1 AND canonical_url_sha256=$2 AND raw_content_sha256=$3',[a.userId,createHash('sha256').update(bm.url).digest('hex'),hash])).rows[0].revoked_at,null);
 await assert.rejects(svc.read(own),{message:'snapshot_read_rejected'});
 assert.deepEqual((await svc.list(base)).data,[]);
 await assert.rejects(svc.list({...base,after:r.snapshotId}),{message:'snapshot_read_rejected'});
 await assert.rejects(svc.capture(await input(a,bm)),{message:'snapshot_draft_rejected'});
 await assert.rejects(admin.approve(p),{message:'storage_rights_mutation_rejected'});
 await assert.rejects(admin.approve({...p,canonicalUrl:fresh.url,finalUrl:fresh.url}),{message:'storage_rights_mutation_rejected'});
 await assert.rejects(pool.query('UPDATE source_storage_restore_guard SET quarantined_at=NULL'),{code:'23514'});
 await assert.rejects(pool.query('DELETE FROM source_storage_restore_guard'),{code:'23514'});
 await assert.rejects(pool.query("UPDATE source_storage_restore_guard SET quarantined_at=quarantined_at-interval '1 second'"),{code:'23514'});
 await pool.query('INSERT INTO source_storage_restore_guard(singleton) VALUES(true) ON CONFLICT DO NOTHING');
 assert.equal((await pool.query('SELECT quarantined_at FROM source_storage_restore_guard')).rows[0].quarantined_at.getTime(),guard.quarantined_at.getTime());
 // Revocation remains allowed, even though issuance is fenced.
 assert.deepEqual(await admin.revoke(p),{outcome:'REVOKED',cleanupRequired:true});
 assert.deepEqual(await pruneRevokedSnapshots(pool,{batchSize:1}),{outcome:'completed',deleted:1});
 assert.equal((await rows(bm)).length,0);
 console.log('SOURCE-03e1 PASS: durable quarantine, stale preflight denied, restored rights and snapshots blocked, irreversible guard and revocation still available.');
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
 await checkLister(a,b,bb,other);
 await checkDatabaseRights(a,b);
 await checkRightsAdministration(a,b);
 await readRevocationRace(b,bb,other.snapshotId);
 await assert.rejects(lister()({accessToken:b.accessToken,bookmarkId:bb.id}),{message:'snapshot_read_rejected'});
 // Expired rows are never revived. Set the original timestamp back in the disposable fixture.
 await pool.query("UPDATE content_snapshots SET captured_at=clock_timestamp()-interval '2 days',retention_until=clock_timestamp()-interval '1 day' WHERE id=$1",[first.id]);
 await assert.rejects(capture(await input(a,ba)),{message:'snapshot_write_rejected'});
 assert.equal((await rows(ba)).length,1);assert.ok((await rows(ba))[0].retention_until.getTime()<Date.now());
 assert.equal((await rows(bb))[0].id,other.snapshotId);
 await assert.rejects(reader()(readInput(a,ba,first.id)),{message:'snapshot_read_rejected'});
 await checkRetention(a,b,ba,bb,first,other);
 await checkRestoreQuarantine(a);
 console.log('SOURCE-03c1 PASS: private read ACL, explicit rights, expiry, deleted bookmark, suspension and locked session revocation.');
 console.log('SOURCE-03b3 PASS: real PostgreSQL writes, concurrent dedupe, private scope, expiry, policy rejection, post-insert rollback and locked session revocation.');
}
(async()=>{try{await main();}catch(e){console.error('SOURCE-03b3 FAIL:',e.name,e.message);process.exitCode=1;}finally{
 try{await pool.query('DELETE FROM bookmarks WHERE owner_id=ANY($1::uuid[])',[ids]);await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();
}})();
