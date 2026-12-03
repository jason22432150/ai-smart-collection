'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createCaptureGrantService,CaptureRejectedError,CaptureUnavailableError}=require('../apps/api/src/source-capture-grant.cjs');
const ids=Array.from({length:6},(_,i)=>'00000000-0000-4000-8000-'+String(i+10).padStart(12,'0'));
const [alice,bob,session,otherSession,bobSession,bookmark]=ids;
function fixture(){
 let t=Date.parse('2026-01-01T00:00:00Z'),url='https://article.example.org/path?private=fixture',live=true,down=false,dbDown=false;
 const proofs={a:[alice,session],b:[bob,bobSession],other:[alice,otherSession]};
 const calls=[];
 const pool={query:async(sql,args)=>{
  calls.push({sql,args});if(dbDown)throw Error('sensitive database details');
  assert.match(sql,/b\.owner_id=\$2/);assert.match(sql,/s\.id=\$3/);assert.match(sql,/admission_status='APPROVED'/);assert.match(sql,/s\.revoked_at IS NULL/);
  return live&&args[0]===bookmark&&args[1]===alice?{rowCount:1,rows:[{canonical_url:url,expires_at:new Date(t+600000)}]}:{rowCount:0,rows:[]};
 }};
 const accessTokens={verifyDetailed:async token=>{
  if(down)throw Error('sensitive verifier details');
  if(!Object.hasOwn(proofs,token))throw Object.assign(Error('secret'),{name:'InvalidAccessTokenError'});
  const [userId,sessionId]=proofs[token];return {userId,sessionId,expiresAt:Math.floor(t/1000)+900};
 }};
 const service=createCaptureGrantService({pool,accessTokens,now:()=>t});
 const input={accessToken:'a',bookmarkId:bookmark,operation:'INITIAL_CAPTURE',stage:'ARTICLE',approved:true};
 return {service,input,calls,advance:n=>t+=n,setUrl:v=>url=v,disable:()=>live=false,breakVerifier:()=>down=true,breakDb:()=>dbDown=true};
}
test('explicit approval, real actor, owned bookmark and eligible stage required',async()=>{
 const {service,input,calls}=fixture();
 for(const patch of [{approved:false},{approved:'true'},{accessToken:'bad'},{accessToken:'b',userId:alice},{bookmarkId:ids[0]},{stage:'COMMENTS'},{operation:'REANALYZE_SNAPSHOT'}])await assert.rejects(service.issue({...input,...patch}),CaptureRejectedError);
 const g=await service.issue({...input,userId:bob});
 assert.deepEqual(calls.at(-1).args,[bookmark,alice,session]);
 assert.match(g.grant,/^[A-Za-z0-9_-]{43}$/);
 assert.equal(Object.hasOwn(g,'url'),false);
});
test('grant exact owner, session, bookmark, operation and stage; one concurrent claim',async()=>{
 const {service,input}=fixture(),g=await service.issue(input),use={...input,grant:g.grant};
 for(const patch of [{accessToken:'b'},{accessToken:'other'},{bookmarkId:ids[0]},{operation:'REFRESH_SOURCE'},{stage:'METADATA'}])await assert.rejects(service.consume({...use,...patch}),CaptureRejectedError);
 const race=await Promise.allSettled([service.consume(use),service.consume(use)]);
 assert.equal(race.filter(x=>x.status==='fulfilled').length,1);
 const result=race.find(x=>x.status==='fulfilled').value;
 assert.equal(result.networkEnabled,false);assert.equal(result.route,'PUBLIC_WEB');assert.equal(result.userId,alice);
 assert.ok(!JSON.stringify(result).includes('fixture'));
 await assert.rejects(service.consume(use),CaptureRejectedError);
});
test('expiry, bookmark URL drift and disabled owner burn authority',async()=>{
 for(const change of [f=>f.advance(300001),f=>f.setUrl('https://other.example.org/'),f=>f.disable()]){
  const f=fixture(),g=await f.service.issue(f.input),use={...f.input,grant:g.grant};
  change(f);await assert.rejects(f.service.consume(use),CaptureRejectedError);
  await assert.rejects(f.service.consume(use),CaptureRejectedError);
 }
});
test('database and token verifier errors fail closed with fixed errors',async()=>{
 const f=fixture();f.breakVerifier();await assert.rejects(f.service.issue(f.input),{message:'capture_unavailable'});
 const b=fixture(),g=await b.service.issue(b.input);b.breakDb();
 await assert.rejects(b.service.consume({...b.input,grant:g.grant}),CaptureUnavailableError);
 await assert.rejects(b.service.consume({...b.input,grant:g.grant}),CaptureRejectedError);
});
test('bounded grants, expired entries and restart isolation',async()=>{
 const f=fixture(),first=await f.service.issue(f.input);
 for(let i=1;i<16;i++)await f.service.issue(f.input);
 await assert.rejects(f.service.issue(f.input),CaptureUnavailableError);
 const fresh=fixture();await assert.rejects(fresh.service.consume({...fresh.input,grant:first.grant}),CaptureRejectedError);
 f.advance(300001);await f.service.issue(f.input);
});
