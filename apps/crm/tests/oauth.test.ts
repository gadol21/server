import fs from "node:fs";
import path from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/server/app.js";
import { loadEnvConfig, type OAuthConfig, type SmtpConfig } from "../src/server/config.js";
import type { CrmStore } from "../src/server/db.js";
import { DEFAULT_PRODUCTS, DEFAULT_SETTINGS, DEFAULT_STATUSES } from "../src/server/defaults.js";
import { createCrmMcpHandler } from "../src/server/mcp/index.js";
import {
  OAUTH_NONCE_COOKIE,
  OAuthServer,
  pkceChallenge,
  validRedirectUri,
} from "../src/server/oauth.js";
import type { FollowupScheduler } from "../src/server/scheduler.js";
import { CrmService, type CrmStorePort } from "../src/server/service.js";
import type { RuntimeConfig } from "../src/shared/types.js";

const SIMULATED_SMTP: SmtpConfig = {
  host: "",
  port: 587,
  security: "starttls",
  user: "",
  password: "",
  from_email: "",
  reply_to: "",
};

const TEST_OAUTH_CONFIG: OAuthConfig = {
  publicUrl: "https://crm.example.com",
  googleClientId: "google-client-id-123",
  googleClientSecret: "google-client-secret-456",
  allowedEmails: new Set(["omer@example.com", "nurit@example.com"]),
  tokenSecret: "0123456789abcdef0123456789abcdef",
};

function makeMinimalService(): { store: CrmStore; service: CrmService; scheduler: FollowupScheduler } {
  const runtimeConfig: RuntimeConfig = {
    settings: { ...DEFAULT_SETTINGS },
    statuses: Object.fromEntries(DEFAULT_STATUSES.map((s) => [s.key, { ...s }])),
    statusOrder: DEFAULT_STATUSES.map((s) => s.key),
    products: Object.fromEntries(DEFAULT_PRODUCTS.map((p) => [p.key, { ...p, videos: [...p.videos] }])),
    productOrder: DEFAULT_PRODUCTS.map((p) => p.key),
  };
  const storePort = {
    tz: "Asia/Jerusalem",
    ping: async () => {},
    loadRuntimeConfig: async () => runtimeConfig,
    listCustomers: async () => [],
  } as unknown as CrmStorePort;
  const scheduler = {
    runSweep: async () => 0,
  } as unknown as FollowupScheduler;
  const service = new CrmService({ store: storePort, smtp: SIMULATED_SMTP, scheduler });
  return { store: storePort as unknown as CrmStore, service, scheduler };
}

