import {Body,Controller,Get,Post,HttpCode,Req,BadRequestException,UnauthorizedException,ServiceUnavailableException,HttpException,ConflictException,NotFoundException,Query,Header} from '@nestjs/common';
import {AuthContext} from './auth-context';
import type {AuthRequest} from './auth-context';
import {AuthRuntime} from './auth-runtime';
import {AuthHttpRoute} from './auth-http-policy';
const {PasswordChangeRejectedError}=require('./auth-password-change.cjs');
const {UnlinkRejectedError}=require('./auth-unlink.cjs');
const {EmailLinkRejectedError}=require('./auth-email-link.cjs');
const {ReauthRejectedError}=require('./auth-reauth.cjs');
const {GoogleLinkRejectedError}=require('./auth-google-link.cjs');
const {OidcAttemptRejectedError,OidcAttemptPendingError}=require('./auth-oidc-attempt.cjs');
const {GoogleOidcRejectedError}=require('./auth-google-oidc.cjs');
const {OidcLoginRejectedError}=require('./auth-oidc-login.cjs');
const {InvalidPasswordResetError}=require('./auth-password-reset.cjs');
const {InvitedEmailRejectedError}=require('./auth-invited-email.cjs');
const {InvalidEmailCredentialsError}=require('./auth-email-password.cjs');
const {InvalidRefreshSessionError}=require('./auth-session.cjs');
const {SessionManagementRejectedError}=require('./auth-session-manager.cjs');
function bodyFields(value:unknown,allowed:string[]):Record<string,unknown>{
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!allowed.includes(k)))throw new BadRequestException('invalid request body');
 return value as Record<string,unknown>;
}
function field(value:unknown,max:number):string{
 if(typeof value!=='string'||value.length>max||value.includes('\0'))throw new BadRequestException('invalid request body');
 return value;
}
const {requestClientIp}=require('./auth-private-gateway.cjs') as {requestClientIp:(req:AuthRequest)=>string|undefined};
function ip(req:AuthRequest):string{
 // Only the gateway middleware can establish a validated forwarded identity.
 const value=requestClientIp(req);if(!value)throw new ServiceUnavailableException();return value;
}
async function safe<T>(fn:()=>Promise<T>):Promise<T>{
 try{return await fn();}catch(e){
  if(e instanceof HttpException)throw e;
  if(e instanceof OidcAttemptPendingError)throw new ConflictException('authorization_pending');
  if(e instanceof InvalidEmailCredentialsError||e instanceof InvalidRefreshSessionError||e instanceof SessionManagementRejectedError||e instanceof InvitedEmailRejectedError||e instanceof InvalidPasswordResetError||e instanceof OidcAttemptRejectedError||e instanceof GoogleOidcRejectedError||e instanceof OidcLoginRejectedError||e instanceof ReauthRejectedError||e instanceof GoogleLinkRejectedError||e instanceof EmailLinkRejectedError||e instanceof UnlinkRejectedError||e instanceof PasswordChangeRejectedError)throw new UnauthorizedException();
  throw new ServiceUnavailableException();
 }
}
@Controller('auth')
export class AuthController {
 constructor(private readonly runtime:AuthRuntime,private readonly auth:AuthContext){}
 @Post('invite/email/request')
 @HttpCode(202)
 @AuthHttpRoute('invitation')
 async inviteRequest(@Req() req:AuthRequest,@Body() raw:unknown){
  if(this.runtime.manualInvitation)throw new NotFoundException();
  const b=bodyFields(raw,['email','invitationToken']);
  const email=field(b.email,254),invitationToken=field(b.invitationToken,256);
  return safe(()=>this.runtime.invitation().requestVerification({email,invitationToken,clientIp:ip(req)}));
 }
 @Post('invite/email/activate')
 @HttpCode(200)
 @AuthHttpRoute('invitation')
 async inviteActivate(@Req() req:AuthRequest,@Body() raw:unknown){
  const manual=this.runtime.manualInvitation;
  const b=bodyFields(raw,manual?['email','invitationToken','username','password']:['email','invitationToken','verificationToken','username','password']);
  const email=field(b.email,254),invitationToken=field(b.invitationToken,256),verificationToken=manual?undefined:field(b.verificationToken,256),username=field(b.username,40),password=field(b.password,512);
  return safe(()=>this.runtime.invitation().activate({email,invitationToken,verificationToken,username,password,clientIp:ip(req)}));
 }
 @Post('password/forgot')
 @HttpCode(202)
 @AuthHttpRoute('recovery')
 async forgot(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['email']);
  return safe(()=>this.runtime.resetPreview().request(field(b.email,254),ip(req)));
 }
 @Post('password/reset')
 @HttpCode(200)
 @AuthHttpRoute('recovery')
 async reset(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['resetToken','password']);
  return safe(()=>this.runtime.resetPreview().reset(field(b.resetToken,256),field(b.password,512),ip(req)));
 }
 @Post('password/change')
 @HttpCode(200)
 @AuthHttpRoute('authenticated')
 async changePassword(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['currentPassword','newPassword']);
  return safe(()=>this.runtime.passwordChange().change({currentPassword:field(b.currentPassword,512),newPassword:field(b.newPassword,512),accessToken:req.headers.authorization!.slice(7),clientIp:ip(req)}));
 }
 @Post('web/google/begin')
 @HttpCode(200)
 @AuthHttpRoute('web-google')
 async webGoogleBegin(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['clientBinding']);
  return safe(()=>this.runtime.webGoogle().provider.begin({clientBinding:field(b.clientBinding,43),clientIp:ip(req)}));
 }
 @Post('web/google/complete')
 @HttpCode(200)
 @AuthHttpRoute('web-google')
 async webGoogleComplete(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['code','state','clientBinding','invitationToken']);
  const code=field(b.code,4096),state=field(b.state,43),clientBinding=field(b.clientBinding,43);
  const invitationToken=b.invitationToken===undefined?undefined:field(b.invitationToken,256);
  return safe(()=>this.runtime.webGoogle().tokens.loginOidc('GOOGLE',{code,state,clientBinding,invitationToken,clientIp:ip(req)},{deviceLabel:'Web browser'}));
 }
 @Post('google/begin')
 @HttpCode(200)
 @AuthHttpRoute('google')
 async googleBegin(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['clientBinding']);
  return safe(()=>this.runtime.google().begin({clientBinding:field(b.clientBinding,43),clientIp:ip(req)}));
 }
 @Get('google/callback')
 @AuthHttpRoute('google-callback')
 @Header('Content-Type','text/html; charset=utf-8')
 @Header('Referrer-Policy','no-referrer')
 @Header('Content-Security-Policy',"default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
 @Header('X-Content-Type-Options','nosniff')
 @Header('X-Frame-Options','DENY')
 async googleCallback(@Req() req:AuthRequest,@Query() q:Record<string,unknown>){
  return this.captureCallback(req,q,this.runtime.google());
 }
 private async captureCallback(req:AuthRequest,q:Record<string,unknown>,provider:{capture:(input:{state:string;code?:string;cancelled:boolean;clientIp:string})=>Promise<{accepted:boolean}>}){
  // No reflected input or automatic external redirects. State is unguessable;
  // only the original client binding can redeem a captured code.
  const state=field(q.state,43);
  if(Object.keys(q).some(k=>!['state','code','error','error_description','scope','authuser','prompt','hd','iss'].includes(k)||typeof q[k]!=='string'))throw new BadRequestException('invalid callback');
  if((q.code===undefined)===(q.error===undefined))throw new BadRequestException('invalid callback');
  if(q.error!==undefined)field(q.error,128);
  const code=q.code===undefined?undefined:field(q.code,4096);
  await safe(()=>provider.capture({state,code,cancelled:q.error!==undefined,clientIp:ip(req)}));
  return '<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>返回 AI 智慧收藏</title><p>授權程序已返回，請回到 App 繼續。</p><p><a href="aismartcollection://oauth/return">返回 App</a></p></html>';
 }
 @Post('google/complete')
 @HttpCode(200)
 @AuthHttpRoute('google')
 async googleComplete(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['code','state','clientBinding','invitationToken','deviceLabel']);
  const relay=this.runtime.google().relay;
  if(relay&&b.code!==undefined)throw new BadRequestException('code not accepted in relay mode');
  const code=relay?undefined:field(b.code,4096),state=field(b.state,43),clientBinding=field(b.clientBinding,43);
  const invitationToken=b.invitationToken===undefined?undefined:field(b.invitationToken,256);
  const deviceLabel=b.deviceLabel===undefined?undefined:field(b.deviceLabel,120);
  return safe(()=>this.runtime.http().tokens.loginOidc('GOOGLE',{code,state,clientBinding,invitationToken,clientIp:ip(req)},{deviceLabel}));
 }
 @Post('web/link/google/reauth')
 @HttpCode(200)
 @AuthHttpRoute('web-google-link')
 async webReauthGoogle(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['password']);
  return safe(()=>this.runtime.webGoogleLink().reauth.issueLinkGoogle({password:field(b.password,512),accessToken:req.headers.authorization!.slice(7),clientIp:ip(req)}));
 }
 @Post('web/link/google/begin')
 @HttpCode(200)
 @AuthHttpRoute('web-google-link')
 async webBeginLinkGoogle(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['grant','clientBinding']);
  return safe(()=>this.runtime.webGoogleLink().link.begin({grant:field(b.grant,43),clientBinding:field(b.clientBinding,43),accessToken:req.headers.authorization!.slice(7),clientIp:ip(req)}));
 }
 @Post('web/link/google/complete')
 @HttpCode(200)
 @AuthHttpRoute('web-google-link')
 async webCompleteLinkGoogle(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['grant','clientBinding','state','code']);
  return safe(()=>this.runtime.webGoogleLink().link.complete({grant:field(b.grant,43),clientBinding:field(b.clientBinding,43),state:field(b.state,43),code:field(b.code,4096),accessToken:req.headers.authorization!.slice(7),clientIp:ip(req)}));
 }
 @Post('link/google/reauth')
 @HttpCode(200)
 @AuthHttpRoute('google-link')
 async reauthGoogle(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['password']);
  const password=field(b.password,512);
  return safe(()=>this.runtime.googleLink().reauth.issueLinkGoogle({password,accessToken:req.headers.authorization!.slice(7),clientIp:ip(req)}));
 }
 @Post('link/google/begin')
 @HttpCode(200)
 @AuthHttpRoute('google-link')
 async beginLinkGoogle(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['grant','clientBinding']);
  const grant=field(b.grant,43),clientBinding=field(b.clientBinding,43);
  return safe(()=>this.runtime.googleLink().link.begin({grant,clientBinding,accessToken:req.headers.authorization!.slice(7),clientIp:ip(req)}));
 }
 @Get('link/google/callback')
 @AuthHttpRoute('google-link-callback')
 @Header('Content-Type','text/html; charset=utf-8')
 @Header('Referrer-Policy','no-referrer')
 @Header('Content-Security-Policy',"default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
 @Header('X-Content-Type-Options','nosniff')
 @Header('X-Frame-Options','DENY')
 async googleLinkCallback(@Req() req:AuthRequest,@Query() q:Record<string,unknown>){
  return this.captureCallback(req,q,this.runtime.googleLink().provider);
 }
 @Post('link/google/complete')
 @HttpCode(200)
 @AuthHttpRoute('google-link')
 async completeLinkGoogle(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['grant','clientBinding','state']);
  const grant=field(b.grant,43),clientBinding=field(b.clientBinding,43),state=field(b.state,43);
  return safe(()=>this.runtime.googleLink().link.complete({grant,clientBinding,state,accessToken:req.headers.authorization!.slice(7),clientIp:ip(req)}));
 }
 @Post('web/link/email/begin')
 @HttpCode(200)
 @AuthHttpRoute('web-email-link')
 async webBeginLinkEmail(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['email','clientBinding']);
  return safe(()=>this.runtime.webEmailLink().begin({email:field(b.email,254),clientBinding:field(b.clientBinding,43),accessToken:req.headers.authorization!.slice(7),clientIp:ip(req)}));
 }
 @Post('web/link/email/request')
 @HttpCode(202)
 @AuthHttpRoute('web-email-link')
 async webRequestLinkEmail(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['email','state','clientBinding','code']);
  return safe(()=>this.runtime.webEmailLink().requestVerification({email:field(b.email,254),state:field(b.state,43),clientBinding:field(b.clientBinding,43),code:field(b.code,4096),accessToken:req.headers.authorization!.slice(7),clientIp:ip(req)}));
 }
 @Post('web/link/email/activate')
 @HttpCode(200)
 @AuthHttpRoute('web-email-link')
 async webActivateLinkEmail(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['email','verificationToken','password']);
  return safe(()=>this.runtime.webEmailLink().activate({email:field(b.email,254),verificationToken:field(b.verificationToken,43),password:field(b.password,512),accessToken:req.headers.authorization!.slice(7),clientIp:ip(req)}));
 }
 @Post('link/email/begin')
 @HttpCode(200)
 @AuthHttpRoute('email-link')
 async beginLinkEmail(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['email','clientBinding']);
  const email=field(b.email,254),clientBinding=field(b.clientBinding,43);
  return safe(()=>this.runtime.emailLink().link.begin({email,clientBinding,accessToken:req.headers.authorization!.slice(7),clientIp:ip(req)}));
 }
 @Get('link/email/callback')
 @AuthHttpRoute('email-link-callback')
 @Header('Content-Type','text/html; charset=utf-8')
 @Header('Referrer-Policy','no-referrer')
 @Header('Content-Security-Policy',"default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
 @Header('X-Content-Type-Options','nosniff')
 @Header('X-Frame-Options','DENY')
 async emailLinkCallback(@Req() req:AuthRequest,@Query() q:Record<string,unknown>){
  return this.captureCallback(req,q,this.runtime.emailLink().provider);
 }
 @Post('link/email/request')
 @HttpCode(202)
 @AuthHttpRoute('email-link')
 async requestLinkEmail(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['email','state','clientBinding']);
  const email=field(b.email,254),state=field(b.state,43),clientBinding=field(b.clientBinding,43);
  return safe(()=>this.runtime.emailLink().link.requestVerification({email,state,clientBinding,accessToken:req.headers.authorization!.slice(7),clientIp:ip(req)}));
 }
 @Post('link/email/activate')
 @HttpCode(200)
 @AuthHttpRoute('email-link')
 async activateLinkEmail(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['email','verificationToken','password']);
  const email=field(b.email,254),verificationToken=field(b.verificationToken,43),password=field(b.password,512);
  return safe(()=>this.runtime.emailLink().link.activate({email,verificationToken,password,accessToken:req.headers.authorization!.slice(7),clientIp:ip(req)}));
 }
 @Post('web/unlink/google')
 @HttpCode(200)
 @AuthHttpRoute('web-unlink')
 async webUnlinkGoogle(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['password']);
  return safe(()=>this.runtime.webUnlink().unlinkGoogle({password:field(b.password,512),accessToken:req.headers.authorization!.slice(7),clientIp:ip(req)}));
 }
 @Post('web/unlink/email/begin')
 @HttpCode(200)
 @AuthHttpRoute('web-unlink')
 async webBeginUnlinkEmail(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['clientBinding']);
  return safe(()=>this.runtime.webUnlink().beginUnlinkEmail({clientBinding:field(b.clientBinding,43),accessToken:req.headers.authorization!.slice(7),clientIp:ip(req)}));
 }
 @Post('web/unlink/email/complete')
 @HttpCode(200)
 @AuthHttpRoute('web-unlink')
 async webCompleteUnlinkEmail(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['state','clientBinding','code']);
  return safe(()=>this.runtime.webUnlink().completeUnlinkEmail({state:field(b.state,43),clientBinding:field(b.clientBinding,43),code:field(b.code,4096),accessToken:req.headers.authorization!.slice(7),clientIp:ip(req)}));
 }
 @Post('unlink/google')
 @HttpCode(200)
 @AuthHttpRoute('unlink')
 async unlinkGoogle(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['password']);
  const password=field(b.password,512);
  return safe(()=>this.runtime.unlink().service.unlinkGoogle({password,accessToken:req.headers.authorization!.slice(7),clientIp:ip(req)}));
 }
 @Post('unlink/email/begin')
 @HttpCode(200)
 @AuthHttpRoute('unlink')
 async beginUnlinkEmail(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['clientBinding']);
  return safe(()=>this.runtime.unlink().service.beginUnlinkEmail({clientBinding:field(b.clientBinding,43),accessToken:req.headers.authorization!.slice(7),clientIp:ip(req)}));
 }
 @Get('unlink/email/callback')
 @AuthHttpRoute('unlink-callback')
 @Header('Content-Type','text/html; charset=utf-8')
 @Header('Referrer-Policy','no-referrer')
 @Header('Content-Security-Policy',"default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
 @Header('X-Content-Type-Options','nosniff')
 @Header('X-Frame-Options','DENY')
 async unlinkEmailCallback(@Req() req:AuthRequest,@Query() q:Record<string,unknown>){
  return this.captureCallback(req,q,this.runtime.unlink().provider);
 }
 @Post('unlink/email/complete')
 @HttpCode(200)
 @AuthHttpRoute('unlink')
 async completeUnlinkEmail(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['state','clientBinding']);
  return safe(()=>this.runtime.unlink().service.completeUnlinkEmail({state:field(b.state,43),clientBinding:field(b.clientBinding,43),accessToken:req.headers.authorization!.slice(7),clientIp:ip(req)}));
 }
 @Post('login')
 @HttpCode(200)
 @AuthHttpRoute('anonymous')
 async login(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['email','password','deviceLabel']);
  const email=field(b.email,254),password=field(b.password,512);
  const deviceLabel=b.deviceLabel===undefined?undefined:field(b.deviceLabel,120);
  return safe(()=>this.runtime.http().tokens.login({email,password,clientIp:ip(req)},{deviceLabel}));
 }
 @Post('refresh')
 @HttpCode(200)
 @AuthHttpRoute('anonymous')
 async refresh(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['refreshToken']);
  const refreshToken=field(b.refreshToken,256);
  return safe(()=>this.runtime.http().tokens.refresh({refreshToken,clientIp:ip(req)}));
 }
 @Get('sessions')
 @AuthHttpRoute('authenticated')
 async listSessions(@Req() req:AuthRequest,@Query() query:Record<string,unknown>){
  if(Object.keys(query).some(k=>!['limit','after'].includes(k)))throw new BadRequestException('invalid query');
  const rawLimit=query.limit===undefined?'50':field(query.limit,3);
  if(!/^[1-9][0-9]{0,2}$/.test(rawLimit)||Number(rawLimit)>100)throw new BadRequestException('invalid limit');
  const after=query.after===undefined?undefined:field(query.after,36);
  if(after!==undefined&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(after))throw new BadRequestException('invalid cursor');
  return safe(()=>this.runtime.http().sessions.list({accessToken:req.headers.authorization!.slice(7),clientIp:ip(req),limit:Number(rawLimit),after}));
 }
 @Post('sessions/revoke')
 @HttpCode(200)
 @AuthHttpRoute('authenticated')
 async revokeDevice(@Req() req:AuthRequest,@Body() raw:unknown){
  const b=bodyFields(raw,['familyId']);
  const familyId=field(b.familyId,36);
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(familyId))throw new BadRequestException('invalid device');
  return safe(()=>this.runtime.http().sessions.revokeDevice({accessToken:req.headers.authorization!.slice(7),clientIp:ip(req),familyId}));
 }
 @Post('logout')
 @HttpCode(200)
 @AuthHttpRoute('authenticated')
 async logout(@Req() req:AuthRequest,@Body() raw:unknown){
  bodyFields(raw,[]);
  return safe(()=>this.runtime.http().sessions.logoutCurrent({accessToken:req.headers.authorization!.slice(7),clientIp:ip(req)}));
 }
 @Post('logout-all')
 @HttpCode(200)
 @AuthHttpRoute('authenticated')
 async logoutAll(@Req() req:AuthRequest,@Body() raw:unknown){
  bodyFields(raw,[]);
  return safe(()=>this.runtime.http().sessions.logoutAll({accessToken:req.headers.authorization!.slice(7),clientIp:ip(req)}));
 }
}
@Controller('me')
export class MeController {
 constructor(private readonly auth:AuthContext){}
 @Get()
 @AuthHttpRoute('authenticated')
 async me(@Req() req:AuthRequest){
  return this.auth.withOwner(req,async(c,owner)=>{
   const q=await c.query('SELECT id AS "userId",username,primary_email AS email FROM auth_users WHERE id=$1',[owner]);
   if(q.rowCount!==1)throw new UnauthorizedException();
   const identities=await c.query("SELECT provider FROM auth_identities WHERE user_id=$1 AND provider IN ('EMAIL','GOOGLE') ORDER BY provider",[owner]);
   return {data:{...q.rows[0],providers:identities.rows.map(x=>x.provider)}};
  });
 }
}
