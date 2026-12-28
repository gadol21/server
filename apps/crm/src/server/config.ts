import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

export interface SmtpConfig {
  host: string;
  port: number;
  security: "starttls" | "ssl" | "none";
  user: string;
  password: string;
  from_email: string;
  reply_to: string;
}

export interface IncomeSheetConfig {
  serviceAccountRaw: string;
  sheetId: string;
  /** Optional legacy/template tab override if no 4-digit year tabs exist yet. */
  templateTabName?: string;
}

export const GOOGLE_CALENDAR_WEBHOOK_PATH = "/webhooks/google-calendar";

export interface GoogleCalendarConfig {
  serviceAccountRaw: string;
  calendarId: string;
  timeZone: string;
  /** Public HTTPS webhook callback URL for Google Calendar push notifications, or null when polling-only. */
  webhookUrl?: string | null;
}

export interface GeminiConfig {
  apiKey: string;
  model: string;
}

export interface SumitSyncConfig {
  budgetInternalUrl: string;
  internalSecret: string;
}

export interface OAuthConfig {
  /** Public base URL of this server, without `/oauth-mcp` and without a trailing slash. */
  publicUrl: string;
  googleClientId: string;
  googleClientSecret: string;
  /** Lowercased Google account emails allowed to authorize `/oauth-mcp`. */
  allowedEmails: Set<string>;
  tokenSecret: string;
}

export interface PushEnvConfig {
  vapidPublicKey: string;
  vapidPrivateKey: string;
  vapidSubject: string;
}

export interface EnvConfig {
  mysqlUrl: string;
  host: string;
  port: number;
  tz: string;
  publicUrl: string | null;
  smtp: SmtpConfig;
  incomeSheet: IncomeSheetConfig | null;
  googleCalendar: GoogleCalendarConfig | null;
  gemini: GeminiConfig | null;
  sumitSync: SumitSyncConfig;
  oauth: OAuthConfig | null;
  push: PushEnvConfig;
}

export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

const envSchema = z.object({
  MYSQL_URL: z.string().min(1, "MYSQL_URL is required (see .env.example)"),
  BIND_ADDR: z.string().optional(),
  HOST: z.string().optional(),
  PORT: z.coerce.number().int().min(1).max(65535).optional(),
  TZ: z.string().default("Asia/Jerusalem"),
  PUBLIC_URL: z.string().default(""),
  SMTP_HOST: z.string().default(""),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_SECURITY: z.enum(["starttls", "ssl", "none"]).default("starttls"),
  SMTP_USER: z.string().default(""),
  SMTP_PASSWORD: z.string().default(""),
  SMTP_FROM_EMAIL: z.string().default(""),
  SMTP_REPLY_TO: z.string().default(""),
  GOOGLE_SERVICE_ACCOUNT_JSON_B64: z.string().default(""),
  INCOME_SHEET_ID: z.string().default(""),
  INCOME_SHEET_TAB: z.string().default(""),
  GOOGLE_CALENDAR_ID: z.string().default(""),
  GEMINI_API_KEY: z.string().default(""),
  GEMINI_MODEL: z.string().default(DEFAULT_GEMINI_MODEL),
  BUDGET_INTERNAL_URL: z.string().default("http://budget-tracking:3000"),
  INTERNAL_SUMIT_SECRET: z.string().default(""),
  OAUTH_PUBLIC_URL: z.string().default(""),
  OAUTH_ALLOWED_EMAILS: z.string().default(""),
  GOOGLE_CLIENT_ID: z.string().default(""),
  GOOGLE_CLIENT_SECRET: z.string().default(""),
  OAUTH_TOKEN_SECRET: z.string().default(""),
  VAPID_PUBLIC_KEY: z.string().default(""),
  VAPID_PRIVATE_KEY: z.string().default(""),
  VAPID_SUBJECT: z.string().default(""),
});

export function loadDotEnv(envPath = path.resolve(process.cwd(), ".env")): void {
  if (fs.existsSync(envPath) && typeof process.loadEnvFile === "function") {
    process.loadEnvFile(envPath);
  }
}