function makeMockGoogleFetch(email: string, emailVerified = true): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({ access_token: "google-access-tok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
      return new Response(JSON.stringify({ email, email_verified: emailVerified }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  }) as unknown as typeof fetch;
}

function extractCookieValue(setCookieHeader: string | null, name: string): string | null {
  if (!setCookieHeader) return null;
  const prefix = `${name}=`;
  if (!setCookieHeader.startsWith(prefix)) return null;
  const end = setCookieHeader.indexOf(";");
  return end === -1 ? setCookieHeader.slice(prefix.length) : setCookieHeader.slice(prefix.length, end);
}

describe("OAuth env config parsing", () => {
  const baseEnv = { MYSQL_URL: "mysql://root:crm@127.0.0.1:3306/crm" };

  it("returns oauth=null when all OAuth env vars are omitted", () => {
    const cfg = loadEnvConfig(baseEnv);
    expect(cfg.oauth).toBeNull();
  });

  it("parses valid OAuth configuration and trims trailing slashes / normalizes emails", () => {
    const cfg = loadEnvConfig({
      ...baseEnv,
      OAUTH_PUBLIC_URL: "https://crm.example.com///",
      OAUTH_ALLOWED_EMAILS: " Omer@Example.com , nurit@example.com ",
      GOOGLE_CLIENT_ID: "gid",
      GOOGLE_CLIENT_SECRET: "gsecret",
      OAUTH_TOKEN_SECRET: "a".repeat(32),
    });
    expect(cfg.oauth).not.toBeNull();
    expect(cfg.oauth?.publicUrl).toBe("https://crm.example.com");
    expect([...cfg.oauth!.allowedEmails]).toEqual(["omer@example.com", "nurit@example.com"]);
  });

  it("accepts loopback http URLs for local development", () => {
    const cfg = loadEnvConfig({
      ...baseEnv,
      OAUTH_PUBLIC_URL: "http://localhost:3000",
      OAUTH_ALLOWED_EMAILS: "omer@example.com",
      GOOGLE_CLIENT_ID: "gid",
      GOOGLE_CLIENT_SECRET: "gsecret",
      OAUTH_TOKEN_SECRET: "a".repeat(32),
    });
    expect(cfg.oauth?.publicUrl).toBe("http://localhost:3000");
  });

  it("rejects partial config, non-https public URL, empty emails, and short secrets", () => {
    expect(() =>
      loadEnvConfig({
        ...baseEnv,
        OAUTH_PUBLIC_URL: "https://crm.example.com",
      }),
    ).toThrow(/Incomplete OAuth MCP configuration/);

    expect(() =>
      loadEnvConfig({
        ...baseEnv,
        OAUTH_PUBLIC_URL: "http://crm.example.com",
        OAUTH_ALLOWED_EMAILS: "omer@example.com",
        GOOGLE_CLIENT_ID: "gid",
        GOOGLE_CLIENT_SECRET: "gsecret",
        OAUTH_TOKEN_SECRET: "a".repeat(32),
      }),
    ).toThrow(/must use https/);

    expect(() =>
      loadEnvConfig({
        ...baseEnv,
        OAUTH_PUBLIC_URL: "https://crm.example.com",
        OAUTH_ALLOWED_EMAILS: " , , ",
        GOOGLE_CLIENT_ID: "gid",
        GOOGLE_CLIENT_SECRET: "gsecret",
        OAUTH_TOKEN_SECRET: "a".repeat(32),
      }),
    ).toThrow(/no email addresses/);

    expect(() =>
      loadEnvConfig({
        ...baseEnv,
        OAUTH_PUBLIC_URL: "https://crm.example.com",
        OAUTH_ALLOWED_EMAILS: "omer@example.com",
        GOOGLE_CLIENT_ID: "gid",
        GOOGLE_CLIENT_SECRET: "gsecret",
        OAUTH_TOKEN_SECRET: "too-short",
      }),
    ).toThrow(/at least 32 characters/);
  });

  it("supports shared PUBLIC_URL for OAuth (taking precedence over legacy OAUTH_PUBLIC_URL) and allows PUBLIC_URL alone", () => {
    const publicOnly = loadEnvConfig({
      ...baseEnv,
      PUBLIC_URL: "https://crm.example.com/",
    });
    expect(publicOnly.publicUrl).toBe("https://crm.example.com");
    expect(publicOnly.oauth).toBeNull();

    const both = loadEnvConfig({
      ...baseEnv,
      PUBLIC_URL: "https://crm-new.example.com///",
      OAUTH_PUBLIC_URL: "https://crm-old.example.com",
      OAUTH_ALLOWED_EMAILS: "omer@example.com",
      GOOGLE_CLIENT_ID: "gid",
      GOOGLE_CLIENT_SECRET: "gsecret",
      OAUTH_TOKEN_SECRET: "a".repeat(32),
    });
    expect(both.publicUrl).toBe("https://crm-new.example.com");
    expect(both.oauth?.publicUrl).toBe("https://crm-new.example.com");
  });
});

describe("OAuthServer crypto & helpers", () => {
  it("verifies token kind, signature, expiry, audience, and allowed email", () => {
    let now = 1_700_000_000;
    const oauth = new OAuthServer(TEST_OAUTH_CONFIG, { nowSec: () => now });
    const { access_token, refresh_token } = oauth.issueTokens("client-1", "omer@example.com");

    expect(oauth.checkAccessToken(access_token)).toBe("omer@example.com");
    expect(oauth.checkAccessToken(refresh_token)).toBeNull();

    // Tampering invalidates the token.
    const tampered = `${access_token.slice(0, 3)}x${access_token.slice(4)}`;
    expect(oauth.checkAccessToken(tampered)).toBeNull();

    // Rotating the secret invalidates existing tokens.
    const rotated = new OAuthServer(
      { ...TEST_OAUTH_CONFIG, tokenSecret: "ffffffffffffffffffffffffffffffff" },
      { nowSec: () => now },
    );
    expect(rotated.checkAccessToken(access_token)).toBeNull();

    // Removing the user from allowedEmails revokes access immediately.
    const revoked = new OAuthServer(
      { ...TEST_OAUTH_CONFIG, allowedEmails: new Set(["nurit@example.com"]) },
      { nowSec: () => now },
    );
    expect(revoked.checkAccessToken(access_token)).toBeNull();

    // Expiry invalidates the token.
    now += 3601;
    expect(oauth.checkAccessToken(access_token)).toBeNull();
  });

  it("matches the RFC 7636 PKCE S256 test vector", () => {
    expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });

  it("validates redirect URIs (https or loopback, no fragment)", () => {
    expect(validRedirectUri("https://muse.ai/oauth/callback")).toBe(true);
    expect(validRedirectUri("http://localhost:3000/cb")).toBe(true);
    expect(validRedirectUri("http://127.0.0.1/cb")).toBe(true);
    expect(validRedirectUri("http://[::1]:8080/cb")).toBe(true);
    expect(validRedirectUri("http://evil.example.com/cb")).toBe(false);
    expect(validRedirectUri("https://muse.ai/cb#frag")).toBe(false);
    expect(validRedirectUri("javascript:alert(1)")).toBe(false);
  });

  it("redeems authorization codes only once", () => {
    const oauth = new OAuthServer(TEST_OAUTH_CONFIG);
    expect(oauth.redeemCode("code-a")).toBe(true);
    expect(oauth.redeemCode("code-a")).toBe(false);
    expect(oauth.redeemCode("code-b")).toBe(true);
  });
});

describe("OAuth 2.1 /oauth-mcp HTTP flow", () => {
  it("returns 503 on /oauth-mcp and /oauth/* when OAuth is not configured, while /mcp keeps working", async () => {
    const { store, service, scheduler } = makeMinimalService();
    const mcpHandler = createCrmMcpHandler(service);
    const app = createApp({ store, smtp: SIMULATED_SMTP, scheduler, service, mcpHandler, oauth: null });

    const oauthRes = await app.request("http://localhost/oauth-mcp", { method: "POST" });
    expect(oauthRes.status).toBe(503);

    const authRes = await app.request("http://localhost/oauth/authorize");
    expect(authRes.status).toBe(503);

    // Existing /mcp stays unaffected.
    const mcpRes = await app.request("http://localhost/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "test", version: "1.0.0" },
        },
      }),
    });
    expect(mcpRes.status).toBe(200);
    await mcpHandler.close();
  });

  it("runs full discovery, DCR, Google sign-in, consent approval, PKCE exchange, refresh, and MCP tool calls", async () => {
    const { store, service, scheduler } = makeMinimalService();
    const mcpHandler = createCrmMcpHandler(service);
    const googleFetch = makeMockGoogleFetch("Omer@Example.com", true);
    const oauth = new OAuthServer(TEST_OAUTH_CONFIG, { fetchFn: googleFetch });
    const app = createApp({ store, smtp: SIMULATED_SMTP, scheduler, service, mcpHandler, oauth });

    // 1. Unauthenticated /oauth-mcp returns 401 pointing at protected-resource metadata.
    const unauth = await app.request("https://crm.example.com/oauth-mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("www-authenticate")).toBe(
      'Bearer resource_metadata="https://crm.example.com/.well-known/oauth-protected-resource/oauth-mcp", scope="crm"',
    );

    const badToken = await app.request("https://crm.example.com/oauth-mcp", {
      method: "POST",
      headers: { Authorization: "Bearer invalid.token" },
    });
    expect(badToken.status).toBe(401);
    expect(badToken.headers.get("www-authenticate")).toContain('error="invalid_token"');

    // 2. Discovery metadata endpoints.
    for (const path of [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/oauth-mcp",
    ]) {
      const res = await app.request(`https://crm.example.com${path}`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.resource).toBe("https://crm.example.com/oauth-mcp");
      expect(body.authorization_servers).toEqual(["https://crm.example.com"]);
      expect(body.scopes_supported).toEqual(["crm"]);
    }

    for (const path of [
      "/.well-known/oauth-authorization-server",
      "/.well-known/openid-configuration",
    ]) {
      const res = await app.request(`https://crm.example.com${path}`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.issuer).toBe("https://crm.example.com");
      expect(body.registration_endpoint).toBe("https://crm.example.com/oauth/register");
      expect(body.authorization_endpoint).toBe("https://crm.example.com/oauth/authorize");
      expect(body.token_endpoint).toBe("https://crm.example.com/oauth/token");
      expect(body.code_challenge_methods_supported).toEqual(["S256"]);
    }

    // 3. Dynamic client registration (RFC 7591).
    const badReg = await app.request("https://crm.example.com/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["http://evil.example.com/cb"] }),
    });
    expect(badReg.status).toBe(400);

    const regRes = await app.request("https://crm.example.com/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        redirect_uris: ["https://muse.ai/oauth/callback"],
        client_name: "Meta Muse",
      }),
    });
    expect(regRes.status).toBe(201);
    expect(regRes.headers.get("cache-control")).toBe("no-store");
    const reg = (await regRes.json()) as { client_id: string };
    const clientId = reg.client_id;

    // 4. /oauth/authorize rejects unregistered redirect URI without redirecting.
    const badRedirect = await app.request(
      `https://crm.example.com/oauth/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent("https://evil.example.com/cb")}&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256`,
    );
    expect(badRedirect.status).toBe(400);

    // Valid /oauth/authorize redirects to Google and sets the nonce cookie.
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
    const authRes = await app.request(
      `https://crm.example.com/oauth/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent("https://muse.ai/oauth/callback")}&state=muse-state-1&code_challenge=${challenge}&code_challenge_method=S256`,
    );
    expect(authRes.status).toBe(303);
    const location = authRes.headers.get("location")!;
    expect(location.startsWith("https://accounts.google.com/o/oauth2/v2/auth")).toBe(true);
    const googleUrl = new URL(location);
    expect(googleUrl.searchParams.get("client_id")).toBe("google-client-id-123");
    expect(googleUrl.searchParams.get("redirect_uri")).toBe(
      "https://crm.example.com/oauth/google/callback",
    );
    const loginState = googleUrl.searchParams.get("state")!;
    const setCookie = authRes.headers.get("set-cookie");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=Lax");
    const nonce = extractCookieValue(setCookie, OAUTH_NONCE_COOKIE)!;
    expect(nonce.length).toBeGreaterThan(10);

    // 5. /oauth/google/callback rejects missing cookie nonce.
    const missingCookie = await app.request(
      `https://crm.example.com/oauth/google/callback?code=g-code&state=${encodeURIComponent(loginState)}`,
    );
    expect(missingCookie.status).toBe(400);

    // With valid cookie nonce, renders Allow/Deny page with hidden grant.
    const cbRes = await app.request(
      `https://crm.example.com/oauth/google/callback?code=g-code&state=${encodeURIComponent(loginState)}`,
      { headers: { Cookie: `${OAUTH_NONCE_COOKIE}=${nonce}` } },
    );
    expect(cbRes.status).toBe(200);
    expect(cbRes.headers.get("cache-control")).toBe("no-store");
    const html = await cbRes.text();
    expect(html).toContain("Allow access to CRM?");
    expect(html).toContain("Meta Muse");
    expect(html).toContain("omer@example.com");
    expect(html).toContain("muse.ai");
    const grantMatch = html.match(/name="grant" value="([^"]+)"/);
    expect(grantMatch).not.toBeNull();
    const grant = grantMatch![1]!;

    // 6. Deny redirects back with error=access_denied and clears cookie.
    const denyRes = await app.request("https://crm.example.com/oauth/approve", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: `${OAUTH_NONCE_COOKIE}=${nonce}`,
      },
      body: new URLSearchParams({ grant, decision: "deny" }).toString(),
    });
    expect(denyRes.status).toBe(303);
    const denyLoc = new URL(denyRes.headers.get("location")!);
    expect(denyLoc.searchParams.get("error")).toBe("access_denied");
    expect(denyLoc.searchParams.get("state")).toBe("muse-state-1");
    expect(denyRes.headers.get("set-cookie")).toContain("Max-Age=0");

    // 7. Allow redirects back with authorization code + iss + state.
    const allowRes = await app.request("https://crm.example.com/oauth/approve", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: `${OAUTH_NONCE_COOKIE}=${nonce}`,
      },
      body: new URLSearchParams({ grant, decision: "allow" }).toString(),
    });
    expect(allowRes.status).toBe(303);
    const allowLoc = new URL(allowRes.headers.get("location")!);
    const authCode = allowLoc.searchParams.get("code")!;
    expect(authCode.length).toBeGreaterThan(20);
    expect(allowLoc.searchParams.get("iss")).toBe("https://crm.example.com");
    expect(allowLoc.searchParams.get("state")).toBe("muse-state-1");

    // 8. Token exchange checks PKCE verifier and single-use code.
    const wrongVerifierRes = await app.request("https://crm.example.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: authCode,
        client_id: clientId,
        redirect_uri: "https://muse.ai/oauth/callback",
        code_verifier: "wrong-verifier",
      }).toString(),
    });
    expect(wrongVerifierRes.status).toBe(400);

    const tokenRes = await app.request("https://crm.example.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: authCode,
        client_id: clientId,
        redirect_uri: "https://muse.ai/oauth/callback",
        code_verifier: verifier,
      }).toString(),
    });
    expect(tokenRes.status).toBe(200);
    expect(tokenRes.headers.get("cache-control")).toBe("no-store");
    const tokens = (await tokenRes.json()) as {
      access_token: string;
      refresh_token: string;
      token_type: string;
      expires_in: number;
      scope: string;
    };
    expect(tokens.token_type).toBe("Bearer");
    expect(tokens.scope).toBe("crm");

    // Replaying the same code fails.
    const replayRes = await app.request("https://crm.example.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: authCode,
        client_id: clientId,
        redirect_uri: "https://muse.ai/oauth/callback",
        code_verifier: verifier,
      }).toString(),
    });
    expect(replayRes.status).toBe(400);

    // 9. Call /oauth-mcp with the official MCP SDK client using the issued Bearer token.
    const client = new Client({ name: "oauth-mcp-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(
      new URL("https://crm.example.com/oauth-mcp"),
      {
        requestInit: {
          headers: { Authorization: `Bearer ${tokens.access_token}` },
        },
        fetch: (input, init) => {
          const req = input instanceof Request ? input : new Request(input, init);
          return Promise.resolve(app.fetch(req));
        },
      },
    );
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools.some((t) => t.name === "get_crm_config")).toBe(true);
    expect(tools.some((t) => t.name === "list_customers")).toBe(true);

    const cfgResult = await client.callTool({ name: "get_crm_config", arguments: {} });
    expect(cfgResult.isError).not.toBe(true);
    await client.close();

    // 10. Stateless call works even with a stale mcp-session-id header.
    const staleSessionRes = await app.request("https://crm.example.com/oauth-mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${tokens.access_token}`,
        "mcp-session-id": "a145dc51-710d-46ca-92a6-54a86885a75e",
        "mcp-protocol-version": "2025-11-25",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(staleSessionRes.status).toBe(200);
    expect(await staleSessionRes.text()).toContain("list_customers");

    // 11. Refresh token cannot call /oauth-mcp directly, but exchanges for a fresh access token.
    const refreshAsAccess = await app.request("https://crm.example.com/oauth-mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.refresh_token}` },
    });
    expect(refreshAsAccess.status).toBe(401);

    const refreshedRes = await app.request("https://crm.example.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
        client_id: clientId,
      }).toString(),
    });
    expect(refreshedRes.status).toBe(200);
    const refreshed = (await refreshedRes.json()) as { access_token: string };
    expect(oauth.checkAccessToken(refreshed.access_token)).toBe("omer@example.com");

    await mcpHandler.close();
  });

  it("rejects unauthorized Google accounts with 403 on /oauth/google/callback", async () => {
    const { store, service, scheduler } = makeMinimalService();
    const mcpHandler = createCrmMcpHandler(service);
    const oauth = new OAuthServer(TEST_OAUTH_CONFIG, {
      fetchFn: makeMockGoogleFetch("stranger@example.com", true),
    });
    const app = createApp({ store, smtp: SIMULATED_SMTP, scheduler, service, mcpHandler, oauth });

    const reg = (await (
      await app.request("https://crm.example.com/oauth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ redirect_uris: ["https://muse.ai/cb"] }),
      })
    ).json()) as { client_id: string };

    const authRes = await app.request(
      `https://crm.example.com/oauth/authorize?response_type=code&client_id=${encodeURIComponent(reg.client_id)}&redirect_uri=${encodeURIComponent("https://muse.ai/cb")}&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256`,
    );
    const loginState = new URL(authRes.headers.get("location")!).searchParams.get("state")!;
    const nonce = extractCookieValue(authRes.headers.get("set-cookie"), OAUTH_NONCE_COOKIE)!;

    const cbRes = await app.request(
      `https://crm.example.com/oauth/google/callback?code=g-code&state=${encodeURIComponent(loginState)}`,
      { headers: { Cookie: `${OAUTH_NONCE_COOKIE}=${nonce}` } },
    );
    expect(cbRes.status).toBe(403);
    expect(await cbRes.text()).toContain("stranger@example.com");

    await mcpHandler.close();
  });

  it("supports confidential clients using client_secret_basic on /oauth/token", async () => {
    const { store, service, scheduler } = makeMinimalService();
    const mcpHandler = createCrmMcpHandler(service);
    const oauth = new OAuthServer(TEST_OAUTH_CONFIG);
    const app = createApp({ store, smtp: SIMULATED_SMTP, scheduler, service, mcpHandler, oauth });

    const regRes = await app.request("https://crm.example.com/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        redirect_uris: ["https://client.example.com/cb"],
        client_name: "Confidential Client",
        token_endpoint_auth_method: "client_secret_basic",
      }),
    });
    expect(regRes.status).toBe(201);
    const reg = (await regRes.json()) as { client_id: string; client_secret: string };
    expect(reg.client_secret.length).toBeGreaterThan(20);

    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const code = oauth.mintCodeForTesting({
      id: "code-basic-1",
      client_id: reg.client_id,
      redirect_uri: "https://client.example.com/cb",
      code_challenge: pkceChallenge(verifier),
      email: "omer@example.com",
    });

    // Missing secret fails with 401 invalid_client.
    const noSecret = await app.request("https://crm.example.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: reg.client_id,
        code_verifier: verifier,
      }).toString(),
    });
    expect(noSecret.status).toBe(401);

    // Valid HTTP Basic credentials succeed.
    const basic = Buffer.from(
      `${encodeURIComponent(reg.client_id)}:${encodeURIComponent(reg.client_secret)}`,
      "utf8",
    ).toString("base64");
    const ok = await app.request("https://crm.example.com/oauth/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${basic}`,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: "https://client.example.com/cb",
        code_verifier: verifier,
      }).toString(),
    });
    expect(ok.status).toBe(200);
    await mcpHandler.close();
  });

  it("logs Google error details and returns a clean 500 error page when Google token exchange fails", async () => {
    const { store, service, scheduler } = makeMinimalService();
    const mcpHandler = createCrmMcpHandler(service);
    const failingFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: "invalid_grant",
            error_description: "Malformed auth code.",
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        ),
    ) as unknown as typeof fetch;
    const oauth = new OAuthServer(TEST_OAUTH_CONFIG, { fetchFn: failingFetch });
    const app = createApp({ store, smtp: SIMULATED_SMTP, scheduler, service, mcpHandler, oauth });

    const reg = (await (
      await app.request("https://crm.example.com/oauth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ redirect_uris: ["https://muse.ai/cb"] }),
      })
    ).json()) as { client_id: string };

    const authRes = await app.request(
      `https://crm.example.com/oauth/authorize?response_type=code&client_id=${encodeURIComponent(reg.client_id)}&redirect_uri=${encodeURIComponent("https://muse.ai/cb")}&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256`,
    );
    const loginState = new URL(authRes.headers.get("location")!).searchParams.get("state")!;
    const nonce = extractCookieValue(authRes.headers.get("set-cookie"), OAUTH_NONCE_COOKIE)!;

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const cbRes = await app.request(
        `https://crm.example.com/oauth/google/callback?code=stale-code&state=${encodeURIComponent(loginState)}`,
        { headers: { Cookie: `${OAUTH_NONCE_COOKIE}=${nonce}` } },
      );
      expect(cbRes.status).toBe(500);
      expect(await cbRes.text()).toContain("Signing in with Google failed");
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("invalid_grant - Malformed auth code."),
      );
    } finally {
      warnSpy.mockRestore();
    }

    await mcpHandler.close();
  });

  it("never falls through to SPA index.html or /api/* for unmatched /oauth, /oauth-mcp, or /.well-known paths", async () => {
    const os = await import("node:os");
    const tmpStaticDir = fs.mkdtempSync(path.join(os.tmpdir(), "crm-oauth-static-"));
    try {
      fs.writeFileSync(path.join(tmpStaticDir, "index.html"), "<!doctype html><html>CRM_APP_SHELL</html>");
      const { store, service, scheduler } = makeMinimalService();
      const mcpHandler = createCrmMcpHandler(service);
      const oauth = new OAuthServer(TEST_OAUTH_CONFIG);
      const app = createApp({
        store,
        smtp: SIMULATED_SMTP,
        scheduler,
        staticDir: tmpStaticDir,
        service,
        mcpHandler,
        oauth,
      });

      // Sanity check: the SPA shell is served on / when staticDir is configured.
      const rootRes = await app.request("https://crm.example.com/");
      expect(rootRes.status).toBe(200);
      expect(await rootRes.text()).toContain("CRM_APP_SHELL");

      const blockedPaths: Array<{ method: string; path: string; status: number }> = [
        { method: "GET", path: "/oauth", status: 404 },
        { method: "GET", path: "/oauth/", status: 404 },
        { method: "GET", path: "/oauth/foobar", status: 404 },
        { method: "GET", path: "/OAUTH/foobar", status: 404 },
        { method: "GET", path: "/%6fauth/foobar", status: 404 },
        { method: "GET", path: "//oauth/foobar", status: 404 },
        { method: "GET", path: "/oauth/..%2fapi%2fstate", status: 404 },
        { method: "GET", path: "/oauth/register", status: 404 },
        { method: "GET", path: "/oauth/token", status: 404 },
        { method: "GET", path: "/oauth/approve", status: 404 },
        { method: "GET", path: "/.well-known", status: 404 },
        { method: "GET", path: "/.well-known/foobar", status: 404 },
        { method: "GET", path: "/.WELL-KNOWN/oauth-protected-resource", status: 404 },
        { method: "GET", path: "/oauth-mcp/foobar", status: 404 },
        { method: "GET", path: "/OAUTH-MCP", status: 404 },
        { method: "GET", path: "/%6fauth-mcp", status: 401 },
        { method: "GET", path: "/does-not-exist", status: 404 },
        { method: "GET", path: "/random/nested/path", status: 404 },
        { method: "GET", path: "/webhooks/google-calendar", status: 404 },
        { method: "POST", path: "/webhooks/unknown", status: 404 },
      ];

      for (const { method, path: reqPath, status } of blockedPaths) {
        const res = await app.request(`https://crm.example.com${reqPath}`, { method });
        expect(res.status, `${method} ${reqPath}`).toBe(status);
        const text = await res.text();
        expect(text, `${method} ${reqPath}`).not.toContain("CRM_APP_SHELL");
      }

      // Disabled mode (oauth=null) also never falls through to index.html.
      const disabledApp = createApp({
        store,
        smtp: SIMULATED_SMTP,
        scheduler,
        staticDir: tmpStaticDir,
        service,
        mcpHandler,
        oauth: null,
      });
      const disabledOauth = await disabledApp.request("https://crm.example.com/oauth/foobar");
      expect(disabledOauth.status).toBe(503);
      expect(await disabledOauth.text()).not.toContain("CRM_APP_SHELL");

      const disabledWellKnown = await disabledApp.request(
        "https://crm.example.com/.well-known/oauth-protected-resource",
      );
      expect(disabledWellKnown.status).toBe(404);
      expect(await disabledWellKnown.text()).not.toContain("CRM_APP_SHELL");

      await mcpHandler.close();
    } finally {
      fs.rmSync(tmpStaticDir, { recursive: true, force: true });
    }
  });

  it("bypasses OAuth and webhook endpoints in the PWA service worker", () => {
    const sw = fs.readFileSync(path.resolve(process.cwd(), "src/client/public/sw.js"), "utf8");
    expect(sw).toContain('url.pathname === "/oauth-mcp"');
    expect(sw).toContain('url.pathname.startsWith("/oauth/")');
    expect(sw).toContain('url.pathname.startsWith("/webhooks/")');
    expect(sw).toContain('url.pathname.startsWith("/.well-known/")');
  });
});
