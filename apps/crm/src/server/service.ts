import crypto from "node:crypto";
import {
  filterAndSortCustomers,
  type NextContactFilter,
  type SortDir,
  type SortKey,
} from "../shared/filters.js";
import type {
  AppConfigProductSummary,
  AppStateResponse,
  BusinessSettings,
  Customer,
  CustomerActivity,
  CustomerTimelineItem,
  CustomerTimelineResponse,
  EmailPreviewResponse,
  MessageLogEntry,
  NotificationItem,
  PaymentLinkPreviewResponse,
  PaymentReminderItem,
  PaymentSource,
  PaymentStatus,
  Performance,
  ProductConfig,
  ProductKind,
  RecurringLessonSeries,
  RuntimeConfig,
  SettingsResponse,
  StatusConfig,
  SumitAiAction,
  SumitReceiptRecord,
  SumitReceiptStatus,
  WhatsappPreviewResponse,
} from "../shared/types.js";
import type { SmtpConfig, SumitSyncConfig } from "./config.js";
import {
  ApiError,
  type ActivityCreateData,
  type ActivityUpdateData,
  type CrmStore,
  type CustomerCreateData,
  type CustomerUpdateData,
  type PerformanceCreateData,
  type PerformanceListFilters,
  type PerformanceUpdateData,
  type RecurringSeriesCreateData,
  type RecurringSeriesUpdateFromDateData,
} from "./db.js";
import {
  buildSheetRowDescriptor,
  NoopIncomeSheetClient,
  type IncomeSheetClient,
  type SheetRowLocator,
} from "./incomeSheet.js";
import { normalizePhoneForWa, offerEmail, sendMail, whatsappMessage } from "./mailer.js";
import {
  buildPaymentLinkPreview,
  computePendingPaymentReminders,
  defaultPaymentSender,
  type PaymentMessageSender,
} from "./messaging.js";
import { KEY_RE } from "./schemas.js";
import {
  findDeterministicMatch,
  NoopReceiptAiCorrelator,
  type IncomingSumitReceipt,
  type ReceiptAiCorrelator,
} from "./sumitCorrelator.js";
import { addDaysIso, extractSheetYear, formatSheetDate, nowIso, shiftIsoDate, todayIso } from "./time.js";

export type CrmStorePort = Pick<
  CrmStore,
  | "tz"
  | "ping"
  | "withTransaction"
  | "loadRuntimeConfig"
  | "updateSettings"
  | "upsertStatus"
  | "deleteStatus"
  | "upsertProduct"
  | "deleteProduct"
  | "listCustomers"
  | "listUnreadNotifications"
  | "getCustomer"
  | "startTimer"
  | "createCustomer"
  | "updateCustomer"
  | "deleteCustomer"
  | "adjustCustomerPrepaidCredits"
  | "listActivities"
  | "createActivity"
  | "updateActivity"
  | "deleteActivity"
  | "listPerformances"
  | "getPerformance"
  | "createPerformance"
  | "updatePerformance"
  | "deletePerformance"
  | "listRecurringSeries"
  | "getRecurringSeries"
  | "ensureSeriesHorizon"
  | "createRecurringSeries"
  | "updateRecurringSeriesFromDate"
  | "cancelRecurringSeriesFromDate"
  | "markPerformancePayment"
  | "markPerformancePaymentLinkSent"
  | "markPerformanceReminderSent"
  | "dismissPerformanceReminder"
  | "updatePerformanceSheetSync"
  | "listEventsDueForSheetSync"
  | "getSumitReceipt"
  | "listSumitReceipts"
  | "getMaxSumitDocId"
  | "insertSumitReceipt"
  | "updateSumitReceiptResolution"
  | "logMessage"
  | "getMessageLog"
  | "notify"
  | "markNotificationRead"
>;

const CONTACT_ACTIVITY_KINDS = new Set(["call", "meeting", "quote"]);
const REPEATING_SHEET_ROLLING_DAYS = 7;

export function computeLastContactAt(
  activities: readonly CustomerActivity[],
  messages: readonly MessageLogEntry[],
): string | null {
  let latest: string | null = null;
  for (const a of activities) {
    if (CONTACT_ACTIVITY_KINDS.has(a.kind)) {
      if (!latest || a.created_at > latest) latest = a.created_at;
    }
  }
  for (const m of messages) {
    if (m.mode !== "failed" && m.mode !== "opened") {
      if (!latest || m.sent_at > latest) latest = m.sent_at;
    }
  }
  return latest;
}

export interface FollowupRunner {
  runNow(): Promise<void>;
}

export interface CrmServiceDeps {
  store: CrmStorePort;
  smtp: SmtpConfig;
  scheduler: FollowupRunner;
  incomeSheet?: IncomeSheetClient;
  aiCorrelator?: ReceiptAiCorrelator;
  sumitSync?: SumitSyncConfig;
  paymentSender?: PaymentMessageSender;
}

export interface ListCustomersOptions {
  query?: string;
  phone?: string;
  email?: string;
  status?: string;
  product?: string;
  next_contact?: NextContactFilter;
  sort_by?: SortKey;
  sort_dir?: SortDir;
  limit?: number;
  offset?: number;
}

export interface ListCustomersResult {
  total: number;
  returned: number;
  offset: number;
  customers: Customer[];
}

export class CrmService {
  readonly store: CrmStorePort;
  readonly smtp: SmtpConfig;
  readonly scheduler: FollowupRunner;
  readonly incomeSheet: IncomeSheetClient;
  readonly aiCorrelator: ReceiptAiCorrelator;
  readonly sumitSync: SumitSyncConfig;
  readonly paymentSender: PaymentMessageSender;

  constructor({
    store,
    smtp,
    scheduler,
    incomeSheet,
    aiCorrelator,
    sumitSync,
    paymentSender,
  }: CrmServiceDeps) {
    this.store = store;
    this.smtp = smtp;
    this.scheduler = scheduler;
    this.incomeSheet = incomeSheet ?? new NoopIncomeSheetClient();
    this.aiCorrelator = aiCorrelator ?? new NoopReceiptAiCorrelator();
    this.sumitSync = sumitSync ?? { budgetInternalUrl: "", internalSecret: "" };
    this.paymentSender = paymentSender ?? defaultPaymentSender;
  }