export function parseBindAddr(
  bindAddr: string | undefined,
  fallbackHost: string | undefined,
  fallbackPort: number | undefined,
): { host: string; port: number } {
  if (bindAddr && bindAddr.trim()) {
    const raw = bindAddr.trim();
    const lastColon = raw.lastIndexOf(":");
    if (lastColon > 0) {
      const host = raw.slice(0, lastColon).replace(/^\[|\]$/g, "");
      const port = Number.parseInt(raw.slice(lastColon + 1), 10);
      if (host && Number.isInteger(port) && port >= 1 && port <= 65535) {
        return { host, port };
      }
    }
    throw new Error(`Invalid BIND_ADDR: ${bindAddr} (expected host:port, e.g. 0.0.0.0:3000)`);
  }
  return {
    host: fallbackHost?.trim() || "127.0.0.1",
    port: fallbackPort ?? 3000,
  };
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "::1";
}

function parsePublicUrl(parsed: z.infer<typeof envSchema>): { url: string | null; parsedUrl: URL | null } {
  const fromPublic = parsed.PUBLIC_URL.trim().replace(/\/+$/, "");
  const fromLegacy = parsed.OAUTH_PUBLIC_URL.trim().replace(/\/+$/, "");
  const raw = fromPublic || fromLegacy;
  const varName = fromPublic ? "PUBLIC_URL" : "OAUTH_PUBLIC_URL";

  if (!raw) {
    return { url: null, parsedUrl: null };
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(raw);
  } catch {
    throw new Error(`${varName} is not a valid URL: ${raw}`);
  }
  if (
    parsedUrl.protocol !== "https:" &&
    !(parsedUrl.protocol === "http:" && isLoopbackHost(parsedUrl.hostname))
  ) {
    throw new Error(`${varName} must use https (or http on localhost/loopback)`);
  }
  if (parsedUrl.search || parsedUrl.hash) {
    throw new Error(`${varName} must not contain a query string or fragment`);
  }

  return { url: raw, parsedUrl };
}

function parseOAuthConfig(
  parsed: z.infer<typeof envSchema>,
  publicUrl: string | null,
): OAuthConfig | null {
  const allowedEmailsRaw = parsed.OAUTH_ALLOWED_EMAILS.trim();
  const googleClientId = parsed.GOOGLE_CLIENT_ID.trim();
  const googleClientSecret = parsed.GOOGLE_CLIENT_SECRET.trim();
  const tokenSecret = parsed.OAUTH_TOKEN_SECRET.trim();
  const legacyOAuthPublicUrl = parsed.OAUTH_PUBLIC_URL.trim();
  const hasPublicUrl = Boolean(parsed.PUBLIC_URL.trim());

  const hasAnyOAuthSpecific = Boolean(
    allowedEmailsRaw || googleClientId || googleClientSecret || tokenSecret,
  );

  // PUBLIC_URL alone is valid (e.g. for Google Calendar push notifications without OAuth MCP).
  // Legacy OAUTH_PUBLIC_URL alone still errors as an incomplete OAuth config.
  if (!hasAnyOAuthSpecific) {
    if (legacyOAuthPublicUrl && !hasPublicUrl) {
      throw new Error(
        "Incomplete OAuth MCP configuration: missing OAUTH_ALLOWED_EMAILS, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, OAUTH_TOKEN_SECRET",
      );
    }
    return null;
  }

  const missing: string[] = [];
  if (!publicUrl) missing.push("PUBLIC_URL");
  if (!allowedEmailsRaw) missing.push("OAUTH_ALLOWED_EMAILS");
  if (!googleClientId) missing.push("GOOGLE_CLIENT_ID");
  if (!googleClientSecret) missing.push("GOOGLE_CLIENT_SECRET");
  if (!tokenSecret) missing.push("OAUTH_TOKEN_SECRET");
  if (missing.length > 0) {
    throw new Error(`Incomplete OAuth MCP configuration: missing ${missing.join(", ")}`);
  }

  const allowedEmails = new Set(
    allowedEmailsRaw
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter((e) => e.length > 0),
  );
  if (allowedEmails.size === 0) {
    throw new Error("OAUTH_ALLOWED_EMAILS has no email addresses");
  }
  if (Buffer.byteLength(tokenSecret, "utf8") < 32) {
    throw new Error(
      "OAUTH_TOKEN_SECRET must be at least 32 characters (try `openssl rand -hex 32`)",
    );
  }

  return {
    publicUrl: publicUrl!,
    googleClientId,
    googleClientSecret,
    allowedEmails,
    tokenSecret,
  };
}

