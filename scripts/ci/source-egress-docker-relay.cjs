'use strict';
// Trusted disposable CI launcher. The shell creates and validates both containers.
// No Docker daemon access inside either container, no protocol bytes in logs.
const {spawn,execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
const [broker,egress,mode,database]=process.argv.slice(2);
assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.ok(/^[0-9a-f]{64}$/.test(broker)&&/^[0-9a-f]{64}$/.test(egress)&&broker!==egress);
assert.ok(['allow','deny','disconnect','idle','snapshot','snapshot-deny'].includes(mode));
if(database)assert.ok(/^[0-9a-f]{64}$/.test(database)&&database!==broker&&database!==egress);
else assert.ok(!['idle','snapshot','snapshot-deny'].includes(mode));
function inspect(id){
 return JSON.parse(execFileSync('docker',['inspect',id],{encoding:'utf8',timeout:5000}))[0];
}
function validate(id){
 const c=inspect(id);
 assert.equal(c.Id,id);assert.equal(c.State.Status,'created');
 assert.equal(c.Config.User,'1000:1000');assert.equal(c.Config.Tty,false);assert.equal(c.Config.OpenStdin,true);
 assert.equal(c.HostConfig.ReadonlyRootfs,true);assert.equal(c.HostConfig.Privileged,false);
 assert.equal(c.HostConfig.LogConfig.Type,'none');
 assert.deepEqual(c.HostConfig.CapDrop,['ALL']);
 assert.ok(c.HostConfig.SecurityOpt.includes('no-new-privileges:true'));
 assert.ok(!c.Mounts.some(m=>m.Destination==='/var/run/docker.sock'));
 return c;
}
async function main(){
 const b=validate(broker),e=validate(egress);
 if(database){
  const d=inspect(database);
  assert.equal(d.State.Status,'running');assert.equal(d.HostConfig.NetworkMode,'none');
  assert.equal(b.HostConfig.NetworkMode,'container:'+database);
  assert.notEqual(e.HostConfig.NetworkMode,'container:'+database);
 }else assert.equal(b.HostConfig.NetworkMode,'none');
 assert.match(e.HostConfig.NetworkMode,/^container:[0-9a-f]{64}$/);
 const children=[];
 let timer;
 try{
  for(const id of [broker,egress]){
   const p=spawn('docker',['start','-a','-i',id],{stdio:['pipe','pipe','pipe']});
   p.stdin.on('error',()=>{});p.stdout.on('error',()=>{});p.stderr.resume();
   const done=new Promise((resolve,reject)=>{p.once('error',reject);p.once('close',(code,signal)=>resolve({code,signal}));});
   children.push({p,done});
  }
  const [x,y]=children.map(c=>c.p);
  x.stdout.pipe(y.stdin);y.stdout.pipe(x.stdin);
  await Promise.race([Promise.all(children.map(c=>c.done)),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('relay_timeout')),25000);})]);
  const states=[inspect(broker).State,inspect(egress).State];
  assert.ok(states.every(s=>s.Status==='exited'&&!s.OOMKilled&&!s.Error));
  assert.deepEqual(states.map(s=>s.ExitCode),['allow','snapshot'].includes(mode)?[0,0]:['deny','snapshot-deny'].includes(mode)?[3,1]:mode==='idle'?[4,1]:[3,7]);
  console.log('SOURCE-04b2d3f '+mode+' PASS');
 }finally{
  clearTimeout(timer);
  for(const {p} of children){p.stdin.destroy();p.stdout.destroy();if(p.exitCode===null)p.kill();}
 }
}
main().catch(()=>{console.error('SOURCE-04b2d3f relay rejected');process.exitCode=1;});
