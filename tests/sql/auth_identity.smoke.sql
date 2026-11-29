\set ON_ERROR_STOP on
BEGIN;
DO $test$
DECLARE
  user_a uuid;
  user_b uuid;
  caught boolean;
BEGIN
  INSERT INTO auth_users(username,primary_email) VALUES ('ci-auth-a','a@example.test') RETURNING id INTO user_a;
  INSERT INTO auth_users(username,primary_email) VALUES ('ci-auth-b','a@example.test') RETURNING id INTO user_b;
  IF user_a=user_b THEN RAISE EXCEPTION 'distinct accounts collapsed'; END IF;
  INSERT INTO auth_identities(user_id,provider,provider_subject,password_hash)
    VALUES (user_a,'EMAIL','a@example.test','$argon2id$v=19$m=8192,t=1,p=1$ci-test$hash');
  INSERT INTO auth_identities(user_id,provider,provider_subject) VALUES (user_a,'GOOGLE','same-subject');
  INSERT INTO auth_identities(user_id,provider,provider_subject) VALUES (user_b,'APPLE','same-subject');
  caught:=false;
  BEGIN
    INSERT INTO auth_identities(user_id,provider,provider_subject) VALUES (user_b,'GOOGLE','same-subject');
  EXCEPTION WHEN unique_violation THEN caught:=true;
  END;
  IF NOT caught THEN RAISE EXCEPTION 'duplicate provider subject accepted'; END IF;
  caught:=false;
  BEGIN
    INSERT INTO auth_identities(user_id,provider,provider_subject) VALUES (user_b,'EMAIL','INVALID_UPPER');
  EXCEPTION WHEN check_violation THEN caught:=true;
  END;
  IF NOT caught THEN RAISE EXCEPTION 'EMAIL identity without Argon2id hash accepted'; END IF;
  INSERT INTO auth_sessions(user_id,refresh_token_hash,refresh_family_id,expires_at)
    VALUES(user_a,repeat('a',64),gen_random_uuid(),now()+interval '1 day');
  INSERT INTO auth_one_time_tokens(user_id,purpose,token_hash,expires_at,email_snapshot)
    VALUES(user_a,'EMAIL_VERIFY',repeat('b',64),now()+interval '10 minutes','a@example.test');
  caught:=false;
  BEGIN
    INSERT INTO auth_one_time_tokens(user_id,purpose,token_hash,expires_at)
      VALUES(user_a,'EMAIL_VERIFY',repeat('e',64),now()+interval '10 minutes');
  EXCEPTION WHEN check_violation THEN caught:=true;
  END;
  IF NOT caught THEN RAISE EXCEPTION 'EMAIL_VERIFY without email_snapshot accepted'; END IF;
  caught:=false;
  BEGIN
    INSERT INTO auth_sessions(user_id,refresh_token_hash,refresh_family_id,expires_at)
      VALUES(user_b,'plaintext-unsafe-token',gen_random_uuid(),now()+interval '1 day');
  EXCEPTION WHEN check_violation THEN caught:=true;
  END;
  IF NOT caught THEN RAISE EXCEPTION 'unsafe refresh token hash accepted'; END IF;
END $test$;
ROLLBACK;
-- Persistent disposable CI fixture, to verify auth table survival across restart.
INSERT INTO auth_users(username,primary_email) VALUES('ci-auth-persist','persist@example.test') ON CONFLICT (username) DO NOTHING;
INSERT INTO auth_identities(user_id,provider,provider_subject)
 SELECT id,'APPLE','ci-persist-apple-sub' FROM auth_users WHERE username='ci-auth-persist'
 ON CONFLICT(provider,provider_subject) DO NOTHING;
SELECT 'AUTH-01 schema constraints validated' AS result;
INSERT INTO auth_one_time_tokens(user_id,purpose,token_hash,expires_at,email_snapshot)
 SELECT id,'EMAIL_VERIFY',repeat('c',64),now()+interval '1 day','persist@example.test'
 FROM auth_users WHERE username='ci-auth-persist'
 ON CONFLICT(token_hash) DO NOTHING;
