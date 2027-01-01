import type { PoolConnection } from "mysql2/promise";
import { describe, expect, it } from "vitest";
import { DEFAULT_PRODUCTS, DEFAULT_SETTINGS, DEFAULT_STATUSES } from "../src/server/defaults.js";
import {
  ApiError,
  type CustomerCreateData,
  type CustomerUpdateData,
  type PerformanceCreateData,
  type PerformanceListFilters,
  type PerformanceUpdateData,
} from "../src/server/db.js";
import { buildCalendarEventInput } from "../src/server/googleCalendar.js";
import {
  findDynamicRowIndex,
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
} from "../src/server/messaging.js";
import { createManualReceiptSchema, resolveSumitReceiptSchema } from "../src/server/schemas.js";
import { CrmService, type CrmStorePort } from "../src/server/service.js";
import { nowIso } from "../src/server/time.js";
import {
  getPaidAmountIls,
  getRemainingBalanceIls,
  isOpenForPayment,
  isOpenPaymentStatus,
  roundIls,
} from "../src/shared/paymentBalance.js";
import { deriveAggregatePaymentFromInstallments } from "../src/shared/paymentTerms.js";
import {
  assessReceiptEventsAmountMismatch,
  suggestDeterministicManualReceiptMatch,
} from "../src/shared/pendingReceipts.js";
import {
  MANUAL_RECEIPT_DOC_ID_BASE,
  type Customer,
  type NotificationItem,
  type PaymentInstallment,
  type PaymentSource,
  type PaymentStatus,
  type Performance,
  type PerformancePaymentEntry,
  type ProductConfig,
  type RuntimeConfig,
  type StatusConfig,
  type SumitAiSuggestion,
  type SumitReceiptItem,
  type SumitReceiptRecord,
  type SumitReceiptStatus,
} from "../src/shared/types.js";

const TZ = "Asia/Jerusalem";

interface RecordedSheetRow {
  tab: string;
  dateA: string;
  customerB: string;
  grossD: number | null;
  netE: number | null;
  receiptG: string;
  titleH: string;
  eventDateI: string;
  boldRed: boolean;
}

class RecordingIncomeSheet implements IncomeSheetClient {
  readonly enabled = true;
  tabs = new Map<string, RecordedSheetRow[]>();

  rowsIn(tab: string): RecordedSheetRow[] {
    return this.tabs.get(tab) ?? [];
  }

  private ensureTab(tab: string): RecordedSheetRow[] {
    let list = this.tabs.get(tab);
    if (!list) {
      list = [];
      this.tabs.set(tab, list);
    }
    return list;
  }

  private findIdx(
    tab: string,
    locator: SheetRowLocator,
    opts: { unpaidOnly?: boolean; paidOnly?: boolean; allowPaidText?: string } | boolean,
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
        "",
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
    this.ensureTab(row.tab).push({
      tab: row.tab,
      dateA: "טרם",
      customerB: row.customer,
      grossD: row.grossAmount,
      netE: row.netAmount,
      receiptG: row.preservedColG ?? "",
      titleH: row.title,
      eventDateI: row.eventDate,
      boldRed: true,
    });
  }

