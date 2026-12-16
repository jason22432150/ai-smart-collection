'use strict';
// Fixed internal SQL predicates. All use the auth_users alias u.
// Structural eligibility is not proof of ownership of a credential.
// Only a consumed, operator-issued MANUAL invitation for this exact account
// and login ID grants password access without claiming verified email.
// No current delivery-mode switch can upgrade an old unverified identity.
const MANUAL_ADMISSION_SQL="EXISTS (SELECT 1 FROM auth_invitations m WHERE m.redeemed_user_id=u.id AND m.provider='MANUAL' AND m.target_email=u.primary_email AND m.consumed_at IS NOT NULL AND m.revoked_at IS NULL)";
const PASSWORD_ELIGIBLE_SQL="(u.email_verified_at IS NOT NULL OR "+MANUAL_ADMISSION_SQL+")";
const IDENTITY_ELIGIBILITY_SQL="EXISTS (SELECT 1 FROM auth_identities i WHERE i.user_id=u.id AND i.provider IN ('EMAIL','GOOGLE')) "+
 "AND NOT EXISTS (SELECT 1 FROM auth_identities i WHERE i.user_id=u.id AND i.provider='EMAIL' AND (NOT "+PASSWORD_ELIGIBLE_SQL+" OR u.primary_email IS NULL OR i.provider_subject<>u.primary_email::text))";
const ACTIVE_APPROVED_SQL="u.status='ACTIVE' AND u.admission_status='APPROVED' AND "+IDENTITY_ELIGIBILITY_SQL;
module.exports=Object.freeze({MANUAL_ADMISSION_SQL,PASSWORD_ELIGIBLE_SQL,IDENTITY_ELIGIBILITY_SQL,ACTIVE_APPROVED_SQL});
