import {CanActivate,ExecutionContext,Injectable,HttpException,UnauthorizedException,ServiceUnavailableException,NotFoundException,ForbiddenException,UnsupportedMediaTypeException} from '@nestjs/common';
import {timingSafeEqual} from 'node:crypto';
import type {Request,Response} from 'express';
import type {PoolClient} from 'pg';
import {DbService} from './db.service';
import {HealthController} from './health.controller';
import {DEMO_OWNER} from './auth-mode';
import {AuthRuntime} from './auth-runtime';
import {AUTH_HTTP_ROUTE} from './auth-http-policy';
const {InvalidAccessTokenError}=require('./auth-access-token.cjs');
const {ACTIVE_APPROVED_SQL}=require('./auth-eligibility.cjs') as {ACTIVE_APPROVED_SQL:string};
type Actor=Readonly<{kind:'demo';userId:string}|{kind:'jwt';userId:string;sessionId:string;expiresAt:number}>;
const ACTOR:unique symbol=Symbol('verifiedActor');
export type AuthRequest=Request&{[ACTOR]?:Actor};
@Injectable()
export class AuthContext implements CanActivate {
 constructor(private readonly db:DbService,private readonly runtime:AuthRuntime){}
 async canActivate(context:ExecutionContext):Promise<boolean>{
  const req=context.switchToHttp().getRequest<AuthRequest>();
  if(context.getClass()===HealthController&&req.method==='GET'&&req.path==='/health')return true;
  const route=Reflect.getMetadata(AUTH_HTTP_ROUTE,context.getHandler()) as 'anonymous'|'authenticated'|'invitation'|'recovery'|'google'|'web-google'|'web-unlink'|'web-google-link'|'web-email-link'|'google-callback'|'google-link'|'google-link-callback'|'email-link'|'email-link-callback'|'unlink'|'unlink-callback'|undefined;
  if(route){
   const res=context.switchToHttp().getResponse<Response>();
   res.setHeader('Cache-Control','no-store');res.setHeader('Pragma','no-cache');
   if(!this.runtime.httpEnabled||(route==='invitation'&&!this.runtime.invitationEnabled)||(route==='recovery'&&!this.runtime.recoveryEnabled)||(route==='web-google'&&!this.runtime.webGoogleEnabled)||(route==='web-unlink'&&!this.runtime.webUnlinkEnabled)||(route==='web-google-link'&&!this.runtime.webGoogleLinkEnabled)||(route==='web-email-link'&&!this.runtime.webEmailLinkEnabled)||(route==='google'&&!this.runtime.googleEnabled)||(route==='google-callback'&&!this.runtime.googleRelayEnabled)||((route==='google-link'||route==='google-link-callback')&&!this.runtime.googleLinkEnabled)||((route==='email-link'||route==='email-link-callback')&&!this.runtime.emailLinkEnabled)||((route==='unlink'||route==='unlink-callback')&&!this.runtime.unlinkEnabled))throw new NotFoundException();
   if(route==='google-callback'||route==='google-link-callback'||route==='email-link-callback'||route==='unlink-callback')return true; // Browser GET only; no ambient authentication.
   // Native bearer transport only. Browser cookies and Origin requests are
   // unsupported until the separate Web CSRF design.
   if(req.headers.origin!==undefined||req.headers.cookie!==undefined)throw new ForbiddenException();
   if(req.method==='POST'&&!req.is('application/json'))throw new UnsupportedMediaTypeException();
   if(route==='anonymous'||route==='invitation'||route==='recovery'||route==='google'||route==='web-google')return true;
  }
  const header=req.headers.authorization;
  if(typeof header!=='string'||!header.startsWith('Bearer ')||header.length>4103)throw new UnauthorizedException();
  const token=header.slice(7);
  if(this.runtime.mode.kind==='demo'){
   const supplied=Buffer.from(token),expected=Buffer.from(this.runtime.mode.token);
   if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected))throw new UnauthorizedException();
   req[ACTOR]=Object.freeze({kind:'demo',userId:DEMO_OWNER});return true;
  }
  const verifyToken=this.runtime.verifier();
  if(!verifyToken)throw new ServiceUnavailableException();
  try{
   const proof=await verifyToken(token);
   if(proof.userId===DEMO_OWNER)throw new UnauthorizedException();
   req[ACTOR]=Object.freeze({kind:'jwt',...proof});return true;
  }catch(e){
   if(e instanceof InvalidAccessTokenError||e instanceof UnauthorizedException)throw new UnauthorizedException();
   throw new ServiceUnavailableException();
  }
 }
 async withOwner<T>(req:AuthRequest,operation:(client:PoolClient,owner:string)=>Promise<T>):Promise<T>{
  const actor=req[ACTOR];
  if(!actor||(actor.kind==='demo')!==(this.runtime.mode.kind==='demo'))throw new UnauthorizedException();
  let client:PoolClient|undefined;
  try{
   client=await this.db.pool.connect();
   await client.query('BEGIN');
   await client.query("SET LOCAL lock_timeout='2s'");
   await client.query("SET LOCAL statement_timeout='5s'");
   if(actor.kind==='jwt'){
    const owner=await client.query('SELECT id FROM auth_users WHERE id=$1 FOR UPDATE',[actor.userId]);
    if(owner.rowCount!==1||actor.expiresAt<=Math.floor(Date.now()/1000))throw new UnauthorizedException();
    const live=await client.query("SELECT s.id FROM auth_sessions s JOIN auth_users u ON u.id=s.user_id WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND (s.delivery_deadline IS NULL OR s.delivery_confirmed_at IS NOT NULL) AND "+ACTIVE_APPROVED_SQL+" FOR UPDATE OF s",[actor.sessionId,actor.userId]);
    if(live.rowCount!==1||actor.expiresAt<=Math.floor(Date.now()/1000))throw new UnauthorizedException();
   }
   const result=await operation(client,actor.userId);
   await client.query('COMMIT');return result;
  }catch(e){
   if(client){try{await client.query('ROLLBACK');}catch{}}
   if(e instanceof HttpException)throw e;
   throw new ServiceUnavailableException();
  }
  finally{client?.release();}
 }
}
