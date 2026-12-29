import { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { stableSourceId } from "./stableId.ts";
import { decryptString } from "./crypto.ts";

export interface SyncedItem {
  user_id: string;
  provider: string;
  item_type: string;
  external_id: string;
  source_id: string;
  occurred_at: string;
  title?: string;
  author?: string;
  url?: string;
  summary?: string;
  payload: any;
}

/**
 * Gets the configuration for a specific provider.
 */
export async function getConnectorConfig(supabase: SupabaseClient, userId: string, provider: string) {
  const { data, error } = await supabase
    .from("connector_configs")
    .select("config")
    .eq("user_id", userId)
    .eq("provider", provider)
    .maybeSingle();

  if (error) throw error;
  return data?.config || null;
}

/**
 * Gets a decrypted secret from the vault.
 * Requires the set-connector-secret logic to have been run.
 */
export async function getConnectorSecretDecrypted(supabase: SupabaseClient, userId: string, provider: string): Promise<any> {
  const secretKey = Deno.env.get("CONNECTOR_SECRET_KEY");
  if (!secretKey) return null;

  const { data, error } = await supabase
    .from("connector_secrets")
    .select("secret_ciphertext, secret_iv")
    .eq("user_id", userId)
    .eq("provider", provider)
    .maybeSingle();

  if (error) throw error;
  if (!data?.secret_ciphertext || !data?.secret_iv) return null;

  try {
    const plaintext = await decryptString(data.secret_ciphertext, data.secret_iv, secretKey);
    return JSON.parse(plaintext);
  } catch {
    return null;
  }
}

/**
 * Normalized upsert into synced_items with automatic stable ID check.
 */
export async function upsertSyncedItems(supabase: SupabaseClient, items: Partial<SyncedItem>[]) {
  if (items.length === 0) return { count: 0 };

  // Ensure all items have source_id
  for (const item of items) {
    if (!item.source_id && item.item_type && item.external_id) {
      item.source_id = await stableSourceId(item.item_type, item.external_id);
    }
  }

  const { data, error } = await supabase
    .from("synced_items")
    .upsert(items, { onConflict: "user_id, provider, item_type, external_id" })
    .select("id");

  if (error) throw error;
  return { count: data?.length || 0 };
}

/**
 * Standardized status builder for the dashboard.
 */
export async function getConnectorStatusSummary(supabase: SupabaseClient, userId: string) {
  const providers = ["rss", "github", "slack", "google", "notion", "weather", "stocks"];
  
  const { data: configs } = await supabase
    .from("connector_configs")
    .select("provider")
    .eq("user_id", userId);

  const { data: health } = await supabase
    .from("connector_health")
    .select("*")
    .eq("user_id", userId);

  const { data: secrets } = await supabase
    .from("connector_secrets")
    .select("provider")
    .eq("user_id", userId);

  const { data: runs } = await supabase
    .from("connector_sync_runs")
    .select("*")
    .eq("user_id", userId)
    .order("started_at", { ascending: false });

  const latestRuns = new Map<string, any>();
  runs?.forEach((run: any) => {
    if (!latestRuns.has(run.provider)) {
      latestRuns.set(run.provider, run);
    }
  });

  const connectedProviders = new Set((configs || []).map((c: any) => c.provider));
  const secretProviders = new Set((secrets || []).map((s: any) => s.provider));
  const healthMap = new Map((health || []).map((h: any) => [h.provider, h]));

  return providers.map(p => {
    const h = healthMap.get(p) as any;
    return {
      provider: p,
      connected: connectedProviders.has(p),
      secret_present: secretProviders.has(p),
      status: h?.status || (connectedProviders.has(p) ? "active" : "missing"),
      last_success_at: h?.last_success_at || null,
      last_error_message: h?.last_error_message || null,
      last_run: latestRuns.get(p) || null
    };
  });
}
