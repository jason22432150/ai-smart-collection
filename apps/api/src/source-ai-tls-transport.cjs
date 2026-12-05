'use strict';
// Operator-configured transport only; no caller-supplied destination or proxy.
const https=require('node:https');
const {isIP}=require('node:net');
const {X509Certificate,createPrivateKey}=require('node:crypto');
const MAX_REQUEST=512*1024,MAX_RESPONSE=65536;
const bad=()=>Error('source_ai_tls_transport_failed');
function privateV4(ip){
 if(isIP(ip)!==4)return false;
 const [a,b]=ip.split('.').map(Number);
 return a===10||(a===172&&b>=16&&b<=31)||(a===192&&b===168);
}
function createSourceAiTlsTransport({address,port,serverName,ca,cert,key,model}={}){
 if(!privateV4(address)||!Number.isInteger(port)||port<1||port>65535||
 typeof serverName!=='string'||serverName.length>253||!serverName.split('.').every(p=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p))||isIP(serverName)||
 typeof model!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(model)||
 [ca,cert,key].some(v=>typeof v!=='string'||v.length===0||v.length>32768))throw bad();
 try{
  const root=new X509Certificate(ca),client=new X509Certificate(cert);
  const now=Date.now();
  if(!root.ca||client.ca||!client.checkPrivateKey(createPrivateKey(key))||!client.checkIssued(root)||!client.verify(root.publicKey)||
   [root,client].some(c=>!(Date.parse(c.validFrom)<=now&&now<Date.parse(c.validTo))))throw bad();
 }catch{throw bad();}
 // This adapter accepts only the existing provider's fixed local URL shape.
 return async function transport(url,opts={}){
  let u;try{u=new URL(url);}catch{throw bad();}
  const get=u.pathname==='/v1/models'&&opts.method==='GET';
  const post=u.pathname==='/v1/chat/completions'&&opts.method==='POST';
  if(u.protocol!=='http:'||u.hostname!=='127.0.0.1'||!u.port||u.username||u.password||u.search||u.hash||(!get&&!post)||opts.redirect!=='error'||opts.credentials!=='omit'||!opts.signal||opts.signal.aborted)throw bad();
  let body;
  if(get){if(opts.body!==undefined)throw bad();}
  else{
   if(typeof opts.body!=='string'||Buffer.byteLength(opts.body)>MAX_REQUEST)throw bad();
   let v;try{v=JSON.parse(opts.body);}catch{throw bad();}
   const fields=['model','messages','stream','temperature','max_tokens','response_format'];
   if(!v||Object.keys(v).length!==fields.length||!fields.every(k=>Object.hasOwn(v,k))||v.model!==model||v.stream!==false||v.temperature!==0||v.max_tokens!==2048||v.response_format?.type!=='json_object'||Object.keys(v.response_format).length!==1||
   !Array.isArray(v.messages)||v.messages.length!==2||v.messages.some((m,i)=>!m||Object.keys(m).length!==2||m.role!==(i?'user':'system')||typeof m.content!=='string'))throw bad();
   body=Buffer.from(opts.body);
  }
  const signal=AbortSignal.any([opts.signal,AbortSignal.timeout(get?3000:30000)]);
  return new Promise((resolve,reject)=>{
   let done=false;
   const fail=()=>{if(!done){done=true;reject(bad());}};
   const headers={Accept:'application/json','Accept-Encoding':'identity'};
   if(post){headers['Content-Type']='application/json';headers['Content-Length']=body.length;}
   let req;
   try{
    req=https.request({hostname:address,port,servername:serverName,path:u.pathname,method:opts.method,headers,
     ca,cert,key,rejectUnauthorized:true,minVersion:'TLSv1.2',agent:false,signal},res=>{
      const length=res.headers['content-length'];
      if(res.statusCode!==200||!/^application\/json(?:\s*;|$)/i.test(res.headers['content-type']??'')||
       (res.headers['content-encoding']&&res.headers['content-encoding']!=='identity')||
       (length!==undefined&&(!/^\d+$/.test(length)||Number(length)>MAX_RESPONSE))){fail();res.destroy();return;}
      let size=0;const chunks=[];
      res.on('data',chunk=>{size+=chunk.length;if(size>MAX_RESPONSE){fail();res.destroy();}else chunks.push(chunk);});
      res.on('error',fail);res.on('aborted',fail);
      res.on('end',()=>{if(done)return;if(signal.aborted||!res.complete){fail();return;}done=true;resolve(new Response(Buffer.concat(chunks),{status:200,headers:{'content-type':'application/json'}}));});
    });
    req.on('error',fail);req.end(body);
   }catch{fail();req?.destroy();}
  });
 };
}
module.exports={createSourceAiTlsTransport};
