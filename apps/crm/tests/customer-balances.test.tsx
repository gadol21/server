// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildBalanceRequestMessage,
  computeMonthlyCustomerBalances,
  filterCustomerBalanceRows,
  resolveBalancePaymentLink,
} from "../src/client/customerBalances.js";
import { CustomerBalancesView } from "../src/client/components/CustomerBalancesView.js";
import { FilterToolbar } from "../src/client/components/FilterToolbar.js";
import { PaymentWhatsappDialog } from "../src/client/components/PaymentWhatsappDialog.js";
import { ToastProvider } from "../src/client/components/Toast.js";
import { EMPTY_FILTERS } from "../src/client/filters.js";
import type { AppConfigProductSummary, Customer, Performance } from "../src/shared/types.js";

const PRODUCTS: Record<string, AppConfigProductSummary> = {
  vocal_lesson: {
    title: "שיעור פיתוח קול",
    kind: "lesson",
    payment_link: "https://app.sumit.co.il/pay/vocal-45",
    payment_links_by_duration: {
      "45": "https://app.sumit.co.il/pay/vocal-45",
      "60": "https://app.sumit.co.il/pay/vocal-60",
    },
  },
  sing_along: {
    title: "ערב שירה בציבור",
    kind: "performance",
    payment_link: "https://app.sumit.co.il/pay/show",
  },
};

function makeCustomer(overrides: Partial<Customer> & { id: number; full_name: string }): Customer {
  return {
    role: "",
    id_number: "",
    phone: "052-1111111",
    email: "",
    address: "",
    city: "תל אביב",
    region: "",
    organization: "",
    status: "active",
    products: ["vocal_lesson"],
    next_contact_date: null,
    notes: "",
    followup_due_at: null,
    followup_sent_at: null,
    created_at: "2026-01-01T10:00:00",
    tags: "",
    source: "",
    ...overrides,
  };
}

