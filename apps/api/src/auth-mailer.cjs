'use strict';
// Internal, purpose-limited SMTP transport. Never expose transport or raw errors.
const nodemailer=require('nodemailer');
const {normalizeEmail}=require('./auth-email-password.cjs');
const {isIP}=require('node:net');
class AuthMailDeliveryError extends Error{
  constructor(){super('auth_mail_delivery_unconfirmed');this.name='AuthMailDeliveryError';}
}
const templates=Object.freeze({
  LINK_EMAIL_VERIFY:Object.freeze({subject:'AI 智慧收藏：連結信箱驗證',intro:'請在你本人發起的帳號連結流程輸入以下信箱驗證碼，並設定密碼。'}),
  INVITE_VERIFY:Object.freeze({subject:'AI 智慧收藏：私人邀請驗證',intro:'請在私人邀請註冊流程輸入以下信箱驗證碼，並由你本人設定帳號與密碼。'}),
  EMAIL_VERIFY:Object.freeze({subject:'AI 智慧收藏：驗證電子郵件',intro:'請在 AI 智慧收藏 App 輸入以下驗證碼，並由你本人設定最終密碼。'}),
  PASSWORD_RESET:Object.freeze({subject:'AI 智慧收藏：重設密碼',intro:'請在 AI 智慧收藏 App 輸入以下重設碼，並設定新密碼。'})
});
function createAuthMailer(config={}){
  const {host,port=465,user,password,from,mode=port===465?'implicit':port===587?'starttls':null}=config;
  if(typeof host!=='string'||host.length>253||isIP(host)||!host.split('.').every(x=>/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(x))||
     !Number.isInteger(port)||port<1||port>65535||!['implicit','starttls'].includes(mode)||typeof user!=='string'||!user||user.length>512||/[\r\n\0]/.test(user)||
     typeof password!=='string'||!password||password.length>4096||/[\r\n\0]/.test(password))throw new TypeError('invalid_auth_smtp_configuration');
  let sender;
  try{sender=normalizeEmail(from);}catch{throw new TypeError('invalid_auth_smtp_configuration');}
  const transport=nodemailer.createTransport({
    host,port,secure:mode==='implicit',requireTLS:mode==='starttls',
    auth:{user,pass:password},tls:{servername:host,minVersion:'TLSv1.2',rejectUnauthorized:true},
    pool:false,connectionTimeout:5000,greetingTimeout:5000,socketTimeout:10000,
    disableFileAccess:true,disableUrlAccess:true,logger:false,debug:false
  });
  let active=0;
  return Object.freeze({
    async send(purpose,envelope){
      if(!Object.hasOwn(templates,purpose)||!envelope||typeof envelope.token!=='string'||
         !/^[A-Za-z0-9_-]{43}$/.test(envelope.token))throw new TypeError('invalid_auth_mail_envelope');
      let to;
      try{to=normalizeEmail(envelope.targetEmail);}catch{throw new TypeError('invalid_auth_mail_envelope');}
      const expiry=Date.parse(envelope.expiresAt);
      const now=Date.now();
      if(!Number.isFinite(expiry)||expiry<=now||expiry>now+60*60*1000+5000)throw new TypeError('invalid_auth_mail_envelope');
      if(active>=4)throw new AuthMailDeliveryError();
      active++;
      try{
        const t=templates[purpose];
        const info=await transport.sendMail({
          from:{address:sender,name:'AI 智慧收藏'},
          to:{address:to,name:''},
          envelope:{from:sender,to:[to]},
          subject:t.subject,
          text:t.intro+'\n\n'+envelope.token+'\n\n有效期限（UTC）：'+new Date(expiry).toISOString()+
            '\n請勿將驗證碼分享給他人。如果不是你提出的要求，請忽略此郵件。\n',
          disableFileAccess:true,disableUrlAccess:true
        });
        if(!Array.isArray(info.accepted)||info.accepted.length!==1||info.accepted[0]!==to||
           !Array.isArray(info.rejected)||info.rejected.length!==0)throw new AuthMailDeliveryError();
        // SMTP acceptance is not a delivery receipt. Never return the token,
        // provider response, address or message content.
        return Object.freeze({accepted:true});
      }catch{throw new AuthMailDeliveryError();}
      finally{active--;}
    }
  });
}
module.exports={createAuthMailer,AuthMailDeliveryError};
