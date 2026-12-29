import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { config, validateConfig } from "../_shared/config.ts";
import { authorizeRequest } from "../_shared/auth.ts";
import { encryptString } from "../_shared/crypto.ts";
import { isValidOAuthState, upsertOrThrow } from "../_shared/oauthSecurity.ts";

validateConfig();

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-internal-api-key, x-user-id, x-preview-user-id",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

function errorResponse(code: string, status: number): Response {
  return new Response(JSON.stringify({ error: code }), {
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

    const clientId = Deno.env.get("SLACK_CLIENT_ID");
    const clientSecret = Deno.env.get("SLACK_CLIENT_SECRET");
    if (!clientId || !clientSecret) return errorResponse("not_configured", 503);
    if (!config.CONNECTOR_SECRET_KEY) return errorResponse("server_not_configured", 503);

    const supabase = createClient(config.SUPABASE_URL!, config.SUPABASE_SERVICE_ROLE_KEY!);
    const userId = auth.user_id;

    // 1. Verify state (CSRF protection, constant-time compare, 10 minute TTL)
    const { data: stateData, error: stateErr } = await supabase
      .from("connector_configs")
      .select("config")
      .eq("user_id", userId)
      .eq("provider", "slack_oauth_state")
      .maybeSingle();

    if (stateErr) return errorResponse("oauth_state_lookup_failed", 500);
    if (!stateData || !isValidOAuthState(stateData.config, state)) {
      return errorResponse("invalid_oauth_state", 400);
    }
    const stateConfig = stateData.config as Record<string, unknown>;
    const redirectUri = typeof stateConfig.redirect_url === "string" ? stateConfig.redirect_url : undefined;

    // 2. Exchange code for access token
    const tokenRes = await fetch("https://slack.com/api/oauth.v2.access", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri,
      }),
    });

    const tokenData = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokenData.ok) {
      console.error("Slack token exchange failed:", tokenRes.status);
      return errorResponse("slack_token_exchange_failed", 502);
    }

    const botToken = tokenData.access_token;
    if (typeof botToken !== "string" || !botToken) {
      return errorResponse("slack_token_exchange_failed", 502);
    }
    const teamName = tokenData.team?.name || "Unknown";
    const teamId = tokenData.team?.id || "";
    const botUserId = tokenData.bot_user_id || "";

    // 3. Encrypt and store bot token (throws on write error)
    const { ciphertextB64, ivB64 } = await encryptString(botToken, config.CONNECTOR_SECRET_KEY);
    await upsertOrThrow(
      supabase,
      "connector_secrets",
      {
        user_id: userId,
        provider: "slack",
        secret_ciphertext: ciphertextB64,
        secret_iv: ivB64,
        updated_at: new Date().toISOString(),
      },
      "user_id, provider",
    );

    // 4. Store team info in connector_configs
    await upsertOrThrow(
      supabase,
      "connector_configs",
      {
        user_id: userId,
        provider: "slack",
        config: {
          team_name: teamName,
          team_id: teamId,
          bot_user_id: botUserId,
          connected_via: "oauth",
          channels: "",
        },
        updated_at: new Date().toISOString(),
      },
      "user_id, provider",
    );

    // 5. Update connector health and connections
    await upsertOrThrow(
      supabase,
      "connector_connections",
      {
        user_id: userId,
        provider: "slack",
        status: "active",
        last_sync_at: new Date().toISOString(),
      },
      "user_id, provider",
    );

    await upsertOrThrow(
      supabase,
      "connector_health",
      {
        user_id: userId,
        provider: "slack",
        connected: true,
        status: "active",
        last_success_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      "user_id, provider",
    );

    // 6. Clean up temporary state only after all writes succeeded
    const { error: delErr } = await supabase.from("connector_configs").delete()
      .eq("user_id", userId)
      .eq("provider", "slack_oauth_state");
    if (delErr) console.warn("OAuth state cleanup failed for slack");

    return new Response(JSON.stringify({ ok: true, team: teamName }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    const code = e instanceof Error ? e.message : "slack_oauth_failed";
    console.error("slack-oauth-callback failed:", code);
    if (code.endsWith("_write_failed")) return errorResponse("persist_failed", 502);
    return errorResponse("slack_oauth_failed", 500);
  }
});
