import type {
  CalendarLessonExtraction,
  CalendarLessonMissingField,
  Customer,
  Performance,
  RecurrenceIntervalWeeks,
  RecurringLessonSeries,
  RuntimeConfig,
} from "../shared/types.js";
import type { GeminiConfig } from "./config.js";
import type { PerformanceCreateData, RecurringSeriesCreateData } from "./db.js";
import { callGeminiStructuredJson } from "./gemini.js";
import type {
  GoogleCalendarRemoteEvent,
  ParsedGoogleCalendarSchedule,
} from "./googleCalendar.js";
import * as ingest from "./ingest.js";
import { isValidIsoDate, TIME_24H_RE } from "./schemas.js";
import { formatLocalIso, isoWeekday, shiftIsoDate } from "./time.js";

export interface CalendarLessonExtractionOutcome {
  extraction: CalendarLessonExtraction | null;
  aiMissingFields: CalendarLessonMissingField[];
  error: string | null;
}

export interface CalendarLessonExtractor {
  readonly enabled: boolean;
  extract(
    event: GoogleCalendarRemoteEvent,
    schedule: ParsedGoogleCalendarSchedule | null,
    customers: readonly Customer[],
    cfg: RuntimeConfig,
  ): Promise<CalendarLessonExtractionOutcome>;
}

export class NoopCalendarLessonExtractor implements CalendarLessonExtractor {
  readonly enabled = false;
  async extract(): Promise<CalendarLessonExtractionOutcome> {
    return { extraction: null, aiMissingFields: [], error: null };
  }
}

const AI_REPORTABLE_MISSING_FIELDS = new Set<CalendarLessonMissingField>([
  "customer",
  "event_date",
  "event_time",
  "duration_minutes",
  "product_key",
  "price_ils",
  "ambiguous_customer",
  "ambiguous_event",
]);

function normText(s: string | null | undefined): string {
  return ingest.normText(s || "");
}

