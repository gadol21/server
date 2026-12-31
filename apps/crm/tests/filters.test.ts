import { describe, expect, it } from "vitest";
import {
  applyDatePreset,
  filterAndSortCustomers,
  hasAnyFilter,
  matchesPhoneQuery,
  NO_PRODUCT_FILTER,
  type TableFilters,
} from "../src/client/filters.js";
import {
  computeAutoPerformanceStatus,
  getEffectivePerformanceStatus,
  groupUnpaidEndedVocalLessons,
  hasLessonEnded,
  isUnpaidEndedVocalLesson,
} from "../src/client/performanceLabels.js";
import type { AppConfigProductSummary, Customer, Performance } from "../src/shared/types.js";

const EMPTY_FILTERS: TableFilters = {
  name: "",
  phone: "",
  email: "",
  nextContact: "",
  status: "",
  product: "",
};

const STATUS_LABELS: Record<string, string> = {
  active: "לקוח פעיל",
  irrelevant: "לא רלוונטי",
  interested: "מתעניין",
  hot: "לקוח חם",
  new: "חדש",
};

function makeCustomer(overrides: Partial<Customer> & { id: number; full_name: string }): Customer {
  return {
    role: "",
    id_number: "",
    phone: "",
    email: "",
    address: "",
    city: "",
    region: "",
    organization: "",
    status: "new",
    products: [],
    next_contact_date: null,
    notes: "",
    followup_due_at: null,
    followup_sent_at: null,
    created_at: "2026-12-01T10:00:00",
    tags: "",
    source: "",
    ...overrides,
  };
}

const SAMPLE_CUSTOMERS: Customer[] = [
  makeCustomer({
    id: 1,
    full_name: "אגודת בוגרי האוניברסיטה",
    id_number: "514937374",
    phone: "050-412-3456",
    email: "events@openu.org.il",
    address: "דרך האוניברסיטה 1",
    city: "רעננה",
    organization: "אגודת בוגרים",
    status: "hot",
    products: ["sing_along", "band", "duo"],
    next_contact_date: "2026-12-12", // overdue
  }),
  makeCustomer({
    id: 2,
    full_name: "דנה כהן",
    role: "מנהלת תרבות",
    id_number: "034829104",
    phone: "0527654321",
    email: "DANA@Example.co.il",
    address: "הרצל 18",
    city: "ירושלים",
    organization: "מתנ״ס גילה",
    status: "interested",
    products: ["early_childhood"],
    next_contact_date: "2026-12-14", // today
  }),
  makeCustomer({
    id: 3,
    full_name: "בית אקשטיין",
    id_number: "511605719",
    phone: "09-7651122",
    email: "culture@b-e.org.il",
    address: "ויצמן 84",
    city: "כפר סבא",
    status: "active",
    products: ["sing_along", "adult_workshop"],
    next_contact_date: "2026-12-19", // within 7 days
  }),
  makeCustomer({
    id: 4,
    full_name: "אורי דרומי",
    phone: "054-9988776",
    email: "uri@mail.com",
    city: "הרצליה",
    status: "new",
    products: [],
    next_contact_date: "2026-12-28", // > 7 days
  }),
  makeCustomer({
    id: 5,
    full_name: "בית בכפר",
    phone: "053-3322110",
    email: "info@baitbakfar.co.il",
    city: "כפר סבא",
    status: "irrelevant",
    products: ["private_event"],
    next_contact_date: null, // none
    notes: "לקוח ישן",
  }),
];

const TODAY = "2026-12-14";
const WEEK_END = "2026-12-21";

