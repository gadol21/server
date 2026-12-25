import mysql from "mysql2/promise";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.js";
import type { SmtpConfig } from "../src/server/config.js";
import { CrmStore } from "../src/server/db.js";
import {
  buildSheetRowDescriptor,
  findDynamicRowIndex,
  type IncomeSheetClient,
  type SheetPaidRowInput,
  type SheetRowLocator,
  type SheetUnpaidRowInput,
} from "../src/server/incomeSheet.js";
import { buildPaymentLinkPreview, computePendingPaymentReminders } from "../src/server/messaging.js";
import type { FollowupScheduler } from "../src/server/scheduler.js";
import { CrmService } from "../src/server/service.js";
import {
  findDeterministicMatch,
  type IncomingSumitReceipt,
  type ReceiptAiCorrelator,
} from "../src/server/sumitCorrelator.js";
import { formatSheetDate, shiftIsoDate, todayIso } from "../src/server/time.js";
import type {
  Customer,
  Performance,
  RuntimeConfig,
  SumitAiSuggestion,
  SumitReceiptRecord,
} from "../src/shared/types.js";

const TZ = "Asia/Jerusalem";

const SIMULATED_SMTP: SmtpConfig = {
  host: "",
  port: 587,
  security: "starttls",
  user: "",
  password: "",
  from_email: "",
  reply_to: "",
};

class RecordingIncomeSheet implements IncomeSheetClient {
  readonly enabled = true;
  rows: Array<{
    dateA: string;
    customerB: string;
    grossD: number | null;
    netE: number | null;
    receiptG: string;
    titleH: string;
    eventDateI: string;
    boldRed: boolean;
  }> = [];

  reset() {
    this.rows = [];
  }

  private findIdx(locator: SheetRowLocator, unpaidOnly: boolean): number {
    const matrix: string[][] = [
      ["התקבל לח' בתאריך", "שם הלקוח", "קבלה מנגן", "סכום ברוטו", "סכום נטו", "דרישה", "קבלה", "שם המופע", "תאריך המופע"],
      ...this.rows.map((r) => [
        r.dateA,
        r.customerB,
        "",
        r.grossD === null ? "" : String(r.grossD),
        r.netE === null ? "" : String(r.netE),
        "",
        r.receiptG,
        r.titleH,
        r.eventDateI,
      ]),
    ];
    const exclude = new Set<number>();
    if (unpaidOnly) {
      for (let i = 0; i < this.rows.length; i += 1) {
        if (this.rows[i]!.dateA.trim() !== "טרם") {
          exclude.add(i + 1);
        }
      }
    }
    const rowIdx = findDynamicRowIndex(matrix, locator, exclude);
    return rowIdx < 1 ? -1 : rowIdx - 1;
  }

  async appendUnpaidRow(row: SheetUnpaidRowInput): Promise<void> {
    this.rows.push({
      dateA: "טרם",
      customerB: row.customer,
      grossD: row.grossAmount,
      netE: row.netAmount,
      receiptG: "",
      titleH: row.title,
      eventDateI: row.eventDate,
      boldRed: true,
    });
  }

  async appendPaidRow(row: SheetPaidRowInput): Promise<void> {
    this.rows.push({
      dateA: row.receivedText,
      customerB: row.customer,
      grossD: row.grossAmount,
      netE: row.netAmount,
      receiptG: row.receiptIssued,
      titleH: row.title,
      eventDateI: row.eventDate,
      boldRed: false,
    });
  }

  async updateUnpaidRow(locator: SheetRowLocator, next: SheetUnpaidRowInput): Promise<boolean> {
    const idx = this.findIdx(locator, true);
    if (idx < 0) return false;
    this.rows[idx] = {
      ...this.rows[idx]!,
      customerB: next.customer,
      grossD: next.grossAmount,
      netE: next.netAmount,
      titleH: next.title,
      eventDateI: next.eventDate,
    };
    return true;
  }

