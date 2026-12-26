import crypto from "node:crypto";

export interface ServiceAccountKey {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export function parseServiceAccount(raw: string): ServiceAccountKey {
  const trimmed = raw.trim();
  let parsed: Partial<ServiceAccountKey>;
  try {
    const jsonText = trimmed.startsWith("{")
      ? trimmed
      : Buffer.from(trimmed, "base64").toString("utf8");
    parsed = JSON.parse(jsonText) as Partial<ServiceAccountKey>;
  } catch (err) {
    throw new Error(
      `Invalid GOOGLE_SERVICE_ACCOUNT_JSON_B64: failed to decode/parse JSON (${
        err instanceof Error ? err.message : String(err)
      })`,
    );
  }
  if (!parsed.client_email || !parsed.private_key) {
    throw new Error("Invalid GOOGLE_SERVICE_ACCOUNT_JSON_B64: missing client_email or private_key");
  }
  return {
    client_email: parsed.client_email,
    private_key: parsed.private_key,
    token_uri: parsed.token_uri || "https://oauth2.googleapis.com/token",
  };
}

export function extractGoogleErrorDetail(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } | string };
    if (typeof parsed.error === "string" && parsed.error.trim()) return parsed.error.trim();
    if (parsed.error && typeof parsed.error === "object" && parsed.error.message) {
      return parsed.error.message.trim();
    }
  } catch {
    // Not JSON; fall through to trimmed text.
  }
  return body.trim().slice(0, 220);
}

function base64Url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

/**
 * Mints and caches Google OAuth2 bearer tokens using a Service Account RSA JWT assertion.
 * Shared across Google Sheets and Google Calendar integrations.
 */
export class GoogleServiceAccountTokenProvider {
  readonly serviceAccount: ServiceAccountKey;
  private readonly scope: string;
  private readonly fetchImpl: typeof fetch;
  private cachedToken: { token: string; expiresAtMs: number } | null = null;
  private inFlight: Promise<string> | null = null;

  constructor(
    serviceAccountOrRaw: ServiceAccountKey | string,
    scope: string,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.serviceAccount =
      typeof serviceAccountOrRaw === "string"
        ? parseServiceAccount(serviceAccountOrRaw)
        : serviceAccountOrRaw;
    this.scope = scope;
    this.fetchImpl = fetchImpl;
  }

  async getAccessToken(): Promise<string> {
    const now = Date.now();
    if (this.cachedToken && this.cachedToken.expiresAtMs - 60_000 > now) {
      return this.cachedToken.token;
    }
    if (this.inFlight) {
      return this.inFlight;
    }
    const task = this.mintToken(now).finally(() => {
      this.inFlight = null;
    });
    this.inFlight = task;
    return task;
  }

  private async mintToken(now: number): Promise<string> {
    const iat = Math.floor(now / 1000);
    const exp = iat + 3600;
    const tokenUri = this.serviceAccount.token_uri || "https://oauth2.googleapis.com/token";
    const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const payload = base64Url(
      JSON.stringify({
        iss: this.serviceAccount.client_email,
        scope: this.scope,
        aud: tokenUri,
        iat,
        exp,
      }),
    );
    const signingInput = `${header}.${payload}`;
    let signature: string;
    try {
      const signer = crypto.createSign("RSA-SHA256");
      signer.update(signingInput);
      signature = base64Url(signer.sign(this.serviceAccount.private_key));
    } catch (err) {
      throw new Error(
        `חתימת מפתח Google Service Account נכשלה – בדוק את GOOGLE_SERVICE_ACCOUNT_JSON_B64 (${
          err instanceof Error ? err.message : String(err)
        })`,
      );
    }
    const assertion = `${signingInput}.${signature}`;

    let resp: Response;
    try {
      resp = await this.fetchImpl(tokenUri, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion,
        }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new Error(
        `לא ניתן להתחבר לשרת האימות של Google (רשת או פסק זמן): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    const data = (await resp.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };
    if (!resp.ok || !data.access_token) {
      const reason = data.error_description || data.error || `HTTP ${resp.status}`;
      throw new Error(
        `אימות מול Google Service Account (${this.serviceAccount.client_email}) נכשל: ${reason}`,
      );
    }
    this.cachedToken = {
      token: data.access_token,
      expiresAtMs: now + (data.expires_in ?? 3600) * 1000,
    };
    return data.access_token;
  }
}
