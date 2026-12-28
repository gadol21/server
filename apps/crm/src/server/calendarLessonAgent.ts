import type {
  CalendarLessonExtraction,
  CalendarLessonMissingField,
  Customer,
  Performance,
  RuntimeConfig,
} from "../shared/types.js";
import type { GeminiConfig } from "./config.js";
import type { PerformanceCreateData } from "./db.js";
import { callGeminiStructuredJson } from "./gemini.js";
import type {
  GoogleCalendarRemoteEvent,
  ParsedGoogleCalendarSchedule,
} from "./googleCalendar.js";
import * as ingest from "./ingest.js";
import { isValidIsoDate, TIME_24H_RE } from "./schemas.js";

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

function isLessonProduct(productKey: string | null | undefined, cfg: RuntimeConfig): boolean {
  if (!productKey) return false;
  return cfg.products[productKey]?.kind === "lesson";
}

function isVocalStudentCustomer(c: Customer, cfg: RuntimeConfig): boolean {
  return c.products.some((k) => isLessonProduct(k, cfg));
}

function scoreCustomerForCalendarEvent(
  c: Customer,
  eventTokens: readonly string[],
  attendeeEmails: ReadonlySet<string>,
  eventDigits: string,
  cfg: RuntimeConfig,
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
  if (isVocalStudentCustomer(c, cfg)) score += 15;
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
          scoreCustomerForCalendarEvent(b, eventTokens, attendeeEmails, eventDigits, runtimeCfg) -
          scoreCustomerForCalendarEvent(a, eventTokens, attendeeEmails, eventDigits, runtimeCfg),
      )
      .slice(0, 100)
      .map((c) => ({
        id: c.id,
        name: c.full_name,
        payer_name: c.payer_name || undefined,
        phone: c.phone || undefined,
        email: c.email || undefined,
        organization: c.organization || undefined,
        is_vocal_student: isVocalStudentCustomer(c, runtimeCfg),
        lesson_products: c.products.filter((k) => isLessonProduct(k, runtimeCfg)),
        default_duration_minutes: c.lesson_default_duration ?? undefined,
        default_price_ils: c.lesson_default_price_ils ?? undefined,
        default_location: c.lesson_default_location || undefined,
      }));

    const lessonProducts = runtimeCfg.productOrder
      .map((k) => runtimeCfg.products[k])
      .filter((p): p is NonNullable<typeof p> => Boolean(p && p.kind === "lesson"))
      .map((p) => ({
        key: p.key,
        title: p.title,
        default_duration_minutes: p.default_duration_minutes ?? null,
        default_price_ils: p.default_price_ils ?? null,
      }));

    const performanceProducts = runtimeCfg.productOrder
      .map((k) => runtimeCfg.products[k])
      .filter((p): p is NonNullable<typeof p> => Boolean(p && p.kind !== "lesson" && p.key !== "general"))
      .map((p) => ({ key: p.key, title: p.title }));

    const systemPrompt =
      "You are an AI assistant for a Hebrew-speaking vocal teacher & live-music performer CRM. " +
      "A new event was added to the owner's personal Google Calendar. Your job is to:\n" +
      "1. Decide if this event is a vocal/music LESSON ('lesson'), clearly NOT a lesson ('not_lesson' — e.g., personal errands, dentist, doctor, family, birthdays, flights, holidays, work admin, or a live performance/show/workshop rather than a lesson), or ambiguous/possibly a lesson ('uncertain').\n" +
      "2. When it is a 'lesson' or 'uncertain', extract all lesson details and match the student against the provided CRM customers list.\n" +
      "Rules:\n" +
      "- Only return a customer_id that exists in the provided customers list, and ONLY when you are confident it uniquely matches that student (considering Hebrew/English spelling, nicknames, payer names, phone/email). If multiple students match a first name (e.g., two different students named 'נועה'), set customer_id=null and include 'ambiguous_customer' in missing_fields.\n" +
      "- If a student name appears in the event but is NOT in the CRM customers list, set customer_id=null, fill student_name (and student_phone/student_email if present in description/attendees), and include 'customer' in missing_fields.\n" +
      "- Only choose product_key from lesson_products (never from performance_products). If there is only one lesson product, pick it when classification is 'lesson'.\n" +
      "- Trust parsed_schedule for event_date, event_time, and duration_minutes when the event is timed. Only extract event_time (HH:MM 24h) or duration_minutes from text if the event is all-day (event_time is null) and the text explicitly states a time or duration.\n" +
      "- Extract price_ils ONLY if explicitly stated in the event text (e.g. '180 ש\"ח', '₪200', '200 שח'); otherwise return null (the CRM will apply the student or product default price).\n" +
      "- Extract location from text/description only if the event's location field is empty (e.g., 'זום', 'בסטודיו', an address, or Zoom URL).\n" +
      "- Keep notes concise in Hebrew with any extra lesson context from description/summary (don't repeat student name or price).\n" +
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
      lesson_products: lessonProducts,
      performance_products_for_contrast: performanceProducts,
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
      const validLessonProductKeys = new Set(lessonProducts.map((p) => p.key));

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
        typeof parsed.product_key === "string" && validLessonProductKeys.has(parsed.product_key.trim())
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
      decision: "needs_review";
      extracted: CalendarLessonExtraction | null;
      missingFields: CalendarLessonMissingField[];
      errorMessage: string;
    };