  async markRowPaid(
    locator: SheetRowLocator,
    paid: {
      receivedText: string;
      receiptIssued: string;
      grossAmount?: number | null;
      netAmount?: number | null;
      customer?: string;
    },
  ): Promise<boolean> {
    const idx = this.findIdx(locator, true);
    if (idx < 0) return false;
    const target = this.rows[idx]!;
    target.dateA = paid.receivedText;
    target.receiptG = paid.receiptIssued;
    target.boldRed = false;
    if (paid.grossAmount !== undefined) target.grossD = paid.grossAmount;
    if (paid.netAmount !== undefined) target.netE = paid.netAmount;
    if (paid.customer !== undefined) target.customerB = paid.customer;
    return true;
  }

  async deleteMatchingRows(locators: readonly SheetRowLocator[]): Promise<number> {
    let removed = 0;
    for (const loc of locators) {
      const idx = this.findIdx(loc, true);
      if (idx >= 0) {
        this.rows.splice(idx, 1);
        removed += 1;
      }
    }
    return removed;
  }
}

function makeTestConfig(): RuntimeConfig {
  return {
    settings: {
      business_name: "רותי",
      sender_name: "רותי",
      followup_days: 4,
      whatsapp_template: "",
      followup_subject: "",
      followup_body: "",
      payment_link_whatsapp_template:
        "היי {first_name}, קבענו {event_title} ב-{event_date}{event_time_part}{price_part}.{payment_link_part}",
      payment_reminder_before_template:
        "היי {first_name}, תזכורת ל-{event_title} מחר ({event_date}).{payment_link_part}",
      payment_reminder_after_template:
        "היי {first_name}, תודה על {event_title} ({event_date})!{payment_link_part}",
    },
    products: {
      vocal_lesson: {
        key: "vocal_lesson",
        title: "שיעור פיתוח קול",
        kind: "lesson",
        default_duration_minutes: 45,
        default_price_ils: 200,
        payment_link: "https://app.sumit.co.il/pay/vocal-45",
        summary: "",
        videos: [],
        pdf: "",
        email_subject: "",
        email_body: "",
        sort_order: 1,
      },
    },
    productOrder: ["vocal_lesson"],
    statuses: {
      new: { key: "new", label: "חדש", sort_order: 0 },
      active: { key: "active", label: "פעיל", sort_order: 1 },
    },
    statusOrder: ["new", "active"],
  };
}

