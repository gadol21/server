import crypto from "node:crypto";
import type { Context, Hono } from "hono";
import { z } from "zod";
import type { OAuthConfig } from "./config.js";

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";

export const OAUTH_MCP_PATH = "/oauth-mcp";
export const OAUTH_SCOPE = "crm";
export const OAUTH_NONCE_COOKIE = "crm_oauth";

const LOGIN_TTL_SEC = 10 * 60;
const CODE_TTL_SEC = 5 * 60;
const ACCESS_TTL_SEC = 60 * 60;
const REFRESH_TTL_SEC = 30 * 24 * 60 * 60;
// Client IDs do not expire on a timer; rotating OAUTH_TOKEN_SECRET revokes all of them.
const CLIENT_TTL_SEC = 100 * 365 * 24 * 60 * 60;

export type TokenKind = "client" | "login" | "grant" | "code" | "access" | "refresh";

const clientInfoSchema = z.object({
  redirect_uris: z.array(z.string().min(1)).min(1),
  name: z.string(),
  confidential: z.boolean(),
});

const authRequestSchema = z.object({
  client_id: z.string().min(1),
  client_name: z.string(),
  redirect_uri: z.string().min(1),
  state: z.string().nullable(),
  code_challenge: z.string().min(1),
  nonce: z.string().min(1),
});

const grantSchema = authRequestSchema.extend({
  email: z.string().min(1),
});

const codeBodySchema = z.object({
  id: z.string().min(1),
  client_id: z.string().min(1),
  redirect_uri: z.string().min(1),
  code_challenge: z.string().min(1),
  email: z.string().min(1),
});

const tokenBodySchema = z.object({
  client_id: z.string().min(1),
  email: z.string().min(1),
  aud: z.string().min(1),
});

const registerRequestSchema = z.object({
  redirect_uris: z.array(z.string()).default([]),
  client_name: z.string().optional(),
  token_endpoint_auth_method: z.string().optional(),
});

const googleTokensSchema = z.object({
  access_token: z.string().min(1),
});

const googleUserSchema = z.object({
  email: z.string().optional(),
  email_verified: z.boolean().optional(),
});

export type ClientInfo = z.infer<typeof clientInfoSchema>;
export type AuthRequest = z.infer<typeof authRequestSchema>;
export type GrantBody = z.infer<typeof grantSchema>;
export type CodeBody = z.infer<typeof codeBodySchema>;
export type TokenBody = z.infer<typeof tokenBodySchema>;

export interface OAuthServerOptions {
  fetchFn?: typeof fetch;
  nowSec?: () => number;
}

/**
 * Minimal stateless OAuth 2.1 authorization server for `/oauth-mcp`, matching
 * the HMAC-signed token + Google sign-in + email allowlist model used by `shufersal-mcp`.
 *
 * Everything handed out (client IDs, login state, approval grants, authorization codes,
 * access tokens, and refresh tokens) is HMAC-SHA256 signed with `OAUTH_TOKEN_SECRET`,
 * so nothing needs external storage except the in-memory set of redeemed code IDs.
 */
export class OAuthServer {
  readonly config: OAuthConfig;
  private readonly key: Buffer;
  private readonly fetchFn: typeof fetch;
  private readonly nowSec: () => number;
  /** Redeemed authorization codes (code id -> expiry unix seconds) so each works once. */
  private readonly usedCodes = new Map<string, number>();

  constructor(config: OAuthConfig, options: OAuthServerOptions = {}) {
    this.config = config;
    this.key = Buffer.from(config.tokenSecret, "utf8");
    this.fetchFn = options.fetchFn ?? fetch;
    this.nowSec = options.nowSec ?? (() => Math.floor(Date.now() / 1000));
  }

  get resourceUrl(): string {
    return `${this.config.publicUrl}${OAUTH_MCP_PATH}`;
  }

  get resourceMetadataUrl(): string {
    return `${this.config.publicUrl}/.well-known/oauth-protected-resource${OAUTH_MCP_PATH}`;
  }

  get googleRedirectUri(): string {
    return `${this.config.publicUrl}/oauth/google/callback`;
  }

  private get isHttps(): boolean {
    return this.config.publicUrl.startsWith("https://");
  }