  async getState(): Promise<AppStateResponse> {
    await this.store.ensureSeriesHorizon();
    const [cfg, customers, performances, recurringSeries, pendingSumitReceipts, notifications] =
      await Promise.all([
        this.store.loadRuntimeConfig(),
        this.store.listCustomers(),
        this.store.listPerformances(),
        this.store.listRecurringSeries(),
        this.store.listSumitReceipts("pending_review"),
        this.store.listUnreadNotifications(),
      ]);
    const productsSummary: Record<string, AppConfigProductSummary> = {};
    for (const key of cfg.productOrder) {
      const p = cfg.products[key];
      if (p) {
        productsSummary[key] = {
          title: p.title,
          kind: p.kind ?? "performance",
          default_duration_minutes: p.default_duration_minutes ?? null,
          default_price_ils: p.default_price_ils ?? null,
          payment_link: p.payment_link ?? "",
        };
      }
    }
    const paymentReminders = computePendingPaymentReminders(
      performances,
      cfg,
      todayIso(this.store.tz),
      this.paymentSender,
    );
    return {
      customers,
      performances,
      recurring_series: recurringSeries,
      payment_reminders: paymentReminders,
      pending_sumit_receipts: pendingSumitReceipts,
      notifications,
      config: {
        statuses: cfg.statusOrder.map((k) => cfg.statuses[k]!),
        products: productsSummary,
        followup_days: cfg.settings.followup_days,
        email_mode: this.smtp.host ? "real" : "simulated",
        business_name: cfg.settings.business_name,
        income_sheet_configured: this.incomeSheet.enabled,
        sumit_sync_configured: Boolean(this.sumitSync.budgetInternalUrl),
      },
    };
  }

  async getSettings(): Promise<SettingsResponse> {
    const cfg = await this.store.loadRuntimeConfig();
    return {
      settings: cfg.settings,
      products: cfg.productOrder.map((k) => cfg.products[k]!),
      statuses: cfg.statusOrder.map((k) => cfg.statuses[k]!),
      email_mode: this.smtp.host ? "real" : "simulated",
      smtp_from: this.smtp.from_email || this.smtp.user || "",
    };
  }

