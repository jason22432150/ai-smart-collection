'use strict';
// AUTH-02b internal credentials only. No HTTP routes or session issuance.
const {randomBytes}=require('node:crypto');
const argon2=require('argon2');
const POLICY=Object.freeze({type:argon2.argon2id,version:0x13,memoryCost:65536,timeCost:3,parallelism:1,hashLength:32});
const PHC=/^\$argon2id\$v=19\$m=65536,t=3,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/;
// Valid PHC for a public dummy string, not a real account or credential.
const DUMMY='$argon2id$v=19$m=65536,t=3,p=1$MDEyMzQ1Njc4OWFiY2RlZg$jVz37oQ1Xc6JL6nKZyCLV6N+v1mZj315c/6M9lUhY1k';
class InvalidEmailCredentialsError extends Error {
  constructor(){super('invalid_email_credentials');this.name='InvalidEmailCredentialsError';}
}
class EmailRegistrationRejectedError extends Error {
  constructor(){super('email_registration_rejected');this.name='EmailRegistrationRejectedError';}
}
class PasswordWorkBusyError extends Error {
  constructor(){super('password_work_busy');this.name='PasswordWorkBusyError';}
}
let activeWork=0;
async function boundedWork(fn){
  if(activeWork>=2)throw new PasswordWorkBusyError();
  activeWork++;
  try{return await fn();}finally{activeWork--;}
}
function normalizeEmail(input){
  if(typeof input!=='string'||input.length>320)throw new InvalidEmailCredentialsError();
  const email=input.trim().toLowerCase();
  if(email.length>254||!(/^[\x21-\x7e]+$/).test(email))throw new InvalidEmailCredentialsError();
  const parts=email.split('@');
  if(parts.length!==2)throw new InvalidEmailCredentialsError();
  const [local,domain]=parts;
  if(local.length>64||!(/^[a-z0-9!#$%&'*+\-/=?^_`{|}~]+(?:\.[a-z0-9!#$%&'*+\-/=?^_`{|}~]+)*$/).test(local))throw new InvalidEmailCredentialsError();
  const labels=domain.split('.');
  if(labels.length<2||labels.some(x=>!(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/).test(x)))throw new InvalidEmailCredentialsError();
  return email;
}
function validPassword(value){
  return typeof value==='string'&&value.length<=256&&value.isWellFormed()&&
    !value.includes('\0')&&[...value].length>=15&&[...value].length<=128&&Buffer.byteLength(value,'utf8')<=512;
}
function normalizeUsername(input){
  if(typeof input!=='string'||!(/^[a-zA-Z0-9_]{3,40}$/).test(input))throw new EmailRegistrationRejectedError();
  return input;
}
async function hashPassword(password){
  if(!validPassword(password))throw new InvalidEmailCredentialsError();
  return boundedWork(()=>argon2.hash(password,{...POLICY,salt:randomBytes(16)}));
}
async function verifyPassword(password,stored){
  if(!validPassword(password))return false;
  // Reject malformed or unexpectedly expensive database-controlled PHC values before invoking native code.
  const usable=typeof stored==='string'&&PHC.test(stored);
  const matches=await boundedWork(()=>argon2.verify(usable?stored:DUMMY,password));
  return usable&&matches;
}
/**
 * Creates an UNVERIFIED account atomically. Internal caller only.
 * Never link by primary_email or expose duplicate-account results to HTTP.
 * Future email activation must prove token possession AND password knowledge,
 * or replace the pending credential on the verified mailbox flow, to avoid pre-account takeover.
 */
async function registerEmailAccount(pool,input){
  let email,username;
  try{email=normalizeEmail(input?.email);username=normalizeUsername(input?.username);}
  catch{throw new EmailRegistrationRejectedError();}
  if(!validPassword(input?.password))throw new EmailRegistrationRejectedError();
  const hash=await hashPassword(input.password);
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const user=await client.query('INSERT INTO auth_users(username,primary_email) VALUES($1,$2) RETURNING id',[username,email]);
    const userId=user.rows[0].id;
    await client.query("INSERT INTO auth_identities(user_id,provider,provider_subject,password_hash) VALUES($1,'EMAIL',$2,$3)",[userId,email,hash]);
    await client.query('COMMIT');
    return Object.freeze({userId,email,requiresVerification:true});
  }catch(error){
    try{await client.query('ROLLBACK');}catch{}
    if(error.code==='23505')throw new EmailRegistrationRejectedError();
    throw error;
  }finally{client.release();}
}
/** Verifies credentials, but does NOT create a session or issue a bearer token. */
async function authenticateEmailPassword(pool,input){
  const email=normalizeEmail(input?.email);
  if(!validPassword(input?.password))throw new InvalidEmailCredentialsError();
  const found=await pool.query(
    "SELECT i.id,i.user_id,i.password_hash FROM auth_identities i WHERE i.provider='EMAIL' AND i.provider_subject=$1",
    [email]
  );
  const row=found.rows[0];
  const matches=await verifyPassword(input.password,row?.password_hash);
  if(!row||!matches)throw new InvalidEmailCredentialsError();
  // Recheck after slow KDF. Future session issuance must recheck in its transaction too.
  const current=await pool.query(
    "SELECT u.id FROM auth_users u JOIN auth_identities i ON i.user_id=u.id "+
    "WHERE i.id=$1 AND i.provider='EMAIL' AND i.provider_subject=$2 AND i.password_hash=$3 "+
    "AND u.status='ACTIVE' AND u.email_verified_at IS NOT NULL AND u.primary_email=$2",
    [row.id,email,row.password_hash]
  );
  if(current.rowCount!==1)throw new InvalidEmailCredentialsError();
  return Object.freeze({userId:current.rows[0].id});
}
module.exports={normalizeEmail,validPassword,hashPassword,verifyPassword,registerEmailAccount,authenticateEmailPassword,InvalidEmailCredentialsError,EmailRegistrationRejectedError,PasswordWorkBusyError};
