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
module.exports={coordinateMaintenance};