function tokenize(s: string | null | undefined): string[] {
  return normText(s)
    .split(/[\s\-–—,/():;'"!?]+/)
    .filter((t) => t.length >= 2);
}

function isCatalogProduct(productKey: string | null | undefined, cfg: RuntimeConfig): boolean {
  if (!productKey || productKey === "general") return false;
  return Boolean(cfg.products[productKey]);
}

function scoreCustomerForCalendarEvent(
  c: Customer,
  eventTokens: readonly string[],
  attendeeEmails: ReadonlySet<string>,
  eventDigits: string,
): number {
  let score = 0;
  const cEmail = ingest.emailKey(c.email);
  const pEmail = ingest.emailKey(c.payer_email ?? "");
  if (cEmail && attendeeEmails.has(cEmail)) score += 120;
  if (pEmail && attendeeEmails.has(pEmail)) score += 120;

  if (eventDigits.length >= 7) {
    const cPhone = ingest.phoneKey(c.phone);
    const pPhone = ingest.phoneKey(c.payer_phone ?? "");
    if (cPhone && eventDigits.includes(cPhone.slice(-8))) score += 100;
    if (pPhone && eventDigits.includes(pPhone.slice(-8))) score += 100;
  }

  const haystack = normText(`${c.full_name} ${c.payer_name ?? ""} ${c.organization}`);
  for (const tok of eventTokens) {
    if (haystack.includes(tok)) score += 25;
  }
  if (c.status !== "irrelevant") score += 5;
  return score;
}

export class GeminiCalendarLessonExtractor implements CalendarLessonExtractor {
  readonly enabled = true;
  private readonly cfg: GeminiConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(cfg: GeminiConfig, fetchImpl: typeof fetch = fetch) {
    this.cfg = cfg;
    this.fetchImpl = fetchImpl;
  }

  async extract(
    event: GoogleCalendarRemoteEvent,
    schedule: ParsedGoogleCalendarSchedule | null,
    customers: readonly Customer[],
    runtimeCfg: RuntimeConfig,
  ): Promise<CalendarLessonExtractionOutcome> {
    const summary = (event.summary ?? "").trim();
    const description = (event.description ?? "").trim();
    const location = (event.location ?? "").trim();
    const attendees = event.attendees ?? [];

    const combinedText = [
      summary,
      description,
      location,
      ...attendees.map((a) => `${a.displayName ?? ""} ${a.email ?? ""}`),
    ].join(" ");
    const eventTokens = tokenize(combinedText);
    const attendeeEmails = new Set(
      attendees.map((a) => ingest.emailKey(a.email ?? "")).filter(Boolean),
    );
    const eventDigits = combinedText.replace(/\D+/g, "");

    const candidateCustomers = [...customers]
      .sort(
        (a, b) =>
          scoreCustomerForCalendarEvent(b, eventTokens, attendeeEmails, eventDigits) -
          scoreCustomerForCalendarEvent(a, eventTokens, attendeeEmails, eventDigits),
      )
      .slice(0, 100)
      .map((c) => ({
        id: c.id,
        name: c.full_name,
        payer_name: c.payer_name || undefined,
        phone: c.phone || undefined,
        email: c.email || undefined,
        organization: c.organization || undefined,
        products: c.products.filter((k) => isCatalogProduct(k, runtimeCfg)),
        default_duration_minutes: c.lesson_default_duration ?? undefined,
        default_price_ils: c.lesson_default_price_ils ?? undefined,
        default_location: c.lesson_default_location || undefined,
      }));

    const catalogProducts = runtimeCfg.productOrder
      .map((k) => runtimeCfg.products[k])
      .filter((p): p is NonNullable<typeof p> => Boolean(p && p.key !== "general"))
      .map((p) => ({
        key: p.key,
        title: p.title,
        default_duration_minutes: p.default_duration_minutes ?? null,
        default_price_ils: p.default_price_ils ?? null,
        supports_recurrence: Boolean(p.supports_recurrence),
      }));

    const systemPrompt =
      "You are an AI assistant for a Hebrew-speaking music performer & vocal teacher CRM. " +
      "A new event was added to the owner's dedicated business Google Calendar. Your job is to:\n" +
      "1. Decide if this event is a business/CRM service event ('lesson' — covering ANY service in catalog_products: vocal lessons, live shows/performances, workshops, kindergarten sessions, etc.), clearly a personal/non-CRM event added by mistake ('not_lesson' — e.g., personal errands, dentist, doctor, family, birthdays, flights, holidays, internal reminders), or ambiguous ('uncertain').\n" +
      "2. When it is 'lesson' (a business event) or 'uncertain', extract all event details and match the customer against the provided CRM customers list.\n" +
      "Rules:\n" +
      "- Only return a customer_id that exists in the provided customers list, and ONLY when you are confident it uniquely matches that customer (considering Hebrew/English spelling, nicknames, organization, payer names, phone/email). If multiple customers match a name (e.g., two different customers named 'נועה'), set customer_id=null and include 'ambiguous_customer' in missing_fields.\n" +
      "- If a customer/client name appears in the event but is NOT in the CRM customers list, set customer_id=null, fill student_name (and student_phone/student_email if present in description/attendees), and include 'customer' in missing_fields.\n" +
      "- Choose product_key from catalog_products based on the event text and the matched customer's linked products. If only one product fits or the customer has a single linked product, pick it; otherwise set product_key=null and include 'product_key' in missing_fields.\n" +
      "- Trust parsed_schedule for event_date, event_time, and duration_minutes when the event is timed. Only extract event_time (HH:MM 24h) or duration_minutes from text if the event is all-day (event_time is null) and the text explicitly states a time or duration.\n" +
      "- Extract price_ils ONLY if explicitly stated in the event text (e.g. '180 ש\"ח', '₪200', '200 שח'); otherwise return null (the CRM will apply the customer or product default price).\n" +
      "- Extract location from text/description only if the event's location field is empty (e.g., 'זום', 'בסטודיו', an address, venue, or Zoom URL).\n" +
      "- Keep notes concise in Hebrew with any extra event context from description/summary (don't repeat customer name or price).\n" +
      "- Write 'reason' concisely in natural Hebrew explaining your classification, what was matched, and what (if anything) is missing or unclear.";

    const userPayload = {
      calendar_event: {
        summary,
        description,
        location,
        parsed_schedule: schedule
          ? {
              event_date: schedule.event_date,
              event_time: schedule.event_time,
              duration_minutes: schedule.duration_minutes,
              is_all_day: schedule.event_time === null,
            }
          : null,
        is_recurring: Boolean(event.recurrence && event.recurrence.length > 0),
        recurrence: event.recurrence ?? null,
        attendees,
      },
      catalog_products: catalogProducts,
      customers: candidateCustomers,
    };

    const responseSchema = {
      type: "object",
      properties: {
        classification: {
          type: "string",
          enum: ["lesson", "not_lesson", "uncertain"],
        },
        confidence: {
          type: "string",
          enum: ["high", "medium", "low"],
        },
        customer_id: { type: ["integer", "null"] },
        student_name: { type: ["string", "null"] },
        student_phone: { type: ["string", "null"] },
        student_email: { type: ["string", "null"] },
        product_key: { type: ["string", "null"] },
        event_time: { type: ["string", "null"] },
        duration_minutes: { type: ["integer", "null"] },
        price_ils: { type: ["number", "null"] },
        location: { type: ["string", "null"] },
        notes: { type: "string" },
        missing_fields: {
          type: "array",
          items: {
            type: "string",
            enum: [
              "customer",
              "event_date",
              "event_time",
              "duration_minutes",
              "product_key",
              "price_ils",
              "ambiguous_customer",
              "ambiguous_event",
            ],
          },
        },
        reason: { type: "string" },
      },
      required: ["classification", "confidence", "notes", "missing_fields", "reason"],
    };

    const { text, error } = await callGeminiStructuredJson({
      cfg: this.cfg,
      systemInstruction: systemPrompt,
      input: JSON.stringify(userPayload),
      responseSchema,
      thinkingLevel: "medium",
      timeoutMs: 45_000,
      logPrefix: "[calendar-ai]",
      fetchImpl: this.fetchImpl,
    });

    if (error || !text) {
      return {
        extraction: null,
        aiMissingFields: ["ai_error"],
        error: error ?? "Gemini החזיר תגובה ריקה",
      };
    }

    try {
      const parsed = JSON.parse(text) as Partial<
        CalendarLessonExtraction & { missing_fields?: unknown }
      >;
      const validCustomerIds = new Set(customers.map((c) => c.id));
      const validCatalogProductKeys = new Set(catalogProducts.map((p) => p.key));

      const classification =
        parsed.classification === "lesson" ||
        parsed.classification === "not_lesson" ||
        parsed.classification === "uncertain"
          ? parsed.classification
          : "uncertain";

      const confidence =
        parsed.confidence === "high" || parsed.confidence === "medium" ? parsed.confidence : "low";

      const customerId =
        typeof parsed.customer_id === "number" &&
        Number.isInteger(parsed.customer_id) &&
        validCustomerIds.has(parsed.customer_id)
          ? parsed.customer_id
          : null;

      const productKey =
        typeof parsed.product_key === "string" && validCatalogProductKeys.has(parsed.product_key.trim())
          ? parsed.product_key.trim()
          : null;

      const rawTime = typeof parsed.event_time === "string" ? parsed.event_time.trim() : "";
      const eventTime = rawTime && TIME_24H_RE.test(rawTime) ? rawTime : null;

      const durationMinutes =
        typeof parsed.duration_minutes === "number" &&
        Number.isInteger(parsed.duration_minutes) &&
        parsed.duration_minutes >= 15 &&
        parsed.duration_minutes <= 720
          ? parsed.duration_minutes
          : null;

      const priceIls =
        typeof parsed.price_ils === "number" &&
        Number.isFinite(parsed.price_ils) &&
        parsed.price_ils >= 0 &&
        parsed.price_ils <= 10_000_000
          ? parsed.price_ils
          : null;

      const aiMissingFields: CalendarLessonMissingField[] = Array.isArray(parsed.missing_fields)
        ? Array.from(
            new Set(
              parsed.missing_fields
                .filter(
                  (f): f is CalendarLessonMissingField =>
                    typeof f === "string" &&
                    AI_REPORTABLE_MISSING_FIELDS.has(f as CalendarLessonMissingField),
                ),
            ),
          )
        : [];

      const extraction: CalendarLessonExtraction = {
        classification,
        confidence,
        customer_id: customerId,
        student_name:
          typeof parsed.student_name === "string" && parsed.student_name.trim()
            ? parsed.student_name.trim().slice(0, 255)
            : null,
        student_phone:
          typeof parsed.student_phone === "string" && parsed.student_phone.trim()
            ? parsed.student_phone.trim().slice(0, 100)
            : null,
        student_email:
          typeof parsed.student_email === "string" && parsed.student_email.trim()
            ? parsed.student_email.trim().slice(0, 255)
            : null,
        product_key: productKey,
        event_date: schedule?.event_date ?? null,
        event_time: eventTime,
        duration_minutes: durationMinutes,
        price_ils: priceIls,
        location:
          typeof parsed.location === "string" ? parsed.location.trim().slice(0, 255) : "",
        notes: typeof parsed.notes === "string" ? parsed.notes.trim().slice(0, 5000) : "",
        reason: typeof parsed.reason === "string" ? parsed.reason.trim().slice(0, 500) : "",
      };

      return { extraction, aiMissingFields, error: null };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn("[calendar-ai] failed to parse Gemini JSON:", msg);
      return {
        extraction: null,
        aiMissingFields: ["ai_error"],
        error: `פענוח תשובת Gemini AI נכשל: ${msg}`,
      };
    }
  }
}

export function createCalendarLessonExtractor(
  cfg: GeminiConfig | null,
  fetchImpl?: typeof fetch,
): CalendarLessonExtractor {
  if (!cfg) return new NoopCalendarLessonExtractor();
  return new GeminiCalendarLessonExtractor(cfg, fetchImpl);
}

export type ParsedWeeklyRecurrence =
  | { kind: "none" }
  | {
      kind: "weekly";
      weekday: number;
      interval_weeks: RecurrenceIntervalWeeks;
      end_date: string | null;
    }
  | { kind: "unsupported"; reason: string };

const RRULE_WEEKDAY_MAP: Record<string, number> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
};

const SUPPORTED_WEEKLY_RRULE_KEYS = new Set(["FREQ", "INTERVAL", "BYDAY", "UNTIL", "COUNT", "WKST"]);

function parseRruleUntilDate(raw: string, timeZone: string): string | null {
  const clean = raw.trim().toUpperCase();
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(clean);
  if (dateOnly) {
    const iso = `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}`;
    return isValidIsoDate(iso) ? iso : null;
  }
  const utcStamp = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(clean);
  if (utcStamp) {
    const dt = new Date(
      Date.UTC(
        Number(utcStamp[1]),
        Number(utcStamp[2]) - 1,
        Number(utcStamp[3]),
        Number(utcStamp[4]),
        Number(utcStamp[5]),
        Number(utcStamp[6]),
      ),
    );
    if (!Number.isFinite(dt.getTime())) return null;
    return formatLocalIso(dt, timeZone).slice(0, 10);
  }
  const floatingStamp = /^(\d{4})(\d{2})(\d{2})T\d{6}$/.exec(clean);
  if (floatingStamp) {
    const iso = `${floatingStamp[1]}-${floatingStamp[2]}-${floatingStamp[3]}`;
    return isValidIsoDate(iso) ? iso : null;
  }
  return null;
}

/**
 * Classifies Google Calendar `recurrence` lines:
 * - `"none"` for non-recurring events
 * - `"weekly"` for weekly (`INTERVAL=1`/omitted) or biweekly (`INTERVAL=2`) rules (`FREQ=WEEKLY`,
 *   single weekday matching `startDate`, optional `UNTIL`/`COUNT`, and no `EXDATE`/`RDATE` overrides)
 * - `"unsupported"` for non-trivial recurrence rules (every 3+ weeks, monthly, multi-day, EXDATE, etc.)
 */
export function parseWeeklyRecurrenceRule(
  recurrence: readonly string[] | null | undefined,
  startDate: string | null,
  timeZone = "Asia/Jerusalem",
): ParsedWeeklyRecurrence {
  if (!recurrence || recurrence.length === 0) {
    return { kind: "none" };
  }
  const trimmed = recurrence.map((line) => line.trim()).filter(Boolean);
  if (trimmed.length === 0) return { kind: "none" };

  if (trimmed.length > 1) {
    return { kind: "unsupported", reason: "האירוע כולל יותר מכלל חזרה אחד או חריגות (EXDATE/RDATE)" };
  }
  const line = trimmed[0]!;
  if (!/^RRULE:/i.test(line)) {
    return { kind: "unsupported", reason: "כלל החזרה אינו בפורמט RRULE סטנדרטי" };
  }

  const parts = new Map<string, string>();
  for (const segment of line.slice(6).split(";")) {
    const trimmedSeg = segment.trim();
    if (!trimmedSeg) continue;
    const eq = trimmedSeg.indexOf("=");
    if (eq <= 0) {
      return { kind: "unsupported", reason: "כלל חזרה לא תקין" };
    }
    const key = trimmedSeg.slice(0, eq).trim().toUpperCase();
    const value = trimmedSeg.slice(eq + 1).trim().toUpperCase();
    if (!SUPPORTED_WEEKLY_RRULE_KEYS.has(key)) {
      return { kind: "unsupported", reason: `כלל החזרה מכיל תנאי שאינו נתמך אוטומטית (${key})` };
    }
    parts.set(key, value);
  }

  if (parts.get("FREQ") !== "WEEKLY") {
    return {
      kind: "unsupported",
      reason: `תדירות החזרה (${parts.get("FREQ") || "לא ידועה"}) אינה שבועית`,
    };
  }

  const rawInterval = parts.get("INTERVAL");
  let intervalWeeks: RecurrenceIntervalWeeks = 1;
  if (rawInterval !== undefined) {
    if (rawInterval === "1") {
      intervalWeeks = 1;
    } else if (rawInterval === "2") {
      intervalWeeks = 2;
    } else {
      return {
        kind: "unsupported",
        reason: `מרווח חזרה של כל ${rawInterval} שבועות דורש אישור ידני`,
      };
    }
  }

  const startWeekday = startDate && isValidIsoDate(startDate) ? isoWeekday(startDate) : null;
  let weekday = startWeekday;
  const rawByDay = parts.get("BYDAY");
  if (rawByDay !== undefined) {
    const days = rawByDay.split(",").map((d) => d.trim()).filter(Boolean);
    if (days.length !== 1 || !(days[0]! in RRULE_WEEKDAY_MAP)) {
      return {
        kind: "unsupported",
        reason: "האירוע חוזר במספר ימים בשבוע או בתבנית מורכבת",
      };
    }
    const parsedDay = RRULE_WEEKDAY_MAP[days[0]!]!;
    if (startWeekday !== null && parsedDay !== startWeekday) {
      return {
        kind: "unsupported",
        reason: "יום החזרה ב-RRULE אינו תואם ליום של תאריך ההתחלה",
      };
    }
    weekday = parsedDay;
  }

  if (weekday === null) {
    return { kind: "unsupported", reason: "לא ניתן לקבוע יום בשבוע ללא תאריך התחלה תקין" };
  }

  const rawUntil = parts.get("UNTIL");
  const rawCount = parts.get("COUNT");
  if (rawUntil !== undefined && rawCount !== undefined) {
    return { kind: "unsupported", reason: "כלל חזרה מכיל גם UNTIL וגם COUNT" };
  }

  let endDate: string | null = null;
  if (rawUntil !== undefined) {
    const parsedUntil = parseRruleUntilDate(rawUntil, timeZone);
    if (!parsedUntil) {
      return { kind: "unsupported", reason: "תאריך סיום החזרה (UNTIL) לא פוענח" };
    }
    if (startDate && parsedUntil < startDate) {
      return { kind: "unsupported", reason: "תאריך סיום החזרה מוקדם מתאריך ההתחלה" };
    }
    endDate = parsedUntil;
  } else if (rawCount !== undefined) {
    if (!/^\d+$/.test(rawCount)) {
      return { kind: "unsupported", reason: "מספר המופעים (COUNT) אינו תקין" };
    }
    const count = Number.parseInt(rawCount, 10);
    if (count < 2 || count > 500 || !startDate) {
      return { kind: "unsupported", reason: `מספר המופעים (${count}) דורש בדיקה ידנית` };
    }
    endDate = shiftIsoDate(startDate, (count - 1) * 7 * intervalWeeks);
  }

  return { kind: "weekly", weekday, interval_weeks: intervalWeeks, end_date: endDate };
}

export type CalendarLessonEvaluation =
  | {
      decision: "not_lesson";
      extracted: CalendarLessonExtraction;
      reason: string;
    }
  | {
      decision: "ready";
      extracted: CalendarLessonExtraction;
      createData: PerformanceCreateData;
    }
  | {
      decision: "ready_series";
      extracted: CalendarLessonExtraction;
      seriesData: RecurringSeriesCreateData;
    }
  | {
      decision: "needs_review";
      extracted: CalendarLessonExtraction | null;
      missingFields: CalendarLessonMissingField[];
      errorMessage: string;
    };

function pickDefaultProductKey(
  customer: Customer | undefined,
  aiProductKey: string | null,
  cfg: RuntimeConfig,
): string | null {
  if (aiProductKey && isCatalogProduct(aiProductKey, cfg)) {
    return aiProductKey;
  }
  const customerCatalogKeys = (customer?.products ?? []).filter((k) =>
    isCatalogProduct(k, cfg),
  );
  if (customerCatalogKeys.length === 1) {
    return customerCatalogKeys[0]!;
  }
  const allCatalogKeys = cfg.productOrder.filter((k) => isCatalogProduct(k, cfg));
  if (allCatalogKeys.length === 1) {
    return allCatalogKeys[0]!;
  }
  return null;
}

/**
 * Deterministically validates a Gemini extraction against CRM data and guardrails.
 * Auto-creates single events or weekly recurring series when all required fields are
 * resolved and non-duplicate; otherwise routes to `needs_review` with explicit missing/problematic fields.
 */
export function evaluateCalendarLessonExtraction(params: {
  event: GoogleCalendarRemoteEvent;
  schedule: ParsedGoogleCalendarSchedule | null;
  outcome: CalendarLessonExtractionOutcome;
  customers: readonly Customer[];
  existingPerformances: readonly Performance[];
  existingSeries?: readonly RecurringLessonSeries[];
  timeZone?: string;
  cfg: RuntimeConfig;
}): CalendarLessonEvaluation {
  const {
    event,
    schedule,
    outcome,
    customers,
    existingPerformances,
    existingSeries = [],
    timeZone = "Asia/Jerusalem",
    cfg,
  } = params;

  if (outcome.error || !outcome.extraction) {
    return {
      decision: "needs_review",
      extracted: outcome.extraction,
      missingFields: Array.from(new Set<CalendarLessonMissingField>(["ai_error", ...outcome.aiMissingFields])),
      errorMessage: outcome.error || "חילוץ פרטי האירוע באמצעות AI נכשל",
    };
  }

  const raw = outcome.extraction;
  if (raw.classification === "not_lesson" && raw.confidence !== "low") {
    return {
      decision: "not_lesson",
      extracted: raw,
      reason: raw.reason || "האירוע זוהה כאירוע אישי שאינו שייך לעסק",
    };
  }

  const matchedCustomer =
    raw.customer_id !== null ? customers.find((c) => c.id === raw.customer_id) : undefined;
  const resolvedProductKey = pickDefaultProductKey(matchedCustomer, raw.product_key, cfg);
  const productCfg = resolvedProductKey ? cfg.products[resolvedProductKey] : undefined;

  const resolvedDate = schedule?.event_date && isValidIsoDate(schedule.event_date)
    ? schedule.event_date
    : null;
  const resolvedTime =
    schedule?.event_time && TIME_24H_RE.test(schedule.event_time)
      ? schedule.event_time
      : raw.event_time && TIME_24H_RE.test(raw.event_time)
        ? raw.event_time
        : null;

  const resolvedDuration =
    schedule?.event_time !== null && schedule?.duration_minutes
      ? schedule.duration_minutes
      : raw.duration_minutes ??
        matchedCustomer?.lesson_default_duration ??
        productCfg?.default_duration_minutes ??
        60;

  const resolvedLocation =
    (event.location || "").trim() ||
    raw.location.trim() ||
    (matchedCustomer?.lesson_default_location || "").trim();

  const resolvedPrice =
    raw.price_ils !== null
      ? raw.price_ils
      : matchedCustomer?.lesson_default_price_ils !== null &&
          matchedCustomer?.lesson_default_price_ils !== undefined
        ? matchedCustomer.lesson_default_price_ils
        : productCfg?.default_price_ils !== null && productCfg?.default_price_ils !== undefined
          ? productCfg.default_price_ils
          : null;

  const parsedRecurrence = parseWeeklyRecurrenceRule(event.recurrence, resolvedDate, timeZone);

  const resolvedExtraction: CalendarLessonExtraction = {
    ...raw,
    customer_id: matchedCustomer ? matchedCustomer.id : null,
    product_key: resolvedProductKey,
    event_date: resolvedDate,
    event_time: resolvedTime,
    duration_minutes: resolvedDuration,
    price_ils: resolvedPrice,
    location: resolvedLocation,
    is_recurring_weekly: parsedRecurrence.kind === "weekly",
    ...(parsedRecurrence.kind === "weekly"
      ? { recurrence_interval_weeks: parsedRecurrence.interval_weeks }
      : {}),
    series_end_date: parsedRecurrence.kind === "weekly" ? parsedRecurrence.end_date : null,
  };

  const missing = new Set<CalendarLessonMissingField>();
  let recurrenceWarning = "";

  if (raw.classification !== "lesson" || raw.confidence === "low") {
    missing.add("ambiguous_event");
  }
  if (outcome.aiMissingFields.includes("ambiguous_customer")) {
    missing.add("ambiguous_customer");
  }
  if (!matchedCustomer) {
    missing.add("customer");
  }
  if (!resolvedDate) {
    missing.add("event_date");
  }
  if (!resolvedTime) {
    missing.add("event_time");
  }
  if (!resolvedProductKey) {
    missing.add("product_key");
  }
  if (resolvedPrice === null) {
    missing.add("price_ils");
  }
  if (parsedRecurrence.kind === "unsupported") {
    missing.add("recurring_event");
    recurrenceWarning = parsedRecurrence.reason;
  }

  // Duplicate guard: avoid double-booking if an active event or active recurring series already exists.
  if (matchedCustomer && resolvedDate && resolvedTime) {
    const hasDuplicatePerf = existingPerformances.some(
      (p) =>
        p.status !== "canceled" &&
        p.customer_id === matchedCustomer.id &&
        p.event_date === resolvedDate &&
        p.event_time === resolvedTime &&
        p.google_event_id !== event.id,
    );
    const hasDuplicateSeries =
      parsedRecurrence.kind === "weekly" &&
      existingSeries.some(
        (s) =>
          s.active &&
          s.customer_id === matchedCustomer.id &&
          s.weekday === parsedRecurrence.weekday &&
          s.event_time === resolvedTime &&
          (!s.end_date || s.end_date >= resolvedDate),
      );
    if (hasDuplicatePerf || hasDuplicateSeries) {
      missing.add("duplicate_lesson");
    }
  }

  if (missing.size > 0) {
    return {
      decision: "needs_review",
      extracted: resolvedExtraction,
      missingFields: Array.from(missing),
      errorMessage: recurrenceWarning,
    };
  }

  const clampedDuration = Math.min(720, Math.max(15, Math.round(resolvedDuration)));

  if (parsedRecurrence.kind === "weekly") {
    return {
      decision: "ready_series",
      extracted: resolvedExtraction,
      seriesData: {
        customer_id: matchedCustomer!.id,
        product_key: resolvedProductKey,
        start_date: resolvedDate!,
        end_date: parsedRecurrence.end_date,
        weekday: parsedRecurrence.weekday,
        interval_weeks: parsedRecurrence.interval_weeks,
        event_time: resolvedTime!,
        duration_minutes: clampedDuration,
        location: resolvedLocation,
        price_ils: resolvedPrice,
        notes: resolvedExtraction.notes,
        activate_customer: true,
      },
    };
  }

  return {
    decision: "ready",
    extracted: resolvedExtraction,
    createData: {
      customer_id: matchedCustomer!.id,
      product_key: resolvedProductKey,
      event_kind: productCfg?.kind ?? "performance",
      event_date: resolvedDate!,
      event_time: resolvedTime!,
      duration_minutes: clampedDuration,
      location: resolvedLocation,
      price_ils: resolvedPrice,
      status: "scheduled",
      notes: resolvedExtraction.notes,
      activate_customer: true,
    },
  };
}

export const MISSING_FIELD_LABELS_HE: Record<CalendarLessonMissingField, string> = {
  customer: "לא זוהה לקוח במערכת",
  ambiguous_customer: "נמצאו מספר לקוחות מתאימים",
  event_date: "חסר תאריך תקין",
  event_time: "חסרה שעת אירוע",
  duration_minutes: "חסר משך אירוע",
  product_key: "חסר סוג שירות",
  price_ils: "חסר מחיר לאירוע",
  ambiguous_event: "נדרש אישור שהאירוע שייך לעסק",
  recurring_event: "תבנית חזרה לא נתמכת מהיומן",
  duplicate_lesson: "כבר קיים אירוע או סדרה ללקוח במועד זה",
  ai_error: "חילוץ הנתונים באמצעות AI נכשל",
  create_failed: "יצירת האירוע ב-CRM נכשלה",
};
