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

export interface GoogleCalendarConfig {
  serviceAccountRaw: string;
  calendarId: string;
  timeZone: string;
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

import type { YCloudConfig } from "./ycloud.js";

export interface EnvConfig {
  mysqlUrl: string;
  host: string;
  port: number;
  tz: string;
  smtp: SmtpConfig;
  incomeSheet: IncomeSheetConfig | null;
  googleCalendar: GoogleCalendarConfig | null;
  gemini: GeminiConfig | null;
  sumitSync: SumitSyncConfig;
  oauth: OAuthConfig | null;
  ycloud: YCloudConfig | null;
}

const envSchema = z.object({
  MYSQL_URL: z.string().min(1, "MYSQL_URL is required (see .env.example)"),
  BIND_ADDR: z.string().optional(),
  HOST: z.string().optional(),
  PORT: z.coerce.number().int().min(1).max(65535).optional(),
  TZ: z.string().default("Asia/Jerusalem"),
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
  GEMINI_MODEL: z.string().default("gemini-2.5-flash-lite"),
  BUDGET_INTERNAL_URL: z.string().default("http://budget-tracking:3000"),
  INTERNAL_SUMIT_SECRET: z.string().default(""),
  OAUTH_PUBLIC_URL: z.string().default(""),
  OAUTH_ALLOWED_EMAILS: z.string().default(""),
  GOOGLE_CLIENT_ID: z.string().default(""),
  GOOGLE_CLIENT_SECRET: z.string().default(""),
  OAUTH_TOKEN_SECRET: z.string().default(""),
  YCLOUD_API_KEY: z.string().default(""),
  YCLOUD_WHATSAPP_FROM: z.string().default(""),
  YCLOUD_WEBHOOK_SECRET: z.string().default(""),
  YCLOUD_WABA_ID: z.string().default(""),
  YCLOUD_BASE_URL: z.string().default("https://api.ycloud.com/v2"),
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

function parseOAuthConfig(parsed: z.infer<typeof envSchema>): OAuthConfig | null {
  const publicUrlRaw = parsed.OAUTH_PUBLIC_URL.trim().replace(/\/+$/, "");
  const allowedEmailsRaw = parsed.OAUTH_ALLOWED_EMAILS.trim();
  const googleClientId = parsed.GOOGLE_CLIENT_ID.trim();
  const googleClientSecret = parsed.GOOGLE_CLIENT_SECRET.trim();
  const tokenSecret = parsed.OAUTH_TOKEN_SECRET.trim();

  if (!publicUrlRaw && !allowedEmailsRaw && !googleClientId && !googleClientSecret && !tokenSecret) {
    return null;
  }

  const missing: string[] = [];
  if (!publicUrlRaw) missing.push("OAUTH_PUBLIC_URL");
  if (!allowedEmailsRaw) missing.push("OAUTH_ALLOWED_EMAILS");
  if (!googleClientId) missing.push("GOOGLE_CLIENT_ID");
  if (!googleClientSecret) missing.push("GOOGLE_CLIENT_SECRET");
  if (!tokenSecret) missing.push("OAUTH_TOKEN_SECRET");
  if (missing.length > 0) {
    throw new Error(`Incomplete OAuth MCP configuration: missing ${missing.join(", ")}`);
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(publicUrlRaw);
  } catch {
    throw new Error(`OAUTH_PUBLIC_URL is not a valid URL: ${publicUrlRaw}`);
  }
  if (parsedUrl.protocol !== "https:" && !(parsedUrl.protocol === "http:" && isLoopbackHost(parsedUrl.hostname))) {
    throw new Error("OAUTH_PUBLIC_URL must use https (or http on localhost/loopback)");
  }
  if (parsedUrl.search || parsedUrl.hash) {
    throw new Error("OAUTH_PUBLIC_URL must not contain a query string or fragment");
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
    publicUrl: publicUrlRaw,
    googleClientId,
    googleClientSecret,
    allowedEmails,
    tokenSecret,
  };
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
  const oauth = parseOAuthConfig(parsed);
  return {
    mysqlUrl: parsed.MYSQL_URL,
    host,
    port,
    tz,
    smtp: {
      host: parsed.SMTP_HOST.trim(),
      port: parsed.SMTP_PORT,
      security: parsed.SMTP_SECURITY,
      user: parsed.SMTP_USER.trim(),
      password: parsed.SMTP_PASSWORD,
      from_email: parsed.SMTP_FROM_EMAIL.trim(),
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
          }
        : null,
    gemini: geminiKey
      ? {
          apiKey: geminiKey,
          model: parsed.GEMINI_MODEL.trim() || "gemini-2.5-flash-lite",
        }
      : null,
    sumitSync: {
      budgetInternalUrl: parsed.BUDGET_INTERNAL_URL.trim().replace(/\/+$/, ""),
      internalSecret: parsed.INTERNAL_SUMIT_SECRET.trim(),
    },
    oauth,
    ycloud:
      parsed.YCLOUD_API_KEY.trim() ||
      parsed.YCLOUD_WHATSAPP_FROM.trim() ||
      parsed.YCLOUD_WEBHOOK_SECRET.trim()
        ? {
            apiKey: parsed.YCLOUD_API_KEY.trim(),
            whatsappFrom: parsed.YCLOUD_WHATSAPP_FROM.trim(),
            webhookSecret: parsed.YCLOUD_WEBHOOK_SECRET.trim(),
            wabaId: parsed.YCLOUD_WABA_ID.trim(),
            baseUrl: parsed.YCLOUD_BASE_URL.trim() || "https://api.ycloud.com/v2",
          }
        : null,
  };
}