  sign<T extends Record<string, unknown>>(kind: TokenKind, ttlSec: number, body: T): string {
    const payload = Buffer.from(
      JSON.stringify({
        kind,
        exp: this.nowSec() + ttlSec,
        ...body,
      }),
      "utf8",
    );
    const tag = crypto.createHmac("sha256", this.key).update(payload).digest();
    return `${payload.toString("base64url")}.${tag.toString("base64url")}`;
  }

  verify<T>(kind: TokenKind, token: string, schema: z.ZodType<T>): T | null {
    const dot = token.indexOf(".");
    if (dot <= 0 || dot === token.length - 1 || token.indexOf(".", dot + 1) !== -1) {
      return null;
    }
    const payloadB64 = token.slice(0, dot);
    const tagB64 = token.slice(dot + 1);
    let payload: Buffer;
    let tag: Buffer;
    try {
      payload = Buffer.from(payloadB64, "base64url");
      tag = Buffer.from(tagB64, "base64url");
    } catch {
      return null;
    }
    // Reject non-canonical base64url strings so every token has a unique representation.
    if (payload.toString("base64url") !== payloadB64 || tag.toString("base64url") !== tagB64) {
      return null;
    }
    const expectedTag = crypto.createHmac("sha256", this.key).update(payload).digest();
    if (tag.length !== expectedTag.length || !crypto.timingSafeEqual(tag, expectedTag)) {
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload.toString("utf8"));
    } catch {
      return null;
    }
    if (!parsed || typeof parsed !== "object") return null;
    const envelope = parsed as Record<string, unknown>;
    if (envelope.kind !== kind) return null;
    if (typeof envelope.exp !== "number" || !Number.isFinite(envelope.exp) || envelope.exp <= this.nowSec()) {
      return null;
    }
    const result = schema.safeParse(envelope);
    return result.success ? result.data : null;
  }

  emailAllowed(email: string): boolean {
    return this.config.allowedEmails.has(email.trim().toLowerCase());
  }

  /** Checks a Bearer access token for `/oauth-mcp` and returns the authenticated email. */
  checkAccessToken(token: string): string | null {
    const body = this.verify("access", token, tokenBodySchema);
    if (!body) return null;
    if (body.aud !== this.resourceUrl || !this.emailAllowed(body.email)) {
      return null;
    }
    return body.email;
  }

  /** Deterministic secret handed to a confidential client at registration. */
  clientSecret(clientId: string): string {
    return crypto
      .createHmac("sha256", this.key)
      .update(`client-secret:${clientId}`, "utf8")
      .digest("base64url");
  }

  /** Marks an authorization code as redeemed. Returns false if it was already used. */
  redeemCode(id: string): boolean {
    const now = this.nowSec();
    for (const [key, exp] of this.usedCodes.entries()) {
      if (exp <= now) this.usedCodes.delete(key);
    }
    if (this.usedCodes.has(id)) return false;
    this.usedCodes.set(id, now + CODE_TTL_SEC);
    return true;
  }

  issueTokens(clientId: string, email: string): {
    access_token: string;
    token_type: "Bearer";
    expires_in: number;
    refresh_token: string;
    scope: string;
  } {
    const body: TokenBody = {
      client_id: clientId,
      email,
      aud: this.resourceUrl,
    };
    return {
      access_token: this.sign("access", ACCESS_TTL_SEC, body),
      token_type: "Bearer",
      expires_in: ACCESS_TTL_SEC,
      refresh_token: this.sign("refresh", REFRESH_TTL_SEC, body),
      scope: OAUTH_SCOPE,
    };
  }

  wwwAuthenticateChallenge(hadToken: boolean): string {
    const errPart = hadToken ? ', error="invalid_token"' : "";
    return `Bearer resource_metadata="${this.resourceMetadataUrl}", scope="${OAUTH_SCOPE}"${errPart}`;
  }

  nonceCookieHeader(value: string, maxAgeSec: number): string {
    const secure = this.isHttps ? "; Secure" : "";
    return `${OAUTH_NONCE_COOKIE}=${value}; Path=/oauth; Max-Age=${maxAgeSec}; HttpOnly${secure}; SameSite=Lax`;
  }

  async fetchGoogleEmail(code: string): Promise<string> {
    const form = new URLSearchParams({
      code,
      client_id: this.config.googleClientId,
      client_secret: this.config.googleClientSecret,
      redirect_uri: this.googleRedirectUri,
      grant_type: "authorization_code",
    });
    const tokenRes = await this.fetchFn(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    if (!tokenRes.ok) {
      const detail = await readGoogleErrorDetail(tokenRes);
      throw new Error(
        `Google token exchange failed (HTTP ${tokenRes.status})${detail ? `: ${detail}` : ""}`,
      );
    }
    const tokens = googleTokensSchema.parse(await tokenRes.json());

    const userRes = await this.fetchFn(GOOGLE_USERINFO_URL, {
      method: "GET",
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    if (!userRes.ok) {
      const detail = await readGoogleErrorDetail(userRes);
      throw new Error(
        `Google userinfo failed (HTTP ${userRes.status})${detail ? `: ${detail}` : ""}`,
      );
    }
    const user = googleUserSchema.parse(await userRes.json());
    if (!user.email || user.email_verified !== true) {
      throw new Error("Google account has no verified email");
    }
    return user.email.trim().toLowerCase();
  }

  protectedResourceMetadata(): Record<string, unknown> {
    return {
      resource: this.resourceUrl,
      authorization_servers: [this.config.publicUrl],
      bearer_methods_supported: ["header"],
      scopes_supported: [OAUTH_SCOPE],
      resource_name: "CRM",
    };
  }

  authorizationServerMetadata(): Record<string, unknown> {
    const base = this.config.publicUrl;
    return {
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      scopes_supported: [OAUTH_SCOPE],
    };
  }

  /** Helper for tests to mint an authorization code as `/oauth/approve` would. */
  mintCodeForTesting(body: CodeBody): string {
    return this.sign("code", CODE_TTL_SEC, body);
  }
}

export function isLoopbackUrl(url: URL): boolean {
  return (
    url.hostname === "localhost" ||
    url.hostname === "127.0.0.1" ||
    url.hostname === "[::1]" ||
    url.hostname === "::1"
  );
}

export function validRedirectUri(uri: string): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.hash !== "") return false;
  return url.protocol === "https:" || (url.protocol === "http:" && isLoopbackUrl(url));
}

