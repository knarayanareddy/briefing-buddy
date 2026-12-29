import { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { decryptString, encryptString } from "./crypto.ts";

/** OAuth state rows are valid for 10 minutes. */
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

/** Config keys that must never be returned to clients. */
const SENSITIVE_CONFIG_KEYS = new Set([
  "access_token",
  "refresh_token",
  "id_token",
  "token",
  "secret",
  "client_secret",
  "password",
  "api_key",
  "private_key",
  "code_verifier",
]);

/** Constant-time string comparison for secrets. */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Checks the stored OAuth state row config against the state returned by the
 * provider, including constant-time comparison and a 10 minute freshness TTL.
 */
export function isValidOAuthState(
  storedConfig: unknown,
  providedState: string | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!providedState || !storedConfig || typeof storedConfig !== "object") return false;
  const cfg = storedConfig as Record<string, unknown>;
  if (typeof cfg.state !== "string" || !timingSafeEqual(cfg.state, providedState)) return false;
  if (typeof cfg.created_at !== "string") return false;
  const created = Date.parse(cfg.created_at);
  if (!Number.isFinite(created)) return false;
  const age = now - created;
  return age >= 0 && age <= OAUTH_STATE_TTL_MS;
}

/** Only HTTPS redirect URLs (or localhost for development) are accepted. */
export function isSafeRedirectUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return false;
  try {
    const url = new URL(value);
    if (url.protocol === "https:") return true;
    if (url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1")) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** Removes token/secret keys from a connector config object before sending it to a client. */
export function sanitizeConnectorConfig(config: unknown): Record<string, unknown> | null {
  if (!config || typeof config !== "object" || Array.isArray(config)) return null;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config as Record<string, unknown>)) {
    if (SENSITIVE_CONFIG_KEYS.has(key.toLowerCase())) continue;
    out[key] = value;
  }
  return out;
}

/** Upsert that throws on a database error so callers can fail honestly. */
export async function upsertOrThrow(
  supabase: SupabaseClient,
  table: string,
  row: Record<string, unknown>,
  onConflict?: string,
): Promise<void> {
  const { error } = await supabase.from(table).upsert(row, onConflict ? { onConflict } : undefined);
  if (error) throw new Error(`${table}_write_failed`);
}

/** Loads and decrypts a JSON secret for a user/provider. Returns null when absent or unreadable. */
export async function readSecretJson(
  supabase: SupabaseClient,
  userId: string,
  provider: string,
  secretKey: string,
): Promise<Record<string, unknown> | null> {
  const { data, error } = await supabase
    .from("connector_secrets")
    .select("secret_ciphertext, secret_iv")
    .eq("user_id", userId)
    .eq("provider", provider)
    .maybeSingle();
  if (error || !data?.secret_ciphertext || !data?.secret_iv) return null;
  try {
    const raw = await decryptString(data.secret_ciphertext, data.secret_iv, secretKey);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Encrypts a JSON payload and stores it in connector_secrets. Throws on failure. */
export async function writeSecretJson(
  supabase: SupabaseClient,
  userId: string,
  provider: string,
  payload: Record<string, unknown>,
  secretKey: string,
): Promise<void> {
  const { ciphertextB64, ivB64 } = await encryptString(JSON.stringify(payload), secretKey);
  await upsertOrThrow(
    supabase,
    "connector_secrets",
    {
      user_id: userId,
      provider,
      secret_ciphertext: ciphertextB64,
      secret_iv: ivB64,
      updated_at: new Date().toISOString(),
    },
    "user_id, provider",
  );
}

export interface GoogleTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
  scope?: string;
}

/** Exchanges a Google authorization code for tokens. Never echoes upstream error bodies. */
export async function exchangeGoogleCode(code: string, redirectUri: string): Promise<GoogleTokenResponse> {
  const clientId = Deno.env.get("GOOGLE_CLIENT_ID");
  const clientSecret = Deno.env.get("GOOGLE_CLIENT_SECRET");
  if (!clientId || !clientSecret) throw new Error("google_oauth_not_configured");

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
    }),
  });

  if (!tokenRes.ok) {
    await tokenRes.text();
    throw new Error("google_token_exchange_failed");
  }
  const tokens = await tokenRes.json() as GoogleTokenResponse;
  if (!tokens.access_token) throw new Error("google_token_exchange_failed");
  return tokens;
}

/**
 * Completes a Google OAuth flow: validates state, exchanges the code, stores
 * tokens encrypted in connector_secrets (never in connector_configs), updates
 * connection/health rows and removes the state row only after all writes pass.
 */
export async function completeGoogleOAuthFlow(
  supabase: SupabaseClient,
  userId: string,
  secretKey: string,
  code: string,
  state: string,
): Promise<void> {
  const { data: stateData, error: stateErr } = await supabase
    .from("connector_configs")
    .select("config")
    .eq("user_id", userId)
    .eq("provider", "google_oauth_state")
    .maybeSingle();

  if (stateErr) throw new Error("oauth_state_lookup_failed");
  if (!stateData || !isValidOAuthState(stateData.config, state)) {
    throw new Error("invalid_oauth_state");
  }

  const cfg = stateData.config as Record<string, unknown>;
  const redirectUri = cfg.redirect_url;
  if (typeof redirectUri !== "string" || !isSafeRedirectUrl(redirectUri)) {
    throw new Error("invalid_oauth_state");
  }

  const tokens = await exchangeGoogleCode(code, redirectUri);
  const existing = await readSecretJson(supabase, userId, "google", secretKey);
  const refreshToken = tokens.refresh_token ||
    (typeof existing?.refresh_token === "string" ? existing.refresh_token : null);
  const expiresAt = Date.now() + (typeof tokens.expires_in === "number" ? tokens.expires_in : 3600) * 1000;

  if (!refreshToken && !tokens.access_token) throw new Error("google_token_exchange_failed");

  const secretPayload: Record<string, unknown> = {
    access_token: tokens.access_token ?? null,
    refresh_token: refreshToken,
    expires_at: expiresAt,
    token_type: tokens.token_type ?? "Bearer",
    scope: tokens.scope ?? "",
  };
  await writeSecretJson(supabase, userId, "google", secretPayload, secretKey);

  // Non-secret config only. Tokens stay in connector_secrets.
  await upsertOrThrow(
    supabase,
    "connector_configs",
    {
      user_id: userId,
      provider: "google",
      config: {
        connected_via: "oauth",
        scopes: tokens.scope ?? "",
        token_expires_at: new Date(expiresAt).toISOString(),
      },
      updated_at: new Date().toISOString(),
    },
    "user_id, provider",
  );

  await upsertOrThrow(
    supabase,
    "connector_connections",
    {
      user_id: userId,
      provider: "google",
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
      provider: "google",
      connected: true,
      status: "active",
      last_success_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    "user_id, provider",
  );

  // Remove the one-time state row only after durable writes succeed.
  const { error: delErr } = await supabase
    .from("connector_configs")
    .delete()
    .eq("user_id", userId)
    .eq("provider", "google_oauth_state");
  if (delErr) console.warn("OAuth state cleanup failed for google");
}
