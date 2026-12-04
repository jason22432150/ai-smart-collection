-- SOURCE-03d2a: owner-scoped rights evidence and permanent revocation within
-- account lifetime. No provider, grant API, or production snapshot wiring.
BEGIN;
CREATE TABLE IF NOT EXISTS source_storage_rights (
 owner_id uuid NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
 canonical_url_sha256 text NOT NULL CHECK (canonical_url_sha256 ~ '^[0-9a-f]{64}$'),
 raw_content_sha256 text NOT NULL CHECK (raw_content_sha256 ~ '^[0-9a-f]{64}$'),
 final_url_sha256 text NOT NULL CHECK (final_url_sha256 ~ '^[0-9a-f]{64}$'),
 rights_basis text NOT NULL CHECK (rights_basis IN ('OWNER_AUTHORIZED','LICENSE_PERMITS_STORAGE')),
 rights_reference text NOT NULL CHECK (char_length(rights_reference) BETWEEN 1 AND 256 AND rights_reference ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'),
 issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 valid_until timestamptz NOT NULL,
 revoked_at timestamptz,
 CONSTRAINT source_storage_rights_pk PRIMARY KEY(owner_id,canonical_url_sha256,raw_content_sha256),
 CONSTRAINT source_storage_rights_valid_window CHECK (isfinite(issued_at) AND isfinite(valid_until) AND valid_until>issued_at AND valid_until<=issued_at+interval '30 days'),
 CONSTRAINT source_storage_rights_revocation_window CHECK (revoked_at IS NULL OR (isfinite(revoked_at) AND revoked_at>=issued_at))
);
-- Deliberately no bookmark FK: deleting/recreating a bookmark must not erase
-- the same account/source/content revocation record.
CREATE OR REPLACE FUNCTION enforce_source_storage_rights_immutable()
RETURNS trigger LANGUAGE plpgsql AS $body$
BEGIN
 IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
 IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
    OR NEW.revoked_at>clock_timestamp()
    OR ROW(NEW.owner_id,NEW.canonical_url_sha256,NEW.raw_content_sha256,NEW.final_url_sha256,NEW.rights_basis,NEW.rights_reference,NEW.issued_at,NEW.valid_until)
       IS DISTINCT FROM ROW(OLD.owner_id,OLD.canonical_url_sha256,OLD.raw_content_sha256,OLD.final_url_sha256,OLD.rights_basis,OLD.rights_reference,OLD.issued_at,OLD.valid_until)
 THEN RAISE EXCEPTION 'source storage rights are immutable except first revocation' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END;
$body$;
DROP TRIGGER IF EXISTS source_storage_rights_immutable ON source_storage_rights;
CREATE TRIGGER source_storage_rights_immutable BEFORE UPDATE ON source_storage_rights
 FOR EACH ROW EXECUTE FUNCTION enforce_source_storage_rights_immutable();
-- Direct privileged DELETE/TRUNCATE can still erase evidence. The future
-- service must never expose them; account deletion/backup policy is separate.
COMMIT;
