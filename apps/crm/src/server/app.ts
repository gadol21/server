import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import { z, ZodError } from "zod";
import {
  FIELD_LABELS,
  type AppStateResponse,
  type ImportField,
  type ImportStartResponse,
  type ImportTableDescription,
  type RuntimeConfig,
  type SettingsResponse,
} from "../shared/types.js";
import type { SmtpConfig } from "./config.js";
import { ApiError, type CrmStore } from "./db.js";
import * as ingest from "./ingest.js";
import { offerEmail, sendMail, whatsappMessage } from "./mailer.js";
import type { FollowupScheduler } from "./scheduler.js";

interface ImportSession {
  tables: ingest.TableAnalysis[];
  source: string;
  ts: number;
}

const trimmedString = z.string().transform((s) => s.trim());

const createLeadSchema = z.object({
  full_name: trimmedString.pipe(z.string().min(1, "שם מלא הוא שדה חובה")),
  id_number: trimmedString.optional(),
  phone: trimmedString.optional(),
  email: trimmedString.optional(),
  address: trimmedString.optional(),
  city: trimmedString.optional(),
  region: trimmedString.optional(),
  organization: trimmedString.optional(),
  status: trimmedString.optional(),
  products: z.array(trimmedString).optional(),
  next_contact_date: trimmedString.nullable().optional(),
  contact_date: trimmedString.nullable().optional(),
  event_date: trimmedString.nullable().optional(),
  notes: trimmedString.optional(),
  tags: trimmedString.optional(),
});

const updateLeadSchema = z.object({
  full_name: trimmedString.pipe(z.string().min(1, "שם מלא הוא שדה חובה")).optional(),
  id_number: trimmedString.optional(),
  phone: trimmedString.optional(),
  email: trimmedString.optional(),
  address: trimmedString.optional(),
  city: trimmedString.optional(),
  region: trimmedString.optional(),
  organization: trimmedString.optional(),
  status: trimmedString.optional(),
  products: z.array(trimmedString).optional(),
  next_contact_date: trimmedString.nullable().optional(),
  contact_date: trimmedString.nullable().optional(),
  event_date: trimmedString.nullable().optional(),
  notes: trimmedString.optional(),
  followup_due_at: trimmedString.nullable().optional(),
  tags: trimmedString.optional(),
});

const settingsSchema = z.object({
  business_name: trimmedString.pipe(z.string().min(1, "שם העסק הוא שדה חובה")),
  sender_name: trimmedString.pipe(z.string().min(1, "שם השולח הוא שדה חובה")),
  followup_days: z.coerce.number().int().min(1, "מספר ימי מעקב חייב להיות לפחות 1").max(365),
  whatsapp_template: z.string().min(1, "תבנית הוואטסאפ לא יכולה להיות ריקה"),
  followup_subject: trimmedString.pipe(z.string().min(1, "נושא מייל המעקב לא יכול להיות ריק")),
  followup_body: z.string().min(1, "תוכן מייל המעקב לא יכול להיות ריק"),
});

const statusSchema = z.object({
  label: trimmedString.pipe(z.string().min(1, "שם הסטטוס הוא שדה חובה").max(120)),
  sort_order: z.coerce.number().int().min(0).max(9999).optional(),
});

const quickProductSchema = z.object({
  title: trimmedString.pipe(z.string().min(1, "שם המוצר הוא שדה חובה").max(255)),
});

const productSchema = z.object({
  title: trimmedString.pipe(z.string().min(1, "שם המוצר הוא שדה חובה")),
  summary: z.string().default(""),
  videos: z.array(trimmedString).transform((arr) => arr.filter(Boolean)),
  pdf: trimmedString.default(""),
  email_subject: trimmedString.pipe(z.string().min(1, "נושא המייל הוא שדה חובה")),
  email_body: z.string().min(1, "תוכן המייל לא יכול להיות ריק"),
  sort_order: z.coerce.number().int().min(0).max(9999).default(100),
});

const KEY_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const VALID_IMPORT_FIELDS = new Set<string>(Object.keys(FIELD_LABELS));

