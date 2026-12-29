import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { config, validateConfig } from "../_shared/config.ts";
import { authorizeRequest } from "../_shared/auth.ts";
import { completeGoogleOAuthFlow } from "../_shared/oauthSecurity.ts";

validateConfig();

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-internal-api-key, x-user-id, x-preview-user-id",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

function errorResponse(code: string, status: number): Response {
  return new Response(JSON.stringify({ ok: false, error: code }), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const auth = await authorizeRequest(req, config);
  if (!auth.ok) {
    return new Response(JSON.stringify(auth.body), { status: auth.status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
  if (!auth.user_id) return errorResponse("unauthorized", 401);

  try {
    const { code, state } = await req.json().catch(() => ({}));
    if (typeof code !== "string" || typeof state !== "string" || !code || !state) {
      return errorResponse("invalid_request", 400);
    }

    const clientId = Deno.env.get("GOOGLE_CLIENT_ID");
    const clientSecret = Deno.env.get("GOOGLE_CLIENT_SECRET");
    if (!clientId || !clientSecret) return errorResponse("not_configured", 503);
    if (!config.CONNECTOR_SECRET_KEY) return errorResponse("server_not_configured", 503);

    const supabase = createClient(config.SUPABASE_URL!, config.SUPABASE_SERVICE_ROLE_KEY!);
    await completeGoogleOAuthFlow(supabase, auth.user_id, config.CONNECTOR_SECRET_KEY, code, state);

    return new Response(JSON.stringify({ ok: true }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    const code = e instanceof Error ? e.message : "google_oauth_failed";
    console.error("google-oauth-complete failed:", code);
    if (code === "invalid_oauth_state" || code === "oauth_state_lookup_failed") return errorResponse("invalid_oauth_state", 400);
    if (code === "google_oauth_not_configured") return errorResponse("not_configured", 503);
    if (code === "google_token_exchange_failed") return errorResponse("google_token_exchange_failed", 502);
    return errorResponse("google_oauth_failed", 500);
  }
});
