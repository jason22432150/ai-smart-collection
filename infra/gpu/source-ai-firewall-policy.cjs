'use strict';
// Render a dedicated nftables ingress table. Never apply rules or run nft.
const {isIP}=require('node:net');
const fail=()=>Error('invalid_gpu_firewall_policy');
const privateIP=v=>typeof v==='string'&&isIP(v)===4&&(/^(10\.|192\.168\.)/.test(v)||/^172\.(1[6-9]|2\d|3[01])\./.test(v));
function port(v){
 if(typeof v!=='string'||!/^[1-9]\d{0,4}$/.test(v)||Number(v)>65535)throw fail();
 return Number(v);
}
function render({address,workerAddress,iface,tlsPort,upstreamPort}={}){
 if(!privateIP(address)||!privateIP(workerAddress)||address===workerAddress||typeof iface!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,14}$/.test(iface)||iface==='lo')throw fail();
 const tls=port(tlsPort),upstream=port(upstreamPort);
 if(tls<1024||upstream<1024||tls===upstream)throw fail();
 return [
  'table inet source_ai_gpu {',
  '  chain gpu_input {',
  '    type filter hook input priority -10; policy accept;',
  '    iifname != "lo" tcp dport '+upstream+' counter drop',
  '    iifname "'+iface+'" ip saddr '+workerAddress+' ip daddr '+address+' tcp dport '+tls+' counter accept',
  '    tcp dport '+tls+' counter drop',
  '  }',
  '}',
  ''
 ].join('\n');
}
if(require.main===module){
 try{
  const a=process.argv.slice(2);
  if(a.length!==6||a[0]!=='--render')throw fail();
  process.stdout.write(render({address:a[1],workerAddress:a[2],iface:a[3],tlsPort:a[4],upstreamPort:a[5]}));
 }catch{console.error('invalid_gpu_firewall_policy');process.exitCode=1;}
}
module.exports={render};
