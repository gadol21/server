import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { McpHttpHandler } from "@modelcontextprotocol/server";
import { Hono, type Context } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import { ZodError } from "zod";
import {
  CALENDAR_LESSON_IMPORT_STATUSES,
  FIELD_LABELS,
  type CalendarLessonImportStatus,
  type ImportField,
  type ImportStartResponse,
  type ImportTableDescription,
  type RuntimeConfig,
} from "../shared/types.js";
import { GOOGLE_CALENDAR_WEBHOOK_PATH, type SmtpConfig } from "./config.js";
import { ApiError, type CrmStore } from "./db.js";
import * as ingest from "./ingest.js";
import { createCrmMcpHandler } from "./mcp/index.js";
import { type OAuthServer, registerOAuthMcpRoutes } from "./oauth.js";
import type { PushManager } from "./push.js";
import type { FollowupScheduler } from "./scheduler.js";
import {
  approveCalendarLessonImportSchema,
  cancelRecurringSeriesFromDateSchema,
  createActivitySchema,
  createCustomerSchema,
  createManualReceiptSchema,
  createPerformanceSchema,
  createRecurringSeriesSchema,
  internalSumitBatchSchema,
  issueSumitDocumentSchema,
  linkSumitCustomerSchema,
  listPerformancesQuerySchema,
  parsePositiveId,
  previewSumitDocumentSchema,
  productSchema,
  pushPreferencesSchema,
  pushPreferencesUpdateSchema,
  pushStatusSchema,
  pushSubscribeSchema,
  pushSubscriptionIdSchema,
  pushTestSchema,
  pushUnsubscribeSchema,
  quickProductSchema,
  reminderActionInstallmentSchema,
  resolveSumitReceiptSchema,
  sendOfferEmailSchema,
  settingsSchema,
  snoozePaymentReminderSchema,
  statusSchema,
  suggestManualReceiptSchema,
  unassignSumitReceiptSchema,
  updateActivitySchema,
  updateCustomerSchema,
  updatePaymentSchema,
  updatePerformanceSchema,
  updateRecurringSeriesFromDateSchema,
} from "./schemas.js";
import { CrmService } from "./service.js";

interface ImportSession {
  tables: ingest.TableAnalysis[];
  source: string;
  ts: number;
}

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

export interface CreateAppOptions {
  store: CrmStore;
  smtp: SmtpConfig;
  scheduler: FollowupScheduler;
  staticDir?: string;
  service?: CrmService;
  mcpHandler?: McpHttpHandler;
  internalSumitSecret?: string;
  oauth?: OAuthServer | null;
  pushManager?: PushManager | null;
}

