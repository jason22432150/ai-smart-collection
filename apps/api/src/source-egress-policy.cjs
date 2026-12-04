'use strict';
// Pure policy compiler. Never applies firewall rules or changes host networking.
// For a dedicated egress-only namespace, not the API, DB or Docker host.
const {publicAddress}=require('./source-https.cjs');
const {classifySource}=require('./source-resolver.cjs');
const {isIP}=require('node:net');
const MAX_HOSTS=32,MAX_ADDRESSES=64;
function compileEgressPolicy(entries){
 if(!Array.isArray(entries)||entries.length<1||entries.length>MAX_HOSTS)throw Error('invalid_egress_policy');
 const hosts=new Map(),all=new Set();
 for(const entry of entries){
  if(!entry||typeof entry!=='object'||Array.isArray(entry)||Object.keys(entry).length!==2||
   !Object.hasOwn(entry,'host')||!Object.hasOwn(entry,'addresses'))throw Error('invalid_egress_policy');
  const {host,addresses}=entry;
  if(typeof host!=='string'||host.length>253||host!==host.toLowerCase()||
   !/^[a-z0-9.-]+$/.test(host)||hosts.has(host)||
   !classifySource('https://'+host+'/').eligible||classifySource('https://'+host+'/').platform!=='WEB'||
   !Array.isArray(addresses)||addresses.length<1||addresses.length>8||
   addresses.some(a=>typeof a!=='string'||isIP(a)!==4||!publicAddress(a,4))||
   new Set(addresses).size!==addresses.length)throw Error('invalid_egress_policy');
  hosts.set(host,Object.freeze([...addresses]));
  for(const address of addresses)all.add(address);
 }
 if(all.size>MAX_ADDRESSES)throw Error('invalid_egress_policy');
 const ips=[...all].sort();
 // No DNS, loopback, IPv6, DB, forwarding, arbitrary ports or arbitrary
 // public IPs. No flush ruleset; apply only to a fresh dedicated namespace.
 const rules=[
  'table inet collection_egress {',
  ' set allowed_v4 { type ipv4_addr; elements = { '+ips.join(', ')+' } }',
  ' chain input { type filter hook input priority 0; policy drop;',
  '  ip saddr @allowed_v4 tcp sport 443 ct state established accept',
  ' }',
  ' chain output { type filter hook output priority 0; policy drop;',
  '  ip daddr @allowed_v4 tcp dport 443 ct state { new, established } accept',
  ' }',
  ' chain forward { type filter hook forward priority 0; policy drop; }',
  '}',''
 ].join('\n');
 async function resolveHost(host){
  if(typeof host!=='string'||!hosts.has(host))throw Error('source_egress_host_denied');
  return hosts.get(host).map(address=>({address,family:4}));
 }
 return Object.freeze({resolveHost,rules,addresses:Object.freeze(ips)});
}
module.exports={compileEgressPolicy};
