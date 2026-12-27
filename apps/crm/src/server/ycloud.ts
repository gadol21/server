import crypto from "node:crypto";
import type {
  WhatsappDeliveryStatus,
  WhatsappMode,
  YCloudTemplateRecord,
} from "../shared/types.js";
import {
  defaultMetaTemplateSamples,
  extractMetaPlaceholderIndices,
  META_TEMPLATE_NAME_RE,
  RECOMMENDED_META_TEMPLATES,
  validateMetaTemplateBody,
} from "../shared/whatsappTemplates.js";
import { normalizePhoneForWa } from "./mailer.js";

export interface YCloudConfig {
  apiKey: string;
  whatsappFrom: string;
  webhookSecret: string;
  wabaId: string;
  baseUrl: string;
}

export interface YCloudSendTemplateInput {
  to: string;
  templateName: string;
  language: string;
  bodyParams: readonly string[];
  externalId: string;
}

export interface YCloudSendTemplateResult {
  mode: "sent" | "simulated";
  providerMessageId: string | null;
  wamid: string | null;
  status: WhatsappDeliveryStatus;
  rawError?: string;
}

export interface YCloudCreateTemplateInput {
  name: string;
  language: string;
  bodyText: string;
  sampleValues?: readonly string[];
  wabaId?: string;
}

export interface YCloudEditTemplateInput {
  name: string;
  language: string;
  bodyText: string;
  sampleValues?: readonly string[];
  wabaId?: string;
}

export class YCloudApiError extends Error {
  readonly statusCode: number;
  readonly retryable: boolean;
  readonly providerCode?: string;

  constructor(
    message: string,
    options: { statusCode?: number; retryable?: boolean; providerCode?: string } = {},
  ) {
    super(message);
    this.name = "YCloudApiError";
    this.statusCode = options.statusCode ?? 502;
    this.retryable = Boolean(options.retryable);
    this.providerCode = options.providerCode;
  }
}

export interface YCloudClient {
  readonly mode: WhatsappMode;
  readonly fromNumber: string;
  readonly webhookSecret: string;
  sendTemplateMessage(input: YCloudSendTemplateInput): Promise<YCloudSendTemplateResult>;
  listTemplates(): Promise<{ wabaId: string; templates: YCloudTemplateRecord[] }>;
  createTemplate(input: YCloudCreateTemplateInput): Promise<YCloudTemplateRecord>;
  editTemplate(input: YCloudEditTemplateInput): Promise<YCloudTemplateRecord>;
}

const DEFAULT_YCLOUD_BASE_URL = "https://api.ycloud.com/v2";
const REQUEST_TIMEOUT_MS = 25_000;
const WEBHOOK_TOLERANCE_SECONDS = 5 * 60;

/** Normalizes any Israeli/international phone string to E.164 (`+9725...`), or returns null if invalid. */
export function normalizePhoneToE164(phone: string | null | undefined): string | null {
  const digits = normalizePhoneForWa(phone ?? "");
  if (digits.length < 8 || digits.length > 15) return null;
  return `+${digits}`;
}

