'use strict';
const https=require('node:https');
const {isIP}=require('node:net');
const {X509Certificate,createPrivateKey,timingSafeEqual}=require('node:crypto');
const fs=require('node:fs');
const MAX_REQUEST=512*1024,MAX_RESPONSE=65536;
const validModel=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(v);
const privateIP=v=>isIP(v)===4&&(/^(10\.|192\.168\.)/.test(v)||/^172\.(1[6-9]|2\d|3[01])\./.test(v));
const validPort=v=>Number.isInteger(v)&&v>=1&&v<=65535;
const jsonType=v=>typeof v==='string'&&/^application\/json(?:\s*;|$)/i.test(v);
function createProxy({address,port,upstreamPort,model,ca,cert,key,clientFingerprint}={}){
 if(!privateIP(address)||!validPort(port)||!validPort(upstreamPort)||!validModel(model)||typeof clientFingerprint!=='string'||!/^[0-9a-f]{64}$/.test(clientFingerprint))throw Error('invalid_gpu_proxy_configuration');
 try{
  const root=new X509Certificate(ca),leaf=new X509Certificate(cert),now=Date.now();
  if(!root.ca||leaf.ca||!leaf.checkPrivateKey(createPrivateKey(key))||!leaf.checkIssued(root)||!leaf.verify(root.publicKey)||[root,leaf].some(c=>!(Date.parse(c.validFrom)<=now&&now<Date.parse(c.validTo))))throw Error();
 }catch{throw Error('invalid_gpu_proxy_configuration');}
 const pin=Buffer.from(clientFingerprint,'hex');
 let busy=false;
 const server=https.createServer({ca,cert,key,requestCert:true,rejectUnauthorized:true,minVersion:'TLSv1.2',maxHeaderSize:8192,handshakeTimeout:5000},async(req,res)=>{
  const send=(status,body)=>{if(!res.destroyed&&!res.headersSent){res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','Connection':'close'});res.end(body);}};
  const reject=status=>send(status,'{"error":"gpu_proxy_rejected"}');
  let owned=false;
  const cancel=new AbortController(),abort=()=>cancel.abort();
  res.once('close',abort);
  const timer=setTimeout(abort,30000);
  try{
   const peer=req.socket.getPeerCertificate();
   if(!req.socket.authorized||typeof peer.fingerprint256!=='string')return reject(403);
   const actual=Buffer.from(peer.fingerprint256.replace(/:/g,''),'hex');
   if(actual.length!==pin.length||!timingSafeEqual(actual,pin))return reject(403);
   const get=req.method==='GET'&&req.url==='/v1/models',post=req.method==='POST'&&req.url==='/v1/chat/completions';
   if(!get&&!post)return reject(404);
   if(req.headers['transfer-encoding']!==undefined||req.headers['content-encoding']!==undefined)return reject(400);
   const length=req.headers['content-length'];
   if(get&&length!==undefined&&length!=='0')return reject(400);
   if(post&&(!jsonType(req.headers['content-type'])||typeof length!=='string'||!/^\d+$/.test(length)||Number(length)<1||Number(length)>MAX_REQUEST))return reject(400);
   if(busy)return reject(503);
   busy=true;owned=true;
   let body;
   if(post){
    const chunks=[];let size=0;
    const readAbort=()=>req.destroy();
    cancel.signal.addEventListener('abort',readAbort,{once:true});
    try{
     for await(const chunk of req){size+=chunk.length;if(size>MAX_REQUEST)throw Error();chunks.push(chunk);}
    }finally{cancel.signal.removeEventListener('abort',readAbort);}
    if(size!==Number(length)||cancel.signal.aborted)return reject(400);
    body=Buffer.concat(chunks);
    let v;try{v=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body));}catch{return reject(400);}
    const fields=['model','messages','stream','temperature','max_tokens','response_format'];
    if(!v||Object.keys(v).length!==fields.length||!fields.every(k=>Object.hasOwn(v,k))||v.model!==model||v.stream!==false||v.temperature!==0||v.max_tokens!==2048||v.response_format?.type!=='json_object'||Object.keys(v.response_format).length!==1||!Array.isArray(v.messages)||v.messages.length!==2||v.messages.some((m,i)=>!m||Object.keys(m).length!==2||m.role!==(i?'user':'system')||typeof m.content!=='string'))return reject(400);
    // Re-serialize validated data, never forward untrusted headers or raw duplicate JSON keys.
    body=JSON.stringify(v);
   }
   const signal=AbortSignal.any([cancel.signal,AbortSignal.timeout(get?3000:30000)]);
   const response=await fetch('http://127.0.0.1:'+upstreamPort+req.url,{method:req.method,body,headers:post?{'Accept':'application/json','Content-Type':'application/json','Accept-Encoding':'identity'}:{'Accept':'application/json','Accept-Encoding':'identity'},redirect:'error',credentials:'omit',cache:'no-store',signal});
   const len=response.headers.get('content-length');
   if(response.status!==200||!jsonType(response.headers.get('content-type'))||!response.body||response.headers.get('content-encoding')&&response.headers.get('content-encoding')!=='identity'||len!==null&&(!/^\d+$/.test(len)||Number(len)>MAX_RESPONSE)){await response.body?.cancel();return reject(502);}
   const reader=response.body.getReader(),chunks=[];let size=0;
   try{
    for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>MAX_RESPONSE||signal.aborted)throw Error();chunks.push(Buffer.from(part.value));}
    if(signal.aborted)throw Error();
    const raw=Buffer.concat(chunks);JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
    send(200,raw);
   }finally{try{await reader.cancel();}catch{}reader.releaseLock();}
  }catch{reject(502);}
  finally{clearTimeout(timer);res.removeListener('close',abort);if(owned)busy=false;}
 });
 server.requestTimeout=30000;server.headersTimeout=5000;server.keepAliveTimeout=1000;server.maxConnections=16;
 return server;
}
function readServiceConfig(e){
 const path=require('node:path'),dir=e.SOURCE_AI_GPU_CERT_DIR;
 const invalid=()=>Error('invalid_gpu_proxy_configuration');
 if(typeof dir!=='string'||!path.isAbsolute(dir)||path.resolve(dir)!==dir||fs.realpathSync(dir)!==dir)throw invalid();
 const ds=fs.statSync(dir);
 if(!ds.isDirectory()||(ds.mode&0o022)!==0)throw invalid();
 const read=(name,secret=false)=>{
  const fd=fs.openSync(path.join(dir,name),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
   const s=fs.fstatSync(fd);
   if(!s.isFile()||s.size<1||s.size>32768||(s.mode&0o022)!==0||(secret&&(s.mode&0o077)!==0))throw invalid();
   const buf=Buffer.alloc(32769);let n=0;
   while(n<buf.length){const count=fs.readSync(fd,buf,n,buf.length-n,null);if(!count)break;n+=count;}
   if(n!==s.size||n>32768)throw invalid();
   return new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,n));
  }finally{fs.closeSync(fd);}
 };
 const port=k=>{if(!/^[0-9]{1,5}$/.test(e[k]??'')||!validPort(Number(e[k])))throw invalid();return Number(e[k]);};
 const cfg={address:e.SOURCE_AI_GPU_BIND_ADDRESS,port:port('SOURCE_AI_GPU_TLS_PORT'),upstreamPort:port('SOURCE_AI_GPU_UPSTREAM_PORT'),model:e.SOURCE_AI_GPU_MODEL,clientFingerprint:e.SOURCE_AI_GPU_CLIENT_SHA256,ca:read('ca.crt'),cert:read('server.crt'),key:read('server.key',true)};
 if(cfg.port<1024||cfg.port===cfg.upstreamPort)throw invalid();
 return cfg;
}
function main(){
 const args=process.argv.slice(2);
 if(args.length!==1||!['--check','--serve'].includes(args[0]))throw Error();
 if(process.getuid?.()===0)throw Error();
 const cfg=readServiceConfig(process.env),server=createProxy(cfg);
 if(args[0]==='--check'){console.log('gpu_proxy_configuration_valid');return;}
 server.on('error',()=>{console.error('gpu_proxy_unavailable');process.exitCode=1;});
 server.listen(cfg.port,cfg.address,()=>console.log('gpu_proxy_ready'));
 const stop=()=>{server.close();server.closeAllConnections();};
 process.once('SIGTERM',stop);process.once('SIGINT',stop);
}
if(require.main===module){try{main();}catch{console.error('gpu_proxy_unavailable');process.exitCode=1;}}
module.exports={createProxy,readServiceConfig};
