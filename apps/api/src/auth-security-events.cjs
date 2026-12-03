'use strict';
// Trusted internal writer. Use the SAME PostgreSQL client as the state change.
// Closed schema: no raw password, token, IP, email, or arbitrary metadata.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const valid=value=>typeof value==='string'&&UUID.test(value);
const single=new Set(['EMAIL_LOGIN','GOOGLE_LOGIN','GOOGLE_LINKED','EMAIL_LINKED','GOOGLE_UNLINKED','EMAIL_UNLINKED','PASSWORD_CHANGED','REFRESH_ROTATED','REFRESH_REJECTED','REFRESH_REVOKED','LOGOUT_CURRENT','LOGOUT_ALL']);
async function recordSecurityEvent(client,type,userId,actorFamilyId=null,targetFamilyId=null){
  if(!valid(userId))throw TypeError('invalid_security_event');
  const shape=(single.has(type)&&valid(actorFamilyId)&&targetFamilyId===null)||
    (type==='DEVICE_REVOKED'&&valid(actorFamilyId)&&valid(targetFamilyId)&&actorFamilyId.toLowerCase()!==targetFamilyId.toLowerCase())||
    (['PASSWORD_RESET','ADMISSION_APPROVED','ADMISSION_SUSPENDED','OPERATOR_SESSIONS_REVOKED'].includes(type)&&actorFamilyId===null&&targetFamilyId===null);
  if(!shape)throw TypeError('invalid_security_event');
  await client.query(
    'INSERT INTO auth_security_events(user_id,event_type,actor_family_id,target_family_id) VALUES($1,$2,$3,$4)',
    [userId,type,actorFamilyId,targetFamilyId]);
}
module.exports={recordSecurityEvent};