  async listCustomers(options: ListCustomersOptions = {}): Promise<ListCustomersResult> {
    const [cfg, customers] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.listCustomers(),
    ]);
    const statusLabels: Record<string, string> = {};
    for (const key of cfg.statusOrder) {
      const st = cfg.statuses[key];
      if (st) statusLabels[key] = st.label;
    }

    const today = todayIso(this.store.tz);
    const weekEnd = addDaysIso(7, new Date(), this.store.tz).slice(0, 10);

    const filtered = filterAndSortCustomers(
      customers,
      {
        name: options.query ?? "",
        phone: options.phone ?? "",
        email: options.email ?? "",
        status: options.status ?? "",
        product: options.product ?? "",
        nextContact: options.next_contact ?? "",
      },
      {
        key: options.sort_by ?? "created_at",
        dir: options.sort_dir ?? "desc",
      },
      statusLabels,
      today,
      weekEnd,
    );

    const offset = Math.max(0, options.offset ?? 0);
    const sliced =
      options.limit !== undefined
        ? filtered.slice(offset, offset + Math.max(0, options.limit))
        : filtered.slice(offset);

    return {
      total: filtered.length,
      returned: sliced.length,
      offset,
      customers: sliced,
    };
  }

  async getCustomer(id: number): Promise<Customer> {
    return this.store.getCustomer(id);
  }

  async createCustomer(data: CustomerCreateData): Promise<Customer> {
    const cfg = await this.store.loadRuntimeConfig();
    return this.store.createCustomer(data, cfg);
  }

  async updateCustomer(id: number, data: CustomerUpdateData): Promise<Customer> {
    const cfg = await this.store.loadRuntimeConfig();
    return this.store.updateCustomer(id, data, cfg);
  }

  async deleteCustomer(id: number): Promise<void> {
    await this.store.deleteCustomer(id);
  }

  async getCustomerMessages(id: number, verifyExists = false): Promise<MessageLogEntry[]> {
    if (verifyExists) {
      await this.store.getCustomer(id);
    }
    return this.store.getMessageLog(id);
  }

  async getCustomerTimeline(id: number): Promise<CustomerTimelineResponse> {
    await this.store.getCustomer(id);
    const [activities, messages, performances] = await Promise.all([
      this.store.listActivities(id),
      this.store.getMessageLog(id),
      this.store.listPerformances({ customerId: id }),
    ]);

    // Exclude legacy "whatsapp opened" entries (wa.me links may not have been sent).
    const verifiedMessages = messages.filter(
      (m) => !(m.channel === "whatsapp" && m.mode === "opened"),
    );

    const items: CustomerTimelineItem[] = [
      ...activities.map(
        (activity): CustomerTimelineItem => ({
          item_type: "activity",
          timestamp: activity.created_at,
          activity,
        }),
      ),
      ...verifiedMessages.map(
        (message): CustomerTimelineItem => ({
          item_type: "message",
          timestamp: message.sent_at,
          message,
        }),
      ),
      ...performances.map(
        (performance): CustomerTimelineItem => ({
          item_type: "performance",
          timestamp: `${performance.event_date}T${performance.event_time ?? "00:00"}:00`,
          performance,
        }),
      ),
    ];

    const timelineItemId = (item: CustomerTimelineItem): number => {
      if (item.item_type === "activity") return item.activity.id;
      if (item.item_type === "message") return item.message.id;
      return item.performance.id;
    };

    items.sort((a, b) => {
      if (a.timestamp !== b.timestamp) {
        return b.timestamp.localeCompare(a.timestamp);
      }
      return timelineItemId(b) - timelineItemId(a);
    });

    return {
      customer_id: id,
      last_contact_at: computeLastContactAt(activities, verifiedMessages),
      items,
    };
  }

  async addCustomerActivity(
    id: number,
    data: ActivityCreateData,
  ): Promise<{ activity: CustomerActivity; customer: Customer }> {
    return this.store.createActivity(id, data);
  }

  async updateCustomerActivity(
    customerId: number,
    activityId: number,
    data: ActivityUpdateData,
  ): Promise<CustomerActivity> {
    return this.store.updateActivity(customerId, activityId, data);
  }

  async deleteCustomerActivity(customerId: number, activityId: number): Promise<void> {
    await this.store.deleteActivity(customerId, activityId);
  }

  // --------------------------------------------------- Income Sheet helpers
  private resolveYearTab(dateStr: string | null | undefined): string {
    return extractSheetYear(dateStr) || todayIso(this.store.tz).slice(0, 4);
  }

  private locatorOf(p: Performance, cfg: RuntimeConfig): SheetRowLocator | null {
    if (!p.sheet_synced_at) return null;
    const desc = buildSheetRowDescriptor(p, cfg);
    const tab =
      p.sheet_row_tab ||
      extractSheetYear(p.paid_at) ||
      extractSheetYear(p.sheet_row_date) ||
      desc.year ||
      todayIso(this.store.tz).slice(0, 4);
    return {
      tab,
      customer: p.sheet_row_customer || desc.customer,
      date: p.sheet_row_date || desc.date,
      title: p.sheet_row_title || desc.title,
    };
  }

  private async syncNewUnpaidEventToSheet(p: Performance, cfg: RuntimeConfig): Promise<void> {
    if (!this.incomeSheet.enabled) return;
    if (p.status === "canceled" || (p.payment_status ?? "unpaid") !== "unpaid") return;
    if (p.sheet_synced_at || p.sheet_consolidated_by_doc_id) return;
    const desc = buildSheetRowDescriptor(p, cfg);
    const tab = desc.year || this.resolveYearTab(p.event_date);
    try {
      await this.incomeSheet.appendUnpaidRow({
        tab,
        customer: desc.customer,
        grossAmount: desc.amount,
        netAmount: desc.amount,
        title: desc.title,
        eventDate: desc.date,
      });
      await this.store.updatePerformanceSheetSync(p.id, {
        sheet_synced_at: nowIso(this.store.tz),
        sheet_row_tab: tab,
        sheet_row_customer: desc.customer,
        sheet_row_date: desc.date,
        sheet_row_title: desc.title,
      });
    } catch (err) {
      console.warn(`[sheets] failed to append unpaid row for event ${p.id}:`, err instanceof Error ? err.message : err);
    }
  }

  private async syncEditedEventToSheet(prev: Performance, next: Performance, cfg: RuntimeConfig): Promise<void> {
    if (!this.incomeSheet.enabled) return;
    const locator = this.locatorOf(prev, cfg);

    // If an unpaid synced event was canceled, delete its "טרם" row from the Sheet.
    if (next.status === "canceled") {
      if (locator && (prev.payment_status ?? "unpaid") === "unpaid") {
        try {
          await this.incomeSheet.deleteMatchingRows([locator]);
          await this.store.updatePerformanceSheetSync(next.id, {
            sheet_synced_at: null,
            sheet_row_tab: null,
            sheet_row_customer: null,
            sheet_row_date: null,
            sheet_row_title: null,
          });
        } catch (err) {
          console.warn(`[sheets] failed to delete canceled event ${next.id}:`, err instanceof Error ? err.message : err);
        }
      }
      return;
    }

    // If unpaid synced event was rescheduled or price/title changed, update in place (or move across years).
    if (locator && (next.payment_status ?? "unpaid") === "unpaid") {
      const desc = buildSheetRowDescriptor(next, cfg);
      const targetTab = desc.year || this.resolveYearTab(next.event_date);
      const changed =
        targetTab !== locator.tab ||
        desc.customer !== locator.customer ||
        desc.date !== locator.date ||
        desc.title !== locator.title ||
        next.price_ils !== prev.price_ils;
      if (changed) {
        try {
          const updated = await this.incomeSheet.updateUnpaidRow(locator, {
            tab: targetTab,
            customer: desc.customer,
            grossAmount: desc.amount,
            netAmount: desc.amount,
            title: desc.title,
            eventDate: desc.date,
          });
          if (updated) {
            await this.store.updatePerformanceSheetSync(next.id, {
              sheet_synced_at: nowIso(this.store.tz),
              sheet_row_tab: targetTab,
              sheet_row_customer: desc.customer,
              sheet_row_date: desc.date,
              sheet_row_title: desc.title,
            });
          }
        } catch (err) {
          console.warn(`[sheets] failed to update event ${next.id}:`, err instanceof Error ? err.message : err);
        }
      }
    }
  }

  private async syncPaidEventToSheet(
    p: Performance,
    cfg: RuntimeConfig,
    opts: {
      paidDateIso: string;
      source: PaymentSource;
      grossAmount?: number | null;
      customerOverride?: string;
    },
  ): Promise<boolean> {
    if (!this.incomeSheet.enabled) return false;
    const desc = buildSheetRowDescriptor(p, cfg);
    const targetTab = this.resolveYearTab(opts.paidDateIso);
    const formattedPaidDate = formatSheetDate(opts.paidDateIso);
    const receivedText =
      opts.source === "sumit"
        ? formattedPaidDate
        : opts.source === "manual_cash"
          ? `שולם במזומן ${formattedPaidDate}`
          : `שולם ${formattedPaidDate}`;
    const receiptIssued = opts.source === "sumit" ? "כן" : "להנפיק קבלה";
    const amount = opts.grossAmount ?? desc.amount;
    const customer = opts.customerOverride?.trim() || desc.customer;
    const locator = this.locatorOf(p, cfg);

    try {
      let updated = false;
      if (locator) {
        updated = await this.incomeSheet.markRowPaid(locator, {
          targetTab,
          receivedText,
          receiptIssued,
          grossAmount: amount,
          netAmount: amount,
          customer,
          title: desc.title,
          eventDate: desc.date,
        });
      }
      if (!updated) {
        await this.incomeSheet.appendPaidRow({
          tab: targetTab,
          receivedText,
          customer,
          grossAmount: amount,
          netAmount: amount,
          receiptIssued,
          title: desc.title,
          eventDate: desc.date,
        });
      }
      await this.store.updatePerformanceSheetSync(p.id, {
        sheet_synced_at: nowIso(this.store.tz),
        sheet_row_tab: targetTab,
        sheet_row_customer: customer,
        sheet_row_date: desc.date,
        sheet_row_title: desc.title,
      });
      return true;
    } catch (err) {
      console.warn(`[sheets] failed to mark event ${p.id} paid:`, err instanceof Error ? err.message : err);
      return false;
    }
  }

  /** Sweeps eligible unpaid events (ad-hoc/performances + repeating lessons within 7 days) to the Sheet. */
  async syncDueEventsToIncomeSheet(): Promise<number> {
    if (!this.incomeSheet.enabled) return 0;
    const cfg = await this.store.loadRuntimeConfig();
    const rollingEnd = shiftIsoDate(todayIso(this.store.tz), REPEATING_SHEET_ROLLING_DAYS);
    const due = await this.store.listEventsDueForSheetSync(rollingEnd);
    let synced = 0;
    for (const p of due) {
      await this.syncNewUnpaidEventToSheet(p, cfg);
      synced += 1;
    }
    return synced;
  }

  // ------------------------------------------------------------ performances
  async listPerformances(filters: PerformanceListFilters = {}): Promise<Performance[]> {
    await this.store.ensureSeriesHorizon();
    return this.store.listPerformances(filters);
  }

  async getPerformance(id: number): Promise<Performance> {
    return this.store.getPerformance(id);
  }

  async createPerformance(
    data: PerformanceCreateData,
  ): Promise<{ performance: Performance; customer: Customer }> {
    const cfg = await this.store.loadRuntimeConfig();
    const result = await this.store.createPerformance(data, cfg);
    // Performances & ad-hoc lessons sync immediately to the Income Sheet as unpaid ("טרם").
    if (
      result.performance.status !== "canceled" &&
      (result.performance.payment_status ?? "unpaid") === "unpaid"
    ) {
      await this.syncNewUnpaidEventToSheet(result.performance, cfg);
    }
    return {
      performance: await this.store.getPerformance(result.performance.id),
      customer: result.customer,
    };
  }

  async updatePerformance(id: number, data: PerformanceUpdateData): Promise<Performance> {
    const [cfg, prev] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.getPerformance(id),
    ]);
    const next = await this.store.updatePerformance(id, data, cfg);
    await this.syncEditedEventToSheet(prev, next, cfg);
    if (
      (prev.payment_status ?? "unpaid") !== "paid" &&
      next.payment_status === "paid" &&
      next.payment_source !== "bundle"
    ) {
      await this.syncPaidEventToSheet(next, cfg, {
        paidDateIso: next.paid_at || todayIso(this.store.tz),
        source: next.payment_source ?? "manual",
      });
    }
    return this.store.getPerformance(id);
  }

  async deletePerformance(id: number): Promise<void> {
    const cfg = await this.store.loadRuntimeConfig();
    const deleted = await this.store.deletePerformance(id);
    const locator = this.locatorOf(deleted, cfg);
    if (this.incomeSheet.enabled && locator && (deleted.payment_status ?? "unpaid") === "unpaid") {
      try {
        await this.incomeSheet.deleteMatchingRows([locator]);
      } catch (err) {
        console.warn(`[sheets] failed to delete removed event ${id}:`, err instanceof Error ? err.message : err);
      }
    }
  }

  // ------------------------------------------------ recurring lesson series
  async listRecurringSeries(customerId?: number): Promise<RecurringLessonSeries[]> {
    return this.store.listRecurringSeries(customerId);
  }

  async createRecurringSeries(
    data: RecurringSeriesCreateData,
  ): Promise<{ series: RecurringLessonSeries; performances: Performance[]; customer: Customer }> {
    const cfg = await this.store.loadRuntimeConfig();
    const defaultLessonKey =
      data.product_key ??
      (cfg.products.vocal_lesson
        ? "vocal_lesson"
        : cfg.productOrder.find((k) => cfg.products[k]?.kind === "lesson") ?? null);
    const result = await this.store.createRecurringSeries(
      { ...data, product_key: defaultLessonKey },
      cfg,
    );
    await this.syncDueEventsToIncomeSheet();
    return result;
  }

  async updateRecurringSeriesFromDate(
    seriesId: number,
    fromDate: string,
    data: RecurringSeriesUpdateFromDateData,
  ): Promise<{ series: RecurringLessonSeries; updatedCount: number }> {
    const cfg = await this.store.loadRuntimeConfig();
    const { series, updatedPerformances, previousSnapshots, removedPerformances } =
      await this.store.updateRecurringSeriesFromDate(seriesId, fromDate, data, cfg);

    for (const next of updatedPerformances) {
      const prev = previousSnapshots.get(next.id);
      if (prev) {
        await this.syncEditedEventToSheet(prev, next, cfg);
      }
    }
    if (this.incomeSheet.enabled && removedPerformances.length > 0) {
      const locators = removedPerformances
        .filter((p) => (p.payment_status ?? "unpaid") === "unpaid")
        .map((p) => this.locatorOf(p, cfg))
        .filter((l): l is SheetRowLocator => l !== null);
      if (locators.length > 0) {
        try {
          await this.incomeSheet.deleteMatchingRows(locators);
        } catch (err) {
          console.warn(`[sheets] failed to delete truncated series rows:`, err instanceof Error ? err.message : err);
        }
      }
    }
    await this.syncDueEventsToIncomeSheet();
    return { series, updatedCount: updatedPerformances.length };
  }

  async cancelRecurringSeriesFromDate(
    seriesId: number,
    fromDate: string,
  ): Promise<{ series: RecurringLessonSeries; canceledCount: number }> {
    const cfg = await this.store.loadRuntimeConfig();
    const { series, canceledPerformances } = await this.store.cancelRecurringSeriesFromDate(
      seriesId,
      fromDate,
    );
    if (this.incomeSheet.enabled && canceledPerformances.length > 0) {
      const locators = canceledPerformances
        .map((p) => this.locatorOf(p, cfg))
        .filter((l): l is SheetRowLocator => l !== null);
      if (locators.length > 0) {
        try {
          await this.incomeSheet.deleteMatchingRows(locators);
          for (const p of canceledPerformances) {
            if (p.sheet_synced_at) {
              await this.store.updatePerformanceSheetSync(p.id, {
                sheet_synced_at: null,
                sheet_row_tab: null,
                sheet_row_customer: null,
                sheet_row_date: null,
                sheet_row_title: null,
              });
            }
          }
        } catch (err) {
          console.warn(`[sheets] failed to delete canceled series rows:`, err instanceof Error ? err.message : err);
        }
      }
    }
    return { series, canceledCount: canceledPerformances.length };
  }

  // ------------------------------------------------- payments & reminders
  async updateEventPayment(
    id: number,
    input: { payment_status: PaymentStatus; payment_source?: PaymentSource; paid_at?: string | null },
  ): Promise<Performance> {
    const [cfg, prev] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.getPerformance(id),
    ]);
    const paidAt =
      input.payment_status === "paid"
        ? input.paid_at || todayIso(this.store.tz)
        : null;
    const source: PaymentSource =
      input.payment_status === "paid"
        ? input.payment_source && input.payment_source !== "none"
          ? input.payment_source
          : "manual"
        : "none";

    await this.store.markPerformancePayment(id, {
      payment_status: input.payment_status,
      payment_source: source,
      paid_at: paidAt,
    });

    if (input.payment_status === "paid" && source !== "bundle") {
      await this.syncPaidEventToSheet(prev, cfg, {
        paidDateIso: paidAt!,
        source,
      });
    }
    return this.store.getPerformance(id);
  }

  async previewPaymentLink(performanceId: number): Promise<PaymentLinkPreviewResponse> {
    const [cfg, performance] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.getPerformance(performanceId),
    ]);
    return buildPaymentLinkPreview(performance, cfg, this.paymentSender);
  }

  async markPaymentLinkSent(performanceId: number): Promise<Performance> {
    return this.store.markPerformancePaymentLinkSent(performanceId);
  }

  async listPaymentReminders(): Promise<PaymentReminderItem[]> {
    const [cfg, performances] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.listPerformances(),
    ]);
    return computePendingPaymentReminders(
      performances,
      cfg,
      todayIso(this.store.tz),
      this.paymentSender,
    );
  }

  async markPaymentReminderSent(
    performanceId: number,
    phase: "before" | "after",
  ): Promise<Performance> {
    return this.store.markPerformanceReminderSent(performanceId, phase);
  }

  async dismissPaymentReminder(performanceId: number): Promise<Performance> {
    return this.store.dismissPerformanceReminder(performanceId);
  }

  // ------------------------------------ Sumit receipt ingestion & correlation
  async listSumitReceipts(status?: SumitReceiptStatus): Promise<SumitReceiptRecord[]> {
    return this.store.listSumitReceipts(status);
  }

  async ingestSumitReceipts(
    receipts: readonly IncomingSumitReceipt[],
  ): Promise<{
    ingested: number;
    skipped: number;
    auto_matched: number;
    pending_review: number;
    refunds: number;
  }> {
    await this.store.ensureSeriesHorizon();
    const [cfg, customers] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.listCustomers(),
    ]);

    let ingested = 0;
    let skipped = 0;
    let autoMatched = 0;
    let pendingReview = 0;
    let refunds = 0;

    for (const receipt of receipts) {
      const existing = await this.store.getSumitReceipt(receipt.doc_id);
      if (existing) {
        skipped += 1;
        continue;
      }

      const amountShekels = Math.abs(receipt.total_agorot) / 100;
      const receiptLabel = receipt.number ? `#${receipt.number}` : `#${receipt.doc_id}`;

      if (receipt.is_credit || receipt.total_agorot < 0) {
        await this.store.insertSumitReceipt({
          doc_id: receipt.doc_id,
          doc_number: receipt.number ?? null,
          doc_date: receipt.date,
          customer_name: receipt.customer,
          customer_phone: receipt.customer_phone ?? null,
          customer_email: receipt.customer_email ?? null,
          description: receipt.description ?? "",
          total_agorot: receipt.total_agorot,
          doc_type: receipt.doc_type,
          is_credit: true,
          items: receipt.items,
          status: "refund_notice",
          matched_customer_id: null,
          matched_performance_ids: [],
          ai_suggestion: null,
          resolution_note: "זיכוי מ-Sumit – לטיפול ידני",
          sheet_synced_at: null,
          resolved_at: null,
        });
        await this.store.notify(
          null,
          "sumit_refund",
          `התקבל זיכוי מ-Sumit (${receiptLabel}) על סך ₪${amountShekels} מ-${receipt.customer || "לקוח"} – לטיפול ידני`,
        );
        ingested += 1;
        refunds += 1;
        continue;
      }

      const openUnpaid = await this.store.listPerformances({ paymentStatus: "unpaid" });
      const det = findDeterministicMatch(receipt, customers, openUnpaid);

      if (det.matched && det.performance) {
        const target = det.performance;
        await this.store.markPerformancePayment(target.id, {
          payment_status: "paid",
          payment_source: "sumit",
          paid_at: receipt.date,
          sumit_doc_id: receipt.doc_id,
          sumit_doc_number: receipt.number ?? null,
        });
        const sheetOk = await this.syncPaidEventToSheet(target, cfg, {
          paidDateIso: receipt.date,
          source: "sumit",
          grossAmount: amountShekels,
          customerOverride: receipt.customer || target.customer_payer_name || target.customer_name,
        });
        await this.store.insertSumitReceipt({
          doc_id: receipt.doc_id,
          doc_number: receipt.number ?? null,
          doc_date: receipt.date,
          customer_name: receipt.customer,
          customer_phone: receipt.customer_phone ?? null,
          customer_email: receipt.customer_email ?? null,
          description: receipt.description ?? "",
          total_agorot: receipt.total_agorot,
          doc_type: receipt.doc_type,
          is_credit: false,
          items: receipt.items,
          status: "auto_matched",
          matched_customer_id: target.customer_id,
          matched_performance_ids: [target.id],
          ai_suggestion: null,
          resolution_note: `הותאם אוטומטית (${det.reason})`,
          sheet_synced_at: sheetOk ? nowIso(this.store.tz) : null,
          resolved_at: nowIso(this.store.tz),
        });
        await this.store.notify(
          target.customer_id,
          "sumit_matched",
          `קבלה ${receiptLabel} מ-Sumit (₪${amountShekels}, ${receipt.customer || target.customer_name}) הותאמה אוטומטית וסומנה כשולמה`,
        );
        ingested += 1;
        autoMatched += 1;
        continue;
      }

      // Ambiguous, bundle/כרטיסייה, parent-name variant, or unmatched -> ask Gemini AI and queue for approval.
      const aiSuggestion = await this.aiCorrelator.suggest(receipt, customers, openUnpaid, cfg);
      await this.store.insertSumitReceipt({
        doc_id: receipt.doc_id,
        doc_number: receipt.number ?? null,
        doc_date: receipt.date,
        customer_name: receipt.customer,
        customer_phone: receipt.customer_phone ?? null,
        customer_email: receipt.customer_email ?? null,
        description: receipt.description ?? "",
        total_agorot: receipt.total_agorot,
        doc_type: receipt.doc_type,
        is_credit: false,
        items: receipt.items,
        status: "pending_review",
        matched_customer_id: aiSuggestion?.customer_id ?? det.customer_id,
        matched_performance_ids: aiSuggestion?.performance_ids ?? [],
        ai_suggestion: aiSuggestion,
        resolution_note: "",
        sheet_synced_at: null,
        resolved_at: null,
      });
      await this.store.notify(
        aiSuggestion?.customer_id ?? det.customer_id,
        "sumit_review",
        `קבלה ${receiptLabel} מ-Sumit (₪${amountShekels}, ${receipt.customer || "לקוח"}) ממתינה לאישור התאמה`,
      );
      ingested += 1;
      pendingReview += 1;
    }

    return {
      ingested,
      skipped,
      auto_matched: autoMatched,
      pending_review: pendingReview,
      refunds,
    };
  }

  async resolveSumitReceipt(
    docId: number,
    input: {
      action: SumitAiAction;
      customer_id?: number | null;
      performance_ids?: number[];
      bundle_lesson_count?: number | null;
      sheet_title?: string;
      note?: string;
    },
  ): Promise<SumitReceiptRecord> {
    const [cfg, receipt] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.getSumitReceipt(docId),
    ]);
    if (!receipt) throw new ApiError("הקבלה לא נמצאה", 404);

    const amountShekels = Math.abs(receipt.total_agorot) / 100;
    const paidDateFormatted = formatSheetDate(receipt.doc_date);
    const receiptTab = this.resolveYearTab(receipt.doc_date);
    const defaultItemTitle =
      input.sheet_title?.trim() ||
      receipt.items.map((i) => i.name).filter(Boolean).join(" + ") ||
      receipt.description ||
      "הכנסה מ-Sumit";

    if (input.action === "ignore") {
      return this.store.updateSumitReceiptResolution(docId, {
        status: "ignored",
        matched_customer_id: null,
        matched_performance_ids: [],
        resolution_note: input.note?.trim() || "סומן כהתעלם",
      });
    }

    if (input.action === "append_sheet") {
      let sheetSyncedAt: string | null = null;
      if (this.incomeSheet.enabled) {
        await this.incomeSheet.appendPaidRow({
          tab: receiptTab,
          receivedText: paidDateFormatted,
          customer: receipt.customer_name,
          grossAmount: amountShekels,
          netAmount: amountShekels,
          receiptIssued: "כן",
          title: defaultItemTitle,
          eventDate: paidDateFormatted,
        });
        sheetSyncedAt = nowIso(this.store.tz);
      }
      return this.store.updateSumitReceiptResolution(docId, {
        status: "appended_to_sheet",
        matched_customer_id: input.customer_id ?? null,
        matched_performance_ids: [],
        resolution_note: input.note?.trim() || "נוסף כשורה חדשה באקסל הכנסות",
        sheet_synced_at: sheetSyncedAt,
      });
    }

    if (input.action === "match_events") {
      const ids = Array.from(new Set(input.performance_ids ?? []));
      if (ids.length === 0) {
        throw new ApiError("יש לבחור לפחות אירוע או שיעור אחד להתאמה", 400);
      }
      const events: Performance[] = [];
      for (const pid of ids) {
        events.push(await this.store.getPerformance(pid));
      }

      if (events.length === 1) {
        const single = events[0]!;
        await this.store.markPerformancePayment(single.id, {
          payment_status: "paid",
          payment_source: "sumit",
          paid_at: receipt.doc_date,
          sumit_doc_id: receipt.doc_id,
          sumit_doc_number: receipt.doc_number,
        });
        const ok = await this.syncPaidEventToSheet(single, cfg, {
          paidDateIso: receipt.doc_date,
          source: "sumit",
          grossAmount: amountShekels,
          customerOverride: receipt.customer_name || single.customer_payer_name || single.customer_name,
        });
        return this.store.updateSumitReceiptResolution(docId, {
          status: "approved",
          matched_customer_id: single.customer_id,
          matched_performance_ids: [single.id],
          resolution_note: input.note?.trim() || "הותאם ואושר ידנית",
          sheet_synced_at: ok ? nowIso(this.store.tz) : null,
        });
      }

      // Multi-lesson payment: replace N unpaid "טרם" rows (possibly across multiple year tabs)
      // with 1 consolidated paid row in the receipt's calendar year tab.
      const locators = events
        .map((e) => this.locatorOf(e, cfg))
        .filter((l): l is SheetRowLocator => l !== null);
      let sheetSyncedAt: string | null = null;
      const firstEvent = events[0]!;
      const consolidatedCustomer =
        receipt.customer_name || firstEvent.customer_payer_name || firstEvent.customer_name;
      const consolidatedTitle =
        input.sheet_title?.trim() ||
        `${defaultItemTitle} (${events.length} מפגשים – ${firstEvent.customer_name})`;

      if (this.incomeSheet.enabled) {
        if (locators.length > 0) {
          await this.incomeSheet.deleteMatchingRows(locators);
        }
        await this.incomeSheet.appendPaidRow({
          tab: receiptTab,
          receivedText: paidDateFormatted,
          customer: consolidatedCustomer,
          grossAmount: amountShekels,
          netAmount: amountShekels,
          receiptIssued: "כן",
          title: consolidatedTitle,
          eventDate: paidDateFormatted,
        });
        sheetSyncedAt = nowIso(this.store.tz);
      }

      for (const e of events) {
        await this.store.markPerformancePayment(e.id, {
          payment_status: "paid",
          payment_source: "sumit",
          paid_at: receipt.doc_date,
          sumit_doc_id: receipt.doc_id,
          sumit_doc_number: receipt.doc_number,
          sheet_consolidated_by_doc_id: receipt.doc_id,
        });
      }

      return this.store.updateSumitReceiptResolution(docId, {
        status: "approved",
        matched_customer_id: firstEvent.customer_id,
        matched_performance_ids: events.map((e) => e.id),
        resolution_note:
          input.note?.trim() || `אוחד ל-${events.length} שיעורים בשורה מרוכזת אחת באקסל`,
        sheet_synced_at: sheetSyncedAt,
      });
    }

    // action === "prepaid_bundle"
    const customerId = input.customer_id ?? receipt.matched_customer_id;
    if (!customerId) {
      throw new ApiError("יש לבחור תלמיד עבור כרטיסייה", 400);
    }
    const customer = await this.store.getCustomer(customerId);
    const totalCount = input.bundle_lesson_count ?? Math.max(1, input.performance_ids?.length ?? 1);

    // Gather explicitly selected events first, then upcoming unpaid scheduled lessons of this student.
    const selectedIds = new Set<number>(input.performance_ids ?? []);
    const toCover: Performance[] = [];
    for (const pid of selectedIds) {
      const ev = await this.store.getPerformance(pid);
      if (ev.status !== "canceled" && (ev.payment_status ?? "unpaid") === "unpaid") {
        toCover.push(ev);
      }
    }
    if (toCover.length < totalCount) {
      const studentUnpaid = await this.store.listPerformances({
        customerId,
        paymentStatus: "unpaid",
      });
      for (const ev of studentUnpaid) {
        if (toCover.length >= totalCount) break;
        if (ev.status === "canceled" || selectedIds.has(ev.id)) continue;
        toCover.push(ev);
        selectedIds.add(ev.id);
      }
    }

    const covered = toCover.slice(0, totalCount);
    const remainingCredits = Math.max(0, totalCount - covered.length);

    // Delete any existing unpaid "טרם" rows for the covered lessons (across year tabs if needed)
    // and append 1 consolidated paid row in the receipt's calendar year tab.
    const locators = covered
      .map((e) => this.locatorOf(e, cfg))
      .filter((l): l is SheetRowLocator => l !== null);
    let sheetSyncedAt: string | null = null;
    const bundleTitle =
      input.sheet_title?.trim() ||
      `${customer.full_name} – כרטיסיית ${totalCount} שיעורי פיתוח קול`;

    if (this.incomeSheet.enabled) {
      if (locators.length > 0) {
        await this.incomeSheet.deleteMatchingRows(locators);
      }
      await this.incomeSheet.appendPaidRow({
        tab: receiptTab,
        receivedText: paidDateFormatted,
        customer: receipt.customer_name || customer.payer_name || customer.full_name,
        grossAmount: amountShekels,
        netAmount: amountShekels,
        receiptIssued: "כן",
        title: bundleTitle,
        eventDate: paidDateFormatted,
      });
      sheetSyncedAt = nowIso(this.store.tz);
    }

    for (const ev of covered) {
      await this.store.markPerformancePayment(ev.id, {
        payment_status: "paid",
        payment_source: "bundle",
        paid_at: receipt.doc_date,
        sumit_doc_id: receipt.doc_id,
        sumit_doc_number: receipt.doc_number,
        sheet_consolidated_by_doc_id: receipt.doc_id,
      });
    }
    if (remainingCredits > 0) {
      await this.store.adjustCustomerPrepaidCredits(customerId, remainingCredits);
    }

    return this.store.updateSumitReceiptResolution(docId, {
      status: "approved",
      matched_customer_id: customerId,
      matched_performance_ids: covered.map((e) => e.id),
      resolution_note:
        input.note?.trim() ||
        `כרטיסייה (${totalCount} שיעורים): ${covered.length} סומנו כשולמו, ${remainingCredits} יתרת שיעורים מראש`,
      sheet_synced_at: sheetSyncedAt,
    });
  }

  /** Pulls cached receipts from budget-tracking over the internal Docker network (0 Sumit API calls). */
  async pullCachedSumitReceipts(triggerPoll = false): Promise<{
    polled: boolean;
    ingested: number;
    skipped: number;
    auto_matched: number;
    pending_review: number;
    refunds: number;
  }> {
    if (!this.sumitSync.budgetInternalUrl) {
      throw new ApiError("סנכרון Sumit מול אפליקציית התקציב לא מוגדר (BUDGET_INTERNAL_URL)", 503);
    }
    const headers: Record<string, string> = {};
    if (this.sumitSync.internalSecret) {
      headers["X-Internal-Secret"] = this.sumitSync.internalSecret;
    }

    if (triggerPoll) {
      const pollResp = await fetch(`${this.sumitSync.budgetInternalUrl}/api/internal/sumit/poll`, {
        method: "POST",
        headers,
        signal: AbortSignal.timeout(30_000),
      });
      if (!pollResp.ok) {
        const body = await pollResp.text().catch(() => "");
        throw new ApiError(`רענון Sumit נכשל (${pollResp.status}): ${body.slice(0, 200)}`, 502);
      }
    }

    const sinceId = await this.store.getMaxSumitDocId();
    const url = `${this.sumitSync.budgetInternalUrl}/api/internal/sumit/receipts?since_id=${sinceId}&limit=200`;
    const resp = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(15_000),
    });
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      throw new ApiError(`משיכת קבלות מאפליקציית התקציב נכשלה (${resp.status}): ${body.slice(0, 200)}`, 502);
    }
    const data = (await resp.json()) as { receipts?: IncomingSumitReceipt[] };
    const summary = await this.ingestSumitReceipts(data.receipts ?? []);
    return { polled: triggerPoll, ...summary };
  }

  async prepareWhatsappMessage(
    id: number,
    productKey?: string,
  ): Promise<{ url: string; text: string; customer: Customer }> {
    const [cfg, customer] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.getCustomer(id),
    ]);
    if (!customer.phone.trim()) {
      throw new ApiError("ללקוח הזה אין מספר טלפון – הוסף אותו בעריכה");
    }
    const targetCustomer =
      productKey && cfg.products[productKey]
        ? { ...customer, products: [productKey] }
        : customer;
    const { text, url } = whatsappMessage(targetCustomer, cfg);
    return { url, text, customer };
  }

  async previewWhatsappMessage(
    id: number,
    productKey?: string,
  ): Promise<WhatsappPreviewResponse> {
    const [cfg, customer] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.getCustomer(id),
    ]);
    if (!customer.phone.trim()) {
      throw new ApiError("ללקוח הזה אין מספר טלפון – הוסף אותו בעריכה");
    }
    const assignedNonGeneral = customer.products.filter(
      (k) => k !== "general" && Boolean(cfg.products[k]),
    );
    const catalogNonGeneral = cfg.productOrder.filter(
      (k) => k !== "general" && Boolean(cfg.products[k]),
    );
    const optionKeys = assignedNonGeneral.length > 0 ? assignedNonGeneral : catalogNonGeneral;
    const resolvedKey =
      productKey && cfg.products[productKey]
        ? productKey
        : optionKeys[0] ?? customer.products[0] ?? cfg.productOrder[0] ?? "general";

    const targetCustomer = cfg.products[resolvedKey]
      ? { ...customer, products: [resolvedKey] }
      : customer;
    const { text, url } = whatsappMessage(targetCustomer, cfg);
    return {
      customer_id: customer.id,
      customer_name: customer.full_name,
      phone: customer.phone,
      phone_digits: normalizePhoneForWa(customer.phone),
      text,
      url,
      product_key: resolvedKey,
      product_options: optionKeys
        .map((key) => ({ key, title: cfg.products[key]?.title ?? key }))
        .filter((o) => Boolean(o.title)),
    };
  }

  async previewOfferEmail(id: number): Promise<EmailPreviewResponse> {
    const [cfg, customer] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.getCustomer(id),
    ]);
    if (!customer.email) {
      throw new ApiError("ללקוח הזה אין כתובת מייל – הוסף אותה בעריכה");
    }
    const { subject, body } = offerEmail(customer, cfg);
    const product_titles = customer.products
      .map((k) => cfg.products[k]?.title)
      .filter((t): t is string => Boolean(t));
    return {
      customer_id: customer.id,
      customer_name: customer.full_name,
      to: customer.email,
      subject,
      body,
      email_mode: this.smtp.host ? "real" : "simulated",
      followup_days: cfg.settings.followup_days,
      product_titles,
    };
  }

  async sendOfferEmail(
    id: number,
    overrides?: { subject?: string; body?: string },
  ): Promise<{ mode: "sent" | "simulated"; subject: string; customer: Customer }> {
    const cfg = await this.store.loadRuntimeConfig();
    const customer = await this.store.getCustomer(id);
    if (!customer.email) {
      throw new ApiError("ללקוח הזה אין כתובת מייל – הוסף אותה בעריכה");
    }
    const rendered = offerEmail(customer, cfg);
    const subject = overrides?.subject?.trim() || rendered.subject;
    const body = overrides?.body?.trim() || rendered.body;
    let mode: "sent" | "simulated";
    try {
      mode = await sendMail(this.smtp, cfg.settings.sender_name, customer.email, subject, body);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.store.logMessage(id, "email", subject, body, "failed", msg);
      throw new ApiError(`שליחת המייל נכשלה: ${msg}`, 502);
    }

    const updated = await this.store.withTransaction(async (conn) => {
      await this.store.logMessage(id, "email", subject, body, mode, "", conn);
      await this.store.startTimer(id, cfg.settings.followup_days, conn);
      return this.store.getCustomer(id, conn);
    });
    return { mode, subject, customer: updated };
  }

  async listUnreadNotifications(): Promise<NotificationItem[]> {
    return this.store.listUnreadNotifications();
  }

  async markNotificationRead(id?: number): Promise<void> {
    await this.store.markNotificationRead(id);
  }

  async runFollowupsNow(): Promise<void> {
    await this.scheduler.runNow();
  }

  async updateSettings(settings: BusinessSettings): Promise<BusinessSettings> {
    return this.store.updateSettings(settings);
  }

  async createStatus(input: { label: string; sort_order?: number }): Promise<StatusConfig> {
    const cfg = await this.store.loadRuntimeConfig();
    const duplicate = Object.values(cfg.statuses).some((s) => s.label === input.label);
    if (duplicate) {
      throw new ApiError("סטטוס בשם הזה כבר קיים", 409);
    }
    const key = `st_${crypto.randomBytes(4).toString("hex")}`;
    const maxOrder = cfg.statusOrder.reduce((m, k) => Math.max(m, cfg.statuses[k]?.sort_order ?? 0), -1);
    return this.store.upsertStatus({
      key,
      label: input.label,
      sort_order: input.sort_order ?? maxOrder + 1,
    });
  }

  async updateStatus(
    rawKey: string,
    input: { label: string; sort_order?: number },
  ): Promise<StatusConfig> {
    const key = rawKey.trim();
    if (!KEY_RE.test(key)) {
      throw new ApiError("מזהה סטטוס לא תקין");
    }
    const cfg = await this.store.loadRuntimeConfig();
    const duplicate = Object.values(cfg.statuses).some((s) => s.key !== key && s.label === input.label);
    if (duplicate) {
      throw new ApiError("סטטוס בשם הזה כבר קיים", 409);
    }
    const existing = cfg.statuses[key];
    const maxOrder = cfg.statusOrder.reduce((m, k) => Math.max(m, cfg.statuses[k]?.sort_order ?? 0), -1);
    return this.store.upsertStatus({
      key,
      label: input.label,
      sort_order: input.sort_order ?? existing?.sort_order ?? maxOrder + 1,
    });
  }

  async deleteStatus(rawKey: string): Promise<void> {
    await this.store.deleteStatus(rawKey.trim());
  }

  async quickCreateProduct(title: string, kind: ProductKind = "performance"): Promise<ProductConfig> {
    const cfg = await this.store.loadRuntimeConfig();
    const existing = Object.values(cfg.products).find((p) => p.title === title);
    if (existing) {
      return existing;
    }
    const key = `prod_${crypto.randomBytes(4).toString("hex")}`;
    const maxOrder = cfg.productOrder.reduce((m, k) => Math.max(m, cfg.products[k]?.sort_order ?? 0), -1);
    return this.store.upsertProduct({
      key,
      title,
      summary: "",
      videos: [],
      pdf: "",
      email_subject: `${title} – פרטים והצעה`,
      email_body:
        "היי {first_name},\n\nמצורפים הפרטים על {product_title}:\n{summary}\n\n{links}\n\nבברכה,\n{business_name}",
      sort_order: maxOrder + 1,
      kind,
      default_duration_minutes: kind === "lesson" ? 45 : 60,
      default_price_ils: null,
      payment_link: "",
    });
  }

  async upsertProduct(rawKey: string, input: Omit<ProductConfig, "key">): Promise<ProductConfig> {
    const key = rawKey.trim();
    if (!KEY_RE.test(key)) {
      throw new ApiError("מזהה מוצר חייב להכיל אותיות אנגליות קטנות, ספרות, מקף או קו תחתון בלבד");
    }
    return this.store.upsertProduct({ key, ...input });
  }

  async deleteProduct(rawKey: string): Promise<void> {
    await this.store.deleteProduct(rawKey.trim());
  }

  async sendTestEmail(rawTo?: string): Promise<{ mode: "sent" | "simulated"; to: string }> {
    const to = rawTo?.trim() || this.smtp.from_email || this.smtp.user;
    if (!to) {
      throw new ApiError("הזן כתובת אימייל ליעד הבדיקה");
    }
    const cfg = await this.store.loadRuntimeConfig();
    try {
      const mode = await sendMail(
        this.smtp,
        cfg.settings.sender_name,
        to,
        `מייל בדיקה – ${cfg.settings.business_name}`,
        `שלום ${cfg.settings.sender_name},\n\nזהו מייל בדיקה ממערכת ה-CRM של ${cfg.settings.business_name}.\nאם קיבלת הודעה זו, הגדרות ה-SMTP תקינות!`,
      );
      return { mode, to };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new ApiError(`שליחת מייל הבדיקה נכשלה: ${msg}`, 502);
    }
  }
}
