\set ON_ERROR_STOP on
\getenv review_password SOURCE_REVIEW_DB_PASSWORD
BEGIN;
SET LOCAL password_encryption='scram-sha-256';
ALTER ROLE source_review_worker LOGIN PASSWORD :'review_password';
COMMIT;
