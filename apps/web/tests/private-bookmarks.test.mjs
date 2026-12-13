import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {randomUUID} from 'node:crypto';
import {createWebHttpAdapter} from '../server/lib/web-http-adapter.mjs';
import {newHandle} from '../server/lib/web-auth-policy.mjs';

const origin='https://collection.example.test';
const env={NODE_ENV:'production',WEB_AUTH_MODE:'private',PRIVATE_WEB_ORIGIN:origin,WEB_PRIVATE_GOOGLE:'false'};
function request(body,extra=[],chunked=false){
 const bytes=Buffer.from(JSON.stringify(body)??'');
 const req=Readable.from([bytes.subarray(0,4000),bytes.subarray(4000)]);
 req.method=body===undefined?'GET':'POST';
 req.socket={remoteAddress:'172.30.239.2'};
 req.rawHeaders=['Origin',origin,'X-Collection-Client-IP','192.0.2.1','X-Smart-Collection-Web','1','Content-Type','application/json',
  ...(chunked?['Transfer-Encoding','chunked']:['Content-Length',String(bytes.length)]),...extra];
 return req;
}

test('private Web login, session, Unicode save and list preserve original fragment separately from canonical URL',async()=>{
 const userId=randomUUID(),now=Date.now();
 const pair={userId,sessionId:randomUUID(),refreshFamilyId:randomUUID(),accessToken:'eyJ.fixture.'+newHandle(),refreshToken:newHandle(),
  expiresAt:new Date(now+86400000),accessExpiresAt:new Date(now+900000),confirmBy:new Date(now+300000)};
 const url='https://example.test/'+'文'.repeat(1200)+'?utm_source=share#section';
 const input={url,intent:'讀'.repeat(500),clientRequestId:newHandle()};
 const row={id:randomUUID(),originalUrl:url,canonicalUrl:new URL(url.split('?')[0]).href,intent:input.intent,status:'UNREAD',createdAt:new Date()};
 const json=(data,status=200)=>Response.json(data,{status});
 const dispatch=createWebHttpAdapter({env,privateHttp:async(address,options)=>{
  const endpoint=new URL(address);
  assert.equal(endpoint.origin,'http://172.30.239.3:3000');
  assert.equal(options.headers.get('X-Collection-Client-IP'),'192.0.2.1');
  if(endpoint.pathname==='/api/v1/auth/login')return json(pair);
  assert.equal(options.headers.get('authorization'),'Bearer '+pair.accessToken);
  if(endpoint.pathname==='/api/v1/me')return json({data:{userId,username:'fixture',email:null,providers:['EMAIL']}});
  assert.equal(endpoint.pathname,'/api/v1/bookmarks');
  if(options.method==='GET')return json({data:[row],nextCursor:null});
  assert.deepEqual(JSON.parse(options.body),input);
  return json({data:row,alreadySaved:false},201);
 }});
 const login=await dispatch(request({email:'a@example.test',password:'fixture password'}),'login');
 assert.equal(login.status,200);
 const cookie=['Cookie',login.headers['Set-Cookie'].split(';')[0]];
 const session=await dispatch(request(undefined,cookie),'session');
 assert.equal(session.status,200);
 const headers=[...cookie,'X-CSRF-Token',session.body.csrfToken];
 assert.ok(Buffer.byteLength(JSON.stringify(input))>4096);
 assert.equal((await dispatch(request(input,headers),'createBookmark')).status,200);
 const list=await dispatch(request({after:null},headers),'listBookmarks');
 assert.equal(list.status,200);
 assert.equal(list.body.data[0].originalUrl,url);
 assert.equal(list.body.data[0].canonicalUrl,row.canonicalUrl);
});

test('bookmark byte allowance applies only to creates and stays bounded for streamed bodies',async()=>{
 const ok=()=>({status:200});
 const dispatch=createWebHttpAdapter({env,makeService:()=>({login:ok,listBookmarks:ok,createBookmark:ok})});
 for(const chunked of [false,true]){
  const send=(action,size)=>dispatch(request({value:'x'.repeat(size)},[],chunked),action);
  for(const action of ['login','listBookmarks'])assert.equal((await send(action,4096)).status,400);
  assert.equal((await send('createBookmark',8192)).status,200);
  assert.equal((await send('createBookmark',16384)).status,400);
 }
});
