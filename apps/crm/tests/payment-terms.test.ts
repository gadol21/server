import { describe, expect, it } from "vitest";
import {
  groupUnpaidOverdueEvents,
  isUnpaidOverdueEvent,
} from "../src/client/performanceLabels.js";
import {
  computePaymentDueDate,
  computePerformanceDueDate,
  computeReminderSnoozeDate,
  deriveAggregatePaymentFromInstallments,
  doInstallmentsMatchPrice,
  getInstallmentSummary,
  isDeferredPaymentTerms,
  normalizePaymentTerms,
  PAYMENT_REMINDER_SNOOZE_LABELS,
  PAYMENT_TERMS_LABELS,
} from "../src/shared/paymentTerms.js";
import {
  sliceReceiptEventsForDisplay,
  sortEventsForReceiptMatching,
} from "../src/shared/pendingReceipts.js";
import type { Customer, PaymentInstallment, Performance, RuntimeConfig } from "../src/shared/types.js";
import { DEFAULT_PRODUCTS, DEFAULT_SETTINGS, DEFAULT_STATUSES } from "../src/server/defaults.js";
import { computePendingPaymentReminders } from "../src/server/messaging.js";
import {
  createPerformanceSchema,
  createRecurringSeriesSchema,
  productSchema,
  snoozePaymentReminderSchema,
  suggestManualReceiptSchema,
  updatePerformanceSchema,
  updateRecurringSeriesFromDateSchema,
} from "../src/server/schemas.js";
import { CrmService, type CrmStorePort } from "../src/server/service.js";
import {
  findDeterministicMatch,
  findDeterministicReceiptSuggestion,
  GeminiReceiptAiCorrelator,
  type IncomingSumitReceipt,
  type ReceiptAiCorrelator,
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
  it("computes due dates accurately for same_day, end_of_month, net_15, net_30, net_45, and net_60", () => {
    expect(computePaymentDueDate("2026-04-12", "same_day")).toBe("2026-04-12");
    expect(computePaymentDueDate("2026-04-12", "end_of_month")).toBe("2026-04-30");
    expect(computePaymentDueDate("2026-04-12", "net_15")).toBe("2026-05-15");
    expect(computePaymentDueDate("2026-04-12", "net_30")).toBe("2026-05-30");
    expect(computePaymentDueDate("2026-04-12", "net_45")).toBe("2026-06-14");
    expect(computePaymentDueDate("2026-04-12", "net_60")).toBe("2026-06-29");

    // Leap year February & year rollover
    expect(computePaymentDueDate("2024-02-05", "end_of_month")).toBe("2024-02-29");
    expect(computePaymentDueDate("2024-02-05", "net_15")).toBe("2024-03-15");
    expect(computePaymentDueDate("2026-02-05", "end_of_month")).toBe("2026-02-28");
    expect(computePaymentDueDate("2026-02-05", "net_15")).toBe("2026-03-15");
    expect(computePaymentDueDate("2026-12-10", "end_of_month")).toBe("2026-12-31");
    expect(computePaymentDueDate("2026-12-10", "net_15")).toBe("2027-01-15");
    expect(computePaymentDueDate("2026-12-10", "net_30")).toBe("2027-01-30");
    expect(computePaymentDueDate("2026-12-10", "net_60")).toBe("2027-03-01");

    expect(normalizePaymentTerms("invalid")).toBe("same_day");
    expect(normalizePaymentTerms("net_15")).toBe("net_15");
    expect(isDeferredPaymentTerms("same_day")).toBe(false);
    expect(isDeferredPaymentTerms("net_15")).toBe(true);
    expect(isDeferredPaymentTerms("net_45")).toBe(true);
    expect(PAYMENT_TERMS_LABELS.net_15).toBe("שוטף + 15");
    expect(PAYMENT_TERMS_LABELS.net_45).toBe("שוטף + 45");

    // Schemas accept net_15
    expect(
      createPerformanceSchema.parse({
        customer_id: 1,
        event_date: "2026-03-10",
        payment_terms: "net_15",
      }).payment_terms,
    ).toBe("net_15");
    expect(updatePerformanceSchema.parse({ payment_terms: "net_15" }).payment_terms).toBe("net_15");
    expect(
      createRecurringSeriesSchema.parse({
        customer_id: 1,
        start_date: "2026-03-10",
        payment_terms: "net_15",
      }).payment_terms,
    ).toBe("net_15");
    expect(
      updateRecurringSeriesFromDateSchema.parse({
        from_date: "2026-03-10",
        payment_terms: "net_15",
      }).payment_terms,
    ).toBe("net_15");
    expect(
      productSchema.parse({
        key: "vocal_lesson",
        title: "שיעור",
        email_subject: "שיעור פיתוח קול",
        email_body: "פרטים נוספים",
        default_payment_terms: "net_15",
      }).default_payment_terms,
    ).toBe("net_15");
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
    const marchLessonNet15 = makePerf({
      id: 4,
      event_kind: "lesson",
      event_date: "2026-03-10",
      payment_terms: "net_15",
    });

    // March net_15 lesson is due April 15 -> NOT overdue on Apr 15, overdue on Apr 16
    expect(isUnpaidOverdueEvent(marchLessonNet15, new Date(2026, 3, 15, 19, 0), "2026-04-15")).toBe(
      false,
    );
    expect(isUnpaidOverdueEvent(marchLessonNet15, new Date(2026, 3, 16, 9, 0), "2026-04-16")).toBe(
      true,
    );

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

    // Paid / canceled never alert even past due date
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

  it("sorts receipt matching events chronologically (passed first) and never hides passed events behind future occurrences", () => {
    const pastDates = [
      "2026-12-03",
      "2026-12-08",
      "2026-12-10",
      "2026-12-15",
      "2026-12-17",
      "2026-12-22",
      "2026-12-24",
      "2026-12-29",
    ];
    const futureDates = Array.from({ length: 30 }, (_, idx) => {
      const dt = new Date(Date.UTC(2027, 0, 5 + idx * 3));
      const y = dt.getUTCFullYear();
      const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
      const d = String(dt.getUTCDate()).padStart(2, "0");
      return `${y}-${m}-${d}`;
    });
    // Shuffle input order (future mixed with past)
    const unsorted = [
      ...futureDates.slice(0, 15).map((d, i) => makePerf({ id: 200 + i, event_date: d })),
      ...pastDates.slice().reverse().map((d, i) => makePerf({ id: 100 + i, event_date: d })),
      ...futureDates.slice(15).map((d, i) => makePerf({ id: 300 + i, event_date: d })),
    ];

    const sorted = sortEventsForReceiptMatching(unsorted);
    expect(sorted.slice(0, pastDates.length).map((e) => e.event_date)).toEqual(pastDates);
    expect(sorted.slice(pastDates.length).map((e) => e.event_date)).toEqual(futureDates);

    // Pinned IDs stay at top in chronological order
    const pinnedSorted = sortEventsForReceiptMatching(unsorted, { pinnedIds: new Set([205, 102]) });
    expect(pinnedSorted.slice(0, 2).map((e) => e.id)).toEqual([102, 205]);

    // Display slicing never cuts off passed events even when there are >30 total events
    const sliced = sliceReceiptEventsForDisplay(sorted, {
      referenceDateIso: "2026-12-31",
      showAll: false,
      minVisible: 25,
      minFutureBuffer: 5,
    });
    expect(sliced.pastCount).toBe(pastDates.length);
    expect(sliced.visible.slice(0, pastDates.length).map((e) => e.event_date)).toEqual(pastDates);
    expect(sliced.hiddenCount).toBe(unsorted.length - 25);

    const expanded = sliceReceiptEventsForDisplay(sorted, {
      referenceDateIso: "2026-12-31",
      showAll: true,
      minVisible: 25,
      minFutureBuffer: 5,
    });
    expect(expanded.visible).toHaveLength(unsorted.length);
    expect(expanded.hiddenCount).toBe(0);
  });

  it("suggests multi-lesson monthly settlements deterministically and validates suggestManualReceiptSchema", () => {
    const customer = makeCustomer({ id: 10, full_name: "אילן בלום" });
    const decLessons = [
      "2026-12-03",
      "2026-12-08",
      "2026-12-10",
      "2026-12-15",
      "2026-12-17",
      "2026-12-22",
      "2026-12-24",
      "2026-12-29",
    ].map((date, idx) =>
      makePerf({
        id: 400 + idx,
        customer_id: 10,
        customer_name: "אילן בלום",
        event_date: date,
        price_ils: 200,
        payment_terms: "end_of_month",
      }),
    );
    const futureLessons = ["2027-01-05", "2027-01-07", "2027-01-12"].map((date, idx) =>
      makePerf({
        id: 500 + idx,
        customer_id: 10,
        customer_name: "אילן בלום",
        event_date: date,
        price_ils: 200,
        payment_terms: "end_of_month",
      }),
    );

    const allEvents = [...futureLessons, ...decLessons];

    // 1. All 8 passed lessons sum to ₪1,600 -> high-confidence match excluding future lessons
    const fullMonth = findDeterministicReceiptSuggestion(
      {
        doc_id: 0,
        date: "2026-12-31",
        customer: "אילן בלום",
        total_agorot: 160000,
        doc_type: 2,
        is_credit: false,
        description: "",
        items: [],
      },
      [customer],
      allEvents,
      { explicitCustomerId: 10 },
    );
    expect(fullMonth?.action).toBe("match_events");
    expect(fullMonth?.confidence).toBe("high");
    expect(fullMonth?.performance_ids).toEqual(decLessons.map((e) => e.id));

    // 1b. Receipt dated Dec 26 (before Dec 29 lesson happens) for full December total (₪1,600) still matches all 8 December lessons
    const earlyMonthEnd = findDeterministicReceiptSuggestion(
      {
        doc_id: 0,
        date: "2026-12-26",
        customer: "אילן בלום",
        total_agorot: 160000,
        doc_type: 2,
        is_credit: false,
        description: "",
        items: [],
      },
      [customer],
      allEvents,
      { explicitCustomerId: 10 },
    );
    expect(earlyMonthEnd?.action).toBe("match_events");
    expect(earlyMonthEnd?.confidence).toBe("high");
    expect(earlyMonthEnd?.performance_ids).toEqual(decLessons.map((e) => e.id));

    // 2. Partial payment (₪600) falls back to chronological oldest 3 FIFO lessons at medium confidence
    const fifoPartial = findDeterministicReceiptSuggestion(
      {
        doc_id: 0,
        date: "2026-12-31",
        customer: "אילן בלום",
        total_agorot: 60000,
        doc_type: 2,
        is_credit: false,
        description: "",
        items: [],
      },
      [customer],
      allEvents,
      { explicitCustomerId: 10 },
    );
    expect(fifoPartial?.action).toBe("match_events");
    expect(fifoPartial?.confidence).toBe("medium");
    expect(fifoPartial?.performance_ids).toEqual([400, 401, 402]);

    // 3. Bundle description defers to AI instead of matching past lessons deterministically
    const bundleText = findDeterministicReceiptSuggestion(
      {
        doc_id: 0,
        date: "2026-12-31",
        customer: "אילן בלום",
        total_agorot: 160000,
        doc_type: 2,
        is_credit: false,
        description: "כרטיסייה 8 שיעורים",
        items: [{ name: "כרטיסייה 8 שיעורים", quantity: 1, total: 1600 }],
      },
      [customer],
      allEvents,
      { explicitCustomerId: 10 },
    );
    expect(bundleText).toBeNull();

    // 4. Schema validation
    const parsed = suggestManualReceiptSchema.parse({
      doc_date: "2026-12-31",
      amount_ils: "1600",
      customer_id: 10,
      description: "חוג גנים דצמבר",
    });
    expect(parsed.amount_ils).toBe(1600);
    expect(parsed.customer_id).toBe(10);
    expect(parsed.payment_method).toBe("cash");
    expect(
      suggestManualReceiptSchema.safeParse({
        doc_date: "2026-12-31",
        amount_ils: 0,
      }).success,
    ).toBe(false);
  });

  it("orchestrates deterministic matching and Gemini AI fallback in CrmService.suggestManualReceiptMatch", async () => {
    const cfg = buildRuntimeConfig();
    const customer = makeCustomer({ id: 10, full_name: "אילן בלום" });
    const otherCustomer = makeCustomer({ id: 11, full_name: "תלמיד אחר" });
    const decLessons = ["2026-12-03", "2026-12-10", "2026-12-17", "2026-12-24"].map(
      (date, idx) =>
        makePerf({
          id: 700 + idx,
          customer_id: 10,
          customer_name: "אילן בלום",
          event_date: date,
          price_ils: 200,
          payment_terms: "end_of_month",
        }),
    );
    const otherEvent = makePerf({
      id: 799,
      customer_id: 11,
      customer_name: "תלמיד אחר",
      event_date: "2026-12-29",
      price_ils: 750,
    });

    let aiCalls = 0;
    let lastAiCustomerIds: number[] = [];
    let aiShouldError = false;
    const fakeAi: ReceiptAiCorrelator = {
      async suggest() {
        return null;
      },
      async suggestWithDiagnostics(_receipt, customers, openEvents) {
        aiCalls += 1;
        lastAiCustomerIds = customers.map((c) => c.id);
        if (aiShouldError) {
          return { suggestion: null, error: "Gemini timeout" };
        }
        return {
          suggestion: {
            action: "match_events",
            customer_id: customers[0]?.id ?? null,
            performance_ids: openEvents.slice(0, 4).map((e) => e.id),
            bundle_lesson_count: null,
            confidence: "high",
            reason: "הנחה חודשית על 4 שיעורי דצמבר",
          },
          error: null,
        };
      },
    };

    const stubStore = {
      tz: "Asia/Jerusalem",
      async loadRuntimeConfig() {
        return cfg;
      },
      async listCustomers() {
        return [customer, otherCustomer];
      },
      async listPerformances() {
        return [...decLessons, otherEvent];
      },
    } as unknown as CrmStorePort;

    const service = new CrmService({
      store: stubStore,
      smtp: {
        host: "",
        port: 587,
        security: "starttls",
        user: "",
        password: "",
        from_email: "",
        reply_to: "",
      },
      scheduler: { async runNow() {} },
      aiCorrelator: fakeAi,
    });

    // 1. Exact sum (4 × ₪200 = ₪800) resolves deterministically without invoking AI
    const detRes = await service.suggestManualReceiptMatch({
      doc_date: "2026-12-31",
      amount_ils: 800,
      customer_id: 10,
      payment_method: "cash",
    });
    expect(detRes.source).toBe("deterministic");
    expect(detRes.suggestion?.performance_ids).toEqual([700, 701, 702, 703]);
    expect(aiCalls).toBe(0);

    // 2. Discounted monthly flat rate (₪750 != ₪800) invokes AI scoped strictly to selected customer 10
    const aiRes = await service.suggestManualReceiptMatch({
      doc_date: "2026-12-31",
      amount_ils: 750,
      customer_id: 10,
      description: "חוג גנים דצמבר",
      payment_method: "bank_transfer",
    });
    expect(aiCalls).toBe(1);
    expect(lastAiCustomerIds).toEqual([10]);
    expect(aiRes.source).toBe("ai");
    expect(aiRes.suggestion?.performance_ids).toEqual([700, 701, 702, 703]);
    expect(aiRes.suggestion?.reason).toContain("4 שיעורי דצמבר");

    // 3. When AI fails on a partial payment (₪400 = oldest 2 FIFO lessons), falls back to deterministic FIFO with warning
    aiShouldError = true;
    const fallbackRes = await service.suggestManualReceiptMatch({
      doc_date: "2026-12-31",
      amount_ils: 400,
      customer_id: 10,
      payment_method: "cash",
    });
    expect(fallbackRes.source).toBe("deterministic");
    expect(fallbackRes.suggestion?.performance_ids).toEqual([700, 701]);
    expect(fallbackRes.warning).toBe("Gemini timeout");
  });

  it("supports specific_date payment terms for due dates, overdue gating, reminders, and Sumit matching", () => {
    const cfg = buildRuntimeConfig();
    expect(PAYMENT_TERMS_LABELS.specific_date).toBe("תשלום בתאריך");
    expect(isDeferredPaymentTerms("specific_date")).toBe(true);
    expect(computePaymentDueDate("2026-06-15", "specific_date", "2026-06-01")).toBe("2026-06-01");

    const advanceEvent = makePerf({
      id: 801,
      customer_id: 1,
      event_date: "2026-06-15",
      price_ils: 1800,
      payment_terms: "specific_date",
      payment_due_date: "2026-06-01",
      payment_reminder_before_enabled: true,
      payment_reminder_after_enabled: true,
    });

    // On the due date itself (June 1): NOT overdue yet and NO reminder yet (strictly after due date)
    expect(
      isUnpaidOverdueEvent(advanceEvent, new Date(2026, 5, 1, 20, 0), "2026-06-01"),
    ).toBe(false);
    expect(computePendingPaymentReminders([advanceEvent], cfg, "2026-06-01")).toHaveLength(0);

    // Next day (June 2): overdue and emits an "after" reminder even though event is June 15
    expect(
      isUnpaidOverdueEvent(advanceEvent, new Date(2026, 5, 2, 9, 0), "2026-06-02"),
    ).toBe(true);
    const reminders = computePendingPaymentReminders([advanceEvent], cfg, "2026-06-02");
    expect(reminders).toHaveLength(1);
    expect(reminders[0]?.phase).toBe("after");
    expect(reminders[0]?.payment_due_date).toBe("2026-06-01");
    expect(reminders[0]?.price_ils).toBe(1800);

    // Deterministic Sumit match accepts receipt on the advance due date
    const customer = makeCustomer({ id: 1, full_name: "גן שקד" });
    const receipt: IncomingSumitReceipt = {
      doc_id: 9001,
      date: "2026-06-01",
      customer: "גן שקד",
      total_agorot: 180000,
      doc_type: 2,
      is_credit: false,
      description: "מופע",
      items: [],
    };
    const match = findDeterministicMatch(receipt, [customer], [advanceEvent]);
    expect(match.matched).toBe(true);
    expect(match.performance?.id).toBe(801);
  });

  it("supports split installments for due dates, partial payment aggregation, overdue detection, reminders, and Sumit deferral", () => {
    const cfg = buildRuntimeConfig();
    expect(PAYMENT_TERMS_LABELS.installments).toBe("תשלום בתאריכים (מפוצל)");
    expect(isDeferredPaymentTerms("installments")).toBe(true);

    const makeInst = (overrides: Partial<PaymentInstallment>): PaymentInstallment => ({
      id: 1,
      performance_id: 901,
      due_date: "2026-05-01",
      amount_ils: 500,
      label: "",
      payment_status: "unpaid",
      payment_source: "none",
      paid_at: null,
      sumit_doc_id: null,
      sumit_doc_number: null,
      reminder_after_sent_at: null,
      reminder_dismissed_at: null,
      reminder_snoozed_until: null,
      ...overrides,
    });

    const inst1 = makeInst({ id: 11, due_date: "2026-05-01", amount_ils: 500, label: "מקדמה" });
    const inst2 = makeInst({ id: 12, due_date: "2026-05-25", amount_ils: 1500, label: "יתרה" });
    const splitEvent = makePerf({
      id: 901,
      customer_id: 1,
      event_date: "2026-05-20",
      price_ils: 2000,
      payment_terms: "installments",
      payment_installments: [inst1, inst2],
      payment_reminder_after_enabled: true,
    });

    expect(computePerformanceDueDate(splitEvent)).toBe("2026-05-01");
    expect(doInstallmentsMatchPrice(2000, [inst1, inst2])).toBe(true);
    expect(doInstallmentsMatchPrice(1999, [inst1, inst2])).toBe(false);

    // On May 1: not overdue yet
    expect(isUnpaidOverdueEvent(splitEvent, new Date(2026, 4, 1, 18, 0), "2026-05-01")).toBe(false);
    expect(computePendingPaymentReminders([splitEvent], cfg, "2026-05-01")).toHaveLength(0);

    // On May 2: only installment #1 (₪500) is overdue and emits a reminder with its own amount
    expect(isUnpaidOverdueEvent(splitEvent, new Date(2026, 4, 2, 10, 0), "2026-05-02")).toBe(true);
    const may2Reminders = computePendingPaymentReminders([splitEvent], cfg, "2026-05-02");
    expect(may2Reminders).toHaveLength(1);
    expect(may2Reminders[0]?.installment_id).toBe(11);
    expect(may2Reminders[0]?.installment_index).toBe(1);
    expect(may2Reminders[0]?.installment_count).toBe(2);
    expect(may2Reminders[0]?.installment_label).toBe("מקדמה");
    expect(may2Reminders[0]?.price_ils).toBe(500);
    expect(may2Reminders[0]?.payment_due_date).toBe("2026-05-01");

    // Once installment #1 is marked paid, event is partially_paid (paid_amount_ils=500) and NOT overdue until May 26
    const paidInst1 = makeInst({
      ...inst1,
      payment_status: "paid",
      payment_source: "manual",
      paid_at: "2026-05-02",
    });
    const partialAgg = deriveAggregatePaymentFromInstallments([paidInst1, inst2]);
    expect(partialAgg.payment_status).toBe("partially_paid");
    expect(partialAgg.paid_amount_ils).toBe(500);

    const partialEvent: Performance = {
      ...splitEvent,
      payment_status: "partially_paid",
      paid_amount_ils: 500,
      payment_installments: [paidInst1, inst2],
    };
    const summaryMay10 = getInstallmentSummary(partialEvent, "2026-05-10");
    expect(summaryMay10.isPartiallyPaid).toBe(true);
    expect(summaryMay10.paidCount).toBe(1);
    expect(summaryMay10.paidAmountIls).toBe(500);
    expect(summaryMay10.unpaidAmountIls).toBe(1500);
    expect(summaryMay10.overdueCount).toBe(0);
    expect(computePerformanceDueDate(partialEvent)).toBe("2026-05-25");
    expect(isUnpaidOverdueEvent(partialEvent, new Date(2026, 4, 25, 20, 0), "2026-05-25")).toBe(false);

    // On May 26: installment #2 (₪1,500) becomes overdue and emits its own reminder
    expect(isUnpaidOverdueEvent(partialEvent, new Date(2026, 4, 26, 9, 0), "2026-05-26")).toBe(true);
    const may26Reminders = computePendingPaymentReminders([partialEvent], cfg, "2026-05-26");
    expect(may26Reminders).toHaveLength(1);
    expect(may26Reminders[0]?.installment_id).toBe(12);
    expect(may26Reminders[0]?.installment_index).toBe(2);
    expect(may26Reminders[0]?.price_ils).toBe(1500);

    // Snoozing installment #2 hides its overdue status and reminder until the snooze date
    const snoozedEvent: Performance = {
      ...splitEvent,
      payment_status: "partially_paid",
      paid_amount_ils: 500,
      payment_installments: [paidInst1, { ...inst2, reminder_snoozed_until: "2026-05-30" }],
    };
    expect(isUnpaidOverdueEvent(snoozedEvent, new Date(2026, 4, 26, 9, 0), "2026-05-26")).toBe(false);
    expect(computePendingPaymentReminders([snoozedEvent], cfg, "2026-05-26")).toHaveLength(0);

    // When both installments are paid, aggregate transitions to paid with latest paid_at
    const paidInst2 = makeInst({
      ...inst2,
      payment_status: "paid",
      payment_source: "manual_cash",
      paid_at: "2026-05-27",
    });
    const settledAgg = deriveAggregatePaymentFromInstallments([paidInst1, paidInst2]);
    expect(settledAgg.payment_status).toBe("paid");
    expect(settledAgg.paid_amount_ils).toBe(2000);
    expect(settledAgg.paid_at).toBe("2026-05-27");

    // Deterministic Sumit matcher trivially auto-matches an unambiguous pre-split installment
    const customer = makeCustomer({ id: 1, full_name: "גן שקד" });
    const detInst1 = findDeterministicMatch(
      {
        doc_id: 9001,
        date: "2026-05-01",
        customer: "גן שקד",
        total_agorot: 50000,
        doc_type: 2,
        is_credit: false,
        description: "מקדמה מופע",
        items: [],
      },
      [customer],
      [splitEvent],
    );
    expect(detInst1.matched).toBe(true);
    expect(detInst1.performance?.id).toBe(splitEvent.id);
    expect(detInst1.installment_id).toBe(11);

    // Full-sum receipt covering all open installments auto-matches the entire event
    const detFull = findDeterministicMatch(
      {
        doc_id: 9002,
        date: "2026-05-01",
        customer: "גן שקד",
        total_agorot: 200000,
        doc_type: 2,
        is_credit: false,
        description: "מופע",
        items: [],
      },
      [customer],
      [splitEvent],
    );
    expect(detFull.matched).toBe(true);
    expect(detFull.performance?.id).toBe(splitEvent.id);
    expect(detFull.installment_id ?? null).toBeNull();

    // Non-matching partial amount still defers to manual review
    const detMismatch = findDeterministicMatch(
      {
        doc_id: 9003,
        date: "2026-05-01",
        customer: "גן שקד",
        total_agorot: 75000,
        doc_type: 2,
        is_credit: false,
        description: "תשלום חלקי לא תואם",
        items: [],
      },
      [customer],
      [splitEvent],
    );
    expect(detMismatch.matched).toBe(false);
  });

  it("enforces strict Zod validation for specific_date, installments sum === price_ils, and relative-only product/series defaults", () => {
    // specific_date requires payment_due_date
    expect(
      createPerformanceSchema.safeParse({
        customer_id: 1,
        event_date: "2026-06-15",
        payment_terms: "specific_date",
      }).success,
    ).toBe(false);
    expect(
      createPerformanceSchema.parse({
        customer_id: 1,
        event_date: "2026-06-15",
        payment_terms: "specific_date",
        payment_due_date: "2026-06-20",
      }).payment_due_date,
    ).toBe("2026-06-20");

    // installments requires >= 2 items summing strictly to price_ils
    expect(
      createPerformanceSchema.safeParse({
        customer_id: 1,
        event_date: "2026-06-15",
        price_ils: 2000,
        payment_terms: "installments",
        payment_installments: [{ due_date: "2026-06-01", amount_ils: 2000 }],
      }).success,
    ).toBe(false);
    expect(
      createPerformanceSchema.safeParse({
        customer_id: 1,
        event_date: "2026-06-15",
        price_ils: 2000,
        payment_terms: "installments",
        payment_installments: [
          { due_date: "2026-06-01", amount_ils: 500 },
          { due_date: "2026-06-20", amount_ils: 1200 },
        ],
      }).success,
    ).toBe(false);
    const validSplit = createPerformanceSchema.parse({
      customer_id: 1,
      event_date: "2026-06-15",
      price_ils: 2000,
      payment_terms: "installments",
      payment_installments: [
        { due_date: "2026-06-01", amount_ils: 500, label: "מקדמה" },
        { due_date: "2026-06-20", amount_ils: 1500, label: "יתרה" },
      ],
    });
    expect(validSplit.payment_installments).toHaveLength(2);

    // Recurring series and product defaults reject fixed-date terms
    expect(
      createRecurringSeriesSchema.safeParse({
        customer_id: 1,
        start_date: "2026-06-01",
        payment_terms: "specific_date",
      }).success,
    ).toBe(false);
    expect(
      updateRecurringSeriesFromDateSchema.safeParse({
        from_date: "2026-06-01",
        payment_terms: "installments",
      }).success,
    ).toBe(false);
    expect(
      productSchema.safeParse({
        title: "מופע",
        email_subject: "הצעה",
        email_body: "תוכן",
        default_payment_terms: "installments",
      }).success,
    ).toBe(false);
  });
});
