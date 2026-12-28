import type {
  Customer,
  Performance,
  RuntimeConfig,
  SumitAiSuggestion,
  SumitReceiptItem,
} from "../shared/types.js";
import type { GeminiConfig } from "./config.js";
import * as ingest from "./ingest.js";
import { resolveEventTitle } from "./messaging.js";
import { daysBetweenIso } from "./time.js";

export interface IncomingSumitReceipt {
  doc_id: number;
  number?: number | null;
  date: string; // YYYY-MM-DD
  customer: string;
  total_agorot: number;
  doc_type: number;
  is_credit: boolean;
  customer_phone?: string | null;
  customer_email?: string | null;
  description?: string | null;
  items: SumitReceiptItem[];
}

export interface DeterministicMatchResult {
  matched: boolean;
  customer_id: number | null;
  performance: Performance | null;
  reason: string;
}

const BUNDLE_KEYWORDS = ["כרטיסי", "חביל", "מנוי", "שיעורים", "חודשי", "bundle", "package"];

export function looksLikeBundleReceipt(receipt: IncomingSumitReceipt): boolean {
  if (receipt.items.some((i) => i.quantity > 1.001)) return true;
  const text = [
    receipt.description ?? "",
    ...receipt.items.map((i) => i.name),
  ]
    .join(" ")
    .toLowerCase();
  return BUNDLE_KEYWORDS.some((kw) => text.includes(kw));
}

function normName(s: string | null | undefined): string {
  return ingest.normText(s || "");
}

function nameTokens(s: string | null | undefined): string[] {
  return normName(s)
    .split(/[\s\-–—,/]+/)
    .filter((t) => t.length >= 2);
}

/**
 * Finds a high-confidence 1:1 deterministic match between a Sumit receipt and an open unpaid
 * CRM event. When a student has multiple unpaid lessons at the same price within ±14 days of the
 * receipt (e.g. weekly recurring lessons), selects the chronologically earliest unpaid lesson in
 * that window—unless the student also has any unpaid lesson more than 14 days in the past, in
 * which case approval is required. Multiple same-price performances, bundles, multi-lesson
 * payments, or customer/name ambiguity also return `{ matched: false }` for Gemini AI + approval.
 */