describe("Vocal lessons, payment reminders, Income Sheet, and Sumit correlation (unit)", () => {
  it("formats Income Sheet dates as D.M.YY and finds dynamic rows without touching unrelated rows", () => {
    expect(formatSheetDate("2026-04-06")).toBe("6.4.26");
    expect(formatSheetDate("2026-12-25")).toBe("25.12.26");

    const sheetRows: string[][] = [
      ["התקבל לח' בתאריך", "שם הלקוח", "קבלה מנגן", "סכום ברוטו", "סכום נטו", "", "הנפקתי קבלה?", "שם המופע", "תאריך המופע"],
      ["טרם", "לקוח ידני", "", "3000", "3000", "", "", "מופע ידני", "5.4.26"],
      ["5.4.26", "מאיה לוי", "", "200", "200", "", "כן", "שיעור פיתוח קול מאיה לוי", "5.4.26"],
      ["טרם", "מאיה לוי", "", "200", "200", "", "", "שיעור פיתוח קול מאיה לוי", "12.4.26"],
    ];

    // Finds row index 3 (0-based) for מאיה לוי on 12.4.26
    expect(
      findDynamicRowIndex(sheetRows, {
        customer: "מאיה לוי",
        date: "12.4.26",
        title: "שיעור פיתוח קול מאיה לוי",
      }),
    ).toBe(3);

    // Never matches unrelated manually typed customer row
    expect(
      findDynamicRowIndex(sheetRows, {
        customer: "תלמיד אחר",
        date: "5.4.26",
      }),
    ).toBe(-1);
  });

  it("renders payment link WhatsApp preview and computes day-before / day-after unpaid reminders", () => {
    const today = "2026-05-10";
    const tomorrow = "2026-05-11";
    const yesterday = "2026-05-09";
    const cfg = makeTestConfig();

    const basePerf: Performance = {
      id: 1,
      customer_id: 10,
      customer_name: "נועה ישראלי",
      customer_organization: "",
      customer_phone: "052-1234567",
      product_key: "vocal_lesson",
      event_kind: "lesson",
      event_date: tomorrow,
      event_time: "17:00",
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
      created_at: "2026-05-01T10:00:00",
      updated_at: null,
    };

    const preview = buildPaymentLinkPreview(basePerf, cfg);
    expect(preview.payment_link).toBe("https://app.sumit.co.il/pay/vocal-45");
    expect(preview.text).toContain("נועה");
    expect(preview.text).toContain("שיעור פיתוח קול");
    expect(preview.text).toContain("https://app.sumit.co.il/pay/vocal-45");
    expect(preview.url).toMatch(/^https:\/\/wa\.me\/972521234567\?text=/);

    const pastStillScheduled: Performance = {
      ...basePerf,
      id: 2,
      event_date: yesterday,
      status: "scheduled", // past non-canceled lesson triggers day-after reminder even before clicking "התקיים"
    };
    const alreadyPaid: Performance = {
      ...basePerf,
      id: 3,
      event_date: tomorrow,
      payment_status: "paid",
    };
    const remindersDisabled: Performance = {
      ...basePerf,
      id: 4,
      event_date: tomorrow,
      payment_reminders_enabled: false,
    };

    const reminders = computePendingPaymentReminders(
      [basePerf, pastStillScheduled, alreadyPaid, remindersDisabled],
      cfg,
      today,
    );
    expect(reminders).toHaveLength(2);
    expect(reminders.find((r) => r.performance_id === 1)?.phase).toBe("before");
    expect(reminders.find((r) => r.performance_id === 2)?.phase).toBe("after");
  });

  it("matches deterministic 1:1 Sumit receipts (including parent payer_name) and defers bundles/ambiguities to AI", () => {
    const cfg = makeTestConfig();
    const customers: Customer[] = [
      {
        id: 1,
        full_name: "תמר אברהמי",
        payer_name: "שרה אברהמי",
        role: "",
        id_number: "",
        phone: "054-7778899",
        email: "",
        address: "",
        city: "",
        region: "",
        organization: "",
        status: "active",
        products: ["vocal_lesson"],
        next_contact_date: null,
        notes: "",
        followup_due_at: null,
        followup_sent_at: null,
        created_at: "2026-05-01T10:00:00",
        tags: "",
        source: "",
      },
    ];
    const unpaidPerf: Performance = {
      id: 50,
      customer_id: 1,
      customer_name: "תמר אברהמי",
      customer_organization: "",
      customer_phone: "054-7778899",
      customer_payer_name: "שרה אברהמי",
      product_key: "vocal_lesson",
      event_kind: "lesson",
      event_date: "2026-05-12",
      event_time: "16:00",
      duration_minutes: 45,
      location: "",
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
      created_at: "2026-05-01T10:00:00",
      updated_at: null,
    };

    // High-confidence 1:1 match via parent payer_name + exact price
    const exactReceipt: IncomingSumitReceipt = {
      doc_id: 1001,
      number: 501,
      date: "2026-05-12",
      customer: "שרה אברהמי",
      total_agorot: 20000,
      doc_type: 405,
      is_credit: false,
      items: [{ name: "שיעור פיתוח קול", quantity: 1, total: 20000 }],
    };
    const matched = findDeterministicMatch(exactReceipt, customers, [unpaidPerf]);
    expect(matched.matched).toBe(true);
    expect(matched.performance?.id).toBe(50);

    // Bundle/multi-lesson receipt (800 ILS for 4 lessons) must NOT auto-match deterministically
    const bundleReceipt: IncomingSumitReceipt = {
      doc_id: 1002,
      number: 502,
      date: "2026-05-12",
      customer: "שרה אברהמי",
      total_agorot: 80000,
      doc_type: 405,
      is_credit: false,
      description: "כרטיסייה 4 שיעורים",
      items: [{ name: "כרטיסייה 4 שיעורי פיתוח קול", quantity: 1, total: 80000 }],
    };
    expect(findDeterministicMatch(bundleReceipt, customers, [unpaidPerf]).matched).toBe(false);

    // Two unpaid events with same price -> ambiguous -> defer to AI / user approval
    const secondUnpaid: Performance = { ...unpaidPerf, id: 51, event_date: "2026-05-19" };
    expect(findDeterministicMatch(exactReceipt, customers, [unpaidPerf, secondUnpaid]).matched).toBe(false);

    // Sheet row descriptor uses payer_name if set and formats date as D.M.YY
    const desc = buildSheetRowDescriptor(unpaidPerf, cfg);
    expect(desc.customer).toBe("שרה אברהמי");
    expect(desc.date).toBe("12.5.26");
    expect(desc.amount).toBe(200);
  });
});

