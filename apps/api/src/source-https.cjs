'use strict';
// Internal transport only: no route, worker, consent or source-rights decision.
const {BlockList,isIP}=require('node:net');
const {lookup}=require('node:dns/promises');
const {sendPinnedHttps}=require('./source-tls.cjs');
const {classifySource}=require('./source-resolver.cjs');
const MAX_BYTES=1024*1024,MAX_REDIRECTS=2,DEADLINE_MS=12000,MAX_ACTIVE=4;
const v4=new BlockList(),v6=new BlockList(),global6=new BlockList();
for(const [address,bits] of [
 ['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],
 ['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.31.196.0',24],['192.52.193.0',24],
 ['192.88.99.0',24],['192.168.0.0',16],['192.175.48.0',24],['198.18.0.0',15],
 ['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3]
])v4.addSubnet(address,bits,'ipv4');
global6.addSubnet('2000::',3,'ipv6');
for(const [address,bits] of [['2001::',23],['2001:db8::',32],['2002::',16],['2620:4f:8000::',48],['3fff::',20]])v6.addSubnet(address,bits,'ipv6');
class SourceTransportError extends Error{constructor(code){super(code);this.name='SourceTransportError';}}
const fail=code=>{throw new SourceTransportError(code);};
function publicAddress(address,family){
 if(typeof address!=='string'||address.includes('%')||isIP(address)!==family)return false;
 if(family===4)return !v4.check(address,'ipv4');
 return family===6&&global6.check(address,'ipv6')&&!v6.check(address,'ipv6');
}
function canonicalAddress(address){
 if(isIP(address)===4)return address;
 if(isIP(address)===6&&!address.includes('%'))return new URL('https://['+address+']/').hostname;
 return null;
}
function target(value){
 if(typeof value!=='string'||value.length>2048||/[\x00-\x20\x7f\\]/.test(value))fail('source_target_blocked');
 let url;try{url=new URL(value);}catch{fail('source_target_blocked');}
 const source=classifySource(value);
 if(!source.eligible||source.platform!=='WEB'||url.protocol!=='https:'||url.username||url.password||url.port)fail('source_target_blocked');
 url.hash='';
 return url;
}
function until(promise,signal){
 return new Promise((resolve,reject)=>{
  const stop=()=>reject(new SourceTransportError('source_timeout'));
  if(signal.aborted){stop();return;}
  signal.addEventListener('abort',stop,{once:true});
  Promise.resolve(promise).then(resolve,reject).finally(()=>signal.removeEventListener('abort',stop));
 });
}
async function pinnedAddress(host,resolveHost,signal){
 let records;
 try{records=await until(Promise.resolve().then(()=>resolveHost(host,{all:true,verbatim:true})),signal);}
 catch{fail(signal.aborted?'source_timeout':'source_dns_failed');}
 if(!Array.isArray(records)||!records.length||records.length>64||records.some(r=>!r||!publicAddress(r.address,r.family)))fail('source_dns_blocked');
 // Prefer IPv4 when present; do not retry or re-resolve on connection failure.
 const selected=records.find(r=>r.family===4)??records[0];
 return Object.freeze({address:selected.address,family:selected.family});
}
const REDIRECTS=new Set([301,302,303,307,308]);
function parseTextType(type){
 if(typeof type!=='string')fail('source_type_blocked');
 // Conservative grammar: accept a single optional charset parameter, never
 // silently strip conflicting or unsupported declarations.
 const match=/^(text\/html|application\/xhtml\+xml|text\/plain)(?:\s*;\s*charset\s*=\s*(?:"([a-z0-9_-]+)"|([a-z0-9_-]+)))?\s*$/i.exec(type);
 if(!match)fail('source_type_blocked');
 const charset=(match[2]??match[3]??null)?.toLowerCase()??null;
 if(charset!==null&&!['utf-8','utf8'].includes(charset))fail('source_encoding_blocked');
 return {contentType:match[1].toLowerCase(),charset};
}
function getOnce(url,pin,send,signal){
 return new Promise((resolve,reject)=>{
  let req,res,done=false;
  function finish(error,value,httpStatus=null,retryAfterPresent=false){
   if(done)return;done=true;
   signal.removeEventListener('abort',abort);
   if(error){const e=new SourceTransportError(error);if(error==='source_http_status'&&Number.isInteger(httpStatus)){e.httpStatus=httpStatus;e.retryAfterPresent=retryAfterPresent;}reject(e);res?.destroy();req?.destroy();}
   else resolve(value);
  }
  function abort(){finish('source_timeout');}
  if(signal.aborted){abort();return;}
  signal.addEventListener('abort',abort,{once:true});
  try{
   req=send(url,{
    method:'GET',agent:false,family:pin.family,autoSelectFamily:false,
    servername:url.hostname,rejectUnauthorized:true,maxHeaderSize:16384,
    headers:{'Accept':'text/html, application/xhtml+xml, text/plain','Accept-Encoding':'identity','User-Agent':'AI-Smart-Collection/1.0'},
    lookup(host,options,cb){
     if(host!==url.hostname){cb(new SourceTransportError('source_dns_blocked'));return;}
     if(options?.all)cb(null,[{address:pin.address,family:pin.family}]);
     else cb(null,pin.address,pin.family);
    }
   },response=>{
    res=response;
    res.on('error',()=>finish('source_response_failed'));
    if(done){res.destroy();return;}
    try{
     if(canonicalAddress(res.socket?.remoteAddress)!==canonicalAddress(pin.address)){finish('source_peer_mismatch');return;}
     if(REDIRECTS.has(res.statusCode)){
      const location=res.headers.location;
      if(typeof location!=='string'||!location||location.length>2048||/[\x00-\x20\x7f\\]/.test(location)){finish('source_redirect_blocked');return;}
      finish(null,{location});res.destroy();return;
     }
     if(res.statusCode!==200){finish('source_http_status',null,res.statusCode,res.headers['retry-after']!==undefined);return;}
     const encoding=res.headers['content-encoding'];
     if(encoding!==undefined&&(typeof encoding!=='string'||encoding.toLowerCase()!=='identity')){finish('source_encoding_blocked');return;}
     let type;try{type=parseTextType(res.headers['content-type']);}catch(e){finish(e.message);return;}
     const length=res.headers['content-length'];
     if(length!==undefined&&(typeof length!=='string'||!/^\d{1,10}$/.test(length)||Number(length)>MAX_BYTES)){finish('source_body_limit');return;}
     let count=0;const chunks=[];
     res.on('data',chunk=>{
      if(done)return;
      if(!Buffer.isBuffer(chunk)){finish('source_response_failed');return;}
      count+=chunk.length;
      if(count>MAX_BYTES){finish('source_body_limit');return;}
      chunks.push(chunk);
     });
     res.on('aborted',()=>finish('source_response_failed'));
     res.on('close',()=>{if(!done)finish('source_response_failed');});
     res.on('end',()=>{
      if(!res.complete||(length!==undefined&&Number(length)!==count)){finish('source_response_failed');return;}
      finish(null,{body:Buffer.concat(chunks,count),...type});
     });
    }catch{finish('source_response_failed');}
   },{pin,signal});
   req.on('error',()=>finish(signal.aborted?'source_timeout':'source_connection_failed'));
   req.end();
  }catch{finish('source_connection_failed');}
 });
}
function createPublicWebTransport({resolveHost=lookup,send=sendPinnedHttps}={}){
 if(typeof resolveHost!=='function'||typeof send!=='function')throw TypeError('invalid_source_transport_configuration');
 let active=0;
 return async function fetchPublicWeb(value,{beforeRequest=null,signal=null}={}){
  if(signal!==null&&!(signal instanceof AbortSignal))fail('source_authorization_blocked');
  if(signal?.aborted)fail('source_timeout');
  if(beforeRequest!==null&&typeof beforeRequest!=='function')fail('source_authorization_blocked');
  let url=target(value);
  const origin=url.origin;
  if(active>=MAX_ACTIVE)fail('source_busy');
  active++;
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),DEADLINE_MS);
  const abort=()=>controller.abort();
  signal?.addEventListener('abort',abort,{once:true});
  try{
   if(signal?.aborted)abort();
   for(let redirects=0;;redirects++){
    async function authorize(){
     if(controller.signal.aborted)fail('source_timeout');
     if(!beforeRequest)return;
     try{if(await until(Promise.resolve().then(()=>beforeRequest(url.href)),controller.signal)!==true)fail('source_authorization_blocked');}
     catch{fail(controller.signal.aborted?'source_timeout':'source_authorization_blocked');}
    }
    await authorize();
    const pin=await pinnedAddress(url.hostname,resolveHost,controller.signal);
    await authorize();
    const result=await getOnce(url,pin,send,controller.signal);
    // A revoked lease must not release a received body or follow a redirect.
    try{
     await authorize();
     if(controller.signal.aborted)fail('source_timeout');
    }catch(e){
     if(Buffer.isBuffer(result.body))result.body.fill(0);
     throw e;
    }
    if(!Object.hasOwn(result,'location'))return Object.freeze({...result,finalUrl:url.href,redirects});
    if(redirects>=MAX_REDIRECTS)fail('source_redirect_limit');
    let next;try{next=new URL(result.location,url);}catch{fail('source_redirect_blocked');}
    if(next.origin!==origin)fail('source_redirect_blocked');
    url=target(next.href);
   }
  }finally{signal?.removeEventListener('abort',abort);clearTimeout(timer);active--;}
 };
}
module.exports={createPublicWebTransport,publicAddress,SourceTransportError};
