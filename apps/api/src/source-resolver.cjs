// Offline resolver planning only. Never fetch, authorize, or claim source access.
const {isIP}=require('node:net');
const {normalizeUrl}=require('./url.cjs');

const PLATFORM_HOSTS=Object.freeze({
 YOUTUBE:Object.freeze(['youtube.com','youtu.be','youtube-nocookie.com']),
 INSTAGRAM:Object.freeze(['instagram.com']),
 THREADS:Object.freeze(['threads.net','threads.com']),
 TIKTOK:Object.freeze(['tiktok.com']),
 FACEBOOK:Object.freeze(['facebook.com','fb.com','fb.watch']),
 X:Object.freeze(['x.com','twitter.com','t.co'])
});
const STAGES=Object.freeze(['METADATA','ARTICLE','MEDIA','COMMENTS']);
const OPERATIONS=Object.freeze(['INITIAL_CAPTURE','REFRESH_SOURCE']);

// A candidate route is not a verified capability, permission or provider integration.
function routeFor(platform){
 if(platform==='WEB')return {adapter:'PUBLIC_WEB',candidateStages:['METADATA','ARTICLE']};
 if(platform==='YOUTUBE')return {adapter:'YOUTUBE_OFFICIAL',candidateStages:['METADATA','MEDIA','COMMENTS']};
 if(Object.hasOwn(PLATFORM_HOSTS,platform))return {adapter:'PLATFORM_SPECIFIC',candidateStages:['METADATA','ARTICLE','MEDIA','COMMENTS']};
 throw Error('INVALID_PLATFORM');
}
function targetPolicy(host){
 // Reject literals (including URL-normalized alternative IPv4 forms), local names
 // and ambiguous DNS labels. Public DNS names still require DNS/IP checks at fetch time.
 if(!host||host.length>253||isIP(host.replace(/^\[|\]$/g,''))||host.endsWith('.')||!host.includes('.'))return false;
 if(!host.split('.').every(v=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v)))return false;
 return !['localhost','local','internal','home.arpa','lan','onion','invalid','test','example'].some(s=>host===s||host.endsWith('.'+s));
}
function classifySource(value){
 let url;
 try{url=new URL(normalizeUrl(value));}catch{return {platform:null,eligible:false,reason:'INVALID_URL'};}
 const host=url.hostname.toLowerCase();
 if(!targetPolicy(host))return {platform:null,eligible:false,reason:'UNSAFE_TARGET'};
 const platform=Object.entries(PLATFORM_HOSTS).find(([,hosts])=>hosts.some(h=>host===h||host.endsWith('.'+h)))?.[0]??'WEB';
 if(url.protocol!=='https:'||url.port)return {platform,eligible:false,reason:'HTTPS_STANDARD_PORT_REQUIRED'};
 return {platform,eligible:true,reason:null};
}
function planSource(value,operation){
 if(!OPERATIONS.includes(operation))throw Error('INVALID_SOURCE_OPERATION');
 const source=classifySource(value);
 const route=source.eligible?routeFor(source.platform):null;
 const coverage=Object.fromEntries(STAGES.map(stage=>[stage,{
  fetchStatus:'NOT_FETCHED',
  analysisStatus:'NOT_STARTED',
  coverage:'NONE'
 }]));
 return {
  version:1,operation,platform:source.platform,
  status:source.eligible?'CONSENT_AND_ADAPTER_REQUIRED':'BLOCKED_TARGET',
  reason:source.reason,
  route:route?.adapter??null,candidateStages:route?.candidateStages??[],
  requiredConsent:source.eligible?(operation==='INITIAL_CAPTURE'?'INITIAL_CAPTURE_PERMISSION':'EXPLICIT_REFRESH_PERMISSION'):null,
  rightsStatus:'UNKNOWN',coverage,
  networkEnabled:false,providerCapabilityVerified:false,
  snapshot:null,bookmarkPreserved:true,
  fallback:['KEEP_URL','USER_PROVIDED_TEXT','USER_PROVIDED_SCREENSHOT']
 };
}
module.exports={classifySource,planSource,routeFor};