export function pkceChallenge(verifier: string): string {
  return crypto.createHash("sha256").update(verifier, "utf8").digest("base64url");
}

function randomToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getCookie(c: Context, name: string): string | null {
  const raw = c.req.header("cookie");
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) {
      return part.slice(eq + 1).trim();
    }
  }
  return null;
}

function parseBasicAuth(c: Context): { clientId: string; clientSecret: string } | null {
  const auth = c.req.header("authorization");
  if (!auth || !auth.startsWith("Basic ")) return null;
  const encoded = auth.slice("Basic ".length).trim();
  if (!encoded) return null;
  let decoded: string;
  try {
    decoded = Buffer.from(encoded, "base64").toString("utf8");
  } catch {
    return null;
  }
  const colon = decoded.indexOf(":");
  if (colon === -1) return null;
  const rawId = decoded.slice(0, colon);
  const rawSecret = decoded.slice(colon + 1);
  try {
    const clientId = decodeURIComponent(rawId.replace(/\+/g, " "));
    const clientSecret = decodeURIComponent(rawSecret.replace(/\+/g, " "));
    return { clientId, clientSecret };
  } catch {
    return null;
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function oauthError(
  c: Context,
  status: 400 | 401,
  error: string,
  description: string,
): Response {
  c.header("Cache-Control", "no-store");
  return c.json({ error, error_description: description }, status);
}

async function readGoogleErrorDetail(res: Response): Promise<string> {
  try {
    const raw = (await res.text()).trim();
    if (!raw) return "";
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const err = typeof parsed.error === "string" ? parsed.error : "";
      const desc = typeof parsed.error_description === "string" ? parsed.error_description : "";
      if (err && desc) return `${err} - ${desc}`;
      if (err) return err;
      if (desc) return desc;
    } catch {
      // Non-JSON error body from Google.
    }
    return raw.slice(0, 200);
  } catch {
    return "";
  }
}

function errorPage(c: Context, status: 400 | 403 | 500, message: string): Response {
  c.header("Cache-Control", "no-store");
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CRM sign-in</title></head><body style="font-family:system-ui,sans-serif;max-width:28rem;margin:3rem auto;padding:0 1rem;line-height:1.5"><h1>Can't sign in</h1><p>${escapeHtml(message)}</p></body></html>`;
  return c.html(html, status);
}

function redirectWith(
  c: Context,
  redirectUri: string,
  params: Array<[string, string]>,
  state: string | null,
): Response {
  let url: URL;
  try {
    url = new URL(redirectUri);
  } catch {
    return errorPage(c, 400, "The redirect URI is invalid.");
  }
  for (const [k, v] of params) {
    url.searchParams.append(k, v);
  }
  if (state !== null) {
    url.searchParams.append("state", state);
  }
  return c.redirect(url.toString(), 303);
}

function extractBearerToken(c: Context): string | null {
  const auth = c.req.header("authorization");
  if (!auth) return null;
  if (!auth.startsWith("Bearer ")) return null;
  const token = auth.slice("Bearer ".length).trim();
  return token || null;
}

function readFormString(body: Record<string, string | File | (string | File)[]>, key: string): string | undefined {
  const val = body[key];
  return typeof val === "string" ? val : undefined;
}

const OAUTH_NAMESPACE_RE = /^\/(oauth-mcp|oauth|\.well-known)(\/|$)/i;
const WELL_KNOWN_NAMESPACE_RE = /^\/\.well-known(\/|$)/i;

function normalizedPathVariants(pathname: string): string[] {
  const collapsed = pathname.replace(/\/+/g, "/");
  const variants = [collapsed];
  try {
    const decoded = decodeURIComponent(pathname).replace(/\/+/g, "/");
    if (decoded !== collapsed) variants.push(decoded);
  } catch {
    // Malformed percent-encoding: fall back to raw collapsed path only.
  }
  return variants;
}

function matchesNamespace(pathname: string, re: RegExp): boolean {
  return normalizedPathVariants(pathname).some((p) => re.test(p));
}

/**
 * Registers OAuth 2.1 metadata, Dynamic Client Registration, Google authorization flow,
 * token exchange, and the bearer-protected `/oauth-mcp` endpoint on the Hono app.
 *
 * When `oauth` is null (OAuth env vars not configured), mounts explicit disabled responses
 * on `/oauth-mcp`, `/oauth/*`, and `/.well-known/*` so requests never fall through to the SPA
 * or unauthenticated MCP.
 */
export function registerOAuthMcpRoutes(
  app: Hono,
  oauth: OAuthServer | null,
  handleMcp: (c: Context) => Response | Promise<Response>,
): void {
  if (!oauth) {
    app.use("*", async (c, next) => {
      if (matchesNamespace(c.req.path, WELL_KNOWN_NAMESPACE_RE)) {
        return c.json({ error: "Not found" }, 404);
      }
      if (matchesNamespace(c.req.path, OAUTH_NAMESPACE_RE)) {
        return c.json({ error: "OAuth MCP is not configured" }, 503);
      }
      await next();
    });
    return;
  }

  // Structured OAuth request logging (never logs query strings, bodies, codes, or secrets)
  app.use("/oauth/*", async (c, next) => {
    const start = Date.now();
    await next();
    console.log(`[oauth] ${c.req.method} ${c.req.path} ${c.res.status} ${Date.now() - start}ms`);
  });
  app.use("/.well-known/*", async (c, next) => {
    const start = Date.now();
    await next();
    console.log(`[oauth] ${c.req.method} ${c.req.path} ${c.res.status} ${Date.now() - start}ms`);
  });

  // ---- Protected Resource & Authorization Server Metadata ----
  app.get("/.well-known/oauth-protected-resource", (c) => c.json(oauth.protectedResourceMetadata()));
  app.get(`/.well-known/oauth-protected-resource${OAUTH_MCP_PATH}`, (c) =>
    c.json(oauth.protectedResourceMetadata()),
  );
  app.get("/.well-known/oauth-authorization-server", (c) =>
    c.json(oauth.authorizationServerMetadata()),
  );
  app.get("/.well-known/openid-configuration", (c) =>
    c.json(oauth.authorizationServerMetadata()),
  );

  // ---- Dynamic Client Registration (RFC 7591) ----
  app.post("/oauth/register", async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return oauthError(c, 400, "invalid_client_metadata", "Request body must be valid JSON");
    }
    const parsed = registerRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return oauthError(c, 400, "invalid_client_metadata", "Invalid client registration metadata");
    }
    const req = parsed.data;
    if (req.redirect_uris.length === 0) {
      return oauthError(c, 400, "invalid_redirect_uri", "redirect_uris is required");
    }
    const badUri = req.redirect_uris.find((u) => !validRedirectUri(u));
    if (badUri !== undefined) {
      return oauthError(
        c,
        400,
        "invalid_redirect_uri",
        `redirect URI must be https or loopback: ${badUri}`,
      );
    }
    const authMethod = req.token_endpoint_auth_method ?? "none";
    let confidential: boolean;
    if (authMethod === "none") {
      confidential = false;
    } else if (authMethod === "client_secret_post" || authMethod === "client_secret_basic") {
      confidential = true;
    } else {
      return oauthError(
        c,
        400,
        "invalid_client_metadata",
        `unsupported token_endpoint_auth_method: ${authMethod}`,
      );
    }

    const info: ClientInfo = {
      redirect_uris: req.redirect_uris,
      name: req.client_name?.trim() || "An MCP client",
      confidential,
    };
    const clientId = oauth.sign("client", CLIENT_TTL_SEC, info);
    const body: Record<string, unknown> = {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: info.name,
      redirect_uris: info.redirect_uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: authMethod,
    };
    if (confidential) {
      body.client_secret = oauth.clientSecret(clientId);
      body.client_secret_expires_at = 0;
    }
    console.log(`[oauth] registered client=${info.name} auth_method=${authMethod}`);
    c.header("Cache-Control", "no-store");
    return c.json(body, 201);
  });

  // ---- Authorization endpoint (redirects to Google sign-in) ----
  app.get("/oauth/authorize", (c) => {
    const clientId = c.req.query("client_id");
    if (!clientId) {
      return errorPage(c, 400, "The request has no client_id.");
    }
    const client = oauth.verify("client", clientId, clientInfoSchema);
    if (!client) {
      return errorPage(c, 400, "Unknown client. Try connecting the app again.");
    }
    const requestedRedirect = c.req.query("redirect_uri");
    let redirectUri: string;
    if (requestedRedirect !== undefined) {
      if (!client.redirect_uris.includes(requestedRedirect)) {
        return errorPage(c, 400, "The redirect URI doesn't match this client.");
      }
      redirectUri = requestedRedirect;
    } else if (client.redirect_uris.length === 1) {
      redirectUri = client.redirect_uris[0]!;
    } else {
      return errorPage(c, 400, "The redirect URI doesn't match this client.");
    }

    const state = c.req.query("state") ?? null;
    const fail = (error: string, description: string) =>
      redirectWith(
        c,
        redirectUri,
        [
          ["error", error],
          ["error_description", description],
        ],
        state,
      );

    if (c.req.query("response_type") !== "code") {
      return fail("unsupported_response_type", "only response_type=code is supported");
    }
    const codeChallenge = c.req.query("code_challenge");
    if (!codeChallenge) {
      return fail("invalid_request", "PKCE code_challenge is required");
    }
    if (c.req.query("code_challenge_method") !== "S256") {
      return fail("invalid_request", "code_challenge_method must be S256");
    }

    const nonce = randomToken();
    const authRequest: AuthRequest = {
      client_id: clientId,
      client_name: client.name,
      redirect_uri: redirectUri,
      state,
      code_challenge: codeChallenge,
      nonce,
    };
    const loginState = oauth.sign("login", LOGIN_TTL_SEC, authRequest);
    const googleUrl = new URL(GOOGLE_AUTH_URL);
    googleUrl.searchParams.set("client_id", oauth.config.googleClientId);
    googleUrl.searchParams.set("redirect_uri", oauth.googleRedirectUri);
    googleUrl.searchParams.set("response_type", "code");
    googleUrl.searchParams.set("scope", "openid email");
    googleUrl.searchParams.set("state", loginState);
    googleUrl.searchParams.set("prompt", "select_account");

    c.header("Set-Cookie", oauth.nonceCookieHeader(nonce, LOGIN_TTL_SEC));
    c.header("Cache-Control", "no-store");
    return c.redirect(googleUrl.toString(), 303);
  });

  // ---- Google OAuth callback -> explicit Allow/Deny page ----
  app.get("/oauth/google/callback", async (c) => {
    const stateParam = c.req.query("state");
    const cookieNonce = getCookie(c, OAUTH_NONCE_COOKIE);
    const request = stateParam ? oauth.verify("login", stateParam, authRequestSchema) : null;
    if (!request || !cookieNonce || !timingSafeEqualStr(cookieNonce, request.nonce)) {
      return errorPage(
        c,
        400,
        "This sign-in link expired or was opened in a different browser. Start again from the app.",
      );
    }

    const googleError = c.req.query("error");
    if (googleError) {
      return redirectWith(
        c,
        request.redirect_uri,
        [
          ["error", "access_denied"],
          ["error_description", googleError],
        ],
        request.state,
      );
    }

    const code = c.req.query("code");
    if (!code) {
      return errorPage(c, 400, "Google didn't return a sign-in code.");
    }

    let email: string;
    try {
      email = await oauth.fetchGoogleEmail(code);
    } catch (err) {
      console.warn(
        `[oauth] Google sign-in failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return errorPage(c, 500, "Signing in with Google failed. Try again.");
    }

    if (!oauth.emailAllowed(email)) {
      console.warn(`[oauth] sign-in rejected: email=${email} not in OAUTH_ALLOWED_EMAILS`);
      return errorPage(c, 403, `${email} isn't allowed to use this server.`);
    }

    let redirectHost = "";
    try {
      redirectHost = new URL(request.redirect_uri).host;
    } catch {
      redirectHost = "";
    }

    const grant = oauth.sign("grant", LOGIN_TTL_SEC, {
      ...request,
      email,
    });

    c.header("Cache-Control", "no-store");
    const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Allow access to CRM</title>
<style>body{font-family:system-ui,sans-serif;max-width:28rem;margin:3rem auto;padding:0 1rem;line-height:1.5}
button{font-size:1rem;padding:.6rem 1.2rem;margin-right:.5rem;border-radius:.4rem;border:1px solid #888;cursor:pointer}
.allow{background:#1a73e8;color:#fff;border-color:#1a73e8}</style></head><body>
<h1>Allow access to CRM?</h1>
<p><b>${escapeHtml(request.client_name)}</b> wants to use your CRM: read and update customers, lessons, performances, payments, timelines, and send customer emails.</p>
<p>You're signed in as <b>${escapeHtml(email)}</b>. After you allow it, you'll be sent back to <b>${escapeHtml(redirectHost)}</b>.</p>
<form method="post" action="/oauth/approve">
<input type="hidden" name="grant" value="${escapeHtml(grant)}">
<button class="allow" name="decision" value="allow">Allow</button>
<button name="decision" value="deny">Deny</button>
</form></body></html>`;
    return c.html(html, 200);
  });

  // ---- Approval form submission ----
  app.post("/oauth/approve", async (c) => {
    const form = await c.req.parseBody();
    const grantToken = readFormString(form, "grant");
    const decision = readFormString(form, "decision");
    const cookieNonce = getCookie(c, OAUTH_NONCE_COOKIE);
    const grant = grantToken ? oauth.verify("grant", grantToken, grantSchema) : null;
    if (!grant || !cookieNonce || !timingSafeEqualStr(cookieNonce, grant.nonce)) {
      return errorPage(c, 400, "This approval expired. Start again from the app.");
    }

    c.header("Set-Cookie", oauth.nonceCookieHeader("", 0));
    c.header("Cache-Control", "no-store");

    if (decision !== "allow") {
      return redirectWith(c, grant.redirect_uri, [["error", "access_denied"]], grant.state);
    }

    const code = oauth.sign("code", CODE_TTL_SEC, {
      id: randomToken(),
      client_id: grant.client_id,
      redirect_uri: grant.redirect_uri,
      code_challenge: grant.code_challenge,
      email: grant.email,
    });
    console.log(`[oauth] authorized email=${grant.email} client=${grant.client_name}`);
    return redirectWith(
      c,
      grant.redirect_uri,
      [
        ["code", code],
        ["iss", oauth.config.publicUrl],
      ],
      grant.state,
    );
  });

  // ---- Token endpoint (authorization_code & refresh_token) ----
  app.post("/oauth/token", async (c) => {
    const form = await c.req.parseBody();
    const basic = parseBasicAuth(c);
    const grantType = readFormString(form, "grant_type") ?? "";
    const clientId = readFormString(form, "client_id") ?? basic?.clientId;
    const clientSecret = readFormString(form, "client_secret") ?? basic?.clientSecret;

    if (!clientId) {
      return oauthError(c, 401, "invalid_client", "unknown client or bad secret");
    }
    const client = oauth.verify("client", clientId, clientInfoSchema);
    if (!client) {
      return oauthError(c, 401, "invalid_client", "unknown client or bad secret");
    }
    if (client.confidential) {
      const expected = oauth.clientSecret(clientId);
      if (!clientSecret || !timingSafeEqualStr(clientSecret, expected)) {
        return oauthError(c, 401, "invalid_client", "unknown client or bad secret");
      }
    }

    if (grantType === "authorization_code") {
      const rawCode = readFormString(form, "code");
      const code = rawCode ? oauth.verify("code", rawCode, codeBodySchema) : null;
      if (!code) {
        return oauthError(c, 400, "invalid_grant", "code is invalid or expired");
      }
      if (code.client_id !== clientId) {
        return oauthError(c, 400, "invalid_grant", "code was issued to another client");
      }
      const redirectUri = readFormString(form, "redirect_uri");
      if (redirectUri !== undefined && redirectUri !== code.redirect_uri) {
        return oauthError(c, 400, "invalid_grant", "redirect_uri doesn't match");
      }
      const verifier = readFormString(form, "code_verifier");
      if (!verifier) {
        return oauthError(c, 400, "invalid_grant", "code_verifier is required");
      }
      if (!timingSafeEqualStr(pkceChallenge(verifier), code.code_challenge)) {
        return oauthError(c, 400, "invalid_grant", "code_verifier doesn't match");
      }
      if (!oauth.redeemCode(code.id)) {
        return oauthError(c, 400, "invalid_grant", "code was already used");
      }
      if (!oauth.emailAllowed(code.email)) {
        return oauthError(c, 400, "invalid_grant", "user is no longer allowed");
      }
      c.header("Cache-Control", "no-store");
      return c.json(oauth.issueTokens(clientId, code.email), 200);
    }

    if (grantType === "refresh_token") {
      const rawRefresh = readFormString(form, "refresh_token");
      const token = rawRefresh ? oauth.verify("refresh", rawRefresh, tokenBodySchema) : null;
      if (!token) {
        return oauthError(c, 400, "invalid_grant", "refresh token is invalid or expired");
      }
      if (token.client_id !== clientId) {
        return oauthError(c, 400, "invalid_grant", "refresh token was issued to another client");
      }
      if (!oauth.emailAllowed(token.email)) {
        return oauthError(c, 400, "invalid_grant", "user is no longer allowed");
      }
      c.header("Cache-Control", "no-store");
      return c.json(oauth.issueTokens(clientId, token.email), 200);
    }

    return oauthError(
      c,
      400,
      "unsupported_grant_type",
      "use authorization_code or refresh_token",
    );
  });

  // ---- OAuth-protected Streamable HTTP MCP endpoint ----
  app.all(OAUTH_MCP_PATH, async (c) => {
    const start = Date.now();
    const token = extractBearerToken(c);
    const email = token ? oauth.checkAccessToken(token) : null;
    if (!email) {
      c.header("WWW-Authenticate", oauth.wwwAuthenticateChallenge(token !== null));
      console.log(
        `[oauth-mcp] ${c.req.method} ${c.req.path} 401 ${Date.now() - start}ms`,
      );
      return c.body(null, 401);
    }
    const res = await handleMcp(c);
    console.log(
      `[oauth-mcp] ${c.req.method} ${c.req.path} ${res.status} ${Date.now() - start}ms user=${email}`,
    );
    return res;
  });

  // Never let unmatched paths, wrong methods, case variants, or encoded segments under
  // /oauth-mcp, /oauth, or /.well-known fall through to static files or the SPA index.html.
  app.use("*", async (c, next) => {
    if (matchesNamespace(c.req.path, OAUTH_NAMESPACE_RE)) {
      c.header("Cache-Control", "no-store");
      return c.json({ error: "Not found" }, 404);
    }
    await next();
  });
}