export function findDeterministicMatch(
  receipt: IncomingSumitReceipt,
  customers: readonly Customer[],
  openUnpaidEvents: readonly Performance[],
): DeterministicMatchResult {
  if (receipt.is_credit || receipt.total_agorot <= 0) {
    return { matched: false, customer_id: null, performance: null, reason: "credit_or_zero" };
  }
  if (looksLikeBundleReceipt(receipt)) {
    return { matched: false, customer_id: null, performance: null, reason: "bundle_needs_ai_approval" };
  }

  const rPhone = ingest.phoneKey(receipt.customer_phone ?? "");
  const rEmail = ingest.emailKey(receipt.customer_email ?? "");
  const rName = normName(receipt.customer);

  const matchedCustomers = customers.filter((c) => {
    if (
      rPhone &&
      (ingest.phoneKey(c.phone) === rPhone || ingest.phoneKey(c.payer_phone ?? "") === rPhone)
    ) {
      return true;
    }
    if (
      rEmail &&
      (ingest.emailKey(c.email) === rEmail || ingest.emailKey(c.payer_email ?? "") === rEmail)
    ) {
      return true;
    }
    if (rName) {
      if (normName(c.full_name) === rName) return true;
      if (c.payer_name && normName(c.payer_name) === rName) return true;
      if (c.organization && normName(c.organization) === rName) return true;
    }
    return false;
  });

  if (matchedCustomers.length !== 1) {
    return {
      matched: false,
      customer_id: null,
      performance: null,
      reason: matchedCustomers.length === 0 ? "no_exact_customer" : "multiple_customers",
    };
  }

  const customer = matchedCustomers[0]!;
  const receiptShekels = receipt.total_agorot / 100;

  const customerOpen = openUnpaidEvents.filter(
    (p) => p.customer_id === customer.id && p.status !== "canceled" && (p.payment_status ?? "unpaid") === "unpaid",
  );

  const exactCandidates = customerOpen
    .filter((p) => {
      if (p.price_ils === null) return false;
      const priceDiff = Math.abs(p.price_ils - receiptShekels);
      const dayDiff = Math.abs(daysBetweenIso(p.event_date, receipt.date));
      return priceDiff <= 0.5 && dayDiff <= 14;
    })
    .sort((a, b) => {
      const dateCmp = a.event_date.localeCompare(b.event_date);
      if (dateCmp !== 0) return dateCmp;
      const timeCmp = (a.event_time ?? "99:99").localeCompare(b.event_time ?? "99:99");
      if (timeCmp !== 0) return timeCmp;
      return a.id - b.id;
    });

  const canAutoPick =
    exactCandidates.length === 1 ||
    (exactCandidates.length > 1 && exactCandidates.every((e) => e.event_kind === "lesson"));

  if (canAutoPick) {
    const candidate = exactCandidates[0]!;
    // If the student has any unpaid lesson > 14 days before the receipt date, defer to approval so
    // an older debt isn't accidentally skipped in favor of a newer lesson.
    const hasOverdueUnpaidLesson =
      candidate.event_kind === "lesson" &&
      customerOpen.some(
        (p) => p.event_kind === "lesson" && daysBetweenIso(p.event_date, receipt.date) > 14,
      );
    if (hasOverdueUnpaidLesson) {
      return {
        matched: false,
        customer_id: customer.id,
        performance: null,
        reason: "overdue_unpaid_lesson_requires_approval",
      };
    }
    // Safety check: if the customer also has >= 2 other open unpaid events whose prices sum to
    // the exact receipt amount (e.g. two 200 ILS lessons + one 400 ILS event), defer to AI approval.
    const others = customerOpen.filter(
      (p) =>
        p.id !== candidate.id &&
        p.price_ils !== null &&
        p.price_ils > 0 &&
        Math.abs(daysBetweenIso(p.event_date, receipt.date)) <= 31,
    );
    if (others.length >= 2) {
      const otherSum = others.reduce((acc, e) => acc + (e.price_ils ?? 0), 0);
      if (Math.abs(otherSum - receiptShekels) <= 0.5) {
        return {
          matched: false,
          customer_id: customer.id,
          performance: null,
          reason: "possible_multi_lesson_or_bundle",
        };
      }
    }
    return {
      matched: true,
      customer_id: customer.id,
      performance: candidate,
      reason:
        exactCandidates.length === 1 ? "exact_customer_amount_date" : "earliest_unpaid_lesson_in_window",
    };
  }

  // If no single event matched and total looks like a multiple of the student's single lesson price,
  // classify clearly as a multi-lesson/bundle candidate for AI + approval.
  const singleLessonPrice =
    customer.lesson_default_price_ils ??
    customerOpen.find((e) => e.event_kind === "lesson" && e.price_ils && e.price_ils > 0)?.price_ils ??
    customerOpen.find((e) => e.price_ils && e.price_ils > 0)?.price_ils ??
    null;
  if (
    exactCandidates.length === 0 &&
    singleLessonPrice &&
    singleLessonPrice > 0 &&
    receiptShekels > singleLessonPrice * 1.5
  ) {
    return {
      matched: false,
      customer_id: customer.id,
      performance: null,
      reason: "possible_multi_lesson_or_bundle",
    };
  }

  return {
    matched: false,
    customer_id: customer.id,
    performance: null,
    reason: exactCandidates.length > 1 ? "multiple_matching_events" : "no_exact_event_window",
  };
}

export interface ReceiptAiCorrelationOutcome {
  suggestion: SumitAiSuggestion | null;
  error: string | null;
}

export interface ReceiptAiCorrelator {
  suggest(
    receipt: IncomingSumitReceipt,
    customers: readonly Customer[],
    openUnpaidEvents: readonly Performance[],
    cfg: RuntimeConfig,
  ): Promise<SumitAiSuggestion | null>;
  suggestWithDiagnostics?(
    receipt: IncomingSumitReceipt,
    customers: readonly Customer[],
    openUnpaidEvents: readonly Performance[],
    cfg: RuntimeConfig,
  ): Promise<ReceiptAiCorrelationOutcome>;
}

