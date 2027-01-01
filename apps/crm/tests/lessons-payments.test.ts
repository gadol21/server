import crypto from "node:crypto";
import mysql from "mysql2/promise";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.js";
import {
  DEFAULT_GEMINI_MODEL,
  loadEnvConfig,
  resolveGeminiModel,
  type SmtpConfig,
} from "../src/server/config.js";
import { CrmStore } from "../src/server/db.js";
import {
  buildSheetRowDescriptor,
  findDynamicRowIndex,
  GoogleIncomeSheetClient,
  normalizeSheetDateCell,
  pickTemplateYearTab,
  sanitizeSheetText,
  type IncomeSheetClient,
  type SheetMarkPaidInput,
  type SheetPaidRowInput,
  type SheetPaidRowUpdateInput,
  type SheetRowLocator,
  type SheetUnpaidRowInput,
} from "../src/server/incomeSheet.js";
import {
  buildPaymentLinkPreview,
  computePendingPaymentReminders,
  resolvePaymentLink,
} from "../src/server/messaging.js";
import { FollowupScheduler } from "../src/server/scheduler.js";
import {
  createManualReceiptSchema,
  createPerformanceSchema,
  createRecurringSeriesSchema,
  productSchema,
  updateRecurringSeriesFromDateSchema,
} from "../src/server/schemas.js";
import { CrmService } from "../src/server/service.js";
import {
  normalizePaymentLinksByDuration,
  resolveProductPaymentLink,
} from "../src/shared/paymentLinks.js";
import {
  assessPendingReceiptForLesson,
  assessReceiptEventsAmountMismatch,
  doesPendingReceiptMatchCustomer,
  findPendingReceiptsForCustomer,
  formatReceiptNumberLabel,
  isManualReceipt,
  isPaymentRequestDoc,
  isSettleablePendingReceipt,
  pickDefaultPendingReceiptDocId,
  receiptToPaymentSource,
} from "../src/shared/pendingReceipts.js";
import {
  MANUAL_RECEIPT_DOC_ID_BASE,
  SUMIT_DOC_TYPE_PAYMENT_REQUEST,
} from "../src/shared/types.js";
import {
  findDeterministicMatch,
  GeminiReceiptAiCorrelator,
  runReceiptAiCorrelator,
  selectHighConfidenceAiAutoMatch,
  type IncomingSumitReceipt,
  type ReceiptAiCorrelator,
} from "../src/server/sumitCorrelator.js";
import { extractSheetYear, formatSheetDate, shiftIsoDate, todayIso } from "../src/server/time.js";
import type {
  Customer,
  Performance,
  RecurringLessonSeries,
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

interface RecordedSheetRow {
  tab: string;
  dateA: string;
  customerB: string;
  grossD: number | null;
  netE: number | null;
  paymentRequestF: string;
  receiptG: string;
  titleH: string;
  eventDateI: string;
  boldRed: boolean;
}

class RecordingIncomeSheet implements IncomeSheetClient {
  readonly enabled = true;
  tabs = new Map<string, RecordedSheetRow[]>();
  createdTabs: string[] = [];
  failNextError: string | null = null;

  reset() {
    this.tabs = new Map();
    this.createdTabs = [];
    this.failNextError = null;
  }

  private consumeFailureIfArmed() {
    if (this.failNextError) {
      const msg = this.failNextError;
      this.failNextError = null;
      throw new Error(msg);
    }
  }

  get rows(): RecordedSheetRow[] {
    return Array.from(this.tabs.values()).flat();
  }

  rowsIn(tab: string): RecordedSheetRow[] {
    return this.tabs.get(tab) ?? [];
  }

  private ensureTab(tab: string): RecordedSheetRow[] {
    let list = this.tabs.get(tab);
    if (!list) {
      list = [];
      this.tabs.set(tab, list);
      this.createdTabs.push(tab);
    }
    return list;
  }

  private findIdx(
    tab: string,
    locator: SheetRowLocator,
    opts: { unpaidOnly?: boolean; paidOnly?: boolean } | boolean,
  ): number {
    const list = this.tabs.get(tab);
    if (!list || list.length === 0) return -1;
    const matrix: string[][] = [
      ["התקבל לח' בתאריך", "שם הלקוח", "קבלה מנגן", "סכום ברוטו", "סכום נטו", "דרישה", "קבלה", "שם המופע", "תאריך המופע"],
      ...list.map((r) => [
        r.dateA,
        r.customerB,
        "",
        r.grossD === null ? "" : String(r.grossD),
        r.netE === null ? "" : String(r.netE),
        r.paymentRequestF,
        r.receiptG,
        r.titleH,
        r.eventDateI,
      ]),
    ];
    const resolvedOpts = typeof opts === "boolean" ? { unpaidOnly: opts } : opts;
    const rowIdx = findDynamicRowIndex(matrix, locator, new Set(), resolvedOpts);
    return rowIdx < 1 ? -1 : rowIdx - 1;
  }

  async appendUnpaidRow(row: SheetUnpaidRowInput): Promise<void> {
    this.consumeFailureIfArmed();
    this.ensureTab(row.tab).push({
      tab: row.tab,
      dateA: "טרם",
      customerB: row.customer,
      grossD: row.grossAmount,
      netE: row.netAmount,
      paymentRequestF: row.preservedColF ?? "",
      receiptG: row.preservedColG ?? "",
      titleH: row.title,
      eventDateI: row.eventDate,
      boldRed: true,
    });
  }

  async appendPaidRow(row: SheetPaidRowInput): Promise<void> {
    this.consumeFailureIfArmed();
    this.ensureTab(row.tab).push({
      tab: row.tab,
      dateA: row.receivedText,
      customerB: row.customer,
      grossD: row.grossAmount,
      netE: row.netAmount,
      paymentRequestF: row.preservedColF ?? "",
      receiptG: row.receiptIssued,
      titleH: row.title,
      eventDateI: row.eventDate,
      boldRed: false,
    });
  }

  async updateUnpaidRow(locator: SheetRowLocator, next: SheetUnpaidRowInput): Promise<boolean> {
    this.consumeFailureIfArmed();
    const srcIdx = this.findIdx(locator.tab, locator, true);
    if (locator.tab === next.tab) {
      if (srcIdx < 0) return false;
      const list = this.tabs.get(locator.tab)!;
      list[srcIdx] = {
        ...list[srcIdx]!,
        customerB: next.customer,
        grossD: next.grossAmount,
        netE: next.netAmount,
        titleH: next.title,
        eventDateI: next.eventDate,
      };
      return true;
    }

    const destIdx = this.findIdx(next.tab, locator, true);
    if (destIdx >= 0) {
      const destList = this.tabs.get(next.tab)!;
      destList[destIdx] = {
        ...destList[destIdx]!,
        customerB: next.customer,
        grossD: next.grossAmount,
        netE: next.netAmount,
        titleH: next.title,
        eventDateI: next.eventDate,
      };
    } else if (srcIdx >= 0) {
      const src = this.tabs.get(locator.tab)![srcIdx]!;
      await this.appendUnpaidRow({ ...next, preservedColF: src.paymentRequestF });
    } else {
      return false;
    }
    if (srcIdx >= 0) {
      this.tabs.get(locator.tab)!.splice(srcIdx, 1);
    }
    return true;
  }

  async updatePaidRow(locator: SheetRowLocator, next: SheetPaidRowUpdateInput): Promise<boolean> {
    this.consumeFailureIfArmed();
    const idx = this.findIdx(locator.tab, locator, { paidOnly: true });
    if (idx < 0) return false;
    const target = this.tabs.get(locator.tab)![idx]!;
    target.eventDateI = next.eventDate;
    if (next.title !== undefined) target.titleH = next.title;
    if (next.customer !== undefined) target.customerB = next.customer;
    return true;
  }

  async setPaymentRequestIssued(locator: SheetRowLocator, issued: string): Promise<boolean> {
    this.consumeFailureIfArmed();
    let idx = this.findIdx(locator.tab, locator, { unpaidOnly: true });
    if (idx < 0) {
      idx = this.findIdx(locator.tab, locator, {});
    }
    if (idx < 0) return false;
    this.tabs.get(locator.tab)![idx]!.paymentRequestF = issued;
    return true;
  }

  async markRowPaid(locator: SheetRowLocator, paid: SheetMarkPaidInput): Promise<boolean> {
    this.consumeFailureIfArmed();
    if (locator.tab === paid.targetTab) {
      const idx = this.findIdx(paid.targetTab, locator, true);
      if (idx < 0) return false;
      const target = this.tabs.get(paid.targetTab)![idx]!;
      target.dateA = paid.receivedText;
      if (paid.paymentRequestIssued) target.paymentRequestF = paid.paymentRequestIssued;
      target.receiptG = paid.receiptIssued;
      target.boldRed = false;
      if (paid.grossAmount !== undefined) target.grossD = paid.grossAmount;
      if (paid.netAmount !== undefined) target.netE = paid.netAmount;
      if (paid.customer !== undefined) target.customerB = paid.customer;
      if (paid.eventDate !== undefined) target.eventDateI = paid.eventDate;
      return true;
    }

    const srcIdx = this.findIdx(locator.tab, locator, true);
    const destIdx = this.findIdx(paid.targetTab, locator, true);
    if (destIdx >= 0) {
      const target = this.tabs.get(paid.targetTab)![destIdx]!;
      target.dateA = paid.receivedText;
      if (paid.paymentRequestIssued) target.paymentRequestF = paid.paymentRequestIssued;
      target.receiptG = paid.receiptIssued;
      target.boldRed = false;
      if (paid.grossAmount !== undefined) target.grossD = paid.grossAmount;
      if (paid.netAmount !== undefined) target.netE = paid.netAmount;
      if (paid.customer !== undefined) target.customerB = paid.customer;
      if (paid.eventDate !== undefined) target.eventDateI = paid.eventDate;
    } else if (srcIdx >= 0) {
      const src = this.tabs.get(locator.tab)![srcIdx]!;
      await this.appendPaidRow({
        tab: paid.targetTab,
        receivedText: paid.receivedText,
        customer: paid.customer ?? src.customerB,
        grossAmount: paid.grossAmount !== undefined ? paid.grossAmount : src.grossD,
        netAmount: paid.netAmount !== undefined ? paid.netAmount : src.netE,
        preservedColF: paid.paymentRequestIssued || src.paymentRequestF,
        receiptIssued: paid.receiptIssued || src.receiptG,
        title: paid.title ?? src.titleH,
        eventDate: paid.eventDate ?? src.eventDateI,
      });
    } else {
      return false;
    }

    if (srcIdx >= 0) {
      this.tabs.get(locator.tab)!.splice(srcIdx, 1);
    }
    return true;
  }

  async revertRowToUnpaid(locator: SheetRowLocator, next: SheetUnpaidRowInput): Promise<boolean> {
    this.consumeFailureIfArmed();
    const srcIdx = this.findIdx(locator.tab, locator, false);
    if (srcIdx < 0) return false;
    if (locator.tab === next.tab) {
      const list = this.tabs.get(locator.tab)!;
      list[srcIdx] = {
        ...list[srcIdx]!,
        dateA: "טרם",
        customerB: next.customer,
        grossD: next.grossAmount,
        netE: next.netAmount,
        receiptG: "",
        titleH: next.title,
        eventDateI: next.eventDate,
        boldRed: true,
      };
      return true;
    }
    await this.appendUnpaidRow(next);
    this.tabs.get(locator.tab)!.splice(srcIdx, 1);
    return true;
  }

  async deleteMatchingRows(locators: readonly SheetRowLocator[]): Promise<number> {
    this.consumeFailureIfArmed();
    let removed = 0;
    for (const loc of locators) {
      const idx = this.findIdx(loc.tab, loc, true);
      if (idx >= 0) {
        this.tabs.get(loc.tab)!.splice(idx, 1);
        removed += 1;
      }
    }
    return removed;
  }

  async deletePaidRow(
    locator: SheetRowLocator,
    opts: { receivedText: string; grossAmount?: number | null },
  ): Promise<boolean> {
    this.consumeFailureIfArmed();
    const list = this.tabs.get(locator.tab) ?? [];
    const targetReceived = opts.receivedText.trim().toLowerCase();
    if (!targetReceived || targetReceived === "טרם") return false;
    const targetCustomer = locator.customer.trim().toLowerCase();
    const targetDate = locator.date.trim().toLowerCase();
    const targetTitle = locator.title?.trim().toLowerCase() ?? "";
    const targetGross =
      typeof opts.grossAmount === "number" && Number.isFinite(opts.grossAmount)
        ? Math.round(opts.grossAmount * 100)
        : null;
    const candidates: number[] = [];
    const amountMatched: number[] = [];
    for (let i = 0; i < list.length; i += 1) {
      const r = list[i]!;
      if (r.dateA.trim().toLowerCase() !== targetReceived) continue;
      if (r.customerB.trim().toLowerCase() !== targetCustomer) continue;
      if (r.eventDateI.trim().toLowerCase() !== targetDate) continue;
      if (targetTitle && r.titleH.trim().toLowerCase() !== targetTitle) continue;
      candidates.push(i);
      if (targetGross !== null && r.grossD !== null && Math.round(r.grossD * 100) === targetGross) {
        amountMatched.push(i);
      }
    }
    const chosen = targetGross !== null && amountMatched.length > 0 ? amountMatched : candidates;
    if (chosen.length === 0) return false;
    if (!targetTitle && chosen.length > 1) return false;
    list.splice(chosen[chosen.length - 1]!, 1);
    return true;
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

function createEphemeralSaJson(email = "crm-test@example.iam.gserviceaccount.com"): string {
  const { privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  return JSON.stringify({ client_email: email, private_key: privateKey });
}

describe("Vocal lessons, payment reminders, Income Sheet, and Sumit correlation (unit)", () => {
  it("formats Income Sheet dates as D.M.YY, sanitizes formula prefixes, and protects paid rows from unpaid-only lookup", () => {
    expect(formatSheetDate("2026-04-06")).toBe("6.4.26");
    expect(formatSheetDate("2026-12-25")).toBe("25.12.26");
    expect(sanitizeSheetText("=SUM(A1:A5)")).toBe("'=SUM(A1:A5)");
    expect(sanitizeSheetText("+052-1234567")).toBe("'+052-1234567");
    expect(sanitizeSheetText("מאיה לוי")).toBe("מאיה לוי");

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

    // unpaidOnly=true NEVER matches settled row 2 (Col A = "5.4.26")
    expect(
      findDynamicRowIndex(
        sheetRows,
        { customer: "מאיה לוי", date: "5.4.26", title: "שיעור פיתוח קול מאיה לוי" },
        new Set(),
        { unpaidOnly: true },
      ),
    ).toBe(-1);

    // Never matches unrelated manually typed customer row
    expect(
      findDynamicRowIndex(sheetRows, {
        customer: "תלמיד אחר",
        date: "5.4.26",
      }),
    ).toBe(-1);

    // Date cell normalization matches Google Sheets auto-formatted date variants (leading zeros, 4-digit year, slashes, ISO, bidi marks)
    expect(normalizeSheetDateCell("06.04.2026")).toBe("6.4.26");
    expect(normalizeSheetDateCell("6.4.2026")).toBe("6.4.26");
    expect(normalizeSheetDateCell("06/04/2026")).toBe("6.4.26");
    expect(normalizeSheetDateCell("06.04.26")).toBe("6.4.26");
    expect(normalizeSheetDateCell("6/4/26")).toBe("6.4.26");
    expect(normalizeSheetDateCell("2026-04-06")).toBe("6.4.26");
    expect(normalizeSheetDateCell("\u200f06.04.2026\u200e")).toBe("6.4.26");

    const formattedSheetRows: string[][] = [
      ["התקבל לח' בתאריך", "שם הלקוח", "קבלה מנגן", "סכום ברוטו", "סכום נטו", "", "הנפקתי קבלה?", "שם המופע", "תאריך המופע"],
      ["טרם", "\u200fמאיה לוי", "", "200", "200", "", "", "שיעור פיתוח קול מאיה לוי", "06.04.2026"],
      ["05/04/2026", "מאיה לוי", "", "200", "200", "", "כן", "שיעור פיתוח קול מאיה לוי", "06/04/2026"],
    ];
    expect(
      findDynamicRowIndex(
        formattedSheetRows,
        { customer: "מאיה לוי", date: "6.4.26", title: "שיעור פיתוח קול מאיה לוי" },
        new Set(),
        { unpaidOnly: true },
      ),
    ).toBe(1);
    expect(
      findDynamicRowIndex(
        formattedSheetRows,
        { customer: "מאיה לוי", date: "6.4.26", title: "שיעור פיתוח קול מאיה לוי" },
        new Set(),
        { paidOnly: true },
      ),
    ).toBe(2);
  });

  it("creates missing year tabs dynamically, protects K2:L2 totals on Row 2 delete, expands grid capacity, serializes concurrent writes, and reverts cross-year paid rows", async () => {
    expect(extractSheetYear("2026-12-28")).toBe("2026");
    expect(extractSheetYear("2027-01-03T10:15:00")).toBe("2027");
    expect(extractSheetYear("8.12.26")).toBe("2026");
    expect(extractSheetYear("26.3.2027")).toBe("2027");
    expect(extractSheetYear("invalid")).toBeNull();

    expect(
      pickTemplateYearTab([
        { sheetId: 0, title: "2026", rightToLeft: false, rowCount: 1000 },
        { sheetId: 1496140444, title: "2027", rightToLeft: false, rowCount: 1000 },
        { sheetId: 99, title: "Notes", rightToLeft: false, rowCount: 1000 },
      ])?.title,
    ).toBe("2027");

    const saJson = createEphemeralSaJson();

    const tabsMeta: Array<{
      sheetId: number;
      title: string;
      rightToLeft?: boolean;
      gridProperties: { rowCount: number };
    }> = [
      { sheetId: 0, title: "2026", gridProperties: { rowCount: 3 } },
      { sheetId: 1496140444, title: "2027", gridProperties: { rowCount: 1000 } },
    ];
    const tabGrids: Record<string, string[][]> = {
      "2026": [
        ["התקבל לח' בתאריך", "שם הלקוח", "קבלה מנגן", "סכום ברוטו", "סכום נטו", "הנפקתי דרישת תשלום?", "הנפקתי קבלה?", "שם המופע", "תאריך המופע"],
        ["טרם", "בית אקשטיין", "קבלה-1", "1100", "1100", "כן", "", "מועדון אביב", "28.12.26"],
      ],
      "2027": [
        ["התקבל לח' בתאריך", "שם הלקוח", "קבלה מנגן", "סכום ברוטו", "סכום נטו", "הנפקתי דרישת תשלום?", "הנפקתי קבלה?", "שם המופע", "תאריך המופע"],
      ],
    };
    const tabTotals: Record<string, [string, string]> = {
      "2026": ["=Sum(D2:D)", "=SUM(E2:E)"],
      "2027": ["=Sum(D2:D)", "=SUM(E2:E)"],
    };
    const recordedBatchRequests: Array<Record<string, unknown>> = [];
    const recordedPutRanges: string[] = [];
    let nextSheetId = 2000;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url.includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "test-token", expires_in: 3600 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (url.includes("?fields=sheets.properties")) {
        return new Response(
          JSON.stringify({
            sheets: tabsMeta.map((s) => ({ properties: s })),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.includes(":batchUpdate")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          requests: Array<Record<string, unknown>>;
        };
        const replies: Array<Record<string, unknown>> = [];
        for (const req of body.requests) {
          recordedBatchRequests.push(req);
          if ("addSheet" in req) {
            const props = (req.addSheet as { properties: { title: string; rightToLeft?: boolean } })
              .properties;
            const createdId = nextSheetId++;
            tabsMeta.push({
              sheetId: createdId,
              title: props.title,
              rightToLeft: props.rightToLeft,
              gridProperties: { rowCount: 1000 },
            });
            tabGrids[props.title] = [[...tabGrids["2027"]![0]!]];
            tabTotals[props.title] = ["=Sum(D2:D)", "=SUM(E2:E)"];
            replies.push({
              addSheet: {
                properties: {
                  sheetId: createdId,
                  title: props.title,
                  gridProperties: { rowCount: 1000 },
                },
              },
            });
          } else if ("appendDimension" in req) {
            const ad = req.appendDimension as { sheetId: number; length: number };
            const tab = tabsMeta.find((s) => s.sheetId === ad.sheetId)!;
            tab.gridProperties.rowCount += ad.length;
            replies.push({});
          } else if ("deleteRange" in req) {
            const dr = req.deleteRange as {
              range: {
                sheetId: number;
                startRowIndex: number;
                endRowIndex: number;
              };
            };
            const tab = tabsMeta.find((s) => s.sheetId === dr.range.sheetId)!;
            tabGrids[tab.title]!.splice(
              dr.range.startRowIndex,
              dr.range.endRowIndex - dr.range.startRowIndex,
            );
            // Simulate Google Sheets shifting/corrupting K2:L2 when Row 2 (index 1) is deleted!
            if (dr.range.startRowIndex <= 1 && dr.range.endRowIndex > 1) {
              tabTotals[tab.title] = ["=Sum(D3:D)", "=SUM(E3:E)"];
            }
            replies.push({});
          } else {
            replies.push({});
          }
        }
        return new Response(JSON.stringify({ replies }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (url.includes("/values/") && method === "PUT") {
        const match = /\/values\/([^?]+)/.exec(url);
        const decodedRange = decodeURIComponent(match![1]!);
        recordedPutRanges.push(decodedRange);
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          values: Array<Array<string | number>>;
        };
        const totalsMatch = /^'([^']+)'!K2:L2$/.exec(decodedRange);
        if (totalsMatch) {
          const tab = totalsMatch[1]!;
          tabTotals[tab] = [String(body.values[0]![0] ?? ""), String(body.values[0]![1] ?? "")];
          return new Response(JSON.stringify({ updatedRange: decodedRange }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        const partialMatch = /^'([^']+)'!([A-I])(\d+)(?::([A-I])(\d+))?$/.exec(decodedRange);
        const tab = partialMatch![1]!;
        const startCol = partialMatch![2]!.charCodeAt(0) - "A".charCodeAt(0);
        const rowNum = Number(partialMatch![3]!);
        const grid = tabGrids[tab]!;
        while (grid.length < rowNum) grid.push([]);
        const rowVals = body.values[0]!.map((v) => String(v));
        if (startCol === 0 && rowVals.length === 9) {
          grid[rowNum - 1] = rowVals;
        } else {
          const existing = [...(grid[rowNum - 1] ?? [])];
          for (let i = 0; i < rowVals.length; i += 1) {
            existing[startCol + i] = rowVals[i]!;
          }
          grid[rowNum - 1] = existing;
        }
        return new Response(JSON.stringify({ updatedRange: decodedRange }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (url.includes("/values/") && method === "GET") {
        const match = /\/values\/([^?]+)/.exec(url);
        const decodedRange = decodeURIComponent(match![1]!);
        const totalsMatch = /^'([^']+)'!K2:L2$/.exec(decodedRange);
        if (totalsMatch) {
          const tab = totalsMatch[1]!;
          return new Response(JSON.stringify({ values: [tabTotals[tab] ?? ["", ""]] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        const tabMatch = /^'([^']+)'!/.exec(decodedRange);
        const tab = tabMatch![1]!;
        return new Response(JSON.stringify({ values: tabGrids[tab] ?? [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      throw new Error(`Unexpected mockFetch call: ${method} ${url}`);
    };

    const client = new GoogleIncomeSheetClient(
      { serviceAccountRaw: saJson, sheetId: "sheet-123" },
      mockFetch,
    );

    // 1. Cross-year settlement: Dec 2026 unpaid row settles on 5.1.28 -> dynamically creates "2028"
    //    cloned from highest year tab "2027", preserves Col C & F, writes paid row into "2028" at A2:I2,
    //    deletes row 2 from "2026" using A:I-scoped deleteRange, AND restores K2:L2 totals formulas!
    const moved = await client.markRowPaid(
      { tab: "2026", customer: "בית אקשטיין", date: "28.12.26", title: "מועדון אביב" },
      {
        targetTab: "2028",
        receivedText: "5.1.28",
        receiptIssued: "כן",
        grossAmount: 1100,
        netAmount: 1100,
      },
    );
    expect(moved).toBe(true);
    expect(tabsMeta.map((s) => s.title)).toContain("2028");

    // Verify "2028" cloned row 1 headers, K2:M2 totals, and column widths from "2027" (sheetId 1496140444).
    const copyPastes = recordedBatchRequests.filter((r) => "copyPaste" in r);
    expect(copyPastes).toHaveLength(3);
    expect(
      copyPastes.every(
        (r) =>
          (r.copyPaste as { source: { sheetId: number } }).source.sheetId === 1496140444,
      ),
    ).toBe(true);

    // Verify deterministic PUT on '2028'!A2:I2 and K2:L2 formula restore on '2026'!
    expect(recordedPutRanges).toContain("'2028'!A2:I2");
    expect(recordedPutRanges).toContain("'2026'!K2:L2");
    expect(tabTotals["2026"]).toEqual(["=Sum(D2:D)", "=SUM(E2:E)"]);

    // Verify source row was removed from "2026" using A:I-scoped deleteRange (NOT full-row deleteDimension).
    const deleteRanges = recordedBatchRequests.filter((r) => "deleteRange" in r);
    expect(deleteRanges).toHaveLength(1);
    expect(deleteRanges[0]!.deleteRange).toMatchObject({
      range: {
        sheetId: 0,
        startRowIndex: 1,
        endRowIndex: 2,
        startColumnIndex: 0,
        endColumnIndex: 9,
      },
      shiftDimension: "ROWS",
    });
    expect(recordedBatchRequests.some((r) => "deleteDimension" in r)).toBe(false);

    // Verify final grids: "2026" has only header row left; "2028" has the paid row with preserved Col C & F!
    expect(tabGrids["2026"]).toHaveLength(1);
    expect(tabGrids["2028"]).toHaveLength(2);
    expect(tabGrids["2028"]![1]).toEqual([
      "5.1.28",
      "בית אקשטיין",
      "קבלה-1",
      "1100",
      "1100",
      "כן",
      "כן",
      "מועדון אביב",
      "28.12.26",
    ]);

    // 2. Paid-row immunity: deleteMatchingRows must NEVER delete settled row in "2028"!
    const deletedCount = await client.deleteMatchingRows([
      { tab: "2028", customer: "בית אקשטיין", date: "28.12.26", title: "מועדון אביב" },
    ]);
    expect(deletedCount).toBe(0);
    expect(tabGrids["2028"]).toHaveLength(2);

    // 3. revertRowToUnpaid moves the cross-year paid row back to "2026" as "טרם" and preserves Col C & F!
    const reverted = await client.revertRowToUnpaid(
      { tab: "2028", customer: "בית אקשטיין", date: "28.12.26", title: "מועדון אביב" },
      {
        tab: "2026",
        customer: "בית אקשטיין",
        grossAmount: 1100,
        netAmount: 1100,
        title: "מועדון אביב",
        eventDate: "28.12.26",
      },
    );
    expect(reverted).toBe(true);
    expect(tabGrids["2028"]).toHaveLength(1);
    expect(tabGrids["2026"]).toHaveLength(2);
    expect(tabGrids["2026"]![1]).toEqual([
      "טרם",
      "בית אקשטיין",
      "קבלה-1",
      "1100",
      "1100",
      "כן",
      "",
      "מועדון אביב",
      "28.12.26",
    ]);

    // 3b. deletePaidRow refuses to delete unpaid ("טרם") rows and deletes exact matching paid rows only!
    expect(
      await client.deletePaidRow(
        { tab: "2026", customer: "בית אקשטיין", date: "28.12.26", title: "מועדון אביב" },
        { receivedText: "טרם" },
      ),
    ).toBe(false);
    await client.appendPaidRow({
      tab: "2028",
      receivedText: "15.1.28",
      customer: "רונית שמש",
      grossAmount: 510,
      netAmount: 510,
      receiptIssued: "כן",
      title: "נועה שמש – כרטיסיית 3 שיעורי פיתוח קול",
      eventDate: "15.1.28",
    });
    expect(tabGrids["2028"]).toHaveLength(2);
    // Mismatched receivedText does not delete
    expect(
      await client.deletePaidRow(
        {
          tab: "2028",
          customer: "רונית שמש",
          date: "15.1.28",
          title: "נועה שמש – כרטיסיית 3 שיעורי פיתוח קול",
        },
        { receivedText: "16.1.28" },
      ),
    ).toBe(false);
    // Exact match deletes the paid row cleanly
    expect(
      await client.deletePaidRow(
        {
          tab: "2028",
          customer: "רונית שמש",
          date: "15.1.28",
          title: "נועה שמש – כרטיסיית 3 שיעורי פיתוח קול",
        },
        { receivedText: "15.1.28" },
      ),
    ).toBe(true);
    expect(tabGrids["2028"]).toHaveLength(1);

    // Pre-refactor paid row with legacy title is still deleted when (receivedText, customer, date) is unique
    await client.appendPaidRow({
      tab: "2028",
      receivedText: "20.1.28",
      customer: "מתנ״ס מרכז",
      grossAmount: 2500,
      netAmount: 2500,
      receiptIssued: "כן",
      title: "היכל התרבות",
      eventDate: "20.1.28",
    });
    expect(
      await client.deletePaidRow(
        {
          tab: "2028",
          customer: "מתנ״ס מרכז",
          date: "20.1.28",
          title: "שירה בציבור מתנ״ס מרכז – היכל התרבות",
        },
        { receivedText: "20.1.28" },
      ),
    ).toBe(true);
    expect(tabGrids["2028"]).toHaveLength(1);

    // Ambiguous multi-row fallback (two paid rows on same customer/date/receivedText, neither matching title) refuses to delete
    await client.appendPaidRow({
      tab: "2028",
      receivedText: "21.1.28",
      customer: "מתנ״ס מרכז",
      grossAmount: 2000,
      netAmount: 2000,
      receiptIssued: "כן",
      title: "אירוע א",
      eventDate: "21.1.28",
    });
    await client.appendPaidRow({
      tab: "2028",
      receivedText: "21.1.28",
      customer: "מתנ״ס מרכז",
      grossAmount: 2500,
      netAmount: 2500,
      receiptIssued: "כן",
      title: "אירוע ב",
      eventDate: "21.1.28",
    });
    expect(
      await client.deletePaidRow(
        {
          tab: "2028",
          customer: "מתנ״ס מרכז",
          date: "21.1.28",
          title: "כותרת אחרת",
        },
        { receivedText: "21.1.28" },
      ),
    ).toBe(false);
    expect(tabGrids["2028"]).toHaveLength(3);
    // Exact title still disambiguates and cleans up both rows cleanly
    expect(
      await client.deletePaidRow(
        { tab: "2028", customer: "מתנ״ס מרכז", date: "21.1.28", title: "אירוע ב" },
        { receivedText: "21.1.28" },
      ),
    ).toBe(true);
    expect(
      await client.deletePaidRow(
        { tab: "2028", customer: "מתנ״ס מרכז", date: "21.1.28", title: "אירוע א" },
        { receivedText: "21.1.28" },
      ),
    ).toBe(true);
    expect(tabGrids["2028"]).toHaveLength(1);

    // 4. Concurrent writes serialize via writeLock AND auto-expand rowCount (> 3 triggers appendDimension)!
    await Promise.all([
      client.appendUnpaidRow({
        tab: "2026",
        customer: "תלמיד א",
        grossAmount: 200,
        netAmount: 200,
        title: "=שיעור 1",
        eventDate: "1.3.26",
      }),
      client.appendUnpaidRow({
        tab: "2026",
        customer: "תלמיד ב",
        grossAmount: 200,
        netAmount: 200,
        title: "+שיעור 2",
        eventDate: "2.3.26",
      }),
    ]);
    // Header + reverted row + 2 concurrent appended rows = 4 rows (none overwritten!)
    expect(tabGrids["2026"]).toHaveLength(4);
    expect(tabGrids["2026"]![2]![1]).toBe("תלמיד א");
    expect(tabGrids["2026"]![2]![7]).toBe("'=שיעור 1"); // formula injection sanitized!
    expect(tabGrids["2026"]![3]![1]).toBe("תלמיד ב");
    expect(tabGrids["2026"]![3]![7]).toBe("'+שיעור 2");
    expect(recordedBatchRequests.some((r) => "appendDimension" in r)).toBe(true);

    // 5. updateUnpaidRow matches rows even when Google Sheets reformats Col I as DD.MM.YYYY / DD/MM/YYYY!
    tabGrids["2026"]![2]![8] = "01.03.2026";
    const updatedFormattedUnpaid = await client.updateUnpaidRow(
      { tab: "2026", customer: "תלמיד א", date: "1.3.26", title: "=שיעור 1" },
      {
        tab: "2026",
        customer: "תלמיד א",
        grossAmount: 200,
        netAmount: 200,
        title: "שיעור 1",
        eventDate: "8.3.26",
      },
    );
    expect(updatedFormattedUnpaid).toBe(true);
    expect(tabGrids["2026"]![2]![8]).toBe("8.3.26");

    // 6. updatePaidRow updates Col I (and optionally Col H) on settled rows without touching Col A, C, D, E, F, G!
    await client.appendPaidRow({
      tab: "2028",
      receivedText: "05/01/2028",
      customer: "דנה כהן",
      grossAmount: 250,
      netAmount: 250,
      receiptIssued: "כן",
      title: "שיעור פיתוח קול דנה כהן",
      eventDate: "04/01/2028",
      preservedColC: "נגן-7",
      preservedColF: "נשלח",
    });
    const updatedPaidDate = await client.updatePaidRow(
      { tab: "2028", customer: "דנה כהן", date: "4.1.28", title: "שיעור פיתוח קול דנה כהן" },
      { eventDate: "11.1.28" },
    );
    expect(updatedPaidDate).toBe(true);
    expect(recordedPutRanges).toContain("'2028'!I2");
    expect(tabGrids["2028"]![1]).toEqual([
      "05/01/2028",
      "דנה כהן",
      "נגן-7",
      "250",
      "250",
      "נשלח",
      "כן",
      "שיעור פיתוח קול דנה כהן",
      "11.1.28",
    ]);
    // updatePaidRow refuses to touch unpaid ("טרם") rows
    expect(
      await client.updatePaidRow(
        { tab: "2026", customer: "תלמיד א", date: "8.3.26", title: "שיעור 1" },
        { eventDate: "15.3.26" },
      ),
    ).toBe(false);
    expect(tabGrids["2026"]![2]![8]).toBe("8.3.26");
  });

  it("formats actionable Hebrew errors for Google Sheets HTTP 403/404/429 and Gemini AI failures", async () => {
    const saEmail = "crm-sheets@my-proj.iam.gserviceaccount.com";
    const saJson = createEphemeralSaJson(saEmail);

    const makeErrorClient = (status: number, body: string) =>
      new GoogleIncomeSheetClient({ serviceAccountRaw: saJson, sheetId: "sheet-123" }, async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("oauth2.googleapis.com/token")) {
          return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 });
        }
        return new Response(body, { status });
      });

    await expect(
      makeErrorClient(403, JSON.stringify({ error: { message: "The caller does not have permission" } })).appendUnpaidRow({
        tab: "2026",
        customer: "דנה",
        grossAmount: 200,
        netAmount: 200,
        title: "שיעור",
        eventDate: "1.5.26",
      }),
    ).rejects.toThrow(saEmail);

    await expect(
      makeErrorClient(404, JSON.stringify({ error: { message: "Requested entity was not found." } })).appendUnpaidRow({
        tab: "2026",
        customer: "דנה",
        grossAmount: 200,
        netAmount: 200,
        title: "שיעור",
        eventDate: "1.5.26",
      }),
    ).rejects.toThrow("INCOME_SHEET_ID");

    await expect(
      makeErrorClient(429, JSON.stringify({ error: { message: "Quota exceeded" } })).appendUnpaidRow({
        tab: "2026",
        customer: "דנה",
        grossAmount: 200,
        netAmount: 200,
        title: "שיעור",
        eventDate: "1.5.26",
      }),
    ).rejects.toThrow("429");

    // Gemini AI failure returns descriptive Hebrew diagnostics instead of crashing or silently hiding cause
    const failingGemini = new GeminiReceiptAiCorrelator(
      { apiKey: "bad-key", model: DEFAULT_GEMINI_MODEL },
      async () =>
        new Response(JSON.stringify({ error: { message: "API key not valid" } }), { status: 403 }),
    );
    const diag = await runReceiptAiCorrelator(
      failingGemini,
      {
        doc_id: 1,
        number: 1,
        date: "2026-05-01",
        customer: "לקוח",
        total_agorot: 20000,
        doc_type: 405,
        is_credit: false,
        items: [],
      },
      [],
      [],
      makeTestConfig(),
    );
    expect(diag.suggestion).toBeNull();
    expect(diag.error).toContain("GEMINI_API_KEY");
  });

  it("calls Gemini Interactions API v1 with structured JSON schema and parses model_output steps", async () => {
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const correlator = new GeminiReceiptAiCorrelator(
      { apiKey: "test-secret-key", model: "models/gemini-3.5-flash-lite" },
      async (input, init) => {
        capturedUrl = typeof input === "string" ? input : input.toString();
        capturedHeaders = Object.fromEntries(new Headers(init?.headers).entries());
        capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            id: "v1_int_123",
            status: "completed",
            steps: [
              { type: "thought", signature: "sig_1", summary: [{ type: "text", text: "matching parent to child" }] },
              {
                type: "model_output",
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      action: "match_events",
                      customer_id: 10,
                      performance_ids: [101, 999],
                      bundle_lesson_count: null,
                      confidence: "high",
                      reason: "הורה משלם עבור שני שיעורים של נועה",
                      sheet_title: null,
                    }),
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    );

    const customer: Customer = {
      id: 10,
      full_name: "נועה ישראלי",
      role: "",
      id_number: "",
      phone: "052-1111111",
      email: "noa@example.com",
      address: "",
      city: "",
      region: "",
      organization: "",
      status: "in_process",
      products: ["vocal_lesson"],
      next_contact_date: null,
      notes: "",
      followup_due_at: null,
      followup_sent_at: null,
      created_at: "2026-05-01T10:00:00",
      tags: "",
      source: "manual",
      payer_name: "דנה ישראלי",
      lesson_default_price_ils: 200,
    };
    const unpaidLesson: Performance = {
      id: 101,
      customer_id: 10,
      customer_name: "נועה ישראלי",
      customer_payer_name: "דנה ישראלי",
      customer_organization: "",
      customer_phone: "052-1111111",
      product_key: "vocal_lesson",
      event_kind: "lesson",
      event_date: "2026-05-02",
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

    const outcome = await runReceiptAiCorrelator(
      correlator,
      {
        doc_id: 55,
        number: 5501,
        date: "2026-05-01",
        customer: "דנה ישראלי",
        total_agorot: 20000,
        doc_type: 405,
        is_credit: false,
        items: [],
      },
      [customer],
      [unpaidLesson],
      makeTestConfig(),
    );

    expect(capturedUrl).toBe("https://generativelanguage.googleapis.com/v1/interactions");
    expect(capturedUrl).not.toContain("test-secret-key");
    expect(capturedHeaders["x-goog-api-key"]).toBe("test-secret-key");
    expect(capturedHeaders["api-revision"]).toBe("2026-05-20");
    expect(capturedBody.model).toBe("gemini-3.5-flash-lite");
    expect(capturedBody.store).toBe(false);
    expect(typeof capturedBody.system_instruction).toBe("string");
    expect(capturedBody.generation_config).toEqual({ thinking_level: "medium" });
    expect(capturedBody.response_format).toMatchObject({
      type: "text",
      mime_type: "application/json",
      schema: { type: "object" },
    });

    expect(outcome.error).toBeNull();
    expect(outcome.suggestion).toEqual({
      action: "match_events",
      customer_id: 10,
      performance_ids: [101], // hallucinated ID 999 filtered out
      bundle_lesson_count: null,
      confidence: "high",
      reason: "הורה משלם עבור שני שיעורים של נועה",
      sheet_title: undefined,
    });
  });

  it("defaults GEMINI_MODEL to gemini-3.5-flash-lite and upgrades deprecated gemini-2.5-flash-lite", () => {
    expect(DEFAULT_GEMINI_MODEL).toBe("gemini-3.5-flash-lite");
    expect(resolveGeminiModel("")).toBe("gemini-3.5-flash-lite");
    expect(resolveGeminiModel("gemini-2.5-flash-lite")).toBe("gemini-3.5-flash-lite");
    expect(resolveGeminiModel("models/gemini-2.5-flash-lite")).toBe("gemini-3.5-flash-lite");
    expect(resolveGeminiModel("models/gemini-3.5-flash-lite")).toBe("gemini-3.5-flash-lite");
    expect(resolveGeminiModel("gemini-helium")).toBe("gemini-helium");

    const cfgDefault = loadEnvConfig({
      MYSQL_URL: "mysql://root:pass@127.0.0.1:3306/crm",
      GEMINI_API_KEY: "key-123",
    });
    expect(cfgDefault.gemini?.model).toBe("gemini-3.5-flash-lite");

    const cfgDeprecated = loadEnvConfig({
      MYSQL_URL: "mysql://root:pass@127.0.0.1:3306/crm",
      GEMINI_API_KEY: "key-123",
      GEMINI_MODEL: "gemini-2.5-flash-lite",
    });
    expect(cfgDeprecated.gemini?.model).toBe("gemini-3.5-flash-lite");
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

  it("resolves duration-specific payment links (45 vs 60 min) with fallback to default payment_link and validates via productSchema", () => {
    expect(
      normalizePaymentLinksByDuration({
        " 60 ": "  https://app.sumit.co.il/pay/60  ",
        "45": "https://app.sumit.co.il/pay/45",
        "10": "https://app.sumit.co.il/pay/too-short",
        abc: "https://app.sumit.co.il/pay/invalid",
        "90": "   ",
      }),
    ).toEqual({
      "45": "https://app.sumit.co.il/pay/45",
      "60": "https://app.sumit.co.il/pay/60",
    });

    const cfg = makeTestConfig();
    cfg.products.vocal_lesson = {
      ...cfg.products.vocal_lesson!,
      payment_link: "https://app.sumit.co.il/pay/default",
      payment_links_by_duration: {
        "45": "https://app.sumit.co.il/pay/vocal-45",
        "60": "https://app.sumit.co.il/pay/vocal-60",
      },
    };

    expect(resolveProductPaymentLink(cfg.products.vocal_lesson, 45)).toEqual({
      link: "https://app.sumit.co.il/pay/vocal-45",
      matchedDuration: 45,
    });
    expect(resolveProductPaymentLink(cfg.products.vocal_lesson, 60)).toEqual({
      link: "https://app.sumit.co.il/pay/vocal-60",
      matchedDuration: 60,
    });
    expect(resolveProductPaymentLink(cfg.products.vocal_lesson, 30)).toEqual({
      link: "https://app.sumit.co.il/pay/default",
      matchedDuration: null,
    });

    const today = todayIso(TZ);
    const tomorrow = shiftIsoDate(today, 1);
    const lesson45: Performance = {
      id: 101,
      customer_id: 1,
      customer_name: "נועה",
      customer_organization: "",
      customer_phone: "052-1234567",
      product_key: "vocal_lesson",
      event_kind: "lesson",
      event_date: tomorrow,
      event_time: "16:00",
      duration_minutes: 45,
      location: "סטודיו",
      price_ils: 180,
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
    const lesson60: Performance = { ...lesson45, id: 102, duration_minutes: 60, price_ils: 240 };
    const lesson30: Performance = { ...lesson45, id: 103, duration_minutes: 30, price_ils: 140 };
    const unlinkedLesson60: Performance = {
      ...lesson60,
      id: 104,
      product_key: null,
    };

    expect(buildPaymentLinkPreview(lesson45, cfg).payment_link).toBe(
      "https://app.sumit.co.il/pay/vocal-45",
    );
    expect(buildPaymentLinkPreview(lesson60, cfg).payment_link).toBe(
      "https://app.sumit.co.il/pay/vocal-60",
    );
    expect(buildPaymentLinkPreview(lesson30, cfg).payment_link).toBe(
      "https://app.sumit.co.il/pay/default",
    );
    expect(resolvePaymentLink(unlinkedLesson60, cfg)).toBe("");

    // Payment reminders also resolve per-product duration link
    const reminders = computePendingPaymentReminders([lesson45, lesson60, lesson30], cfg, today);
    expect(reminders.find((r) => r.performance_id === 101)?.payment_link).toBe(
      "https://app.sumit.co.il/pay/vocal-45",
    );
    expect(reminders.find((r) => r.performance_id === 102)?.payment_link).toBe(
      "https://app.sumit.co.il/pay/vocal-60",
    );
    expect(reminders.find((r) => r.performance_id === 103)?.payment_link).toBe(
      "https://app.sumit.co.il/pay/default",
    );

    // Product with ONLY duration-based links (blank default payment_link)
    cfg.products.vocal_lesson = { ...cfg.products.vocal_lesson!, payment_link: "" };
    expect(resolvePaymentLink(lesson60, cfg)).toBe("https://app.sumit.co.il/pay/vocal-60");
    expect(resolvePaymentLink(unlinkedLesson60, cfg)).toBe("");
    expect(resolvePaymentLink(lesson30, cfg)).toBe("");

    // Zod productSchema validation
    const validParsed = productSchema.parse({
      title: "שיעור פיתוח קול",
      email_subject: "נושא",
      email_body: "תוכן",
      kind: "lesson",
      payment_links_by_duration: {
        "60": " https://app.sumit.co.il/pay/60 ",
        "45": "https://app.sumit.co.il/pay/45",
      },
    });
    expect(validParsed.payment_links_by_duration).toEqual({
      "45": "https://app.sumit.co.il/pay/45",
      "60": "https://app.sumit.co.il/pay/60",
    });

    expect(
      productSchema.safeParse({
        title: "שיעור",
        email_subject: "נושא",
        email_body: "תוכן",
        payment_links_by_duration: { "10": "https://app.sumit.co.il/pay/10" },
      }).success,
    ).toBe(false);

    expect(
      productSchema.safeParse({
        title: "שיעור",
        email_subject: "נושא",
        email_body: "תוכן",
        payment_links_by_duration: { "45": "javascript:alert(1)" },
      }).success,
    ).toBe(false);
  });

  it("matches deterministic 1:1 Sumit receipts (including parent payer_name and mixed-price events) and defers bundles/ambiguities to AI", () => {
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

    // Mixed-price events (200 ILS lesson + 1100 ILS performance): 1100 ILS receipt MUST still auto-match performance!
    const perfEvent: Performance = {
      ...unpaidPerf,
      id: 52,
      event_kind: "performance",
      event_date: "2026-05-14",
      price_ils: 1100,
    };
    const perfReceipt: IncomingSumitReceipt = {
      doc_id: 1003,
      number: 503,
      date: "2026-05-14",
      customer: "שרה אברהמי",
      total_agorot: 110000,
      doc_type: 405,
      is_credit: false,
      items: [{ name: "הופעה", quantity: 1, total: 110000 }],
    };
    const mixedMatch = findDeterministicMatch(perfReceipt, customers, [unpaidPerf, perfEvent]);
    expect(mixedMatch.matched).toBe(true);
    expect(mixedMatch.performance?.id).toBe(52);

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

    // Weekly/multiple unpaid lessons with same price within ±14 days -> auto-matches the chronologically first one in window
    const lastWeekUnpaid: Performance = { ...unpaidPerf, id: 49, event_date: "2026-05-05" }; // -7 days (earliest in window)
    const nextWeekUnpaid: Performance = { ...unpaidPerf, id: 51, event_date: "2026-05-19" }; // +7 days
    const weeklyMatch = findDeterministicMatch(exactReceipt, customers, [
      nextWeekUnpaid,
      unpaidPerf,
      lastWeekUnpaid,
    ]);
    expect(weeklyMatch.matched).toBe(true);
    expect(weeklyMatch.performance?.id).toBe(49);
    expect(weeklyMatch.reason).toBe("earliest_unpaid_lesson_in_window");

    // When last week is already paid, auto-matches today's lesson (May 12) instead of next week (May 19)
    const todayWeeklyMatch = findDeterministicMatch(exactReceipt, customers, [nextWeekUnpaid, unpaidPerf]);
    expect(todayWeeklyMatch.matched).toBe(true);
    expect(todayWeeklyMatch.performance?.id).toBe(50);
    expect(todayWeeklyMatch.reason).toBe("earliest_unpaid_lesson_in_window");

    // If the student has any unpaid lesson > 14 days in the past, require manual approval (single or weekly)
    const overdueUnpaidLesson: Performance = { ...unpaidPerf, id: 48, event_date: "2026-04-27" }; // -15 days
    const overdueSingle = findDeterministicMatch(exactReceipt, customers, [overdueUnpaidLesson, unpaidPerf]);
    expect(overdueSingle.matched).toBe(false);
    expect(overdueSingle.customer_id).toBe(1);
    expect(overdueSingle.reason).toBe("overdue_unpaid_lesson_requires_approval");

    const overdueWeekly = findDeterministicMatch(exactReceipt, customers, [
      overdueUnpaidLesson,
      lastWeekUnpaid,
      unpaidPerf,
      nextWeekUnpaid,
    ]);
    expect(overdueWeekly.matched).toBe(false);
    expect(overdueWeekly.customer_id).toBe(1);
    expect(overdueWeekly.reason).toBe("overdue_unpaid_lesson_requires_approval");

    // An unpaid lesson exactly 14 days in the past is still within the ±14 day window -> auto-matches it
    const boundaryUnpaidLesson: Performance = { ...unpaidPerf, id: 47, event_date: "2026-04-28" }; // -14 days
    const boundaryMatch = findDeterministicMatch(exactReceipt, customers, [boundaryUnpaidLesson, unpaidPerf]);
    expect(boundaryMatch.matched).toBe(true);
    expect(boundaryMatch.performance?.id).toBe(47);

    // Two unpaid events of any kind with same price -> auto-matches earliest unpaid in window (FIFO)
    const secondPerfEvent: Performance = { ...perfEvent, id: 53, event_date: "2026-05-20" };
    const multiPerf = findDeterministicMatch(perfReceipt, customers, [secondPerfEvent, perfEvent]);
    expect(multiPerf.matched).toBe(true);
    expect(multiPerf.performance?.id).toBe(perfEvent.id);
    expect(multiPerf.reason).toBe("earliest_unpaid_lesson_in_window");

    // Overdue (>14 days) debt guardrail applies universally to non-lesson events too
    const overduePerfEvent: Performance = { ...perfEvent, id: 54, event_date: "2026-04-20" };
    const overduePerfRes = findDeterministicMatch(perfReceipt, customers, [overduePerfEvent, perfEvent]);
    expect(overduePerfRes.matched).toBe(false);
    expect(overduePerfRes.reason).toBe("overdue_unpaid_lesson_requires_approval");

    // Sheet row descriptor uses payer_name if set, formats date as D.M.YY,
    // and includes both customer name and optional location for all events.
    const desc = buildSheetRowDescriptor(unpaidPerf, cfg);
    expect(desc.customer).toBe("שרה אברהמי");
    expect(desc.date).toBe("12.5.26");
    expect(desc.amount).toBe(200);
    expect(desc.title).toContain(unpaidPerf.customer_name);

    const descWithLocation = buildSheetRowDescriptor(
      { ...unpaidPerf, location: "זום" },
      cfg,
    );
    expect(descWithLocation.title).toBe(`${desc.title} – זום`);

    const perfDescWithLocation = buildSheetRowDescriptor(
      { ...perfEvent, location: "אולם התרבות" },
      cfg,
    );
    expect(perfDescWithLocation.title).toContain(perfEvent.customer_name);
    expect(perfDescWithLocation.title).toContain("אולם התרבות");
  });

  it("selectHighConfidenceAiAutoMatch auto-matches only high-confidence match_events with exact price sum", () => {
    const makePerf = (overrides: Partial<Performance> = {}): Performance => ({
      id: 101,
      customer_id: 7,
      customer_name: "תמר ברקת",
      customer_organization: "",
      customer_phone: "050-0000000",
      customer_payer_name: "יעל סהר ברקת",
      customer_payer_phone: "050-1111111",
      customer_payer_email: "",
      product_key: "vocal_lesson",
      event_kind: "lesson",
      event_date: "2026-12-31",
      event_time: "17:00",
      duration_minutes: 45,
      location: "",
      price_ils: 180,
      status: "scheduled",
      notes: "",
      google_event_id: null,
      google_synced_at: null,
      reminder_sent_at: null,
      thank_you_sent_at: null,
      skip_automations: false,
      series_id: null,
      series_original_date: null,
      series_exception: false,
      payment_status: "unpaid",
      payment_source: "none",
      created_at: "2026-12-01T10:00:00",
      updated_at: null,
      ...overrides,
    });

    const lesson1 = makePerf({ id: 101, event_date: "2026-12-24", price_ils: 180 });
    const lesson2 = makePerf({ id: 102, event_date: "2026-12-31", price_ils: 180 });
    const otherStudentLesson = makePerf({ id: 103, customer_id: 8, event_date: "2026-12-31", price_ils: 180 });
    const unpricedLesson = makePerf({ id: 104, event_date: "2026-12-31", price_ils: null });
    const paidLesson = makePerf({ id: 105, event_date: "2026-12-17", price_ils: 180, payment_status: "paid" });
    const canceledLesson = makePerf({ id: 106, event_date: "2026-12-20", price_ils: 180, status: "canceled" });

    const singleReceipt: IncomingSumitReceipt = {
      doc_id: 2001,
      number: 40119,
      date: "2026-12-31",
      customer: "יעל סער ברקת",
      total_agorot: 18000,
      doc_type: 2,
      is_credit: false,
      items: [{ name: "שיעור פיתוח קול פרטי 45 דקות", quantity: 1, total: 180 }],
    };

    // High confidence + exact single-event amount -> eligible
    const singleAuto = selectHighConfidenceAiAutoMatch(
      singleReceipt,
      {
        action: "match_events",
        customer_id: 7,
        performance_ids: [102],
        bundle_lesson_count: null,
        confidence: "high",
        reason: "התאמה לפי וריאציית כתיב סער/סהר ברקת",
      },
      [lesson1, lesson2],
    );
    expect(singleAuto?.customer_id).toBe(7);
    expect(singleAuto?.performances.map((p) => p.id)).toEqual([102]);

    // High confidence + exact multi-event sum (unsorted input IDs sorted chronologically) -> eligible
    const multiReceipt: IncomingSumitReceipt = { ...singleReceipt, doc_id: 2002, total_agorot: 36000 };
    const multiAuto = selectHighConfidenceAiAutoMatch(
      multiReceipt,
      {
        action: "match_events",
        customer_id: null,
        performance_ids: [102, 101, 102],
        bundle_lesson_count: null,
        confidence: "high",
        reason: "תשלום עבור שני שיעורים",
      },
      [lesson2, lesson1],
    );
    expect(multiAuto?.customer_id).toBe(7);
    expect(multiAuto?.performances.map((p) => p.id)).toEqual([101, 102]);

    // Medium/low confidence -> rejected
    expect(
      selectHighConfidenceAiAutoMatch(
        singleReceipt,
        {
          action: "match_events",
          customer_id: 7,
          performance_ids: [102],
          bundle_lesson_count: null,
          confidence: "medium",
          reason: "אפשרי",
        },
        [lesson2],
      ),
    ).toBeNull();

    // Non-match_events actions (e.g. prepaid_bundle, append_sheet) -> rejected even when high
    expect(
      selectHighConfidenceAiAutoMatch(
        multiReceipt,
        {
          action: "prepaid_bundle",
          customer_id: 7,
          performance_ids: [101, 102],
          bundle_lesson_count: 2,
          confidence: "high",
          reason: "כרטיסייה",
        },
        [lesson1, lesson2],
      ),
    ).toBeNull();

    // Receipt amount mismatch -> rejected
    expect(
      selectHighConfidenceAiAutoMatch(
        { ...singleReceipt, total_agorot: 20000 },
        {
          action: "match_events",
          customer_id: 7,
          performance_ids: [102],
          bundle_lesson_count: null,
          confidence: "high",
          reason: "סכום שונה",
        },
        [lesson2],
      ),
    ).toBeNull();

    // Event with null price -> rejected
    expect(
      selectHighConfidenceAiAutoMatch(
        singleReceipt,
        {
          action: "match_events",
          customer_id: 7,
          performance_ids: [104],
          bundle_lesson_count: null,
          confidence: "high",
          reason: "ללא מחיר",
        },
        [unpricedLesson],
      ),
    ).toBeNull();

    // Paid, canceled, or unknown event -> rejected
    for (const badId of [105, 106, 999]) {
      expect(
        selectHighConfidenceAiAutoMatch(
          singleReceipt,
          {
            action: "match_events",
            customer_id: 7,
            performance_ids: [badId],
            bundle_lesson_count: null,
            confidence: "high",
            reason: "אירוע לא זמין",
          },
          [lesson1, paidLesson, canceledLesson],
        ),
      ).toBeNull();
    }

    // Cross-customer events or customer_id mismatch -> rejected
    expect(
      selectHighConfidenceAiAutoMatch(
        multiReceipt,
        {
          action: "match_events",
          customer_id: 7,
          performance_ids: [102, 103],
          bundle_lesson_count: null,
          confidence: "high",
          reason: "שני לקוחות",
        },
        [lesson2, otherStudentLesson],
      ),
    ).toBeNull();
    expect(
      selectHighConfidenceAiAutoMatch(
        singleReceipt,
        {
          action: "match_events",
          customer_id: 99,
          performance_ids: [102],
          bundle_lesson_count: null,
          confidence: "high",
          reason: "לקוח לא תואם",
        },
        [lesson2],
      ),
    ).toBeNull();

    // Credit note -> rejected
    expect(
      selectHighConfidenceAiAutoMatch(
        { ...singleReceipt, is_credit: true },
        {
          action: "match_events",
          customer_id: 7,
          performance_ids: [102],
          bundle_lesson_count: null,
          confidence: "high",
          reason: "זיכוי",
        },
        [lesson2],
      ),
    ).toBeNull();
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
  let nextAiError: string | null = null;
  let baseDbName = "";
  let rootConn: mysql.Connection;

  const mockAiCorrelator: ReceiptAiCorrelator = {
    async suggest() {
      return nextAiSuggestion;
    },
    async suggestWithDiagnostics() {
      return { suggestion: nextAiSuggestion, error: nextAiError };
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
    await service.awaitPendingSeriesSync();
    sheet.reset();
    nextAiSuggestion = null;
    nextAiError = null;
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
        payer_phone: "052-5551122",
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

    // Wait for background Google Sheets sync triggered by the HTTP route
    await service.awaitPendingSeriesSync();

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
    await service.awaitPendingSeriesSync();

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

    // Cancel series from occ1 onwards -> occ1 is already paid so it stays scheduled/paid, future unpaid occs deleted
    const cancelRes = await app.request(
      `/api/recurring-series/${created.series.id}/cancel-from-date`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ from_date: occ1.event_date }),
      },
    );
    expect(cancelRes.status).toBe(200);
    await service.awaitPendingSeriesSync();
    await store.ensureSeriesHorizon();
    const afterCancel = await store.listPerformances({ customerId: student.id });
    expect(afterCancel.find((p) => p.id === occ1.id)?.status).toBe("scheduled");
    expect(afterCancel.find((p) => p.id === occ2.id)).toBeUndefined();
    expect(afterCancel.find((p) => p.id === occ3.id)).toBeUndefined();
    expect(afterCancel).toHaveLength(1);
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
        payer_phone: "050-8887766",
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

  it("routes Income Sheet rows by payment/receipt calendar year and moves entries across year tabs when settled or rescheduled", async () => {
    const custRes = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "מרכז קהילתי הרצליה",
        phone: "054-1112233",
        products: ["vocal_lesson"],
      }),
    });
    expect(custRes.status).toBe(200);
    const customer = (await custRes.json()) as Customer;

    // 1. Dec 2026 event starts unpaid ("טרם") in tab "2026", then settles via Jan 2027 Sumit receipt -> moves to "2027"
    const decPerfRes = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: customer.id,
        event_kind: "performance",
        event_date: "2026-12-28",
        price_ils: 1100,
        location: "הרצליה",
      }),
    });
    const { performance: decPerf } = (await decPerfRes.json()) as { performance: Performance };
    expect(decPerf.sheet_row_tab).toBe("2026");
    expect(sheet.rowsIn("2026")).toHaveLength(1);
    expect(sheet.rowsIn("2027")).toHaveLength(0);

    const janReceiptRes = await app.request("/api/internal/sumit/receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": "test-secret-123" },
      body: JSON.stringify({
        receipts: [
          {
            doc_id: 9501,
            number: 501,
            date: "2027-01-05",
            customer: "מרכז קהילתי הרצליה",
            total_agorot: 110000,
            doc_type: 405,
            is_credit: false,
            items: [{ name: "הופעה", quantity: 1, total: 110000 }],
          },
        ],
      }),
    });
    expect(janReceiptRes.status).toBe(200);
    expect(((await janReceiptRes.json()) as { auto_matched: number }).auto_matched).toBe(1);

    const decPerfAfter = await store.getPerformance(decPerf.id);
    expect(decPerfAfter.sheet_row_tab).toBe("2027");
    expect(sheet.rowsIn("2026")).toHaveLength(0);
    expect(sheet.rowsIn("2027")).toHaveLength(1);
    expect(sheet.rowsIn("2027")[0]?.dateA).toBe("5.1.27");
    expect(sheet.rowsIn("2027")[0]?.eventDateI).toBe("28.12.26");
    expect(sheet.rowsIn("2027")[0]?.receiptG).toBe("כן");

    // 2. Jan 2027 lesson starts unpaid in "2027", then pre-paid in cash on 2026-12-29 -> moves back to "2026"
    const janLessonRes = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: customer.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: "2027-01-04",
        price_ils: 200,
      }),
    });
    const { performance: janLesson } = (await janLessonRes.json()) as { performance: Performance };
    expect(janLesson.sheet_row_tab).toBe("2027");
    expect(sheet.rowsIn("2027")).toHaveLength(2);

    const cashPrepayRes = await app.request(`/api/performances/${janLesson.id}/payment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        payment_status: "paid",
        payment_source: "manual_cash",
        paid_at: "2026-12-29",
      }),
    });
    expect(cashPrepayRes.status).toBe(200);
    const janLessonAfter = await store.getPerformance(janLesson.id);
    expect(janLessonAfter.sheet_row_tab).toBe("2026");
    expect(sheet.rowsIn("2027")).toHaveLength(1); // only decPerf remains in 2027
    expect(sheet.rowsIn("2026")).toHaveLength(1); // janLesson moved to 2026!
    expect(sheet.rowsIn("2026")[0]?.dateA).toBe("שולם במזומן 29.12.26");
    expect(sheet.rowsIn("2026")[0]?.eventDateI).toBe("4.1.27");

    // 3. Unpaid Dec 2026 lesson rescheduled to Jan 2027 -> moves unpaid "טרם" row from "2026" to "2027"
    const reschedRes = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: customer.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: "2026-12-30",
        price_ils: 200,
      }),
    });
    const { performance: reschedLesson } = (await reschedRes.json()) as { performance: Performance };
    expect(reschedLesson.sheet_row_tab).toBe("2026");
    expect(sheet.rowsIn("2026")).toHaveLength(2);

    const moveDateRes = await app.request(`/api/performances/${reschedLesson.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event_date: "2027-01-08" }),
    });
    expect(moveDateRes.status).toBe(200);
    const reschedAfter = await store.getPerformance(reschedLesson.id);
    expect(reschedAfter.sheet_row_tab).toBe("2027");
    expect(sheet.rowsIn("2026")).toHaveLength(1);
    expect(sheet.rowsIn("2027")).toHaveLength(2);
    expect(sheet.rowsIn("2027")[1]?.dateA).toBe("טרם");
    expect(sheet.rowsIn("2027")[1]?.eventDateI).toBe("8.1.27");

    // 4. Multi-lesson Sumit receipt dated Jan 2027 covering 1 unpaid lesson in "2026" + 1 unpaid lesson in "2027"
    //    deletes unpaid rows from BOTH tabs and appends 1 consolidated paid row into "2027"!
    const decLesson2Res = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: customer.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: "2026-12-31",
        price_ils: 200,
      }),
    });
    const { performance: decLesson2 } = (await decLesson2Res.json()) as { performance: Performance };
    expect(sheet.rowsIn("2026")).toHaveLength(2); // janLesson (paid) + decLesson2 (unpaid)
    expect(sheet.rowsIn("2027")).toHaveLength(2); // decPerf (paid) + reschedLesson (unpaid)

    await app.request("/api/internal/sumit/receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": "test-secret-123" },
      body: JSON.stringify({
        receipts: [
          {
            doc_id: 9502,
            number: 502,
            date: "2027-01-12",
            customer: "מרכז קהילתי הרצליה",
            total_agorot: 40000,
            doc_type: 405,
            is_credit: false,
            items: [{ name: "2 שיעורי פיתוח קול", quantity: 1, total: 40000 }],
          },
        ],
      }),
    });

    const multiResolveRes = await app.request("/api/sumit/receipts/9502/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "match_events",
        performance_ids: [decLesson2.id, reschedLesson.id],
        sheet_title: "2 שיעורי פיתוח קול דצמבר-ינואר",
      }),
    });
    expect(multiResolveRes.status).toBe(200);

    // Unpaid rows removed from BOTH "2026" and "2027", and 1 consolidated paid row added to "2027"!
    expect(sheet.rowsIn("2026")).toHaveLength(1); // only janLesson (paid)
    expect(sheet.rowsIn("2027")).toHaveLength(2); // decPerf (paid) + consolidated 400 ILS row (paid)
    expect(sheet.rowsIn("2027")[1]).toMatchObject({
      tab: "2027",
      dateA: "12.1.27",
      grossD: 400,
      receiptG: "כן",
      titleH: "2 שיעורי פיתוח קול דצמבר-ינואר",
    });
  });

  it("refunds prepaid bundle credits on cancel, delete, payment revert, and cancel-from-date without losing credits", async () => {
    const custRes = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "נועם רז",
        phone: "054-2223344",
        products: ["vocal_lesson"],
      }),
    });
    const student = (await custRes.json()) as Customer;
    await store.adjustCustomerPrepaidCredits(student.id, 3);

    // 1. Create 1st lesson -> auto-consumes 1 credit (2 remaining)
    const l1Res = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: "2026-06-10",
        price_ils: 200,
      }),
    });
    const { performance: l1 } = (await l1Res.json()) as { performance: Performance };
    expect(l1.payment_status).toBe("paid");
    expect(l1.payment_source).toBe("bundle");
    expect((await store.getCustomer(student.id)).prepaid_lesson_credits).toBe(2);

    // Cancel l1 -> soft-cancels lesson (keeps history record) AND refunds +1 credit (back to 3)
    const cancelL1Res = await app.request(`/api/performances/${l1.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "canceled" }),
    });
    expect(cancelL1Res.status).toBe(200);
    const canceledL1 = (await cancelL1Res.json()) as Performance & {
      refunded_credit?: boolean;
    };
    expect(canceledL1.status).toBe("canceled");
    expect(canceledL1.refunded_credit).toBe(true);
    expect(canceledL1.payment_status).toBe("unpaid");
    expect(canceledL1.payment_source).toBe("none");
    expect((await store.getCustomer(student.id)).prepaid_lesson_credits).toBe(3);
    expect((await store.listPerformances({ customerId: student.id })).find((p) => p.id === l1.id)?.status).toBe(
      "canceled",
    );

    // Permanently deleting already-canceled l1 succeeds (200) and must NOT double-refund!
    const delCanceledRes = await app.request(`/api/performances/${l1.id}`, { method: "DELETE" });
    expect(delCanceledRes.status).toBe(200);
    const delCanceledBody = (await delCanceledRes.json()) as { ok: boolean; refunded_credit?: boolean };
    expect(delCanceledBody.refunded_credit).toBeUndefined();
    expect((await store.getCustomer(student.id)).prepaid_lesson_credits).toBe(3);

    // 2. Create l2 (consumes 1 -> 2 left) and delete directly -> refunds +1 (back to 3)
    const l2Res = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: "2026-06-12",
        price_ils: 200,
      }),
    });
    const { performance: l2 } = (await l2Res.json()) as { performance: Performance };
    expect((await store.getCustomer(student.id)).prepaid_lesson_credits).toBe(2);

    const delL2Res = await app.request(`/api/performances/${l2.id}`, { method: "DELETE" });
    const delL2Body = (await delL2Res.json()) as { ok: boolean; refunded_credit?: boolean };
    expect(delL2Body.refunded_credit).toBe(true);
    expect((await store.getCustomer(student.id)).prepaid_lesson_credits).toBe(3);

    // 3. Create l3 (consumes 1 -> 2 left) and revert payment to unpaid -> refunds +1 (back to 3) and adds "טרם" row to Sheet
    const l3Res = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: "2026-06-15",
        price_ils: 200,
      }),
    });
    const { performance: l3 } = (await l3Res.json()) as { performance: Performance };
    expect((await store.getCustomer(student.id)).prepaid_lesson_credits).toBe(2);
    expect(sheet.rows).toHaveLength(0);

    const revertL3Res = await app.request(`/api/performances/${l3.id}/payment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payment_status: "unpaid" }),
    });
    const revertL3Body = (await revertL3Res.json()) as Performance & { refunded_credit?: boolean };
    expect(revertL3Body.refunded_credit).toBe(true);
    expect((await store.getCustomer(student.id)).prepaid_lesson_credits).toBe(3);
    expect(sheet.rows).toHaveLength(1);
    expect(sheet.rows[0]?.dateA).toBe("טרם");

    // 4. Create weekly series while student has 3 credits -> first 3 occurrences consume bundle credits;
    //    cancel-from-date deletes all 4 AND refunds all 3 credits!
    const seriesRes = await app.request("/api/recurring-series", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        product_key: "vocal_lesson",
        start_date: "2026-07-05",
        end_date: "2026-07-26",
        event_time: "17:00",
        price_ils: 200,
      }),
    });
    const createdSeries = (await seriesRes.json()) as {
      series: { id: number };
      performances: Performance[];
    };
    expect(createdSeries.performances).toHaveLength(4);
    expect(createdSeries.performances.filter((p) => p.payment_source === "bundle")).toHaveLength(3);
    expect((await store.getCustomer(student.id)).prepaid_lesson_credits).toBe(0);

    const cancelSeriesRes = await app.request(
      `/api/recurring-series/${createdSeries.series.id}/cancel-from-date`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ from_date: "2026-07-05" }),
      },
    );
    expect(cancelSeriesRes.status).toBe(200);
    const cancelSeriesBody = (await cancelSeriesRes.json()) as {
      canceledCount: number;
      refundedCredits: number;
    };
    expect(cancelSeriesBody.canceledCount).toBe(4);
    expect(cancelSeriesBody.refundedCredits).toBe(3);
    expect((await store.getCustomer(student.id)).prepaid_lesson_credits).toBe(3);
    const remainingSeriesLessons = (await store.listPerformances({ customerId: student.id })).filter(
      (p) => p.series_id === createdSeries.series.id,
    );
    expect(remainingSeriesLessons).toHaveLength(0);
  });

  it("handles full Sheet transition matrix (paid->unpaid cross-year revert, unpaid->waived->unpaid, deleteCustomer unpaid cleanup)", async () => {
    const custRes = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "אביטל אור",
        phone: "052-9991100",
        products: ["vocal_lesson"],
      }),
    });
    const customer = (await custRes.json()) as Customer;

    // Dec 2026 event -> paid in Jan 2027 -> reverted back to unpaid -> moves back to "2026" as "טרם"!
    const p1Res = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: customer.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: "2026-12-28",
        price_ils: 200,
      }),
    });
    const { performance: p1 } = (await p1Res.json()) as { performance: Performance };
    expect(sheet.rowsIn("2026")).toHaveLength(1);

    await app.request(`/api/performances/${p1.id}/payment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payment_status: "paid", payment_source: "manual", paid_at: "2027-01-03" }),
    });
    expect(sheet.rowsIn("2026")).toHaveLength(0);
    expect(sheet.rowsIn("2027")).toHaveLength(1);

    await app.request(`/api/performances/${p1.id}/payment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payment_status: "unpaid" }),
    });
    expect(sheet.rowsIn("2027")).toHaveLength(0);
    expect(sheet.rowsIn("2026")).toHaveLength(1);
    expect(sheet.rowsIn("2026")[0]?.dateA).toBe("טרם");
    expect(sheet.rowsIn("2026")[0]?.receiptG).toBe("");

    // "waived" status is no longer supported and is rejected with 400 (leaving the "טרם" row untouched)
    const waivedRes = await app.request(`/api/performances/${p1.id}/payment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payment_status: "waived" }),
    });
    expect(waivedRes.status).toBe(400);
    expect(sheet.rowsIn("2026")).toHaveLength(1);

    // Add a second PAID lesson for the same customer, then delete customer:
    // unpaid "טרם" row is removed from Sheet, while settled/paid row is preserved!
    const p2Res = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: customer.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: "2026-12-20",
        price_ils: 200,
      }),
    });
    const { performance: p2 } = (await p2Res.json()) as { performance: Performance };
    await app.request(`/api/performances/${p2.id}/payment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payment_status: "paid", payment_source: "manual", paid_at: "2026-12-20" }),
    });
    expect(sheet.rowsIn("2026")).toHaveLength(2);

    const delCustRes = await app.request(`/api/customers/${customer.id}`, { method: "DELETE" });
    expect(delCustRes.status).toBe(200);
    expect(sheet.rowsIn("2026")).toHaveLength(1);
    expect(sheet.rowsIn("2026")[0]?.dateA).toContain("שולם");
  });

  it("shifts recurring series forward (Sat->Sun +1 day, target_date), updates customized anchor occurrence, and validates dates", async () => {
    const custRes = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ full_name: "גיא מלמד", products: ["vocal_lesson"] }),
    });
    const student = (await custRes.json()) as Customer;

    // Invalid end_date < start_date rejected with descriptive Hebrew 400 error
    const badSeriesRes = await app.request("/api/recurring-series", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        start_date: "2026-08-15",
        end_date: "2026-08-01",
      }),
    });
    expect(badSeriesRes.status).toBe(400);
    expect(((await badSeriesRes.json()) as { error: string }).error).toContain("תאריך הסיום");

    // 2026-08-01 is Saturday (weekday 6)
    const seriesRes = await app.request("/api/recurring-series", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        product_key: "vocal_lesson",
        start_date: "2026-08-01",
        end_date: "2026-08-29",
        event_time: "10:00",
        price_ils: 200,
      }),
    });
    expect(seriesRes.status).toBe(201);
    const { series, performances } = (await seriesRes.json()) as {
      series: { id: number; weekday: number };
      performances: Performance[];
    };
    expect(series.weekday).toBe(6);
    expect(performances.map((p) => p.event_date)).toEqual([
      "2026-08-01",
      "2026-08-08",
      "2026-08-15",
      "2026-08-22",
      "2026-08-29",
    ]);

    // Customize occurrence #2 (2026-08-08) AND occurrence #3 (2026-08-15) as single exceptions
    await app.request(`/api/performances/${performances[1]!.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event_time: "11:30" }),
    });
    await app.request(`/api/performances/${performances[2]!.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event_time: "12:45" }),
    });

    // Move "this occurrence onwards" from Sat 2026-08-08 -> Sun 2026-08-09 via target_date (weekday 0):
    // Must shift +1 day forward (NOT -6 days backward), MUST update anchor occ #2 despite prior exception,
    // and MUST preserve later custom exception occ #3!
    const shiftRes = await app.request(`/api/recurring-series/${series.id}/from-date`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        from_date: "2026-08-08",
        target_date: "2026-08-09",
        weekday: 0,
        event_time: "16:00",
        end_date: "2026-09-06",
      }),
    });
    expect(shiftRes.status).toBe(200);

    const after = await store.listPerformances({ customerId: student.id });
    const byId = new Map(after.map((p) => [p.id, p]));
    expect(byId.get(performances[0]!.id)?.event_date).toBe("2026-08-01"); // earlier unchanged
    expect(byId.get(performances[1]!.id)?.event_date).toBe("2026-08-09"); // anchor shifted +1 to Sunday!
    expect(byId.get(performances[1]!.id)?.event_time).toBe("16:00");
    expect(byId.get(performances[2]!.id)?.event_date).toBe("2026-08-15"); // later exception untouched!
    expect(byId.get(performances[2]!.id)?.event_time).toBe("12:45");
    expect(byId.get(performances[3]!.id)?.event_date).toBe("2026-08-23"); // shifted +1 to Sunday!
  });

  it("enforces Sumit resolution guards, prevents data loss on Sheet outages, surfaces sheet_warning + alerts, and counts refund_notice in state", async () => {
    const cust1Res = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ full_name: "עדי לוי", products: ["vocal_lesson"] }),
    });
    const cust1 = (await cust1Res.json()) as Customer;
    const cust2Res = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ full_name: "יעל כהן", products: ["vocal_lesson"] }),
    });
    const cust2 = (await cust2Res.json()) as Customer;

    // 1. Sheet failure during createPerformance saves DB row, returns sheet_warning, and adds unread error alert!
    sheet.failNextError = "אין הרשאת עריכה (HTTP 403)";
    const createFailSheetRes = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: cust1.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: "2026-09-01",
        price_ils: 200,
      }),
    });
    expect(createFailSheetRes.status).toBe(201);
    const createdFail = (await createFailSheetRes.json()) as {
      performance: Performance;
      sheet_warning?: string;
    };
    expect(createdFail.sheet_warning).toContain("HTTP 403");
    const alertsAfterFail = await store.listUnreadNotifications();
    expect(alertsAfterFail.some((n) => n.kind === "error" && n.text.includes("HTTP 403"))).toBe(true);

    // Create 2 normal synced unpaid lessons for cust1 and 1 for cust2
    const p1Res = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: cust1.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: "2026-09-08",
        price_ils: 200,
      }),
    });
    const { performance: p1 } = (await p1Res.json()) as { performance: Performance };
    const p2Res = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: cust1.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: "2026-09-15",
        price_ils: 200,
      }),
    });
    const { performance: p2 } = (await p2Res.json()) as { performance: Performance };
    const pOtherRes = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: cust2.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: "2026-09-10",
        price_ils: 200,
      }),
    });
    const { performance: pOther } = (await pOtherRes.json()) as { performance: Performance };

    // 2. Gemini AI failure during ingest records descriptive resolution_note on pending_review receipt
    nextAiError = "מפתח Gemini לא תקין (HTTP 403)";
    await app.request("/api/internal/sumit/receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": "test-secret-123" },
      body: JSON.stringify({
        receipts: [
          {
            doc_id: 9801,
            number: 801,
            date: "2026-09-15",
            customer: "עדי לוי",
            total_agorot: 40000,
            doc_type: 405,
            is_credit: false,
            items: [{ name: "2 שיעורים", quantity: 1, total: 40000 }],
          },
          {
            doc_id: 9802,
            number: 802,
            date: "2026-09-15",
            customer: "עדי לוי",
            total_agorot: 20000,
            doc_type: 330,
            is_credit: true,
            items: [{ name: "זיכוי", quantity: 1, total: 20000 }],
          },
        ],
      }),
    });

    const pendingReceipt = (await store.getSumitReceipt(9801))!;
    expect(pendingReceipt.status).toBe("pending_review");
    expect(pendingReceipt.resolution_note).toContain("מפתח Gemini לא תקין");

    // GET /api/state includes BOTH pending_review AND refund_notice in pending_sumit_receipts!
    const stateRes = await app.request("/api/state");
    const stateBody = (await stateRes.json()) as { pending_sumit_receipts: SumitReceiptRecord[] };
    expect(stateBody.pending_sumit_receipts.map((r) => r.doc_id).sort()).toEqual([9801, 9802]);

    // 3. Guard: refund_notice rejects non-ignore action (400)
    const badRefundAction = await app.request("/api/sumit/receipts/9802/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "append_sheet" }),
    });
    expect(badRefundAction.status).toBe(400);

    // 4. Guard: prepaid_bundle rejects events belonging to another student (400)
    const crossStudentBundle = await app.request("/api/sumit/receipts/9801/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "prepaid_bundle",
        customer_id: cust1.id,
        performance_ids: [pOther.id],
        bundle_lesson_count: 2,
      }),
    });
    expect(crossStudentBundle.status).toBe(400);

    // 5. ZERO DATA LOSS: if Google Sheets appendPaidRow fails during multi-lesson resolve,
    //    returns HTTP 502, keeps receipt pending_review, does NOT delete old "טרם" rows or mark lessons paid!
    expect(sheet.rowsIn("2026")).toHaveLength(3); // p1, p2, pOther
    sheet.failNextError = "חריגה זמנית (HTTP 429)";
    const failResolveRes = await app.request("/api/sumit/receipts/9801/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "match_events",
        performance_ids: [p1.id, p2.id],
        sheet_title: "2 שיעורים לעדי",
      }),
    });
    expect(failResolveRes.status).toBe(502);
    expect(((await failResolveRes.json()) as { error: string }).error).toContain("HTTP 429");
    expect((await store.getSumitReceipt(9801))?.status).toBe("pending_review");
    expect((await store.getPerformance(p1.id)).payment_status).toBe("unpaid");
    expect(sheet.rowsIn("2026")).toHaveLength(3); // NO rows deleted!

    // Retrying after Sheet recovers succeeds cleanly!
    const okResolveRes = await app.request("/api/sumit/receipts/9801/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "match_events",
        performance_ids: [p1.id, p2.id],
        sheet_title: "2 שיעורים לעדי",
      }),
    });
    expect(okResolveRes.status).toBe(200);
    expect((await store.getSumitReceipt(9801))?.status).toBe("approved");
    expect(sheet.rowsIn("2026")).toHaveLength(2); // pOther (unpaid) + consolidated 400 ILS paid row

    // 6. Guard: double-resolve returns HTTP 409!
    const dupResolveRes = await app.request("/api/sumit/receipts/9801/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "match_events",
        performance_ids: [pOther.id],
      }),
    });
    expect(dupResolveRes.status).toBe(409);

    // 7. Guard: DELETE /api/performances/:id forwards sheet_warning if Sheet cleanup fails
    sheet.failNextError = "שגיאת רשת זמנית";
    const delWarnRes = await app.request(`/api/performances/${pOther.id}`, { method: "DELETE" });
    expect(delWarnRes.status).toBe(200);
    const delWarnBody = (await delWarnRes.json()) as { ok: boolean; sheet_warning?: string };
    expect(delWarnBody.sheet_warning).toContain("שגיאת רשת זמנית");
  });

  it("routes all communications (WhatsApp, offer email, follow-up, payment link, payment reminders) and Sumit matching to payer contact", async () => {
    const today = todayIso("Asia/Jerusalem");
    const tomorrow = shiftIsoDate(today, 1);

    // 1. Create student with blank student phone/email but full payer contact details
    const createRes = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "אורי לוי",
        phone: "",
        email: "",
        payer_name: "מיכל לוי",
        payer_phone: "054-7778899",
        payer_email: "michal.payer@example.com",
        products: ["vocal_lesson"],
      }),
    });
    expect(createRes.status).toBe(200);
    const student = (await createRes.json()) as Customer;
    expect(student.payer_name).toBe("מיכל לוי");
    expect(student.payer_phone).toBe("054-7778899");
    expect(student.payer_email).toBe("michal.payer@example.com");

    // 2. Customer WhatsApp preview routes both name and phone to payer
    const waPreviewRes = await app.request(`/api/customers/${student.id}/whatsapp-preview`);
    expect(waPreviewRes.status).toBe(200);
    const waPreview = (await waPreviewRes.json()) as {
      customer_name: string;
      phone: string;
      phone_digits: string;
      text: string;
      url: string;
    };
    expect(waPreview.customer_name).toBe("מיכל לוי");
    expect(waPreview.phone).toBe("054-7778899");
    expect(waPreview.phone_digits).toBe("972547778899");
    expect(waPreview.text).toContain("מיכל");
    expect(waPreview.url).toContain("https://wa.me/972547778899?");

    // 3. Customer Offer Email preview & send route both name and email to payer
    const emailPreviewRes = await app.request(`/api/customers/${student.id}/email-preview`);
    expect(emailPreviewRes.status).toBe(200);
    const emailPreview = (await emailPreviewRes.json()) as {
      customer_name: string;
      to: string;
      body: string;
    };
    expect(emailPreview.customer_name).toBe("מיכל לוי");
    expect(emailPreview.to).toBe("michal.payer@example.com");
    expect(emailPreview.body).toContain("מיכל");

    const sendEmailRes = await app.request(`/api/customers/${student.id}/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(sendEmailRes.status).toBe(200);

    // 4. Automated follow-up email sends using payer email & greets payer name
    await app.request(`/api/customers/${student.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ followup_due_at: "2020-01-01T00:00:00" }),
    });
    const realScheduler = new FollowupScheduler(store, SIMULATED_SMTP);
    await realScheduler.runNow();
    const messages = await store.getMessageLog(student.id);
    const followupMsg = messages.find((m) => m.channel === "followup");
    expect(followupMsg).toBeTruthy();
    expect(followupMsg?.body).toContain("מיכל");
    const notifications = await store.listUnreadNotifications();
    expect(notifications.some((n) => n.kind === "followup_sent" && n.text.includes("מיכל לוי"))).toBe(
      true,
    );

    // 5. Payment link preview & day-before payment reminder route to payer name & phone
    const lessonRes = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: tomorrow,
        event_time: "17:00",
        price_ils: 220,
      }),
    });
    expect(lessonRes.status).toBe(201);
    const { performance: lesson } = (await lessonRes.json()) as { performance: Performance };
    expect(lesson.customer_payer_name).toBe("מיכל לוי");
    expect(lesson.customer_payer_phone).toBe("054-7778899");
    expect(lesson.customer_payer_email).toBe("michal.payer@example.com");

    const payLinkRes = await app.request(`/api/performances/${lesson.id}/payment-link`);
    expect(payLinkRes.status).toBe(200);
    const payLink = (await payLinkRes.json()) as {
      customer_name: string;
      phone: string;
      text: string;
      url: string | null;
    };
    expect(payLink.customer_name).toBe("מיכל לוי");
    expect(payLink.phone).toBe("054-7778899");
    expect(payLink.text).toContain("מיכל");
    expect(payLink.url).toContain("https://wa.me/972547778899?");

    const remindersRes = await app.request("/api/payment-reminders");
    expect(remindersRes.status).toBe(200);
    const reminders = (await remindersRes.json()) as Array<{
      performance_id: number;
      customer_name: string;
      customer_phone: string;
      message_text: string;
      whatsapp_url: string;
    }>;
    const rem = reminders.find((r) => r.performance_id === lesson.id);
    expect(rem).toBeTruthy();
    expect(rem?.customer_name).toBe("מיכל לוי");
    expect(rem?.customer_phone).toBe("054-7778899");
    expect(rem?.message_text).toContain("מיכל");
    expect(rem?.whatsapp_url).toContain("https://wa.me/972547778899?");

    // 6. Sumit deterministic matching succeeds via payer_email even when receipt name differs
    const ingestRes = await app.request("/api/internal/sumit/receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": "test-secret-123" },
      body: JSON.stringify({
        receipts: [
          {
            doc_id: 9951,
            number: 951,
            date: today,
            customer: "חברת תשלומים בע״מ",
            customer_email: "michal.payer@example.com",
            total_agorot: 22000,
            doc_type: 405,
            is_credit: false,
            items: [{ name: "שיעור פיתוח קול", quantity: 1, total: 22000 }],
          },
        ],
      }),
    });
    expect(ingestRes.status).toBe(200);
    const ingestBody = (await ingestRes.json()) as { auto_matched: number };
    expect(ingestBody.auto_matched).toBe(1);
    expect((await store.getPerformance(lesson.id)).payment_status).toBe("paid");

    // 7. Mandatory payer_phone validation: cannot create or edit with payer_name unless payer_phone is set
    const missingPhoneCreateRes = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "ילד בלי טלפון משלם",
        phone: "050-9991111",
        payer_name: "המשלם בלי טלפון",
        payer_phone: "",
      }),
    });
    expect(missingPhoneCreateRes.status).toBe(400);
    expect(((await missingPhoneCreateRes.json()) as { error: string }).error).toContain(
      "יש להזין טלפון משלם",
    );

    // Clearing payer_phone while payer_name remains set is rejected
    const clearPhoneOnlyRes = await app.request(`/api/customers/${student.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        payer_phone: "",
      }),
    });
    expect(clearPhoneOnlyRes.status).toBe(400);

    // Clearing payer_email while keeping payer_phone succeeds and falls back email to student email
    const clearEmailRes = await app.request(`/api/customers/${student.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        phone: "050-1112233",
        email: "ori.student@example.com",
        payer_email: "",
      }),
    });
    expect(clearEmailRes.status).toBe(200);
    const mailFallback = (await (
      await app.request(`/api/customers/${student.id}/email-preview`)
    ).json()) as { customer_name: string; to: string };
    expect(mailFallback.customer_name).toBe("מיכל לוי");
    expect(mailFallback.to).toBe("ori.student@example.com");

    // Legacy customer with payer_name and empty payer_phone still allows non-payer partial updates
    // (like status/notes) until manually migrated, while editing payer fields requires payer_phone
    await rootConn.query(
      `UPDATE \`${baseDbName}\`.leads SET payer_phone = '' WHERE id = ?`,
      [student.id],
    );
    const legacyNotesRes = await app.request(`/api/customers/${student.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notes: "הערה ללקוח ותיק" }),
    });
    expect(legacyNotesRes.status).toBe(200);

    const legacyEditWithoutPhoneRes = await app.request(`/api/customers/${student.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payer_name: "מיכל לוי", payer_phone: "" }),
    });
    expect(legacyEditWithoutPhoneRes.status).toBe(400);

    // Migrating legacy customer by adding payer_phone succeeds, and clearing both payer_name & payer_phone succeeds
    const migrateRes = await app.request(`/api/customers/${student.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payer_phone: "054-0001122" }),
    });
    expect(migrateRes.status).toBe(200);

    const clearBothRes = await app.request(`/api/customers/${student.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payer_name: "", payer_phone: "" }),
    });
    expect(clearBothRes.status).toBe(200);
  });

  it("persists trusted_student and enforces independent before/after payment reminders across lessons and recurring series", async () => {
    const today = todayIso(TZ);
    const tomorrow = shiftIsoDate(today, 1);
    const yesterday = shiftIsoDate(today, -1);

    // 1. Create a trusted student and a regular student via HTTP API
    const trustedRes = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "תלמיד מהימן",
        phone: "052-5550001",
        products: ["vocal_lesson"],
        trusted_student: true,
      }),
    });
    expect(trustedRes.status).toBe(200);
    const trustedStudent = (await trustedRes.json()) as Customer;
    expect(trustedStudent.trusted_student).toBe(true);

    const regularRes = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "תלמיד רגיל",
        phone: "052-5550002",
        products: ["vocal_lesson"],
      }),
    });
    expect(regularRes.status).toBe(200);
    const regularStudent = (await regularRes.json()) as Customer;
    expect(regularStudent.trusted_student).toBe(false);

    // 2. Default lesson for trusted student -> before=false, after=true
    const trustedTomorrowRes = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: trustedStudent.id,
        product_key: "vocal_lesson",
        event_kind: "lesson",
        event_date: tomorrow,
        price_ils: 200,
      }),
    });
    expect(trustedTomorrowRes.status).toBe(201);
    const { performance: trustedTomorrow } = (await trustedTomorrowRes.json()) as {
      performance: Performance;
    };
    expect(trustedTomorrow.payment_reminder_before_enabled).toBe(false);
    expect(trustedTomorrow.payment_reminder_after_enabled).toBe(true);
    expect(trustedTomorrow.payment_reminders_enabled).toBe(true);

    const trustedYesterdayRes = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: trustedStudent.id,
        product_key: "vocal_lesson",
        event_kind: "lesson",
        event_date: yesterday,
        price_ils: 200,
      }),
    });
    expect(trustedYesterdayRes.status).toBe(201);
    const { performance: trustedYesterday } = (await trustedYesterdayRes.json()) as {
      performance: Performance;
    };
    expect(trustedYesterday.payment_reminder_before_enabled).toBe(false);
    expect(trustedYesterday.payment_reminder_after_enabled).toBe(true);

    // 3. Regular student explicitly scheduled with after-only notification
    const regularTomorrowRes = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: regularStudent.id,
        product_key: "vocal_lesson",
        event_kind: "lesson",
        event_date: tomorrow,
        price_ils: 200,
        payment_reminder_before_enabled: false,
        payment_reminder_after_enabled: true,
      }),
    });
    expect(regularTomorrowRes.status).toBe(201);
    const { performance: regularTomorrow } = (await regularTomorrowRes.json()) as {
      performance: Performance;
    };
    expect(regularTomorrow.payment_reminder_before_enabled).toBe(false);
    expect(regularTomorrow.payment_reminder_after_enabled).toBe(true);

    // 4. GET /api/payment-reminders skips both tomorrow lessons and ONLY returns yesterday's unpaid lesson!
    const remRes = await app.request("/api/payment-reminders");
    expect(remRes.status).toBe(200);
    const remList = (await remRes.json()) as Array<{ performance_id: number; phase: string }>;
    expect(remList.map((r) => ({ id: r.performance_id, phase: r.phase }))).toEqual([
      { id: trustedYesterday.id, phase: "after" },
    ]);

    // 5. Updating a lesson to re-enable before-lesson reminder makes it appear in reminders
    const enableBeforeRes = await app.request(`/api/performances/${regularTomorrow.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payment_reminder_before_enabled: true }),
    });
    expect(enableBeforeRes.status).toBe(200);
    const updatedRegular = (await enableBeforeRes.json()) as Performance;
    expect(updatedRegular.payment_reminder_before_enabled).toBe(true);
    expect(updatedRegular.payment_reminder_after_enabled).toBe(true);

    const remAfterToggle = (await (await app.request("/api/payment-reminders")).json()) as Array<{
      performance_id: number;
      phase: string;
    }>;
    expect(remAfterToggle.map((r) => ({ id: r.performance_id, phase: r.phase }))).toEqual([
      { id: trustedYesterday.id, phase: "after" },
      { id: regularTomorrow.id, phase: "before" },
    ]);

    // 6. Recurring series for trusted student defaults to before=false, after=true on series and occurrences
    const seriesStart = shiftIsoDate(today, 3);
    const seriesEnd = shiftIsoDate(today, 17);
    const seriesRes = await app.request("/api/recurring-series", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: trustedStudent.id,
        product_key: "vocal_lesson",
        start_date: seriesStart,
        end_date: seriesEnd,
        event_time: "18:00",
        price_ils: 200,
      }),
    });
    expect(seriesRes.status).toBe(201);
    const createdSeries = (await seriesRes.json()) as {
      series: {
        id: number;
        payment_reminders_enabled: boolean;
        payment_reminder_before_enabled?: boolean;
        payment_reminder_after_enabled?: boolean;
      };
      performances: Performance[];
    };
    expect(createdSeries.series.payment_reminder_before_enabled).toBe(false);
    expect(createdSeries.series.payment_reminder_after_enabled).toBe(true);
    expect(createdSeries.series.payment_reminders_enabled).toBe(true);
    expect(createdSeries.performances.length).toBeGreaterThanOrEqual(2);
    for (const p of createdSeries.performances) {
      expect(p.payment_reminder_before_enabled).toBe(false);
      expect(p.payment_reminder_after_enabled).toBe(true);
    }

    // Updating series from-date can toggle before/after independently for future occurrences
    const updateSeriesRes = await app.request(
      `/api/recurring-series/${createdSeries.series.id}/from-date`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          from_date: seriesStart,
          payment_reminder_before_enabled: true,
          payment_reminder_after_enabled: false,
        }),
      },
    );
    expect(updateSeriesRes.status).toBe(200);
    const updatedSeriesBody = (await updateSeriesRes.json()) as {
      series: {
        payment_reminder_before_enabled?: boolean;
        payment_reminder_after_enabled?: boolean;
      };
    };
    expect(updatedSeriesBody.series.payment_reminder_before_enabled).toBe(true);
    expect(updatedSeriesBody.series.payment_reminder_after_enabled).toBe(false);
    const firstOccAfterUpdate = await store.getPerformance(createdSeries.performances[0]!.id);
    expect(firstOccAfterUpdate.payment_reminder_before_enabled).toBe(true);
    expect(firstOccAfterUpdate.payment_reminder_after_enabled).toBe(false);

    // 7. Toggling trusted_student via PUT /api/customers/:id persists
    const toggleTrustedRes = await app.request(`/api/customers/${regularStudent.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trusted_student: true }),
    });
    expect(toggleTrustedRes.status).toBe(200);
    expect(((await toggleTrustedRes.json()) as Customer).trusted_student).toBe(true);
  });

  it("settles and correlates pending Sumit receipts when scheduling single lessons and recurring series", async () => {
    const today = todayIso(TZ);
    const tomorrow = shiftIsoDate(today, 1);
    const nextWeek = shiftIsoDate(today, 7);

    // Create vocal student with payer name
    const studentRes = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "אורי מזרחי",
        phone: "052-4445566",
        payer_name: "דנה מזרחי",
        payer_phone: "052-4445567",
        products: ["vocal_lesson"],
        lesson_default_price_ils: 200,
      }),
    });
    expect(studentRes.status).toBe(200);
    const student = (await studentRes.json()) as Customer;

    // 1. Ingest a single-lesson receipt BEFORE any lesson exists -> queued as pending_review
    const ingest1 = await service.ingestSumitReceipts([
      {
        doc_id: 9901,
        number: 4101,
        date: today,
        customer: "דנה מזרחי",
        customer_phone: "052-4445567",
        total_agorot: 20000,
        doc_type: 405,
        is_credit: false,
        description: "שיעור פיתוח קול",
        items: [{ name: "שיעור פיתוח קול", quantity: 1, total: 20000 }],
      },
    ]);
    expect(ingest1.pending_review).toBe(1);
    expect(sheet.rows).toHaveLength(0);

    // 2. Schedule a lesson with explicit settle_sumit_doc_id -> settles receipt, marks lesson paid, writes paid Sheet row directly
    const scheduleExplicit = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: tomorrow,
        event_time: "17:00",
        price_ils: 200,
        settle_sumit_doc_id: 9901,
      }),
    });
    expect(scheduleExplicit.status).toBe(201);
    const explicitBody = (await scheduleExplicit.json()) as {
      performance: Performance;
      settled_receipt?: SumitReceiptRecord;
    };
    expect(explicitBody.performance.payment_status).toBe("paid");
    expect(explicitBody.performance.payment_source).toBe("sumit");
    expect(explicitBody.performance.paid_at).toBe(today);
    expect(explicitBody.performance.sumit_doc_id).toBe(9901);
    expect(explicitBody.performance.sumit_doc_number).toBe(4101);
    expect(explicitBody.settled_receipt?.status).toBe("approved");
    expect(explicitBody.settled_receipt?.resolution_action).toBe("match_events");
    expect(explicitBody.settled_receipt?.matched_customer_id).toBe(student.id);
    expect(explicitBody.settled_receipt?.matched_performance_ids).toEqual([
      explicitBody.performance.id,
    ]);
    expect(explicitBody.settled_receipt?.sheet_synced_at).not.toBeNull();
    expect(explicitBody.settled_receipt?.sheet_row_tab).toBe(today.slice(0, 4));

    // Only 1 paid row written directly to Income Sheet (never an unpaid "טרם" row)
    expect(sheet.rows).toHaveLength(1);
    expect(sheet.rows[0]!.dateA).toBe(formatSheetDate(today));
    expect(sheet.rows[0]!.receiptG).toBe("כן");
    expect(sheet.rows[0]!.grossD).toBe(200);

    // Trying to settle the same already-approved receipt again returns 409
    const dupRes = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: nextWeek,
        price_ils: 200,
        settle_sumit_doc_id: 9901,
      }),
    });
    expect(dupRes.status).toBe(409);

    // 3. Explicit opt-out (settle_sumit_doc_id: null) keeps pending receipt pending_review
    await service.ingestSumitReceipts([
      {
        doc_id: 9902,
        number: 4102,
        date: today,
        customer: "דנה מזרחי",
        customer_phone: "052-4445567",
        total_agorot: 20000,
        doc_type: 405,
        is_credit: false,
        items: [{ name: "שיעור פיתוח קול", quantity: 1, total: 20000 }],
      },
    ]);
    const optOutRes = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: shiftIsoDate(today, 2),
        price_ils: 200,
        settle_sumit_doc_id: null,
      }),
    });
    expect(optOutRes.status).toBe(201);
    const optOutBody = (await optOutRes.json()) as {
      performance: Performance;
      settled_receipt?: SumitReceiptRecord;
    };
    expect(optOutBody.performance.payment_status).toBe("unpaid");
    expect(optOutBody.settled_receipt).toBeUndefined();
    expect((await store.getSumitReceipt(9902))?.status).toBe("pending_review");

    // 4. Omitting settle_sumit_doc_id auto-settles a single unambiguous non-bundle pending receipt
    const autoRes = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: shiftIsoDate(today, 3),
        price_ils: 200,
      }),
    });
    expect(autoRes.status).toBe(201);
    const autoBody = (await autoRes.json()) as {
      performance: Performance;
      settled_receipt?: SumitReceiptRecord;
    };
    expect(autoBody.performance.payment_status).toBe("paid");
    expect(autoBody.performance.payment_source).toBe("sumit");
    expect(autoBody.performance.sumit_doc_id).toBe(9902);
    expect(autoBody.settled_receipt?.status).toBe("auto_matched");
    expect(autoBody.settled_receipt?.matched_performance_ids).toEqual([autoBody.performance.id]);

    // 5. Bundle receipt is NEVER auto-settled when settle_sumit_doc_id is omitted
    await service.ingestSumitReceipts([
      {
        doc_id: 9903,
        number: 4103,
        date: today,
        customer: "דנה מזרחי",
        customer_phone: "052-4445567",
        total_agorot: 60000,
        doc_type: 405,
        is_credit: false,
        description: "כרטיסייה 3 שיעורים",
        items: [{ name: "כרטיסייה", quantity: 3, total: 60000 }],
      },
    ]);
    const bundleSafeRes = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: shiftIsoDate(today, 4),
        price_ils: 200,
      }),
    });
    expect(bundleSafeRes.status).toBe(201);
    const bundleSafeBody = (await bundleSafeRes.json()) as {
      performance: Performance;
      settled_receipt?: SumitReceiptRecord;
    };
    expect(bundleSafeBody.performance.payment_status).toBe("unpaid");
    expect(bundleSafeBody.settled_receipt).toBeUndefined();
    expect((await store.getSumitReceipt(9903))?.status).toBe("pending_review");

    // 6. Recurring weekly series with settle_sumit_doc_id settles ONLY the first occurrence
    const seriesStudentRes = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "רוני סדרה",
        phone: "052-8889900",
        products: ["vocal_lesson"],
        lesson_default_price_ils: 200,
      }),
    });
    expect(seriesStudentRes.status).toBe(200);
    const seriesStudent = (await seriesStudentRes.json()) as Customer;

    const ingest4 = await service.ingestSumitReceipts([
      {
        doc_id: 9904,
        number: 4104,
        date: today,
        customer: "רוני סדרה",
        customer_phone: "052-8889900",
        total_agorot: 20000,
        doc_type: 405,
        is_credit: false,
        items: [{ name: "שיעור פיתוח קול", quantity: 1, total: 20000 }],
      },
    ]);
    expect(ingest4.pending_review).toBe(1);

    const seriesRes = await app.request("/api/recurring-series", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: seriesStudent.id,
        product_key: "vocal_lesson",
        start_date: shiftIsoDate(today, 5),
        end_date: shiftIsoDate(today, 19),
        event_time: "18:00",
        price_ils: 200,
        settle_sumit_doc_id: 9904,
      }),
    });
    expect(seriesRes.status).toBe(201);
    const seriesBody = (await seriesRes.json()) as {
      performances: Performance[];
      settled_receipt?: SumitReceiptRecord;
    };
    expect(seriesBody.performances.length).toBeGreaterThanOrEqual(2);
    expect(seriesBody.performances[0]!.payment_status).toBe("paid");
    expect(seriesBody.performances[0]!.payment_source).toBe("sumit");
    expect(seriesBody.performances[0]!.sumit_doc_id).toBe(9904);
    expect(seriesBody.performances[1]!.payment_status).toBe("unpaid");
    expect(seriesBody.settled_receipt?.status).toBe("approved");
    expect(seriesBody.settled_receipt?.resolution_action).toBe("match_events");
    expect(seriesBody.settled_receipt?.matched_performance_ids).toEqual([
      seriesBody.performances[0]!.id,
    ]);

    // 7. Credit/refund receipt cannot be settled onto a lesson (HTTP 400 or 409)
    await service.ingestSumitReceipts([
      {
        doc_id: 9905,
        number: 4105,
        date: today,
        customer: "דנה מזרחי",
        total_agorot: -20000,
        doc_type: 330,
        is_credit: true,
        items: [],
      },
    ]);
    const creditRes = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: shiftIsoDate(today, 6),
        price_ils: 200,
        settle_sumit_doc_id: 9905,
      }),
    });
    expect(creditRes.status).toBe(409);
  });

  it("allows reassigning and unassigning Sumit receipts from history across 1:1, multi-lesson, bundle, sheet-append, and ignored credit receipts", async () => {
    const student = await service.createCustomer({
      full_name: "נועה שמש",
      phone: "054-8889900",
      payer_name: "רונית שמש",
      payer_phone: "054-1112233",
      products: ["vocal_lesson"],
      lesson_default_price_ils: 200,
    });
    const otherStudent = await service.createCustomer({
      full_name: "איתי רז",
      phone: "052-7776655",
      products: ["vocal_lesson"],
      lesson_default_price_ils: 200,
    });

    const { performance: l1 } = await service.createPerformance({
      customer_id: student.id,
      event_kind: "lesson",
      product_key: "vocal_lesson",
      event_date: "2026-08-05",
      price_ils: 200,
    });
    const { performance: l2 } = await service.createPerformance({
      customer_id: student.id,
      event_kind: "lesson",
      product_key: "vocal_lesson",
      event_date: "2026-08-12",
      price_ils: 200,
    });
    const { performance: l3 } = await service.createPerformance({
      customer_id: otherStudent.id,
      event_kind: "lesson",
      product_key: "vocal_lesson",
      event_date: "2026-08-19",
      price_ils: 200,
    });
    // Mark l3 paid manually to test guard against reassigning onto an already-paid lesson
    await service.updateEventPayment(l3.id, {
      payment_status: "paid",
      payment_source: "manual_cash",
      paid_at: "2026-08-19",
    });

    // 1. Ingest a 200 ILS receipt -> auto-matches l1 (closest within 14d? both l1 and l2 are within 14d so let's make receipt date 2026-07-25 -> only l1 is within 14d!)
    const ingestRes = await app.request("/api/internal/sumit/receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": "test-secret-123" },
      body: JSON.stringify({
        receipts: [
          {
            doc_id: 9901,
            number: 101,
            date: "2026-07-25",
            customer: "רונית שמש",
            total_agorot: 20000,
            doc_type: 405,
            is_credit: false,
            items: [{ name: "שיעור פיתוח קול", quantity: 1, total: 20000 }],
          },
        ],
      }),
    });
    expect(ingestRes.status).toBe(200);
    expect((await store.getSumitReceipt(9901))?.status).toBe("auto_matched");
    expect((await store.getPerformance(l1.id)).payment_status).toBe("paid");
    expect((await store.getPerformance(l2.id)).payment_status).toBe("unpaid");

    // 2. Attempting to reassign onto l3 (already paid by cash) returns 409 and leaves l1 untouched!
    const badReassign = await app.request("/api/sumit/receipts/9901/reassign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "match_events", performance_ids: [l3.id] }),
    });
    expect(badReassign.status).toBe(409);
    expect((await store.getPerformance(l1.id)).payment_status).toBe("paid");
    expect((await store.getSumitReceipt(9901))?.status).toBe("auto_matched");

    // 3. Reassign receipt 9901 from l1 -> l2: l1 reverts to unpaid & "טרם" in Sheet, l2 becomes paid!
    const reassign1 = await app.request("/api/sumit/receipts/9901/reassign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "match_events", performance_ids: [l2.id] }),
    });
    expect(reassign1.status).toBe(200);
    const reassignedRec = (await reassign1.json()) as SumitReceiptRecord;
    expect(reassignedRec.status).toBe("approved");
    expect(reassignedRec.matched_performance_ids).toEqual([l2.id]);
    expect((await store.getPerformance(l1.id)).payment_status).toBe("unpaid");
    expect((await store.getPerformance(l1.id)).sumit_doc_id).toBeNull();
    expect((await store.getPerformance(l2.id)).payment_status).toBe("paid");
    expect((await store.getPerformance(l2.id)).sumit_doc_id).toBe(9901);

    const rowsAfterReassign1 = sheet.rowsIn("2026");
    expect(rowsAfterReassign1.find((r) => r.eventDateI === "5.8.26")?.dateA).toBe("טרם");
    expect(rowsAfterReassign1.find((r) => r.eventDateI === "12.8.26")?.dateA).toBe("25.7.26");

    // 4. Reassign receipt 9901 to cover BOTH l2 (already linked to 9901) + l1 -> consolidated row!
    const reassignMulti = await app.request("/api/sumit/receipts/9901/reassign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "match_events",
        performance_ids: [l1.id, l2.id],
        sheet_title: "נועה שמש – 2 שיעורים",
      }),
    });
    expect(reassignMulti.status).toBe(200);
    expect((await store.getPerformance(l1.id)).payment_status).toBe("paid");
    expect((await store.getPerformance(l2.id)).payment_status).toBe("paid");
    expect((await store.getPerformance(l1.id)).sheet_consolidated_by_doc_id).toBe(9901);
    expect(
      sheet.rowsIn("2026").some((r) => r.titleH === "נועה שמש – 2 שיעורים" && r.dateA === "25.7.26"),
    ).toBe(true);
    expect(sheet.rowsIn("2026").some((r) => r.eventDateI === "5.8.26")).toBe(false);
    expect(sheet.rowsIn("2026").some((r) => r.eventDateI === "12.8.26")).toBe(false);

    // 5. Unassign consolidated receipt 9901 -> moves back to pending_review, restores BOTH "טרם" rows & deletes consolidated row!
    const unassignMulti = await app.request("/api/sumit/receipts/9901/unassign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(unassignMulti.status).toBe(200);
    const pendingAgain = (await unassignMulti.json()) as SumitReceiptRecord;
    expect(pendingAgain.status).toBe("pending_review");
    expect(pendingAgain.matched_performance_ids).toEqual([]);
    expect((await store.getPerformance(l1.id)).payment_status).toBe("unpaid");
    expect((await store.getPerformance(l2.id)).payment_status).toBe("unpaid");
    expect(sheet.rowsIn("2026").some((r) => r.titleH === "נועה שמש – 2 שיעורים")).toBe(false);
    expect(sheet.rowsIn("2026").find((r) => r.eventDateI === "5.8.26")?.dateA).toBe("טרם");
    expect(sheet.rowsIn("2026").find((r) => r.eventDateI === "12.8.26")?.dateA).toBe("טרם");

    // Calling /unassign again when already pending_review returns 409
    const dupUnassign = await app.request("/api/sumit/receipts/9901/unassign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(dupUnassign.status).toBe(409);

    // 6. Resolve 9901 as prepaid_bundle (4 lessons -> covers l1 & l2 + 2 prepaid credits), then unassign -> credits revert to 0!
    const resolveBundle = await app.request("/api/sumit/receipts/9901/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "prepaid_bundle",
        customer_id: student.id,
        performance_ids: [l1.id],
        bundle_lesson_count: 4,
      }),
    });
    expect(resolveBundle.status).toBe(200);
    expect((await store.getCustomer(student.id)).prepaid_lesson_credits).toBe(2);
    expect((await store.getPerformance(l1.id)).payment_source).toBe("bundle");
    expect((await store.getPerformance(l2.id)).payment_source).toBe("bundle");

    const unassignBundle = await app.request("/api/sumit/receipts/9901/unassign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(unassignBundle.status).toBe(200);
    expect((await store.getCustomer(student.id)).prepaid_lesson_credits).toBe(0);
    expect((await store.getPerformance(l1.id)).payment_status).toBe("unpaid");
    expect((await store.getPerformance(l2.id)).payment_status).toBe("unpaid");
    expect(
      sheet.rowsIn("2026").some((r) => r.titleH.includes("כרטיסיית 4 אירועים")),
    ).toBe(false);

    // 7. Resolve as append_sheet, then unassign -> appended paid row is deleted from Sheet!
    const resolveAppend = await app.request("/api/sumit/receipts/9901/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "append_sheet",
        sheet_title: "סדנה חיצונית חד פעמית",
      }),
    });
    expect(resolveAppend.status).toBe(200);
    expect(sheet.rowsIn("2026").some((r) => r.titleH === "סדנה חיצונית חד פעמית")).toBe(true);

    const unassignAppend = await app.request("/api/sumit/receipts/9901/unassign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(unassignAppend.status).toBe(200);
    expect((await store.getSumitReceipt(9901))?.status).toBe("pending_review");
    expect(sheet.rowsIn("2026").some((r) => r.titleH === "סדנה חיצונית חד פעמית")).toBe(false);

    // 8. Credit note marked ignored -> unassign restores status back to refund_notice!
    await app.request("/api/internal/sumit/receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": "test-secret-123" },
      body: JSON.stringify({
        receipts: [
          {
            doc_id: 9902,
            number: 102,
            date: "2026-07-26",
            customer: "רונית שמש",
            total_agorot: -20000,
            doc_type: 405,
            is_credit: true,
            items: [{ name: "זיכוי", quantity: 1, total: -20000 }],
          },
        ],
      }),
    });
    expect(
      (
        await app.request("/api/sumit/receipts/9902/resolve", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "ignore" }),
        })
      ).status,
    ).toBe(200);
    expect((await store.getSumitReceipt(9902))?.status).toBe("ignored");

    const unassignCredit = await app.request("/api/sumit/receipts/9902/unassign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(unassignCredit.status).toBe(200);
    expect((await store.getSumitReceipt(9902))?.status).toBe("refund_notice");
  });

  it("creates manual physical cash receipts, syncs to sheet with receiptIssued=כן, supports unassign/delete, and blocks deleting Sumit receipts", async () => {
    const student = await service.createCustomer({
      full_name: "תמר מזומן",
      phone: "052-9988776",
      products: ["vocal_lesson"],
      lesson_default_price_ils: 180,
    });
    const { performance: lesson } = await service.createPerformance({
      customer_id: student.id,
      product_key: "vocal_lesson",
      event_date: "2027-06-01",
      price_ils: 180,
    });

    // 1. Create a manual cash receipt immediately matched to the unpaid lesson
    const createResp = await app.request("/api/sumit/receipts/manual", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        doc_date: "2027-06-01",
        amount_ils: 180,
        customer_id: student.id,
        doc_number: 1042,
        payment_method: "cash",
        description: "שיעור פיתוח קול במזומן",
        action: "match_events",
        performance_ids: [lesson.id],
      }),
    });
    expect(createResp.status).toBe(201);
    const created = (await createResp.json()) as SumitReceiptRecord;
    expect(created.source).toBe("manual");
    expect(created.payment_method).toBe("cash");
    expect(created.doc_number).toBe(1042);
    expect(created.status).toBe("approved");
    expect(created.doc_id).toBeGreaterThan(MANUAL_RECEIPT_DOC_ID_BASE);
    expect(await store.getMaxSumitDocId()).toBe(0);

    const paidLesson = await store.getPerformance(lesson.id);
    expect(paidLesson.payment_status).toBe("paid");
    expect(paidLesson.payment_source).toBe("manual_cash");
    expect(paidLesson.sumit_doc_id).toBe(created.doc_id);
    expect(paidLesson.sumit_doc_number).toBe(1042);

    // Income Sheet row must show cash payment AND receiptIssued = "כן"
    const paidRow = sheet.rowsIn("2027").find((r) => r.eventDateI === "1.6.27");
    expect(paidRow?.dateA).toBe("שולם במזומן 1.6.27");
    expect(paidRow?.receiptG).toBe("כן");

    // 2. Create an external cash manual receipt appended directly to sheet and delete it
    const extResp = await app.request("/api/sumit/receipts/manual", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        doc_date: "2027-06-02",
        amount_ils: 350,
        customer_name: "הופעה פרטית במזומן",
        payment_method: "cash",
        action: "append_sheet",
        sheet_title: "הופעה פרטית",
      }),
    });
    expect(extResp.status).toBe(201);
    const extReceipt = (await extResp.json()) as SumitReceiptRecord;
    expect(extReceipt.status).toBe("appended_to_sheet");
    const extRow = sheet.rowsIn("2027").find((r) => r.customerB === "הופעה פרטית במזומן");
    expect(extRow?.dateA).toBe("שולם במזומן 2.6.27");
    expect(extRow?.receiptG).toBe("כן");

    const delExtResp = await app.request(`/api/sumit/receipts/${extReceipt.doc_id}`, {
      method: "DELETE",
    });
    expect(delExtResp.status).toBe(200);
    expect(await store.getSumitReceipt(extReceipt.doc_id)).toBeNull();
    expect(sheet.rowsIn("2027").some((r) => r.customerB === "הופעה פרטית במזומן")).toBe(false);

    // 3. Deleting a matched manual receipt reverts the lesson back to unpaid
    const delMatchedResp = await app.request(`/api/sumit/receipts/${created.doc_id}`, {
      method: "DELETE",
    });
    expect(delMatchedResp.status).toBe(200);
    expect(await store.getSumitReceipt(created.doc_id)).toBeNull();
    const revertedLesson = await store.getPerformance(lesson.id);
    expect(revertedLesson.payment_status).toBe("unpaid");
    expect(revertedLesson.sumit_doc_id).toBeNull();

    // 4. Attempting to delete a real Sumit receipt is rejected with 400
    await store.insertSumitReceipt({
      doc_id: 55501,
      doc_number: 77,
      doc_date: "2027-06-03",
      customer_name: "תמר מזומן",
      customer_phone: null,
      customer_email: null,
      description: "קבלה מסאמיט",
      total_agorot: 18000,
      doc_type: 2,
      is_credit: false,
      items: [],
      status: "pending_review",
      matched_customer_id: student.id,
      matched_performance_ids: [],
      ai_suggestion: null,
      resolution_note: "",
      sheet_synced_at: null,
      resolved_at: null,
    });
    const rejectSumitDel = await app.request("/api/sumit/receipts/55501", { method: "DELETE" });
    expect(rejectSumitDel.status).toBe(400);
  });

  it("persists payment_terms on performances and recurring series and settles 4 weekly kindergarten lessons with 1 Sumit receipt", async () => {
    const cfg = await store.loadRuntimeConfig();
    const cust = await store.createCustomer({ full_name: "גן שקד", phone: "052-1119988" }, cfg);

    // 1. Single performance with net_45 persists and updates cleanly
    const perfRes = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: cust.id,
        event_kind: "performance",
        event_date: "2026-04-10",
        price_ils: 3000,
        payment_terms: "net_45",
      }),
    });
    expect(perfRes.status).toBe(201);
    const createdPerf = ((await perfRes.json()) as { performance: Performance }).performance;
    expect(createdPerf.payment_terms).toBe("net_45");

    const updPerfRes = await app.request(`/api/performances/${createdPerf.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payment_terms: "net_60" }),
    });
    expect(updPerfRes.status).toBe(200);
    expect(((await updPerfRes.json()) as Performance).payment_terms).toBe("net_60");

    // 2. Weekly kindergarten lesson series with end_of_month (4 lessons in April 2026)
    const seriesRes = await app.request("/api/recurring-series", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: cust.id,
        start_date: "2026-04-06",
        end_date: "2026-04-27",
        event_time: "09:30",
        duration_minutes: 45,
        price_ils: 250,
        payment_terms: "end_of_month",
      }),
    });
    expect(seriesRes.status).toBe(201);
    const seriesBody = (await seriesRes.json()) as {
      series: RecurringLessonSeries;
      performances: Performance[];
    };
    expect(seriesBody.series.payment_terms).toBe("end_of_month");
    expect(seriesBody.performances).toHaveLength(4);
    expect(seriesBody.performances.every((p) => p.payment_terms === "end_of_month")).toBe(true);
    expect(seriesBody.performances.every((p) => p.payment_reminder_before_enabled === false)).toBe(true);

    // 3. Updating series from-date propagates payment_terms to future unpaid occurrences
    const seriesUpdRes = await app.request(`/api/recurring-series/${seriesBody.series.id}/from-date`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        from_date: "2026-04-20",
        payment_terms: "net_30",
      }),
    });
    expect(seriesUpdRes.status).toBe(200);
    const updatedLessons = await store.listPerformances({ customerId: cust.id, eventKind: "lesson" });
    expect(updatedLessons.find((l) => l.event_date === "2026-04-06")?.payment_terms).toBe("end_of_month");
    expect(updatedLessons.find((l) => l.event_date === "2026-04-20")?.payment_terms).toBe("net_30");
    expect(updatedLessons.find((l) => l.event_date === "2026-04-27")?.payment_terms).toBe("net_30");

    // 4. Single monthly Sumit receipt (₪1,000) settles all 4 weekly lessons in one consolidated action
    await app.request("/api/internal/sumit/receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": "test-secret-123" },
      body: JSON.stringify({
        receipts: [
          {
            doc_id: 9950,
            number: 950,
            date: "2026-04-30",
            customer: "גן שקד",
            customer_phone: "052-1119988",
            total_agorot: 100000,
            doc_type: 2,
            is_credit: false,
            description: "חוג מוזיקה אפריל",
            items: [{ name: "חוג מוזיקה אפריל", quantity: 1, total: 100000 }],
          },
        ],
      }),
    });
    expect((await store.getSumitReceipt(9950))?.status).toBe("pending_review");

    const lessonIds = seriesBody.performances.map((p) => p.id);
    const resolveRes = await app.request("/api/sumit/receipts/9950/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "match_events",
        customer_id: cust.id,
        performance_ids: lessonIds,
        sheet_title: "גן שקד – חוג מוזיקה אפריל (4 שיעורים)",
      }),
    });
    expect(resolveRes.status).toBe(200);

    for (const id of lessonIds) {
      const settled = await store.getPerformance(id);
      expect(settled.payment_status).toBe("paid");
      expect(settled.payment_source).toBe("sumit");
      expect(settled.sumit_doc_id).toBe(9950);
      expect(settled.sheet_consolidated_by_doc_id).toBe(9950);
    }
    const paidRows = sheet.rowsIn("2026").filter((r) => r.customerB === "גן שקד" && r.dateA !== "טרם");
    expect(paidRows).toHaveLength(1);
    expect(paidRows[0]?.grossD).toBe(1000);
    // 5. Snoozing a payment reminder persists payment_reminder_snoozed_until and clears on payment
    const snoozeRes = await app.request(`/api/payment-reminders/${createdPerf.id}/snooze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ until: "2026-07-15" }),
    });
    expect(snoozeRes.status).toBe(200);
    expect(((await snoozeRes.json()) as Performance).payment_reminder_snoozed_until).toBe(
      "2026-07-15",
    );

    const unsnoozeRes = await app.request(`/api/payment-reminders/${createdPerf.id}/snooze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ until: null }),
    });
    expect(unsnoozeRes.status).toBe(200);
    expect(((await unsnoozeRes.json()) as Performance).payment_reminder_snoozed_until).toBeNull();
  });

  it("persists specific_date and split installments in MySQL with strict sum validation, per-installment payments, snooze, and partial Sumit receipt settlement", async () => {
    const custRes = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "אולם מופעים",
        phone: "052-8887766",
        products: ["sing_along"],
      }),
    });
    expect(custRes.status).toBe(200);
    const cust = (await custRes.json()) as { id: number };

    // 1. specific_date persists payment_due_date and rejects missing due date
    const badSpecific = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: cust.id,
        event_date: "2026-07-15",
        price_ils: 2000,
        payment_terms: "specific_date",
      }),
    });
    expect(badSpecific.status).toBe(400);

    const specificRes = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: cust.id,
        event_date: "2026-07-15",
        price_ils: 2000,
        payment_terms: "specific_date",
        payment_due_date: "2026-07-01",
      }),
    });
    expect(specificRes.status).toBe(201);
    const specificPerf = ((await specificRes.json()) as { performance: Performance }).performance;
    expect(specificPerf.payment_terms).toBe("specific_date");
    expect(specificPerf.payment_due_date).toBe("2026-07-01");

    // 2. installments rejects mismatched sum and persists valid 2-part split
    const badSplit = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: cust.id,
        event_date: "2026-08-20",
        price_ils: 3000,
        payment_terms: "installments",
        payment_installments: [
          { due_date: "2026-08-01", amount_ils: 1000, label: "מקדמה" },
          { due_date: "2026-08-25", amount_ils: 1500, label: "יתרה" },
        ],
      }),
    });
    expect(badSplit.status).toBe(400);

    const splitRes = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: cust.id,
        event_date: "2026-08-20",
        price_ils: 3000,
        payment_terms: "installments",
        payment_installments: [
          { due_date: "2026-08-01", amount_ils: 1000, label: "מקדמה" },
          { due_date: "2026-08-25", amount_ils: 2000, label: "יתרה" },
        ],
      }),
    });
    expect(splitRes.status).toBe(201);
    const splitPerf = ((await splitRes.json()) as { performance: Performance }).performance;
    expect(splitPerf.payment_terms).toBe("installments");
    expect(splitPerf.payment_installments).toHaveLength(2);
    const inst1 = splitPerf.payment_installments![0]!;
    const inst2 = splitPerf.payment_installments![1]!;
    expect(inst1.amount_ils).toBe(1000);
    expect(inst2.amount_ils).toBe(2000);

    // 3. Mark installment #1 as paid -> parent becomes partially_paid until installment #2 is paid
    const pay1Res = await app.request(
      `/api/performances/${splitPerf.id}/installments/${inst1.id}/payment`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ payment_status: "paid", payment_source: "manual", paid_at: "2026-08-01" }),
      },
    );
    expect(pay1Res.status).toBe(200);
    const afterPay1 = (await pay1Res.json()) as Performance;
    expect(afterPay1.payment_status).toBe("partially_paid");
    expect(afterPay1.paid_amount_ils).toBe(1000);
    expect(afterPay1.payment_installments?.find((i) => i.id === inst1.id)?.payment_status).toBe("paid");
    expect(afterPay1.payment_installments?.find((i) => i.id === inst2.id)?.payment_status).toBe("unpaid");

    // 4. Snooze installment #2 independently
    const snoozeInstRes = await app.request(`/api/payment-reminders/${splitPerf.id}/snooze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ until: "2026-09-01", installment_id: inst2.id }),
    });
    expect(snoozeInstRes.status).toBe(200);
    const afterSnooze = (await snoozeInstRes.json()) as Performance;
    expect(
      afterSnooze.payment_installments?.find((i) => i.id === inst2.id)?.reminder_snoozed_until,
    ).toBe("2026-09-01");

    // 5. Mark installment #2 as paid -> parent transitions to paid with latest paid_at
    const pay2Res = await app.request(
      `/api/performances/${splitPerf.id}/installments/${inst2.id}/payment`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          payment_status: "paid",
          payment_source: "manual_cash",
          paid_at: "2026-08-26",
        }),
      },
    );
    expect(pay2Res.status).toBe(200);
    const afterPay2 = (await pay2Res.json()) as Performance;
    expect(afterPay2.payment_status).toBe("paid");
    expect(afterPay2.paid_at).toBe("2026-08-26");

    // Verify Income Sheet reflects 2 distinct paid rows (one per installment)
    const showRows = sheet.rowsIn("2026").filter((r) => r.customerB === "אולם מופעים" && r.eventDateI === "20.8.26");
    expect(showRows).toHaveLength(2);
    expect(showRows.map((r) => r.grossD).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([1000, 2000]);
    expect(showRows.every((r) => r.dateA !== "טרם")).toBe(true);
  });

  it("syncs one Income Sheet row per installment and splits/merges/updates rows across add, remove, reorder, payment, and receipt flows", async () => {
    sheet.reset();
    const custRes = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "מרכז תרבות",
        phone: "052-4445566",
        products: ["sing_along"],
      }),
    });
    expect(custRes.status).toBe(200);
    const cust = (await custRes.json()) as { id: number };

    // 1. Start with a regular single-payment event -> 1 "טרם" row for ₪3,000 in 2027
    const createRes = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: cust.id,
        product_key: "sing_along",
        event_date: "2027-01-20",
        price_ils: 3000,
        payment_terms: "same_day",
      }),
    });
    expect(createRes.status).toBe(201);
    const ev = ((await createRes.json()) as { performance: Performance }).performance;
    expect(sheet.rows).toHaveLength(1);
    expect(sheet.rowsIn("2027")[0]?.dateA).toBe("טרם");
    expect(sheet.rowsIn("2027")[0]?.grossD).toBe(3000);

    // 2. SPLIT 1 -> 3 installments (spanning Dec 2026 deposit + two Jan 2027 payments)
    const splitRes = await app.request(`/api/performances/${ev.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        payment_terms: "installments",
        price_ils: 3000,
        payment_installments: [
          { due_date: "2026-12-15", amount_ils: 800, label: "מקדמה" },
          { due_date: "2027-01-10", amount_ils: 1000, label: "ביניים" },
          { due_date: "2027-01-25", amount_ils: 1200, label: "יתרה" },
        ],
      }),
    });
    expect(splitRes.status).toBe(200);
    const afterSplit = (await splitRes.json()) as Performance;
    expect(afterSplit.payment_installments).toHaveLength(3);
    // Deposit due in 2026 -> 2026 tab; two 2027 installments -> 2027 tab; total 3 "טרם" rows!
    expect(sheet.rows).toHaveLength(3);
    expect(sheet.rowsIn("2026")).toHaveLength(1);
    expect(sheet.rowsIn("2026")[0]?.dateA).toBe("טרם");
    expect(sheet.rowsIn("2026")[0]?.grossD).toBe(800);
    expect(sheet.rowsIn("2026")[0]?.titleH).toContain("תשלום 1/3 – מקדמה");
    expect(sheet.rowsIn("2027")).toHaveLength(2);
    expect(sheet.rowsIn("2027").map((r) => r.grossD)).toEqual([1000, 1200]);

    const [i1, i2, i3] = afterSplit.payment_installments!;

    // 3. ADD a 4th installment (3 -> 4 rows) and edit amounts
    const addRes = await app.request(`/api/performances/${ev.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        payment_terms: "installments",
        price_ils: 3000,
        payment_installments: [
          { id: i1!.id, due_date: "2026-12-15", amount_ils: 800, label: "מקדמה" },
          { id: i2!.id, due_date: "2027-01-10", amount_ils: 700, label: "ביניים א" },
          { id: i3!.id, due_date: "2027-01-25", amount_ils: 900, label: "ביניים ב" },
          { due_date: "2027-02-05", amount_ils: 600, label: "סיום" },
        ],
      }),
    });
    expect(addRes.status).toBe(200);
    const afterAdd = (await addRes.json()) as Performance;
    expect(sheet.rows).toHaveLength(4);
    expect(sheet.rowsIn("2026")[0]?.titleH).toContain("תשלום 1/4 – מקדמה");
    expect(sheet.rowsIn("2027").map((r) => r.grossD)).toEqual([700, 900, 600]);

    // 4. REMOVE 2 installments (4 -> 2 rows) and swap dates to verify zero title collision
    const keptA = afterAdd.payment_installments![1]!;
    const keptB = afterAdd.payment_installments![2]!;
    const removeRes = await app.request(`/api/performances/${ev.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        payment_terms: "installments",
        price_ils: 3000,
        payment_installments: [
          { id: keptA.id, due_date: "2027-01-28", amount_ils: 1800, label: "" },
          { id: keptB.id, due_date: "2027-01-05", amount_ils: 1200, label: "" },
        ],
      }),
    });
    expect(removeRes.status).toBe(200);
    const afterRemove = (await removeRes.json()) as Performance;
    expect(sheet.rowsIn("2026")).toHaveLength(0);
    expect(sheet.rowsIn("2027")).toHaveLength(2);
    expect(sheet.rowsIn("2027").map((r) => r.grossD).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([
      1200, 1800,
    ]);

    // 5. MERGE back to a single payment term (2 -> 1 "טרם" row for ₪3,000)
    const mergeRes = await app.request(`/api/performances/${ev.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        payment_terms: "specific_date",
        payment_due_date: "2027-01-30",
        price_ils: 3000,
      }),
    });
    expect(mergeRes.status).toBe(200);
    expect(sheet.rows).toHaveLength(1);
    expect(sheet.rowsIn("2027")[0]?.dateA).toBe("טרם");
    expect(sheet.rowsIn("2027")[0]?.grossD).toBe(3000);
    expect(sheet.rowsIn("2027")[0]?.titleH).not.toContain("תשלום 1/");

    // 6. Split again into 2 parts, mark #1 paid via Sumit receipt, verify #1 is paid and #2 stays "טרם"
    const resplitRes = await app.request(`/api/performances/${ev.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        payment_terms: "installments",
        price_ils: 3000,
        payment_installments: [
          { due_date: "2027-01-05", amount_ils: 1000, label: "מקדמה" },
          { due_date: "2027-01-25", amount_ils: 2000, label: "יתרה" },
        ],
      }),
    });
    expect(resplitRes.status).toBe(200);
    const resplitEv = (await resplitRes.json()) as Performance;
    expect(sheet.rowsIn("2027")).toHaveLength(2);

    // Ingest a ₪1,000 Sumit receipt -> trivially auto-matches ONLY installment #1 (no manual approval needed)
    const ingestRes = await app.request("/api/internal/sumit/receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": "test-secret-123" },
      body: JSON.stringify({
        receipts: [
          {
            doc_id: 9981,
            number: 981,
            date: "2027-01-06",
            customer: "מרכז תרבות",
            customer_phone: "052-4445566",
            total_agorot: 100000,
            doc_type: 2,
            is_credit: false,
            description: "מקדמה",
            items: [{ name: "מקדמה", quantity: 1, total: 100000 }],
          },
        ],
      }),
    });
    expect(ingestRes.status).toBe(200);
    expect(((await ingestRes.json()) as { auto_matched: number }).auto_matched).toBe(1);
    const listAfterAuto = (await (await app.request("/api/performances")).json()) as Performance[];
    const afterAuto = listAfterAuto.find((p) => p.id === ev.id)!;
    expect(afterAuto.payment_status).toBe("partially_paid");
    expect(afterAuto.payment_installments?.[0]?.sumit_doc_id).toBe(9981);
    expect(afterAuto.payment_installments?.[1]?.payment_status).toBe("unpaid");
    expect(sheet.rowsIn("2027")).toHaveLength(2);
    const paidPart = sheet.rowsIn("2027").find((r) => r.grossD === 1000);
    const unpaidPart = sheet.rowsIn("2027").find((r) => r.grossD === 2000);
    expect(paidPart?.dateA).toBe("6.1.27");
    expect(paidPart?.receiptG).toBe("כן");
    expect(unpaidPart?.dateA).toBe("טרם");

    // Guard: cannot merge away from installments while part #1 is paid
    const blockedMerge = await app.request(`/api/performances/${ev.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payment_terms: "same_day" }),
    });
    expect(blockedMerge.status).toBe(409);

    // Revert the Sumit receipt -> installment #1 reverts back to "טרם" cleanly!
    const revertRes = await app.request("/api/sumit/receipts/9981/unassign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ note: "בדיקה" }),
    });
    expect(revertRes.status).toBe(200);
    expect(sheet.rowsIn("2027")).toHaveLength(2);
    expect(sheet.rowsIn("2027").every((r) => r.dateA === "טרם")).toBe(true);

    // 7. Mark installment #1 manually paid, then delete the event -> unpaid #2 is deleted, paid #1 is preserved!
    const payPart1 = await app.request(
      `/api/performances/${ev.id}/installments/${resplitEv.payment_installments![0]!.id}/payment`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ payment_status: "paid", payment_source: "manual", paid_at: "2027-01-07" }),
      },
    );
    expect(payPart1.status).toBe(200);
    expect(sheet.rowsIn("2027").filter((r) => r.dateA === "טרם")).toHaveLength(1);
    expect(sheet.rowsIn("2027").filter((r) => r.dateA !== "טרם")).toHaveLength(1);

    const delEvRes = await app.request(`/api/performances/${ev.id}`, { method: "DELETE" });
    expect(delEvRes.status).toBe(200);
    expect(sheet.rowsIn("2027")).toHaveLength(1);
    expect(sheet.rowsIn("2027")[0]?.grossD).toBe(1000);
    expect(sheet.rowsIn("2027")[0]?.dateA).toBe("שולם 7.1.27");
  });

  it("auto-completes past lessons & performances, updates status on reschedule, and preserves canceled history on cancel/restore", async () => {
    const custRes = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "תמר אבני",
        phone: "052-8881122",
        products: ["vocal_lesson", "sing_along"],
      }),
    });
    expect(custRes.status).toBe(200);
    const customer = (await custRes.json()) as Customer;

    const pastDate = "2025-05-10";
    const futureDate = "2099-05-10";

    // 1. Creating a backdated lesson automatically marks it completed
    const backdatedRes = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: customer.id,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: pastDate,
        event_time: "17:00",
        duration_minutes: 45,
        price_ils: 200,
      }),
    });
    expect(backdatedRes.status).toBe(201);
    const backdated = ((await backdatedRes.json()) as { performance: Performance }).performance;
    expect(backdated.status).toBe("completed");

    // 2. Rescheduling a completed event into the future automatically reverts it to scheduled
    const rescheduledFutureRes = await app.request(`/api/performances/${backdated.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event_date: futureDate, event_time: "18:00" }),
    });
    expect(rescheduledFutureRes.status).toBe(200);
    expect(((await rescheduledFutureRes.json()) as Performance).status).toBe("scheduled");

    // 3. Create future lesson & future performance, then run autoCompletePastPerformances with a future `now`
    const futurePerfRes = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: customer.id,
        event_kind: "performance",
        product_key: "sing_along",
        event_date: futureDate,
        event_time: "20:00",
        duration_minutes: 60,
        price_ils: 3500,
      }),
    });
    expect(futurePerfRes.status).toBe(201);
    const futurePerf = ((await futurePerfRes.json()) as { performance: Performance }).performance;
    expect(futurePerf.status).toBe("scheduled");
    expect(futurePerf.updated_at).toBeNull();

    // At 2099-05-10 19:30 Asia/Jerusalem (16:30 UTC in May DST):
    // lesson (18:00-18:45) has ended -> completed; performance (20:00-21:00) has NOT ended -> still scheduled
    const completedCount1 = await store.autoCompletePastPerformances(
      new Date("2099-05-10T16:30:00Z"),
    );
    expect(completedCount1).toBe(1);
    expect((await store.getPerformance(backdated.id)).status).toBe("completed");
    expect((await store.getPerformance(futurePerf.id)).status).toBe("scheduled");

    // At 2099-05-10 21:05 Asia/Jerusalem (18:05 UTC): performance has now ended -> completed (without bumping updated_at!)
    const completedCount2 = await store.autoCompletePastPerformances(
      new Date("2099-05-10T18:05:00Z"),
    );
    expect(completedCount2).toBe(1);
    const autoCompletedPerf = await store.getPerformance(futurePerf.id);
    expect(autoCompletedPerf.status).toBe("completed");
    expect(autoCompletedPerf.updated_at).toBeNull();

    // 4. Soft-cancel preserves record, removes unpaid Sheet row; restore resolves status by schedule
    const cancelRes = await app.request(`/api/performances/${backdated.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "canceled" }),
    });
    expect(cancelRes.status).toBe(200);
    expect(((await cancelRes.json()) as Performance).status).toBe("canceled");
    expect((await store.getPerformance(backdated.id)).status).toBe("canceled");

    // Restore future canceled lesson -> scheduled
    const restoreFutureRes = await app.request(`/api/performances/${backdated.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "scheduled" }),
    });
    expect(restoreFutureRes.status).toBe(200);
    expect(((await restoreFutureRes.json()) as Performance).status).toBe("scheduled");

    // Move back to past, cancel, and restore -> automatically resolves to completed
    await app.request(`/api/performances/${backdated.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event_date: pastDate, status: "canceled" }),
    });
    const restorePastRes = await app.request(`/api/performances/${backdated.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "scheduled" }),
    });
    expect(restorePastRes.status).toBe(200);
    expect(((await restorePastRes.json()) as Performance).status).toBe("completed");
  });

  it("deletes already-canceled unpaid occurrences during cancel-from-date without double-refunding credits or touching prior canceled history", async () => {
    const custRes = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "איתי כץ",
        phone: "052-4449988",
        products: ["vocal_lesson"],
        prepaid_lesson_credits: 2,
      }),
    });
    expect(custRes.status).toBe(200);
    const student = (await custRes.json()) as Customer;

    const startDate = shiftIsoDate(todayIso(TZ), 2);
    const endDate = shiftIsoDate(startDate, 28); // 5 weekly occurrences
    const seriesRes = await app.request("/api/recurring-series", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        product_key: "vocal_lesson",
        start_date: startDate,
        end_date: endDate,
        event_time: "17:00",
        duration_minutes: 45,
        price_ils: 200,
      }),
    });
    expect(seriesRes.status).toBe(201);
    const created = (await seriesRes.json()) as {
      series: RecurringLessonSeries;
      performances: Performance[];
    };
    await service.awaitPendingSeriesSync();
    expect(created.performances).toHaveLength(5);

    const [occ1, occ2, occ3, occ4, occ5] = created.performances;
    // occ1 & occ2 consumed the 2 prepaid credits
    expect(occ1!.payment_source).toBe("bundle");
    expect(occ2!.payment_source).toBe("bundle");
    expect((await store.getCustomer(student.id)).prepaid_lesson_credits).toBe(0);

    // Mark occ5 individually paid (manual) and then cancel it -> should stay preserved by cancel-from-date
    const payOcc5Res = await app.request(`/api/performances/${occ5!.id}/payment`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payment_status: "paid", payment_source: "manual" }),
    });
    expect(payOcc5Res.status).toBe(200);

    // Soft-cancel occ1 (prior), occ2 (anchor), occ3 (unpaid future), and occ5 (individually paid future); leave occ4 scheduled unpaid
    for (const occ of [occ1!, occ2!, occ3!, occ5!]) {
      const cancelOccRes = await app.request(`/api/performances/${occ.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "canceled" }),
      });
      expect(cancelOccRes.status).toBe(200);
    }
    // Canceling occ1 & occ2 refunded both bundle credits (back to 2)
    expect((await store.getCustomer(student.id)).prepaid_lesson_credits).toBe(2);

    // Delete "this occurrence onwards" starting from already-canceled occ2
    const cancelSeriesRes = await app.request(
      `/api/recurring-series/${created.series.id}/cancel-from-date`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ from_date: occ2!.event_date }),
      },
    );
    expect(cancelSeriesRes.status).toBe(200);
    const cancelSeriesBody = (await cancelSeriesRes.json()) as {
      canceledCount: number;
      refundedCredits: number;
    };
    await service.awaitPendingSeriesSync();
    await store.ensureSeriesHorizon();

    // occ2 (canceled), occ3 (canceled), occ4 (scheduled unpaid) are all deleted; no double-refund!
    expect(cancelSeriesBody.canceledCount).toBe(3);
    expect(cancelSeriesBody.refundedCredits).toBe(0);
    expect((await store.getCustomer(student.id)).prepaid_lesson_credits).toBe(2);

    const remaining = await store.listPerformances({ customerId: student.id });
    expect(remaining.map((p) => p.id)).toEqual([occ1!.id, occ5!.id]);
    expect(remaining.find((p) => p.id === occ1!.id)?.status).toBe("canceled");
    expect(remaining.find((p) => p.id === occ5!.id)?.payment_status).toBe("paid");
  });

  it("auto-matches high-confidence AI match_events when receipt total equals selected events (single & multi), while keeping medium/mismatched in pending_review", async () => {
    const today = todayIso();
    const studentRes = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "תמר ברקת",
        phone: "050-5551111",
        payer_name: "יעל סהר ברקת",
        payer_phone: "050-5552222",
        products: ["vocal_lesson"],
        lesson_default_price_ils: 180,
      }),
    });
    expect(studentRes.status).toBe(200);
    const student = (await studentRes.json()) as Customer;

    const createLesson = async (offsetDays: number, price = 180): Promise<Performance> => {
      const res = await app.request("/api/performances", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customer_id: student.id,
          event_kind: "lesson",
          product_key: "vocal_lesson",
          event_date: shiftIsoDate(today, offsetDays),
          price_ils: price,
        }),
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { performance: Performance }).performance;
    };

    // 1. Single-event high-confidence AI auto-match (spelling variant: סער vs סהר)
    const l1 = await createLesson(0, 180);
    nextAiSuggestion = {
      action: "match_events",
      customer_id: student.id,
      performance_ids: [l1.id],
      bundle_lesson_count: null,
      confidence: "high",
      reason: "התאמת שם משלם יעל סער/סהר ברקת לשיעור מהיום",
    };
    const ingestSingle = await app.request("/api/internal/sumit/receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": "test-secret-123" },
      body: JSON.stringify({
        receipts: [
          {
            doc_id: 9701,
            number: 40701,
            date: today,
            customer: "יעל סער ברקת",
            total_agorot: 18000,
            doc_type: 2,
            is_credit: false,
            items: [{ name: "שיעור פיתוח קול פרטי 45 דקות", quantity: 1, total: 180 }],
          },
        ],
      }),
    });
    expect(ingestSingle.status).toBe(200);
    const singleBody = (await ingestSingle.json()) as {
      auto_matched: number;
      pending_review: number;
    };
    expect(singleBody.auto_matched).toBe(1);
    expect(singleBody.pending_review).toBe(0);

    const l1After = await store.getPerformance(l1.id);
    expect(l1After.payment_status).toBe("paid");
    expect(l1After.payment_source).toBe("sumit");
    expect(l1After.sumit_doc_id).toBe(9701);

    const recSingle = await store.getSumitReceipt(9701);
    expect(recSingle?.status).toBe("auto_matched");
    expect(recSingle?.matched_customer_id).toBe(student.id);
    expect(recSingle?.matched_performance_ids).toEqual([l1.id]);
    expect(recSingle?.ai_suggestion?.confidence).toBe("high");
    expect(recSingle?.resolution_note).toContain("AI");
    expect(sheet.rows).toHaveLength(1);
    expect(sheet.rows[0]?.dateA).toBe(formatSheetDate(today));
    expect(sheet.rows[0]?.receiptG).toBe("כן");

    // 2. Multi-event high-confidence AI auto-match (two ₪180 lessons = ₪360) -> consolidated sheet row + unassign rollback
    const l2 = await createLesson(7, 180);
    const l3 = await createLesson(14, 180);
    expect(sheet.rows).toHaveLength(3); // 1 paid + 2 "טרם" rows

    nextAiSuggestion = {
      action: "match_events",
      customer_id: student.id,
      performance_ids: [l3.id, l2.id],
      bundle_lesson_count: null,
      confidence: "high",
      reason: "תשלום מאוחד עבור 2 שיעורים של תמר ברקת",
    };
    const ingestMulti = await app.request("/api/internal/sumit/receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": "test-secret-123" },
      body: JSON.stringify({
        receipts: [
          {
            doc_id: 9702,
            number: 40702,
            date: today,
            customer: "יעל סער ברקת",
            total_agorot: 36000,
            doc_type: 2,
            is_credit: false,
            items: [{ name: "שיעורי פיתוח קול", quantity: 2, total: 360 }],
          },
        ],
      }),
    });
    expect(ingestMulti.status).toBe(200);
    const multiBody = (await ingestMulti.json()) as {
      auto_matched: number;
      pending_review: number;
    };
    expect(multiBody.auto_matched).toBe(1);
    expect(multiBody.pending_review).toBe(0);

    const [l2After, l3After] = await Promise.all([
      store.getPerformance(l2.id),
      store.getPerformance(l3.id),
    ]);
    expect(l2After.payment_status).toBe("paid");
    expect(l3After.payment_status).toBe("paid");
    expect(l2After.sheet_consolidated_by_doc_id).toBe(9702);
    expect(l3After.sheet_consolidated_by_doc_id).toBe(9702);

    const recMulti = await store.getSumitReceipt(9702);
    expect(recMulti?.status).toBe("auto_matched");
    expect(recMulti?.matched_performance_ids).toEqual([l2.id, l3.id]);
    // Both "טרם" rows replaced by 1 consolidated ₪360 paid row -> 2 rows total in Sheet
    expect(sheet.rows).toHaveLength(2);
    expect(sheet.rows[1]?.grossD).toBe(360);
    expect(sheet.rows[1]?.receiptG).toBe("כן");

    // Unassigning the AI multi-event auto-match cleanly reverts both lessons to unpaid
    const unassignRes = await app.request("/api/sumit/receipts/9702/unassign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(unassignRes.status).toBe(200);
    expect((await store.getPerformance(l2.id)).payment_status).toBe("unpaid");
    expect((await store.getPerformance(l3.id)).payment_status).toBe("unpaid");
    expect((await store.getSumitReceipt(9702))?.status).toBe("pending_review");

    // 3. Medium confidence with matching amount -> MUST stay pending_review
    nextAiSuggestion = {
      action: "match_events",
      customer_id: student.id,
      performance_ids: [l2.id],
      bundle_lesson_count: null,
      confidence: "medium",
      reason: "סבירות בינונית",
    };
    const ingestMedium = await app.request("/api/internal/sumit/receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": "test-secret-123" },
      body: JSON.stringify({
        receipts: [
          {
            doc_id: 9703,
            number: 40703,
            date: today,
            customer: "יעל סער ברקת",
            total_agorot: 18000,
            doc_type: 2,
            is_credit: false,
            items: [{ name: "שיעור פיתוח קול פרטי", quantity: 1, total: 180 }],
          },
        ],
      }),
    });
    expect(ingestMedium.status).toBe(200);
    const medBody = (await ingestMedium.json()) as { auto_matched: number; pending_review: number };
    expect(medBody.auto_matched).toBe(0);
    expect(medBody.pending_review).toBe(1);
    expect((await store.getPerformance(l2.id)).payment_status).toBe("unpaid");

    // 4. High confidence with amount mismatch (₪200 receipt vs ₪180 lesson) -> MUST stay pending_review
    nextAiSuggestion = {
      action: "match_events",
      customer_id: student.id,
      performance_ids: [l2.id],
      bundle_lesson_count: null,
      confidence: "high",
      reason: "התאמה גבוהה אבל סכום שונה",
    };
    const ingestMismatch = await app.request("/api/internal/sumit/receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": "test-secret-123" },
      body: JSON.stringify({
        receipts: [
          {
            doc_id: 9704,
            number: 40704,
            date: today,
            customer: "יעל סער ברקת",
            total_agorot: 20000,
            doc_type: 2,
            is_credit: false,
            items: [{ name: "שיעור פיתוח קול פרטי", quantity: 1, total: 200 }],
          },
        ],
      }),
    });
    expect(ingestMismatch.status).toBe(200);
    const mismatchBody = (await ingestMismatch.json()) as {
      auto_matched: number;
      pending_review: number;
    };
    expect(mismatchBody.auto_matched).toBe(0);
    expect(mismatchBody.pending_review).toBe(1);
    expect((await store.getPerformance(l2.id)).payment_status).toBe("unpaid");
  });

  it("correlates Sumit payment requests (doc_type 13) deterministically, via AI, and via manual choice, marking Col F 'כן' without marking paid", async () => {
    const orgCustomer = await service.createCustomer({
      full_name: "מתנ״ס תל אביב",
      organization: "מתנ״ס תל אביב",
      phone: "052-8881111",
      email: "matnas@example.com",
      status: "active",
      products: ["band"],
    });
    const today = todayIso(TZ);
    const futureEventDate = shiftIsoDate(today, 25);
    const perf1 = (
      await service.createPerformance({
        customer_id: orgCustomer.id,
        event_date: futureEventDate,
        event_time: "18:00",
        duration_minutes: 60,
        product_key: "band",
        location: "אולם ראשי",
        price_ils: 1500,
        notes: "",
        skip_automations: false,
        activate_customer: false,
      })
    ).performance;
    expect(sheet.rows.length).toBe(1);
    expect(sheet.rows[0]!.dateA).toBe("טרם");
    expect(sheet.rows[0]!.paymentRequestF).toBe("");

    // 1. Deterministic 1:1 payment request issued 25 days BEFORE the performance -> auto-linked & Col F = "כן", still unpaid!
    const detResp = await app.request("/api/internal/sumit/receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": "test-secret-123" },
      body: JSON.stringify({
        receipts: [
          {
            doc_id: 9801,
            number: 5001,
            date: today,
            customer: "מתנ״ס תל אביב",
            total_agorot: 150000,
            doc_type: SUMIT_DOC_TYPE_PAYMENT_REQUEST,
            is_credit: false,
            items: [],
          },
        ],
      }),
    });
    expect(detResp.status).toBe(200);
    const detSummary = (await detResp.json()) as { auto_matched: number; pending_review: number };
    expect(detSummary).toMatchObject({ auto_matched: 1, pending_review: 0 });

    const perf1AfterPr = await store.getPerformance(perf1.id);
    expect(perf1AfterPr.payment_status).toBe("unpaid");
    expect(perf1AfterPr.sumit_doc_id).toBeNull();
    expect(perf1AfterPr.payment_request_doc_id).toBe(9801);
    expect(perf1AfterPr.payment_request_doc_number).toBe(5001);
    expect(perf1AfterPr.payment_request_issued_at).toBe(today);
    expect(sheet.rows.length).toBe(1);
    expect(sheet.rows[0]!.dateA).toBe("טרם");
    expect(sheet.rows[0]!.paymentRequestF).toBe("כן");
    expect(sheet.rows[0]!.receiptG).toBe("");

    // 2. When the actual receipt arrives later, Col F ("כן") is preserved while Col A & Col G become paid!
    const receiptResp = await app.request("/api/internal/sumit/receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": "test-secret-123" },
      body: JSON.stringify({
        receipts: [
          {
            doc_id: 9802,
            number: 5002,
            date: futureEventDate,
            customer: "מתנ״ס תל אביב",
            total_agorot: 150000,
            doc_type: 2,
            is_credit: false,
            items: [{ name: "הופעה", quantity: 1, total: 1500 }],
          },
        ],
      }),
    });
    expect(receiptResp.status).toBe(200);
    const perf1Paid = await store.getPerformance(perf1.id);
    expect(perf1Paid.payment_status).toBe("paid");
    expect(perf1Paid.sumit_doc_id).toBe(9802);
    expect(perf1Paid.payment_request_doc_id).toBe(9801);
    expect(sheet.rows[0]!.paymentRequestF).toBe("כן");
    expect(sheet.rows[0]!.receiptG).toBe("כן");

    // 3. Multi-lesson payment request with name variant: AI high-confidence match auto-links both lessons & marks Col F "כן"
    const ganCustomer = await service.createCustomer({
      full_name: "גן שמש",
      organization: "גן שמש",
      phone: "052-8882222",
      email: "gan@example.com",
      status: "active",
      products: ["vocal_lesson"],
    });
    const l1 = (
      await service.createPerformance({
        customer_id: ganCustomer.id,
        event_date: shiftIsoDate(today, -7),
        event_time: "10:00",
        duration_minutes: 45,
        product_key: "vocal_lesson",
        location: "גן שמש",
        price_ils: 300,
        notes: "",
        skip_automations: false,
        activate_customer: false,
      })
    ).performance;
    const l2 = (
      await service.createPerformance({
        customer_id: ganCustomer.id,
        event_date: today,
        event_time: "10:00",
        duration_minutes: 45,
        product_key: "vocal_lesson",
        location: "גן שמש",
        price_ils: 300,
        notes: "",
        skip_automations: false,
        activate_customer: false,
      })
    ).performance;
    const l3 = (
      await service.createPerformance({
        customer_id: ganCustomer.id,
        event_date: shiftIsoDate(today, 7),
        event_time: "10:00",
        duration_minutes: 45,
        product_key: "vocal_lesson",
        location: "גן שמש",
        price_ils: 300,
        notes: "",
        skip_automations: false,
        activate_customer: false,
      })
    ).performance;

    nextAiSuggestion = {
      action: "match_events",
      customer_id: ganCustomer.id,
      performance_ids: [l1.id, l2.id],
      bundle_lesson_count: null,
      confidence: "high",
      reason: "דרישת תשלום חודשית עבור שני השיעורים שכבר התקיימו בגן שמש",
    };
    const aiAutoResp = await app.request("/api/internal/sumit/receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": "test-secret-123" },
      body: JSON.stringify({
        receipts: [
          {
            doc_id: 9803,
            number: 5003,
            date: today,
            customer: "עמותת גן שמש בע״מ",
            total_agorot: 60000,
            doc_type: SUMIT_DOC_TYPE_PAYMENT_REQUEST,
            is_credit: false,
            items: [],
          },
        ],
      }),
    });
    expect(aiAutoResp.status).toBe(200);
    expect(await aiAutoResp.json()).toMatchObject({ auto_matched: 1, pending_review: 0 });
    expect((await store.getPerformance(l1.id)).payment_request_doc_id).toBe(9803);
    expect((await store.getPerformance(l2.id)).payment_request_doc_id).toBe(9803);
    expect((await store.getPerformance(l1.id)).payment_status).toBe("unpaid");
    expect((await store.getPerformance(l2.id)).payment_status).toBe("unpaid");

    const l1Row = sheet.rows.find((r) => r.eventDateI === formatSheetDate(l1.event_date));
    const l2Row = sheet.rows.find((r) => r.eventDateI === formatSheetDate(l2.event_date));
    expect(l1Row?.paymentRequestF).toBe("כן");
    expect(l2Row?.paymentRequestF).toBe("כן");

    // 4. Medium-confidence AI suggestion -> stays pending_review for user to choose
    nextAiSuggestion = {
      action: "match_events",
      customer_id: ganCustomer.id,
      performance_ids: [l3.id],
      bundle_lesson_count: null,
      confidence: "medium",
      reason: "התאמה אפשרית אך לא ודאית",
    };
    const pendingResp = await app.request("/api/internal/sumit/receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": "test-secret-123" },
      body: JSON.stringify({
        receipts: [
          {
            doc_id: 9804,
            number: 5004,
            date: today,
            customer: "גני שמש",
            total_agorot: 30000,
            doc_type: SUMIT_DOC_TYPE_PAYMENT_REQUEST,
            is_credit: false,
            items: [],
          },
        ],
      }),
    });
    expect(pendingResp.status).toBe(200);
    expect(await pendingResp.json()).toMatchObject({ auto_matched: 0, pending_review: 1 });
    expect((await store.getPerformance(l3.id)).payment_request_doc_id).toBeNull();

    // Invalid actions for payment requests are rejected cleanly
    const badAction = await app.request("/api/sumit/receipts/9804/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "prepaid_bundle", customer_id: ganCustomer.id }),
    });
    expect(badAction.status).toBe(400);

    // User chooses l3 -> links and marks Col F = "כן" without marking paid
    const resolveResp = await app.request("/api/sumit/receipts/9804/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "match_events", performance_ids: [l3.id] }),
    });
    expect(resolveResp.status).toBe(200);
    expect((await store.getPerformance(l3.id)).payment_request_doc_id).toBe(9804);
    expect((await store.getPerformance(l3.id)).payment_status).toBe("unpaid");
    const l3Row = sheet.rows.find((r) => r.eventDateI === formatSheetDate(l3.event_date));
    expect(l3Row?.paymentRequestF).toBe("כן");

    // 5. Unassigning payment request 9804 clears payment_request_doc_id and clears Col F back to ""
    const unassignResp = await app.request("/api/sumit/receipts/9804/unassign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(unassignResp.status).toBe(200);
    expect((await store.getPerformance(l3.id)).payment_request_doc_id).toBeNull();
    expect(
      sheet.rows.find((r) => r.eventDateI === formatSheetDate(l3.event_date))?.paymentRequestF,
    ).toBe("");
  });

  it("supports biweekly (every 2 weeks) recurring series creation, horizon parity preservation, +7d shifts, and weekly<->biweekly updates", async () => {
    const custRes = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "נועה דו-שבועי",
        phone: "052-8887766",
        products: ["vocal_lesson"],
      }),
    });
    expect(custRes.status).toBe(200);
    const student = (await custRes.json()) as Customer;

    // 1. Reject invalid interval_weeks (e.g. 3)
    const badRes = await app.request("/api/recurring-series", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        product_key: "vocal_lesson",
        start_date: "2027-04-05",
        interval_weeks: 3,
        event_time: "17:00",
      }),
    });
    expect(badRes.status).toBe(400);

    // 2. Create a biweekly series spanning 7 weeks -> exactly 4 occurrences spaced 14 days apart
    const startDate = shiftIsoDate(todayIso(TZ), 2);
    const endDate = shiftIsoDate(startDate, 42); // day 0, 14, 28, 42
    const createRes = await app.request("/api/recurring-series", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: student.id,
        product_key: "vocal_lesson",
        start_date: startDate,
        end_date: endDate,
        interval_weeks: 2,
        event_time: "17:00",
        duration_minutes: 45,
        price_ils: 200,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      series: RecurringLessonSeries;
      performances: Performance[];
    };
    await service.awaitPendingSeriesSync();
    expect(created.series.interval_weeks).toBe(2);
    expect(created.performances.map((p) => p.event_date)).toEqual([
      startDate,
      shiftIsoDate(startDate, 14),
      shiftIsoDate(startDate, 28),
      shiftIsoDate(startDate, 42),
    ]);

    // 3. Re-running rolling horizon materialization must NOT generate off-week occurrences
    const extra = await store.ensureSeriesHorizon();
    expect(extra).toHaveLength(0);

    // 4. Shifting from the 2nd occurrence by +7 days flips parity cleanly and horizon sweep preserves it
    const occ2Date = shiftIsoDate(startDate, 14);
    const shiftedOcc2 = shiftIsoDate(startDate, 21);
    const shiftEnd = shiftIsoDate(startDate, 49);
    const shiftRes = await app.request(`/api/recurring-series/${created.series.id}/from-date`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        from_date: occ2Date,
        target_date: shiftedOcc2,
        end_date: shiftEnd,
      }),
    });
    expect(shiftRes.status).toBe(200);
    await service.awaitPendingSeriesSync();
    expect(await store.ensureSeriesHorizon()).toHaveLength(0);

    const afterShift = await store.listPerformances({ customerId: student.id });
    expect(afterShift.map((p) => p.event_date)).toEqual([
      startDate,
      shiftIsoDate(startDate, 21),
      shiftIsoDate(startDate, 35),
      shiftIsoDate(startDate, 49),
    ]);

    // 5. Switch from biweekly -> weekly from shiftedOcc2 onward -> fills in intermediate weeks (+28, +42)
    const toWeeklyRes = await app.request(`/api/recurring-series/${created.series.id}/from-date`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        from_date: shiftedOcc2,
        interval_weeks: 1,
      }),
    });
    expect(toWeeklyRes.status).toBe(200);
    const toWeeklyBody = (await toWeeklyRes.json()) as { series: RecurringLessonSeries };
    expect(toWeeklyBody.series.interval_weeks).toBe(1);
    await service.awaitPendingSeriesSync();

    const afterWeekly = await store.listPerformances({ customerId: student.id });
    expect(afterWeekly.map((p) => p.event_date)).toEqual([
      startDate,
      shiftIsoDate(startDate, 21),
      shiftIsoDate(startDate, 28),
      shiftIsoDate(startDate, 35),
      shiftIsoDate(startDate, 42),
      shiftIsoDate(startDate, 49),
    ]);

    // 6. Switch back weekly -> biweekly from shiftedOcc2 onward -> drops off-week unpaid occurrences (+28, +42)
    const backBiweeklyRes = await app.request(
      `/api/recurring-series/${created.series.id}/from-date`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          from_date: shiftedOcc2,
          interval_weeks: 2,
        }),
      },
    );
    expect(backBiweeklyRes.status).toBe(200);
    const backBiweeklyBody = (await backBiweeklyRes.json()) as { series: RecurringLessonSeries };
    expect(backBiweeklyBody.series.interval_weeks).toBe(2);
    await service.awaitPendingSeriesSync();
    expect(await store.ensureSeriesHorizon()).toHaveLength(0);

    const afterBackBiweekly = await store.listPerformances({ customerId: student.id });
    expect(afterBackBiweekly.map((p) => p.event_date)).toEqual([
      startDate,
      shiftIsoDate(startDate, 21),
      shiftIsoDate(startDate, 35),
      shiftIsoDate(startDate, 49),
    ]);
  });
});

