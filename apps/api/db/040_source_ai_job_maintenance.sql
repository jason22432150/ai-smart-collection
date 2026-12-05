-- SOURCE-04k-001: bounded cleanup of expired AI request receipts.
-- This deletes ONLY queue receipts; retained analysis and grants have separate policies.
BEGIN;
CREATE INDEX IF NOT EXISTS idx_source_ai_jobs_expiry ON public.source_ai_jobs(expires_at,id);
CREATE OR REPLACE FUNCTION public.run_source_ai_job_maintenance(batch_size integer)
RETURNS TABLE(outcome text,deleted integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $body$
BEGIN
 IF session_user<>'snapshot_maintenance' OR batch_size IS NULL OR batch_size<1 OR batch_size>1000
 THEN RAISE EXCEPTION 'invalid AI job maintenance operation' USING ERRCODE='42501'; END IF;
 IF NOT pg_try_advisory_xact_lock(245819,411) THEN
  outcome:='busy';deleted:=0;RETURN NEXT;RETURN;
 END IF;
 -- One-hour grace after a task's already bounded (<= five minute) expiry.
 -- No status, grant, result body, model endpoint, or user-content inspection.
 WITH candidate AS (
  SELECT j.id FROM public.source_ai_jobs j
  WHERE j.expires_at<=clock_timestamp()-interval '1 hour'
  ORDER BY j.expires_at,j.id LIMIT batch_size FOR UPDATE OF j SKIP LOCKED
 )
 DELETE FROM public.source_ai_jobs j USING candidate c
 WHERE j.id=c.id AND j.expires_at<=clock_timestamp()-interval '1 hour';
 GET DIAGNOSTICS deleted=ROW_COUNT;
 outcome:='completed';RETURN NEXT;
END
$body$;
REVOKE ALL ON FUNCTION public.run_source_ai_job_maintenance(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.run_source_ai_job_maintenance(integer) TO snapshot_maintenance;
DO $verify$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles r
  WHERE r.rolname IN ('collection_api_runtime','source_ai_operator','source_ai_worker','source_fetch_worker','source_review_worker','source_rights_operator')
  AND has_function_privilege(r.oid,'public.run_source_ai_job_maintenance(integer)','EXECUTE'))
 OR has_table_privilege('snapshot_maintenance','public.source_ai_jobs','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 OR has_any_column_privilege('snapshot_maintenance','public.source_ai_jobs','SELECT,INSERT,UPDATE,REFERENCES')
 THEN RAISE EXCEPTION 'unexpected AI job maintenance permissions'; END IF;
END
$verify$;
COMMIT;
