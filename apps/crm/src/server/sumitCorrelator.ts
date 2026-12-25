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

/**
 * Finds a high-confidence 1:1 deterministic match between a Sumit receipt and a single open unpaid
 * CRM event. Any bundle, multi-lesson payment, parent/name ambiguity, or multiple open candidates
 * intentionally returns `{ matched: false }` so Gemini AI + user approval handle it safely.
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
    if (rPhone && ingest.phoneKey(c.phone) === rPhone) return true;
    if (rEmail && ingest.emailKey(c.email) === rEmail) return true;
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

  // If the receipt total looks like a multiple of the student's single lesson price (e.g. 2x180=360),
  // send to AI + approval even if only one event is within 14 days.
  const singleLessonPrice =
    customer.lesson_default_price_ils ??
    customerOpen.find((e) => e.price_ils && e.price_ils > 0)?.price_ils ??
    null;
  if (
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

  const exactCandidates = customerOpen.filter((p) => {
    if (p.price_ils === null) return false;
    const priceDiff = Math.abs(p.price_ils - receiptShekels);
    const dayDiff = Math.abs(daysBetweenIso(p.event_date, receipt.date));
    return priceDiff <= 0.5 && dayDiff <= 14;
  });

  if (exactCandidates.length === 1) {
    return {
      matched: true,
      customer_id: customer.id,
      performance: exactCandidates[0]!,
      reason: "exact_customer_amount_date",
    };
  }

  return {
    matched: false,
    customer_id: customer.id,
    performance: null,
    reason: exactCandidates.length > 1 ? "multiple_matching_events" : "no_exact_event_window",
  };
}

export interface ReceiptAiCorrelator {
  suggest(
    receipt: IncomingSumitReceipt,
    customers: readonly Customer[],
    openUnpaidEvents: readonly Performance[],
    cfg: RuntimeConfig,
  ): Promise<SumitAiSuggestion | null>;
}

export class NoopReceiptAiCorrelator implements ReceiptAiCorrelator {
  async suggest(): Promise<SumitAiSuggestion | null> {
    return null;
  }
}

export class GeminiReceiptAiCorrelator implements ReceiptAiCorrelator {
  private readonly cfg: GeminiConfig;

  constructor(cfg: GeminiConfig) {
    this.cfg = cfg;
  }

  async suggest(
    receipt: IncomingSumitReceipt,
    customers: readonly Customer[],
    openUnpaidEvents: readonly Performance[],
    runtimeCfg: RuntimeConfig,
  ): Promise<SumitAiSuggestion | null> {
    // Keep prompt compact and relevant: up to 80 active/lesson customers and up to 120 open unpaid events.
    const candidateCustomers = customers.slice(0, 80).map((c) => ({
      id: c.id,
      name: c.full_name,
      payer_name: c.payer_name || undefined,
      organization: c.organization || undefined,
      phone: c.phone || undefined,
      default_lesson_price: c.lesson_default_price_ils ?? undefined,
    }));

    const candidateEvents = openUnpaidEvents
      .filter((e) => e.status !== "canceled" && (e.payment_status ?? "unpaid") === "unpaid")
      .slice(0, 120)
      .map((e) => ({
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
      type: "OBJECT",
      properties: {
        action: {
          type: "STRING",
          enum: ["match_events", "prepaid_bundle", "append_sheet", "ignore"],
        },
        customer_id: { type: "INTEGER", nullable: true },
        performance_ids: {
          type: "ARRAY",
          items: { type: "INTEGER" },
        },
        bundle_lesson_count: { type: "INTEGER", nullable: true },
        confidence: { type: "STRING", enum: ["high", "medium", "low"] },
        reason: { type: "STRING" },
        sheet_title: { type: "STRING", nullable: true },
      },
      required: ["action", "performance_ids", "confidence", "reason"],
    };

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      this.cfg.model,
    )}:generateContent?key=${encodeURIComponent(this.cfg.apiKey)}`;

    try {
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: "user", parts: [{ text: JSON.stringify(userPayload) }] }],
          generationConfig: {
            responseMimeType: "application/json",
            responseSchema,
            temperature: 0.1,
          },
        }),
        signal: AbortSignal.timeout(25_000),
      });
      if (!resp.ok) {
        console.warn(`[sumit-ai] Gemini HTTP ${resp.status}`);
        return null;
      }
      const data = (await resp.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!text) return null;
      const parsed = JSON.parse(text) as Partial<SumitAiSuggestion>;

      const validCustomerIds = new Set(customers.map((c) => c.id));
      const validEventIds = new Set(openUnpaidEvents.map((e) => e.id));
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
        action,
        customer_id: customerId,
        performance_ids: performanceIds,
        bundle_lesson_count: bundleCount,
        confidence,
        reason: typeof parsed.reason === "string" ? parsed.reason.slice(0, 500) : "",
        sheet_title: typeof parsed.sheet_title === "string" ? parsed.sheet_title.slice(0, 255) : undefined,
      };
    } catch (err) {
      console.warn(
        "[sumit-ai] Gemini correlation failed:",
        err instanceof Error ? err.message : err,
      );
      return null;
    }
  }
}

export function createReceiptAiCorrelator(cfg: GeminiConfig | null): ReceiptAiCorrelator {
  if (!cfg) return new NoopReceiptAiCorrelator();
  return new GeminiReceiptAiCorrelator(cfg);
}
