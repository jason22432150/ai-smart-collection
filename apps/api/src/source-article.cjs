'use strict';
// Offline extraction only. Never executes scripts, loads resources or grants rights.
const {parse}=require('parse5');
const {TextDecoder}=require('node:util');
const MAX_BYTES=1024*1024,MAX_NODES=40000,MAX_DEPTH=128,MAX_TEXT=64000;
const HTML='http://www.w3.org/1999/xhtml';
const EXCLUDED=new Set(['script','style','template','noscript','nav','aside','footer','form','button','input','select','textarea','iframe','object','embed','canvas','svg','math','audio','video','dialog']);
const BLOCK=new Set(['p','h1','h2','h3','h4','h5','h6','li','blockquote','pre','div','section','br','hr','article','main','tr']);
class ArticleParseError extends Error{constructor(code){super(code);this.name='ArticleParseError';}}
const fail=code=>{throw new ArticleParseError(code);};
function attrs(node){return new Map((node.attrs??[]).map(a=>[a.name,a.value]));}
function clean(value){return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/gu,' ').trim();}
function excluded(node){
 if(!node.tagName)return false;
 if(node.namespaceURI!==HTML||EXCLUDED.has(node.tagName))return true;
 const a=attrs(node);
 return a.has('hidden')||a.has('inert')||a.get('aria-hidden')?.trim().toLowerCase()==='true'||a.has('style');
}
function walk(root,visit,{filter=()=>false}={}){
 const stack=[{node:root,depth:0,exit:false}];let count=0;
 while(stack.length){
  const {node,depth,exit}=stack.pop();
  if(exit){visit(node,true);continue;}
  if(++count>MAX_NODES||depth>MAX_DEPTH)fail('article_structure_limit');
  if(filter(node))continue;
  visit(node,false);
  const children=node.childNodes??[];
  stack.push({node,depth,exit:true});
  for(let i=children.length-1;i>=0;i--)stack.push({node:children[i],depth:depth+1,exit:false});
 }
}
function boundedText(node,limit){
 const chunks=[];let length=0,truncated=false;
 function add(value){
  if(length>=limit){if(value.length)truncated=true;return;}
  const part=value.slice(0,limit-length);
  if(part.length<value.length)truncated=true;
  chunks.push(part);length+=part.length;
 }
 walk(node,(n,exit)=>{
  if(n.nodeName==='#text'&&!exit)add(n.value);
  else if(BLOCK.has(n.tagName))add('\n');
 },{filter:excluded});
 return {text:chunks.join('').split(/\n+/u).map(clean).filter(Boolean).join('\n').replace(/[\uD800-\uDBFF]$/u,''),truncated};
}
function unique(values,max){
 const set=new Set(values.map(clean).filter(Boolean));
 if(set.size!==1)return null;
 const value=[...set][0];return value.length<=max?value:null;
}
function isoDate(value){
 if(typeof value!=='string'||! /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value))return null;
 const day=value.slice(0,10),d=new Date(day+'T00:00:00Z');
 return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===day&&Number.isFinite(Date.parse(value))?value:null;
}
function extractArticle({body,contentType,charset=null}={}){
 if(!Buffer.isBuffer(body)||body.length>MAX_BYTES)fail('article_input_limit');
 if(!['text/html','application/xhtml+xml','text/plain'].includes(contentType))fail('article_type_unsupported');
 if(charset!==null&&(typeof charset!=='string'||!['utf-8','utf8'].includes(charset.trim().toLowerCase())))fail('article_encoding_unsupported');
 let source;try{source=new TextDecoder('utf-8',{fatal:true}).decode(body);}catch{fail('article_encoding_unsupported');}
 const metadata={title:null,description:null,author:null,publishedAt:null};
 const output=(article,method,truncated)=>Object.freeze({metadata:Object.freeze(metadata),article,method,truncated,coverage:article?'PARTIAL':'NONE',rightsStatus:'UNKNOWN',contentTrust:'UNTRUSTED_SOURCE',networkEnabled:false});
 if(contentType==='text/plain'){
  const raw=source.slice(0,MAX_TEXT),text=raw.split(/\r?\n/u).map(clean).filter(Boolean).join('\n').replace(/[\uD800-\uDBFF]$/u,'');
  return output(text||null,text?'PLAIN_TEXT':null,source.length>MAX_TEXT);
 }
 let doc;try{doc=parse(source,{scriptingEnabled:true});}catch{fail('article_parse_failed');}
 // First pass bounds the complete tree; no recursion on attacker-controlled depth.
 walk(doc,()=>{});
 const html=doc.childNodes.find(n=>n.tagName==='html');
 const head=html?.childNodes?.find(n=>n.tagName==='head');
 const bodyNode=html?.childNodes?.find(n=>n.tagName==='body');
 const fields=new Map();
 function push(name,value){if(typeof value!=='string')return;const a=fields.get(name)??[];a.push(value);fields.set(name,a);}
 for(const n of head?.childNodes??[]){
  if(n.tagName==='title')push('title',boundedText(n,513).text);
  if(n.tagName!=='meta')continue;
  const a=attrs(n);
  if(a.has('charset')&&!['utf-8','utf8'].includes(a.get('charset').trim().toLowerCase()))fail('article_encoding_unsupported');
  if(a.get('http-equiv')?.toLowerCase()==='content-type'&&/charset\s*=/i.test(a.get('content')??'')&&!/charset\s*=\s*utf-?8\s*$/i.test(a.get('content')??''))fail('article_encoding_unsupported');
  const key=(a.get('property')??a.get('name')??'').trim().toLowerCase();
  if(['og:title','description','og:description','author','article:published_time'].includes(key))push(key,a.get('content'));
 }
 const choose=(keys,max)=>{for(const k of keys)if(fields.has(k))return unique(fields.get(k),max);return null;};
 metadata.title=choose(['og:title','title'],512);
 metadata.description=choose(['description','og:description'],2048);
 metadata.author=choose(['author'],256);
 metadata.publishedAt=isoDate(choose(['article:published_time'],64));
 // Only one explicit semantic container. No full-body fallback or fabricated article.
 const articles=[],mains=[];
 if(bodyNode)walk(bodyNode,(n,exit)=>{
  if(!exit&&n.tagName==='article')articles.push(n);
  if(!exit&&n.tagName==='main')mains.push(n);
 },{filter:excluded});
 const root=articles.length===1?articles[0]:articles.length===0&&mains.length===1?mains[0]:null;
 if(!root)return output(null,null,false);
 const result=boundedText(root,MAX_TEXT);
 return output(result.text||null,result.text?(root.tagName==='article'?'HTML_ARTICLE':'HTML_MAIN'):null,result.truncated);
}
module.exports={extractArticle,ArticleParseError};
