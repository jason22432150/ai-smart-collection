'use strict';
// Local trusted operator CLI. Docker/host access is the administrative boundary.
const {Pool}=require('pg');
const {issueInvitation,revokeInvitation}=require('./auth-invitations.cjs');
const {approveAccount,suspendAccount,revokeAccountSessions}=require('./auth-admission.cjs');
const {pruneAuthRetention}=require('./auth-retention.cjs');
const {pruneExpiredAuth}=require('./auth-ephemeral-retention.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HELP='Commands: invite EMAIL|GOOGLE|MANUAL address [ttlSeconds]; invitations [limit] [afterUUID]; users [limit] [afterUUID]; user UUID; revoke-invite UUID; approve UUID; suspend UUID; revoke-sessions UUID; prune-expired [batchSize]; prune-sessions [batchSize]';
class UsageError extends Error{constructor(){super('invalid_command');}}
function parse(args){
 const [command,...rest]=args;
 if(command==='help'||command==='--help'||args.length===0){if(rest.length)throw new UsageError();return {command:'help'};}
 if(command==='invite'&&(rest.length===2||rest.length===3)&&['EMAIL','GOOGLE','MANUAL'].includes(rest[0])){
   const manual=rest[0]==='MANUAL';
   const ttl=rest[2]===undefined?(manual?900:86400):Number(rest[2]);
   if(!Number.isSafeInteger(ttl)||ttl<60||ttl>(manual?3600:604800)||(rest[2]!==undefined&&!/^\d+$/.test(rest[2])))throw new UsageError();
   return {command,provider:rest[0],email:rest[1],ttl};
 }
 if(['prune-expired','prune-sessions'].includes(command)&&rest.length<=1){
   const batchSize=rest[0]===undefined?250:Number(rest[0]);
   if(!Number.isSafeInteger(batchSize)||batchSize<1||batchSize>1000||(rest[0]!==undefined&&!/^\d+$/.test(rest[0])))throw new UsageError();
   return {command,batchSize};
 }
 if(['users','invitations'].includes(command)&&rest.length<=2){
   const limit=rest[0]===undefined?50:Number(rest[0]),after=rest[1]??null;
   if(!Number.isSafeInteger(limit)||limit<1||limit>100||(rest[0]!==undefined&&!/^\d+$/.test(rest[0]))||(after!==null&&!UUID.test(after)))throw new UsageError();
   return {command,limit,after};
 }
 if(['approve','suspend','revoke-invite','user','revoke-sessions'].includes(command)&&rest.length===1&&UUID.test(rest[0]))return {command,id:rest[0]};
 throw new UsageError();
}
async function execute(pool,cmd,{delivery='smtp',webOrigin}={}){
 if(!['smtp','manual'].includes(delivery))throw new UsageError();
 switch(cmd.command){
 case 'prune-expired':return pruneExpiredAuth(pool,{batchSize:cmd.batchSize});
 case 'prune-sessions':return pruneAuthRetention(pool,{batchSize:cmd.batchSize});
 case 'invite':{
   if((cmd.provider==='MANUAL')!==(delivery==='manual'))throw new UsageError();
   if(delivery!=='manual')return issueInvitation(pool,{provider:cmd.provider,email:cmd.email},{ttlSeconds:cmd.ttl});
   let base;
   try{base=require('./auth-private-config.cjs').origin({webOrigin},'webOrigin');}catch{throw new UsageError();}
   const {token,...info}=await issueInvitation(pool,{provider:'MANUAL',email:cmd.email},{ttlSeconds:cmd.ttl});
   return {...info,activationUrl:base+'/#activate='+token};
 }
 case 'approve':return approveAccount(pool,cmd.id);
 case 'suspend':return suspendAccount(pool,cmd.id);
 case 'revoke-sessions':return revokeAccountSessions(pool,cmd.id);
 case 'user':{
   const result=await pool.query("SELECT u.id,u.username,u.primary_email::text AS email,u.status,u.admission_status,u.created_at,u.email_verified_at,ARRAY(SELECT DISTINCT i.provider FROM auth_identities i WHERE i.user_id=u.id AND i.provider IN ('EMAIL','GOOGLE') ORDER BY i.provider) AS providers,(SELECT count(DISTINCT s.refresh_family_id)::int FROM auth_sessions s WHERE s.user_id=u.id AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND (s.delivery_deadline IS NULL OR s.delivery_confirmed_at IS NOT NULL OR s.delivery_deadline>clock_timestamp())) AS active_device_count FROM auth_users u WHERE u.id=$1",[cmd.id]);
   if(result.rowCount!==1)throw new UsageError();
   return result.rows[0];
 }
 case 'revoke-invite':return revokeInvitation(pool,cmd.id);
 case 'users':
 case 'invitations':{
   const sql=cmd.command==='users'?
     "SELECT u.id,u.username,u.status,u.admission_status,u.created_at,ARRAY(SELECT DISTINCT i.provider FROM auth_identities i WHERE i.user_id=u.id AND i.provider IN ('EMAIL','GOOGLE') ORDER BY i.provider) AS providers FROM auth_users u WHERE ($1::uuid IS NULL OR u.id>$1) ORDER BY u.id LIMIT $2":
     "SELECT id,provider,target_email::text AS email,expires_at,redeemed_user_id,CASE WHEN consumed_at IS NOT NULL THEN 'CONSUMED' WHEN revoked_at IS NOT NULL THEN 'REVOKED' WHEN expires_at<=clock_timestamp() THEN 'EXPIRED' ELSE 'PENDING' END AS status FROM auth_invitations WHERE ($1::uuid IS NULL OR id>$1) ORDER BY id LIMIT $2";
   const result=await pool.query(sql,[cmd.after,cmd.limit+1]);
   const items=result.rows.slice(0,cmd.limit);
   return {items,nextCursor:result.rows.length>cmd.limit?items.at(-1).id:null};
 }
 default:throw new UsageError();
 }
}
async function main(){
 let pool;
 try{
   const cmd=parse(process.argv.slice(2));
   if(cmd.command==='help'){process.stdout.write(HELP+'\n');return;}
   // Explicit opt-in helps avoid accidental invocation from a service process.
   if(process.env.AUTH_OPERATOR_LOCAL!=='1'||!process.env.DATABASE_URL)throw new UsageError();
   if(process.env.PRIVATE_DB_MODE==='runtime')throw new UsageError();
   if(process.env.AUTH_OPERATOR_PRIVATE!==undefined&&process.env.AUTH_OPERATOR_PRIVATE!=='1')throw new UsageError();
   if(process.env.AUTH_OPERATOR_ISOLATED!==undefined&&process.env.AUTH_OPERATOR_ISOLATED!=='1')throw new UsageError();
   let options;
   if(process.env.AUTH_OPERATOR_ISOLATED==='1'){
     // Standalone operator receives no API signing, mail or Redis secrets.
     const e=process.env,p=e.PRIVATE_OPERATOR_DB_PASSWORD;
     if(e.AUTH_OPERATOR_PRIVATE!=='1'||typeof p!=='string'||! /^[a-f0-9]{64}$/.test(p)||new Set(p).size<8||
        e.DATABASE_URL!=='postgres://smart_collection:'+p+'@postgres:5432/smart_collection'||
        !['true','false'].includes(e.AUTH_OPERATOR_GOOGLE_ENABLED)||
        Object.keys(e).some(k=>k.startsWith('AUTH_PRIVATE_')||['PRIVATE_API_DB_PASSWORD','PRIVATE_POSTGRES_PASSWORD','PRIVATE_REDIS_PASSWORD'].includes(k)))throw new UsageError();
     options={delivery:e.AUTH_OPERATOR_EMAIL_DELIVERY,webOrigin:e.AUTH_OPERATOR_WEB_ORIGIN};
     if(options.delivery==='manual'&&e.AUTH_OPERATOR_GOOGLE_ENABLED!=='false')throw new UsageError();
     if(cmd.command==='invite'&&cmd.provider==='GOOGLE'&&e.AUTH_OPERATOR_GOOGLE_ENABLED!=='true')throw new UsageError();
   }else if(process.env.AUTH_OPERATOR_PRIVATE==='1'){
     // Legacy operator only. Runtime mode never grants operator authority.
     let mode;try{mode=require('./auth-mode.js').readAuthMode(process.env);}catch{throw new UsageError();}
     if(mode.kind!=='private'||mode.config.databaseMode!=='legacy')throw new UsageError();
     options={delivery:mode.config.emailDelivery,webOrigin:mode.config.webOrigin};
     if(cmd.command==='invite'&&cmd.provider==='GOOGLE'&&!mode.config.nativeGoogle)throw new UsageError();
   }
   pool=new Pool({connectionString:process.env.DATABASE_URL,max:1,connectionTimeoutMillis:3000,statement_timeout:5000,lock_timeout:2000,query_timeout:8000});
   const result=await execute(pool,cmd,options);
   process.stdout.write(JSON.stringify(result)+'\n');
 }catch(e){
   const rejected=e instanceof UsageError||['AdmissionRejectedError','InvitationRejectedError'].includes(e?.name);
   process.stderr.write(rejected?'operator_rejected\n':'operator_unavailable\n');process.exitCode=rejected?2:1;
 }finally{if(pool)await pool.end();}
}
if(require.main===module)main().catch(()=>{process.stderr.write('operator_unavailable\n');process.exitCode=1;});
module.exports={parse,execute};