function pickDefaultLessonProductKey(
  customer: Customer | undefined,
  aiProductKey: string | null,
  cfg: RuntimeConfig,
): string | null {
  if (aiProductKey && isLessonProduct(aiProductKey, cfg)) {
    return aiProductKey;
  }
  const customerLessonKey = customer?.products.find((k) => isLessonProduct(k, cfg));
  if (customerLessonKey) return customerLessonKey;
  if (cfg.products.vocal_lesson?.kind === "lesson") return "vocal_lesson";
  const firstLesson = cfg.productOrder.find((k) => isLessonProduct(k, cfg));
  return firstLesson ?? null;
}

/**
 * Deterministically validates a Gemini extraction against CRM data and guardrails.
 * Auto-creates only when the event is clearly a single, non-duplicate lesson with all required
 * fields resolved; otherwise routes to `needs_review` with explicit missing/problematic fields.
 */
export function evaluateCalendarLessonExtraction(params: {
  event: GoogleCalendarRemoteEvent;
  schedule: ParsedGoogleCalendarSchedule | null;
  outcome: CalendarLessonExtractionOutcome;
  customers: readonly Customer[];
  existingPerformances: readonly Performance[];
  cfg: RuntimeConfig;
}): CalendarLessonEvaluation {
  const { event, schedule, outcome, customers, existingPerformances, cfg } = params;

  if (outcome.error || !outcome.extraction) {
    return {
      decision: "needs_review",
      extracted: outcome.extraction,
      missingFields: Array.from(new Set<CalendarLessonMissingField>(["ai_error", ...outcome.aiMissingFields])),
      errorMessage: outcome.error || "חילוץ פרטי השיעור באמצעות AI נכשל",
    };
  }

  const raw = outcome.extraction;
  if (raw.classification === "not_lesson" && raw.confidence !== "low") {
    return {
      decision: "not_lesson",
      extracted: raw,
      reason: raw.reason || "האירוע זוהה כאירוע אישי שאינו שיעור",
    };
  }

  const matchedCustomer =
    raw.customer_id !== null ? customers.find((c) => c.id === raw.customer_id) : undefined;
  const resolvedProductKey = pickDefaultLessonProductKey(matchedCustomer, raw.product_key, cfg);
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
        45;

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

  const resolvedExtraction: CalendarLessonExtraction = {
    ...raw,
    customer_id: matchedCustomer ? matchedCustomer.id : null,
    product_key: resolvedProductKey,
    event_date: resolvedDate,
    event_time: resolvedTime,
    duration_minutes: resolvedDuration,
    price_ils: resolvedPrice,
    location: resolvedLocation,
  };

  const missing = new Set<CalendarLessonMissingField>();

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
  if (event.recurrence && event.recurrence.length > 0) {
    missing.add("recurring_event");
  }

  // Duplicate guard: avoid double-booking if an active lesson for the same student/date/time already exists.
  if (matchedCustomer && resolvedDate && resolvedTime) {
    const hasDuplicate = existingPerformances.some(
      (p) =>
        p.status !== "canceled" &&
        p.customer_id === matchedCustomer.id &&
        p.event_date === resolvedDate &&
        p.event_time === resolvedTime &&
        p.google_event_id !== event.id,
    );
    if (hasDuplicate) {
      missing.add("duplicate_lesson");
    }
  }

  if (missing.size > 0) {
    return {
      decision: "needs_review",
      extracted: resolvedExtraction,
      missingFields: Array.from(missing),
      errorMessage: "",
    };
  }

  return {
    decision: "ready",
    extracted: resolvedExtraction,
    createData: {
      customer_id: matchedCustomer!.id,
      product_key: resolvedProductKey,
      event_kind: "lesson",
      event_date: resolvedDate!,
      event_time: resolvedTime!,
      duration_minutes: Math.min(720, Math.max(15, Math.round(resolvedDuration))),
      location: resolvedLocation,
      price_ils: resolvedPrice,
      status: "scheduled",
      notes: resolvedExtraction.notes,
      activate_customer: true,
    },
  };
}

export const MISSING_FIELD_LABELS_HE: Record<CalendarLessonMissingField, string> = {
  customer: "לא זוהה תלמיד/ה במערכת",
  ambiguous_customer: "נמצאו מספר תלמידים מתאימים",
  event_date: "חסר תאריך תקין",
  event_time: "חסרה שעת שיעור",
  duration_minutes: "חסר משך שיעור",
  product_key: "חסר סוג שיעור",
  price_ils: "חסר מחיר לשיעור",
  ambiguous_event: "נדרש אישור שהאירוע הוא שיעור",
  recurring_event: "אירוע חוזר מיומן Google",
  duplicate_lesson: "כבר קיים שיעור לתלמיד/ה במועד זה",
  ai_error: "חילוץ הנתונים באמצעות AI נכשל",
  create_failed: "יצירת השיעור ב-CRM נכשלה",
};
