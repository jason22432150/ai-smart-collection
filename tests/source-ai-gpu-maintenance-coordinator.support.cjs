'use strict';
// CI-only orchestration candidate. The adapter must acquire and hold the
// exclusive lease throughout inspection; no production mutation is exposed.
function coordinateMaintenance({stop,attempt,delay,maxAttempts=5}){
 if(!Number.isSafeInteger(maxAttempts)||maxAttempts<1||maxAttempts>10)throw Error('maintenance_invalid_attempts');
 if([stop,attempt,delay].some(fn=>typeof fn!=='function'))throw Error('maintenance_invalid_adapter');
 stop();
 for(let i=0;i<maxAttempts;i++){
  const result=attempt();
  if(result==='verified')return;
  if(result!=='busy')throw Error('maintenance_unverified');
  if(i+1<maxAttempts)delay();
 }
 throw Error('maintenance_busy');
}
// Only a fixed, read-only probe is executed under the lease in this slice.
// Exit 75 is reserved for flock contention; the probe cannot return it.
function probeExclusiveLease(lockPath){
 const {spawnSync}=require('node:child_process');
 if(process.platform!=='linux'||!require('node:path').isAbsolute(lockPath))throw Error('maintenance_invalid_probe');
 const r=spawnSync('/usr/bin/flock',['--exclusive','--nonblock','--conflict-exit-code','75','--no-fork',lockPath,'/usr/bin/true'],{encoding:'utf8',timeout:3000});
 if(r.error||r.signal||r.status===null)throw Error('maintenance_probe_failed');
 if(r.status===75)return 'busy';
 if(r.status===0)return 'verified';
 throw Error('maintenance_probe_failed');
}
module.exports={coordinateMaintenance,probeExclusiveLease};
