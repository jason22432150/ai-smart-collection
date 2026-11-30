import {CanActivate,ExecutionContext,Injectable,HttpException,UnauthorizedException,ServiceUnavailableException} from '@nestjs/common';
import {timingSafeEqual} from 'node:crypto';
import type {Request} from 'express';
import type {PoolClient} from 'pg';
import {DbService} from './db.service';
import {HealthController} from './health.controller';
import {readAuthMode,DEMO_OWNER,PREVIEW_ISSUER,PREVIEW_AUDIENCE,PREVIEW_KID} from './auth-mode';
const {createAccessTokenService,InvalidAccessTokenError}=require('./auth-access-token.cjs');
const {ACTIVE_APPROVED_SQL}=require('./auth-eligibility.cjs') as {ACTIVE_APPROVED_SQL:string};
type Actor=Readonly<{kind:'demo';userId:string}|{kind:'jwt';userId:string;sessionId:string;expiresAt:number}>;
const ACTOR:unique symbol=Symbol('verifiedActor');
export type AuthRequest=Request&{[ACTOR]?:Actor};
@Injectable()
export class AuthContext implements CanActivate {
 private readonly mode=readAuthMode(process.env);
 private readonly verifyToken:((token:string)=>Promise<{userId:string;sessionId:string;expiresAt:number}>)|null;
 constructor(private readonly db:DbService){
  const m=this.mode;
  // Only verification is exposed. All token issuance operations are unavailable
  // via HTTP in this preview, and its limiter denies issuance if called.
  this.verifyToken=m.kind==='jwt-preview'?createAccessTokenService({pool:db.pool,limiter:{check:async()=>({allowed:false})},issuer:PREVIEW_ISSUER,audience:PREVIEW_AUDIENCE,activeKid:PREVIEW_KID,privateKey:m.privateKey,publicKeys:{[PREVIEW_KID]:m.publicKey}}).verifyDetailed:null;
 }
 async canActivate(context:ExecutionContext):Promise<boolean>{
  const req=context.switchToHttp().getRequest<AuthRequest>();
  if(context.getClass()===HealthController&&req.method==='GET'&&req.path==='/health')return true;
  const header=req.headers.authorization;
  if(typeof header!=='string'||!header.startsWith('Bearer ')||header.length>4103)throw new UnauthorizedException();
  const token=header.slice(7);
  if(this.mode.kind==='demo'){
   const supplied=Buffer.from(token),expected=Buffer.from(this.mode.token);
   if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected))throw new UnauthorizedException();
   req[ACTOR]=Object.freeze({kind:'demo',userId:DEMO_OWNER});return true;
  }
  if(!this.verifyToken)throw new ServiceUnavailableException();
  try{
   const proof=await this.verifyToken(token);
   if(proof.userId===DEMO_OWNER)throw new UnauthorizedException();
   req[ACTOR]=Object.freeze({kind:'jwt',...proof});return true;
  }catch(e){
   if(e instanceof InvalidAccessTokenError||e instanceof UnauthorizedException)throw new UnauthorizedException();
   throw new ServiceUnavailableException();
  }
 }
 async withOwner<T>(req:AuthRequest,operation:(client:PoolClient,owner:string)=>Promise<T>):Promise<T>{
  const actor=req[ACTOR];
  if(!actor||(actor.kind==='demo')!==(this.mode.kind==='demo'))throw new UnauthorizedException();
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
