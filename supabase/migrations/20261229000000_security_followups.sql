-- Security follow-ups (2026-12-29):
-- 1. acquire_job_lock was SECURITY DEFINER without a pinned search_path and was
--    executable by PUBLIC/anon/authenticated by default. Recreate it with a
--    pinned search_path and restrict EXECUTE to service_role only.
-- 2. Enable RLS on cron_secrets as a second layer behind the existing grants.

CREATE OR REPLACE FUNCTION public.acquire_job_lock(
  p_job_id uuid,
  p_request_id text,
  p_stale_interval interval
)
RETURNS boolean AS $$
DECLARE
  v_updated bigint;
BEGIN
  UPDATE public.render_jobs
  SET locked_at = now(),
      locked_by = p_request_id,
      heartbeat_at = now()
  WHERE id = p_job_id
    AND (locked_at IS NULL OR locked_at < now() - p_stale_interval);

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated > 0;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.acquire_job_lock(uuid, text, interval) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.acquire_job_lock(uuid, text, interval) FROM anon;
REVOKE ALL ON FUNCTION public.acquire_job_lock(uuid, text, interval) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_job_lock(uuid, text, interval) TO service_role;

-- cron_secrets is intentionally service_role/postgres-only; RLS with no
-- policies blocks anon/authenticated as a defense-in-depth layer.
ALTER TABLE public.cron_secrets ENABLE ROW LEVEL SECURITY;