function describeTable(idx: number, analysis: ingest.TableAnalysis, cfg: RuntimeConfig): ImportTableDescription {
  const [cards, skipped] = ingest.buildCards(analysis);
  const preview = cards.slice(0, ingest.PREVIEW_ROWS).map((c) => ({
    ...c,
    product_title: cfg.products[c.product]?.title ?? c.product,
  }));
  return {
    index: idx,
    name: analysis.name,
    has_header: analysis.has_header,
    headers: analysis.headers,
    fields: analysis.fields,
    detail: analysis.detail,
    row_count: analysis.rows.length,
    valid_count: cards.length,
    skipped: skipped.slice(0, 5),
    skipped_count: skipped.length,
    needs_review: cards.filter((c) => c.needs_review).length,
    warning_count: cards.filter((c) => c.warnings.length > 0).length,
    preview,
  };
}

function parsePositiveId(raw: string): number {
  if (!/^\d+$/.test(raw)) throw new ApiError("מזהה לא תקין", 400);
  const n = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(n) || n <= 0) throw new ApiError("מזהה לא תקין", 400);
  return n;
}

export interface CreateAppOptions {
  store: CrmStore;
  smtp: SmtpConfig;
  scheduler: FollowupScheduler;
  staticDir?: string;
}

export function createApp({ store, smtp, scheduler, staticDir }: CreateAppOptions): Hono {
  const app = new Hono();
  const imports = new Map<string, ImportSession>();

  const registerImport = (
    tables: ingest.RawTable[],
    source: string,
    cfg: RuntimeConfig,
  ): ImportStartResponse => {
    const analyses = tables.map((t) => ingest.analyzeTable(t));
    const now = Date.now();
    for (const [key, session] of imports.entries()) {
      if (now - session.ts > 3_600_000) imports.delete(key);
    }
    const importId = crypto.randomBytes(8).toString("hex");
    imports.set(importId, { tables: analyses, source, ts: now });
    return {
      import_id: importId,
      source,
      field_labels: { ...FIELD_LABELS },
      tables: analyses.map((t, i) => describeTable(i, t, cfg)),
    };
  };

  const getImport = (importId: unknown): ImportSession => {
    const session = typeof importId === "string" ? imports.get(importId) : undefined;
    if (!session) {
      throw new ApiError("הייבוא פג תוקף. העלה את הקובץ מחדש", 404);
    }
    return session;
  };

  const applyFieldOverrides = (session: ImportSession, rawFields: unknown): void => {
    if (!rawFields || typeof rawFields !== "object") return;
    for (const [rawIdx, rawList] of Object.entries(rawFields as Record<string, unknown>)) {
      const idx = Number.parseInt(rawIdx, 10);
      const table = session.tables[idx];
      if (
        !Number.isInteger(idx) ||
        !table ||
        !Array.isArray(rawList) ||
        rawList.length !== table.fields.length ||
        rawList.some((f) => typeof f !== "string" || !VALID_IMPORT_FIELDS.has(f))
      ) {
        throw new ApiError("מיפוי לא תקין", 400);
      }
      table.fields = rawList as ImportField[];
    }
  };

  // Structured API logging for docker logs
  app.use("/api/*", async (c, next) => {
    const start = Date.now();
    await next();
    if (c.req.path !== "/api/health") {
      console.log(`${c.req.method} ${c.req.path} ${c.res.status} ${Date.now() - start}ms`);
    }
  });

  // Centralized JSON error handling
  app.onError((err, c) => {
    if (err instanceof ApiError || err instanceof ingest.IngestError) {
      return c.json({ error: err.message }, err.code as 400);
    }
    if (err instanceof ZodError) {
      const first = err.issues[0]?.message || "קלט לא תקין";
      return c.json({ error: first }, 400);
    }
    console.error("[api] unhandled error:", err);
    return c.json({ error: `שגיאת שרת: ${err.message}` }, 500);
  });

  // ------------------------------------------------------------------ health
  app.get("/api/health", async (c) => {
    try {
      await store.ping();
      return c.json({ ok: true });
    } catch (err) {
      console.error("[health] db ping failed:", err);
      return c.json({ ok: false, error: "database unavailable" }, 503);
    }
  });

  // ------------------------------------------------------------------- state
  app.get("/api/state", async (c) => {
    const [cfg, leads, notifications] = await Promise.all([
      store.loadRuntimeConfig(),
      store.listLeads(),
      store.listUnreadNotifications(),
    ]);
    const productsSummary: Record<string, { title: string }> = {};
    for (const key of cfg.productOrder) {
      const p = cfg.products[key];
      if (p) productsSummary[key] = { title: p.title };
    }
    const payload: AppStateResponse = {
      leads,
      notifications,
      config: {
        statuses: cfg.statusOrder.map((k) => cfg.statuses[k]!),
        products: productsSummary,
        followup_days: cfg.settings.followup_days,
        email_mode: smtp.host ? "real" : "simulated",
        business_name: cfg.settings.business_name,
      },
    };
    return c.json(payload);
  });

  // ------------------------------------------------------------------- leads
  app.post("/api/leads", async (c) => {
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const data = createLeadSchema.parse(body);
    const cfg = await store.loadRuntimeConfig();
    const lead = await store.createLead(data, cfg);
    return c.json(lead);
  });

  app.put("/api/leads/:id", async (c) => {
    const leadId = parsePositiveId(c.req.param("id"));
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const data = updateLeadSchema.parse(body);
    const cfg = await store.loadRuntimeConfig();
    const lead = await store.updateLead(leadId, data, cfg);
    return c.json(lead);
  });

  app.delete("/api/leads/:id", async (c) => {
    const leadId = parsePositiveId(c.req.param("id"));
    await store.deleteLead(leadId);
    return c.json({ ok: true });
  });

  app.post("/api/leads/:id/whatsapp", async (c) => {
    const leadId = parsePositiveId(c.req.param("id"));
    const cfg = await store.loadRuntimeConfig();
    const result = await store.withTransaction(async (conn) => {
      const lead = await store.getLead(leadId, conn);
      if (!lead.phone.trim()) {
        throw new ApiError("ללקוח הזה אין מספר טלפון – הוסף אותו בעריכה");
      }
      const { text, url } = whatsappMessage(lead, cfg);
      await store.logMessage(leadId, "whatsapp", "", text, "opened", "", conn);
      return { url, lead: await store.getLead(leadId, conn) };
    });
    return c.json(result);
  });

  app.post("/api/leads/:id/email", async (c) => {
    const leadId = parsePositiveId(c.req.param("id"));
    const cfg = await store.loadRuntimeConfig();
    const lead = await store.getLead(leadId);
    if (!lead.email) {
      throw new ApiError("ללקוח הזה אין כתובת מייל – הוסף אותה בעריכה");
    }
    const { subject, body } = offerEmail(lead, cfg);
    let mode: "sent" | "simulated";
    try {
      mode = await sendMail(smtp, cfg.settings.sender_name, lead.email, subject, body);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await store.logMessage(leadId, "email", subject, body, "failed", msg);
      throw new ApiError(`שליחת המייל נכשלה: ${msg}`, 502);
    }

    const updated = await store.withTransaction(async (conn) => {
      await store.logMessage(leadId, "email", subject, body, mode, "", conn);
      await store.startTimer(leadId, cfg.settings.followup_days, conn);
      return store.getLead(leadId, conn);
    });
    return c.json({ mode, lead: updated });
  });

  app.get("/api/leads/:id/log", async (c) => {
    const leadId = parsePositiveId(c.req.param("id"));
    return c.json(await store.getMessageLog(leadId));
  });

  // ----------------------------------------------------------- notifications
  app.post("/api/notifications/read", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { id?: unknown };
    const id = body.id !== undefined ? parsePositiveId(String(body.id)) : undefined;
    await store.markNotificationRead(id);
    return c.json({ ok: true });
  });

  app.post("/api/run-followups", async (c) => {
    await scheduler.runNow();
    return c.json({ ok: true });
  });

  // ---------------------------------------------------------------- settings
  app.get("/api/settings", async (c) => {
    const cfg = await store.loadRuntimeConfig();
    const payload: SettingsResponse = {
      settings: cfg.settings,
      products: cfg.productOrder.map((k) => cfg.products[k]!),
      statuses: cfg.statusOrder.map((k) => cfg.statuses[k]!),
      email_mode: smtp.host ? "real" : "simulated",
      smtp_from: smtp.from_email || smtp.user || "",
    };
    return c.json(payload);
  });

  app.put("/api/settings", async (c) => {
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const parsed = settingsSchema.parse(body);
    const saved = await store.updateSettings(parsed);
    return c.json(saved);
  });

  app.post("/api/settings/statuses", async (c) => {
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const parsed = statusSchema.parse(body);
    const cfg = await store.loadRuntimeConfig();
    const duplicate = Object.values(cfg.statuses).some((s) => s.label === parsed.label);
    if (duplicate) {
      throw new ApiError("סטטוס בשם הזה כבר קיים", 409);
    }
    const key = `st_${crypto.randomBytes(4).toString("hex")}`;
    const maxOrder = cfg.statusOrder.reduce((m, k) => Math.max(m, cfg.statuses[k]?.sort_order ?? 0), -1);
    const saved = await store.upsertStatus({
      key,
      label: parsed.label,
      sort_order: parsed.sort_order ?? maxOrder + 1,
    });
    return c.json(saved);
  });

  app.put("/api/settings/statuses/:key", async (c) => {
    const key = c.req.param("key").trim();
    if (!KEY_RE.test(key)) {
      throw new ApiError("מזהה סטטוס לא תקין");
    }
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const parsed = statusSchema.parse(body);
    const cfg = await store.loadRuntimeConfig();
    const duplicate = Object.values(cfg.statuses).some((s) => s.key !== key && s.label === parsed.label);
    if (duplicate) {
      throw new ApiError("סטטוס בשם הזה כבר קיים", 409);
    }
    const existing = cfg.statuses[key];
    const maxOrder = cfg.statusOrder.reduce((m, k) => Math.max(m, cfg.statuses[k]?.sort_order ?? 0), -1);
    const saved = await store.upsertStatus({
      key,
      label: parsed.label,
      sort_order: parsed.sort_order ?? existing?.sort_order ?? maxOrder + 1,
    });
    return c.json(saved);
  });

  app.delete("/api/settings/statuses/:key", async (c) => {
    const key = c.req.param("key").trim();
    await store.deleteStatus(key);
    return c.json({ ok: true });
  });

  app.post("/api/settings/products", async (c) => {
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const parsed = quickProductSchema.parse(body);
    const cfg = await store.loadRuntimeConfig();
    const existing = Object.values(cfg.products).find((p) => p.title === parsed.title);
    if (existing) {
      return c.json(existing);
    }
    const key = `prod_${crypto.randomBytes(4).toString("hex")}`;
    const maxOrder = cfg.productOrder.reduce((m, k) => Math.max(m, cfg.products[k]?.sort_order ?? 0), -1);
    const saved = await store.upsertProduct({
      key,
      title: parsed.title,
      summary: "",
      videos: [],
      pdf: "",
      email_subject: `${parsed.title} – פרטים והצעה`,
      email_body:
        "היי {first_name},\n\nמצורפים הפרטים על {product_title}:\n{summary}\n\n{links}\n\nבברכה,\n{business_name}",
      sort_order: maxOrder + 1,
    });
    return c.json(saved);
  });

  app.put("/api/settings/products/:key", async (c) => {
    const key = c.req.param("key").trim();
    if (!KEY_RE.test(key)) {
      throw new ApiError("מזהה מוצר חייב להכיל אותיות אנגליות קטנות, ספרות, מקף או קו תחתון בלבד");
    }
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const parsed = productSchema.parse(body);
    const saved = await store.upsertProduct({ key, ...parsed });
    return c.json(saved);
  });

  app.delete("/api/settings/products/:key", async (c) => {
    const key = c.req.param("key").trim();
    await store.deleteProduct(key);
    return c.json({ ok: true });
  });

  app.post("/api/settings/test-email", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { to?: unknown };
    const to =
      typeof body.to === "string" && body.to.trim()
        ? body.to.trim()
        : smtp.from_email || smtp.user;
    if (!to) {
      throw new ApiError("הזן כתובת אימייל ליעד הבדיקה");
    }
    const cfg = await store.loadRuntimeConfig();
    try {
      const mode = await sendMail(
        smtp,
        cfg.settings.sender_name,
        to,
        `מייל בדיקה – ${cfg.settings.business_name}`,
        `שלום ${cfg.settings.sender_name},\n\nזהו מייל בדיקה ממערכת ה-CRM של ${cfg.settings.business_name}.\nאם קיבלת הודעה זו, הגדרות ה-SMTP תקינות!`,
      );
      return c.json({ mode, to });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new ApiError(`שליחת מייל הבדיקה נכשלה: ${msg}`, 502);
    }
  });

  // ------------------------------------------------------------------ import
  app.post("/api/import/file", async (c) => {
    const contentLen = Number.parseInt(c.req.header("content-length") ?? "0", 10);
    if (contentLen > ingest.MAX_BYTES) {
      throw new ApiError("הקובץ גדול מדי (מעל 10MB)", 413);
    }
    const buf = new Uint8Array(await c.req.arrayBuffer());
    if (buf.byteLength > ingest.MAX_BYTES) {
      throw new ApiError("הקובץ גדול מדי (מעל 10MB)", 413);
    }
    const rawName = c.req.header("x-filename") ?? "";
    let filename = "קובץ";
    try {
      filename = decodeURIComponent(rawName) || "קובץ";
    } catch {
      filename = rawName || "קובץ";
    }
    const cfg = await store.loadRuntimeConfig();
    const tables = ingest.parseAny(buf, filename);
    return c.json(registerImport(tables, filename, cfg));
  });

  app.post("/api/import/url", async (c) => {
    const body = (await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    })) as { url?: unknown };
    const cfg = await store.loadRuntimeConfig();
    const [tables, label] = await ingest.fetchGoogle(String(body.url ?? ""));
    return c.json(registerImport(tables, label, cfg));
  });

  app.post("/api/import/preview", async (c) => {
    const body = (await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    })) as { import_id?: unknown; fields?: unknown };
    const cfg = await store.loadRuntimeConfig();
    const session = getImport(body.import_id);
    applyFieldOverrides(session, body.fields);
    return c.json({
      tables: session.tables.map((t, i) => describeTable(i, t, cfg)),
    });
  });

  app.post("/api/import/commit", async (c) => {
    const body = (await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    })) as { import_id?: unknown; fields?: unknown; tables?: unknown };
    const cfg = await store.loadRuntimeConfig();
    const session = getImport(body.import_id);
    applyFieldOverrides(session, body.fields);
    const chosenIndices = Array.isArray(body.tables)
      ? body.tables
          .map((x) => Number(x))
          .filter((i) => Number.isInteger(i) && i >= 0 && i < session.tables.length)
      : [];
    if (chosenIndices.length === 0) {
      throw new ApiError("לא נבחרה טבלה לייבוא");
    }
    const result = await store.commitImport(
      chosenIndices.map((i) => session.tables[i]!),
      session.source,
      cfg,
    );
    return c.json(result);
  });

  // Fallback for unknown /api routes
  app.all("/api/*", (c) => c.json({ error: "נתיב לא נמצא" }, 404));

  // ------------------------------------------------------------- static files
  if (staticDir && fs.existsSync(staticDir)) {
    const rootRel = path.relative(process.cwd(), staticDir) || ".";
    app.use("/assets/*", async (c, next) => {
      await next();
      c.header("Cache-Control", "public, max-age=31536000, immutable");
    });
    app.use("/*", async (c, next) => {
      await next();
      if (!c.req.path.startsWith("/assets/")) {
        c.header("Cache-Control", "no-cache");
      }
    });
    app.use("/*", serveStatic({ root: rootRel }));
    app.get("*", serveStatic({ root: rootRel, path: "index.html" }));
  }

  return app;
}
