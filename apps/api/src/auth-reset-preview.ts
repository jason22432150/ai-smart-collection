import {createHash} from 'node:crypto';
import {Pool} from 'pg';
const {createAuthMailQueue}=require('./auth-mail-queue.cjs');
const {resetEmailPassword,InvalidPasswordResetError}=require('./auth-password-reset.cjs');
type Limiter={check:(action:string,input:{clientIp:string;subject:string})=>Promise<{allowed:boolean}>};
export function readResetPreview(env:NodeJS.ProcessEnv,mailEnabled:boolean):Buffer|null{
 const flag=env.AUTH_PREVIEW_RESET;
 if(flag!==undefined&&!['true','false'].includes(flag))throw Error('invalid_preview_reset_flag');
 const encoded=env.AUTH_PREVIEW_MAIL_KEY_B64;
 if(flag!=='true'){
  if(encoded!==undefined)throw Error('ambiguous_preview_reset_configuration');
  return null;
 }
 if(!mailEnabled||env.NODE_ENV!=='test'||!encoded)throw Error('invalid_preview_reset_mode');
 const key=Buffer.from(encoded,'base64');
 if(key.length!==32||key.toString('base64')!==encoded||encoded===env.AUTH_PREVIEW_RATE_SECRET_B64)throw Error('invalid_preview_mail_key');
 return key;
}
export class ResetPreview {
 private readonly queue:{request:(purpose:string,input:{email:string;clientIp:string})=>Promise<{accepted:boolean}>;runOnce:(purpose:string)=>Promise<{outcome:string}>};
 private timer:NodeJS.Timeout|null=null;
 private active:Promise<void>|null=null;
 private stopped=false;
 private readonly pool:Pool;
 constructor(private readonly limiter:Limiter,mailer:unknown,key:Buffer){
  this.pool=new Pool({connectionString:process.env.DATABASE_URL,max:2,connectionTimeoutMillis:3000,statement_timeout:5000,lock_timeout:2000,query_timeout:8000});
  this.pool.on('error',()=>{});
  this.queue=createAuthMailQueue({pool:this.pool,limiter,mailer,encryptionKey:key});
 }
 start(){
  if(this.timer||this.stopped)return;
  this.timer=setInterval(()=>{
   if(this.active||this.stopped)return;
   this.active=this.queue.runOnce('PASSWORD_RESET').then(()=>{},()=>{console.warn('auth_mail_worker_unavailable');}).finally(()=>{this.active=null;});
  },1000);
 }
 request(email:string,clientIp:string){return this.queue.request('PASSWORD_RESET',{email,clientIp});}
 async reset(token:string,password:string,clientIp:string){
  const subject=/^[A-Za-z0-9_-]{43}$/.test(token)?createHash('sha256').update(token).digest('hex'):'invalid-token';
  const allowed=await this.limiter.check('passwordReset',{clientIp,subject});
  if(typeof allowed?.allowed!=='boolean')throw Error('auth_rate_limit_unavailable');
  if(!allowed.allowed)throw new InvalidPasswordResetError();
  await resetEmailPassword(this.pool,token,password);
  return {accepted:true};
 }
 async stop(){
  this.stopped=true;
  if(this.timer){clearInterval(this.timer);this.timer=null;}
  await this.active;
  await this.pool.end();
 }
}
