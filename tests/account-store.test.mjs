import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {accountScope,createAccountStore} from '../apps/mobile/src/account-store.ts';
import {normalizeSharedUrl} from '../apps/mobile/src/share-utils.ts';
const origin='https://example.test',otherOrigin='https://other.example.test';
const owner=randomUUID(),other=randomUUID();
const id=async()=>randomBytes(32).toString('base64url');
function adapter(db){return {execAsync:async sql=>{db.exec(sql);},runAsync:async(sql,...args)=>{const r=db.prepare(sql).run(...args);return {changes:Number(r.changes)};},getAllAsync:async(sql,...args)=>db.prepare(sql).all(...args)};}
const store=(db,o=origin,u=owner,makeId=id)=>createAccountStore(adapter(db),accountScope(o,u),normalizeSharedUrl,makeId);
test('account scope is HTTPS origin plus UUID; Demo identity is not allowed',()=>{
 assert.deepEqual(accountScope('https://EXAMPLE.test/',owner.toUpperCase()),{origin,userId:owner});
 for(const url of ['http://example.test','https://user:pass@example.test','https://example.test/path','https://example.test/?x=1','https://example.test/#x'])assert.throws(()=>accountScope(url,owner),/invalid_account_scope/);
 for(const u of ['','../other','00000000-0000-4000-8000-000000000001'])assert.throws(()=>accountScope(origin,u),/invalid_account_scope/);
});
test('same URL and even same request ID are isolated by account AND server; updates never cross scopes',async()=>{
 const db=new DatabaseSync(':memory:');
 try{
  const shared=await id(),fixed=async()=>shared,a=store(db,origin,owner,fixed),b=store(db,origin,other,fixed),c=store(db,otherOrigin,owner,fixed);
  await a.queue('https://example.org/a?utm_source=test');await a.queue('https://example.org/a');
  assert.equal((await a.list()).length,1);assert.equal((await b.list()).length,0);assert.equal((await c.list()).length,0);
  await assert.rejects(b.markSynced(shared,randomUUID()),/account_outbox_row_not_queued/);
  await b.queue('https://example.org/a');await c.queue('https://example.org/a');
  assert.equal((await a.listQueued())[0].id,shared);assert.equal((await b.listQueued())[0].id,shared);
  await a.markFailed(shared,'NETWORK');assert.equal((await a.list())[0].errorMessage,'NETWORK');assert.equal((await b.list())[0].errorMessage,null);
  const remote=randomUUID();await a.markSynced(shared,remote);
  assert.equal((await a.list())[0].remoteId,remote);assert.equal((await a.list())[0].errorMessage,null);
  assert.equal((await a.listQueued()).length,0);
  assert.equal((await b.listQueued()).length,1);assert.equal((await c.listQueued()).length,1);
  await assert.rejects(a.markFailed(shared,'NETWORK'),/account_outbox_row_not_queued/);
  await assert.rejects(b.markFailed(shared,'raw credential or URL'),/invalid_queue_error/);
  await assert.rejects(c.markSynced(shared,'not-a-uuid'),/invalid_remote_id/);
 }finally{db.close();}
});
test('real SQLite file reopen retains offline outbox, while existing Demo rows stay untouched',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'collection-scope-'));let db;
 try{
  const path=join(dir,'accounts.sqlite');db=new DatabaseSync(path);
  db.exec("CREATE TABLE pending_bookmarks(id TEXT PRIMARY KEY,original_url TEXT);INSERT INTO pending_bookmarks VALUES('demo','https://example.org/demo')");
  const a=store(db);await a.queue('https://example.org/private');const row=(await a.list())[0];await a.markFailed(row.id,'NETWORK');
  db.close();db=new DatabaseSync(path);
  const reopened=store(db);assert.equal((await reopened.list())[0].id,row.id);assert.equal((await reopened.list())[0].errorMessage,'NETWORK');
  assert.equal((await store(db,origin,other).list()).length,0);
  assert.equal(db.prepare('SELECT original_url FROM pending_bookmarks').get().original_url,'https://example.org/demo');
  await assert.rejects(reopened.queue('file:///secret'),/HTTP/);
  assert.equal((await reopened.list()).length,1);
 }finally{try{db?.close();}finally{rmSync(dir,{recursive:true,force:true});}}
});
test('a colliding generated request ID for a different URL is not silently dropped',async()=>{
 const db=new DatabaseSync(':memory:');
 try{const same=await id(),a=store(db,origin,owner,async()=>same);await a.queue('https://example.org/one');await assert.rejects(a.queue('https://example.org/two'));assert.equal((await a.list()).length,1);}
 finally{db.close();}
});

test('remote imports preserve queued request, deduplicate and isolate every scope',async()=>{
 const db=new DatabaseSync(':memory:');
 try{
  const a=store(db),b=store(db,origin,other),c=store(db,otherOrigin,owner);
  await a.queue('https://example.org/local?utm_source=phone');
  const before=(await a.list())[0];await a.markFailed(before.id,'NETWORK');
  const local={id:randomUUID(),canonicalUrl:'https://example.org/local',originalUrl:'https://example.org/local',createdAt:'2026-01-01T00:00:00.000Z'};
  const remote={...local,id:randomUUID(),originalUrl:'https://example.org/remote',canonicalUrl:'https://example.org/remote'};
  assert.deepEqual(await a.importRemote([local,remote]),{inserted:1,retained:1});
  assert.deepEqual(await a.importRemote([local,remote]),{inserted:0,retained:2});
  const list=await a.list(),queued=list.find(r=>r.id===before.id);
  assert.deepEqual(queued,{...before,errorMessage:'NETWORK'});
  assert.equal(list.find(r=>r.canonicalUrl===remote.canonicalUrl).remoteId,remote.id);
  assert.equal((await a.listQueued()).length,1);
  assert.equal((await b.list()).length,0);assert.equal((await c.list()).length,0);
  await assert.rejects(a.importRemote([{...remote,id:randomUUID(),canonicalUrl:'https://wrong.test/'}]),/invalid_remote_batch/);
  await assert.rejects(a.importRemote([local,{...remote,id:local.id}]),/invalid_remote_batch/);
  assert.equal((await a.list()).length,2);
 }finally{db.close();}
});
