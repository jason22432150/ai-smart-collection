/** Pure, fail-closed build-time configuration. No credentials in EXPO_PUBLIC settings. */
type Input={mode?:string;privateOrigin?:string;previewOrigin?:string;google?:string};
export type NativeAuthConfiguration=Readonly<{kind:'demo'|'preview'|'private'|'invalid';origin:string;google:boolean}>;
const invalid=():NativeAuthConfiguration=>Object.freeze({kind:'invalid',origin:'',google:false});
export function nativeAuthConfiguration({mode,privateOrigin,previewOrigin,google}:Input):NativeAuthConfiguration{
 const requested=mode??'';
 if(requested==='private'){
  if(previewOrigin||!privateOrigin||!['true','false'].includes(google??''))return invalid();
  // Match private deployment: canonical HTTPS DNS origin, default port only.
  try{
   const u=new URL(privateOrigin),host=u.hostname;
   if(u.protocol!=='https:'||u.origin!==privateOrigin||u.port||u.username||u.password||
    !host.includes('.')||host.length>253||host.endsWith('.')||/^\d+(?:\.\d+){3}$/.test(host)||
    !host.split('.').every(v=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v))||
    /(?:^|\.)(localhost|local|test|invalid|example|onion)$/.test(host)||
    /(?:^|\.)example\.(com|net|org)$/.test(host))return invalid();
   return Object.freeze({kind:'private',origin:u.origin,google:google==='true'});
  }catch{return invalid();}
 }
 // Unrecognized modes and misplaced private flags never fall back to Demo.
 if(requested!==''||privateOrigin!==undefined||google!==undefined)return invalid();
 if(previewOrigin)return Object.freeze({kind:'preview',origin:previewOrigin,google:true});
 return Object.freeze({kind:'demo',origin:'',google:false});
}
