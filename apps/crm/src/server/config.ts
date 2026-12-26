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

export function loadEnvConfig(env: NodeJS.ProcessEnv = process.env): EnvConfig {
  const parsed = envSchema.parse(env);
  const { host, port } = parseBindAddr(parsed.BIND_ADDR, parsed.HOST, parsed.PORT);
  const saRaw = parsed.GOOGLE_SERVICE_ACCOUNT_JSON_B64.trim();
  const sheetId = parsed.INCOME_SHEET_ID.trim();
  const templateTab = parsed.INCOME_SHEET_TAB.trim();
  const calendarId = parsed.GOOGLE_CALENDAR_ID.trim();
  const tz = parsed.TZ || "Asia/Jerusalem";
  const geminiKey = parsed.GEMINI_API_KEY.trim();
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
  };
}