describe("Table filtering and sorting", () => {
  it("detects active filters properly", () => {
    expect(hasAnyFilter(EMPTY_FILTERS)).toBe(false);
    expect(hasAnyFilter({ ...EMPTY_FILTERS, name: "   " })).toBe(false);
    expect(hasAnyFilter({ ...EMPTY_FILTERS, name: "דנה" })).toBe(true);
    expect(hasAnyFilter({ ...EMPTY_FILTERS, nextContact: "today" })).toBe(true);
    expect(hasAnyFilter({ ...EMPTY_FILTERS, status: "hot" })).toBe(true);
    expect(hasAnyFilter({ ...EMPTY_FILTERS, product: "sing_along" })).toBe(true);
  });

  it("matches phone queries with or without dashes and spaces", () => {
    expect(matchesPhoneQuery("050-412-3456", "050412")).toBe(true);
    expect(matchesPhoneQuery("0527654321", "052-765")).toBe(true);
    expect(matchesPhoneQuery("050-412-3456", "412 34")).toBe(true);
    expect(matchesPhoneQuery("050-412-3456", "054")).toBe(false);
  });

  it("filters incrementally as the user types in name, phone, and email inputs", () => {
    const byName = filterAndSortCustomers(
      SAMPLE_CUSTOMERS,
      { ...EMPTY_FILTERS, name: "דנה" },
      { key: "next_contact_date", dir: "asc" },
      STATUS_LABELS,
      TODAY,
      WEEK_END,
    );
    expect(byName.map((c) => c.id)).toEqual([2]);

    // Also searches city, id_number, address, organization, notes
    expect(
      filterAndSortCustomers(
        SAMPLE_CUSTOMERS,
        { ...EMPTY_FILTERS, name: "כפר סבא" },
        { key: "next_contact_date", dir: "asc" },
        STATUS_LABELS,
        TODAY,
        WEEK_END,
      ).map((c) => c.id),
    ).toEqual([3, 5]);

    expect(
      filterAndSortCustomers(
        SAMPLE_CUSTOMERS,
        { ...EMPTY_FILTERS, name: "514937" },
        { key: "next_contact_date", dir: "asc" },
        STATUS_LABELS,
        TODAY,
        WEEK_END,
      ).map((c) => c.id),
    ).toEqual([1]);

    expect(
      filterAndSortCustomers(
        SAMPLE_CUSTOMERS,
        { ...EMPTY_FILTERS, phone: "052-765" },
        { key: "next_contact_date", dir: "asc" },
        STATUS_LABELS,
        TODAY,
        WEEK_END,
      ).map((c) => c.id),
    ).toEqual([2]);

    // Email search is case-insensitive
    expect(
      filterAndSortCustomers(
        SAMPLE_CUSTOMERS,
        { ...EMPTY_FILTERS, email: "dana@example" },
        { key: "next_contact_date", dir: "asc" },
        STATUS_LABELS,
        TODAY,
        WEEK_END,
      ).map((c) => c.id),
    ).toEqual([2]);

    // Unified main search box also matches phone (without dashes) and email for mobile users
    expect(
      filterAndSortCustomers(
        SAMPLE_CUSTOMERS,
        { ...EMPTY_FILTERS, name: "050412" },
        { key: "next_contact_date", dir: "asc" },
        STATUS_LABELS,
        TODAY,
        WEEK_END,
      ).map((c) => c.id),
    ).toEqual([1]);

    expect(
      filterAndSortCustomers(
        SAMPLE_CUSTOMERS,
        { ...EMPTY_FILTERS, name: "uri@mail" },
        { key: "next_contact_date", dir: "asc" },
        STATUS_LABELS,
        TODAY,
        WEEK_END,
      ).map((c) => c.id),
    ).toEqual([4]);

    // Also searches contact role (תפקיד)
    expect(
      filterAndSortCustomers(
        SAMPLE_CUSTOMERS,
        { ...EMPTY_FILTERS, name: "מנהלת תרבות" },
        { key: "next_contact_date", dir: "asc" },
        STATUS_LABELS,
        TODAY,
        WEEK_END,
      ).map((c) => c.id),
    ).toEqual([2]);
  });

  it("filters by next_contact_date presets accurately", () => {
    const run = (nextContact: TableFilters["nextContact"]) =>
      filterAndSortCustomers(
        SAMPLE_CUSTOMERS,
        { ...EMPTY_FILTERS, nextContact },
        { key: "next_contact_date", dir: "asc" },
        STATUS_LABELS,
        TODAY,
        WEEK_END,
      ).map((c) => c.id);

    expect(run("overdue_today")).toEqual([1, 2]);
    expect(run("today")).toEqual([2]);
    expect(run("week")).toEqual([2, 3]);
    expect(run("scheduled")).toEqual([1, 2, 3, 4]);
    expect(run("none")).toEqual([5]);
  });

  it("filters by status, multi-select product, no-product sentinel, and combined criteria", () => {
    expect(hasAnyFilter({ ...EMPTY_FILTERS, product: NO_PRODUCT_FILTER })).toBe(true);

    expect(
      filterAndSortCustomers(
        SAMPLE_CUSTOMERS,
        { ...EMPTY_FILTERS, product: "sing_along" },
        { key: "next_contact_date", dir: "asc" },
        STATUS_LABELS,
        TODAY,
        WEEK_END,
      ).map((c) => c.id),
    ).toEqual([1, 3]);

    expect(
      filterAndSortCustomers(
        SAMPLE_CUSTOMERS,
        { ...EMPTY_FILTERS, product: "sing_along", status: "active" },
        { key: "next_contact_date", dir: "asc" },
        STATUS_LABELS,
        TODAY,
        WEEK_END,
      ).map((c) => c.id),
    ).toEqual([3]);

    expect(
      filterAndSortCustomers(
        SAMPLE_CUSTOMERS,
        { ...EMPTY_FILTERS, product: NO_PRODUCT_FILTER },
        { key: "next_contact_date", dir: "asc" },
        STATUS_LABELS,
        TODAY,
        WEEK_END,
      ).map((c) => c.id),
    ).toEqual([4]);

    expect(
      filterAndSortCustomers(
        SAMPLE_CUSTOMERS,
        { ...EMPTY_FILTERS, product: NO_PRODUCT_FILTER, status: "active" },
        { key: "next_contact_date", dir: "asc" },
        STATUS_LABELS,
        TODAY,
        WEEK_END,
      ).map((c) => c.id),
    ).toEqual([]);
  });

  it("sorts by next_contact_date keeping null dates at the bottom, and sorts by name and status", () => {
    const ascDates = filterAndSortCustomers(
      SAMPLE_CUSTOMERS,
      EMPTY_FILTERS,
      { key: "next_contact_date", dir: "asc" },
      STATUS_LABELS,
      TODAY,
      WEEK_END,
    );
    expect(ascDates.map((c) => c.id)).toEqual([1, 2, 3, 4, 5]);

    const descDates = filterAndSortCustomers(
      SAMPLE_CUSTOMERS,
      EMPTY_FILTERS,
      { key: "next_contact_date", dir: "desc" },
      STATUS_LABELS,
      TODAY,
      WEEK_END,
    );
    expect(descDates.map((c) => c.id)).toEqual([4, 3, 2, 1, 5]);

    const byNameAsc = filterAndSortCustomers(
      SAMPLE_CUSTOMERS,
      EMPTY_FILTERS,
      { key: "full_name", dir: "asc" },
      STATUS_LABELS,
      TODAY,
      WEEK_END,
    );
    expect(byNameAsc[0]!.full_name).toBe("אגודת בוגרי האוניברסיטה");
    expect(byNameAsc[byNameAsc.length - 1]!.full_name).toBe("דנה כהן");
  });

  it("computes calendar-accurate date presets including +3m, +6m, +1y, and month-end clamping", () => {
    const base = new Date(2026, 11, 14); // 2026-12-14
    expect(applyDatePreset("0d", base)).toBe("2026-12-14");
    expect(applyDatePreset("3d", base)).toBe("2026-12-17");
    expect(applyDatePreset("7d", base)).toBe("2026-12-21");
    expect(applyDatePreset("1m", base)).toBe("2027-01-14");
    expect(applyDatePreset("3m", base)).toBe("2027-03-14");
    expect(applyDatePreset("6m", base)).toBe("2027-06-14");
    expect(applyDatePreset("1y", base)).toBe("2027-12-14");
    expect(applyDatePreset("clear", base)).toBe("");

    // Clamps month-end and leap-day dates cleanly
    expect(applyDatePreset("1m", new Date(2026, 0, 31))).toBe("2026-02-28");
    expect(applyDatePreset("3m", new Date(2026, 0, 31))).toBe("2026-04-30");
    expect(applyDatePreset("1y", new Date(2028, 1, 29))).toBe("2029-02-28");
  });

  it("sorts by effective urgency date override when provided for Today view", () => {
    const urgencyDates = new Map<number, string>([
      [4, "2026-12-10"], // unpaid vocal lesson older than customer 1's 2026-12-12 follow-up
      [1, "2026-12-12"],
      [2, "2026-12-14"],
    ]);
    const sorted = filterAndSortCustomers(
      [SAMPLE_CUSTOMERS[0]!, SAMPLE_CUSTOMERS[1]!, SAMPLE_CUSTOMERS[3]!],
      EMPTY_FILTERS,
      { key: "next_contact_date", dir: "asc" },
      STATUS_LABELS,
      TODAY,
      WEEK_END,
      urgencyDates,
    );
    expect(sorted.map((c) => c.id)).toEqual([4, 1, 2]);
  });
});