describe("Pending Sumit receipt matching & lesson settlement schemas", () => {
  const baseCustomer: Customer = {
    id: 42,
    full_name: "נועה לוי",
    role: "",
    id_number: "",
    phone: "052-1234567",
    email: "noa@example.com",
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
    created_at: "2026-12-01T10:00:00",
    tags: "",
    source: "",
    payer_name: "יעל לוי",
    payer_phone: "054-7654321",
    payer_email: "yael@example.com",
    lesson_default_price_ils: 180,
    prepaid_lesson_credits: 0,
  };

  function makeReceipt(overrides: Partial<SumitReceiptRecord>): SumitReceiptRecord {
    return {
      doc_id: 1001,
      doc_number: 501,
      doc_date: "2026-12-20",
      customer_name: "נועה לוי",
      customer_phone: null,
      customer_email: null,
      description: "שיעור פיתוח קול",
      total_agorot: 18000,
      doc_type: 405,
      is_credit: false,
      items: [{ name: "שיעור פיתוח קול", quantity: 1, total: 18000 }],
      status: "pending_review",
      matched_customer_id: null,
      matched_performance_ids: [],
      ai_suggestion: null,
      resolution_note: "",
      sheet_synced_at: null,
      created_at: "2026-12-20T10:00:00",
      resolved_at: null,
      ...overrides,
    };
  }

  it("matches pending receipts by matched_customer_id, ai_suggestion, or payer/student contact without cross-matching", () => {
    expect(doesPendingReceiptMatchCustomer(makeReceipt({ matched_customer_id: 42 }), baseCustomer)).toBe(true);
    expect(doesPendingReceiptMatchCustomer(makeReceipt({ matched_customer_id: 99 }), baseCustomer)).toBe(false);
    expect(
      doesPendingReceiptMatchCustomer(
        makeReceipt({
          customer_name: "אחר",
          ai_suggestion: {
            action: "match_events",
            customer_id: 42,
            performance_ids: [],
            bundle_lesson_count: null,
            confidence: "high",
            reason: "התאמה",
          },
        }),
        baseCustomer,
      ),
    ).toBe(true);
    // Unlinked receipt matches via payer phone (+972 vs 054) or payer name
    expect(
      doesPendingReceiptMatchCustomer(
        makeReceipt({ customer_name: "אחר", customer_phone: "+972-54-765-4321" }),
        baseCustomer,
      ),
    ).toBe(true);
    expect(
      doesPendingReceiptMatchCustomer(makeReceipt({ customer_name: "יעל לוי" }), baseCustomer),
    ).toBe(true);
    // Ignores credit notes, zero totals, and already-approved receipts
    expect(
      doesPendingReceiptMatchCustomer(makeReceipt({ matched_customer_id: 42, is_credit: true }), baseCustomer),
    ).toBe(false);
    expect(
      doesPendingReceiptMatchCustomer(makeReceipt({ matched_customer_id: 42, status: "approved" }), baseCustomer),
    ).toBe(false);
  });

  it("orders matching pending receipts FIFO and picks safe defaults (skipping bundles and active credits)", () => {
    const older = makeReceipt({ doc_id: 1002, doc_date: "2026-12-10", matched_customer_id: 42 });
    const newer = makeReceipt({ doc_id: 1003, doc_date: "2026-12-18", matched_customer_id: 42 });
    const bundle = makeReceipt({
      doc_id: 1004,
      doc_date: "2026-12-05",
      matched_customer_id: 42,
      total_agorot: 54000,
      description: "כרטיסיית 3 שיעורים",
      items: [{ name: "כרטיסייה", quantity: 3, total: 54000 }],
    });

    const sorted = findPendingReceiptsForCustomer([newer, older, bundle], baseCustomer);
    expect(sorted.map((r) => r.doc_id)).toEqual([1004, 1002, 1003]);

    expect(assessPendingReceiptForLesson(bundle, { lessonPriceIls: 180 }).isLikelyBundle).toBe(true);
    expect(assessPendingReceiptForLesson(older, { lessonPriceIls: 180 }).isLikelyBundle).toBe(false);

    // Default skips bundle even though bundle is older, picking oldest non-bundle (1002)
    expect(
      pickDefaultPendingReceiptDocId(sorted, { lessonPriceIls: 180, prepaidCredits: 0 }),
    ).toBe(1002);
    // When student has active prepaid credits, returns null so credits remain default
    expect(
      pickDefaultPendingReceiptDocId(sorted, { lessonPriceIls: 180, prepaidCredits: 2 }),
    ).toBeNull();
  });

  it("parses settle_sumit_doc_id cleanly as positive int, explicit null, or omitted undefined", () => {
    const basePerf = { customer_id: 1, event_date: "2026-12-28" };
    expect(createPerformanceSchema.parse(basePerf).settle_sumit_doc_id).toBeUndefined();
    expect(
      createPerformanceSchema.parse({ ...basePerf, settle_sumit_doc_id: null }).settle_sumit_doc_id,
    ).toBeNull();
    expect(
      createPerformanceSchema.parse({ ...basePerf, settle_sumit_doc_id: 9001 }).settle_sumit_doc_id,
    ).toBe(9001);
    expect(
      createPerformanceSchema.safeParse({ ...basePerf, settle_sumit_doc_id: -5 }).success,
    ).toBe(false);

    const baseSeries = { customer_id: 1, start_date: "2026-12-28" };
    expect(createRecurringSeriesSchema.parse(baseSeries).settle_sumit_doc_id).toBeUndefined();
    expect(
      createRecurringSeriesSchema.parse({ ...baseSeries, settle_sumit_doc_id: null })
        .settle_sumit_doc_id,
    ).toBeNull();
    expect(
      createRecurringSeriesSchema.parse({ ...baseSeries, settle_sumit_doc_id: 9001 })
        .settle_sumit_doc_id,
    ).toBe(9001);
  });

  it("validates createManualReceiptSchema and formats/maps manual receipts accurately", () => {
    const parsed = createManualReceiptSchema.parse({
      doc_date: "2027-06-05",
      amount_ils: "180.5",
      customer_name: "רוני כהן",
      doc_number: "1042",
      payment_method: "cash",
      action: "append_sheet",
    });
    expect(parsed.amount_ils).toBe(180.5);
    expect(parsed.doc_number).toBe(1042);
    expect(parsed.payment_method).toBe("cash");
    expect(parsed.action).toBe("append_sheet");

    const parsedDefaults = createManualReceiptSchema.parse({
      doc_date: "2027-06-05",
      amount_ils: 200,
      doc_number: "",
      customer_name: "דנה",
    });
    expect(parsedDefaults.doc_number).toBeNull();
    expect(parsedDefaults.payment_method).toBe("cash");
    expect(parsedDefaults.action).toBe("pending");

    expect(
      createManualReceiptSchema.safeParse({
        doc_date: "2027-06-05",
        amount_ils: 0,
        customer_name: "דנה",
      }).success,
    ).toBe(false);
    expect(
      createManualReceiptSchema.safeParse({
        doc_date: "2027-06-05",
        amount_ils: 180,
        doc_number: -10,
      }).success,
    ).toBe(false);

    const manualNoNum = makeReceipt({
      doc_id: MANUAL_RECEIPT_DOC_ID_BASE + 1,
      doc_number: null,
      source: "manual",
      payment_method: "cash",
    });
    expect(isManualReceipt(manualNoNum)).toBe(true);
    expect(formatReceiptNumberLabel(manualNoNum)).toBe("ידנית");
    expect(receiptToPaymentSource(manualNoNum)).toBe("manual_cash");

    const manualBank = makeReceipt({
      doc_id: MANUAL_RECEIPT_DOC_ID_BASE + 2,
      doc_number: 205,
      source: "manual",
      payment_method: "bank_transfer",
    });
    expect(formatReceiptNumberLabel(manualBank)).toBe("#205");
    expect(receiptToPaymentSource(manualBank)).toBe("manual");

    const sumitRec = makeReceipt({ doc_id: 1001, doc_number: 501, source: "sumit" });
    expect(isManualReceipt(sumitRec)).toBe(false);
    expect(formatReceiptNumberLabel(sumitRec)).toBe("#501");
    expect(receiptToPaymentSource(sumitRec)).toBe("sumit");

    // Amount mismatch helper: returns null on match or missing price, details on mismatch
    expect(assessReceiptEventsAmountMismatch(180, [{ price_ils: 180 }])).toBeNull();
    expect(assessReceiptEventsAmountMismatch(360, [{ price_ils: 180 }, { price_ils: 180 }])).toBeNull();
    expect(assessReceiptEventsAmountMismatch(360, [{ price_ils: 180 }, { price_ils: null }])).toBeNull();
    expect(assessReceiptEventsAmountMismatch(200, [{ price_ils: 180 }])).toEqual({
      receiptAmountIls: 200,
      selectedCount: 1,
      selectedSumIls: 180,
      differenceIls: 20,
    });
    expect(
      assessReceiptEventsAmountMismatch(300, [{ price_ils: 180 }, { price_ils: 180 }]),
    ).toEqual({
      receiptAmountIls: 300,
      selectedCount: 2,
      selectedSumIls: 360,
      differenceIls: -60,
    });
  });

  it("excludes Sumit payment requests from settleable pending receipts and matches them deterministically/via AI", () => {
    const prRecord = makeReceipt({
      doc_id: 9901,
      doc_number: 601,
      doc_type: SUMIT_DOC_TYPE_PAYMENT_REQUEST,
      customer_name: baseCustomer.full_name,
      total_agorot: 150000,
    });
    expect(isPaymentRequestDoc(prRecord)).toBe(true);
    expect(isSettleablePendingReceipt(prRecord)).toBe(false);
    expect(doesPendingReceiptMatchCustomer(prRecord, baseCustomer)).toBe(false);

    const perf1: Performance = {
      id: 501,
      customer_id: baseCustomer.id,
      customer_name: baseCustomer.full_name,
      customer_organization: "",
      customer_phone: baseCustomer.phone,
      product_key: "live_show",
      event_kind: "performance",
      event_date: "2027-02-15",
      event_time: "18:00",
      duration_minutes: 60,
      location: "תל אביב",
      price_ils: 1500,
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
      paid_at: null,
      sumit_doc_id: null,
      sumit_doc_number: null,
      payment_request_doc_id: null,
      payment_request_doc_number: null,
      payment_request_issued_at: null,
      created_at: "2027-01-01T10:00:00",
      updated_at: null,
    };

    const incomingPr: IncomingSumitReceipt = {
      doc_id: 9901,
      number: 601,
      date: "2027-01-20", // 26 days before the performance
      customer: baseCustomer.full_name,
      total_agorot: 150000,
      doc_type: SUMIT_DOC_TYPE_PAYMENT_REQUEST,
      is_credit: false,
      items: [],
    };

    // Single unpaid performance 26 days ahead -> deterministic match
    const det = findDeterministicMatch(incomingPr, [baseCustomer], [perf1]);
    expect(det.matched).toBe(true);
    expect(det.performance?.id).toBe(501);

    // Two same-price performances -> payment request defers to AI/user choice
    const perf2: Performance = { ...perf1, id: 502, event_date: "2027-02-22" };
    const detAmb = findDeterministicMatch(incomingPr, [baseCustomer], [perf1, perf2]);
    expect(detAmb.matched).toBe(false);
    expect(detAmb.reason).toBe("multiple_matching_events");

    // Performance already linked to another payment request -> skipped by deterministic & AI auto-match
    const alreadyLinked: Performance = { ...perf1, payment_request_doc_id: 8888 };
    const detLinked = findDeterministicMatch(incomingPr, [baseCustomer], [alreadyLinked]);
    expect(detLinked.matched).toBe(false);
    expect(
      selectHighConfidenceAiAutoMatch(
        incomingPr,
        {
          action: "match_events",
          customer_id: baseCustomer.id,
          performance_ids: [alreadyLinked.id],
          bundle_lesson_count: null,
          confidence: "high",
          reason: "match",
        },
        [alreadyLinked],
      ),
    ).toBeNull();
  });

  it("GoogleIncomeSheetClient.setPaymentRequestIssued updates only Col F ('הנפקתי דרישת תשלום?') in place", async () => {
    const { privateKey } = crypto.generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    const saJson = JSON.stringify({
      client_email: "bot@test.iam.gserviceaccount.com",
      private_key: privateKey,
    });
    const putCalls: Array<{ url: string; values: unknown[][] }> = [];
    const client = new GoogleIncomeSheetClient(
      { serviceAccountRaw: saJson, sheetId: "sheet-pr-1" },
      async (input, init) => {
        const url = String(input);
        if (url.includes("oauth2.googleapis.com")) {
          return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), {
            status: 200,
          });
        }
        if (url.includes("fields=sheets.properties")) {
          return new Response(
            JSON.stringify({
              sheets: [{ properties: { sheetId: 1, title: "2027", rightToLeft: true, gridProperties: { rowCount: 100 } } }],
            }),
            { status: 200 },
          );
        }
        if ((init?.method ?? "GET") === "GET" && url.includes("/values/")) {
          return new Response(
            JSON.stringify({
              values: [
                ["התקבל לח' בתאריך", "שם הלקוח", "קבלה מנגן", "סכום ברוטו", "סכום נטו", "הנפקתי דרישת תשלום?", "הנפקתי קבלה?", "שם המופע", "תאריך המופע"],
                ["טרם", "מתנ״ס תל אביב", "", "1500", "1500", "", "", "הופעה מתנ״ס תל אביב", "15.2.27"],
              ],
            }),
            { status: 200 },
          );
        }
        if (init?.method === "PUT" && url.includes("/values/")) {
          const parsed = JSON.parse(String(init.body)) as { values: unknown[][] };
          putCalls.push({ url: decodeURIComponent(url), values: parsed.values });
          return new Response(JSON.stringify({}), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      },
    );

    const updated = await client.setPaymentRequestIssued(
      { tab: "2027", customer: "מתנ״ס תל אביב", date: "15.2.27", title: "הופעה מתנ״ס תל אביב" },
      "כן",
    );
    expect(updated).toBe(true);
    expect(putCalls).toHaveLength(1);
    expect(putCalls[0]!.url).toContain("'2027'!F2");
    expect(putCalls[0]!.values).toEqual([["כן"]]);
  });

  it("validates interval_weeks on recurring series create and update schemas (1 = weekly, 2 = biweekly)", () => {
    const defaultParsed = createRecurringSeriesSchema.parse({
      customer_id: 1,
      start_date: "2027-04-05",
    });
    expect(defaultParsed.interval_weeks).toBe(1);

    const biweeklyParsed = createRecurringSeriesSchema.parse({
      customer_id: 1,
      start_date: "2027-04-05",
      interval_weeks: 2,
    });
    expect(biweeklyParsed.interval_weeks).toBe(2);

    expect(
      createRecurringSeriesSchema.safeParse({
        customer_id: 1,
        start_date: "2027-04-05",
        interval_weeks: 3,
      }).success,
    ).toBe(false);
    expect(
      createRecurringSeriesSchema.safeParse({
        customer_id: 1,
        start_date: "2027-04-05",
        interval_weeks: 0,
      }).success,
    ).toBe(false);

    expect(
      updateRecurringSeriesFromDateSchema.parse({
        from_date: "2027-04-05",
        interval_weeks: 2,
      }).interval_weeks,
    ).toBe(2);
    expect(
      updateRecurringSeriesFromDateSchema.safeParse({
        from_date: "2027-04-05",
        interval_weeks: 4,
      }).success,
    ).toBe(false);
  });
});