function makePerf(
  overrides: Partial<Performance> & { id: number; customer_id: number; customer_name: string; event_date: string },
): Performance {
  return {
    customer_organization: "",
    customer_phone: "052-1111111",
    product_key: "vocal_lesson",
    event_kind: "lesson",
    event_time: "17:00",
    duration_minutes: 45,
    location: "",
    price_ils: 220,
    status: "scheduled",
    notes: "",
    google_event_id: null,
    google_synced_at: null,
    reminder_sent_at: null,
    thank_you_sent_at: null,
    skip_automations: false,
    payment_status: "unpaid",
    payment_terms: "same_day",
    created_at: "2026-01-01T10:00:00",
    updated_at: null,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("customerBalances calculations", () => {
  it("includes unpaid events from previous months alongside the selected month, split into התקיים and צפוי while excluding future months", () => {
    const now = new Date(2027, 0, 15, 19, 0, 0); // 2027-01-15 19:00
    const todayIso = "2027-01-15";

    const customers: Customer[] = [
      makeCustomer({ id: 1, full_name: "נועה כהן", phone: "052-4189230" }),
      makeCustomer({
        id: 2,
        full_name: "יעל ברק",
        organization: "מתנ״ס גבעתיים",
        products: ["sing_along"],
        payer_name: "מחלקת כספים",
        payer_phone: "054-7721044",
      }),
      makeCustomer({ id: 3, full_name: "תמר לוי", phone: "053-6120987" }),
      makeCustomer({ id: 4, full_name: "עומר דוד", phone: "050-9998888" }),
    ];

    const performances: Performance[] = [
      // Prior month unpaid carryover for Noa (included in January!)
      makePerf({ id: 10, customer_id: 1, customer_name: "נועה כהן", event_date: "2026-12-28", price_ils: 220 }),
      // January occurred + overdue for Noa
      makePerf({ id: 11, customer_id: 1, customer_name: "נועה כהן", event_date: "2027-01-06", price_ils: 220 }),
      // January already ended today (17:00 + 45m <= 19:00)
      makePerf({ id: 12, customer_id: 1, customer_name: "נועה כהן", event_date: "2027-01-15", event_time: "17:00", price_ils: 220 }),
      // January paid (excluded)
      makePerf({ id: 13, customer_id: 1, customer_name: "נועה כהן", event_date: "2027-01-10", price_ils: 220, payment_status: "paid" }),
      // January canceled (excluded)
      makePerf({ id: 14, customer_id: 1, customer_name: "נועה כהן", event_date: "2027-01-18", price_ils: 220, status: "canceled" }),
      // January expected future lesson for Noa
      makePerf({ id: 15, customer_id: 1, customer_name: "נועה כהן", event_date: "2027-01-22", price_ils: 220 }),
      // February expected lesson (excluded from January view)
      makePerf({ id: 16, customer_id: 1, customer_name: "נועה כהן", event_date: "2027-02-05", price_ils: 220 }),
      // January occurred under net_30 terms (within terms, NOT overdue) + expected show for Yael
      makePerf({
        id: 21,
        customer_id: 2,
        customer_name: "יעל ברק",
        product_key: "sing_along",
        event_kind: "performance",
        event_date: "2027-01-08",
        price_ils: 3500,
        payment_terms: "net_30",
      }),
      makePerf({
        id: 22,
        customer_id: 2,
        customer_name: "יעל ברק",
        product_key: "sing_along",
        event_kind: "performance",
        event_date: "2027-01-29",
        price_ils: 3800,
        payment_terms: "net_30",
      }),
      // January expected-only with missing price for Tamar
      makePerf({
        id: 31,
        customer_id: 3,
        customer_name: "תמר לוי",
        event_date: "2027-01-25",
        price_ils: null,
      }),
      // Prior-month-only unpaid event for Omer (no events in January, still included!)
      makePerf({
        id: 41,
        customer_id: 4,
        customer_name: "עומר דוד",
        event_date: "2026-11-18",
        price_ils: 300,
      }),
    ];

    const eventDateSummary = computeMonthlyCustomerBalances(
      customers,
      performances,
      PRODUCTS,
      "2027-01",
      now,
      todayIso,
      "event_date",
    );

    // In event_date mode, Yael's January net_30 shows (due 2027-03-02) are included in January.
    // Sorted by occurredAmount desc: Yael (3500), Noa (660 incl Dec), Omer (300 from Nov), Tamar (0)
    expect(eventDateSummary.dateMode).toBe("event_date");
    expect(eventDateSummary.rows.map((r) => r.customerId)).toEqual([2, 1, 4, 3]);

    const yael = eventDateSummary.rows[0]!;
    expect(yael.occurredAmount).toBe(3500);
    expect(yael.overdueAmount).toBe(0);
    expect(yael.withinTermsAmount).toBe(3500);
    expect(yael.priorMonthCount).toBe(0);
    expect(yael.expectedAmount).toBe(3800);
    expect(yael.totalAmount).toBe(7300);
    expect(yael.contactName).toBe("מחלקת כספים");
    expect(yael.contactPhone).toBe("054-7721044");

    const noa = eventDateSummary.rows[1]!;
    expect(noa.occurredAmount).toBe(660);
    expect(noa.occurredCount).toBe(3);
    expect(noa.overdueAmount).toBe(660);
    expect(noa.priorMonthCount).toBe(1);
    expect(noa.priorMonthAmount).toBe(220);
    expect(noa.expectedAmount).toBe(220);
    expect(noa.expectedCount).toBe(1);
    expect(noa.totalAmount).toBe(880);
    expect(noa.events[0]!.isPriorMonth).toBe(true);
    expect(noa.events[1]!.isPriorMonth).toBe(false);

    const omer = eventDateSummary.rows[2]!;
    expect(omer.occurredAmount).toBe(300);
    expect(omer.expectedAmount).toBe(0);
    expect(omer.priorMonthCount).toBe(1);
    expect(omer.priorMonthAmount).toBe(300);
    expect(omer.totalAmount).toBe(300);

    const tamar = eventDateSummary.rows[3]!;
    expect(tamar.occurredAmount).toBe(0);
    expect(tamar.expectedCount).toBe(1);
    expect(tamar.missingPriceCount).toBe(1);

    expect(eventDateSummary.totals).toEqual({
      occurredAmount: 4460,
      occurredCount: 5,
      overdueAmount: 960,
      overdueCount: 4,
      withinTermsAmount: 3500,
      priorMonthAmount: 520,
      priorMonthCount: 2,
      expectedAmount: 4020,
      expectedCount: 3,
      totalAmount: 8480,
      missingPriceCount: 1,
      customerCount: 4,
    });

    // In default due_date mode, Yael's January net_30 shows (due 2027-03-02) are NOT in January;
    // they appear in March (2027-03) instead.
    const dueDateJan = computeMonthlyCustomerBalances(
      customers,
      performances,
      PRODUCTS,
      "2027-01",
      now,
      todayIso,
    );
    expect(dueDateJan.dateMode).toBe("due_date");
    expect(dueDateJan.rows.map((r) => r.customerId)).toEqual([1, 4, 3]);

    const dueDateMar = computeMonthlyCustomerBalances(
      customers,
      performances,
      PRODUCTS,
      "2027-03",
      new Date(2027, 2, 1, 12, 0, 0),
      "2027-03-01",
    );
    const yaelInMar = dueDateMar.rows.find((r) => r.customerId === 2);
    expect(yaelInMar).toBeTruthy();
    expect(yaelInMar!.occurredAmount).toBe(7300);
    expect(yaelInMar!.priorMonthCount).toBe(0);

    // Audience and search filters
    expect(filterCustomerBalanceRows(eventDateSummary.rows, "", "students", PRODUCTS).map((r) => r.customerId)).toEqual([1, 4, 3]);
    expect(filterCustomerBalanceRows(eventDateSummary.rows, "", "performances", PRODUCTS).map((r) => r.customerId)).toEqual([2]);
    expect(filterCustomerBalanceRows(eventDateSummary.rows, "גבעתיים", "all", PRODUCTS).map((r) => r.customerId)).toEqual([2]);
    expect(filterCustomerBalanceRows(eventDateSummary.rows, "7721044", "all", PRODUCTS).map((r) => r.customerId)).toEqual([2]);
  });

  it("separates net_15 lessons by payment month in default due_date mode without mixing next month's lessons", () => {
    const customers = [makeCustomer({ id: 1, full_name: "מיכל אברהם", phone: "052-5551234" })];
    const performances = [
      // March lessons under net_15 -> due 2026-04-15
      makePerf({ id: 101, customer_id: 1, customer_name: "מיכל אברהם", event_date: "2026-03-03", price_ils: 220, payment_terms: "net_15" }),
      makePerf({ id: 102, customer_id: 1, customer_name: "מיכל אברהם", event_date: "2026-03-10", price_ils: 220, payment_terms: "net_15" }),
      makePerf({ id: 103, customer_id: 1, customer_name: "מיכל אברהם", event_date: "2026-03-17", price_ils: 220, payment_terms: "net_15" }),
      makePerf({ id: 104, customer_id: 1, customer_name: "מיכל אברהם", event_date: "2026-03-24", price_ils: 220, payment_terms: "net_15" }),
      // April lessons under net_15 -> due 2026-05-15 (one already occurred on Apr 7, one upcoming on Apr 14)
      makePerf({ id: 201, customer_id: 1, customer_name: "מיכל אברהם", event_date: "2026-04-07", price_ils: 220, payment_terms: "net_15" }),
      makePerf({ id: 202, customer_id: 1, customer_name: "מיכל אברהם", event_date: "2026-04-14", price_ils: 220, payment_terms: "net_15" }),
    ];

    // Viewing April on Apr 10 (before the 15th) in default due_date mode:
    // ONLY March lessons (₪880) appear, within terms, NOT flagged as prior-month carryover.
    const aprilDue = computeMonthlyCustomerBalances(
      customers,
      performances,
      PRODUCTS,
      "2026-04",
      new Date(2026, 3, 10, 12, 0, 0),
      "2026-04-10",
    );
    expect(aprilDue.rows).toHaveLength(1);
    const michalApr = aprilDue.rows[0]!;
    expect(michalApr.events.map((e) => e.performance.id)).toEqual([101, 102, 103, 104]);
    expect(michalApr.occurredAmount).toBe(880);
    expect(michalApr.withinTermsAmount).toBe(880);
    expect(michalApr.overdueAmount).toBe(0);
    expect(michalApr.expectedAmount).toBe(0);
    expect(michalApr.totalAmount).toBe(880);
    expect(michalApr.priorMonthCount).toBe(0);
    expect(michalApr.events.every((e) => e.dueDate === "2026-04-15" && !e.isPriorMonth)).toBe(true);

    // WhatsApp balance request from April due_date view includes ONLY March's lessons
    const waMsg = buildBalanceRequestMessage({
      recipientName: michalApr.contactName,
      selectedEvents: michalApr.occurredEvents,
      products: PRODUCTS,
    });
    expect(waMsg.totalAmount).toBe(880);
    expect(waMsg.text).toContain("03/03");
    expect(waMsg.text).not.toContain("07/04");

    // On April 16 (past due date), the same 4 March lessons become overdue
    const aprilAfterDue = computeMonthlyCustomerBalances(
      customers,
      performances,
      PRODUCTS,
      "2026-04",
      new Date(2026, 3, 16, 10, 0, 0),
      "2026-04-16",
    );
    expect(aprilAfterDue.rows[0]!.overdueAmount).toBe(880);
    expect(aprilAfterDue.rows[0]!.withinTermsAmount).toBe(0);

    // In May (if March is still unpaid), April lessons appear as current-month due (15/05)
    // while unpaid March lessons are now marked isPriorMonth = true.
    const mayDue = computeMonthlyCustomerBalances(
      customers,
      performances,
      PRODUCTS,
      "2026-05",
      new Date(2026, 4, 5, 10, 0, 0),
      "2026-05-05",
    );
    const michalMay = mayDue.rows[0]!;
    expect(michalMay.events.map((e) => e.performance.id)).toEqual([101, 102, 103, 104, 201, 202]);
    expect(michalMay.priorMonthCount).toBe(4);
    expect(michalMay.priorMonthAmount).toBe(880);
    expect(michalMay.events.filter((e) => e.performance.id >= 200).every((e) => !e.isPriorMonth)).toBe(true);

    // Switching April to event_date mode shows both March and April lessons together
    const aprilEventMode = computeMonthlyCustomerBalances(
      customers,
      performances,
      PRODUCTS,
      "2026-04",
      new Date(2026, 3, 10, 12, 0, 0),
      "2026-04-10",
      "event_date",
    );
    expect(aprilEventMode.rows[0]!.events.map((e) => e.performance.id)).toEqual([101, 102, 103, 104, 201, 202]);
    expect(aprilEventMode.rows[0]!.totalAmount).toBe(1320);
  });

  it("includes only installments due through the selected month in due_date mode", () => {
    const customers = [makeCustomer({ id: 1, full_name: "נועה כהן" })];
    const performances = [
      makePerf({
        id: 60,
        customer_id: 1,
        customer_name: "נועה כהן",
        product_key: "sing_along",
        event_kind: "performance",
        event_date: "2027-05-20",
        price_ils: 3000,
        payment_terms: "installments",
        payment_installments: [
          {
            id: 1,
            performance_id: 60,
            due_date: "2027-04-10",
            amount_ils: 1000,
            label: "מקדמה",
            payment_status: "unpaid",
            payment_source: "none",
            paid_at: null,
            sumit_doc_id: null,
            sumit_doc_number: null,
            reminder_after_sent_at: null,
            reminder_dismissed_at: null,
            reminder_snoozed_until: null,
          },
          {
            id: 2,
            performance_id: 60,
            due_date: "2027-05-10",
            amount_ils: 2000,
            label: "יתרה",
            payment_status: "unpaid",
            payment_source: "none",
            paid_at: null,
            sumit_doc_id: null,
            sumit_doc_number: null,
            reminder_after_sent_at: null,
            reminder_dismissed_at: null,
            reminder_snoozed_until: null,
          },
        ],
      }),
    ];

    // In April (before Apr 10): only the ₪1,000 April installment counts
    const apr = computeMonthlyCustomerBalances(
      customers,
      performances,
      PRODUCTS,
      "2027-04",
      new Date(2027, 3, 5, 12, 0, 0),
      "2027-04-05",
    );
    expect(apr.rows).toHaveLength(1);
    expect(apr.rows[0]!.expectedAmount).toBe(1000);
    expect(apr.rows[0]!.totalAmount).toBe(1000);
    expect(apr.rows[0]!.events[0]!.dueDate).toBe("2027-04-10");

    // In May (on May 5): both unpaid installments (₪1,000 overdue from Apr + ₪2,000 due May 10) count
    const may = computeMonthlyCustomerBalances(
      customers,
      performances,
      PRODUCTS,
      "2027-05",
      new Date(2027, 4, 5, 12, 0, 0),
      "2027-05-05",
    );
    expect(may.rows[0]!.totalAmount).toBe(3000);
    expect(may.rows[0]!.overdueAmount).toBe(1000);
    expect(may.rows[0]!.priorMonthCount).toBe(1);
  });

  it("builds itemized Hebrew WhatsApp payment request messages and resolves unambiguous payment links", () => {
    const now = new Date(2027, 0, 15, 19, 0, 0);
    const customers = [makeCustomer({ id: 1, full_name: "נועה כהן", payer_name: "רינת כהן" })];
    const performances = [
      makePerf({ id: 10, customer_id: 1, customer_name: "נועה כהן", event_date: "2026-12-28", duration_minutes: 45, price_ils: 220 }),
      makePerf({ id: 12, customer_id: 1, customer_name: "נועה כהן", event_date: "2027-01-22", duration_minutes: 45, price_ils: 220 }),
    ];
    const summary = computeMonthlyCustomerBalances(customers, performances, PRODUCTS, "2027-01", now, "2027-01-15");
    const row = summary.rows[0]!;

    expect(resolveBalancePaymentLink(row.events, PRODUCTS)).toBe("https://app.sumit.co.il/pay/vocal-45");

    const combined = buildBalanceRequestMessage({
      recipientName: row.contactName,
      selectedEvents: row.events,
      products: PRODUCTS,
      businessName: "נורית אגמי",
    });
    expect(combined.totalAmount).toBe(440);
    expect(combined.paymentLink).toBe("https://app.sumit.co.il/pay/vocal-45");
    expect(combined.text).toContain("היי רינת,");
    expect(combined.text).toContain("28/12");
    expect(combined.text).toContain("22/01");
    expect(combined.text).toContain("סה״כ לתשלום: ₪440");
    expect(combined.text).toContain("https://app.sumit.co.il/pay/vocal-45");
  });

  it("tracks remaining unpaid installment balance and advance specific_date payments accurately", () => {
    const now = new Date(2027, 0, 15, 19, 0, 0);
    const customers = [makeCustomer({ id: 1, full_name: "נועה כהן" })];
    const performances = [
      // Event in Feb, split into ₪500 paid deposit (Jan 1) + ₪1,500 unpaid balance (Jan 10 -> overdue!)
      makePerf({
        id: 50,
        customer_id: 1,
        customer_name: "נועה כהן",
        event_date: "2027-02-05",
        price_ils: 2000,
        payment_terms: "installments",
        payment_installments: [
          {
            id: 1,
            performance_id: 50,
            due_date: "2027-01-01",
            amount_ils: 500,
            label: "מקדמה",
            payment_status: "paid",
            payment_source: "manual",
            paid_at: "2027-01-01",
            sumit_doc_id: null,
            sumit_doc_number: null,
            reminder_after_sent_at: null,
            reminder_dismissed_at: null,
            reminder_snoozed_until: null,
          },
          {
            id: 2,
            performance_id: 50,
            due_date: "2027-01-10",
            amount_ils: 1500,
            label: "יתרה",
            payment_status: "unpaid",
            payment_source: "none",
            paid_at: null,
            sumit_doc_id: null,
            sumit_doc_number: null,
            reminder_after_sent_at: null,
            reminder_dismissed_at: null,
            reminder_snoozed_until: null,
          },
        ],
      }),
    ];

    const summary = computeMonthlyCustomerBalances(
      customers,
      performances,
      PRODUCTS,
      "2027-01",
      now,
      "2027-01-15",
    );
    expect(summary.rows).toHaveLength(1);
    const row = summary.rows[0]!;
    expect(row.occurredAmount).toBe(1500);
    expect(row.overdueAmount).toBe(1500);
    expect(row.totalAmount).toBe(1500);
    expect(row.events[0]?.paidAmount).toBe(500);
    expect(row.events[0]?.unpaidAmount).toBe(1500);

    const msg = buildBalanceRequestMessage({
      recipientName: row.contactName,
      selectedEvents: row.events,
      products: PRODUCTS,
    });
    expect(msg.totalAmount).toBe(1500);
    expect(msg.text).toContain("₪1,500");
    expect(msg.text).toContain("יתרה לאחר תשלום ₪500");
  });
});

describe("CustomerBalancesView and PaymentWhatsappDialog (balance_request)", () => {
  it("renders summary cards with prior-month carryover, expands customer breakdown, and triggers combined payment request", () => {
    const now = new Date(2027, 0, 15, 19, 0, 0);
    const customers = [makeCustomer({ id: 1, full_name: "נועה כהן", phone: "052-4189230" })];
    const performances = [
      makePerf({ id: 10, customer_id: 1, customer_name: "נועה כהן", event_date: "2026-12-28", price_ils: 220 }),
      makePerf({ id: 12, customer_id: 1, customer_name: "נועה כהן", event_date: "2027-01-22", price_ils: 220 }),
    ];
    const summary = computeMonthlyCustomerBalances(customers, performances, PRODUCTS, "2027-01", now, "2027-01-15");

    const onRequestPayment = vi.fn();
    const onOpenCustomer = vi.fn();
    const onMarkPaid = vi.fn();

    render(
      <CustomerBalancesView
        monthIso="2027-01"
        rows={summary.rows}
        totals={summary.totals}
        totalInMonth={summary.rows.length}
        products={PRODUCTS}
        onChangeMonth={vi.fn()}
        onClearFilters={vi.fn()}
        onOpenCustomer={onOpenCustomer}
        onMarkPaid={onMarkPaid}
        onRequestPayment={onRequestPayment}
      />,
    );

    expect(screen.getByText("התקיים (טרם שולם)")).toBeTruthy();
    expect(screen.getByText("צפוי (מתוכנן)")).toBeTruthy();
    expect(screen.getByText("סה״כ צפי גבייה")).toBeTruthy();
    expect(screen.getByText("כולל מחודש קודם")).toBeTruthy();

    // Expand customer row
    const toggleBtn = screen.getByRole("button", { expanded: false });
    fireEvent.click(toggleBtn);
    expect(screen.getByText(/פירוט אירועים פתוחים/)).toBeTruthy();
    expect(screen.getByText("מחודש קודם")).toBeTruthy();

    // Click "בקש סה״כ" inside expanded panel
    fireEvent.click(screen.getByRole("button", { name: /בקש סה״כ/ }));
    expect(onRequestPayment).toHaveBeenCalledWith(summary.rows[0], "both");

    // Mark first event (prior-month) paid
    const markPaidBtns = screen.getAllByRole("button", { name: /סמן כשולם/ });
    fireEvent.click(markPaidBtns[0]!);
    expect(onMarkPaid).toHaveBeenCalledWith(performances[0]);
  });

  it("lets users switch between התקיים בלבד and התקיים + צפוי in PaymentWhatsappDialog and marks links sent", async () => {
    const now = new Date(2027, 0, 15, 19, 0, 0);
    const customers = [makeCustomer({ id: 1, full_name: "נועה כהן", phone: "052-4189230" })];
    const performances = [
      makePerf({ id: 11, customer_id: 1, customer_name: "נועה כהן", event_date: "2027-01-06", price_ils: 220 }),
      makePerf({ id: 12, customer_id: 1, customer_name: "נועה כהן", event_date: "2027-01-22", price_ils: 220 }),
    ];
    const summary = computeMonthlyCustomerBalances(customers, performances, PRODUCTS, "2027-01", now, "2027-01-15");

    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const onClose = vi.fn();
    const onSent = vi.fn().mockResolvedValue(undefined);

    render(
      <ToastProvider>
        <PaymentWhatsappDialog
          target={{
            mode: "balance_request",
            balance: summary.rows[0]!,
            initialScope: "occurred",
            products: PRODUCTS,
            businessName: "נורית אגמי",
          }}
          onClose={onClose}
          onSent={onSent}
        />
      </ToastProvider>,
    );

    // Initially only occurred event (₪220) is selected
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(textarea.value).toContain("₪220");
    expect(textarea.value).not.toContain("22/01");

    // Switch to התקיים + צפוי (₪440)
    fireEvent.click(screen.getByRole("button", { name: /התקיים \+ צפוי/ }));
    expect(textarea.value).toContain("₪440");
    expect(textarea.value).toContain("22/01");

    // Submit opens WhatsApp and stamps both events as payment-link sent
    fireEvent.click(screen.getByRole("button", { name: /פתח ב-WhatsApp/ }));

    await waitFor(() => {
      expect(onSent).toHaveBeenCalledWith(1);
    });
    expect(openSpy).toHaveBeenCalledWith(
      expect.stringContaining("https://wa.me/972524189230?text="),
      "_blank",
      "noopener,noreferrer",
    );
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/performances/11/payment-link/sent",
      expect.objectContaining({ method: "POST" }),
    );
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/performances/12/payment-link/sent",
      expect.objectContaining({ method: "POST" }),
    );
    expect(onClose).toHaveBeenCalled();
  });

  it("includes partially_paid events using remaining balance in totals, WhatsApp text, and CustomerBalancesView", () => {
    const now = new Date(2027, 0, 15, 19, 0, 0);
    const customers = [makeCustomer({ id: 1, full_name: "נועה כהן", phone: "052-4189230" })];
    const performances = [
      makePerf({
        id: 50,
        customer_id: 1,
        customer_name: "נועה כהן",
        product_key: "sing_along",
        event_kind: "performance",
        event_date: "2027-01-10",
        price_ils: 1000,
        payment_status: "partially_paid",
        paid_amount_ils: 400,
      }),
    ];
    const summary = computeMonthlyCustomerBalances(customers, performances, PRODUCTS, "2027-01", now, "2027-01-15");
    expect(summary.rows).toHaveLength(1);
    expect(summary.rows[0]!.occurredAmount).toBe(600);
    expect(summary.rows[0]!.totalAmount).toBe(600);
    expect(summary.rows[0]!.events[0]!.paidAmount).toBe(400);
    expect(summary.rows[0]!.events[0]!.remainingAmount).toBe(600);
    expect(summary.totals.occurredAmount).toBe(600);

    const msg = buildBalanceRequestMessage({
      recipientName: "נועה כהן",
      selectedEvents: summary.rows[0]!.events,
      products: PRODUCTS,
      businessName: "רותי",
    });
    expect(msg.totalAmount).toBe(600);
    expect(msg.text).toContain("₪600");
    expect(msg.text).toContain("שולם ₪400 מתוך ₪1,000");

    render(
      <CustomerBalancesView
        monthIso="2027-01"
        rows={summary.rows}
        totals={summary.totals}
        totalInMonth={summary.rows.length}
        products={PRODUCTS}
        onChangeMonth={vi.fn()}
        onClearFilters={vi.fn()}
        onOpenCustomer={vi.fn()}
        onMarkPaid={vi.fn()}
        onRequestPayment={vi.fn()}
      />,
    );

    const toggleBtn = screen.getByRole("button", { expanded: false });
    fireEvent.click(toggleBtn);
    expect(screen.getByText("שולם חלקית")).toBeTruthy();
    expect(screen.getByText(/שולם ₪400 מתוך ₪1,000/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /סמן יתרה כשולמה/ })).toBeTruthy();
  });

  it("renders net_15 due-date badge without false prior-month tag and switches mode via FilterToolbar toggle", () => {
    const customers = [makeCustomer({ id: 1, full_name: "מיכל אברהם", phone: "052-5551234" })];
    const performances = [
      makePerf({
        id: 101,
        customer_id: 1,
        customer_name: "מיכל אברהם",
        event_date: "2026-03-10",
        price_ils: 220,
        payment_terms: "net_15",
      }),
      makePerf({
        id: 201,
        customer_id: 1,
        customer_name: "מיכל אברהם",
        event_date: "2026-04-07",
        price_ils: 220,
        payment_terms: "net_15",
      }),
    ];
    const summary = computeMonthlyCustomerBalances(
      customers,
      performances,
      PRODUCTS,
      "2026-04",
      new Date(2026, 3, 10, 12, 0, 0),
      "2026-04-10",
      "due_date",
    );
    const onChangeDateMode = vi.fn();

    render(
      <>
        <FilterToolbar
          workspaceTab="balances"
          dueCount={0}
          activeCount={1}
          balancesCount={summary.rows.length}
          balancesMonth="2026-04"
          balancesDateMode="due_date"
          currentMonth="2026-04"
          archivedCount={0}
          filters={EMPTY_FILTERS}
          statuses={[]}
          products={PRODUCTS}
          sortKey="next_contact_date"
          sortDir="asc"
          shownCount={summary.rows.length}
          totalInTab={summary.rows.length}
          onSelectWorkspaceTab={vi.fn()}
          onChangeBalancesMonth={vi.fn()}
          onChangeBalancesDateMode={onChangeDateMode}
          onChangeFilters={vi.fn()}
          onClearFilters={vi.fn()}
          onChangeSort={vi.fn()}
        />
        <CustomerBalancesView
          monthIso="2026-04"
          dateMode="due_date"
          rows={summary.rows}
          totals={summary.totals}
          totalInMonth={summary.rows.length}
          products={PRODUCTS}
          onChangeMonth={vi.fn()}
          onClearFilters={vi.fn()}
          onOpenCustomer={vi.fn()}
          onRequestPayment={vi.fn()}
        />
      </>,
    );

    const dueDateBtn = screen.getByRole("button", { name: "לפי מועד תשלום" });
    const eventDateBtn = screen.getByRole("button", { name: "לפי תאריך אירוע" });
    expect(dueDateBtn.getAttribute("aria-pressed")).toBe("true");
    expect(eventDateBtn.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(eventDateBtn);
    expect(onChangeDateMode).toHaveBeenCalledWith("event_date");

    // Expand customer row: shows March lesson with net_15 + due date 15/04, and NOT "מחודש קודם"
    const rowToggle = screen.getByRole("button", { expanded: false });
    fireEvent.click(rowToggle);
    expect(screen.getByText(/שוטף \+ 15 · לתשלום 15\/04/)).toBeTruthy();
    expect(screen.queryByText("מחודש קודם")).toBeNull();
    expect(screen.queryByText("כולל מחודש קודם")).toBeNull();
  });
});
