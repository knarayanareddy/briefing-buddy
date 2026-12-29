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

// Helper to generate random state (Base64URL)
const generateState = () => {
  const array = new Uint8Array(32);
  crypto.getRandomValues(array);
  return btoa(String.fromCharCode(...array)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const auth = await authorizeRequest(req, config);
  if (!auth.ok) return json(auth.body, auth.status);
  if (!auth.user_id) return json({ error: "unauthorized" }, 401);

  const userId = auth.user_id;

  try {
    const { redirect_url } = await req.json().catch(() => ({}));
    if (!isSafeRedirectUrl(redirect_url)) return json({ error: "invalid_redirect_url" }, 400);

    const GOOGLE_CLIENT_ID = Deno.env.get("GOOGLE_CLIENT_ID");

    // Random, single-use state stored server-side with a creation timestamp (CSRF protection + TTL).
    const state = generateState();
    const supabase = createClient(config.SUPABASE_URL!, config.SUPABASE_SERVICE_ROLE_KEY!);

    await upsertOrThrow(
      supabase,
      "connector_configs",
      {
        user_id: userId,
        provider: "google_oauth_state",
        config: { state, redirect_url, created_at: new Date().toISOString() },
        updated_at: new Date().toISOString(),
      },
      "user_id, provider",
    );

    if (!GOOGLE_CLIENT_ID) {
      return json({
        url: `https://example.com/mock-google-auth?state=${state}&redirect=${encodeURIComponent(redirect_url)}`,
        message: "Google OAuth client not configured. Using mock redirect.",
      });
    }

    const scope = encodeURIComponent("https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/userinfo.email");
    const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${GOOGLE_CLIENT_ID}&redirect_uri=${encodeURIComponent(redirect_url)}&response_type=code&scope=${scope}&access_type=offline&prompt=consent&state=${state}`;

    return json({ url: authUrl });
  } catch (e) {
    const message = e instanceof Error ? e.message : "oauth_start_failed";
    console.error("google-oauth-start failed:", message);
    return json({ ok: false, error: "oauth_start_failed" }, 500);
  }
});
