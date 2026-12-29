import { describe, expect, it } from "vitest";
import {
  groupUnpaidOverdueEvents,
  isUnpaidOverdueEvent,
} from "../src/client/performanceLabels.js";
import {
  computePaymentDueDate,
  computeReminderSnoozeDate,
  isDeferredPaymentTerms,
  normalizePaymentTerms,
  PAYMENT_REMINDER_SNOOZE_LABELS,
  PAYMENT_TERMS_LABELS,
} from "../src/shared/paymentTerms.js";
import type { Customer, Performance, RuntimeConfig } from "../src/shared/types.js";
import { DEFAULT_PRODUCTS, DEFAULT_SETTINGS, DEFAULT_STATUSES } from "../src/server/defaults.js";
import { computePendingPaymentReminders } from "../src/server/messaging.js";
import {
  createPerformanceSchema,
  createRecurringSeriesSchema,
  snoozePaymentReminderSchema,
  updatePerformanceSchema,
  updateRecurringSeriesFromDateSchema,
} from "../src/server/schemas.js";
import {
  findDeterministicMatch,
  GeminiReceiptAiCorrelator,
  type IncomingSumitReceipt,
} from "../src/server/sumitCorrelator.js";

function buildRuntimeConfig(): RuntimeConfig {
  const products: RuntimeConfig["products"] = {};
  for (const p of DEFAULT_PRODUCTS) products[p.key] = { ...p };
  const statuses: RuntimeConfig["statuses"] = {};
  for (const s of DEFAULT_STATUSES) statuses[s.key] = { ...s };
  return {
    settings: { ...DEFAULT_SETTINGS },
    products,
    productOrder: DEFAULT_PRODUCTS.map((p) => p.key),
    statuses,
    statusOrder: DEFAULT_STATUSES.map((s) => s.key),
  };
}

function makePerf(overrides: Partial<Performance> = {}): Performance {
  return {
    id: 1,
    customer_id: 10,
    customer_name: "גן שקד",
    customer_organization: "גן שקד",
    customer_phone: "052-1112233",
    product_key: "vocal_lesson",
    event_kind: "lesson",
    event_date: "2026-04-12",
    event_time: "10:00",
    duration_minutes: 45,
    location: "גן שקד",
    price_ils: 250,
    status: "scheduled",
    notes: "",
    google_event_id: null,
    google_synced_at: null,
    reminder_sent_at: null,
    thank_you_sent_at: null,
    skip_automations: false,
    payment_status: "unpaid",
    payment_source: "none",
    payment_terms: "same_day",
    payment_reminders_enabled: true,
    payment_reminder_before_enabled: true,
    payment_reminder_after_enabled: true,
    created_at: "2026-04-01T10:00:00",
    updated_at: null,
    ...overrides,
  };
}

function makeCustomer(overrides: Partial<Customer> = {}): Customer {
  return {
    id: 10,
    full_name: "גן שקד",
    role: "גננת",
    id_number: "",
    phone: "052-1112233",
    email: "gan@example.com",
    address: "",
    city: "תל אביב",
    region: "",
    organization: "גן שקד",
    status: "active",
    products: ["vocal_lesson"],
    next_contact_date: null,
    notes: "",
    followup_due_at: null,
    followup_sent_at: null,
    created_at: "2026-01-01T10:00:00",
    tags: "",
    source: "",
    lesson_default_price_ils: 250,
    ...overrides,
  };
}

