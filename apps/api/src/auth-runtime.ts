import {Injectable,OnModuleInit,OnModuleDestroy,NotFoundException} from '@nestjs/common';
import {DbService} from './db.service';
import {readAuthMode,PREVIEW_ISSUER,PREVIEW_AUDIENCE,PREVIEW_KID,PRIVATE_ISSUER,PRIVATE_AUDIENCE,PRIVATE_KID} from './auth-mode';
import {readGooglePreview,readWebGooglePreview,createGooglePreview} from './auth-google-preview';
import {readResetPreview,ResetPreview} from './auth-reset-preview';
import {readMailPreview} from './auth-mail-preview';
const {createEmailReauthService}=require('./auth-reauth.cjs');
const {createGoogleLinkService}=require('./auth-google-link.cjs');
const {createEmailLinkService}=require('./auth-email-link.cjs');
const {createUnlinkService}=require('./auth-unlink.cjs');
const {createPasswordChangeService}=require('./auth-password-change.cjs');
const {createAuthMailer}=require('./auth-mailer.cjs');
const {createInvitedEmailService}=require('./auth-invited-email.cjs');
const {connectAuthRedis}=require('./auth-redis-adapter.cjs');
const {createAccessTokenService}=require('./auth-access-token.cjs');
const {createSessionManager}=require('./auth-session-manager.cjs');
type Limiter={check:(action:string,input:{clientIp:string;subject:string})=>Promise<{allowed:boolean}>;close?:()=>void};
type TokenPair={userId:string;sessionId:string;refreshFamilyId:string;accessToken:string;refreshToken:string;expiresAt:string;accessExpiresAt:string;confirmBy:string};
type Tokens={
 verifyDetailed:(token:string)=>Promise<{userId:string;sessionId:string;expiresAt:number}>;
 verify:(token:string)=>Promise<{userId:string;sessionId:string}>;
 login:(input:{email:string;password:string;clientIp:string},options:{deviceLabel?:string})=>Promise<TokenPair>;
 loginOidc:(provider:'GOOGLE',input:{code?:string;state:string;clientBinding:string;clientIp:string;invitationToken?:string},options:{deviceLabel?:string})=>Promise<TokenPair>;
 refresh:(input:{refreshToken:string;clientIp:string})=>Promise<TokenPair>;
};
type Device={familyId:string;deviceLabel:string|null;createdAt:string;lastRefreshAt:string;expiresAt:string;current:boolean};
type Sessions={
 list:(input:{accessToken:string;clientIp:string;limit?:number;after?:string})=>Promise<{items:readonly Device[];nextCursor:string|null}>;
 revokeDevice:(input:{accessToken:string;clientIp:string;familyId:string})=>Promise<{accepted:boolean}>;
 logoutCurrent:(input:{accessToken:string;clientIp:string})=>Promise<{accepted:boolean}>;
 logoutAll:(input:{accessToken:string;clientIp:string})=>Promise<{accepted:boolean}>;
};
type GoogleLinkInput={accessToken:string;clientIp:string;grant:string;clientBinding:string};
type GoogleLink={begin:(input:GoogleLinkInput)=>Promise<{authorizationUrl:string;expiresAt:string}>;complete:(input:GoogleLinkInput&{state:string;code?:string})=>Promise<{userId:string;provider:'GOOGLE';requiresLogin:true}>};
type Reauth={issueLinkGoogle:(input:{accessToken:string;clientIp:string;password:string})=>Promise<{grant:string;expiresAt:string}>};
type EmailLinkInput={accessToken:string;clientIp:string;email:string;clientBinding:string};
type EmailLink={
 begin:(input:EmailLinkInput)=>Promise<{authorizationUrl:string;expiresAt:string}>;
 requestVerification:(input:EmailLinkInput&{state:string;code?:string})=>Promise<{accepted:boolean}>;
 activate:(input:{accessToken:string;clientIp:string;email:string;verificationToken:string;password:string})=>Promise<{userId:string;provider:'EMAIL';requiresLogin:true}>;
};
type UnlinkInput={accessToken:string;clientIp:string};
type UnlinkResult={userId:string;provider:'EMAIL'|'GOOGLE';requiresLogin:true};
type Unlink={
 unlinkGoogle:(input:UnlinkInput&{password:string})=>Promise<UnlinkResult>;
 beginUnlinkEmail:(input:UnlinkInput&{clientBinding:string})=>Promise<{authorizationUrl:string;expiresAt:string}>;
 completeUnlinkEmail:(input:UnlinkInput&{state:string;clientBinding:string;code?:string})=>Promise<UnlinkResult>;
};
type InviteService={
 requestVerification:(input:{email:string;invitationToken:string;clientIp:string})=>Promise<{accepted:boolean}>;
 activate:(input:{email:string;invitationToken:string;verificationToken?:string;username:string;password:string;clientIp:string})=>Promise<{userId:string;email:string;requiresVerification:boolean}>;
};
@Injectable()
export class AuthRuntime implements OnModuleInit,OnModuleDestroy {
 readonly mode=readAuthMode(process.env);
 private limiter:Limiter={check:async()=>({allowed:false})};
 private tokens:Tokens|null=null;
 private sessions:Sessions|null=null;
 private passwords:{change:(input:{accessToken:string;clientIp:string;currentPassword:string;newPassword:string})=>Promise<{accepted:true;requiresLogin:true}>}|null=null;
 private ready=false;
 private invites:InviteService|null=null;
 private recovery:ResetPreview|null=null;
 private emailLinkProvider:ReturnType<typeof createGooglePreview>|null=null;
 private emailLinkService:EmailLink|null=null;
 private unlinkProvider:ReturnType<typeof createGooglePreview>|null=null;
 private unlinkService:Unlink|null=null;
 private googleLinkProvider:ReturnType<typeof createGooglePreview>|null=null;
 private googleLinkService:GoogleLink|null=null;
 private reauth:Reauth|null=null;
 private googleService:ReturnType<typeof createGooglePreview>|null=null;
 private webGoogleService:ReturnType<typeof createGooglePreview>|null=null;
 private webGoogleTokens:Tokens|null=null;
 private webUnlinkService:Unlink|null=null;
 private webGoogleLinkService:GoogleLink|null=null;
 private webGoogleReauth:Reauth|null=null;
 private webEmailLinkService:EmailLink|null=null;
 constructor(private readonly db:DbService){}
 async onModuleInit(){
  const production=this.mode.kind==='private'?this.mode.config:null;
  const mail=production?production.smtp:readMailPreview(process.env,this.mode.kind==='jwt-preview'&&this.mode.http);
  const resetKey=production?production.mailKey:readResetPreview(process.env,mail!==null);
  const googleConfig=production?(production.nativeGoogle?{...production.nativeGoogle,relay:true,privateMode:true as const}:null):readGooglePreview(process.env,this.mode.kind==='jwt-preview'&&this.mode.http);
  const webGoogleConfig=production?(production.webGoogle?{...production.webGoogle,relay:false,web:true as const,privateMode:true as const}:null):readWebGooglePreview(process.env,this.mode.kind==='jwt-preview'&&this.mode.http,googleConfig);
  if(this.mode.kind==='demo')return;
  const m=this.mode;
  const issuer=production?PRIVATE_ISSUER:PREVIEW_ISSUER,audience=production?PRIVATE_AUDIENCE:PREVIEW_AUDIENCE,kid=production?PRIVATE_KID:PREVIEW_KID;
  if(m.http){
   try{this.limiter=await connectAuthRedis({url:m.redisUrl,secret:m.rateSecret,namespace:production?'private-http':'preview-http',allowPlaintext:true});}
   catch{throw Error('auth_preview_redis_unavailable');}
  }
  try{
   if(googleConfig)this.googleService=createGooglePreview(this.db.pool,this.limiter,googleConfig);
   this.tokens=createAccessTokenService({pool:this.db.pool,limiter:this.limiter,issuer,audience,activeKid:kid,privateKey:m.privateKey,publicKeys:{[kid]:m.publicKey},oidcProviders:this.googleService?{GOOGLE:this.googleService}:null});
   if(webGoogleConfig){
    const webLinkProvider=createGooglePreview(this.db.pool,this.limiter,webGoogleConfig,'LINK_GOOGLE');
    this.webGoogleReauth=createEmailReauthService({pool:this.db.pool,limiter:this.limiter,accessTokens:this.tokens});
    this.webGoogleLinkService=createGoogleLinkService({pool:this.db.pool,limiter:this.limiter,accessTokens:this.tokens,google:webLinkProvider});
    const webUnlinkProvider=createGooglePreview(this.db.pool,this.limiter,webGoogleConfig,'UNLINK_EMAIL');
    this.webUnlinkService=createUnlinkService({pool:this.db.pool,limiter:this.limiter,accessTokens:this.tokens,google:webUnlinkProvider});
    this.webGoogleService=createGooglePreview(this.db.pool,this.limiter,webGoogleConfig);
    this.webGoogleTokens=createAccessTokenService({pool:this.db.pool,limiter:this.limiter,issuer,audience,activeKid:kid,privateKey:m.privateKey,publicKeys:{[kid]:m.publicKey},oidcProviders:{GOOGLE:this.webGoogleService}});
   }
   if(googleConfig?.relay){
    this.unlinkProvider=createGooglePreview(this.db.pool,this.limiter,googleConfig,'UNLINK_EMAIL');
    this.unlinkService=createUnlinkService({pool:this.db.pool,limiter:this.limiter,accessTokens:this.tokens,google:this.unlinkProvider});
    this.googleLinkProvider=createGooglePreview(this.db.pool,this.limiter,googleConfig,'LINK_GOOGLE');
    this.reauth=createEmailReauthService({pool:this.db.pool,limiter:this.limiter,accessTokens:this.tokens});
    this.googleLinkService=createGoogleLinkService({pool:this.db.pool,limiter:this.limiter,accessTokens:this.tokens,google:this.googleLinkProvider});
   }
   if(m.http){
    this.sessions=createSessionManager({pool:this.db.pool,limiter:this.limiter,accessTokens:this.tokens});
    this.passwords=createPasswordChangeService({pool:this.db.pool,limiter:this.limiter,accessTokens:this.tokens});
   }
   if(mail){const mailer=createAuthMailer(mail);if(webGoogleConfig){const provider=createGooglePreview(this.db.pool,this.limiter,webGoogleConfig,'LINK_EMAIL');this.webEmailLinkService=createEmailLinkService({pool:this.db.pool,limiter:this.limiter,accessTokens:this.tokens,google:provider,mailer});}if(googleConfig?.relay){this.emailLinkProvider=createGooglePreview(this.db.pool,this.limiter,googleConfig,'LINK_EMAIL');this.emailLinkService=createEmailLinkService({pool:this.db.pool,limiter:this.limiter,accessTokens:this.tokens,google:this.emailLinkProvider,mailer});}this.invites=createInvitedEmailService({pool:this.db.pool,limiter:this.limiter,mailer});if(resetKey){this.recovery=new ResetPreview(this.limiter,mailer,resetKey);this.recovery.start();}}
   if(production?.emailDelivery==='manual'){
    if(mail||googleConfig||webGoogleConfig)throw Error('invalid_manual_configuration');
    this.invites=createInvitedEmailService({pool:this.db.pool,limiter:this.limiter,manual:true});
   }
   this.ready=true;
  }catch{await this.recovery?.stop();this.limiter.close?.();throw Error('auth_preview_initialization_failed');}
 }
 get httpEnabled(){return this.mode.kind!=='demo'&&this.mode.http&&this.ready;}
 get manualInvitation(){return this.mode.kind==='private'&&this.mode.config.emailDelivery==='manual';}
 get invitationEnabled(){return this.httpEnabled&&this.invites!==null;}
 invitation(){if(!this.invitationEnabled||!this.invites)throw new NotFoundException();return this.invites;}
 get recoveryEnabled(){return this.httpEnabled&&this.recovery!==null;}
 resetPreview(){if(!this.recoveryEnabled||!this.recovery)throw new NotFoundException();return this.recovery;}
 get googleEnabled(){return this.httpEnabled&&this.googleService!==null;}
 get webGoogleEnabled(){return this.httpEnabled&&this.webGoogleService!==null&&this.webGoogleTokens!==null;}
 webGoogle(){if(!this.webGoogleEnabled||!this.webGoogleService||!this.webGoogleTokens)throw new NotFoundException();return {provider:this.webGoogleService,tokens:this.webGoogleTokens};}
 get googleRelayEnabled(){return this.googleEnabled&&this.googleService?.relay===true;}
 google(){if(!this.googleEnabled||!this.googleService)throw new NotFoundException();return this.googleService;}
 get googleLinkEnabled(){return this.googleRelayEnabled&&this.googleLinkService!==null&&this.reauth!==null&&this.googleLinkProvider!==null;}
 googleLink(){if(!this.googleLinkEnabled||!this.googleLinkService||!this.reauth||!this.googleLinkProvider)throw new NotFoundException();return {link:this.googleLinkService,reauth:this.reauth,provider:this.googleLinkProvider};}
 get webEmailLinkEnabled(){return this.webGoogleEnabled&&this.webEmailLinkService!==null;}
 webEmailLink(){if(!this.webEmailLinkEnabled||!this.webEmailLinkService)throw new NotFoundException();return this.webEmailLinkService;}
 get emailLinkEnabled(){return this.googleRelayEnabled&&this.emailLinkService!==null&&this.emailLinkProvider!==null;}
 emailLink(){if(!this.emailLinkEnabled||!this.emailLinkService||!this.emailLinkProvider)throw new NotFoundException();return {link:this.emailLinkService,provider:this.emailLinkProvider};}
 get webGoogleLinkEnabled(){return this.webGoogleEnabled&&this.webGoogleLinkService!==null&&this.webGoogleReauth!==null;}
 webGoogleLink(){if(!this.webGoogleLinkEnabled||!this.webGoogleLinkService||!this.webGoogleReauth)throw new NotFoundException();return {link:this.webGoogleLinkService,reauth:this.webGoogleReauth};}
 get webUnlinkEnabled(){return this.webGoogleEnabled&&this.webUnlinkService!==null;}
 webUnlink(){if(!this.webUnlinkEnabled||!this.webUnlinkService)throw new NotFoundException();return this.webUnlinkService;}
 get unlinkEnabled(){return this.googleRelayEnabled&&this.unlinkService!==null&&this.unlinkProvider!==null;}
 unlink(){if(!this.unlinkEnabled||!this.unlinkService||!this.unlinkProvider)throw new NotFoundException();return {service:this.unlinkService,provider:this.unlinkProvider};}
 passwordChange(){if(!this.httpEnabled||!this.passwords)throw new NotFoundException();return this.passwords;}
 verifier(){return this.tokens?.verifyDetailed??null;}
 http(){
  if(!this.httpEnabled||!this.tokens||!this.sessions)throw new NotFoundException();
  return {tokens:this.tokens,sessions:this.sessions};
 }
 async onModuleDestroy(){this.ready=false;try{await this.recovery?.stop();}finally{this.limiter.close?.();}}
}
