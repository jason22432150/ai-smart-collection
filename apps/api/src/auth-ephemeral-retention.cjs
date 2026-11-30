'use strict';
// Local maintenance. Never delete accounts, identities, invitation records or session replay history.
// Only expired ephemeral rows; fixed internal table/column identifiers, no caller-supplied SQL.
const TARGETS=Object.freeze([
 Object.freeze({key:'oneTimeTokens',table:'auth_one_time_tokens',id:'id'}),
 Object.freeze({key:'mailRequests',table:'auth_mail_requests',id:'id'}),
 Object.freeze({key:'oidcAttempts',table:'auth_oidc_attempts',id:'state_hash'}),
 Object.freeze({key:'invitationChallenges',table:'auth_invitation_email_challenges',id:'id'}),
 Object.freeze({key:'reauthGrants',table:'auth_reauth_grants',id:'token_hash'}),
 Object.freeze({key:'emailLinkChallenges',table:'auth_email_link_challenges',id:'session_id'})
]);
class EphemeralRetentionUnavailableError extends Error{
 constructor(){super('ephemeral_retention_unavailable');this.name='EphemeralRetentionUnavailableError';}
}
async function pruneExpiredAuth(pool,{batchSize=250}={}){
 if(typeof pool?.connect!=='function'||!Number.isSafeInteger(batchSize)||batchSize<1||batchSize>1000)throw TypeError('invalid_ephemeral_retention_configuration');
 const deleted=Object.fromEntries(TARGETS.map(t=>[t.key,0]));
 let c;
 try{
  c=await pool.connect();await c.query('BEGIN');
  await c.query("SET LOCAL statement_timeout='5s'");await c.query("SET LOCAL lock_timeout='1s'");
  const lock=await c.query('SELECT pg_try_advisory_xact_lock(245819,305) AS acquired');
  if(lock.rows[0].acquired!==true){await c.query('ROLLBACK');return Object.freeze({outcome:'busy',deleted:Object.freeze(deleted)});}
  for(const {key,table,id} of TARGETS){
   // No account locks acquired after these row locks. A busy or renewed row is
   // skipped/rechecked; do not follow FK parents or delete live challenges.
   const result=await c.query(
    'WITH candidate AS (SELECT '+id+' FROM '+table+
    ' WHERE expires_at<=transaction_timestamp() ORDER BY expires_at,'+id+
    ' LIMIT $1 FOR UPDATE SKIP LOCKED) DELETE FROM '+table+' t USING candidate c WHERE t.'+id+'=c.'+id+
    ' AND t.expires_at<=transaction_timestamp()',[batchSize]);
   deleted[key]=result.rowCount;
  }
  await c.query('COMMIT');return Object.freeze({outcome:'completed',deleted:Object.freeze(deleted)});
 }catch{if(c){try{await c.query('ROLLBACK');}catch{}}throw new EphemeralRetentionUnavailableError();}
 finally{if(c)c.release();}
}
module.exports={pruneExpiredAuth,EphemeralRetentionUnavailableError};
