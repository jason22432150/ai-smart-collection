import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drainPendingQueue } from '../apps/mobile/src/sync-queue.ts';
function storeOf(urls) {
  const rows=urls.map((url,i)=>({id:'local-'+i,originalUrl:url,state:'QUEUED',remoteId:null,error:null}));
  return {
    rows,
    async listQueued(){return rows.filter(r=>r.state==='QUEUED').map(({id,originalUrl})=>({id,originalUrl}));},
    async markSynced(id,remoteId){const r=rows.find(r=>r.id===id);r.state='SYNCED';r.remoteId=remoteId;r.error=null;},
    async markFailed(id,message){const r=rows.find(r=>r.id===id);r.error=message;},
  };
}
test('offline failure retains SQLite queued item; retry succeeds exactly once',async()=>{
 const store=storeOf(['https://example.com/a']);
 assert.deepEqual(await drainPendingQueue(store,async()=>{throw Error('offline');}),{done:0,failed:1});
 assert.equal(store.rows[0].state,'QUEUED');
 assert.match(store.rows[0].error,/offline/);
 assert.deepEqual(await drainPendingQueue(store,async()=> 'remote-id'),{done:1,failed:0});
 assert.equal(store.rows[0].state,'SYNCED');
 assert.equal(store.rows[0].remoteId,'remote-id');
 assert.equal(store.rows[0].error,null);
 assert.deepEqual(await drainPendingQueue(store,async()=>{throw Error('must not resend');}),{done:0,failed:0});
});
test('one failed bookmark does not block other queued URLs',async()=>{
 const store=storeOf(['https://example.com/a','https://example.com/b']);
 assert.deepEqual(await drainPendingQueue(store,async row=>{
  if(row.originalUrl.endsWith('/a'))throw Error('offline');return 'remote-b';
 }),{done:1,failed:1});
 assert.deepEqual(store.rows.map(r=>r.state),['QUEUED','SYNCED']);
});
test('SQLite commit error is not misdiagnosed as a network error',async()=>{
 const store=storeOf(['https://example.com/a']);
 let called=0;
 store.markSynced=async()=>{throw Error('SQLITE_FULL');};
 store.markFailed=async()=>{called++;};
 await assert.rejects(drainPendingQueue(store,async()=> 'remote-id'),/SQLITE_FULL/);
 assert.equal(called,0);
 assert.equal(store.rows[0].state,'QUEUED');
});
test('failure to record an error propagates without deleting queued URL',async()=>{
 const store=storeOf(['https://example.com/a']);
 store.markFailed=async()=>{throw Error('database locked');};
 await assert.rejects(drainPendingQueue(store,async()=>{throw Error('offline');}),/database locked/);
 assert.equal(store.rows[0].state,'QUEUED');
});
test('invalid remote ID never marks the local URL synced',async()=>{
 const store=storeOf(['https://example.com/a']);
 assert.deepEqual(await drainPendingQueue(store,async()=>''),{done:0,failed:1});
 assert.equal(store.rows[0].state,'QUEUED');
});
