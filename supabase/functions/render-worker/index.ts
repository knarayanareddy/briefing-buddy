import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { config, validateConfig } from "../_shared/config.ts";
import { authorizeRequest } from "../_shared/auth.ts";
import { processNextSegments } from "../_shared/renderPipeline.ts";

validateConfig();

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-internal-api-key, x-user-id, x-preview-user-id",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS, DELETE, PUT",
};

const MAX_SEGMENTS_PER_CALL = 5;

/**
 * Render-Worker Edge Function
 * Processes segments for a given render job.
 *
 * Authorization:
 * - internal_key callers (cron / server-to-server) may process any job.
 * - JWT callers may only process a job they own. The job lookup below is
 *   scoped to auth.user_id and the render pipeline is also owner-scoped.
 */
serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const auth = await authorizeRequest(req, config);
  if (!auth.ok) {
    return new Response(JSON.stringify(auth.body), {
      status: auth.status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    const { job_id, max_segments = 1 } = await req.json();
    if (!job_id || typeof job_id !== "string") throw new Error("job_id is required");

    const supabase = createClient(
      config.SUPABASE_URL!,
      config.SUPABASE_SERVICE_ROLE_KEY!
    );

    // JWT callers must own the job. Internal server-to-server callers skip this.
    if (auth.mode !== "internal_key") {
      if (!auth.user_id) {
        return new Response(JSON.stringify({ error: "unauthorized" }), {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const { data: jobRow, error: jobErr } = await supabase
        .from("render_jobs")
        .select("id, user_id")
        .eq("id", job_id)
        .maybeSingle();

      if (jobErr) throw jobErr;
      if (!jobRow || jobRow.user_id !== auth.user_id) {
        return new Response(JSON.stringify({ error: "forbidden" }), {
          status: 403,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }

    const limit = Math.min(Math.max(Number(max_segments) || 1, 1), MAX_SEGMENTS_PER_CALL);

    // Process next segments, scoped to the caller's user id when present.
    const progress = await processNextSegments(supabase, job_id, config, limit, auth.user_id);

    return new Response(JSON.stringify({ ok: true, progress, job_id }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  } catch (e: any) {
    console.error("render-worker error:", e.message);
    return new Response(JSON.stringify({ error: e.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
