import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { config, validateConfig } from "../_shared/config.ts";
import { authorizeRequest } from "../_shared/auth.ts";
import { isSafeRedirectUrl, upsertOrThrow } from "../_shared/oauthSecurity.ts";

validateConfig();

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-internal-api-key, x-user-id, x-preview-user-id",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const auth = await authorizeRequest(req, config);
  if (!auth.ok) return json(auth.body, auth.status);
  if (!auth.user_id) return json({ error: "unauthorized" }, 401);

  const userId = auth.user_id;

  try {
    const { redirect_url } = await req.json().catch(() => ({}));
    if (!isSafeRedirectUrl(redirect_url)) return json({ error: "invalid_redirect_url" }, 400);

    const SLACK_CLIENT_ID = Deno.env.get("SLACK_CLIENT_ID");

    // Store random single-use state with a creation timestamp (CSRF protection + TTL).
    const state = crypto.randomUUID();
    const supabase = createClient(config.SUPABASE_URL!, config.SUPABASE_SERVICE_ROLE_KEY!);

    await upsertOrThrow(
      supabase,
      "connector_configs",
      {
        user_id: userId,
        provider: "slack_oauth_state",
        config: { state, redirect_url, created_at: new Date().toISOString() },
        updated_at: new Date().toISOString(),
      },
      "user_id, provider",
    );

    if (!SLACK_CLIENT_ID) {
      return json({
        url: `https://example.com/mock-slack-auth?state=${state}&redirect=${encodeURIComponent(redirect_url)}`,
        message: "Slack OAuth client not configured. Using mock redirect.",
      });
    }

    // Slack OAuth scopes for bot: read channels, post messages, identify
    const scopes = [
      "channels:history",
      "channels:read",
      "chat:write",
      "users:read",
      "team:read",
    ].join(",");

    const authUrl = `https://slack.com/oauth/v2/authorize?client_id=${SLACK_CLIENT_ID}&scope=${encodeURIComponent(scopes)}&redirect_uri=${encodeURIComponent(redirect_url)}&state=${state}`;

    return json({ url: authUrl });
  } catch (e) {
    const message = e instanceof Error ? e.message : "oauth_start_failed";
    console.error("slack-oauth-start failed:", message);
    return json({ ok: false, error: "oauth_start_failed" }, 500);
  }
});
