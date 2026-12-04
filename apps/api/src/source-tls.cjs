'use strict';
const https=require('node:https');
const tls=require('node:tls');
const {isIP}=require('node:net');
function canonical(address){
 if(typeof address!=='string'||address.includes('%'))return null;
 if(isIP(address)===4)return address;
 if(isIP(address)===6)return new URL('https://['+address+']/').hostname;
 return null;
}
// Internal sender: no proxy, socket reuse, caller CA override or TLS bypass.
// The Agent does not release the socket to HTTP until secureConnect succeeds.
function sendPinnedHttps(url,options,onResponse,{pin,signal}={}){
 if(!pin||!canonical(pin.address)||isIP(pin.address)!==pin.family||
 options.servername!==url.hostname||options.rejectUnauthorized!==true||
 url.protocol!=='https:'||url.port||signal?.aborted)throw Error('source_connection_failed');
 const agent=new https.Agent({keepAlive:false,maxSockets:1,maxCachedSessions:0});
 let socket,request,settled=false,closed=false;
 const abort=()=>{
  socket?.destroy(Error('source_connection_aborted'));
  request?.destroy(Error('source_connection_aborted'));
 };
 const cleanup=()=>{
  if(closed)return;closed=true;
  signal?.removeEventListener('abort',abort);
  socket?.destroy();agent.destroy();
 };
 agent.createConnection=(_opts,callback)=>{
  function done(error){
   if(settled)return;settled=true;
   if(error){
    callback(error);socket?.destroy();
   }else callback(null,socket);
  }
  try{
   if(closed||signal?.aborted){done(Error('source_connection_aborted'));return;}
   socket=tls.connect({
    host:pin.address,port:443,family:pin.family,autoSelectFamily:false,
    servername:url.hostname,rejectUnauthorized:true,minVersion:'TLSv1.2',
    ALPNProtocols:['http/1.1'],checkServerIdentity:tls.checkServerIdentity
   });
   socket.once('error',done);
   socket.once('close',()=>done(Error('source_connection_closed')));
   socket.once('secureConnect',()=>{
    if(closed||signal?.aborted||socket.authorized!==true||
       canonical(socket.remoteAddress)!==canonical(pin.address)||
       (socket.alpnProtocol&&socket.alpnProtocol!=='http/1.1')){
     done(Error('source_tls_peer_rejected'));return;
    }
    done(null);
   });
  }catch{done(Error('source_connection_failed'));}
  // No socket return: Node Agent waits for callback before attaching request.
 };
 signal?.addEventListener('abort',abort,{once:true});
 try{
  request=https.request(url,{...options,agent},onResponse);
  request.once('close',cleanup);
  if(signal?.aborted)abort();
  return request;
 }catch(e){cleanup();throw e;}
}
module.exports={sendPinnedHttps};
