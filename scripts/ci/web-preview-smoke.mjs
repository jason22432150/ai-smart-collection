import assert from 'node:assert/strict';
const base='http://127.0.0.1:3099';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
let root;
for(let i=0;i<40;i++){
 try{root=await fetch(base+'/',{signal:AbortSignal.timeout(1000)});break;}catch{await pause(1000);}
}
assert.ok(root,'Nuxt HTTP listener did not start');
const html=await root.text();
console.log('Root status:',root.status,'type:',root.headers.get('content-type'),'bytes:',html.length);
assert.equal(root.status,200);
assert.match(root.headers.get('content-type')??'',/text\/html/i);
assert.match(root.headers.get('cache-control')??'',/no-store/i);
assert.match(html,/\bid=["']__nuxt["']/i,'SPA mount missing');
const asset=[...html.matchAll(/(?:src|href)=["'](\/_nuxt\/[^"']+\.js(?:\?[^"']*)?)["']/g)].map(m=>m[1])[0];
assert.ok(asset,'Nuxt client JavaScript asset missing');
const js=await fetch(base+asset,{signal:AbortSignal.timeout(5000)});
console.log('Client asset:',asset,'status:',js.status,'type:',js.headers.get('content-type'));
assert.equal(js.status,200);assert.match(js.headers.get('content-type')??'',/javascript/i);assert.ok((await js.text()).length>0);
for(const [path,method] of [['session','GET'],['login','POST'],['logout','POST'],['invite-request','POST'],['invite-activate','POST'],['password-forgot','POST'],['password-reset','POST'],['google/begin','POST'],['google/callback','GET'],['google/finish','POST'],['bookmarks/list','POST'],['bookmarks/create','POST'],['security/devices','POST'],['security/revoke','POST'],['security/logout-all','POST'],['security/password-change','POST'],['security/unlink-google','POST'],['security/link-google/begin','POST'],['security/link-google/callback','GET'],['security/link-google/finish','POST'],['security/link-email/begin','POST'],['security/link-email/callback','GET'],['security/link-email/request','POST'],['security/link-email/activate','POST'],['security/unlink-email/begin','POST'],['security/unlink-email/callback','GET'],['security/unlink-email/finish','POST']]){
 const res=await fetch(base+'/api/web/'+path,{method,headers:{'X-Smart-Collection-Web':'1',...(method==='POST'?{'Content-Type':'application/json'}:{})},...(method==='POST'?{body:'{}'}:{}),signal:AbortSignal.timeout(5000)});
 const body=await res.text();
 console.log(path,'status:',res.status,'type:',res.headers.get('content-type'),'body:',body.slice(0,200));
 assert.equal(res.status,404,path+' must fail closed when disabled');
 assert.match(res.headers.get('cache-control')??'',/no-store/i);
 assert.equal(res.headers.get('set-cookie'),null);
 assert.deepEqual(JSON.parse(body),{error:'not_found'});
}
console.log('Nuxt SPA shell, client asset and all twenty-seven disabled preview endpoints verified.');
