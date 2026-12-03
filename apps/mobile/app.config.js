// Preserve the existing QA identity. The private app is a separate installation.
const PRIVATE_ID='com.jason22432150.aismartcollection';
module.exports=({config})=>{
 if(process.env.EXPO_PUBLIC_AUTH_MODE!=='private')return config;
 return {...config,name:'AI Smart Collection Private',scheme:'aismartcollectionprivate',
  ios:{...config.ios,bundleIdentifier:PRIVATE_ID},
  android:{...config.android,package:PRIVATE_ID}};
};
