/** Normalize identifiers only; never fetch URL without SSRF protections. */
function normalizeUrl(value) {
 if(typeof value!=='string'||value.length>2048||!value.trim())throw Error('INVALID_URL');
 let u;try{u=new URL(value.trim())}catch{throw Error('INVALID_URL')}
 if(!['https:','http:'].includes(u.protocol)||!u.hostname||u.username||u.password)throw Error('INVALID_URL');
 if(u.hostname==='localhost'||u.hostname.endsWith('.localhost'))throw Error('INVALID_URL');
 u.hash='';
 for(const key of [...u.searchParams.keys()]){
  if(/^utm_/i.test(key)||['fbclid','gclid','msclkid'].includes(key.toLowerCase()))u.searchParams.delete(key);
 }
 return u.toString();
}
module.exports={normalizeUrl};
