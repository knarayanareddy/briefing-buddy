import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  isValidOAuthState,
  isSafeRedirectUrl,
  OAUTH_STATE_TTL_MS,
  sanitizeConnectorConfig,
  timingSafeEqual,
} from "./oauthSecurity.ts";

Deno.test("isValidOAuthState accepts a fresh matching state", () => {
  const now = 1_700_000_000_000;
  const cfg = { state: "abc123", created_at: new Date(now - 1000).toISOString() };
  assertEquals(isValidOAuthState(cfg, "abc123", now), true);
});

Deno.test("isValidOAuthState rejects wrong state, missing state and expired state", () => {
  const now = 1_700_000_000_000;
  const cfg = { state: "abc123", created_at: new Date(now - 1000).toISOString() };
  assertEquals(isValidOAuthState(cfg, "wrong", now), false);
  assertEquals(isValidOAuthState(cfg, null, now), false);
  assertEquals(isValidOAuthState({ state: "abc123" }, "abc123", now), false);
  const expired = { state: "abc123", created_at: new Date(now - OAUTH_STATE_TTL_MS - 1).toISOString() };
  assertEquals(isValidOAuthState(expired, "abc123", now), false);
});

Deno.test("isSafeRedirectUrl allows https and localhost http only", () => {
  assertEquals(isSafeRedirectUrl("https://app.example.com/oauth/google/callback"), true);
  assertEquals(isSafeRedirectUrl("http://localhost:8080/oauth/google/callback"), true);
  assertEquals(isSafeRedirectUrl("http://example.com/callback"), false);
  assertEquals(isSafeRedirectUrl("javascript:alert(1)"), false);
  assertEquals(isSafeRedirectUrl("not a url"), false);
});

Deno.test("sanitizeConnectorConfig strips token fields", () => {
  const out = sanitizeConnectorConfig({
    access_token: "secret",
    refresh_token: "secret",
    connected_via: "oauth",
    scopes: "email",
  });
  assertEquals(out, { connected_via: "oauth", scopes: "email" });
  assertEquals(sanitizeConnectorConfig(null), null);
});

Deno.test("timingSafeEqual compares strings", () => {
  assertEquals(timingSafeEqual("abc", "abc"), true);
  assertEquals(timingSafeEqual("abc", "abd"), false);
  assertEquals(timingSafeEqual("abc", "ab"), false);
});