  async appendPaidRow(row: SheetPaidRowInput): Promise<void> {
    this.ensureTab(row.tab).push({
      tab: row.tab,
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
      await this.appendUnpaidRow(next);
    } else {
      return false;
    }
    if (srcIdx >= 0) {
      this.tabs.get(locator.tab)!.splice(srcIdx, 1);
    }
    return true;
  }

  async updatePaidRow(locator: SheetRowLocator, next: SheetPaidRowUpdateInput): Promise<boolean> {
    const idx = this.findIdx(locator.tab, locator, { paidOnly: true });
    if (idx < 0) return false;
    const target = this.tabs.get(locator.tab)![idx]!;
    target.eventDateI = next.eventDate;
    if (next.title !== undefined) target.titleH = next.title;
    if (next.customer !== undefined) target.customerB = next.customer;
    return true;
  }

  async setPaymentRequestIssued(locator: SheetRowLocator, _issued: string): Promise<boolean> {
    const idx = this.findIdx(locator.tab, locator, { unpaidOnly: true });
    if (idx >= 0) return true;
    const paidIdx = this.findIdx(locator.tab, locator, { paidOnly: true });
    return paidIdx >= 0;
  }

  async markRowPaid(locator: SheetRowLocator, paid: SheetMarkPaidInput): Promise<boolean> {
    if (locator.tab === paid.targetTab) {
      const idx = this.findIdx(paid.targetTab, locator, {
        unpaidOnly: true,
        allowPaidText: paid.receivedText,
      });
      if (idx < 0) return false;
      const target = this.tabs.get(paid.targetTab)![idx]!;
      target.dateA = paid.receivedText;
      target.receiptG = paid.receiptIssued;
      target.boldRed = false;
      if (paid.grossAmount !== undefined) target.grossD = paid.grossAmount;
      if (paid.netAmount !== undefined) target.netE = paid.netAmount;
      if (paid.customer !== undefined) target.customerB = paid.customer;
      if (paid.eventDate !== undefined) target.eventDateI = paid.eventDate;
      return true;
    }

    const srcIdx = this.findIdx(locator.tab, locator, true);
    const destIdx = this.findIdx(paid.targetTab, locator, {
      unpaidOnly: true,
      allowPaidText: paid.receivedText,
    });
    if (destIdx >= 0) {
      const target = this.tabs.get(paid.targetTab)![destIdx]!;
      target.dateA = paid.receivedText;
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
    list.splice(chosen[chosen.length - 1]!, 1);
    return true;
  }
}

class PartialPaymentsStore implements CrmStorePort {
  readonly tz = TZ;
  private nextCustomerId = 1;
  private nextPerfId = 1;
  private nextInstallmentId = 1;
  private nextNotifId = 1;

  settings = { ...DEFAULT_SETTINGS };
  statuses = new Map<string, StatusConfig>(DEFAULT_STATUSES.map((s) => [s.key, { ...s }]));
  products = new Map<string, ProductConfig>(
    DEFAULT_PRODUCTS.map((p) => [p.key, { ...p, videos: [...p.videos] }]),
  );
  customers = new Map<number, Customer>();
  performances: Performance[] = [];
  sumitReceipts = new Map<number, SumitReceiptRecord>();
  receiptPayments = new Map<number, PerformancePaymentEntry[]>();
  notifications: NotificationItem[] = [];

  async ping(): Promise<void> {}
  async withTransaction<T>(fn: (conn: PoolConnection) => Promise<T>): Promise<T> {
    return fn(undefined as unknown as PoolConnection);
  }
  async loadRuntimeConfig(): Promise<RuntimeConfig> {
    const ss = Array.from(this.statuses.values());
    const ps = Array.from(this.products.values());
    return {
      settings: { ...this.settings },
      statuses: Object.fromEntries(ss.map((s) => [s.key, { ...s }])),
      statusOrder: ss.map((s) => s.key),
      products: Object.fromEntries(ps.map((p) => [p.key, { ...p, videos: [...p.videos] }])),
      productOrder: ps.map((p) => p.key),
    };
  }
  async updateSettings() {
    return this.settings;
  }
  async upsertStatus(s: StatusConfig) {
    this.statuses.set(s.key, s);
    return s;
  }
  async deleteStatus() {}
  async upsertProduct(p: ProductConfig) {
    this.products.set(p.key, p);
    return p;
  }
  async deleteProduct() {}
  async listCustomers() {
    return Array.from(this.customers.values());
  }
  async listUnreadNotifications() {
    return this.notifications.filter((n) => !n.read);
  }
  async getCustomer(id: number): Promise<Customer> {
    const c = this.customers.get(id);
    if (!c) throw new ApiError("הלקוח לא נמצא", 404);
    return { ...c };
  }
  async startTimer() {}
  async createCustomer(data: CustomerCreateData): Promise<Customer> {
    const c: Customer = {
      id: this.nextCustomerId++,
      full_name: data.full_name,
      role: data.role ?? "",
      id_number: "",
      phone: data.phone ?? "",
      email: data.email ?? "",
      address: "",
      city: data.city ?? "",
      region: "",
      organization: data.organization ?? "",
      status: data.status ?? "active",
      products: data.products ?? [],
      next_contact_date: null,
      notes: data.notes ?? "",
      followup_due_at: null,
      followup_sent_at: null,
      created_at: nowIso(this.tz),
      tags: "",
      source: "manual",
      prepaid_lesson_credits: 0,
    };
    this.customers.set(c.id, c);
    return { ...c };
  }
  async updateCustomer(id: number, data: CustomerUpdateData): Promise<Customer> {
    const prev = await this.getCustomer(id);
    const next = { ...prev, ...data };
    this.customers.set(id, next as Customer);
    return next as Customer;
  }
  async deleteCustomer(id: number) {
    this.customers.delete(id);
  }
  async adjustCustomerPrepaidCredits(id: number, delta: number) {
    const c = this.customers.get(id);
    if (!c) throw new ApiError("הלקוח לא נמצא", 404);
    c.prepaid_lesson_credits = Math.max(0, (c.prepaid_lesson_credits ?? 0) + delta);
    return c.prepaid_lesson_credits;
  }
  async listActivities() {
    return [];
  }
  async createActivity(): Promise<never> {
    throw new Error("not implemented");
  }
  async updateActivity(): Promise<never> {
    throw new Error("not implemented");
  }
  async deleteActivity() {}

  private hydrate(p: Performance): Performance {
    const c = this.customers.get(p.customer_id);
    const entries = this.receiptPayments.get(p.id);
    return {
      ...p,
      customer_name: c?.full_name ?? p.customer_name,
      customer_phone: c?.phone ?? p.customer_phone,
      customer_organization: c?.organization ?? p.customer_organization,
      ...(p.payment_installments
        ? { payment_installments: p.payment_installments.map((inst) => ({ ...inst })) }
        : {}),
      ...(entries && entries.length > 0 ? { partial_payments: entries.map((e) => ({ ...e })) } : {}),
    };
  }

  async listPerformances(filters: PerformanceListFilters = {}): Promise<Performance[]> {
    return this.performances
      .filter((p) => (filters.customerId !== undefined ? p.customer_id === filters.customerId : true))
      .filter((p) => (filters.status ? p.status === filters.status : true))
      .filter((p) => (filters.paymentStatus ? (p.payment_status ?? "unpaid") === filters.paymentStatus : true))
      .filter((p) => (filters.openForPayment ? isOpenPaymentStatus(p.payment_status) : true))
      .map((p) => this.hydrate(p));
  }
  async getPerformance(id: number): Promise<Performance> {
    const p = this.performances.find((x) => x.id === id);
    if (!p) throw new ApiError("האירוע לא נמצא", 404);
    return this.hydrate(p);
  }
  async getPerformanceForUpdate(id: number): Promise<Performance> {
    return this.getPerformance(id);
  }
  async autoCompletePastPerformances() {
    return 0;
  }
  async createPerformance(data: PerformanceCreateData, cfg: RuntimeConfig) {
    const c = await this.getCustomer(data.customer_id);
    const eventKind =
      data.event_kind ?? (data.product_key && cfg.products[data.product_key]?.kind === "lesson" ? "lesson" : "performance");
    const perfId = this.nextPerfId++;
    const installments: PaymentInstallment[] | undefined =
      data.payment_terms === "installments" && data.payment_installments?.length
        ? data.payment_installments.map((item) => ({
            id: this.nextInstallmentId++,
            performance_id: perfId,
            label: item.label ?? "",
            amount_ils: item.amount_ils,
            due_date: item.due_date,
            payment_status: "unpaid",
            payment_source: "none",
            paid_at: null,
            sumit_doc_id: null,
            sumit_doc_number: null,
            reminder_after_sent_at: null,
            reminder_dismissed_at: null,
            reminder_snoozed_until: null,
          }))
        : undefined;
    const agg = installments ? deriveAggregatePaymentFromInstallments(installments) : null;
    const perf: Performance = {
      id: perfId,
      customer_id: c.id,
      customer_name: c.full_name,
      customer_phone: c.phone,
      customer_organization: c.organization,
      event_kind: eventKind,
      event_date: data.event_date,
      event_time: data.event_time ?? null,
      duration_minutes: data.duration_minutes ?? 60,
      product_key: data.product_key ?? null,
      location: data.location ?? "",
      price_ils: data.price_ils ?? null,
      status: data.status ?? "scheduled",
      notes: data.notes ?? "",
      google_event_id: null,
      google_synced_at: null,
      reminder_sent_at: null,
      thank_you_sent_at: null,
      skip_automations: false,
      payment_status: agg?.payment_status ?? data.payment_status ?? "unpaid",
      payment_source: agg?.payment_source ?? data.payment_source ?? "none",
      paid_at: agg?.paid_at ?? data.paid_at ?? null,
      paid_amount_ils: agg?.paid_amount_ils ?? 0,
      payment_terms: data.payment_terms ?? "same_day",
      payment_due_date: data.payment_due_date ?? null,
      ...(installments ? { payment_installments: installments } : {}),
      created_at: nowIso(this.tz),
      updated_at: null,
    };
    this.performances.push(perf);
    return { performance: this.hydrate(perf), customer: c, settledReceipt: null };
  }
  async updatePerformance(id: number, data: PerformanceUpdateData): Promise<Performance> {
    const p = this.performances.find((x) => x.id === id);
    if (!p) throw new ApiError("האירוע לא נמצא", 404);
    if (data.event_date !== undefined) p.event_date = data.event_date;
    if (data.event_time !== undefined) p.event_time = data.event_time;
    if (data.duration_minutes !== undefined) p.duration_minutes = data.duration_minutes;
    if (data.location !== undefined) p.location = data.location;
    if (data.price_ils !== undefined) p.price_ils = data.price_ils;
    if (data.status !== undefined) p.status = data.status;
    if (data.notes !== undefined) p.notes = data.notes;
    if (data.product_key !== undefined) p.product_key = data.product_key;
    if (data.payment_terms !== undefined) p.payment_terms = data.payment_terms;
    if (data.payment_due_date !== undefined) p.payment_due_date = data.payment_due_date;
    if (data.payment_status !== undefined) p.payment_status = data.payment_status;
    if (data.payment_source !== undefined) p.payment_source = data.payment_source;
    // Mirror db.ts auto-promotion when price drops <= paid_amount_ils
    if (
      p.payment_status === "partially_paid" &&
      p.price_ils !== null &&
      (p.paid_amount_ils ?? 0) > 0 &&
      p.price_ils <= (p.paid_amount_ils ?? 0)
    ) {
      p.payment_status = "paid";
    }
    if (p.payment_status === "unpaid") {
      p.paid_amount_ils = 0;
      this.receiptPayments.delete(p.id);
    }
    p.updated_at = nowIso(this.tz);
    return this.hydrate(p);
  }
  async deletePerformance(id: number): Promise<Performance> {
    const idx = this.performances.findIndex((x) => x.id === id);
    if (idx < 0) throw new ApiError("האירוע לא נמצא", 404);
    const [removed] = this.performances.splice(idx, 1);
    this.receiptPayments.delete(id);
    return this.hydrate(removed!);
  }
  async listRecurringSeries() {
    return [];
  }
  async getRecurringSeries(): Promise<never> {
    throw new ApiError("לא נמצא", 404);
  }
  async ensureSeriesHorizon() {
    return [];
  }
  async createRecurringSeries(): Promise<never> {
    throw new Error("not implemented");
  }
  async updateRecurringSeriesFromDate(): Promise<never> {
    throw new Error("not implemented");
  }
  async cancelRecurringSeriesFromDate(): Promise<never> {
    throw new Error("not implemented");
  }
  async markPerformancePayment(
    performanceId: number,
    data: {
      payment_status: PaymentStatus;
      payment_source: PaymentSource;
      paid_at: string | null;
      paid_amount_ils?: number;
      sumit_doc_id?: number | null;
      sumit_doc_number?: number | null;
      sheet_consolidated_by_doc_id?: number | null;
      clear_payment_links?: boolean;
    },
  ): Promise<Performance> {
    const p = this.performances.find((x) => x.id === performanceId);
    if (!p) throw new ApiError("האירוע לא נמצא", 404);
    p.payment_status = data.payment_status;
    p.payment_source = data.payment_source;
    p.paid_at = data.paid_at;
    if (data.paid_amount_ils !== undefined) {
      p.paid_amount_ils = data.paid_amount_ils;
    } else if (data.payment_status === "unpaid") {
      p.paid_amount_ils = 0;
    }
    if (data.clear_payment_links || (data.payment_status !== "paid" && data.payment_status !== "partially_paid")) {
      p.sumit_doc_id = null;
      p.sumit_doc_number = null;
      p.sheet_consolidated_by_doc_id = null;
    } else {
      if (data.sumit_doc_id !== undefined) p.sumit_doc_id = data.sumit_doc_id;
      if (data.sumit_doc_number !== undefined) p.sumit_doc_number = data.sumit_doc_number;
      if (data.sheet_consolidated_by_doc_id !== undefined) {
        p.sheet_consolidated_by_doc_id = data.sheet_consolidated_by_doc_id;
      }
    }
    if (p.payment_installments && p.payment_installments.length > 0 && data.payment_status !== "partially_paid") {
      for (const inst of p.payment_installments) {
        if (data.payment_status === "paid" && inst.payment_status !== "unpaid") continue;
        inst.payment_status = data.payment_status;
        inst.payment_source = data.payment_source;
        inst.paid_at = data.paid_at;
        if (data.clear_payment_links || data.payment_status !== "paid") {
          inst.sumit_doc_id = null;
          inst.sumit_doc_number = null;
        } else {
          if (data.sumit_doc_id !== undefined) inst.sumit_doc_id = data.sumit_doc_id;
          if (data.sumit_doc_number !== undefined) inst.sumit_doc_number = data.sumit_doc_number;
        }
      }
    }
    return this.hydrate(p);
  }
  async markPerformancePaymentRequest(
    performanceId: number,
    data: {
      payment_request_doc_id: number | null;
      payment_request_doc_number: number | null;
      payment_request_issued_at: string | null;
    },
  ): Promise<Performance> {
    const p = this.performances.find((x) => x.id === performanceId);
    if (!p) throw new ApiError("האירוע לא נמצא", 404);
    p.payment_request_doc_id = data.payment_request_doc_id;
    p.payment_request_doc_number = data.payment_request_doc_number;
    p.payment_request_issued_at = data.payment_request_issued_at;
    return this.hydrate(p);
  }
  async markInstallmentPayment(
    performanceId: number,
    installmentId: number,
    data: {
      payment_status: PaymentStatus;
      payment_source: PaymentSource;
      paid_at: string | null;
      sumit_doc_id?: number | null;
      sumit_doc_number?: number | null;
      clear_payment_links?: boolean;
    },
  ): Promise<Performance> {
    const p = this.performances.find((x) => x.id === performanceId);
    if (!p) throw new ApiError("האירוע לא נמצא", 404);
    const inst = (p.payment_installments ?? []).find((i) => i.id === installmentId);
    if (!inst) throw new ApiError("התשלום המפוצל לא נמצא", 404);
    inst.payment_status = data.payment_status;
    inst.payment_source = data.payment_source;
    inst.paid_at = data.paid_at;
    if (data.clear_payment_links || data.payment_status !== "paid") {
      inst.sumit_doc_id = null;
      inst.sumit_doc_number = null;
    } else {
      if (data.sumit_doc_id !== undefined) inst.sumit_doc_id = data.sumit_doc_id;
      if (data.sumit_doc_number !== undefined) inst.sumit_doc_number = data.sumit_doc_number;
    }
    const agg = deriveAggregatePaymentFromInstallments(p.payment_installments ?? []);
    if (agg) {
      p.payment_status = agg.payment_status;
      p.payment_source = agg.payment_source;
      p.paid_at = agg.paid_at;
      p.paid_amount_ils = agg.paid_amount_ils;
      p.sumit_doc_id = agg.sumit_doc_id;
      p.sumit_doc_number = agg.sumit_doc_number;
    }
    return this.hydrate(p);
  }
  async clearInstallmentsForSumitDoc(
    performanceId: number,
    docId: number,
  ): Promise<{ clearedCount: number; performance: Performance }> {
    const p = this.performances.find((x) => x.id === performanceId);
    if (!p) throw new ApiError("האירוע לא נמצא", 404);
    let clearedCount = 0;
    for (const inst of p.payment_installments ?? []) {
      if (inst.sumit_doc_id === docId) {
        inst.payment_status = "unpaid";
        inst.payment_source = "none";
        inst.paid_at = null;
        inst.sumit_doc_id = null;
        inst.sumit_doc_number = null;
        clearedCount += 1;
      }
    }
    if (clearedCount > 0) {
      const agg = deriveAggregatePaymentFromInstallments(p.payment_installments ?? []);
      if (agg) {
        p.payment_status = agg.payment_status;
        p.payment_source = agg.payment_source;
        p.paid_at = agg.paid_at;
        p.paid_amount_ils = agg.paid_amount_ils;
        p.sumit_doc_id = agg.sumit_doc_id;
        p.sumit_doc_number = agg.sumit_doc_number;
      }
    }
    return { clearedCount, performance: this.hydrate(p) };
  }
  async recordPerformanceReceiptPayment(data: {
    performance_id: number;
    doc_id: number;
    doc_number: number | null;
    amount_ils: number;
    paid_at: string | null;
    payment_source: PaymentSource;
  }) {
    const list = this.receiptPayments.get(data.performance_id) ?? [];
    const idx = list.findIndex((e) => e.doc_id === data.doc_id);
    const entry: PerformancePaymentEntry = {
      doc_id: data.doc_id,
      doc_number: data.doc_number,
      amount_ils: data.amount_ils,
      paid_at: data.paid_at ?? "",
      payment_source: data.payment_source,
    };
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);
    this.receiptPayments.set(data.performance_id, list);
  }
  async deletePerformanceReceiptPayment(performanceId: number, docId: number) {
    const list = this.receiptPayments.get(performanceId);
    if (!list) return;
    const next = list.filter((e) => e.doc_id !== docId);
    if (next.length > 0) this.receiptPayments.set(performanceId, next);
    else this.receiptPayments.delete(performanceId);
  }
  async deleteAllPerformanceReceiptPayments(performanceId: number) {
    this.receiptPayments.delete(performanceId);
  }
  async listPerformanceReceiptPayments(performanceId: number) {
    return (this.receiptPayments.get(performanceId) ?? []).map((e) => ({ ...e }));
  }
  async markPerformancePaymentLinkSent(id: number) {
    return this.getPerformance(id);
  }
  async markPerformanceReminderSent(id: number) {
    return this.getPerformance(id);
  }
  async dismissPerformanceReminder(id: number) {
    return this.getPerformance(id);
  }
  async snoozePerformanceReminder(id: number) {
    return this.getPerformance(id);
  }
  async updatePerformanceSheetSync(
    performanceId: number,
    sync: {
      sheet_synced_at: string | null;
      sheet_row_tab?: string | null;
      sheet_row_customer: string | null;
      sheet_row_date: string | null;
      sheet_row_title: string | null;
      sheet_consolidated_by_doc_id?: number | null;
    },
  ) {
    const p = this.performances.find((x) => x.id === performanceId);
    if (!p) return;
    p.sheet_synced_at = sync.sheet_synced_at;
    p.sheet_row_tab = sync.sheet_row_tab ?? null;
    p.sheet_row_customer = sync.sheet_row_customer;
    p.sheet_row_date = sync.sheet_row_date;
    p.sheet_row_title = sync.sheet_row_title;
    if (sync.sheet_consolidated_by_doc_id !== undefined) {
      p.sheet_consolidated_by_doc_id = sync.sheet_consolidated_by_doc_id;
    }
  }
  async updateInstallmentSheetSync(
    installmentId: number,
    sync: {
      sheet_synced_at: string | null;
      sheet_row_tab?: string | null;
      sheet_row_customer: string | null;
      sheet_row_date: string | null;
      sheet_row_title: string | null;
    },
  ) {
    for (const p of this.performances) {
      const inst = (p.payment_installments ?? []).find((i) => i.id === installmentId);
      if (inst) {
        inst.sheet_synced_at = sync.sheet_synced_at;
        inst.sheet_row_tab = sync.sheet_row_tab ?? null;
        inst.sheet_row_customer = sync.sheet_row_customer;
        inst.sheet_row_date = sync.sheet_row_date;
        inst.sheet_row_title = sync.sheet_row_title;
        return;
      }
    }
  }
  async listEventsDueForSheetSync() {
    return [];
  }
  async updatePerformanceGoogleSync() {}
  async markCustomerPerformancesCalendarStale() {
    return 0;
  }
  async markProductPerformancesCalendarStale() {
    return 0;
  }
  async listEventsDueForGoogleCalendarSync() {
    return [];
  }
  async findPerformanceByGoogleEventId() {
    return null;
  }
  async resetPerformanceBeforePaymentReminder() {}
  async getGoogleCalendarSyncToken() {
    return null;
  }
  async saveGoogleCalendarSyncToken() {}
  async getGoogleCalendarWatchChannel() {
    return null;
  }
  async saveGoogleCalendarWatchChannel() {}
  async getCalendarLessonImport() {
    return null;
  }
  async getCalendarLessonImportByGoogleEventId() {
    return null;
  }
  async listCalendarLessonImports() {
    return [];
  }
  async listPendingCalendarLessonImports() {
    return [];
  }
  async upsertCalendarLessonImport(): Promise<never> {
    throw new Error("not implemented");
  }
  async updateCalendarLessonImportResolution(): Promise<never> {
    throw new Error("not implemented");
  }
  async getSumitReceipt(docId: number) {
    const found = this.sumitReceipts.get(docId);
    return found ? { ...found, items: [...found.items] } : null;
  }
  async getSumitReceiptForUpdate(docId: number) {
    return this.getSumitReceipt(docId);
  }
  async listSumitReceipts(status?: SumitReceiptStatus) {
    return Array.from(this.sumitReceipts.values()).filter((r) => (status ? r.status === status : true));
  }
  async listPendingSumitReceipts() {
    return Array.from(this.sumitReceipts.values()).filter(
      (r) => r.status === "pending_review" || r.status === "refund_notice",
    );
  }
  async getMaxSumitDocId() {
    return 0;
  }
  async listPerformancesBySumitDocId(docId: number) {
    return this.performances
      .filter(
        (p) =>
          p.sumit_doc_id === docId ||
          Boolean(this.receiptPayments.get(p.id)?.some((e) => e.doc_id === docId)) ||
          Boolean(p.payment_installments?.some((inst) => inst.sumit_doc_id === docId)),
      )
      .map((p) => this.hydrate(p));
  }
  async listPerformancesByPaymentRequestDocId(docId: number) {
    return this.performances
      .filter((p) => p.payment_request_doc_id === docId)
      .map((p) => this.hydrate(p));
  }
  async insertSumitReceipt(data: {
    doc_id: number;
    doc_number: number | null;
    doc_date: string;
    customer_name: string;
    customer_phone: string | null;
    customer_email: string | null;
    description: string;
    total_agorot: number;
    doc_type: number;
    is_credit: boolean;
    items: SumitReceiptItem[];
    source?: SumitReceiptRecord["source"];
    payment_method?: SumitReceiptRecord["payment_method"];
    status: SumitReceiptStatus;
    matched_customer_id: number | null;
    matched_performance_ids: number[];
    ai_suggestion: SumitAiSuggestion | null;
    resolution_note: string;
    resolution_action?: SumitReceiptRecord["resolution_action"];
    bundle_lesson_count?: number | null;
    sheet_synced_at: string | null;
    sheet_row_tab?: string | null;
    sheet_row_customer?: string | null;
    sheet_row_date?: string | null;
    sheet_row_title?: string | null;
    resolved_at: string | null;
  }): Promise<SumitReceiptRecord> {
    const rec: SumitReceiptRecord = {
      ...data,
      source: data.source ?? (data.doc_id >= MANUAL_RECEIPT_DOC_ID_BASE ? "manual" : "sumit"),
      payment_method: data.payment_method ?? null,
      created_at: nowIso(this.tz),
    };
    this.sumitReceipts.set(rec.doc_id, rec);
    return { ...rec };
  }
  async insertManualReceipt(
    data: Omit<Parameters<PartialPaymentsStore["insertSumitReceipt"]>[0], "doc_id" | "source">,
  ) {
    let maxManual = MANUAL_RECEIPT_DOC_ID_BASE;
    for (const id of this.sumitReceipts.keys()) {
      if (id >= MANUAL_RECEIPT_DOC_ID_BASE && id > maxManual) maxManual = id;
    }
    return this.insertSumitReceipt({ ...data, doc_id: maxManual + 1, source: "manual" });
  }
  async deleteManualReceipt(docId: number) {
    return this.sumitReceipts.delete(docId);
  }
  async updateSumitReceiptResolution(
    docId: number,
    data: {
      status: SumitReceiptStatus;
      matched_customer_id?: number | null;
      matched_performance_ids?: number[];
      resolution_note?: string;
      resolution_action?: SumitReceiptRecord["resolution_action"];
      bundle_lesson_count?: number | null;
      sheet_synced_at?: string | null;
      sheet_row_tab?: string | null;
      sheet_row_customer?: string | null;
      sheet_row_date?: string | null;
      sheet_row_title?: string | null;
    },
  ) {
    const rec = this.sumitReceipts.get(docId);
    if (!rec) throw new ApiError("הקבלה לא נמצאה", 404);
    rec.status = data.status;
    rec.matched_customer_id = data.matched_customer_id ?? null;
    rec.matched_performance_ids = data.matched_performance_ids ?? [];
    rec.resolution_note = data.resolution_note ?? "";
    rec.resolution_action = data.resolution_action ?? null;
    rec.bundle_lesson_count = data.bundle_lesson_count ?? null;
    if (data.sheet_synced_at !== undefined) rec.sheet_synced_at = data.sheet_synced_at;
    rec.sheet_row_tab = data.sheet_row_tab ?? null;
    rec.sheet_row_customer = data.sheet_row_customer ?? null;
    rec.sheet_row_date = data.sheet_row_date ?? null;
    rec.sheet_row_title = data.sheet_row_title ?? null;
    rec.resolved_at = nowIso(this.tz);
    return { ...rec };
  }
  async updateSumitReceiptSheetSync(
    docId: number,
    data: {
      sheet_synced_at?: string | null;
      resolution_note?: string;
      sheet_row_tab?: string | null;
      sheet_row_customer?: string | null;
      sheet_row_date?: string | null;
      sheet_row_title?: string | null;
    },
  ): Promise<SumitReceiptRecord | null> {
    const rec = this.sumitReceipts.get(docId);
    if (!rec) return null;
    if (data.sheet_synced_at !== undefined) rec.sheet_synced_at = data.sheet_synced_at;
    if (data.resolution_note !== undefined) rec.resolution_note = data.resolution_note;
    if (data.sheet_row_tab !== undefined) rec.sheet_row_tab = data.sheet_row_tab;
    if (data.sheet_row_customer !== undefined) rec.sheet_row_customer = data.sheet_row_customer;
    if (data.sheet_row_date !== undefined) rec.sheet_row_date = data.sheet_row_date;
    if (data.sheet_row_title !== undefined) rec.sheet_row_title = data.sheet_row_title;
    return { ...rec };
  }
  async resetSumitReceiptToPending(docId: number) {
    const rec = this.sumitReceipts.get(docId);
    if (!rec) throw new ApiError("הקבלה לא נמצאה", 404);
    rec.status = "pending_review";
    rec.matched_customer_id = null;
    rec.matched_performance_ids = [];
    rec.resolution_note = "";
    rec.resolution_action = null;
    rec.bundle_lesson_count = null;
    rec.sheet_synced_at = null;
    rec.sheet_row_tab = null;
    rec.sheet_row_customer = null;
    rec.sheet_row_date = null;
    rec.sheet_row_title = null;
    rec.resolved_at = null;
    return { ...rec };
  }
  async logMessage() {}
  async getMessageLog() {
    return [];
  }
  async notify(customerId: number | null, kind: NotificationItem["kind"], text: string) {
    this.notifications.push({
      id: this.nextNotifId++,
      customer_id: customerId,
      kind,
      text,
      created_at: nowIso(this.tz),
      read: false,
    });
  }
  async notifyWithId(customerId: number | null, kind: NotificationItem["kind"], text: string) {
    const id = this.nextNotifId++;
    this.notifications.push({
      id,
      customer_id: customerId,
      kind,
      text,
      created_at: nowIso(this.tz),
      read: false,
    });
    return id;
  }
  async notifyOnceIfUnread(customerId: number | null, kind: NotificationItem["kind"], text: string) {
    await this.notify(customerId, kind, text);
  }
  async markNotificationRead() {}
}

function makeHarness() {
  const store = new PartialPaymentsStore();
  const sheet = new RecordingIncomeSheet();
  const service = new CrmService({
    store,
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
    incomeSheet: sheet,
  });
  return { store, sheet, service };
}

describe("paymentBalance & pendingReceipts partial payment helpers", () => {
  it("computes paid amount, remaining balance, and open status accurately", () => {
    expect(roundIls(123.456)).toBe(123.46);
    expect(isOpenPaymentStatus("unpaid")).toBe(true);
    expect(isOpenPaymentStatus("partially_paid")).toBe(true);
    expect(isOpenPaymentStatus("paid")).toBe(false);

    expect(isOpenForPayment({ status: "scheduled", payment_status: "partially_paid" })).toBe(true);
    expect(isOpenForPayment({ status: "canceled", payment_status: "partially_paid" })).toBe(false);

    expect(getPaidAmountIls({ payment_status: "unpaid", price_ils: 1000, paid_amount_ils: 400 })).toBe(0);
    expect(getPaidAmountIls({ payment_status: "partially_paid", price_ils: 1000, paid_amount_ils: 400 })).toBe(400);
    expect(getRemainingBalanceIls({ payment_status: "partially_paid", price_ils: 1000, paid_amount_ils: 400 })).toBe(600);
    expect(getRemainingBalanceIls({ payment_status: "paid", price_ils: 1000, paid_amount_ils: 1000 })).toBe(0);
    expect(getRemainingBalanceIls({ payment_status: "partially_paid", price_ils: null, paid_amount_ils: 400 })).toBeNull();
  });

  it("evaluates mismatch & deterministic suggestions against remaining balance for partially_paid events", () => {
    const partialPerf = {
      id: 5,
      customer_id: 1,
      customer_name: "דנה לוי",
      event_date: "2026-06-10",
      price_ils: 1000,
      paid_amount_ils: 400,
      payment_status: "partially_paid" as const,
      status: "scheduled" as const,
    };
    expect(assessReceiptEventsAmountMismatch(600, [partialPerf])).toBeNull();
    expect(assessReceiptEventsAmountMismatch(300, [partialPerf])).toEqual({
      receiptAmountIls: 300,
      selectedCount: 1,
      selectedSumIls: 600,
      differenceIls: -300,
    });

    const suggestion = suggestDeterministicManualReceiptMatch(
      {
        customer_id: 1,
        amount_ils: 600,
        doc_date: "2026-06-12",
      },
      [{ id: 1, full_name: "דנה לוי", phone: "052-1234567", email: "", organization: "" }],
      [
        {
          ...partialPerf,
          customer_organization: "",
          customer_phone: "",
          product_key: "sing_along",
          event_kind: "performance",
          event_time: null,
          duration_minutes: 60,
          location: "",
          notes: "",
          google_event_id: null,
          google_synced_at: null,
          reminder_sent_at: null,
          thank_you_sent_at: null,
          skip_automations: false,
          created_at: "2026-06-01T10:00:00",
          updated_at: null,
        },
      ],
    );
    expect(suggestion?.action).toBe("match_events");
    expect(suggestion?.performance_ids).toEqual([5]);
  });

  it("validates partial_payment flag on resolveSumitReceiptSchema and createManualReceiptSchema", () => {
    expect(resolveSumitReceiptSchema.parse({ action: "match_events", performance_ids: [1] }).partial_payment).toBe(false);
    expect(
      resolveSumitReceiptSchema.parse({ action: "match_events", performance_ids: [1], partial_payment: true })
        .partial_payment,
    ).toBe(true);
    expect(
      createManualReceiptSchema.parse({
        doc_date: "2026-06-10",
        amount_ils: 400,
        customer_name: "דנה",
        action: "match_events",
        performance_ids: [1],
        partial_payment: true,
      }).partial_payment,
    ).toBe(true);
  });
});

describe("incomeSheet row matching with partial payments", () => {
  it("prefers unpaid 'טרם' row over an existing same-date paid row even when allowPaidText matches", () => {
    const matrix = [
      ["התקבל לח' בתאריך", "שם הלקוח", "קבלה מנגן", "סכום ברוטו", "סכום נטו", "דרישה", "קבלה", "שם המופע", "תאריך המופע"],
      ["10.6.26", "דנה לוי", "", "400", "400", "", "כן", "ערב שירה", "10.6.26"],
      ["טרם", "דנה לוי", "", "600", "600", "", "", "ערב שירה", "10.6.26"],
    ];
    const idx = findDynamicRowIndex(
      matrix,
      { customer: "דנה לוי", date: "10.6.26", title: "ערב שירה" },
      new Set(),
      { unpaidOnly: true, allowPaidText: "10.6.26" },
    );
    expect(idx).toBe(2); // row index 2 = the 'טרם' row, NOT row 1 (paid 400)!
  });
});

describe("CrmService partial payment lifecycle + Google Sheets row splitting", () => {
  it("splits 'טרם' row on partial Sumit receipt, settles remaining on 2nd receipt (even same date), and cleanly unassigns step by step", async () => {
    const { store, sheet, service } = makeHarness();
    const customer = await store.createCustomer({
      full_name: "דנה לוי",
      phone: "052-1234567",
      products: ["sing_along"],
    });

    const created = await service.createPerformance({
      customer_id: customer.id,
      event_kind: "performance",
      product_key: "sing_along",
      event_date: "2026-06-15",
      price_ils: 1000,
    });
    const perfId = created.performance.id;

    // Initial state: 1 unpaid 'טרם' row for ₪1,000
    expect(sheet.rowsIn("2026")).toHaveLength(1);
    expect(sheet.rowsIn("2026")[0]).toMatchObject({
      dateA: "טרם",
      customerB: "דנה לוי",
      grossD: 1000,
      netE: 1000,
      eventDateI: "15.6.26",
    });
    const expectedTitle = sheet.rowsIn("2026")[0]!.titleH;

    // Insert 2 Sumit receipts on the SAME date (worst-case disambiguation test)
    await store.insertSumitReceipt({
      doc_id: 5001,
      doc_number: 101,
      doc_date: "2026-06-15",
      customer_name: "דנה לוי",
      customer_phone: "052-1234567",
      customer_email: null,
      description: "מקדמה",
      total_agorot: 40_000, // ₪400
      doc_type: 1,
      is_credit: false,
      items: [],
      status: "pending_review",
      matched_customer_id: customer.id,
      matched_performance_ids: [],
      ai_suggestion: null,
      resolution_note: "",
      sheet_synced_at: null,
      resolved_at: null,
    });
    await store.insertSumitReceipt({
      doc_id: 5002,
      doc_number: 102,
      doc_date: "2026-06-15",
      customer_name: "דנה לוי",
      customer_phone: "052-1234567",
      customer_email: null,
      description: "יתרה",
      total_agorot: 60_000, // ₪600
      doc_type: 1,
      is_credit: false,
      items: [],
      status: "pending_review",
      matched_customer_id: customer.id,
      matched_performance_ids: [],
      ai_suggestion: null,
      resolution_note: "",
      sheet_synced_at: null,
      resolved_at: null,
    });

    // Step 1: Apply Receipt #1 (₪400) as partial payment
    const res1 = await service.resolveSumitReceipt(5001, {
      action: "match_events",
      customer_id: customer.id,
      performance_ids: [perfId],
      partial_payment: true,
    });
    expect(res1.status).toBe("approved");
    expect(res1.resolution_action).toBe("partial_payment");

    const afterPartial1 = await store.getPerformance(perfId);
    expect(afterPartial1.payment_status).toBe("partially_paid");
    expect(afterPartial1.paid_amount_ils).toBe(400);
    expect(afterPartial1.partial_payments).toHaveLength(1);
    expect(afterPartial1.partial_payments![0]).toMatchObject({
      doc_id: 5001,
      doc_number: 101,
      amount_ils: 400,
    });

    // Sheet row split into 2 rows with the SAME event title & event date:
    // 1) 'טרם' updated to remaining ₪600
    // 2) Paid row appended for ₪400
    const rowsAfter1 = sheet.rowsIn("2026");
    expect(rowsAfter1).toHaveLength(2);
    const unpaidRow1 = rowsAfter1.find((r) => r.dateA === "טרם");
    const paidRow1 = rowsAfter1.find((r) => r.dateA === "15.6.26");
    expect(unpaidRow1).toMatchObject({
      dateA: "טרם",
      customerB: "דנה לוי",
      grossD: 600,
      netE: 600,
      titleH: expectedTitle,
      eventDateI: "15.6.26",
    });
    expect(paidRow1).toMatchObject({
      dateA: "15.6.26",
      customerB: "דנה לוי",
      grossD: 400,
      netE: 400,
      receiptG: "כן",
      titleH: expectedTitle,
      eventDateI: "15.6.26",
    });

    // Payment reminders & calendar description reflect the remaining balance (₪600)
    const cfg = await store.loadRuntimeConfig();
    const reminders = computePendingPaymentReminders(
      [{ ...afterPartial1, payment_reminders_enabled: true, payment_reminder_after_enabled: true }],
      cfg,
      "2026-06-16",
    );
    expect(reminders).toHaveLength(1);
    expect(reminders[0]!.price_ils).toBe(600);
    expect(reminders[0]!.message_text).toContain("₪600");

    const preview = buildPaymentLinkPreview(afterPartial1, cfg);
    expect(preview.text).toContain("₪600");

    const calInput = buildCalendarEventInput(afterPartial1, cfg, TZ);
    expect(calInput.description).toContain("שולם חלקית");
    expect(calInput.description).toContain("₪400");
    expect(calInput.description).toContain("₪600");

    // Step 2: Apply Receipt #2 (₪600) on the SAME date -> settles remaining balance
    const res2 = await service.resolveSumitReceipt(5002, {
      action: "match_events",
      customer_id: customer.id,
      performance_ids: [perfId],
    });
    expect(res2.status).toBe("approved");
    expect(res2.resolution_action).toBe("match_events");

    const afterPaid = await store.getPerformance(perfId);
    expect(afterPaid.payment_status).toBe("paid");
    expect(afterPaid.paid_amount_ils).toBe(1000);
    expect(afterPaid.partial_payments).toHaveLength(2);

    // Sheet now has TWO separate paid rows (₪400 and ₪600) with the same event title & date, and NO 'טרם' row!
    const rowsAfter2 = sheet.rowsIn("2026");
    expect(rowsAfter2).toHaveLength(2);
    expect(rowsAfter2.filter((r) => r.dateA === "טרם")).toHaveLength(0);
    expect(rowsAfter2.map((r) => r.grossD).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([400, 600]);
    expect(rowsAfter2.every((r) => r.titleH === expectedTitle && r.eventDateI === "15.6.26")).toBe(true);

    // Step 3: Unassign Receipt #2 (₪600) -> reverts to partially_paid (₪400 paid, ₪600 'טרם' restored)
    await service.unassignSumitReceipt(5002);
    const afterUnassign2 = await store.getPerformance(perfId);
    expect(afterUnassign2.payment_status).toBe("partially_paid");
    expect(afterUnassign2.paid_amount_ils).toBe(400);
    expect(afterUnassign2.partial_payments?.map((e) => e.doc_id)).toEqual([5001]);

    const rowsAfterUnassign2 = sheet.rowsIn("2026");
    expect(rowsAfterUnassign2).toHaveLength(2);
    expect(rowsAfterUnassign2.find((r) => r.dateA === "טרם")?.grossD).toBe(600);
    expect(rowsAfterUnassign2.find((r) => r.dateA === "15.6.26")?.grossD).toBe(400);

    // Step 4: Unassign Receipt #1 (₪400) -> reverts to unpaid (₪0 paid, single ₪1,000 'טרם' row)
    await service.unassignSumitReceipt(5001);
    const afterUnassign1 = await store.getPerformance(perfId);
    expect(afterUnassign1.payment_status).toBe("unpaid");
    expect(afterUnassign1.paid_amount_ils).toBe(0);
    expect(afterUnassign1.partial_payments ?? []).toHaveLength(0);

    const rowsAfterUnassign1 = sheet.rowsIn("2026");
    expect(rowsAfterUnassign1).toHaveLength(1);
    expect(rowsAfterUnassign1[0]).toMatchObject({
      dateA: "טרם",
      grossD: 1000,
      netE: 1000,
      titleH: expectedTitle,
    });
  });

  it("supports 3 manual partial receipts and creates 3 separate paid rows in Google Sheets", async () => {
    const { store, sheet, service } = makeHarness();
    const customer = await store.createCustomer({ full_name: "נועה כהן", products: ["sing_along"] });
    const created = await service.createPerformance({
      customer_id: customer.id,
      event_kind: "performance",
      product_key: "sing_along",
      event_date: "2026-07-01",
      price_ils: 1200,
    });
    const perfId = created.performance.id;

    await service.createManualReceipt({
      doc_date: "2026-07-01",
      amount_ils: 300,
      customer_id: customer.id,
      customer_name: "נועה כהן",
      payment_method: "cash",
      action: "match_events",
      performance_ids: [perfId],
      partial_payment: true,
    });
    expect((await store.getPerformance(perfId)).paid_amount_ils).toBe(300);
    expect(sheet.rowsIn("2026").find((r) => r.dateA === "טרם")?.grossD).toBe(900);

    await service.createManualReceipt({
      doc_date: "2026-07-05",
      amount_ils: 400,
      customer_id: customer.id,
      customer_name: "נועה כהן",
      payment_method: "bank_transfer",
      action: "match_events",
      performance_ids: [perfId],
      partial_payment: true,
    });
    expect((await store.getPerformance(perfId)).paid_amount_ils).toBe(700);
    expect(sheet.rowsIn("2026").find((r) => r.dateA === "טרם")?.grossD).toBe(500);

    await service.createManualReceipt({
      doc_date: "2026-07-10",
      amount_ils: 500,
      customer_id: customer.id,
      customer_name: "נועה כהן",
      payment_method: "cash",
      action: "match_events",
      performance_ids: [perfId],
      partial_payment: false,
    });
    const finalPerf = await store.getPerformance(perfId);
    expect(finalPerf.payment_status).toBe("paid");
    expect(finalPerf.paid_amount_ils).toBe(1200);
    expect(finalPerf.partial_payments).toHaveLength(3);

    const rows = sheet.rowsIn("2026");
    expect(rows).toHaveLength(3);
    expect(rows.filter((r) => r.dateA === "טרם")).toHaveLength(0);
    expect(rows.map((r) => r.grossD).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([300, 400, 500]);
  });

  it("handles cross-year partial payment cleanly across 2026 and 2027 tabs", async () => {
    const { store, sheet, service } = makeHarness();
    const customer = await store.createCustomer({ full_name: "רוני שחר", products: ["sing_along"] });
    const created = await service.createPerformance({
      customer_id: customer.id,
      event_kind: "performance",
      product_key: "sing_along",
      event_date: "2026-12-20",
      price_ils: 1000,
    });
    const perfId = created.performance.id;
    expect(sheet.rowsIn("2026")).toHaveLength(1);

    await service.createManualReceipt({
      doc_date: "2027-01-05",
      amount_ils: 400,
      customer_id: customer.id,
      customer_name: "רוני שחר",
      payment_method: "bank_transfer",
      action: "match_events",
      performance_ids: [perfId],
      partial_payment: true,
    });
    // Paid row in 2027, remaining 'טרם' row stays in 2026 with ₪600
    expect(sheet.rowsIn("2027")).toHaveLength(1);
    expect(sheet.rowsIn("2027")[0]).toMatchObject({ dateA: "5.1.27", grossD: 400, eventDateI: "20.12.26" });
    expect(sheet.rowsIn("2026")).toHaveLength(1);
    expect(sheet.rowsIn("2026")[0]).toMatchObject({ dateA: "טרם", grossD: 600, eventDateI: "20.12.26" });

    // Final payment in 2027 moves remaining 'טרם' out of 2026 into 2027 paid row
    await service.createManualReceipt({
      doc_date: "2027-01-20",
      amount_ils: 600,
      customer_id: customer.id,
      customer_name: "רוני שחר",
      payment_method: "bank_transfer",
      action: "match_events",
      performance_ids: [perfId],
    });
    expect(sheet.rowsIn("2026")).toHaveLength(0);
    expect(sheet.rowsIn("2027")).toHaveLength(2);
    expect(sheet.rowsIn("2027").map((r) => r.grossD).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([400, 600]);
  });

  it("updates 'טרם' row on price edits and auto-promotes to paid when price drops <= paid_amount_ils", async () => {
    const { store, sheet, service } = makeHarness();
    const customer = await store.createCustomer({ full_name: "עדי ברק", products: ["sing_along"] });
    const created = await service.createPerformance({
      customer_id: customer.id,
      event_kind: "performance",
      product_key: "sing_along",
      event_date: "2026-08-10",
      price_ils: 1000,
    });
    const perfId = created.performance.id;

    await service.createManualReceipt({
      doc_date: "2026-08-10",
      amount_ils: 400,
      customer_id: customer.id,
      customer_name: "עדי ברק",
      payment_method: "bank_transfer",
      action: "match_events",
      performance_ids: [perfId],
      partial_payment: true,
    });

    // Raise price to ₪1,200 -> 'טרם' row becomes ₪800, paid ₪400 untouched
    await service.updatePerformance(perfId, { price_ils: 1200 });
    expect((await store.getPerformance(perfId)).payment_status).toBe("partially_paid");
    expect(sheet.rowsIn("2026").find((r) => r.dateA === "טרם")?.grossD).toBe(800);
    expect(sheet.rowsIn("2026").find((r) => r.dateA === "10.8.26")?.grossD).toBe(400);

    // Lower price to ₪400 -> auto-promotes to paid and removes 'טרם' row, keeping paid ₪400
    await service.updatePerformance(perfId, { price_ils: 400 });
    expect((await store.getPerformance(perfId)).payment_status).toBe("paid");
    expect(sheet.rowsIn("2026")).toHaveLength(1);
    expect(sheet.rowsIn("2026")[0]).toMatchObject({ dateA: "10.8.26", grossD: 400 });
  });

  it("settles only the remaining balance via quick updateEventPayment on a partially_paid event and enforces validation guards", async () => {
    const { store, sheet, service } = makeHarness();
    const customer = await store.createCustomer({ full_name: "יואב מזרחי", products: ["sing_along"] });
    const p1 = (
      await service.createPerformance({
        customer_id: customer.id,
        event_kind: "performance",
        product_key: "sing_along",
        event_date: "2026-09-01",
        price_ils: 1000,
      })
    ).performance;
    const p2 = (
      await service.createPerformance({
        customer_id: customer.id,
        event_kind: "performance",
        product_key: "sing_along",
        event_date: "2026-09-08",
        price_ils: 500,
      })
    ).performance;

    // Guard: cannot set partially_paid directly via updateEventPayment
    await expect(
      service.updateEventPayment(p1.id, { payment_status: "partially_paid", payment_source: "manual" }),
    ).rejects.toMatchObject({ code: 400 });

    // Guard: partial_payment=true with 2 events rejected
    await store.insertSumitReceipt({
      doc_id: 7001,
      doc_number: 701,
      doc_date: "2026-09-01",
      customer_name: "יואב מזרחי",
      customer_phone: null,
      customer_email: null,
      description: "",
      total_agorot: 40_000,
      doc_type: 1,
      is_credit: false,
      items: [],
      status: "pending_review",
      matched_customer_id: customer.id,
      matched_performance_ids: [],
      ai_suggestion: null,
      resolution_note: "",
      sheet_synced_at: null,
      resolved_at: null,
    });
    await expect(
      service.resolveSumitReceipt(7001, {
        action: "match_events",
        customer_id: customer.id,
        performance_ids: [p1.id, p2.id],
        partial_payment: true,
      }),
    ).rejects.toMatchObject({ code: 400 });

    // Guard: partial_payment=true with non-match_events action rejected
    await expect(
      service.resolveSumitReceipt(7001, {
        action: "append_sheet",
        customer_id: customer.id,
        partial_payment: true,
      }),
    ).rejects.toMatchObject({ code: 400 });

    // Apply partial ₪400 to p1
    await service.resolveSumitReceipt(7001, {
      action: "match_events",
      customer_id: customer.id,
      performance_ids: [p1.id],
      partial_payment: true,
    });

    // Quick-mark remaining ₪600 paid via updateEventPayment
    await service.updateEventPayment(p1.id, {
      payment_status: "paid",
      payment_source: "manual",
      paid_at: "2026-09-05",
    });
    const updated = await store.getPerformance(p1.id);
    expect(updated.payment_status).toBe("paid");
    expect(updated.paid_amount_ils).toBe(1000);

    const p1Rows = sheet.rowsIn("2026").filter((r) => r.eventDateI === "1.9.26");
    expect(p1Rows).toHaveLength(2);
    expect(p1Rows.map((r) => r.grossD).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([400, 600]);
  });

  it("auto-settles as full paid (no ₪0 'טרם' row) if partial_payment=true but receipt covers full remaining balance", async () => {
    const { store, sheet, service } = makeHarness();
    const customer = await store.createCustomer({ full_name: "תמר אברהם", products: ["sing_along"] });
    const p = (
      await service.createPerformance({
        customer_id: customer.id,
        event_kind: "performance",
        product_key: "sing_along",
        event_date: "2026-10-12",
        price_ils: 500,
      })
    ).performance;

    await service.createManualReceipt({
      doc_date: "2026-10-12",
      amount_ils: 500,
      customer_id: customer.id,
      customer_name: "תמר אברהם",
      payment_method: "cash",
      action: "match_events",
      performance_ids: [p.id],
      partial_payment: true,
    });
    const finalPerf = await store.getPerformance(p.id);
    expect(finalPerf.payment_status).toBe("paid");
    expect(sheet.rowsIn("2026")).toHaveLength(1);
    expect(sheet.rowsIn("2026")[0]!.dateA).toBe("שולם במזומן 12.10.26");
    expect(sheet.rowsIn("2026")[0]!.grossD).toBe(500);
  });

  it("trivially auto-matches pre-split installments via ingestSumitReceipts, splits Income Sheet rows, and cleanly unassigns", async () => {
    const { store, sheet, service } = makeHarness();
    const customer = await store.createCustomer({ full_name: "עידן שחר", products: ["sing_along"] });
    const created = (
      await service.createPerformance({
        customer_id: customer.id,
        event_kind: "performance",
        product_key: "sing_along",
        event_date: "2026-06-15",
        price_ils: 1000,
        payment_terms: "installments",
        payment_installments: [
          { due_date: "2026-06-01", amount_ils: 400, label: "מקדמה" },
          { due_date: "2026-06-20", amount_ils: 600, label: "יתרה" },
        ],
      })
    ).performance;
    const [inst1, inst2] = created.payment_installments!;
    expect(sheet.rowsIn("2026")).toHaveLength(2);
    expect(sheet.rowsIn("2026")[0]).toMatchObject({ dateA: "טרם", grossD: 400 });
    expect(sheet.rowsIn("2026")[0]?.titleH).toContain("תשלום 1/2");
    expect(sheet.rowsIn("2026")[1]).toMatchObject({ dateA: "טרם", grossD: 600 });
    expect(sheet.rowsIn("2026")[1]?.titleH).toContain("תשלום 2/2");

    // Receipt #1 (₪400 near inst1 due_date) trivially auto-matches installment #1
    const sync1 = await service.ingestSumitReceipts([
      {
        doc_id: 9101,
        number: 301,
        date: "2026-06-02",
        customer: "עידן שחר",
        total_agorot: 40_000,
        doc_type: 1,
        is_credit: false,
        description: "מקדמה",
        items: [],
      },
    ]);
    expect(sync1.auto_matched).toBe(1);
    expect(sync1.pending_review).toBe(0);

    const rec1 = await store.getSumitReceipt(9101);
    expect(rec1?.status).toBe("auto_matched");
    expect(rec1?.resolution_action).toBe("partial_payment");

    const after1 = await store.getPerformance(created.id);
    expect(after1.payment_status).toBe("partially_paid");
    expect(after1.paid_amount_ils).toBe(400);
    expect(after1.payment_installments?.[0]?.payment_status).toBe("paid");
    expect(after1.payment_installments?.[0]?.sumit_doc_id).toBe(9101);
    expect(after1.payment_installments?.[1]?.payment_status).toBe("unpaid");

    // Installment #1 row marked Paid (₪400) while installment #2 row remains 'טרם' (₪600)
    expect(sheet.rowsIn("2026")).toHaveLength(2);
    const paidRow1 = sheet.rowsIn("2026").find((r) => r.dateA === "2.6.26");
    const unpaidRow1 = sheet.rowsIn("2026").find((r) => r.dateA === "טרם");
    expect(paidRow1).toMatchObject({ grossD: 400, receiptG: "כן", eventDateI: "15.6.26" });
    expect(paidRow1?.titleH).toContain("תשלום 1/2");
    expect(unpaidRow1).toMatchObject({ grossD: 600, eventDateI: "15.6.26" });
    expect(unpaidRow1?.titleH).toContain("תשלום 2/2");

    // Receipt #2 (₪600 near inst2 due_date) trivially auto-matches installment #2 and settles the event
    const sync2 = await service.ingestSumitReceipts([
      {
        doc_id: 9102,
        number: 302,
        date: "2026-06-19",
        customer: "עידן שחר",
        total_agorot: 60_000,
        doc_type: 1,
        is_credit: false,
        description: "יתרה",
        items: [],
      },
    ]);
    expect(sync2.auto_matched).toBe(1);
    expect(sync2.pending_review).toBe(0);

    const rec2 = await store.getSumitReceipt(9102);
    expect(rec2?.status).toBe("auto_matched");
    expect(rec2?.resolution_action).toBe("match_events");

    const after2 = await store.getPerformance(created.id);
    expect(after2.payment_status).toBe("paid");
    expect(after2.paid_amount_ils).toBe(1000);
    expect(after2.payment_installments?.every((i) => i.payment_status === "paid")).toBe(true);
    expect(sheet.rowsIn("2026").filter((r) => r.dateA === "טרם")).toHaveLength(0);
    expect(sheet.rowsIn("2026")).toHaveLength(2);
    expect(sheet.rowsIn("2026").map((r) => r.grossD).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([400, 600]);

    // Unassigning Receipt #2 reverts installment #2, restores 'טרם' (₪600), and keeps Receipt #1's paid row
    await service.unassignSumitReceipt(9102);
    const afterUnassign = await store.getPerformance(created.id);
    expect(afterUnassign.payment_status).toBe("partially_paid");
    expect(afterUnassign.paid_amount_ils).toBe(400);
    expect(afterUnassign.payment_installments?.find((i) => i.id === inst1!.id)?.payment_status).toBe("paid");
    expect(afterUnassign.payment_installments?.find((i) => i.id === inst2!.id)?.payment_status).toBe("unpaid");
    expect(sheet.rowsIn("2026")).toHaveLength(2);
    expect(sheet.rowsIn("2026").find((r) => r.dateA === "2.6.26")?.grossD).toBe(400);
    expect(sheet.rowsIn("2026").find((r) => r.dateA === "טרם")?.grossD).toBe(600);
  });

  it("never auto-matches partial receipts for non-pre-split events and blocks ambiguous or overdue-blocked installment auto-matches", async () => {
    const { store, sheet, service } = makeHarness();

    // 1. Non-pre-split event: ₪400 partial receipt MUST stay pending_review until manually approved
    const regularCust = await store.createCustomer({ full_name: "נועה גל", products: ["sing_along"] });
    const regularEv = (
      await service.createPerformance({
        customer_id: regularCust.id,
        event_kind: "performance",
        product_key: "sing_along",
        event_date: "2026-07-10",
        price_ils: 1000,
      })
    ).performance;

    const regSync = await service.ingestSumitReceipts([
      {
        doc_id: 9201,
        number: 401,
        date: "2026-07-10",
        customer: "נועה גל",
        total_agorot: 40_000,
        doc_type: 1,
        is_credit: false,
        description: "תשלום חלקי",
        items: [],
      },
    ]);
    expect(regSync.auto_matched).toBe(0);
    expect(regSync.pending_review).toBe(1);
    expect((await store.getPerformance(regularEv.id)).payment_status).toBe("unpaid");

    // Manual approval as partial payment works and splits the Income Sheet row
    await service.resolveSumitReceipt(9201, {
      action: "match_events",
      customer_id: regularCust.id,
      performance_ids: [regularEv.id],
      partial_payment: true,
    });
    expect((await store.getPerformance(regularEv.id)).payment_status).toBe("partially_paid");
    const regRows = sheet.rowsIn("2026").filter((r) => r.customerB === "נועה גל");
    expect(regRows).toHaveLength(2);
    expect(regRows.find((r) => r.dateA === "10.7.26")?.grossD).toBe(400);
    expect(regRows.find((r) => r.dateA === "טרם")?.grossD).toBe(600);

    // 2. Ambiguous pre-split installments: two events with matching ₪400 installment in ±14d window -> pending_review
    const ambigCust = await store.createCustomer({ full_name: "רון אלון", products: ["sing_along"] });
    await service.createPerformance({
      customer_id: ambigCust.id,
      event_kind: "performance",
      product_key: "sing_along",
      event_date: "2026-08-10",
      price_ils: 1000,
      payment_terms: "installments",
      payment_installments: [
        { due_date: "2026-08-01", amount_ils: 400 },
        { due_date: "2026-08-20", amount_ils: 600 },
      ],
    });
    await service.createPerformance({
      customer_id: ambigCust.id,
      event_kind: "performance",
      product_key: "sing_along",
      event_date: "2026-08-18",
      price_ils: 1000,
      payment_terms: "installments",
      payment_installments: [
        { due_date: "2026-08-05", amount_ils: 400 },
        { due_date: "2026-08-25", amount_ils: 600 },
      ],
    });

    const ambigSync = await service.ingestSumitReceipts([
      {
        doc_id: 9202,
        number: 402,
        date: "2026-08-03",
        customer: "רון אלון",
        total_agorot: 40_000,
        doc_type: 1,
        is_credit: false,
        description: "מקדמה",
        items: [],
      },
    ]);
    expect(ambigSync.auto_matched).toBe(0);
    expect(ambigSync.pending_review).toBe(1);

    // 3. Overdue-earlier installment (>14d past due) blocks auto-matching a later installment
    const overdueCust = await store.createCustomer({ full_name: "ליאור דן", products: ["sing_along"] });
    await service.createPerformance({
      customer_id: overdueCust.id,
      event_kind: "performance",
      product_key: "sing_along",
      event_date: "2026-09-20",
      price_ils: 1000,
      payment_terms: "installments",
      payment_installments: [
        { due_date: "2026-08-01", amount_ils: 300, label: "מקדמה ישנה" },
        { due_date: "2026-09-20", amount_ils: 700, label: "יתרה" },
      ],
    });

    const overdueSync = await service.ingestSumitReceipts([
      {
        doc_id: 9203,
        number: 403,
        date: "2026-09-20",
        customer: "ליאור דן",
        total_agorot: 70_000,
        doc_type: 1,
        is_credit: false,
        description: "יתרה",
        items: [],
      },
    ]);
    expect(overdueSync.auto_matched).toBe(0);
    expect(overdueSync.pending_review).toBe(1);
  });

  it("updates and reverts per-installment Income Sheet rows on manual updateInstallmentPayment and manual receipt with explicit installment_id", async () => {
    const { store, sheet, service } = makeHarness();
    const customer = await store.createCustomer({ full_name: "דנה אור", products: ["sing_along"] });
    const created = (
      await service.createPerformance({
        customer_id: customer.id,
        event_kind: "performance",
        product_key: "sing_along",
        event_date: "2026-11-15",
        price_ils: 1000,
        payment_terms: "installments",
        payment_installments: [
          { due_date: "2026-11-01", amount_ils: 400, label: "מקדמה" },
          { due_date: "2026-11-20", amount_ils: 600, label: "יתרה" },
        ],
      })
    ).performance;
    const [inst1, inst2] = created.payment_installments!;
    expect(sheet.rowsIn("2026")).toHaveLength(2);

    // Manual toggle of installment #1 marks installment #1 row paid (₪400) while #2 stays 'טרם' (₪600)
    const afterInst1 = await service.updateInstallmentPayment(created.id, inst1!.id, {
      payment_status: "paid",
      payment_source: "manual",
      paid_at: "2026-11-02",
    });
    expect(afterInst1.payment_status).toBe("partially_paid");
    expect(afterInst1.paid_amount_ils).toBe(400);
    expect(sheet.rowsIn("2026")).toHaveLength(2);
    expect(sheet.rowsIn("2026").find((r) => r.dateA === "שולם 2.11.26")?.grossD).toBe(400);
    expect(sheet.rowsIn("2026").find((r) => r.dateA === "טרם")?.grossD).toBe(600);

    // Manual toggle of installment #2 marks installment #2 row paid (₪600)
    const afterInst2 = await service.updateInstallmentPayment(created.id, inst2!.id, {
      payment_status: "paid",
      payment_source: "manual",
      paid_at: "2026-11-21",
    });
    expect(afterInst2.payment_status).toBe("paid");
    expect(afterInst2.paid_amount_ils).toBe(1000);
    expect(sheet.rowsIn("2026").filter((r) => r.dateA === "טרם")).toHaveLength(0);
    expect(sheet.rowsIn("2026")).toHaveLength(2);

    // Reverting installment #2 reverts ONLY installment #2's row back to 'טרם' (₪600)
    const afterRevert2 = await service.updateInstallmentPayment(created.id, inst2!.id, {
      payment_status: "unpaid",
    });
    expect(afterRevert2.payment_status).toBe("partially_paid");
    expect(afterRevert2.paid_amount_ils).toBe(400);
    expect(sheet.rowsIn("2026")).toHaveLength(2);
    expect(sheet.rowsIn("2026").find((r) => r.dateA === "שולם 2.11.26")?.grossD).toBe(400);
    expect(sheet.rowsIn("2026").find((r) => r.dateA === "טרם")?.grossD).toBe(600);

    // Now settle installment #2 via createManualReceipt with explicit installment_id
    await service.createManualReceipt({
      doc_date: "2026-11-22",
      amount_ils: 600,
      customer_id: customer.id,
      customer_name: "דנה אור",
      doc_number: 55,
      payment_method: "cash",
      description: "יתרה במזומן",
      action: "match_events",
      performance_ids: [created.id],
      installment_id: inst2!.id,
    });
    const finalPerf = await store.getPerformance(created.id);
    expect(finalPerf.payment_status).toBe("paid");
    expect(finalPerf.paid_amount_ils).toBe(1000);
    expect(sheet.rowsIn("2026").filter((r) => r.dateA === "טרם")).toHaveLength(0);
    expect(sheet.rowsIn("2026")).toHaveLength(2);
    expect(sheet.rowsIn("2026").find((r) => r.dateA === "שולם במזומן 22.11.26")?.grossD).toBe(600);
  });
});
