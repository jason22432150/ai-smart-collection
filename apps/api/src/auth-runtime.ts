import {Injectable,OnModuleInit,OnModuleDestroy,NotFoundException} from '@nestjs/common';
import {DbService} from './db.service';
import {readAuthMode,PREVIEW_ISSUER,PREVIEW_AUDIENCE,PREVIEW_KID} from './auth-mode';
const {connectAuthRedis}=require('./auth-redis-adapter.cjs');
const {createAccessTokenService}=require('./auth-access-token.cjs');
const {createSessionManager}=require('./auth-session-manager.cjs');
type Limiter={check:(action:string,input:{clientIp:string;subject:string})=>Promise<{allowed:boolean}>;close?:()=>void};
type TokenPair={userId:string;sessionId:string;refreshFamilyId:string;accessToken:string;refreshToken:string;expiresAt:string;accessExpiresAt:string;confirmBy:string};
type Tokens={
 verifyDetailed:(token:string)=>Promise<{userId:string;sessionId:string;expiresAt:number}>;
 verify:(token:string)=>Promise<{userId:string;sessionId:string}>;
 login:(input:{email:string;password:string;clientIp:string},options:{deviceLabel?:string})=>Promise<TokenPair>;
 refresh:(input:{refreshToken:string;clientIp:string})=>Promise<TokenPair>;
};
type Sessions={
 logoutCurrent:(input:{accessToken:string;clientIp:string})=>Promise<{accepted:boolean}>;
 logoutAll:(input:{accessToken:string;clientIp:string})=>Promise<{accepted:boolean}>;
};
@Injectable()
export class AuthRuntime implements OnModuleInit,OnModuleDestroy {
 readonly mode=readAuthMode(process.env);
 private limiter:Limiter={check:async()=>({allowed:false})};
 private tokens:Tokens|null=null;
 private sessions:Sessions|null=null;
 private ready=false;
 constructor(private readonly db:DbService){}
 async onModuleInit(){
  if(this.mode.kind==='demo')return;
  const m=this.mode;
  if(m.http){
   try{this.limiter=await connectAuthRedis({url:m.redisUrl,secret:m.rateSecret,namespace:'preview-http',allowPlaintext:true});}
   catch{throw Error('auth_preview_redis_unavailable');}
  }
  try{
   this.tokens=createAccessTokenService({pool:this.db.pool,limiter:this.limiter,issuer:PREVIEW_ISSUER,audience:PREVIEW_AUDIENCE,activeKid:PREVIEW_KID,privateKey:m.privateKey,publicKeys:{[PREVIEW_KID]:m.publicKey}});
   if(m.http)this.sessions=createSessionManager({pool:this.db.pool,limiter:this.limiter,accessTokens:this.tokens});
   this.ready=true;
  }catch{this.limiter.close?.();throw Error('auth_preview_initialization_failed');}
 }
 get httpEnabled(){return this.mode.kind==='jwt-preview'&&this.mode.http&&this.ready;}
 verifier(){return this.tokens?.verifyDetailed??null;}
 http(){
  if(!this.httpEnabled||!this.tokens||!this.sessions)throw new NotFoundException();
  return {tokens:this.tokens,sessions:this.sessions};
 }
 onModuleDestroy(){this.ready=false;this.limiter.close?.();}
}
