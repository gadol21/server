import { describe, expect, it } from "vitest";
import {
  applyDatePreset,
  filterAndSortCustomers,
  hasAnyFilter,
  matchesPhoneQuery,
  type TableFilters,
} from "../src/client/filters.js";
import type { Customer } from "../src/shared/types.js";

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

  it("filters by status, multi-select product, and combined criteria", () => {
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
});