/** Sanitizes a single Meta template body parameter (no newlines, tabs, or >4 consecutive spaces, non-empty). */
export function sanitizeMetaParam(value: string): string {
  return value
    .replace(/[\r\n\t]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim();
}

function parseYCloudErrorPayload(rawBody: string, status: number): {
  message: string;
  code?: string;
} {
  try {
    const parsed = JSON.parse(rawBody) as {
      error?: {
        message?: string;
        code?: string | number;
        whatsappApiError?: {
          message?: string;
          error_user_msg?: string;
          code?: string | number;
        };
      };
      message?: string;
    };
    const waErr = parsed.error?.whatsappApiError;
    const msg =
      waErr?.error_user_msg ||
      waErr?.message ||
      parsed.error?.message ||
      parsed.message ||
      rawBody.trim().slice(0, 220);
    const code = waErr?.code ?? parsed.error?.code;
    return {
      message: msg || `HTTP ${status}`,
      code: code !== undefined ? String(code) : undefined,
    };
  } catch {
    return { message: rawBody.trim().slice(0, 220) || `HTTP ${status}` };
  }
}

interface RawYCloudTemplate {
  wabaId?: string;
  name?: string;
  language?: string;
  category?: string;
  status?: string;
  reason?: string;
  components?: Array<{
    type?: string;
    text?: string;
  }>;
}

function mapRawTemplate(raw: RawYCloudTemplate, fallbackWabaId: string): YCloudTemplateRecord {
  const bodyComp = (raw.components ?? []).find(
    (c) => typeof c.type === "string" && c.type.toUpperCase() === "BODY",
  );
  const bodyText = typeof bodyComp?.text === "string" ? bodyComp.text : "";
  return {
    waba_id: raw.wabaId ?? fallbackWabaId,
    name: raw.name ?? "",
    language: raw.language ?? "he",
    category: (raw.category ?? "UTILITY").toUpperCase(),
    status: (raw.status ?? "PENDING").toUpperCase(),
    ...(raw.reason ? { reason: raw.reason } : {}),
    body_text: bodyText,
    placeholder_count: extractMetaPlaceholderIndices(bodyText).length,
  };
}

function mapYCloudDeliveryStatus(raw: string | undefined): WhatsappDeliveryStatus {
  switch ((raw ?? "").toLowerCase()) {
    case "sent":
      return "sent";
    case "delivered":
      return "delivered";
    case "read":
      return "read";
    case "failed":
    case "undelivered":
      return "failed";
    default:
      return "accepted";
  }
}

export class HttpYCloudClient implements YCloudClient {
  readonly mode: WhatsappMode = "real";
  readonly fromNumber: string;
  readonly webhookSecret: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private cachedWabaId: string;
  private readonly fetchImpl: typeof fetch;

  constructor(config: YCloudConfig, fetchImpl: typeof fetch = fetch) {
    this.apiKey = config.apiKey.trim();
    const normalizedFrom = normalizePhoneToE164(config.whatsappFrom) ?? config.whatsappFrom.trim();
    this.fromNumber = normalizedFrom;
    this.webhookSecret = config.webhookSecret.trim();
    this.cachedWabaId = config.wabaId.trim();
    this.baseUrl = (config.baseUrl.trim() || DEFAULT_YCLOUD_BASE_URL).replace(/\/+$/, "");
    this.fetchImpl = fetchImpl;
  }

  private async requestJson<T>(
    method: "GET" | "POST" | "PATCH",
    path: string,
    body?: unknown,
  ): Promise<T> {
    const url = `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(url, {
        method,
        headers: {
          "X-API-Key": this.apiKey,
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        const parsed = parseYCloudErrorPayload(text, res.status);
        const retryable = res.status === 429 || res.status >= 500;
        throw new YCloudApiError(parsed.message, {
          statusCode: res.status,
          retryable,
          providerCode: parsed.code,
        });
      }
      if (!text.trim()) return {} as T;
      return JSON.parse(text) as T;
    } catch (err) {
      if (err instanceof YCloudApiError) throw err;
      const isAbort = err instanceof Error && err.name === "AbortError";
      const msg = isAbort
        ? "חלף הזמן המוקצב לשליחה ב-WhatsApp — בדקו בטלפון אם ההודעה נשלחה לפני ניסיון חוזר"
        : err instanceof Error
          ? err.message
          : String(err);
      throw new YCloudApiError(msg, { statusCode: 503, retryable: !isAbort });
    } finally {
      clearTimeout(timer);
    }
  }

  async resolveWabaId(): Promise<string> {
    if (this.cachedWabaId) return this.cachedWabaId;
    const data = await this.requestJson<{
      items?: Array<{ wabaId?: string; phoneNumber?: string }>;
    }>("GET", "/whatsapp/phoneNumbers?limit=50");
    const items = Array.isArray(data.items) ? data.items : [];
    const fromDigits = normalizePhoneForWa(this.fromNumber);
    const matched =
      items.find(
        (item) =>
          item.wabaId &&
          item.phoneNumber &&
          normalizePhoneForWa(item.phoneNumber) === fromDigits,
      ) ?? items.find((item) => Boolean(item.wabaId));
    if (!matched?.wabaId) {
      throw new YCloudApiError(
        "לא נמצא חשבון WhatsApp Business מחובר עבור המספר המוגדר בשרת.",
        { statusCode: 400, retryable: false },
      );
    }
    this.cachedWabaId = matched.wabaId;
    return this.cachedWabaId;
  }

  async sendTemplateMessage(input: YCloudSendTemplateInput): Promise<YCloudSendTemplateResult> {
    const toE164 = normalizePhoneToE164(input.to);
    if (!toE164) {
      throw new YCloudApiError("מספר טלפון לא תקין לשליחה ב-WhatsApp", {
        statusCode: 400,
        retryable: false,
      });
    }
    const sanitizedParams = input.bodyParams.map((p) => sanitizeMetaParam(p));
    if (sanitizedParams.some((p) => !p)) {
      throw new YCloudApiError("אחד ממשתני התבנית ריק — Meta אינה מאפשרת שליחת משתנה ריק", {
        statusCode: 400,
        retryable: false,
      });
    }

    const payload = {
      from: this.fromNumber,
      to: toE164,
      type: "template",
      externalId: input.externalId,
      template: {
        name: input.templateName,
        language: {
          code: input.language || "he",
          policy: "deterministic",
        },
        ...(sanitizedParams.length > 0
          ? {
              components: [
                {
                  type: "body",
                  parameters: sanitizedParams.map((text) => ({ type: "text", text })),
                },
              ],
            }
          : {}),
      },
    };

    const res = await this.requestJson<{
      id?: string;
      wamid?: string;
      status?: string;
      errorMessage?: string;
      whatsappApiError?: { message?: string };
    }>("POST", "/whatsapp/messages/sendDirectly", payload);

    const status = mapYCloudDeliveryStatus(res.status);
    if (status === "failed") {
      throw new YCloudApiError(
        res.whatsappApiError?.message || res.errorMessage || "שליחת ההודעה נדחתה על ידי WhatsApp",
        { statusCode: 400, retryable: false },
      );
    }

    return {
      mode: "sent",
      providerMessageId: res.id ?? null,
      wamid: res.wamid ?? null,
      status,
    };
  }

  async listTemplates(): Promise<{ wabaId: string; templates: YCloudTemplateRecord[] }> {
    let wabaId = this.cachedWabaId;
    if (!wabaId) {
      try {
        wabaId = await this.resolveWabaId();
      } catch (err) {
        // Fallback: list all account templates if phoneNumbers endpoint has no exact match yet.
        console.warn("[ycloud] WABA lookup failed while listing templates:", err instanceof Error ? err.message : err);
      }
    }
    const query = wabaId
      ? `/whatsapp/templates?limit=100&filter.wabaId=${encodeURIComponent(wabaId)}`
      : "/whatsapp/templates?limit=100";
    const data = await this.requestJson<{ items?: RawYCloudTemplate[] }>("GET", query);
    const items = Array.isArray(data.items) ? data.items : [];
    const resolvedWabaId = wabaId || items[0]?.wabaId || "";
    if (resolvedWabaId && !this.cachedWabaId) {
      this.cachedWabaId = resolvedWabaId;
    }
    return {
      wabaId: resolvedWabaId,
      templates: items.map((item) => mapRawTemplate(item, resolvedWabaId)),
    };
  }

  async createTemplate(input: YCloudCreateTemplateInput): Promise<YCloudTemplateRecord> {
    const name = input.name.trim().toLowerCase();
    if (!META_TEMPLATE_NAME_RE.test(name)) {
      throw new YCloudApiError(
        "שם תבנית Meta חייב להכיל אותיות אנגליות קטנות, ספרות וקו תחתון בלבד (למשל crm_payment_reminder_before)",
        { statusCode: 400, retryable: false },
      );
    }
    const validation = validateMetaTemplateBody(input.bodyText);
    if (!validation.ok) {
      throw new YCloudApiError(validation.error, { statusCode: 400, retryable: false });
    }
    const wabaId = input.wabaId?.trim() || (await this.resolveWabaId());
    const samples =
      input.sampleValues && input.sampleValues.length === validation.placeholderCount
        ? input.sampleValues.map((s) => sanitizeMetaParam(s))
        : defaultMetaTemplateSamples().slice(0, validation.placeholderCount);

    const bodyComponent: Record<string, unknown> = {
      type: "BODY",
      text: input.bodyText.trim(),
    };
    if (validation.placeholderCount > 0) {
      bodyComponent.example = { body_text: [samples] };
    }

    const raw = await this.requestJson<RawYCloudTemplate>("POST", "/whatsapp/templates", {
      wabaId,
      name,
      language: input.language.trim() || "he",
      category: "UTILITY",
      components: [bodyComponent],
    });
    return mapRawTemplate(raw, wabaId);
  }

  async editTemplate(input: YCloudEditTemplateInput): Promise<YCloudTemplateRecord> {
    const name = input.name.trim().toLowerCase();
    const language = input.language.trim() || "he";
    if (!META_TEMPLATE_NAME_RE.test(name)) {
      throw new YCloudApiError("שם תבנית לא תקין", { statusCode: 400, retryable: false });
    }
    const validation = validateMetaTemplateBody(input.bodyText);
    if (!validation.ok) {
      throw new YCloudApiError(validation.error, { statusCode: 400, retryable: false });
    }
    const wabaId = input.wabaId?.trim() || (await this.resolveWabaId());
    const samples =
      input.sampleValues && input.sampleValues.length === validation.placeholderCount
        ? input.sampleValues.map((s) => sanitizeMetaParam(s))
        : defaultMetaTemplateSamples().slice(0, validation.placeholderCount);

    const bodyComponent: Record<string, unknown> = {
      type: "BODY",
      text: input.bodyText.trim(),
    };
    if (validation.placeholderCount > 0) {
      bodyComponent.example = { body_text: [samples] };
    }

    // Meta forbids modifying `category` on APPROVED templates; PATCH updates body components only.
    const raw = await this.requestJson<RawYCloudTemplate>(
      "PATCH",
      `/whatsapp/templates/${encodeURIComponent(wabaId)}/${encodeURIComponent(name)}/${encodeURIComponent(language)}`,
      {
        components: [bodyComponent],
      },
    );
    return mapRawTemplate(raw, wabaId);
  }
}

/**
 * Safe dry-run / simulated YCloud client used when `YCLOUD_API_KEY` or `YCLOUD_WHATSAPP_FROM`
 * is not configured, allowing full Settings UI, template management, and reminder testing
 * without touching external networks.
 */
export class SimulatedYCloudClient implements YCloudClient {
  readonly mode: WhatsappMode = "simulated";
  readonly fromNumber: string;
  readonly webhookSecret: string;
  private readonly templates = new Map<string, YCloudTemplateRecord>();

  constructor(config?: Partial<YCloudConfig>) {
    this.fromNumber =
      (config?.whatsappFrom && normalizePhoneToE164(config.whatsappFrom)) ||
      config?.whatsappFrom?.trim() ||
      "";
    this.webhookSecret = config?.webhookSecret?.trim() || "";
    // Seed with the 3 recommended Hebrew Utility templates so dry-run mode works out of the box.
    for (const rec of Object.values(RECOMMENDED_META_TEMPLATES)) {
      const key = `${rec.defaultName}:${rec.defaultLanguage}`;
      this.templates.set(key, {
        waba_id: "simulated_waba",
        name: rec.defaultName,
        language: rec.defaultLanguage,
        category: "UTILITY",
        status: "APPROVED",
        body_text: rec.recommendedBody,
        placeholder_count: extractMetaPlaceholderIndices(rec.recommendedBody).length,
      });
    }
  }

  async sendTemplateMessage(input: YCloudSendTemplateInput): Promise<YCloudSendTemplateResult> {
    const toE164 = normalizePhoneToE164(input.to);
    if (!toE164) {
      throw new YCloudApiError("מספר טלפון לא תקין לשליחה ב-WhatsApp", {
        statusCode: 400,
        retryable: false,
      });
    }
    const sanitized = input.bodyParams.map((p) => sanitizeMetaParam(p));
    if (sanitized.some((p) => !p)) {
      throw new YCloudApiError("אחד ממשתני התבנית ריק — Meta אינה מאפשרת שליחת משתנה ריק", {
        statusCode: 400,
        retryable: false,
      });
    }
    const simId = `sim_${crypto.randomBytes(6).toString("hex")}`;
    console.log(
      `[ycloud] simulated send template=${input.templateName} lang=${input.language} externalId=${input.externalId}`,
    );
    return {
      mode: "simulated",
      providerMessageId: simId,
      wamid: `wamid.sim.${simId}`,
      status: "sent",
    };
  }

  async listTemplates(): Promise<{ wabaId: string; templates: YCloudTemplateRecord[] }> {
    return {
      wabaId: "simulated_waba",
      templates: Array.from(this.templates.values()),
    };
  }

  async createTemplate(input: YCloudCreateTemplateInput): Promise<YCloudTemplateRecord> {
    const name = input.name.trim().toLowerCase();
    const language = input.language.trim() || "he";
    if (!META_TEMPLATE_NAME_RE.test(name)) {
      throw new YCloudApiError(
        "שם תבנית Meta חייב להכיל אותיות אנגליות קטנות, ספרות וקו תחתון בלבד",
        { statusCode: 400, retryable: false },
      );
    }
    const validation = validateMetaTemplateBody(input.bodyText);
    if (!validation.ok) {
      throw new YCloudApiError(validation.error, { statusCode: 400, retryable: false });
    }
    const rec: YCloudTemplateRecord = {
      waba_id: "simulated_waba",
      name,
      language,
      category: "UTILITY",
      status: "APPROVED",
      body_text: input.bodyText.trim(),
      placeholder_count: validation.placeholderCount,
    };
    this.templates.set(`${name}:${language}`, rec);
    return rec;
  }

  async editTemplate(input: YCloudEditTemplateInput): Promise<YCloudTemplateRecord> {
    return this.createTemplate(input);
  }
}

export function createYCloudClient(config: YCloudConfig | null): YCloudClient {
  if (config && config.apiKey.trim() && config.whatsappFrom.trim()) {
    return new HttpYCloudClient(config);
  }
  return new SimulatedYCloudClient(config ?? undefined);
}

/**
 * Verifies YCloud's `YCloud-Signature: t=<unix_sec>,s=<hmac_sha256_hex>` header
 * against the exact raw request body bytes using constant-time comparison and a 5-minute window.
 */
export function verifyYCloudWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string,
  nowMs = Date.now(),
): boolean {
  if (!secret || !signatureHeader) return false;
  let timestampRaw = "";
  const signatures: string[] = [];
  for (const part of signatureHeader.split(",")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k === "t") timestampRaw = v;
    else if (k === "s" && v) signatures.push(v);
  }
  if (!timestampRaw || signatures.length === 0) return false;
  if (!/^\d+$/.test(timestampRaw)) return false;
  const tsSec = Number.parseInt(timestampRaw, 10);
  const nowSec = Math.floor(nowMs / 1000);
  if (Math.abs(nowSec - tsSec) > WEBHOOK_TOLERANCE_SECONDS) {
    return false;
  }

  const expectedHex = crypto
    .createHmac("sha256", secret)
    .update(`${timestampRaw}.${rawBody}`, "utf8")
    .digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "utf8");

  for (const candidate of signatures) {
    const candBuf = Buffer.from(candidate.toLowerCase(), "utf8");
    if (candBuf.length === expectedBuf.length && crypto.timingSafeEqual(candBuf, expectedBuf)) {
      return true;
    }
  }
  return false;
}

export interface ParsedYCloudWebhookMessageContent {
  text: string;
  mediaLabel: string | null;
}

/** Extracts human-readable text or media placeholder from a YCloud inbound/echo WhatsApp message payload. */
export function formatYCloudMessageContent(msg: Record<string, unknown>): string {
  const type = typeof msg.type === "string" ? msg.type.toLowerCase() : "text";
  const textObj = msg.text as { body?: unknown } | undefined;
  if (type === "text" && typeof textObj?.body === "string" && textObj.body.trim()) {
    return textObj.body.trim();
  }
  const readCaption = (key: string): string => {
    const sub = msg[key] as { caption?: unknown; filename?: unknown } | undefined;
    const caption = typeof sub?.caption === "string" ? sub.caption.trim() : "";
    const filename = typeof sub?.filename === "string" ? sub.filename.trim() : "";
    return [filename, caption].filter(Boolean).join(" — ");
  };
  switch (type) {
    case "image": {
      const cap = readCaption("image");
      return cap ? `[תמונה] ${cap}` : "[תמונה]";
    }
    case "video": {
      const cap = readCaption("video");
      return cap ? `[סרטון] ${cap}` : "[סרטון]";
    }
    case "audio":
      return "[הודעה קולית]";
    case "document": {
      const cap = readCaption("document");
      return cap ? `[קובץ] ${cap}` : "[קובץ]";
    }
    case "sticker":
      return "[מדבקה]";
    case "location":
      return "[מיקום]";
    case "contacts":
      return "[איש קשר]";
    case "reaction": {
      const rx = msg.reaction as { emoji?: unknown } | undefined;
      return typeof rx?.emoji === "string" && rx.emoji ? `[תגובה: ${rx.emoji}]` : "[תגובה]";
    }
    case "button": {
      const btn = msg.button as { text?: unknown; payload?: unknown } | undefined;
      if (typeof btn?.text === "string" && btn.text.trim()) return btn.text.trim();
      if (typeof btn?.payload === "string" && btn.payload.trim()) return btn.payload.trim();
      return "[לחיצת כפתור]";
    }
    case "interactive": {
      const inter = msg.interactive as {
        button_reply?: { title?: unknown };
        list_reply?: { title?: unknown };
      } | undefined;
      const title =
        (typeof inter?.button_reply?.title === "string" && inter.button_reply.title.trim()) ||
        (typeof inter?.list_reply?.title === "string" && inter.list_reply.title.trim()) ||
        "";
      return title || "[הודעה אינטראקטיבית]";
    }
    default: {
      if (typeof textObj?.body === "string" && textObj.body.trim()) {
        return textObj.body.trim();
      }
      return `[הודעת WhatsApp (${type})]`;
    }
  }
}

export type ParsedYCloudWebhookEvent =
  | {
      kind: "message_updated";
      eventId: string;
      providerMessageId: string | null;
      wamid: string | null;
      externalId: string | null;
      status: WhatsappDeliveryStatus;
      errorMessage: string;
    }
  | {
      kind: "inbound_message";
      eventId: string;
      providerMessageId: string | null;
      wamid: string | null;
      fromPhone: string | null;
      toPhone: string | null;
      body: string;
      senderName: string;
    }
  | {
      kind: "smb_message_echo";
      eventId: string;
      providerMessageId: string | null;
      wamid: string | null;
      fromPhone: string | null;
      toPhone: string | null;
      body: string;
    }
  | {
      kind: "template_reviewed";
      eventId: string;
      name: string;
      language: string;
      status: string;
      category: string;
      reason: string;
    }
  | {
      kind: "template_category_updated";
      eventId: string;
      name: string;
      language: string;
      newCategory: string;
      previousCategory: string;
    }
  | {
      kind: "ignored";
      eventId: string;
      eventType: string;
    };

export function parseYCloudWebhookEvent(payload: unknown): ParsedYCloudWebhookEvent | null {
  if (!payload || typeof payload !== "object") return null;
  const obj = payload as Record<string, unknown>;
  const eventType = typeof obj.type === "string" ? obj.type.trim() : "";
  if (!eventType) return null;
  const eventId =
    typeof obj.id === "string" && obj.id.trim()
      ? obj.id.trim()
      : `evt_${crypto.createHash("sha256").update(JSON.stringify(obj)).digest("hex").slice(0, 16)}`;

  if (eventType === "whatsapp.message.updated") {
    const msg = (obj.whatsappMessage ?? {}) as Record<string, unknown>;
    const waErr = msg.whatsappApiError as { message?: unknown; error_user_msg?: unknown } | undefined;
    const errorMessage =
      (typeof waErr?.error_user_msg === "string" && waErr.error_user_msg.trim()) ||
      (typeof waErr?.message === "string" && waErr.message.trim()) ||
      (typeof msg.errorMessage === "string" && msg.errorMessage.trim()) ||
      (typeof msg.errorCode === "string" && msg.errorCode.trim() ? `שגיאה ${msg.errorCode}` : "");
    return {
      kind: "message_updated",
      eventId,
      providerMessageId: typeof msg.id === "string" ? msg.id : null,
      wamid: typeof msg.wamid === "string" ? msg.wamid : null,
      externalId: typeof msg.externalId === "string" ? msg.externalId : null,
      status: mapYCloudDeliveryStatus(typeof msg.status === "string" ? msg.status : undefined),
      errorMessage,
    };
  }

  if (eventType === "whatsapp.inbound_message.received") {
    const msg = (obj.whatsappInboundMessage ?? {}) as Record<string, unknown>;
    const customerProfile = msg.customerProfile as { name?: unknown } | undefined;
    return {
      kind: "inbound_message",
      eventId,
      providerMessageId: typeof msg.id === "string" ? msg.id : null,
      wamid: typeof msg.wamid === "string" ? msg.wamid : null,
      fromPhone: typeof msg.from === "string" ? msg.from : null,
      toPhone: typeof msg.to === "string" ? msg.to : null,
      body: formatYCloudMessageContent(msg),
      senderName: typeof customerProfile?.name === "string" ? customerProfile.name.trim() : "",
    };
  }

  if (
    eventType === "whatsapp.smb.message.echoes" ||
    eventType === "whatsapp.smb.message.created"
  ) {
    const msg = (obj.whatsappMessage ?? {}) as Record<string, unknown>;
    return {
      kind: "smb_message_echo",
      eventId,
      providerMessageId: typeof msg.id === "string" ? msg.id : null,
      wamid: typeof msg.wamid === "string" ? msg.wamid : null,
      fromPhone: typeof msg.from === "string" ? msg.from : null,
      toPhone: typeof msg.to === "string" ? msg.to : null,
      body: formatYCloudMessageContent(msg),
    };
  }

  if (eventType === "whatsapp.template.reviewed") {
    const tpl = (obj.whatsappTemplate ?? {}) as Record<string, unknown>;
    return {
      kind: "template_reviewed",
      eventId,
      name: typeof tpl.name === "string" ? tpl.name : "",
      language: typeof tpl.language === "string" ? tpl.language : "he",
      status: typeof tpl.status === "string" ? tpl.status.toUpperCase() : "",
      category: typeof tpl.category === "string" ? tpl.category.toUpperCase() : "",
      reason: typeof tpl.reason === "string" && tpl.reason !== "NONE" ? tpl.reason : "",
    };
  }

  if (eventType === "whatsapp.template.category_updated") {
    const tpl = (obj.whatsappTemplate ?? {}) as Record<string, unknown>;
    return {
      kind: "template_category_updated",
      eventId,
      name: typeof tpl.name === "string" ? tpl.name : "",
      language: typeof tpl.language === "string" ? tpl.language : "he",
      newCategory:
        (typeof tpl.newCategory === "string" && tpl.newCategory.toUpperCase()) ||
        (typeof tpl.category === "string" && tpl.category.toUpperCase()) ||
        "",
      previousCategory:
        typeof tpl.previousCategory === "string" ? tpl.previousCategory.toUpperCase() : "",
    };
  }

  return { kind: "ignored", eventId, eventType };
}