describe("payment terms calculation & overdue alerting", () => {
  it("computes due dates accurately for same_day, end_of_month, net_30, net_45, and net_60", () => {
    expect(computePaymentDueDate("2026-04-12", "same_day")).toBe("2026-04-12");
    expect(computePaymentDueDate("2026-04-12", "end_of_month")).toBe("2026-04-30");
    expect(computePaymentDueDate("2026-04-12", "net_30")).toBe("2026-05-30");
    expect(computePaymentDueDate("2026-04-12", "net_45")).toBe("2026-06-14");
    expect(computePaymentDueDate("2026-04-12", "net_60")).toBe("2026-06-29");

    // Leap year February & year rollover
    expect(computePaymentDueDate("2024-02-05", "end_of_month")).toBe("2024-02-29");
    expect(computePaymentDueDate("2026-02-05", "end_of_month")).toBe("2026-02-28");
    expect(computePaymentDueDate("2026-12-10", "end_of_month")).toBe("2026-12-31");
    expect(computePaymentDueDate("2026-12-10", "net_30")).toBe("2027-01-30");
    expect(computePaymentDueDate("2026-12-10", "net_60")).toBe("2027-03-01");

    expect(normalizePaymentTerms("invalid")).toBe("same_day");
    expect(isDeferredPaymentTerms("same_day")).toBe(false);
    expect(isDeferredPaymentTerms("net_45")).toBe(true);
    expect(PAYMENT_TERMS_LABELS.net_45).toBe("שוטף + 45");
  });

  it("alerts in Today for both lessons and performances ONLY once payment due date has passed", () => {
    const aprilLessonEom = makePerf({
      id: 1,
      event_kind: "lesson",
      event_date: "2026-04-06",
      payment_terms: "end_of_month",
    });
    const aprilShowNet30 = makePerf({
      id: 2,
      event_kind: "performance",
      product_key: "sing_along",
      event_date: "2026-04-10",
      payment_terms: "net_30",
      price_ils: 4000,
    });
    const aprilShowSameDay = makePerf({
      id: 3,
      event_kind: "performance",
      product_key: "sing_along",
      event_date: "2026-04-10",
      payment_terms: "same_day",
      price_ils: 3500,
    });

    // On April 20: same_day show is overdue, but EOM lesson (due Apr 30) and Net+30 show (due May 30) are NOT
    const apr20 = new Date(2026, 3, 20, 12, 0);
    expect(isUnpaidOverdueEvent(aprilShowSameDay, apr20, "2026-04-20")).toBe(true);
    expect(isUnpaidOverdueEvent(aprilLessonEom, apr20, "2026-04-20")).toBe(false);
    expect(isUnpaidOverdueEvent(aprilShowNet30, apr20, "2026-04-20")).toBe(false);

    // On April 30 (exact EOM due day): due day has NOT passed yet -> still false
    const apr30 = new Date(2026, 3, 30, 18, 0);
    expect(isUnpaidOverdueEvent(aprilLessonEom, apr30, "2026-04-30")).toBe(false);

    // On May 1: EOM due day (Apr 30) HAS passed -> alerts! Net+30 (May 30) still does NOT alert.
    const may01 = new Date(2026, 4, 1, 9, 0);
    expect(isUnpaidOverdueEvent(aprilLessonEom, may01, "2026-05-01")).toBe(true);
    expect(isUnpaidOverdueEvent(aprilShowNet30, may01, "2026-05-01")).toBe(false);

    // On May 30 (exact Net+30 due day): NOT passed yet; on May 31: passed -> alerts!
    expect(isUnpaidOverdueEvent(aprilShowNet30, new Date(2026, 4, 30, 20, 0), "2026-05-30")).toBe(
      false,
    );
    expect(isUnpaidOverdueEvent(aprilShowNet30, new Date(2026, 4, 31, 8, 0), "2026-05-31")).toBe(
      true,
    );

    // Paid / waived / canceled never alert even past due date
    expect(
      isUnpaidOverdueEvent({ ...aprilLessonEom, payment_status: "paid" }, may01, "2026-05-01"),
    ).toBe(false);
    expect(
      isUnpaidOverdueEvent({ ...aprilLessonEom, status: "canceled" }, may01, "2026-05-01"),
    ).toBe(false);

    // groupUnpaidOverdueEvents orders by oldest due date first
    const grouped = groupUnpaidOverdueEvents(
      [aprilShowNet30, aprilLessonEom],
      new Date(2026, 5, 5, 10, 0),
      "2026-06-05",
    );
    expect(grouped.get(10)?.map((p) => p.id)).toEqual([1, 2]);
  });

  it("gates computePendingPaymentReminders by payment_terms due date (no before-reminder, after-reminder only after due date)", () => {
    const cfg = buildRuntimeConfig();
    const eomLesson = makePerf({
      id: 11,
      event_date: "2026-04-12",
      payment_terms: "end_of_month",
    });
    const net60Show = makePerf({
      id: 12,
      event_kind: "performance",
      product_key: "sing_along",
      event_date: "2026-04-12",
      payment_terms: "net_60",
      payment_reminder_before_enabled: true,
      payment_reminder_after_enabled: true,
    });

    // Day before event (Apr 11): deferred terms must NOT emit a "before" reminder
    expect(computePendingPaymentReminders([eomLesson, net60Show], cfg, "2026-04-11")).toHaveLength(
      0,
    );

    // Day after event (Apr 13) and exact EOM (Apr 30): still NO reminder
    expect(computePendingPaymentReminders([eomLesson, net60Show], cfg, "2026-04-13")).toHaveLength(
      0,
    );
    expect(computePendingPaymentReminders([eomLesson, net60Show], cfg, "2026-04-30")).toHaveLength(
      0,
    );

    // May 1: EOM due date (Apr 30) passed -> eomLesson triggers "after" with payment_due_date
    const may1 = computePendingPaymentReminders([eomLesson, net60Show], cfg, "2026-05-01");
    expect(may1).toHaveLength(1);
    expect(may1[0]?.performance_id).toBe(11);
    expect(may1[0]?.phase).toBe("after");
    expect(may1[0]?.payment_terms).toBe("end_of_month");
    expect(may1[0]?.payment_due_date).toBe("2026-04-30");

    // June 30 (79 days after Apr 12, 1 day after Net+60 due date Jun 29): net60Show triggers!
    const jun30 = computePendingPaymentReminders([net60Show], cfg, "2026-06-30");
    expect(jun30).toHaveLength(1);
    expect(jun30[0]?.performance_id).toBe(12);
    expect(jun30[0]?.payment_terms).toBe("net_60");
    expect(jun30[0]?.payment_due_date).toBe("2026-06-29");
  });

  it("supports deferred payment_terms in deterministic Sumit match and defers multi-lesson monthly receipts to AI", async () => {
    const cfg = buildRuntimeConfig();
    const customer = makeCustomer();

    // 1. Single Net+60 performance paid 75 days after event_date (within due date window) auto-matches 1:1
    const net60Show = makePerf({
      id: 50,
      event_kind: "performance",
      product_key: "sing_along",
      event_date: "2026-04-12",
      price_ils: 3500,
      payment_terms: "net_60",
    });
    const showReceipt: IncomingSumitReceipt = {
      doc_id: 7001,
      number: 701,
      date: "2026-06-25",
      customer: "גן שקד",
      customer_phone: "052-1112233",
      total_agorot: 350000,
      doc_type: 2,
      is_credit: false,
      description: "הופעה",
      items: [{ name: "הופעה", quantity: 1, total: 350000 }],
    };
    const showMatch = findDeterministicMatch(showReceipt, [customer], [net60Show]);
    expect(showMatch.matched).toBe(true);
    expect(showMatch.performance?.id).toBe(50);

    // 2. Kindergarten monthly receipt for 4 weekly lessons (4 × ₪250 = ₪1,000) defers to AI + approval
    const weeklyLessons = ["2026-04-06", "2026-04-13", "2026-04-20", "2026-04-27"].map(
      (date, idx) =>
        makePerf({
          id: 100 + idx,
          event_date: date,
          price_ils: 250,
          payment_terms: "end_of_month",
          series_id: 5,
        }),
    );
    const monthlyReceipt: IncomingSumitReceipt = {
      doc_id: 7002,
      number: 702,
      date: "2026-04-30",
      customer: "גן שקד",
      customer_phone: "052-1112233",
      total_agorot: 100000,
      doc_type: 2,
      is_credit: false,
      description: "חוג מוזיקה אפריל",
      items: [{ name: "חוג מוזיקה", quantity: 1, total: 100000 }],
    };
    const monthlyDet = findDeterministicMatch(monthlyReceipt, [customer], weeklyLessons);
    expect(monthlyDet.matched).toBe(false);
    expect(monthlyDet.customer_id).toBe(10);
    expect(monthlyDet.reason).toBe("possible_multi_lesson_or_bundle");

    // 3. GeminiReceiptAiCorrelator includes payment_terms & payment_due_date and returns match_events with all 4 IDs
    let capturedBody = "";
    const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      capturedBody = String(init?.body ?? "");
      return new Response(
        JSON.stringify({
          steps: [
            {
              type: "model_output",
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    action: "match_events",
                    customer_id: 10,
                    performance_ids: [100, 101, 102, 103],
                    bundle_lesson_count: null,
                    confidence: "high",
                    reason: "תשלום חודשי עבור 4 שיעורי אפריל בגן שקד",
                  }),
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const ai = new GeminiReceiptAiCorrelator(
      { apiKey: "test-key", model: "gemini-2.5-flash" },
      fakeFetch,
    );
    const suggestion = await ai.suggest(monthlyReceipt, [customer], weeklyLessons, cfg);
    expect(capturedBody).toContain("end_of_month");
    expect(capturedBody).toContain("2026-04-30");
    expect(suggestion?.action).toBe("match_events");
    expect(suggestion?.performance_ids).toEqual([100, 101, 102, 103]);
  });

  it("validates payment_terms across performance and recurring series Zod schemas", () => {
    expect(
      createPerformanceSchema.parse({
        customer_id: 1,
        event_date: "2026-04-12",
        payment_terms: "net_45",
      }).payment_terms,
    ).toBe("net_45");
    expect(
      createPerformanceSchema.safeParse({
        customer_id: 1,
        event_date: "2026-04-12",
        payment_terms: "net_90",
      }).success,
    ).toBe(false);
    expect(
      updatePerformanceSchema.parse({ payment_terms: "end_of_month" }).payment_terms,
    ).toBe("end_of_month");
    expect(
      createRecurringSeriesSchema.parse({
        customer_id: 1,
        start_date: "2026-04-06",
        payment_terms: "end_of_month",
      }).payment_terms,
    ).toBe("end_of_month");
    expect(
      updateRecurringSeriesFromDateSchema.parse({
        from_date: "2026-04-06",
        payment_terms: "net_30",
      }).payment_terms,
    ).toBe("net_30");
    expect(snoozePaymentReminderSchema.parse({ until: "2026-05-01" }).until).toBe("2026-05-01");
    expect(snoozePaymentReminderSchema.parse({ until: null }).until).toBeNull();
    expect(snoozePaymentReminderSchema.safeParse({ until: "invalid-date" }).success).toBe(false);
    expect(
      updatePerformanceSchema.parse({ payment_reminder_snoozed_until: "2026-06-01" })
        .payment_reminder_snoozed_until,
    ).toBe("2026-06-01");
  });

  it("computes tomorrow, next_week, and next_month snooze wake-up dates across month-end boundaries", () => {
    expect(PAYMENT_REMINDER_SNOOZE_LABELS).toEqual({
      tomorrow: "למחר",
      next_week: "לשבוע הבא",
      next_month: "לחודש הבא",
    });
    expect(computeReminderSnoozeDate("2026-04-30", "tomorrow")).toBe("2026-05-01");
    expect(computeReminderSnoozeDate("2026-12-31", "tomorrow")).toBe("2027-01-01");
    expect(computeReminderSnoozeDate("2026-04-28", "next_week")).toBe("2026-05-05");
    expect(computeReminderSnoozeDate("2026-01-31", "next_month")).toBe("2026-02-28");
    expect(computeReminderSnoozeDate("2024-01-31", "next_month")).toBe("2024-02-29");
    expect(computeReminderSnoozeDate("2026-03-31", "next_month")).toBe("2026-04-30");
    expect(computeReminderSnoozeDate("2026-12-29", "next_month")).toBe("2027-01-29");
  });

  it("hides snoozed unpaid events from Today and payment reminders until the snooze date arrives", () => {
    const cfg = buildRuntimeConfig();
    const snoozedLesson = makePerf({
      id: 71,
      event_date: "2026-04-05",
      payment_terms: "same_day",
      payment_reminder_snoozed_until: "2026-05-10",
    });

    // Before snooze date (May 9): hidden from Today & payment reminders, even though unpaid
    expect(
      isUnpaidOverdueEvent(snoozedLesson, new Date(2026, 4, 9, 12, 0), "2026-05-09"),
    ).toBe(false);
    expect(computePendingPaymentReminders([snoozedLesson], cfg, "2026-05-09")).toHaveLength(0);

    // On exact snooze date (May 10): reappears in both Today & payment reminders!
    expect(
      isUnpaidOverdueEvent(snoozedLesson, new Date(2026, 4, 10, 9, 0), "2026-05-10"),
    ).toBe(true);
    const may10Reminders = computePendingPaymentReminders([snoozedLesson], cfg, "2026-05-10");
    expect(may10Reminders).toHaveLength(1);
    expect(may10Reminders[0]?.performance_id).toBe(71);
    expect(may10Reminders[0]?.phase).toBe("after");

    // Snoozed forward beyond the 60-day post-due window still resurfaces on its wake-up date
    const longSnoozed = makePerf({
      id: 72,
      event_date: "2026-02-01",
      payment_terms: "same_day",
      payment_reminder_snoozed_until: "2026-05-15",
    });
    expect(computePendingPaymentReminders([longSnoozed], cfg, "2026-05-14")).toHaveLength(0);
    expect(computePendingPaymentReminders([longSnoozed], cfg, "2026-05-15")).toHaveLength(1);

    // Day-before reminder snoozed to the event day resurfaces on the event day
    const beforeSnoozedToDay = makePerf({
      id: 73,
      event_date: "2026-05-12",
      payment_terms: "same_day",
      payment_reminder_before_enabled: true,
      payment_reminder_snoozed_until: "2026-05-12",
    });
    expect(computePendingPaymentReminders([beforeSnoozedToDay], cfg, "2026-05-11")).toHaveLength(0);
    const dayOfReminders = computePendingPaymentReminders([beforeSnoozedToDay], cfg, "2026-05-12");
    expect(dayOfReminders).toHaveLength(1);
    expect(dayOfReminders[0]?.phase).toBe("before");
  });
});