describe("Unpaid ended vocal lessons detection", () => {
  const PRODUCTS: Record<string, AppConfigProductSummary> = {
    vocal_lesson: { title: "שיעור פיתוח קול", kind: "lesson" },
    sing_along: { title: "שירה בציבור", kind: "performance" },
  };

  function makeLesson(overrides: Partial<Performance> & { id: number; customer_id: number }): Performance {
    return {
      customer_name: "נועה שיר",
      customer_organization: "",
      customer_phone: "052-1234567",
      product_key: "vocal_lesson",
      event_kind: "lesson",
      event_date: "2026-12-26",
      event_time: "10:00",
      duration_minutes: 45,
      location: "סטודיו",
      price_ils: 200,
      status: "scheduled",
      notes: "",
      google_event_id: null,
      google_synced_at: null,
      reminder_sent_at: null,
      thank_you_sent_at: null,
      skip_automations: false,
      payment_status: "unpaid",
      payment_source: "none",
      payment_reminders_enabled: true,
      created_at: "2026-12-01T10:00:00",
      updated_at: null,
      ...overrides,
    };
  }

  it("detects lesson end accurately from lesson end time today, prior days, and explicit completion", () => {
    const now1044 = new Date(2026, 11, 26, 10, 44);
    const now1045 = new Date(2026, 11, 26, 10, 45);
    const now2359 = new Date(2026, 11, 26, 23, 59);

    const today1000 = makeLesson({ id: 1, customer_id: 1, event_date: "2026-12-26", event_time: "10:00", duration_minutes: 45 });
    expect(hasLessonEnded(today1000, now1044)).toBe(false);
    expect(hasLessonEnded(today1000, now1045)).toBe(true);

    // Late-night lesson crossing midnight stays false at 23:59 on the same day
    const lateLesson = makeLesson({ id: 2, customer_id: 1, event_date: "2026-12-26", event_time: "23:30", duration_minutes: 45 });
    expect(hasLessonEnded(lateLesson, now2359)).toBe(false);

    // Today's lesson without time waits for next day unless manually marked completed
    const noTimeScheduled = makeLesson({ id: 3, customer_id: 1, event_date: "2026-12-26", event_time: null, status: "scheduled" });
    const noTimeCompleted = makeLesson({ id: 4, customer_id: 1, event_date: "2026-12-26", event_time: null, status: "completed" });
    expect(hasLessonEnded(noTimeScheduled, now1045)).toBe(false);
    expect(hasLessonEnded(noTimeCompleted, now1044)).toBe(true);

    // Prior day is always ended even if still scheduled & without time
    const yesterday = makeLesson({ id: 5, customer_id: 1, event_date: "2026-12-25", event_time: null, status: "scheduled" });
    expect(hasLessonEnded(yesterday, now1044)).toBe(true);

    // Future day never ended
    const tomorrow = makeLesson({ id: 6, customer_id: 1, event_date: "2026-12-27", event_time: "08:00" });
    expect(hasLessonEnded(tomorrow, now2359)).toBe(false);
  });

  it("includes only unpaid non-canceled vocal lessons regardless of reminder flags and sorts oldest-first per student", () => {
    const now = new Date(2026, 11, 26, 15, 0);
    const items: Performance[] = [
      // Past unpaid vocal lesson with reminders disabled & dismissed -> STILL included until paid
      makeLesson({
        id: 11,
        customer_id: 10,
        event_date: "2026-12-24",
        event_time: "17:00",
        payment_reminders_enabled: false,
        payment_reminder_dismissed_at: "2026-12-25T10:00:00",
        payment_reminder_after_sent_at: "2026-12-25T11:00:00",
        skip_automations: true,
      }),
      // Earlier unpaid vocal lesson for same student -> should sort before id 11
      makeLesson({
        id: 10,
        customer_id: 10,
        event_date: "2026-12-17",
        event_time: "17:00",
      }),
      // Paid vocal lesson -> excluded
      makeLesson({
        id: 12,
        customer_id: 11,
        event_date: "2026-12-20",
        payment_status: "paid",
        payment_source: "sumit",
      }),
      // Waived vocal lesson -> excluded
      makeLesson({
        id: 13,
        customer_id: 12,
        event_date: "2026-12-20",
        payment_status: "waived",
      }),
      // Canceled vocal lesson -> excluded
      makeLesson({
        id: 14,
        customer_id: 13,
        event_date: "2026-12-20",
        status: "canceled",
      }),
      // Unpaid past regular performance (not vocal coaching) -> excluded
      makeLesson({
        id: 15,
        customer_id: 14,
        event_kind: "performance",
        product_key: "sing_along",
        event_date: "2026-12-20",
      }),
      // Today's lesson already ended at 14:45 -> included
      makeLesson({
        id: 16,
        customer_id: 15,
        event_date: "2026-12-26",
        event_time: "14:00",
        duration_minutes: 45,
      }),
      // Today's lesson still in progress (ends at 15:45) -> excluded
      makeLesson({
        id: 17,
        customer_id: 16,
        event_date: "2026-12-26",
        event_time: "15:00",
        duration_minutes: 45,
      }),
    ];

    expect(isUnpaidEndedVocalLesson(items[5]!, PRODUCTS, now)).toBe(false);
    const grouped = groupUnpaidEndedVocalLessons(items, PRODUCTS, now);
    expect(Array.from(grouped.keys()).sort((a, b) => a - b)).toEqual([10, 15]);
    expect(grouped.get(10)?.map((p) => p.id)).toEqual([10, 11]);
    expect(grouped.get(15)?.map((p) => p.id)).toEqual([16]);
  });

  it("resolves effective and automatic status for lessons and performances based on end time", () => {
    const now1045 = new Date(2026, 11, 26, 10, 45);
    const now1044 = new Date(2026, 11, 26, 10, 44);

    const endedLesson = makeLesson({
      id: 1,
      customer_id: 1,
      event_date: "2026-12-26",
      event_time: "10:00",
      duration_minutes: 45,
      status: "scheduled",
    });
    expect(getEffectivePerformanceStatus(endedLesson, now1044)).toBe("scheduled");
    expect(getEffectivePerformanceStatus(endedLesson, now1045)).toBe("completed");

    const canceledPast = makeLesson({
      id: 2,
      customer_id: 1,
      event_date: "2026-12-20",
      event_time: "10:00",
      status: "canceled",
    });
    expect(getEffectivePerformanceStatus(canceledPast, now1045)).toBe("canceled");

    expect(
      computeAutoPerformanceStatus(
        { event_date: "2026-12-26", event_time: "10:00", duration_minutes: 60, event_kind: "performance" },
        now1045,
      ),
    ).toBe("scheduled");
    expect(
      computeAutoPerformanceStatus(
        { event_date: "2026-12-26", event_time: "09:45", duration_minutes: 60, event_kind: "performance" },
        now1045,
      ),
    ).toBe("completed");
  });
});