export function createApp({
  store,
  smtp,
  scheduler,
  staticDir,
  service: providedService,
  mcpHandler: providedMcpHandler,
  internalSumitSecret = "",
  oauth = null,
  pushManager = null,
}: CreateAppOptions): Hono {
  const app = new Hono();
  const service = providedService ?? new CrmService({ store, smtp, scheduler });
  const mcpHandler = providedMcpHandler ?? createCrmMcpHandler(service);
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

  // Structured MCP request logging (never logs bodies or customer PII)
  app.use("/mcp", async (c, next) => {
    const start = Date.now();
    await next();
    console.log(`[mcp] ${c.req.method} ${c.req.path} ${c.res.status} ${Date.now() - start}ms`);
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

  // --------------------------------------------------------------------- MCP
  // Streamable HTTP MCP endpoint (unauthenticated; protected by Cloudflare Access in production)
  app.all("/mcp", (c) => mcpHandler.fetch(c.req.raw));

  // OAuth 2.1 discovery, Google sign-in flow, and Bearer-protected /oauth-mcp endpoint
  registerOAuthMcpRoutes(app, oauth, (c) => mcpHandler.fetch(c.req.raw));

  // ---------------------------------------------------------------- Webhooks
  // Google Calendar push notifications (authenticated via X-Goog-Channel-Token; bypass Cloudflare Access)
  app.post(GOOGLE_CALENDAR_WEBHOOK_PATH, async (c) => {
    const start = Date.now();
    const outcome = await service.handleGoogleCalendarWebhook({
      channelId: c.req.header("x-goog-channel-id") ?? "",
      channelToken: c.req.header("x-goog-channel-token") ?? "",
      resourceId: c.req.header("x-goog-resource-id") ?? "",
      resourceState: c.req.header("x-goog-resource-state") ?? "",
      messageNumber: c.req.header("x-goog-message-number") ?? "",
    });
    c.header("Cache-Control", "no-store");
    console.log(
      `[webhook] POST ${GOOGLE_CALENDAR_WEBHOOK_PATH} ${outcome.status} action=${outcome.action} ${Date.now() - start}ms`,
    );
    if (outcome.status === 204) {
      return c.body(null, 204);
    }
    return c.json({ error: outcome.status === 404 ? "Not found" : "Unauthorized" }, outcome.status);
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
    const state = await service.getState();
    // Preserve legacy `leads` alias on the wire for cached browser sessions during rollout.
    return c.json({ ...state, leads: state.customers });
  });

  // --------------------------------------------------------------- customers
  const handleCreateCustomer = async (c: Context) => {
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const data = createCustomerSchema.parse(body);
    return c.json(await service.createCustomer(data));
  };

  const handleUpdateCustomer = async (c: Context) => {
    const customerId = parsePositiveId(c.req.param("id") ?? "");
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const data = updateCustomerSchema.parse(body);
    return c.json(await service.updateCustomer(customerId, data));
  };

  const handleDeleteCustomer = async (c: Context) => {
    const customerId = parsePositiveId(c.req.param("id") ?? "");
    const res = await service.deleteCustomer(customerId);
    return c.json({ ok: true, ...res });
  };

  const handleGetCustomerLog = async (c: Context) => {
    const customerId = parsePositiveId(c.req.param("id") ?? "");
    return c.json(await service.getCustomerMessages(customerId));
  };

  const handleGetCustomerTimeline = async (c: Context) => {
    const customerId = parsePositiveId(c.req.param("id") ?? "");
    return c.json(await service.getCustomerTimeline(customerId));
  };

  const handleCreateActivity = async (c: Context) => {
    const customerId = parsePositiveId(c.req.param("id") ?? "");
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const data = createActivitySchema.parse(body);
    return c.json(await service.addCustomerActivity(customerId, data), 201);
  };

  const handleUpdateActivity = async (c: Context) => {
    const customerId = parsePositiveId(c.req.param("id") ?? "");
    const activityId = parsePositiveId(c.req.param("activityId") ?? "");
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const data = updateActivitySchema.parse(body);
    return c.json(await service.updateCustomerActivity(customerId, activityId, data));
  };

  const handleDeleteActivity = async (c: Context) => {
    const customerId = parsePositiveId(c.req.param("id") ?? "");
    const activityId = parsePositiveId(c.req.param("activityId") ?? "");
    await service.deleteCustomerActivity(customerId, activityId);
    return c.json({ ok: true });
  };

  const handleEmailPreview = async (c: Context) => {
    const customerId = parsePositiveId(c.req.param("id") ?? "");
    return c.json(await service.previewOfferEmail(customerId));
  };

  const handleSendOfferEmail = async (c: Context) => {
    const customerId = parsePositiveId(c.req.param("id") ?? "");
    const rawText = await c.req.text();
    let overrides: { subject?: string; body?: string } | undefined;
    if (rawText.trim()) {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        throw new ApiError("JSON לא תקין");
      }
      overrides = sendOfferEmailSchema.parse(parsedJson);
    }
    return service.sendOfferEmail(customerId, overrides);
  };

  const handleWhatsappPreview = async (c: Context) => {
    const customerId = parsePositiveId(c.req.param("id") ?? "");
    const rawProductKey = c.req.query("product_key")?.trim() || undefined;
    return c.json(await service.previewWhatsappMessage(customerId, rawProductKey));
  };

  app.post("/api/customers", handleCreateCustomer);
  app.put("/api/customers/:id", handleUpdateCustomer);
  app.delete("/api/customers/:id", handleDeleteCustomer);

  app.get("/api/customers/:id/whatsapp-preview", handleWhatsappPreview);

  app.post("/api/customers/:id/whatsapp", async (c) => {
    const customerId = parsePositiveId(c.req.param("id"));
    let productKey: string | undefined;
    const rawText = await c.req.text();
    if (rawText.trim()) {
      try {
        const parsed = JSON.parse(rawText) as { product_key?: unknown };
        if (typeof parsed.product_key === "string" && parsed.product_key.trim()) {
          productKey = parsed.product_key.trim();
        }
      } catch {
        throw new ApiError("JSON לא תקין");
      }
    }
    const { url, text, customer } = await service.prepareWhatsappMessage(customerId, productKey);
    return c.json({ url, text, customer });
  });

  app.get("/api/customers/:id/email-preview", handleEmailPreview);

  app.post("/api/customers/:id/email", async (c) => {
    const { mode, customer } = await handleSendOfferEmail(c);
    return c.json({ mode, customer });
  });

  app.get("/api/customers/:id/log", handleGetCustomerLog);
  app.get("/api/customers/:id/timeline", handleGetCustomerTimeline);
  app.post("/api/customers/:id/activities", handleCreateActivity);
  app.put("/api/customers/:id/activities/:activityId", handleUpdateActivity);
  app.delete("/api/customers/:id/activities/:activityId", handleDeleteActivity);

  // Backwards-compatible legacy aliases for cached clients / existing integrations
  app.post("/api/leads", handleCreateCustomer);
  app.put("/api/leads/:id", handleUpdateCustomer);
  app.delete("/api/leads/:id", handleDeleteCustomer);

  app.get("/api/leads/:id/whatsapp-preview", handleWhatsappPreview);

  app.post("/api/leads/:id/whatsapp", async (c) => {
    const customerId = parsePositiveId(c.req.param("id"));
    const { url, text, customer } = await service.prepareWhatsappMessage(customerId);
    return c.json({ url, text, customer, lead: customer });
  });

  app.get("/api/leads/:id/email-preview", handleEmailPreview);

  app.post("/api/leads/:id/email", async (c) => {
    const { mode, customer } = await handleSendOfferEmail(c);
    return c.json({ mode, customer, lead: customer });
  });

  app.get("/api/leads/:id/log", handleGetCustomerLog);
  app.get("/api/leads/:id/timeline", handleGetCustomerTimeline);
  app.post("/api/leads/:id/activities", handleCreateActivity);
  app.put("/api/leads/:id/activities/:activityId", handleUpdateActivity);
  app.delete("/api/leads/:id/activities/:activityId", handleDeleteActivity);

  // ------------------------------------------------------------ performances
  app.get("/api/performances", async (c) => {
    const query = listPerformancesQuerySchema.parse({
      from: c.req.query("from"),
      to: c.req.query("to"),
      customer_id: c.req.query("customer_id"),
      status: c.req.query("status"),
      event_kind: c.req.query("event_kind"),
      payment_status: c.req.query("payment_status"),
    });
    return c.json(
      await service.listPerformances({
        from: query.from,
        to: query.to,
        customerId: query.customer_id,
        status: query.status,
        eventKind: query.event_kind,
        paymentStatus: query.payment_status,
      }),
    );
  });

  app.post("/api/performances", async (c) => {
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const data = createPerformanceSchema.parse(body);
    return c.json(await service.createPerformance(data), 201);
  });

  app.put("/api/performances/:id", async (c) => {
    const performanceId = parsePositiveId(c.req.param("id") ?? "");
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const data = updatePerformanceSchema.parse(body);
    return c.json(await service.updatePerformance(performanceId, data));
  });

  app.delete("/api/performances/:id", async (c) => {
    const performanceId = parsePositiveId(c.req.param("id") ?? "");
    const res = await service.deletePerformance(performanceId);
    return c.json({ ok: true, ...res });
  });

  app.put("/api/performances/:id/payment", async (c) => {
    const performanceId = parsePositiveId(c.req.param("id") ?? "");
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const data = updatePaymentSchema.parse(body);
    return c.json(await service.updateEventPayment(performanceId, data));
  });

  app.put("/api/performances/:id/installments/:installmentId/payment", async (c) => {
    const performanceId = parsePositiveId(c.req.param("id") ?? "");
    const installmentId = parsePositiveId(c.req.param("installmentId") ?? "");
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const data = updatePaymentSchema.parse(body);
    return c.json(await service.updateInstallmentPayment(performanceId, installmentId, data));
  });

  app.get("/api/performances/:id/payment-link", async (c) => {
    const performanceId = parsePositiveId(c.req.param("id") ?? "");
    return c.json(await service.previewPaymentLink(performanceId));
  });

  app.post("/api/performances/:id/payment-link/sent", async (c) => {
    const performanceId = parsePositiveId(c.req.param("id") ?? "");
    return c.json(await service.markPaymentLinkSent(performanceId));
  });

  app.post("/api/calendar/sync", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      force?: unknown;
      include_past?: unknown;
    };
    return c.json(
      await service.syncGoogleCalendarNow({
        force: Boolean(body.force),
        include_past: Boolean(body.include_past),
      }),
    );
  });

  app.get("/api/calendar/lesson-imports", async (c) => {
    const rawStatus = c.req.query("status")?.trim();
    const status =
      rawStatus && (CALENDAR_LESSON_IMPORT_STATUSES as readonly string[]).includes(rawStatus)
        ? (rawStatus as CalendarLessonImportStatus)
        : undefined;
    return c.json(await service.listCalendarLessonImports(status));
  });

  app.post("/api/calendar/lesson-imports/:id/approve", async (c) => {
    const importId = parsePositiveId(c.req.param("id") ?? "");
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const parsed = approveCalendarLessonImportSchema.parse(body);
    return c.json(await service.approveCalendarLessonImport(importId, parsed));
  });

  app.post("/api/calendar/lesson-imports/:id/dismiss", async (c) => {
    const importId = parsePositiveId(c.req.param("id") ?? "");
    return c.json(await service.dismissCalendarLessonImport(importId));
  });

  app.post("/api/calendar/lesson-imports/:id/retry", async (c) => {
    const importId = parsePositiveId(c.req.param("id") ?? "");
    return c.json(await service.retryCalendarLessonImport(importId));
  });

  // ------------------------------------------------ recurring lesson series
  app.get("/api/recurring-series", async (c) => {
    const rawCid = c.req.query("customer_id")?.trim();
    const customerId = rawCid ? parsePositiveId(rawCid) : undefined;
    return c.json(await service.listRecurringSeries(customerId));
  });

  app.post("/api/recurring-series", async (c) => {
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const data = createRecurringSeriesSchema.parse(body);
    return c.json(await service.createRecurringSeries(data, { syncInBackground: true }), 201);
  });

  app.put("/api/recurring-series/:id/from-date", async (c) => {
    const seriesId = parsePositiveId(c.req.param("id") ?? "");
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const { from_date, ...updates } = updateRecurringSeriesFromDateSchema.parse(body);
    return c.json(
      await service.updateRecurringSeriesFromDate(seriesId, from_date, updates, {
        syncInBackground: true,
      }),
    );
  });

  app.post("/api/recurring-series/:id/cancel-from-date", async (c) => {
    const seriesId = parsePositiveId(c.req.param("id") ?? "");
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const { from_date } = cancelRecurringSeriesFromDateSchema.parse(body);
    return c.json(
      await service.cancelRecurringSeriesFromDate(seriesId, from_date, {
        syncInBackground: true,
      }),
    );
  });

  // ------------------------------------------------------- payment reminders
  app.get("/api/payment-reminders", async (c) => {
    return c.json(await service.listPaymentReminders());
  });

  app.post("/api/payment-reminders/:id/sent", async (c) => {
    const performanceId = parsePositiveId(c.req.param("id") ?? "");
    const body = (await c.req.json().catch(() => ({}))) as { phase?: unknown; installment_id?: unknown };
    const phase = body.phase === "before" || body.phase === "after" ? body.phase : null;
    if (!phase) throw new ApiError("יש לציין סוג תזכורת (before / after)", 400);
    const { installment_id } = reminderActionInstallmentSchema.parse(body);
    return c.json(await service.markPaymentReminderSent(performanceId, phase, installment_id));
  });

  app.post("/api/payment-reminders/:id/dismiss", async (c) => {
    const performanceId = parsePositiveId(c.req.param("id") ?? "");
    const body = await c.req.json().catch(() => ({}));
    const { installment_id } = reminderActionInstallmentSchema.parse(body);
    return c.json(await service.dismissPaymentReminder(performanceId, installment_id));
  });

  app.post("/api/payment-reminders/:id/snooze", async (c) => {
    const performanceId = parsePositiveId(c.req.param("id") ?? "");
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const { until, installment_id } = snoozePaymentReminderSchema.parse(body);
    return c.json(await service.snoozePaymentReminder(performanceId, until, installment_id));
  });

  // ---------------------------------------------------------- Sumit receipts
  app.get("/api/sumit/receipts", async (c) => {
    const rawStatus = c.req.query("status")?.trim();
    const status =
      rawStatus === "auto_matched" ||
      rawStatus === "pending_review" ||
      rawStatus === "approved" ||
      rawStatus === "appended_to_sheet" ||
      rawStatus === "ignored" ||
      rawStatus === "refund_notice"
        ? rawStatus
        : undefined;
    return c.json(await service.listSumitReceipts(status));
  });

  app.post("/api/sumit/sync", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { poll?: unknown };
    const triggerPoll = Boolean(body.poll);
    return c.json(await service.pullCachedSumitReceipts(triggerPoll));
  });

  app.get("/api/sumit/products", async (c) => {
    const refresh = c.req.query("refresh") === "true" || c.req.query("refresh") === "1";
    return c.json(await service.listSumitProducts(refresh));
  });

  app.get("/api/sumit/customers", async (c) => {
    const refresh = c.req.query("refresh") === "true" || c.req.query("refresh") === "1";
    return c.json(await service.listSumitCustomers(refresh));
  });

  app.put("/api/customers/:id/sumit-link", async (c) => {
    const id = parsePositiveId(c.req.param("id"));
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const parsed = linkSumitCustomerSchema.parse(body);
    return c.json(await service.linkCustomerToSumit(id, parsed.sumit_customer_id));
  });

  app.post("/api/sumit/documents/preview", async (c) => {
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const parsed = previewSumitDocumentSchema.parse(body);
    return c.json(await service.previewSumitDocument(parsed));
  });

  app.post("/api/sumit/documents/issue", async (c) => {
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const parsed = issueSumitDocumentSchema.parse(body);
    return c.json(await service.issueSumitDocument(parsed), 201);
  });

  app.post("/api/sumit/receipts/manual", async (c) => {
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const parsed = createManualReceiptSchema.parse(body);
    return c.json(await service.createManualReceipt(parsed), 201);
  });

  app.post("/api/sumit/receipts/manual/suggest", async (c) => {
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const parsed = suggestManualReceiptSchema.parse(body);
    return c.json(await service.suggestManualReceiptMatch(parsed));
  });

  app.delete("/api/sumit/receipts/:docId", async (c) => {
    const docId = parsePositiveId(c.req.param("docId") ?? "");
    return c.json(await service.deleteManualReceipt(docId));
  });

  app.post("/api/sumit/receipts/:docId/resolve", async (c) => {
    const docId = parsePositiveId(c.req.param("docId") ?? "");
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const parsed = resolveSumitReceiptSchema.parse(body);
    return c.json(await service.resolveSumitReceipt(docId, parsed));
  });

  app.post("/api/sumit/receipts/:docId/unassign", async (c) => {
    const docId = parsePositiveId(c.req.param("docId") ?? "");
    const raw = await c.req.text();
    let body: unknown = {};
    if (raw.trim().length > 0) {
      try {
        body = JSON.parse(raw);
      } catch {
        throw new ApiError("JSON לא תקין");
      }
    }
    const parsed = unassignSumitReceiptSchema.parse(body);
    return c.json(await service.unassignSumitReceipt(docId, parsed));
  });

  app.post("/api/sumit/receipts/:docId/reassign", async (c) => {
    const docId = parsePositiveId(c.req.param("docId") ?? "");
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const parsed = resolveSumitReceiptSchema.parse(body);
    return c.json(await service.reassignSumitReceipt(docId, parsed));
  });

  // Internal Docker-network push endpoint called by budget-tracking's single Sumit poller.
  app.post("/api/internal/sumit/receipts", async (c) => {
    if (c.req.header("origin")) {
      throw new ApiError("נתיב פנימי אינו נגיש מדפדפן", 403);
    }
    if (internalSumitSecret) {
      const provided = c.req.header("x-internal-secret") ?? "";
      if (provided !== internalSumitSecret) {
        throw new ApiError("אימות פנימי נכשל", 401);
      }
    }
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const { receipts } = internalSumitBatchSchema.parse(body);
    return c.json(await service.ingestSumitReceipts(receipts));
  });

  // ----------------------------------------------------------- notifications
  app.post("/api/notifications/read", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { id?: unknown };
    const id = body.id !== undefined ? parsePositiveId(String(body.id)) : undefined;
    await service.markNotificationRead(id);
    return c.json({ ok: true });
  });

  app.post("/api/run-followups", async (c) => {
    await service.runFollowupsNow();
    return c.json({ ok: true });
  });

  // ------------------------------------------------------- push notifications
  const requirePushManager = (): PushManager => {
    if (!pushManager) {
      throw new ApiError("שירות התראות Push אינו זמין כרגע", 503);
    }
    return pushManager;
  };

  app.get("/api/push/config", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!pushManager) {
      return c.json({
        enabled: false,
        public_key: null,
        preferences: {
          morning_digest_enabled: true,
          morning_digest_time: "08:30",
          upcoming_event_enabled: true,
          upcoming_event_lead_minutes: 60,
          payment_reminders_enabled: true,
          payment_reminders_time: "18:00",
          sumit_receipts_enabled: true,
          calendar_and_followups_enabled: true,
        },
        subscriptions: [],
        subscriber_count: 0,
      });
    }
    return c.json(await pushManager.getConfig());
  });

  app.post("/api/push/subscribe", async (c) => {
    const pm = requirePushManager();
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const parsed = pushSubscribeSchema.parse(body);
    const ua = c.req.header("user-agent") ?? "";
    const result = await pm.subscribe(parsed, ua);
    return c.json({ ok: true, ...result }, 201);
  });

  app.post("/api/push/status", async (c) => {
    const pm = requirePushManager();
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const parsed = pushStatusSchema.parse(body);
    return c.json(await pm.getSubscriptionStatus(parsed.endpoint));
  });

  app.post("/api/push/unsubscribe", async (c) => {
    const pm = requirePushManager();
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const parsed = pushUnsubscribeSchema.parse(body);
    const result = await pm.unsubscribe(parsed);
    return c.json({ ok: true, ...result });
  });

  app.put("/api/push/subscriptions/:id/preferences", async (c) => {
    const pm = requirePushManager();
    const id = pushSubscriptionIdSchema.parse(c.req.param("id"));
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const parsed = pushPreferencesSchema.parse(body);
    return c.json(await pm.updateSubscriptionPreferences(id, parsed));
  });

  app.put("/api/push/preferences", async (c) => {
    const pm = requirePushManager();
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const { subscription_id, endpoint, ...prefs } = pushPreferencesUpdateSchema.parse(body);
    if (subscription_id) {
      return c.json(await pm.updateSubscriptionPreferences(subscription_id, prefs));
    }
    if (endpoint) {
      return c.json(await pm.updateSubscriptionPreferencesByEndpoint(endpoint, prefs));
    }
    return c.json(await pm.updatePreferences(prefs));
  });

  app.post("/api/push/test", async (c) => {
    const pm = requirePushManager();
    const rawText = await c.req.text();
    let endpoint: string | undefined;
    if (rawText.trim()) {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        throw new ApiError("JSON לא תקין");
      }
      endpoint = pushTestSchema.parse(parsedJson).endpoint;
    }
    return c.json(await pm.sendTestPush(endpoint));
  });

  // ---------------------------------------------------------------- settings
  app.get("/api/settings", async (c) => {
    return c.json(await service.getSettings());
  });

  app.put("/api/settings", async (c) => {
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const parsed = settingsSchema.parse(body);
    return c.json(await service.updateSettings(parsed));
  });

  app.post("/api/settings/statuses", async (c) => {
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const parsed = statusSchema.parse(body);
    return c.json(await service.createStatus(parsed));
  });

  app.put("/api/settings/statuses/:key", async (c) => {
    const key = c.req.param("key");
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const parsed = statusSchema.parse(body);
    return c.json(await service.updateStatus(key, parsed));
  });

  app.delete("/api/settings/statuses/:key", async (c) => {
    await service.deleteStatus(c.req.param("key"));
    return c.json({ ok: true });
  });

  app.post("/api/settings/products", async (c) => {
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const parsed = quickProductSchema.parse(body);
    return c.json(await service.quickCreateProduct(parsed.title, parsed.kind));
  });

  app.put("/api/settings/products/:key", async (c) => {
    const key = c.req.param("key");
    const body = await c.req.json().catch(() => {
      throw new ApiError("JSON לא תקין");
    });
    const parsed = productSchema.parse(body);
    return c.json(await service.upsertProduct(key, parsed));
  });

  app.delete("/api/settings/products/:key", async (c) => {
    await service.deleteProduct(c.req.param("key"));
    return c.json({ ok: true });
  });

  app.post("/api/settings/test-email", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { to?: unknown };
    const to = typeof body.to === "string" ? body.to : undefined;
    return c.json(await service.sendTestEmail(to));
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
      if (c.res.status === 200) {
        c.header("Cache-Control", "public, max-age=31536000, immutable");
      }
    });
    app.use("/*", async (c, next) => {
      await next();
      if (c.req.path === "/manifest.webmanifest" && c.res.status === 200) {
        c.header("Content-Type", "application/manifest+json; charset=utf-8");
        c.header("Cache-Control", "no-cache");
      } else if (c.req.path === "/sw.js" && c.res.status === 200) {
        c.header("Content-Type", "application/javascript; charset=utf-8");
        c.header("Cache-Control", "no-cache, no-store, must-revalidate");
      } else if (!c.req.path.startsWith("/assets/") && c.res.status === 200) {
        c.header("Cache-Control", "no-cache");
      }
    });
    app.use("/*", serveStatic({ root: rootRel }));
    app.get("/", serveStatic({ root: rootRel, path: "index.html" }));
  }

  // Never fall through to SPA index.html for unknown non-root paths.
  app.notFound((c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ error: "Not found" }, 404);
  });

  return app;
}