export async function runReceiptAiCorrelator(
  correlator: ReceiptAiCorrelator,
  receipt: IncomingSumitReceipt,
  customers: readonly Customer[],
  openUnpaidEvents: readonly Performance[],
  cfg: RuntimeConfig,
): Promise<ReceiptAiCorrelationOutcome> {
  if (correlator.suggestWithDiagnostics) {
    return correlator.suggestWithDiagnostics(receipt, customers, openUnpaidEvents, cfg);
  }
  try {
    const suggestion = await correlator.suggest(receipt, customers, openUnpaidEvents, cfg);
    return { suggestion, error: null };
  } catch (err) {
    return {
      suggestion: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export class NoopReceiptAiCorrelator implements ReceiptAiCorrelator {
  async suggest(): Promise<SumitAiSuggestion | null> {
    return null;
  }
  async suggestWithDiagnostics(): Promise<ReceiptAiCorrelationOutcome> {
    return { suggestion: null, error: null };
  }
}

function scoreCustomerRelevance(
  c: Customer,
  receipt: IncomingSumitReceipt,
  receiptTokens: readonly string[],
  openCustomerIds: ReadonlySet<number>,
): number {
  let score = 0;
  const rPhone = ingest.phoneKey(receipt.customer_phone ?? "");
  const rEmail = ingest.emailKey(receipt.customer_email ?? "");
  if (
    rPhone &&
    (ingest.phoneKey(c.phone) === rPhone || ingest.phoneKey(c.payer_phone ?? "") === rPhone)
  ) {
    score += 100;
  }
  if (
    rEmail &&
    (ingest.emailKey(c.email) === rEmail || ingest.emailKey(c.payer_email ?? "") === rEmail)
  ) {
    score += 100;
  }

  const haystack = normName(`${c.full_name} ${c.payer_name ?? ""} ${c.organization}`);
  if (receiptTokens.length > 0) {
    for (const tok of receiptTokens) {
      if (haystack.includes(tok)) score += 20;
    }
  }
  if (openCustomerIds.has(c.id)) score += 15;
  if (c.status !== "irrelevant") score += 5;
  return score;
}

interface GeminiInteractionStep {
  type?: string;
  content?: Array<{ type?: string; text?: string }>;
  error?: { message?: string };
}

interface GeminiInteractionResponse {
  status?: string;
  error?: { message?: string };
  steps?: GeminiInteractionStep[];
}

function extractInteractionOutputText(data: GeminiInteractionResponse): string | null {
  const steps = Array.isArray(data.steps) ? data.steps : [];
  let lastModelIdx = -1;
  for (let i = steps.length - 1; i >= 0; i--) {
    if (steps[i]?.type === "model_output") {
      lastModelIdx = i;
      break;
    }
  }
  if (lastModelIdx === -1) return null;
  let firstModelIdx = lastModelIdx;
  while (firstModelIdx > 0 && steps[firstModelIdx - 1]?.type === "model_output") {
    firstModelIdx--;
  }
  const chunks: string[] = [];
  for (let i = firstModelIdx; i <= lastModelIdx; i++) {
    const content = steps[i]?.content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (part?.type === "text" && typeof part.text === "string") {
        chunks.push(part.text);
      }
    }
  }
  const combined = chunks.join("");
  return combined.length > 0 ? combined : null;
}

export class GeminiReceiptAiCorrelator implements ReceiptAiCorrelator {
  private readonly cfg: GeminiConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(cfg: GeminiConfig, fetchImpl: typeof fetch = fetch) {
    this.cfg = cfg;
    this.fetchImpl = fetchImpl;
  }

  async suggest(
    receipt: IncomingSumitReceipt,
    customers: readonly Customer[],
    openUnpaidEvents: readonly Performance[],
    runtimeCfg: RuntimeConfig,
  ): Promise<SumitAiSuggestion | null> {
    const outcome = await this.suggestWithDiagnostics(receipt, customers, openUnpaidEvents, runtimeCfg);
    return outcome.suggestion;
  }

  async suggestWithDiagnostics(
    receipt: IncomingSumitReceipt,
    customers: readonly Customer[],
    openUnpaidEvents: readonly Performance[],
    runtimeCfg: RuntimeConfig,
  ): Promise<ReceiptAiCorrelationOutcome> {
    const eligibleEvents = openUnpaidEvents
      .filter((e) => e.status !== "canceled" && (e.payment_status ?? "unpaid") === "unpaid")
      .sort(
        (a, b) =>
          Math.abs(daysBetweenIso(a.event_date, receipt.date)) -
          Math.abs(daysBetweenIso(b.event_date, receipt.date)),
      );
    const openCustomerIds = new Set(eligibleEvents.map((e) => e.customer_id));
    const receiptTokens = nameTokens(`${receipt.customer} ${receipt.description ?? ""}`);

    // Prioritize matching/relevant customers and closest-date unpaid events so older records aren't cut off.
    const candidateCustomers = [...customers]
      .sort(
        (a, b) =>
          scoreCustomerRelevance(b, receipt, receiptTokens, openCustomerIds) -
          scoreCustomerRelevance(a, receipt, receiptTokens, openCustomerIds),
      )
      .slice(0, 80)
      .map((c) => ({
        id: c.id,
        name: c.full_name,
        payer_name: c.payer_name || undefined,
        payer_phone: c.payer_phone || undefined,
        payer_email: c.payer_email || undefined,
        organization: c.organization || undefined,
        phone: c.phone || undefined,
        default_lesson_price: c.lesson_default_price_ils ?? undefined,
      }));

    const candidateEvents = eligibleEvents.slice(0, 120).map((e) => ({
      id: e.id,
      customer_id: e.customer_id,
      customer_name: e.customer_name,
      payer_name: e.customer_payer_name || undefined,
      event_kind: e.event_kind ?? "performance",
      title: resolveEventTitle(e, runtimeCfg),
      date: e.event_date,
      price_ils: e.price_ils,
      is_recurring: Boolean(e.series_id),
    }));

    const systemPrompt =
      "You correlate incoming Hebrew/English Sumit receipts to pending unpaid events (performances or vocal lessons) in a music teacher & performer CRM. " +
      "Real-world patterns include: a parent paying for a child (different first name, same surname or payer_name), Hebrew/English spelling variants, " +
      "one receipt paying for multiple unpaid lessons (e.g., 360 ILS for two 180 ILS lessons -> action='match_events' with both performance_ids), " +
      "or a prepaid bundle/כרטיסייה paid BEFORE lessons take place (e.g., 510 ILS for 3 lessons -> action='prepaid_bundle' with customer_id, bundle_lesson_count=3, and any already-scheduled upcoming performance_ids to cover first). " +
      "If the receipt clearly does not belong to any CRM customer/event (e.g. external income), return action='append_sheet' with a concise Hebrew sheet_title. " +
      "Only choose IDs that exist in the provided lists. Explain your reasoning concisely in Hebrew.";

    const userPayload = {
      receipt: {
        doc_id: receipt.doc_id,
        number: receipt.number ?? null,
        date: receipt.date,
        customer_name: receipt.customer,
        customer_phone: receipt.customer_phone ?? null,
        customer_email: receipt.customer_email ?? null,
        description: receipt.description ?? "",
        total_ils: receipt.total_agorot / 100,
        items: receipt.items,
      },
      customers: candidateCustomers,
      open_unpaid_events: candidateEvents,
    };

    const responseSchema = {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["match_events", "prepaid_bundle", "append_sheet", "ignore"],
        },
        customer_id: { type: ["integer", "null"] },
        performance_ids: {
          type: "array",
          items: { type: "integer" },
        },
        bundle_lesson_count: { type: ["integer", "null"] },
        confidence: { type: "string", enum: ["high", "medium", "low"] },
        reason: { type: "string" },
        sheet_title: { type: ["string", "null"] },
      },
      required: ["action", "performance_ids", "confidence", "reason"],
    };

    const model = this.cfg.model.trim().replace(/^models\//, "");
    const url = "https://generativelanguage.googleapis.com/v1/interactions";

    try {
      const resp = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": this.cfg.apiKey,
          "Api-Revision": "2026-05-20",
        },
        body: JSON.stringify({
          model,
          // Single-turn correlation contains customer PII; opt out of server-side interaction storage.
          store: false,
          system_instruction: systemPrompt,
          input: JSON.stringify(userPayload),
          generation_config: {
            thinking_level: "medium",
          },
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: responseSchema,
          },
        }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        let detail = "";
        try {
          const errJson = JSON.parse(body) as { error?: { message?: string } };
          detail = errJson.error?.message?.trim() ?? "";
        } catch {
          detail = body.trim().slice(0, 140);
        }
        const errorMsg =
          resp.status === 401 || resp.status === 403
            ? `מפתח GEMINI_API_KEY לא תקין או ללא הרשאה (HTTP ${resp.status})`
            : resp.status === 429
              ? "חריגה זמנית ממכסת Gemini AI (HTTP 429)"
              : `שגיאת Gemini AI (HTTP ${resp.status}${detail ? `: ${detail}` : ""})`;
        console.warn(`[sumit-ai] ${errorMsg}`);
        return { suggestion: null, error: errorMsg };
      }
      const data = (await resp.json()) as GeminiInteractionResponse;
      if (data.status === "failed" || data.error?.message) {
        const detail = data.error?.message?.trim() || "interaction failed";
        const errorMsg = `שגיאת Gemini AI (${detail})`;
        console.warn(`[sumit-ai] ${errorMsg}`);
        return { suggestion: null, error: errorMsg };
      }
      const text = extractInteractionOutputText(data);
      if (!text) {
        return { suggestion: null, error: "Gemini החזיר תגובה ריקה" };
      }
      const parsed = JSON.parse(text) as Partial<SumitAiSuggestion>;

      const validCustomerIds = new Set(customers.map((c) => c.id));
      const validEventIds = new Set(eligibleEvents.map((e) => e.id));
      const action =
        parsed.action === "match_events" ||
        parsed.action === "prepaid_bundle" ||
        parsed.action === "append_sheet" ||
        parsed.action === "ignore"
          ? parsed.action
          : "append_sheet";
      const customerId =
        typeof parsed.customer_id === "number" && validCustomerIds.has(parsed.customer_id)
          ? parsed.customer_id
          : null;
      const performanceIds = Array.isArray(parsed.performance_ids)
        ? Array.from(
            new Set(
              parsed.performance_ids
                .map(Number)
                .filter((id) => Number.isInteger(id) && validEventIds.has(id)),
            ),
          )
        : [];
      const bundleCount =
        typeof parsed.bundle_lesson_count === "number" &&
        Number.isInteger(parsed.bundle_lesson_count) &&
        parsed.bundle_lesson_count >= 1 &&
        parsed.bundle_lesson_count <= 100
          ? parsed.bundle_lesson_count
          : null;
      const confidence =
        parsed.confidence === "high" || parsed.confidence === "medium" ? parsed.confidence : "low";

      return {
        suggestion: {
          action,
          customer_id: customerId,
          performance_ids: performanceIds,
          bundle_lesson_count: bundleCount,
          confidence,
          reason: typeof parsed.reason === "string" ? parsed.reason.slice(0, 500) : "",
          sheet_title: typeof parsed.sheet_title === "string" ? parsed.sheet_title.slice(0, 255) : undefined,
        },
        error: null,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn("[sumit-ai] Gemini correlation failed:", msg);
      return {
        suggestion: null,
        error: `חיבור ל-Gemini AI נכשל: ${msg}`,
      };
    }
  }
}

export function createReceiptAiCorrelator(cfg: GeminiConfig | null): ReceiptAiCorrelator {
  if (!cfg) return new NoopReceiptAiCorrelator();
  return new GeminiReceiptAiCorrelator(cfg);
}
