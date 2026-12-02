'use strict';
const {readPrivateDeployment}=require('../apps/api/src/auth-private-config.cjs');
module.exports={readPrivateDeployment};
if(require.main===module){
 try{
  const config=readPrivateDeployment(process.env);
  console.log(JSON.stringify({configurationValid:true,googleConfigured:config.nativeGoogle!==null,listenerEnabled:false}));
 }catch(e){console.error(e.message);process.exitCode=1;}
}