export function resolveGeminiModel(raw: string): string {
  const normalized = raw.trim().replace(/^models\//, "");
  if (!normalized) return DEFAULT_GEMINI_MODEL;
  if (normalized === "gemini-2.5-flash-lite" || normalized.startsWith("gemini-2.5-flash-lite-")) {
    console.warn(
      `[config] GEMINI_MODEL=${normalized} is deprecated and unavailable; using ${DEFAULT_GEMINI_MODEL} instead. Please update GEMINI_MODEL in your environment.`,
    );
    return DEFAULT_GEMINI_MODEL;
  }
  return normalized;
}

export function loadEnvConfig(env: NodeJS.ProcessEnv = process.env): EnvConfig {
  const parsed = envSchema.parse(env);
  const { host, port } = parseBindAddr(parsed.BIND_ADDR, parsed.HOST, parsed.PORT);
  const saRaw = parsed.GOOGLE_SERVICE_ACCOUNT_JSON_B64.trim();
  const sheetId = parsed.INCOME_SHEET_ID.trim();
  const templateTab = parsed.INCOME_SHEET_TAB.trim();
  const calendarId = parsed.GOOGLE_CALENDAR_ID.trim();
  const tz = parsed.TZ || "Asia/Jerusalem";
  const geminiKey = parsed.GEMINI_API_KEY.trim();
  const { url: publicUrl, parsedUrl } = parsePublicUrl(parsed);
  const oauth = parseOAuthConfig(parsed, publicUrl);
  // Google Calendar push notifications require a public HTTPS callback URL (non-loopback).
  const calendarWebhookUrl =
    publicUrl && parsedUrl && parsedUrl.protocol === "https:" && !isLoopbackHost(parsedUrl.hostname)
      ? `${publicUrl}${GOOGLE_CALENDAR_WEBHOOK_PATH}`
      : null;

  const vapidPublicKey = parsed.VAPID_PUBLIC_KEY.trim();
  const vapidPrivateKey = parsed.VAPID_PRIVATE_KEY.trim();
  const rawVapidSubject = parsed.VAPID_SUBJECT.trim();
  const smtpFrom = parsed.SMTP_FROM_EMAIL.trim();
  const defaultVapidSubject =
    publicUrl && parsedUrl && parsedUrl.protocol === "https:" && !isLoopbackHost(parsedUrl.hostname)
      ? publicUrl
      : smtpFrom
        ? `mailto:${smtpFrom}`
        : "mailto:crm@localhost";

  return {
    mysqlUrl: parsed.MYSQL_URL,
    host,
    port,
    tz,
    publicUrl,
    smtp: {
      host: parsed.SMTP_HOST.trim(),
      port: parsed.SMTP_PORT,
      security: parsed.SMTP_SECURITY,
      user: parsed.SMTP_USER.trim(),
      password: parsed.SMTP_PASSWORD,
      from_email: smtpFrom,
      reply_to: parsed.SMTP_REPLY_TO.trim(),
    },
    incomeSheet:
      saRaw && sheetId
        ? {
            serviceAccountRaw: saRaw,
            sheetId,
            ...(templateTab ? { templateTabName: templateTab } : {}),
          }
        : null,
    googleCalendar:
      saRaw && calendarId
        ? {
            serviceAccountRaw: saRaw,
            calendarId,
            timeZone: tz,
            webhookUrl: calendarWebhookUrl,
          }
        : null,
    gemini: geminiKey
      ? {
          apiKey: geminiKey,
          model: resolveGeminiModel(parsed.GEMINI_MODEL),
        }
      : null,
    sumitSync: {
      budgetInternalUrl: parsed.BUDGET_INTERNAL_URL.trim().replace(/\/+$/, ""),
      internalSecret: parsed.INTERNAL_SUMIT_SECRET.trim(),
    },
    oauth,
    push: {
      vapidPublicKey,
      vapidPrivateKey,
      vapidSubject: rawVapidSubject || defaultVapidSubject,
    },
  };
}
