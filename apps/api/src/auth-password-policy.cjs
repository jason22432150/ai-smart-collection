'use strict';
// New credentials only. Never transform a password before hashing or verifying.
const blocklist=new Set(require('./auth-password-blocklist.cjs'));
const canonical=value=>value.normalize('NFKC').trim().toLowerCase();
function validPassword(value){
  return typeof value==='string'&&value.length<=256&&value.isWellFormed()&&
    !value.includes('\0')&&[...value].length>=15&&[...value].length<=128&&Buffer.byteLength(value,'utf8')<=512;
}
const examples=new Set([
  'correct horse battery staple','this is my password','thisismypassword',
  'password password','password123456789','iloveyouiloveyou',
  'ai smart collection','智慧收藏智慧收藏','密碼密碼密碼密碼密碼密碼密碼密碼'
].map(canonical));
const simpleRoots=new Set(['password','passwd','qwerty','admin','administrator','welcome','letmein','iloveyou','changeme','default','secret','login','123456','abc123','trustnoone','aismartcollection','ai智慧收藏','智慧收藏','密碼','密码','管理員','管理员']);
function compact(value){return canonical(value).replace(/[\s._@!#$%&*+\-]/gu,'');}
function repeated(value){
  const chars=[...value];
  if(chars.length<2)return true;
  for(let size=1;size<=Math.min(4,Math.floor(chars.length/2));size++){
    if(chars.every((c,i)=>c===chars[i%size]))return true;
  }
  return false;
}
function sequence(value){
  if(value.length<8||!(/^[a-z0-9]+$/).test(value))return false;
  const sequences=['0123456789','1234567890','9876543210','0987654321','abcdefghijklmnopqrstuvwxyz','zyxwvutsrqponmlkjihgfedcba','qwertyuiopasdfghjklzxcvbnm','mnbvcxzlkjhgfdsaqpoiuytrewq'];
  return sequences.some(s=>s.repeat(Math.ceil(value.length/s.length)+2).includes(value));
}
function weakNewPassword(value,context={}){
  if(!validPassword(value))return true;
  const normalized=canonical(value);
  const plain=compact(value);
  if(!normalized||!plain||blocklist.has(normalized)||examples.has(normalized)||repeated(plain)||sequence(plain))return true;
  // Compare whole password to a simple root with optional digit decoration.
  // Do not reject strong passphrases merely because they contain common words.
  const root=plain.replace(/^[0-9]+|[0-9]+$/g,'');
  if(simpleRoots.has(root))return true;
  const candidates=[context.username,context.email,typeof context.email==='string'?context.email.split('@')[0]:null];
  for(const candidate of candidates){
    if(typeof candidate!=='string'||candidate.length>320)continue;
    const identifier=compact(candidate);
    if(identifier.length<4)continue;
    // Preserve digits that are part of the identifier itself.
    if(plain===identifier||
       (plain.startsWith(identifier)&&/^[0-9]+$/.test(plain.slice(identifier.length)))||
       (plain.endsWith(identifier)&&/^[0-9]+$/.test(plain.slice(0,-identifier.length))))return true;
  }
  return false;
}
function acceptableNewPassword(value,context){return validPassword(value)&&!weakNewPassword(value,context);}
module.exports={validPassword,acceptableNewPassword,weakNewPassword};
