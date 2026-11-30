'use strict';
// Fixed internal SQL predicates. All use the auth_users alias u.
// Structural eligibility is not proof of ownership of a credential.
const IDENTITY_ELIGIBILITY_SQL="EXISTS (SELECT 1 FROM auth_identities i WHERE i.user_id=u.id AND i.provider IN ('EMAIL','GOOGLE')) "+
 "AND NOT EXISTS (SELECT 1 FROM auth_identities i WHERE i.user_id=u.id AND i.provider='EMAIL' AND (u.email_verified_at IS NULL OR u.primary_email IS NULL OR i.provider_subject<>u.primary_email::text))";
const ACTIVE_APPROVED_SQL="u.status='ACTIVE' AND u.admission_status='APPROVED' AND "+IDENTITY_ELIGIBILITY_SQL;
module.exports=Object.freeze({IDENTITY_ELIGIBILITY_SQL,ACTIVE_APPROVED_SQL});
