'use strict';
// A role name in a URL is not proof of the actual DB session identity.
async function assertRuntimeDatabase(pool){
 const result=await pool.query("SELECT current_user AS who,session_user AS login,r.rolsuper,r.rolcreatedb,r.rolcreaterole,r.rolinherit,r.rolreplication,r.rolbypassrls,EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid) AS member,has_schema_privilege(current_user,'public','CREATE') AS schema_create FROM pg_catalog.pg_roles r WHERE r.rolname=current_user");
 const r=result.rows?.[0];
 if(result.rowCount!==1||r?.who!=='collection_api_runtime'||r.login!==r.who||
 ['rolsuper','rolcreatedb','rolcreaterole','rolinherit','rolreplication','rolbypassrls','member','schema_create'].some(k=>r[k]!==false))
 throw Error('invalid_private_runtime_database_role');
}
module.exports={assertRuntimeDatabase};
