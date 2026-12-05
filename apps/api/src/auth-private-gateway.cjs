'use strict';
// Only the dedicated Caddy ingress peer is trusted; no general trust-proxy.
const {isIP}=require('node:net');
const PROXY='172.30.239.2',WEB='172.30.239.4',HEADER='x-collection-client-ip',CLIENT=Symbol('validatedGatewayClient');
const ROUTES=new Set([
 'GET /api/v1/me','GET /api/v1/bookmarks','POST /api/v1/bookmarks',
 'POST /api/v1/auth/invite/email/request','POST /api/v1/auth/invite/email/activate',
 'POST /api/v1/auth/password/forgot','POST /api/v1/auth/password/reset','POST /api/v1/auth/password/change',
 'POST /api/v1/auth/google/begin','GET /api/v1/auth/google/callback','POST /api/v1/auth/google/complete',
 'POST /api/v1/auth/link/google/reauth','POST /api/v1/auth/link/google/begin','GET /api/v1/auth/link/google/callback','POST /api/v1/auth/link/google/complete',
 'POST /api/v1/auth/link/email/begin','GET /api/v1/auth/link/email/callback','POST /api/v1/auth/link/email/request','POST /api/v1/auth/link/email/activate',
 'POST /api/v1/auth/unlink/google','POST /api/v1/auth/unlink/email/begin','GET /api/v1/auth/unlink/email/callback','POST /api/v1/auth/unlink/email/complete',
 'POST /api/v1/auth/login','POST /api/v1/auth/refresh','GET /api/v1/auth/sessions','POST /api/v1/auth/sessions/revoke','POST /api/v1/auth/logout','POST /api/v1/auth/logout-all'
]);
// Fixed paths; IDs are validated by the private bearer controller.
for(const route of ['POST /api/v1/source/tasks','GET /api/v1/source/task','GET /api/v1/source/snapshots','GET /api/v1/source/snapshot','GET /api/v1/source/analyses','POST /api/v1/source/analysis-jobs','GET /api/v1/source/analysis-job'])ROUTES.add(route);
const WEB_ROUTES=new Set([
 'POST /api/v1/source/analysis-jobs','GET /api/v1/source/analysis-job',
 'GET /api/v1/source/analyses',
 'POST /api/v1/source/tasks','GET /api/v1/source/task','GET /api/v1/source/snapshots','GET /api/v1/source/snapshot',
 'GET /api/v1/me','GET /api/v1/bookmarks','POST /api/v1/bookmarks',
 'POST /api/v1/auth/login','POST /api/v1/auth/refresh','GET /api/v1/auth/sessions','POST /api/v1/auth/sessions/revoke','POST /api/v1/auth/logout','POST /api/v1/auth/logout-all',
 'POST /api/v1/auth/invite/email/request','POST /api/v1/auth/invite/email/activate','POST /api/v1/auth/password/forgot','POST /api/v1/auth/password/reset','POST /api/v1/auth/password/change',
 'POST /api/v1/auth/web/google/begin','POST /api/v1/auth/web/google/complete','POST /api/v1/auth/web/link/google/reauth','POST /api/v1/auth/web/link/google/begin','POST /api/v1/auth/web/link/google/complete','POST /api/v1/auth/web/link/email/begin','POST /api/v1/auth/web/link/email/request','POST /api/v1/auth/web/link/email/activate','POST /api/v1/auth/web/unlink/google','POST /api/v1/auth/web/unlink/email/begin','POST /api/v1/auth/web/unlink/email/complete'
]);
function address(value){
 if(typeof value!=='string'||value.length>64||value.includes('%')||!isIP(value))return null;
 if(value.startsWith('::ffff:')&&isIP(value.slice(7))===4)return value.slice(7);
 return value;
}
function inspect(req,{webEnabled=false}={}){
 const peer=address(req.socket?.remoteAddress);
 const supplied=[];
 for(let i=0;i<(req.rawHeaders?.length??0);i+=2)if(req.rawHeaders[i].toLowerCase()===HEADER)supplied.push(req.rawHeaders[i+1]);
 if(peer==='127.0.0.1'||peer==='::1')return supplied.length===0?{clientIp:peer}:null;
 if((peer!==PROXY&&!(webEnabled&&peer===WEB))||supplied.length!==1)return null;
 const ip=address(supplied[0]);if(!ip)return null;
 // Exact native route and method allowlist. No public health, Web BFF routes,
 // encoded aliases, alternate casing, trailing slash or unreviewed future routes.
 if(!(peer===WEB?WEB_ROUTES:ROUTES).has(req.method+' '+req.path))return {notFound:true};
 return {clientIp:ip};
}
function gatewayMiddleware(req,res,next,options){
 const decision=inspect(req,options);
 if(!decision||decision.notFound){
  res.setHeader('Cache-Control','no-store');res.status(decision?.notFound?404:403).json({error:'request_rejected'});return;
 }
 req[CLIENT]=decision.clientIp;next();
}
gatewayMiddleware.withWeb=webEnabled=>(req,res,next)=>gatewayMiddleware(req,res,next,{webEnabled:webEnabled===true});
function requestClientIp(req){return req[CLIENT]??req.socket?.remoteAddress;}
module.exports={inspect,gatewayMiddleware,requestClientIp};
