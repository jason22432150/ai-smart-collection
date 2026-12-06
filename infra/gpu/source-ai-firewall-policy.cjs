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

// V2 is a preview-only combined policy. The v1 transaction must continue using render().
function renderV2(config={}){
 if(!config||config.version!==2||typeof config.proxyUid!=='string'||!/^[1-9]\d{0,9}$/.test(config.proxyUid))throw fail();
 const uid=Number(config.proxyUid);
 // Reject root, the conventional nobody UID and the Linux invalid UID sentinel.
 if(uid===65534||uid>4294967294)throw fail();
 const ingress=render(config);
 const {address,workerAddress,iface,tlsPort,upstreamPort}=config;
 return ingress.slice(0,-2)+[
  '  chain gpu_output {',
  '    type filter hook output priority -10; policy accept;',
  '    meta skuid '+uid+' jump gpu_proxy_egress',
  '  }',
  '  chain gpu_proxy_egress {',
  '    oifname "lo" ip saddr 127.0.0.1 ip daddr 127.0.0.1 tcp dport '+upstreamPort+' ct direction original ct state { new, established } ct original ip saddr 127.0.0.1 ct original ip daddr 127.0.0.1 ct original proto-dst '+upstreamPort+' counter accept',
  '    oifname "'+iface+'" ip saddr '+address+' ip daddr '+workerAddress+' tcp sport '+tlsPort+' ct direction reply ct state established ct original ip saddr '+workerAddress+' ct original ip daddr '+address+' ct original proto-dst '+tlsPort+' counter accept',
  '    counter drop',
  '  }',
  '}',
  ''
 ].join('\n');
}
if(require.main===module){
 try{
  const a=process.argv.slice(2);
  const config={address:a[1],workerAddress:a[2],iface:a[3],tlsPort:a[4],upstreamPort:a[5]};
  if(a.length===6&&a[0]==='--render')process.stdout.write(render(config));
  else if(a.length===7&&a[0]==='--render-v2')process.stdout.write(renderV2({...config,version:2,proxyUid:a[6]}));
  else throw fail();
 }catch{console.error('invalid_gpu_firewall_policy');process.exitCode=1;}
}
module.exports={render,renderV2};
