'use strict';
// Internal AUTH-03c1: verified Access Token only, never caller-supplied owner.
const {createHash}=require('node:crypto');
const {InvalidAccessTokenError}=require('./auth-access-token.cjs');
const {recordSecurityEvent}=require('./auth-security-events.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const validId=value=>typeof value==='string'&&UUID.test(value);
class SessionManagementRejectedError extends Error{
  constructor(){super('session_management_rejected');this.name='SessionManagementRejectedError';}
}
class SessionManagementUnavailableError extends Error{
  constructor(){super('session_management_unavailable');this.name='SessionManagementUnavailableError';}
}
function createSessionManager({pool,accessTokens,limiter}={}){
  if(!pool||typeof pool.connect!=='function'||!accessTokens||typeof accessTokens.verify!=='function'||
     !limiter||typeof limiter.check!=='function')throw TypeError('invalid_session_management_configuration');
  async function authenticate(action,input){
    const token=input?.accessToken;
    const subject=typeof token==='string'&&token.length<=4096&&token.length>0?
      createHash('sha256').update(token,'utf8').digest('hex'):'invalid-token';
    let admission;
    try{admission=await limiter.check(action,{clientIp:input?.clientIp,subject});}
    catch{throw new SessionManagementUnavailableError();}
    if(!admission||typeof admission.allowed!=='boolean')throw new SessionManagementUnavailableError();
    if(!admission.allowed)throw new SessionManagementRejectedError();
    try{
      const proof=await accessTokens.verify(token);
      if(!validId(proof?.userId)||!validId(proof?.sessionId))throw new InvalidAccessTokenError();
      return proof;
    }catch(e){
      if(e instanceof InvalidAccessTokenError)throw new SessionManagementRejectedError();
      throw new SessionManagementUnavailableError();
    }
  }
  async function withActor(proof,operation){
    let client;
    try{
      client=await pool.connect();
      await client.query('BEGIN');
      // Match the account-first lock order used by refresh, reset and login.
      const owner=await client.query(
        "SELECT id FROM auth_users WHERE id=$1 AND status='ACTIVE' AND admission_status='APPROVED' FOR UPDATE",[proof.userId]);
      if(owner.rowCount!==1)throw new SessionManagementRejectedError();
      // Revalidate the exact JWT sid under the account lock, never a successor.
      const actor=await client.query(
        "SELECT s.refresh_family_id FROM auth_sessions s JOIN auth_users u ON u.id=s.user_id "+
        "WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND (s.delivery_deadline IS NULL OR s.delivery_confirmed_at IS NOT NULL OR s.delivery_deadline>clock_timestamp()) "+
        "AND EXISTS (SELECT 1 FROM auth_identities i WHERE i.user_id=u.id AND i.provider IN ('EMAIL','GOOGLE')) "+
        "AND (NOT EXISTS (SELECT 1 FROM auth_identities i WHERE i.user_id=u.id AND i.provider='EMAIL') "+
        "OR (u.email_verified_at IS NOT NULL AND EXISTS (SELECT 1 FROM auth_identities i WHERE i.user_id=u.id AND i.provider='EMAIL' AND i.provider_subject=u.primary_email::text))) "+
        "FOR UPDATE OF s",[proof.sessionId,proof.userId]);
      if(actor.rowCount!==1)throw new SessionManagementRejectedError();
      const result=await operation(client,actor.rows[0].refresh_family_id);
      await client.query('COMMIT');
      return result;
    }catch(e){
      if(client){try{await client.query('ROLLBACK');}catch{}}
      if(e instanceof SessionManagementRejectedError)throw e;
      throw new SessionManagementUnavailableError();
    }finally{if(client)client.release();}
  }
  async function list(input){
    const proof=await authenticate('sessionList',input);
    const limit=input?.limit??50,after=input?.after??null;
    if(!Number.isSafeInteger(limit)||limit<1||limit>100||(after!==null&&!validId(after)))throw new SessionManagementRejectedError();
    return withActor(proof,async(client,currentFamily)=>{
      // UUID keyset cursor, stable across refresh rotation; only live devices.
      const found=await client.query(
        "SELECT DISTINCT ON (s.refresh_family_id) s.refresh_family_id AS family_id,s.device_label,s.created_at AS last_refresh_at,s.expires_at,"+
        "(SELECT min(h.created_at) FROM auth_sessions h WHERE h.user_id=s.user_id AND h.refresh_family_id=s.refresh_family_id) AS created_at "+
        "FROM auth_sessions s WHERE s.user_id=$1 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND (s.delivery_deadline IS NULL OR s.delivery_confirmed_at IS NOT NULL OR s.delivery_deadline>clock_timestamp()) "+
        "AND ($2::uuid IS NULL OR s.refresh_family_id>$2::uuid) "+
        "ORDER BY s.refresh_family_id,s.created_at DESC,s.id DESC LIMIT $3",
        [proof.userId,after,limit+1]);
      const items=found.rows.slice(0,limit).map(row=>Object.freeze({
        familyId:row.family_id,deviceLabel:row.device_label,
        createdAt:new Date(row.created_at).toISOString(),
        lastRefreshAt:new Date(row.last_refresh_at).toISOString(),
        expiresAt:new Date(row.expires_at).toISOString(),
        current:row.family_id===currentFamily
      }));
      return Object.freeze({items:Object.freeze(items),nextCursor:found.rows.length>limit?items.at(-1).familyId:null});
    });
  }
  async function revokeDevice(input){
    const proof=await authenticate('sessionRevoke',input);
    const target=input?.familyId;
    if(!validId(target))throw new SessionManagementRejectedError();
    return withActor(proof,async(client,currentFamily)=>{
      // Current device logout is a separate operation (AUTH-03c2).
      if(target.toLowerCase()===currentFamily.toLowerCase())throw new SessionManagementRejectedError();
      // Scoped by verified owner, not target ID alone. Idempotent, no existence oracle.
      const updated=await client.query(
        "UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE user_id=$1 AND refresh_family_id=$2 AND revoked_at IS NULL",
        [proof.userId,target]);
      if(updated.rowCount>0)await recordSecurityEvent(client,'DEVICE_REVOKED',proof.userId,currentFamily,target);
      return Object.freeze({accepted:true});
    });
  }
  async function logoutCurrent(input){
    const proof=await authenticate('sessionLogout',input);
    return withActor(proof,async(client,currentFamily)=>{
      // Resolve current family from the verified sid, never the request.
      await client.query(
        "UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE user_id=$1 AND refresh_family_id=$2 AND revoked_at IS NULL",
        [proof.userId,currentFamily]);
      await recordSecurityEvent(client,'LOGOUT_CURRENT',proof.userId,currentFamily);
      return Object.freeze({accepted:true});
    });
  }
  async function logoutAll(input){
    const proof=await authenticate('sessionLogoutAll',input);
    return withActor(proof,async(client,currentFamily)=>{
      // Account-first lock serializes with login, refresh and password reset.
      await client.query(
        "UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE user_id=$1 AND revoked_at IS NULL",
        [proof.userId]);
      await recordSecurityEvent(client,'LOGOUT_ALL',proof.userId,currentFamily);
      return Object.freeze({accepted:true});
    });
  }
  return Object.freeze({list,revokeDevice,logoutCurrent,logoutAll});
}
module.exports={createSessionManager,SessionManagementRejectedError,SessionManagementUnavailableError};