const TEST_MYSQL_URL = process.env.MYSQL_URL?.trim() || "";
const describeWithMysql = TEST_MYSQL_URL ? describe : describe.skip;

describeWithMysql("Vocal lessons, recurring series, Income Sheet sync & Sumit receipts (MySQL integration)", () => {
  let store: CrmStore;
  let sheet: RecordingIncomeSheet;
  let service: CrmService;
  let app: ReturnType<typeof createApp>;
  let nextAiSuggestion: SumitAiSuggestion | null = null;
  let baseDbName = "";
  let rootConn: mysql.Connection;

  const mockAiCorrelator: ReceiptAiCorrelator = {
    async suggest() {
      return nextAiSuggestion;
    },
  };

  beforeAll(async () => {
    const parsed = new URL(TEST_MYSQL_URL);
    baseDbName = `${parsed.pathname.replace(/^\//, "") || "crm_test"}_lessons_${Date.now()}`;
    rootConn = await mysql.createConnection({
      host: parsed.hostname,
      port: Number(parsed.port || 3306),
      user: decodeURIComponent(parsed.username),
      password: decodeURIComponent(parsed.password),
    });
    await rootConn.query(`CREATE DATABASE \`${baseDbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);

    parsed.pathname = `/${baseDbName}`;
    store = await CrmStore.connect(parsed.toString(), TZ);

    sheet = new RecordingIncomeSheet();
    const scheduler = {
      async runNow() {},
    } as unknown as FollowupScheduler;

    service = new CrmService({
      store,
      smtp: SIMULATED_SMTP,
      scheduler,
      incomeSheet: sheet,
      aiCorrelator: mockAiCorrelator,
      sumitSync: { budgetInternalUrl: "", internalSecret: "test-secret-123" },
    });
    app = createApp({
      store,
      smtp: SIMULATED_SMTP,
      scheduler,
      service,
      internalSumitSecret: "test-secret-123",
    });
  });

  beforeEach(async () => {
    sheet.reset();
    nextAiSuggestion = null;
    await rootConn.query(`DELETE FROM \`${baseDbName}\`.sumit_receipts`);
    await rootConn.query(`DELETE FROM \`${baseDbName}\`.recurring_series_skips`);
    await rootConn.query(`DELETE FROM \`${baseDbName}\`.performances`);
    await rootConn.query(`DELETE FROM \`${baseDbName}\`.recurring_lesson_series`);
    await rootConn.query(`DELETE FROM \`${baseDbName}\`.notifications`);
    await rootConn.query(`DELETE FROM \`${baseDbName}\`.leads`);
  });

  afterAll(async () => {
    await store.close();
    await rootConn.query(`DROP DATABASE IF EXISTS \`${baseDbName}\``);
    await rootConn.end();
  });

  it("handles weekly recurring series: 3-month horizon, 7-day rolling Sheet sync, edit single vs onwards, and cancel onwards", async () => {
    const today = todayIso(TZ);
    const startDate = shiftIsoDate(today, 2); // inside 7-day Sheet sync window

    const custRes = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "מאיה כהן",
        payer_name: "דוד כהן",
        phone: "052-5551122",
        products: ["vocal_lesson"],
        lesson_default_price_ils: 200,
        lesson_default_duration: 45,
      }),
    });
    expect(custRes.status).toBe(200);
    const student = (await custRes.json()) as Customer;

    const createSeriesRes = await app.request("/api/recurring-series", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        product_key: "vocal_lesson",
        start_date: startDate,
        event_time: "17:00",
        duration_minutes: 45,
        location: "סטודיו",
        price_ils: 200,
        payment_reminders_enabled: true,
      }),
    });
    expect(createSeriesRes.status).toBe(201);
    const created = (await createSeriesRes.json()) as {
      series: { id: number };
      performances: Performance[];
    };

    // Materialized ~3 months ahead (~13 weekly occurrences)
    expect(created.performances.length).toBeGreaterThanOrEqual(12);

    // Only occurrences within 7 days were synced to the Income Sheet as unpaid "טרם"
    expect(sheet.rows).toHaveLength(1);
    expect(sheet.rows[0]?.dateA).toBe("טרם");
    expect(sheet.rows[0]?.boldRed).toBe(true);
    expect(sheet.rows[0]?.customerB).toBe("דוד כהן");
    expect(sheet.rows[0]?.eventDateI).toBe(formatSheetDate(startDate));

    // Edit occurrence #2 as a single custom exception (time 19:30, price 250)
    const occ1 = created.performances[0]!;
    const occ2 = created.performances[1]!;
    const occ3 = created.performances[2]!;
    const singleEditRes = await app.request(`/api/performances/${occ2.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event_time: "19:30", price_ils: 250 }),
    });
    expect(singleEditRes.status).toBe(200);
    const updatedOcc2 = (await singleEditRes.json()) as Performance;
    expect(updatedOcc2.series_exception).toBe(true);

    // Edit "this occurrence onwards" from occ1 -> change time to 18:00 and price to 220
    const onwardsRes = await app.request(`/api/recurring-series/${created.series.id}/from-date`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        from_date: occ1.event_date,
        event_time: "18:00",
        price_ils: 220,
      }),
    });
    expect(onwardsRes.status).toBe(200);

    // Verify occ1 and occ3 updated to 18:00 / 220, while custom exception occ2 preserved 19:30 / 250
    const allPerfs = await store.listPerformances({ customerId: student.id });
    expect(allPerfs.find((p) => p.id === occ1.id)?.event_time).toBe("18:00");
    expect(allPerfs.find((p) => p.id === occ1.id)?.price_ils).toBe(220);
    expect(allPerfs.find((p) => p.id === occ2.id)?.event_time).toBe("19:30");
    expect(allPerfs.find((p) => p.id === occ2.id)?.price_ils).toBe(250);
    expect(allPerfs.find((p) => p.id === occ3.id)?.event_time).toBe("18:00");
    // Sheet row for occ1 updated in place to 220
    expect(sheet.rows[0]?.grossD).toBe(220);

    // Mark occ1 manually paid in cash -> updates Sheet row to "שולם במזומן ..." + "להנפיק קבלה"
    const cashPayRes = await app.request(`/api/performances/${occ1.id}/payment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payment_status: "paid", payment_source: "manual_cash" }),
    });
    expect(cashPayRes.status).toBe(200);
    expect(sheet.rows[0]?.dateA).toContain("שולם במזומן");
    expect(sheet.rows[0]?.receiptG).toBe("להנפיק קבלה");
    expect(sheet.rows[0]?.boldRed).toBe(false);

    // Cancel series from occ1 onwards -> occ1 is already paid so it stays scheduled/paid, future unpaid occs canceled
    const cancelRes = await app.request(
      `/api/recurring-series/${created.series.id}/cancel-from-date`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ from_date: occ1.event_date }),
      },
    );
    expect(cancelRes.status).toBe(200);
    const afterCancel = await store.listPerformances({ customerId: student.id });
    expect(afterCancel.find((p) => p.id === occ1.id)?.status).toBe("scheduled");
    expect(afterCancel.find((p) => p.id === occ3.id)?.status).toBe("canceled");
    // Paid sheet row for occ1 is preserved!
    expect(sheet.rows).toHaveLength(1);
  });

  it("enforces internal secret, auto-matches 1:1 Sumit receipts, consolidates multi-lesson receipts, handles prepaid כרטיסייה credits & credit notes", async () => {
    const today = todayIso(TZ);

    // 1. Internal endpoint rejects wrong secret (401) and browser Origin (403)
    const unauthorizedRes = await app.request("/api/internal/sumit/receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": "wrong" },
      body: JSON.stringify({ receipts: [] }),
    });
    expect(unauthorizedRes.status).toBe(401);

    const browserOriginRes = await app.request("/api/internal/sumit/receipts", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example",
        "X-Internal-Secret": "test-secret-123",
      },
      body: JSON.stringify({ receipts: [] }),
    });
    expect(browserOriginRes.status).toBe(403);

    // Create student with parent payer_name
    const studentRes = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "ליאור שמש",
        payer_name: "רונית שמש",
        phone: "050-8887766",
        products: ["vocal_lesson"],
      }),
    });
    const student = (await studentRes.json()) as Customer;

    // Schedule 1 single lesson (auto-synced to Sheet as "טרם")
    const p1Res = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: today,
        event_time: "16:00",
        price_ils: 200,
      }),
    });
    const { performance: p1 } = (await p1Res.json()) as { performance: Performance };
    expect(sheet.rows).toHaveLength(1);
    expect(sheet.rows[0]?.dateA).toBe("טרם");

    // 2. Push deterministic 1:1 Sumit receipt from parent "רונית שמש" -> auto-matches & updates Sheet!
    const ingest1 = await app.request("/api/internal/sumit/receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": "test-secret-123" },
      body: JSON.stringify({
        receipts: [
          {
            doc_id: 9001,
            number: 101,
            date: today,
            customer: "רונית שמש",
            total_agorot: 20000,
            doc_type: 405,
            is_credit: false,
            items: [{ name: "שיעור פיתוח קול", quantity: 1, total: 20000 }],
          },
        ],
      }),
    });
    expect(ingest1.status).toBe(200);
    const ingest1Body = (await ingest1.json()) as { auto_matched: number };
    expect(ingest1Body.auto_matched).toBe(1);

    const p1After = await store.getPerformance(p1.id);
    expect(p1After.payment_status).toBe("paid");
    expect(p1After.payment_source).toBe("sumit");
    expect(sheet.rows).toHaveLength(1);
    expect(sheet.rows[0]?.dateA).toBe(formatSheetDate(today));
    expect(sheet.rows[0]?.receiptG).toBe("כן");
    expect(sheet.rows[0]?.boldRed).toBe(false);

    // 3. Schedule 2 more unpaid lessons, then receive a prepaid כרטיסייה of 4 lessons (720 ILS)
    const p2Res = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: shiftIsoDate(today, 3),
        price_ils: 180,
      }),
    });
    const { performance: p2 } = (await p2Res.json()) as { performance: Performance };
    const p3Res = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: shiftIsoDate(today, 10),
        price_ils: 180,
      }),
    });
    const { performance: p3 } = (await p3Res.json()) as { performance: Performance };
    // Now sheet has 1 paid row + 2 unpaid rows = 3 rows
    expect(sheet.rows).toHaveLength(3);

    nextAiSuggestion = {
      action: "prepaid_bundle",
      customer_id: student.id,
      performance_ids: [p2.id, p3.id],
      bundle_lesson_count: 4,
      confidence: "high",
      reason: "כרטיסייה של 4 שיעורים עבור ליאור שמש",
      sheet_title: "כרטיסייה 4 שיעורי פיתוח קול",
    };

    const ingestBundle = await app.request("/api/internal/sumit/receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": "test-secret-123" },
      body: JSON.stringify({
        receipts: [
          {
            doc_id: 9002,
            number: 102,
            date: today,
            customer: "רונית שמש",
            total_agorot: 72000,
            description: "כרטיסייה 4 שיעורים",
            doc_type: 405,
            is_credit: false,
            items: [{ name: "כרטיסייה 4 שיעורים", quantity: 1, total: 72000 }],
          },
        ],
      }),
    });
    expect(ingestBundle.status).toBe(200);
    const bundleBody = (await ingestBundle.json()) as { pending_review: number };
    expect(bundleBody.pending_review).toBe(1);

    // User approves the prepaid bundle resolution
    const resolveRes = await app.request("/api/sumit/receipts/9002/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "prepaid_bundle",
        customer_id: student.id,
        performance_ids: [p2.id, p3.id],
        bundle_lesson_count: 4,
        sheet_title: "כרטיסייה 4 שיעורי פיתוח קול",
      }),
    });
    expect(resolveRes.status).toBe(200);

    // Both unpaid rows deleted, replaced with 1 consolidated 720 ILS paid row -> total 2 rows in Sheet!
    expect(sheet.rows).toHaveLength(2);
    expect(sheet.rows[1]?.grossD).toBe(720);
    expect(sheet.rows[1]?.receiptG).toBe("כן");
    expect(sheet.rows[1]?.titleH).toBe("כרטיסייה 4 שיעורי פיתוח קול");

    // 4 lessons bought - 2 applied immediately = 2 prepaid credits left on student!
    const studentAfterBundle = await store.getCustomer(student.id);
    expect(studentAfterBundle.prepaid_lesson_credits).toBe(2);

    // Scheduling a 4th lesson auto-consumes 1 credit -> marked paid ("bundle"), NO duplicate Sheet row!
    const p4Res = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: shiftIsoDate(today, 17),
        price_ils: 180,
      }),
    });
    const { performance: p4, customer: updatedStudent } = (await p4Res.json()) as {
      performance: Performance;
      customer: Customer;
    };
    expect(p4.payment_status).toBe("paid");
    expect(p4.payment_source).toBe("bundle");
    expect(updatedStudent.prepaid_lesson_credits).toBe(1);
    expect(sheet.rows).toHaveLength(2); // still 2 rows, no duplicate!

    // 4. Credit note / refund creates refund_notice + notification without modifying Sheet
    const refundRes = await app.request("/api/internal/sumit/receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": "test-secret-123" },
      body: JSON.stringify({
        receipts: [
          {
            doc_id: 9003,
            number: 103,
            date: today,
            customer: "רונית שמש",
            total_agorot: 20000,
            doc_type: 330,
            is_credit: true,
            items: [{ name: "זיכוי", quantity: 1, total: 20000 }],
          },
        ],
      }),
    });
    expect(refundRes.status).toBe(200);
    const refundBody = (await refundRes.json()) as { refunds: number };
    expect(refundBody.refunds).toBe(1);
    const savedRefund = (await store.getSumitReceipt(9003)) as SumitReceiptRecord;
    expect(savedRefund.status).toBe("refund_notice");
    expect(sheet.rows).toHaveLength(2);
  });
});
