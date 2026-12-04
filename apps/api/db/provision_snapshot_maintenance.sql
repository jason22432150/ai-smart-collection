-- Trusted administrator only, invoked by opt-in Compose provision service.
\set ON_ERROR_STOP on
\getenv maintenance_password SNAPSHOT_DB_PASSWORD
BEGIN;
SET LOCAL password_encryption='scram-sha-256';
ALTER ROLE snapshot_maintenance LOGIN PASSWORD :'maintenance_password';
COMMIT;
