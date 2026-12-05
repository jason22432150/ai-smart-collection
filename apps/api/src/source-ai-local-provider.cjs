'use strict';
// Trusted operator config only. No cloud endpoints, API keys, redirects or tools.
function createLocalAiProvider({origin,model,http=fetch}={}){
 let u;try{u=new URL(origin);}catch{throw TypeError('invalid_local_ai_configuration');}
 if(u.protocol!=='http:'||u.hostname!=='127.0.0.1'||!u.port||u.username||u.password||u.pathname!=='/'||u.search||u.hash||
 typeof model!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(model)||typeof http!=='function')throw TypeError('invalid_local_ai_configuration');
 const url=u.origin+'/v1/chat/completions';
 const modelsUrl=u.origin+'/v1/models';
 return Object.freeze({key:'local-openai',model,async ready({signal}={}){
  const deadline=AbortSignal.timeout(3000);
  const probe=signal?AbortSignal.any([signal,deadline]):deadline;
  let reader;
  try{
   if(probe.aborted)return false;
   const r=await http(modelsUrl,{method:'GET',headers:{Accept:'application/json'},signal:probe,redirect:'error',credentials:'omit',cache:'no-store'});
   if(r.status!==200||r.redirected||(r.url&&r.url!==modelsUrl)||!r.body||!/^application\/json(?:\s*;|$)/i.test(r.headers.get('content-type')??''))return false;
   const length=r.headers.get('content-length');
   if(length!==null&&(!/^\d+$/.test(length)||Number(length)>65536))return false;
   reader=r.body.getReader();
   const decoder=new TextDecoder('utf-8',{fatal:true});let size=0,raw='';
   for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>65536||probe.aborted)return false;raw+=decoder.decode(part.value,{stream:true});}
   const data=JSON.parse(raw+decoder.decode());
   return !probe.aborted&&Array.isArray(data.data)&&data.data.some(item=>item?.id===model);
  }catch{return false;}
  finally{if(reader){try{await reader.cancel();}catch{}reader.releaseLock();}}
 },async generate({messages,signal}){
  try{
   if(!signal||signal.aborted||!Array.isArray(messages)||messages.length!==2||messages[0].role!=='system'||messages[1].role!=='user')throw Error();
   const r=await http(url,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({model,messages,stream:false,temperature:0,max_tokens:2048,response_format:{type:'json_object'}}),signal,redirect:'error',credentials:'omit',cache:'no-store'});
   if(r.status!==200||r.redirected||(r.url&&r.url!==url)||!r.body||!/^application\/json(?:\s*;|$)/i.test(r.headers.get('content-type')??''))throw Error();
   const length=r.headers.get('content-length');if(length!==null&&(!/^\d+$/.test(length)||Number(length)>65536))throw Error();
   const reader=r.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let size=0,raw='';
   try{
    for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>65536||signal.aborted)throw Error();raw+=decoder.decode(part.value,{stream:true});}
    const data=JSON.parse(raw+decoder.decode());
    const choice=data.choices?.[0];
    if(signal.aborted||!Array.isArray(data.choices)||data.choices.length!==1||choice.finish_reason!=='stop'||choice.message?.role!=='assistant'||choice.message.tool_calls!==undefined||choice.message.function_call!==undefined||typeof choice.message.content!=='string')throw Error();
    return choice.message.content;
   }finally{try{await reader.cancel();}catch{}reader.releaseLock();}
  }catch{throw Error('source_ai_provider_failed');}
 }});
}
module.exports={createLocalAiProvider};
