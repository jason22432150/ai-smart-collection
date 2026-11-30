// Explicit test-only mail transport configuration. Never derive SMTP config from requests.
export type MailPreviewConfig={host:string;port:number;mode:'implicit'|'starttls';user:string;password:string;from:string};
const fields=['HOST','PORT','MODE','USER','PASSWORD','FROM'] as const;
export function readMailPreview(env:NodeJS.ProcessEnv,httpEnabled:boolean):MailPreviewConfig|null{
 const flag=env.AUTH_PREVIEW_MAIL;
 if(flag!==undefined&&flag!=='true'&&flag!=='false')throw Error('invalid_preview_mail_flag');
 if(flag!=='true'){
  if(fields.some(k=>env['AUTH_PREVIEW_SMTP_'+k]!==undefined))throw Error('ambiguous_preview_mail_configuration');
  return null;
 }
 if(!httpEnabled||env.NODE_ENV!=='test')throw Error('invalid_preview_mail_mode');
 const host=env.AUTH_PREVIEW_SMTP_HOST,rawPort=env.AUTH_PREVIEW_SMTP_PORT,mode=env.AUTH_PREVIEW_SMTP_MODE,user=env.AUTH_PREVIEW_SMTP_USER,password=env.AUTH_PREVIEW_SMTP_PASSWORD,from=env.AUTH_PREVIEW_SMTP_FROM;
 if(!host||!rawPort||!/^\d{1,5}$/.test(rawPort)||!['implicit','starttls'].includes(mode??'')||!user||!password||!from)throw Error('invalid_preview_mail_configuration');
 const port=Number(rawPort);
 if(port<1||port>65535)throw Error('invalid_preview_mail_configuration');
 return {host,port,mode:mode as 'implicit'|'starttls',user,password,from};
}
