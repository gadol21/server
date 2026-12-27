import crypto from "node:crypto";
import { resolveCustomerContact } from "../shared/contact.js";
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
  GoogleCalendarSyncResult,
  MessageLogEntry,
  NotificationItem,
  PaymentLinkPreviewResponse,
  PaymentReminderItem,
  PaymentReminderPhase,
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
  WhatsappApiSendResult,
  WhatsappPreviewResponse,
  WhatsappTemplateSlot,
  WhatsappTemplateVarKey,
  YCloudTemplateRecord,
  YCloudTemplatesListResponse,
} from "../shared/types.js";
import {
  compileWhatsappTemplateBody,
  defaultMetaTemplateSamples,
  extractMetaPlaceholderIndices,
  RECOMMENDED_META_TEMPLATES,
  renderMetaTemplatePreview,
  WHATSAPP_TEMPLATE_VAR_KEYS,
} from "../shared/whatsappTemplates.js";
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
  buildCalendarEventInput,
  GoogleCalendarSyncTokenExpiredError,
  localIsoToUtcMs,
  NoopGoogleCalendarClient,
  parseGoogleCalendarSchedule,
  type GoogleCalendarClient,
  type GoogleCalendarRemoteEvent,
} from "./googleCalendar.js";
import {
  buildSheetRowDescriptor,
  NoopIncomeSheetClient,
  type IncomeSheetClient,
  type SheetRowLocator,
} from "./incomeSheet.js";
import { normalizePhoneForWa, offerEmail, sendMail, whatsappMessage } from "./mailer.js";
import {
  buildPaymentLinkPreview,
  computeAutoSendablePaymentReminders,
  computePendingPaymentReminders,
  defaultPaymentSender,
  evaluateWhatsappApiTemplate,
  evaluateWhatsappSendWindow,
  resolveEventTitle,
  resolveWhatsappTemplateSlotConfig,
  type PaymentMessageSender,
  type ReminderDeliverySnapshot,
} from "./messaging.js";
import { KEY_RE } from "./schemas.js";
import {
  findDeterministicMatch,
  NoopReceiptAiCorrelator,
  runReceiptAiCorrelator,
  type IncomingSumitReceipt,
  type ReceiptAiCorrelator,
} from "./sumitCorrelator.js";
import {
  addDaysIso,
  extractSheetYear,
  formatHebrewDate,
  formatLocalIso,
  formatSheetDate,
  nowIso,
  shiftIsoDate,
  todayIso,
} from "./time.js";
import {
  normalizePhoneToE164,
  parseYCloudWebhookEvent,
  SimulatedYCloudClient,
  verifyYCloudWebhookSignature,
  YCloudApiError,
  type YCloudClient,
} from "./ycloud.js";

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
  | "getPerformanceForUpdate"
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
  | "updatePerformanceGoogleSync"
  | "markCustomerPerformancesCalendarStale"
  | "markProductPerformancesCalendarStale"
  | "listEventsDueForGoogleCalendarSync"
  | "findPerformanceByGoogleEventId"
  | "resetPerformanceBeforePaymentReminder"
  | "getGoogleCalendarSyncToken"
  | "saveGoogleCalendarSyncToken"
  | "getSumitReceipt"
  | "getSumitReceiptForUpdate"
  | "listSumitReceipts"
  | "listPendingSumitReceipts"
  | "getMaxSumitDocId"
  | "insertSumitReceipt"
  | "updateSumitReceiptResolution"
  | "logMessage"
  | "getMessageLog"
  | "notify"
  | "notifyOnceIfUnread"
  | "markNotificationRead"
> &
  Partial<
    Pick<
      CrmStore,
      | "clearPerformanceReminderSent"
      | "hasMessageLogByWamid"
      | "updateWhatsappMessageStatus"
      | "recordWebhookEventOnce"
      | "findCustomersByPhoneDigits"
      | "listWhatsappReminderAttempts"
      | "getWhatsappReminderAttempt"
      | "upsertWhatsappReminderAttempt"
    >
  >;

const CONTACT_ACTIVITY_KINDS = new Set(["call", "meeting", "quote"]);
const REPEATING_SHEET_ROLLING_DAYS = 7;
const SHEET_SWEEP_BACKOFF_MS = 5 * 60_000;
const CALENDAR_SWEEP_BACKOFF_MS = 5 * 60_000;
const WHATSAPP_TRANSIENT_RETRY_MS = 15 * 60_000;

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
  googleCalendar?: GoogleCalendarClient;
  aiCorrelator?: ReceiptAiCorrelator;
  sumitSync?: SumitSyncConfig;
  paymentSender?: PaymentMessageSender;
  ycloud?: YCloudClient;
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

function extractRemoteErrorMessage(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: unknown; message?: unknown };
    if (typeof parsed.error === "string" && parsed.error.trim()) return parsed.error.trim();
    if (typeof parsed.message === "string" && parsed.message.trim()) return parsed.message.trim();
  } catch {
    // Plain text response
  }
  return body.trim().slice(0, 200);
}

export class CrmService {
  readonly store: CrmStorePort;
  readonly smtp: SmtpConfig;
  readonly scheduler: FollowupRunner;
  readonly incomeSheet: IncomeSheetClient;
  readonly googleCalendar: GoogleCalendarClient;
  readonly aiCorrelator: ReceiptAiCorrelator;
  readonly sumitSync: SumitSyncConfig;
  readonly paymentSender: PaymentMessageSender;
  readonly ycloud: YCloudClient;
  private readonly sheetSyncInFlight = new Set<number>();
  private readonly calendarSyncInFlight = new Set<number>();
  private readonly resolvingReceiptIds = new Set<number>();
  private readonly reminderSendInFlight = new Set<string>();
  private readonly templateBodyCache = new Map<string, string>();
  private sumitIngestQueue: Promise<unknown> = Promise.resolve();
  private sheetSweepBackoffUntilMs = 0;
  private calendarSweepBackoffUntilMs = 0;
  private calendarBulkSyncInFlight: Promise<GoogleCalendarSyncResult> | null = null;
  private calendarPullInFlight: Promise<{
    pulledUpdated: number;
    pulledCanceled: number;
    pulledBlocked: number;
    warning?: string;
  }> | null = null;

  constructor({
    store,
    smtp,
    scheduler,
    incomeSheet,
    googleCalendar,
    aiCorrelator,
    sumitSync,
    paymentSender,
    ycloud,
  }: CrmServiceDeps) {
    this.store = store;
    this.smtp = smtp;
    this.scheduler = scheduler;
    this.incomeSheet = incomeSheet ?? new NoopIncomeSheetClient();
    this.googleCalendar = googleCalendar ?? new NoopGoogleCalendarClient();
    this.aiCorrelator = aiCorrelator ?? new NoopReceiptAiCorrelator();
    this.sumitSync = sumitSync ?? { budgetInternalUrl: "", internalSecret: "" };
    this.paymentSender = paymentSender ?? defaultPaymentSender;
    this.ycloud = ycloud ?? new SimulatedYCloudClient();
  }

  private cacheYCloudTemplates(templates: readonly YCloudTemplateRecord[]): void {
    for (const t of templates) {
      if (t.name && t.body_text) {
        this.templateBodyCache.set(`${t.name}:${t.language || "he"}`, t.body_text);
      }
    }
  }

  private getCachedTemplateBody(cfg: RuntimeConfig, slot: WhatsappTemplateSlot): string | undefined {
    const slotCfg = resolveWhatsappTemplateSlotConfig(cfg.settings, slot);
    if (!slotCfg.name) return undefined;
    return this.templateBodyCache.get(`${slotCfg.name}:${slotCfg.language}`);
  }

  private async buildLatestDeliveryMap(): Promise<Map<string, ReminderDeliverySnapshot>> {
    const map = new Map<string, ReminderDeliverySnapshot>();
    const attempts = (await this.store.listWhatsappReminderAttempts?.()) ?? [];
    for (const a of attempts) {
      if (a.status === "failed" || a.status === "retry_scheduled") {
        map.set(`${a.performance_id}:${a.phase}`, {
          status: "failed",
          error: a.last_error,
        });
      }
    }
    return map;
  }

  async getState(): Promise<AppStateResponse> {
    await this.store.ensureSeriesHorizon();
    const [
      cfg,
      customers,
      performances,
      recurringSeries,
      pendingSumitReceipts,
      notifications,
      latestDeliveryByKey,
    ] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.listCustomers(),
      this.store.listPerformances(),
      this.store.listRecurringSeries(),
      this.store.listPendingSumitReceipts(),
      this.store.listUnreadNotifications(),
      this.buildLatestDeliveryMap(),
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
          payment_links_by_duration: p.payment_links_by_duration ?? {},
        };
      }
    }
    const paymentReminders = computePendingPaymentReminders(
      performances,
      cfg,
      todayIso(this.store.tz),
      this.paymentSender,
      {
        whatsappMode: this.ycloud.mode,
        latestDeliveryByKey,
        templateBodiesByKey: this.templateBodyCache,
      },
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
        google_calendar_configured: this.googleCalendar.enabled,
        google_calendar_target: this.googleCalendar.enabled ? this.googleCalendar.calendarId : "",
        whatsapp_mode: this.ycloud.mode,
        whatsapp_from: this.ycloud.fromNumber,
        whatsapp_auto_reminders_enabled: Boolean(cfg.settings.whatsapp_auto_reminders_enabled),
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
      whatsapp_mode: this.ycloud.mode,
      whatsapp_from: this.ycloud.fromNumber,
      whatsapp_webhook_configured: Boolean(this.ycloud.webhookSecret),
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
    const [cfg, prev] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.googleCalendar.enabled ? this.store.getCustomer(id) : Promise.resolve(null),
    ]);
    const updated = await this.store.updateCustomer(id, data, cfg);
    if (
      prev &&
      (prev.full_name !== updated.full_name ||
        prev.organization !== updated.organization ||
        prev.phone !== updated.phone)
    ) {
      const marked = await this.store.markCustomerPerformancesCalendarStale(id);
      if (marked > 0) {
        // Sync updated titles/contact details in the background without blocking customer edit.
        void this.syncDueEventsToGoogleCalendar(true).catch((err) => {
          console.warn(
            "[calendar] background sync after customer update failed:",
            err instanceof Error ? err.message : err,
          );
        });
      }
    }
    return updated;
  }

  async deleteCustomer(id: number): Promise<{ sheet_warning?: string; calendar_warning?: string }> {
    let unpaidLocators: SheetRowLocator[] = [];
    let calendarEventIds: string[] = [];
    if (this.incomeSheet.enabled || this.googleCalendar.enabled) {
      const [cfg, perfs] = await Promise.all([
        this.store.loadRuntimeConfig(),
        this.store.listPerformances({ customerId: id }),
      ]);
      if (this.incomeSheet.enabled) {
        unpaidLocators = perfs
          .filter((p) => (p.payment_status ?? "unpaid") === "unpaid")
          .map((p) => this.locatorOf(p, cfg))
          .filter((l): l is SheetRowLocator => l !== null);
      }
      if (this.googleCalendar.enabled) {
        calendarEventIds = perfs
          .map((p) => p.google_event_id)
          .filter((eid): eid is string => Boolean(eid));
      }
    }
    await this.store.deleteCustomer(id);
    let sheetWarning: string | undefined;
    if (this.incomeSheet.enabled && unpaidLocators.length > 0) {
      try {
        await this.incomeSheet.deleteMatchingRows(unpaidLocators);
      } catch (err) {
        sheetWarning = await this.recordSheetWarning(null, "הסרת שורות 'טרם' לאחר מחיקת לקוח", err);
      }
    }
    let calendarWarning: string | undefined;
    if (this.googleCalendar.enabled && calendarEventIds.length > 0) {
      for (const eventId of calendarEventIds) {
        const w = await this.deleteCalendarEventById(
          eventId,
          null,
          "הסרת אירועים מיומן Google לאחר מחיקת לקוח",
        );
        if (w && !calendarWarning) {
          calendarWarning = w;
          break;
        }
      }
    }
    return {
      ...(sheetWarning ? { sheet_warning: sheetWarning } : {}),
      ...(calendarWarning ? { calendar_warning: calendarWarning } : {}),
    };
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

  private async recordSheetWarning(
    customerId: number | null,
    actionDesc: string,
    err: unknown,
  ): Promise<string> {
    const raw = err instanceof Error ? err.message : String(err);
    const warning = `סנכרון אקסל ההכנסות (${actionDesc}) נכשל: ${raw}`;
    console.warn(`[sheets] ${warning}`);
    await this.store.notifyOnceIfUnread(customerId, "error", warning).catch(() => {});
    return warning;
  }

  private isEventEligibleForRollingSheetSync(p: Performance): boolean {
    if (p.status === "canceled" || (p.payment_status ?? "unpaid") !== "unpaid") return false;
    if (p.sheet_consolidated_by_doc_id) return false;
    if (!p.series_id) return true;
    const rollingEnd = shiftIsoDate(todayIso(this.store.tz), REPEATING_SHEET_ROLLING_DAYS);
    return p.event_date <= rollingEnd;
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

  private async syncNewUnpaidEventToSheet(p: Performance, cfg: RuntimeConfig): Promise<string | undefined> {
    if (!this.incomeSheet.enabled) return undefined;
    if (!this.isEventEligibleForRollingSheetSync(p)) return undefined;
    if (p.sheet_synced_at || p.sheet_consolidated_by_doc_id) return undefined;
    if (this.sheetSyncInFlight.has(p.id)) return undefined;

    this.sheetSyncInFlight.add(p.id);
    try {
      // Re-check fresh DB state in case another concurrent path already synced/canceled/paid this event.
      const fresh = await this.store.getPerformance(p.id);
      if (fresh.sheet_synced_at || !this.isEventEligibleForRollingSheetSync(fresh)) return undefined;

      const desc = buildSheetRowDescriptor(fresh, cfg);
      const tab = desc.year || this.resolveYearTab(fresh.event_date);
      await this.incomeSheet.appendUnpaidRow({
        tab,
        customer: desc.customer,
        grossAmount: desc.amount,
        netAmount: desc.amount,
        title: desc.title,
        eventDate: desc.date,
      });
      await this.store.updatePerformanceSheetSync(fresh.id, {
        sheet_synced_at: nowIso(this.store.tz),
        sheet_row_tab: tab,
        sheet_row_customer: desc.customer,
        sheet_row_date: desc.date,
        sheet_row_title: desc.title,
      });
      this.sheetSweepBackoffUntilMs = 0;
      return undefined;
    } catch (err) {
      return this.recordSheetWarning(p.customer_id, `הוספת שורה ל-${p.customer_name}`, err);
    } finally {
      this.sheetSyncInFlight.delete(p.id);
    }
  }

  private async syncEditedEventToSheet(
    prev: Performance,
    next: Performance,
    cfg: RuntimeConfig,
  ): Promise<string | undefined> {
    if (!this.incomeSheet.enabled) return undefined;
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
          return this.recordSheetWarning(next.customer_id, `הסרת אירוע מבוטל של ${next.customer_name}`, err);
        }
      }
      return undefined;
    }

    // If a previously canceled unpaid event was uncanceled, sync it back as "טרם" if eligible.
    if (prev.status === "canceled" && !next.sheet_synced_at && (next.payment_status ?? "unpaid") === "unpaid") {
      return this.syncNewUnpaidEventToSheet(next, cfg);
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
          return this.recordSheetWarning(next.customer_id, `עדכון שורה של ${next.customer_name}`, err);
        }
      }
    }
    return undefined;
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
  ): Promise<{ ok: boolean; warning?: string }> {
    if (!this.incomeSheet.enabled) return { ok: false };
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
      this.sheetSweepBackoffUntilMs = 0;
      return { ok: true };
    } catch (err) {
      const warning = await this.recordSheetWarning(
        p.customer_id,
        `סימון תשלום עבור ${p.customer_name}`,
        err,
      );
      return { ok: false, warning };
    }
  }

  private async syncPaymentStatusTransitionToSheet(
    prev: Performance,
    next: Performance,
    cfg: RuntimeConfig,
  ): Promise<string | undefined> {
    if (!this.incomeSheet.enabled) return undefined;
    if (next.status === "canceled") return undefined;
    const prevStatus = prev.payment_status ?? "unpaid";
    const nextStatus = next.payment_status ?? "unpaid";
    if (prevStatus === nextStatus) return undefined;

    if (nextStatus === "paid" && next.payment_source !== "bundle") {
      const source: PaymentSource =
        next.payment_source && next.payment_source !== "none" ? next.payment_source : "manual";
      const res = await this.syncPaidEventToSheet(prev, cfg, {
        paidDateIso: next.paid_at || todayIso(this.store.tz),
        source,
      });
      return res.warning;
    }

    if (nextStatus === "waived") {
      const locator = this.locatorOf(prev, cfg);
      if (locator && prevStatus === "unpaid") {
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
          return this.recordSheetWarning(next.customer_id, `הסרת שורה פטורה של ${next.customer_name}`, err);
        }
      }
      return undefined;
    }

    if (nextStatus === "unpaid") {
      // Reverting from paid/waived back to unpaid.
      if (prevStatus === "paid" && prev.payment_source !== "bundle") {
        const locator = this.locatorOf(prev, cfg);
        const desc = buildSheetRowDescriptor(next, cfg);
        const eventTab = desc.year || this.resolveYearTab(next.event_date);
        if (locator) {
          try {
            const reverted = await this.incomeSheet.revertRowToUnpaid(locator, {
              tab: eventTab,
              customer: desc.customer,
              grossAmount: desc.amount,
              netAmount: desc.amount,
              title: desc.title,
              eventDate: desc.date,
            });
            if (reverted) {
              await this.store.updatePerformanceSheetSync(next.id, {
                sheet_synced_at: nowIso(this.store.tz),
                sheet_row_tab: eventTab,
                sheet_row_customer: desc.customer,
                sheet_row_date: desc.date,
                sheet_row_title: desc.title,
              });
              return undefined;
            }
          } catch (err) {
            return this.recordSheetWarning(next.customer_id, `החזרה ל'טרם' עבור ${next.customer_name}`, err);
          }
        }
      }
      // If previously waived or bundle-paid (or row not found), re-sync as unpaid if eligible.
      return this.syncNewUnpaidEventToSheet(next, cfg);
    }

    return undefined;
  }

  /** Sweeps eligible unpaid events (ad-hoc/performances + repeating lessons within 7 days) to the Sheet. */
  async syncDueEventsToIncomeSheet(fromBackground = false): Promise<number> {
    if (!this.incomeSheet.enabled) return 0;
    if (fromBackground && Date.now() < this.sheetSweepBackoffUntilMs) return 0;

    const cfg = await this.store.loadRuntimeConfig();
    const rollingEnd = shiftIsoDate(todayIso(this.store.tz), REPEATING_SHEET_ROLLING_DAYS);
    const due = await this.store.listEventsDueForSheetSync(rollingEnd);
    let synced = 0;
    for (const p of due) {
      const warning = await this.syncNewUnpaidEventToSheet(p, cfg);
      if (warning) {
        if (fromBackground) {
          // Stop hammering Google Sheets on persistent auth/config errors; retry after backoff.
          this.sheetSweepBackoffUntilMs = Date.now() + SHEET_SWEEP_BACKOFF_MS;
        }
        break;
      }
      synced += 1;
    }
    return synced;
  }

  // ------------------------------------------------- Google Calendar helpers
  private async recordCalendarWarning(
    customerId: number | null,
    actionDesc: string,
    err: unknown,
  ): Promise<string> {
    const raw = err instanceof Error ? err.message : String(err);
    const warning = `סנכרון יומן Google (${actionDesc}) נכשל: ${raw}`;
    console.warn(`[calendar] ${warning}`);
    await this.store.notifyOnceIfUnread(customerId, "error", warning).catch(() => {});
    return warning;
  }

  private async deleteCalendarEventById(
    eventId: string,
    customerId: number | null,
    actionDesc: string,
  ): Promise<string | undefined> {
    if (!this.googleCalendar.enabled || !eventId) return undefined;
    try {
      await this.googleCalendar.deleteEvent(eventId);
      this.calendarSweepBackoffUntilMs = 0;
      return undefined;
    } catch (err) {
      return this.recordCalendarWarning(customerId, actionDesc, err);
    }
  }

  private async syncPerformanceToGoogleCalendar(
    p: Performance,
    cfg: RuntimeConfig,
  ): Promise<{ action: "created" | "updated" | "deleted" | "noop"; warning?: string }> {
    if (!this.googleCalendar.enabled) return { action: "noop" };
    if (this.calendarSyncInFlight.has(p.id)) return { action: "noop" };

    this.calendarSyncInFlight.add(p.id);
    try {
      const fresh = await this.store.getPerformance(p.id);
      if (fresh.status === "canceled") {
        if (!fresh.google_event_id) return { action: "noop" };
        try {
          await this.googleCalendar.deleteEvent(fresh.google_event_id);
          await this.store.updatePerformanceGoogleSync(fresh.id, {
            google_event_id: null,
            google_synced_at: null,
          });
          this.calendarSweepBackoffUntilMs = 0;
          return { action: "deleted" };
        } catch (err) {
          const warning = await this.recordCalendarWarning(
            fresh.customer_id,
            `הסרת אירוע מבוטל של ${fresh.customer_name}`,
            err,
          );
          return { action: "noop", warning };
        }
      }

      const hadEventId = Boolean(fresh.google_event_id);
      const input = buildCalendarEventInput(fresh, cfg, this.store.tz);
      try {
        const eventId = await this.googleCalendar.upsertEvent(fresh.google_event_id, input);
        const nowStamp = nowIso(this.store.tz);
        const syncedAt =
          fresh.updated_at && fresh.updated_at > nowStamp ? fresh.updated_at : nowStamp;
        await this.store.updatePerformanceGoogleSync(fresh.id, {
          google_event_id: eventId,
          google_synced_at: syncedAt,
        });
        this.calendarSweepBackoffUntilMs = 0;
        return { action: hadEventId ? "updated" : "created" };
      } catch (err) {
        // Keep google_event_id intact while clearing google_synced_at so sweeps retry the edit.
        if (fresh.google_event_id && fresh.google_synced_at) {
          await this.store
            .updatePerformanceGoogleSync(fresh.id, {
              google_event_id: fresh.google_event_id,
              google_synced_at: null,
            })
            .catch(() => {});
        }
        const warning = await this.recordCalendarWarning(
          fresh.customer_id,
          `${hadEventId ? "עדכון" : "יצירת"} אירוע עבור ${fresh.customer_name}`,
          err,
        );
        return { action: "noop", warning };
      }
    } finally {
      this.calendarSyncInFlight.delete(p.id);
    }
  }

  private isCalendarDeleteProtected(p: Performance): boolean {
    return (
      p.status === "completed" ||
      ((p.payment_status ?? "unpaid") === "paid" && p.payment_source !== "bundle")
    );
  }

  private formatEventSlotHebrew(eventDate: string, eventTime: string | null): string {
    const dateText = formatHebrewDate(eventDate);
    return eventTime ? `${dateText} ${eventTime}` : `${dateText} (יום שלם)`;
  }

  private async matchPerformanceForRemoteEvent(
    remote: GoogleCalendarRemoteEvent,
  ): Promise<Performance | null> {
    const byEventId = await this.store.findPerformanceByGoogleEventId(remote.id);
    if (byEventId) return byEventId;

    if (remote.crmPerformanceId === null) return null;
    try {
      const byPerfId = await this.store.getPerformance(remote.crmPerformanceId);
      // Only link via crm_performance_id when the DB still points to this event ID or has none yet
      // (prevents an old cancelled stub from affecting a recreated event with a new google_event_id).
      if (byPerfId.google_event_id === remote.id) {
        return byPerfId;
      }
      if (!byPerfId.google_event_id && remote.status !== "cancelled" && byPerfId.status !== "canceled") {
        return byPerfId;
      }
      return null;
    } catch {
      return null;
    }
  }

  private isCrmNewerThanRemote(perf: Performance, remoteUpdated: string | null): boolean {
    const crmDirty = Boolean(
      perf.updated_at && (!perf.google_synced_at || perf.updated_at > perf.google_synced_at),
    );
    if (!crmDirty) return false;
    const crmMs = localIsoToUtcMs(perf.updated_at!, this.store.tz);
    if (!Number.isFinite(crmMs)) return false;
    const remoteMs = remoteUpdated ? Date.parse(remoteUpdated) : Number.NaN;
    if (!Number.isFinite(remoteMs)) return true;
    return crmMs >= remoteMs;
  }

  private async pullChangesFromGoogleCalendar(
    cfg: RuntimeConfig,
    fromBackground: boolean,
  ): Promise<{
    pulledUpdated: number;
    pulledCanceled: number;
    pulledBlocked: number;
    warning?: string;
  }> {
    if (!this.googleCalendar.enabled) {
      return { pulledUpdated: 0, pulledCanceled: 0, pulledBlocked: 0 };
    }
    if (this.calendarPullInFlight) {
      return this.calendarPullInFlight;
    }
    const task = this.executeGoogleCalendarPull(cfg, fromBackground).finally(() => {
      this.calendarPullInFlight = null;
    });
    this.calendarPullInFlight = task;
    return task;
  }

  private async executeGoogleCalendarPull(
    cfg: RuntimeConfig,
    fromBackground: boolean,
  ): Promise<{
    pulledUpdated: number;
    pulledCanceled: number;
    pulledBlocked: number;
    warning?: string;
  }> {
    let syncToken = await this.store.getGoogleCalendarSyncToken(this.googleCalendar.calendarId);
    let listed;
    try {
      listed = await this.googleCalendar.listChanges(syncToken);
    } catch (err) {
      if (err instanceof GoogleCalendarSyncTokenExpiredError) {
        console.warn("[calendar] syncToken expired (HTTP 410), clearing token and re-running full pull");
        await this.store.saveGoogleCalendarSyncToken(this.googleCalendar.calendarId, null);
        syncToken = null;
        try {
          listed = await this.googleCalendar.listChanges(null);
        } catch (retryErr) {
          const warning = await this.recordCalendarWarning(null, "משיכת שינויים מיומן Google", retryErr);
          if (fromBackground) {
            this.calendarSweepBackoffUntilMs = Date.now() + CALENDAR_SWEEP_BACKOFF_MS;
          }
          return { pulledUpdated: 0, pulledCanceled: 0, pulledBlocked: 0, warning };
        }
      } else {
        const warning = await this.recordCalendarWarning(null, "משיכת שינויים מיומן Google", err);
        if (fromBackground) {
          this.calendarSweepBackoffUntilMs = Date.now() + CALENDAR_SWEEP_BACKOFF_MS;
        }
        return { pulledUpdated: 0, pulledCanceled: 0, pulledBlocked: 0, warning };
      }
    }

    let pulledUpdated = 0;
    let pulledCanceled = 0;
    let pulledBlocked = 0;
    let firstWarning: string | undefined;
    const today = todayIso(this.store.tz);

    for (const remote of listed.items) {
      const perf = await this.matchPerformanceForRemoteEvent(remote);
      if (!perf) continue;
      if (this.calendarSyncInFlight.has(perf.id)) continue;

      const title = resolveEventTitle(perf, cfg);

      if (remote.status === "cancelled") {
        if (perf.status === "canceled") {
          if (perf.google_event_id === remote.id) {
            await this.store.updatePerformanceGoogleSync(perf.id, {
              google_event_id: null,
              google_synced_at: null,
            });
          }
          continue;
        }

        if (this.isCrmNewerThanRemote(perf, remote.updated)) {
          // CRM was edited more recently than Calendar deletion; push step will restore it.
          continue;
        }

        if (this.isCalendarDeleteProtected(perf)) {
          // Guardrail: never cancel individually-paid or completed events via Calendar deletion.
          // Immediately recreate the event in Google Calendar so it remains a true mirror of CRM.
          const reason = perf.status === "completed" ? "כבר סומן כהתקיים" : "כבר שולם";
          try {
            const recreatedId = await this.googleCalendar.upsertEvent(
              null,
              buildCalendarEventInput(perf, cfg, this.store.tz),
            );
            const nowStamp = nowIso(this.store.tz);
            const syncedAt =
              perf.updated_at && perf.updated_at > nowStamp ? perf.updated_at : nowStamp;
            await this.store.updatePerformanceGoogleSync(perf.id, {
              google_event_id: recreatedId,
              google_synced_at: syncedAt,
            });
          } catch (err) {
            const w = await this.recordCalendarWarning(
              perf.customer_id,
              `שחזור אירוע מוגן (${perf.customer_name}) ליומן Google`,
              err,
            );
            if (!firstWarning) firstWarning = w;
          }
          await this.store.notify(
            perf.customer_id,
            "calendar_warning",
            `מחיקת ${title} של ${perf.customer_name} (${this.formatEventSlotHebrew(perf.event_date, perf.event_time)}) ביומן Google נחסמה כי האירוע ${reason} – האירוע שוחזר אוטומטית ליומן`,
          );
          pulledBlocked += 1;
          continue;
        }

        // Scheduled/unpaid or bundle-paid scheduled lesson -> cancel in CRM and sync side effects.
        const wasBundlePaid =
          perf.payment_status === "paid" && perf.payment_source === "bundle";
        const canceled = await this.store.updatePerformance(perf.id, { status: "canceled" }, cfg);
        await this.store.updatePerformanceGoogleSync(perf.id, {
          google_event_id: null,
          google_synced_at: null,
        });
        await this.syncEditedEventToSheet(perf, canceled, cfg);
        const bundleNote = wasBundlePaid ? " (הוחזר שיעור 1 ליתרת הכרטיסייה)" : "";
        await this.store.notify(
          perf.customer_id,
          "calendar_sync",
          `${title} של ${perf.customer_name} (${this.formatEventSlotHebrew(perf.event_date, perf.event_time)}) בוטל ב-CRM בעקבות מחיקה ביומן Google${bundleNote}`,
        );
        pulledCanceled += 1;
        continue;
      }

      // Active remote event: ignore if CRM already canceled it.
      if (perf.status === "canceled") continue;

      const schedule = parseGoogleCalendarSchedule(remote, this.store.tz, perf.duration_minutes);
      if (!schedule) continue;

      const nextLocation = remote.location;
      const prevLocation = (perf.location || "").trim();
      const dateChanged = schedule.event_date !== perf.event_date;
      const timeChanged = schedule.event_time !== perf.event_time;
      const durationChanged =
        schedule.event_time !== null && schedule.duration_minutes !== perf.duration_minutes;
      const locationChanged = nextLocation !== prevLocation;

      if (!dateChanged && !timeChanged && !durationChanged && !locationChanged) {
        // Echo / already identical — link google_event_id silently if missing, no write/alert.
        if (!perf.google_event_id) {
          const nowStamp = nowIso(this.store.tz);
          const syncedAt =
            perf.updated_at && perf.updated_at > nowStamp ? perf.updated_at : nowStamp;
          await this.store.updatePerformanceGoogleSync(perf.id, {
            google_event_id: remote.id,
            google_synced_at: syncedAt,
          });
        }
        continue;
      }

      if (this.isCrmNewerThanRemote(perf, remote.updated)) {
        // CRM wins on conflict; push step will push CRM's newer state to Google Calendar.
        continue;
      }

      const next = await this.store.updatePerformance(
        perf.id,
        {
          event_date: schedule.event_date,
          event_time: schedule.event_time,
          duration_minutes: schedule.duration_minutes,
          location: nextLocation,
        },
        cfg,
      );

      // Stamp google_synced_at >= updated_at immediately so CRM does not echo-push this pull.
      const syncedAt = next.updated_at || nowIso(this.store.tz);
      await this.store.updatePerformanceGoogleSync(perf.id, {
        google_event_id: remote.id,
        google_synced_at: syncedAt,
      });

      // Reset day-before payment reminder if an unpaid event was moved to a new future date.
      if (
        dateChanged &&
        (next.payment_status ?? "unpaid") === "unpaid" &&
        next.event_date >= today
      ) {
        await this.store.resetPerformanceBeforePaymentReminder(perf.id);
      }

      await this.syncEditedEventToSheet(perf, next, cfg);

      const changeParts: string[] = [];
      if (dateChanged || timeChanged) {
        changeParts.push(
          `הוזז מ-${this.formatEventSlotHebrew(perf.event_date, perf.event_time)} ל-${this.formatEventSlotHebrew(next.event_date, next.event_time)}`,
        );
      } else if (durationChanged) {
        changeParts.push(`משך עודכן ל-${next.duration_minutes} דקות`);
      }
      if (locationChanged) {
        changeParts.push(nextLocation ? `מיקום עודכן ל"${nextLocation}"` : "המיקום הוסר");
      }
      const isProtected = this.isCalendarDeleteProtected(perf);
      const statusSuffix = isProtected
        ? perf.status === "completed"
          ? " (שים לב: האירוע כבר סומן כהתקיים)"
          : " (שים לב: האירוע כבר שולם)"
        : "";
      await this.store.notify(
        perf.customer_id,
        isProtected ? "calendar_warning" : "calendar_sync",
        `${title} של ${perf.customer_name} עודכן מיומן Google: ${changeParts.join(" · ")}${statusSuffix}`,
      );
      pulledUpdated += 1;
    }

    if (listed.nextSyncToken) {
      await this.store.saveGoogleCalendarSyncToken(
        this.googleCalendar.calendarId,
        listed.nextSyncToken,
      );
    }

    this.calendarSweepBackoffUntilMs = 0;
    if (pulledUpdated + pulledCanceled + pulledBlocked > 0) {
      console.log(
        `[calendar] pulled changes: updated=${pulledUpdated} canceled=${pulledCanceled} blocked=${pulledBlocked}`,
      );
    }
    return {
      pulledUpdated,
      pulledCanceled,
      pulledBlocked,
      ...(firstWarning ? { warning: firstWarning } : {}),
    };
  }

  /**
   * Two-way background sweep: pulls incremental Google Calendar changes first (via syncToken),
   * then pushes any unsynced, modified, or canceled CRM performances & vocal lessons.
   */
  async syncDueEventsToGoogleCalendar(fromBackground = false): Promise<number> {
    if (!this.googleCalendar.enabled) return 0;
    if (fromBackground && Date.now() < this.calendarSweepBackoffUntilMs) return 0;

    const cfg = await this.store.loadRuntimeConfig();
    const pullRes = await this.pullChangesFromGoogleCalendar(cfg, fromBackground);
    if (pullRes.warning && fromBackground && Date.now() < this.calendarSweepBackoffUntilMs) {
      return pullRes.pulledUpdated + pullRes.pulledCanceled;
    }

    const due = await this.store.listEventsDueForGoogleCalendarSync();
    let pushed = 0;
    for (const p of due) {
      const res = await this.syncPerformanceToGoogleCalendar(p, cfg);
      if (res.warning) {
        if (fromBackground) {
          this.calendarSweepBackoffUntilMs = Date.now() + CALENDAR_SWEEP_BACKOFF_MS;
        }
        break;
      }
      if (res.action !== "noop") {
        pushed += 1;
      }
    }
    const totalProcessed = pushed + pullRes.pulledUpdated + pullRes.pulledCanceled;
    if (pushed > 0) {
      console.log(`[calendar] background sweep pushed ${pushed} event(s)`);
    }
    return totalProcessed;
  }

  /**
   * Manual / API two-way sync of performances & vocal lessons with Google Calendar.
   * Always pulls Google Calendar changes FIRST (even when force=true) so Calendar edits are never overwritten.
   * Coalesces concurrent runs so rapid clicks never double-create events.
   */
  async syncGoogleCalendarNow(
    options: { force?: boolean; include_past?: boolean } = {},
  ): Promise<GoogleCalendarSyncResult> {
    if (!this.googleCalendar.enabled) {
      throw new ApiError(
        "סנכרון יומן Google אינו מוגדר בשרת (יש להגדיר GOOGLE_CALENDAR_ID ו-GOOGLE_SERVICE_ACCOUNT_JSON_B64)",
        400,
      );
    }
    if (this.calendarBulkSyncInFlight) {
      return this.calendarBulkSyncInFlight;
    }
    const task = this.executeGoogleCalendarBulkSync(
      Boolean(options.force),
      Boolean(options.include_past),
    ).finally(() => {
      this.calendarBulkSyncInFlight = null;
    });
    this.calendarBulkSyncInFlight = task;
    return task;
  }

  private async executeGoogleCalendarBulkSync(
    force: boolean,
    includePast: boolean,
  ): Promise<GoogleCalendarSyncResult> {
    await this.store.ensureSeriesHorizon();
    const cfg = await this.store.loadRuntimeConfig();

    // Always pull from Google Calendar FIRST so unpulled Calendar moves/deletes are never clobbered.
    const pullRes = await this.pullChangesFromGoogleCalendar(cfg, false);

    const due = await this.store.listEventsDueForGoogleCalendarSync();
    let targets: Performance[];
    if (!force) {
      targets = due;
    } else {
      const all = await this.store.listPerformances();
      const today = todayIso(this.store.tz);
      const dueIds = new Set(due.map((p) => p.id));
      targets = all.filter(
        (p) =>
          dueIds.has(p.id) ||
          (p.status !== "canceled" && (includePast || p.event_date >= today)) ||
          (p.status === "canceled" && Boolean(p.google_event_id)),
      );
    }

    let created = 0;
    let updated = 0;
    let deleted = 0;
    let failed = 0;
    let firstWarning: string | undefined = pullRes.warning;
    let abortPush = false;

    const isFatalCalendarError = (msg: string): boolean =>
      msg.includes("HTTP 401") ||
      msg.includes("HTTP 403") ||
      msg.includes("HTTP 404") ||
      msg.includes("HTTP 429");

    // Process pushes with bounded concurrency (4) so large force/backfill runs stay fast without hitting 429.
    const CONCURRENCY = force ? 4 : 1;
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (!abortPush) {
        const idx = cursor++;
        const p = targets[idx];
        if (!p) break;
        const res = await this.syncPerformanceToGoogleCalendar(p, cfg);
        if (res.warning) {
          failed += 1;
          if (!firstWarning) firstWarning = res.warning;
          if (isFatalCalendarError(res.warning)) {
            abortPush = true;
            break;
          }
          continue;
        }
        if (res.action === "created") created += 1;
        else if (res.action === "updated") updated += 1;
        else if (res.action === "deleted") deleted += 1;
      }
    };
    const workerCount = Math.min(CONCURRENCY, Math.max(1, targets.length));
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    const allPerformances = await this.store.listPerformances();
    const active = allPerformances.filter((p) => p.status !== "canceled");
    const syncedTotal = active.filter(
      (p) =>
        Boolean(p.google_event_id) &&
        p.google_synced_at !== null &&
        p.google_synced_at !== "" &&
        (!p.updated_at || p.updated_at <= p.google_synced_at),
    ).length;

    console.log(
      `[calendar] manual sync (force=${force}, include_past=${includePast}): pulled_updated=${pullRes.pulledUpdated} pulled_canceled=${pullRes.pulledCanceled} pulled_blocked=${pullRes.pulledBlocked} created=${created} updated=${updated} deleted=${deleted} failed=${failed} synced=${syncedTotal}/${active.length}`,
    );

    return {
      created,
      updated,
      deleted,
      failed,
      total_active: active.length,
      synced_total: syncedTotal,
      pulled_updated: pullRes.pulledUpdated,
      pulled_canceled: pullRes.pulledCanceled,
      pulled_blocked: pullRes.pulledBlocked,
      ...(firstWarning ? { warning: firstWarning } : {}),
    };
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
  ): Promise<{
    performance: Performance;
    customer: Customer;
    sheet_warning?: string;
    calendar_warning?: string;
  }> {
    const cfg = await this.store.loadRuntimeConfig();
    const result = await this.store.createPerformance(data, cfg);
    let sheetWarning: string | undefined;
    // Performances & ad-hoc lessons sync immediately to the Income Sheet as unpaid ("טרם").
    if (
      result.performance.status !== "canceled" &&
      (result.performance.payment_status ?? "unpaid") === "unpaid"
    ) {
      sheetWarning = await this.syncNewUnpaidEventToSheet(result.performance, cfg);
    } else if (
      result.performance.status !== "canceled" &&
      result.performance.payment_status === "paid" &&
      result.performance.payment_source !== "bundle"
    ) {
      const source: PaymentSource =
        result.performance.payment_source && result.performance.payment_source !== "none"
          ? result.performance.payment_source
          : "manual";
      const res = await this.syncPaidEventToSheet(result.performance, cfg, {
        paidDateIso: result.performance.paid_at || todayIso(this.store.tz),
        source,
      });
      sheetWarning = res.warning;
    }
    const calRes = await this.syncPerformanceToGoogleCalendar(result.performance, cfg);
    return {
      performance: await this.store.getPerformance(result.performance.id),
      customer: result.customer,
      ...(sheetWarning ? { sheet_warning: sheetWarning } : {}),
      ...(calRes.warning ? { calendar_warning: calRes.warning } : {}),
    };
  }

  async updatePerformance(
    id: number,
    data: PerformanceUpdateData,
  ): Promise<
    Performance & { sheet_warning?: string; calendar_warning?: string; refunded_credit?: boolean }
  > {
    const [cfg, prev] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.getPerformance(id),
    ]);
    const next = await this.store.updatePerformance(id, data, cfg);
    const refundedCredit =
      (prev.payment_status ?? "unpaid") === "paid" &&
      prev.payment_source === "bundle" &&
      (next.payment_status ?? "unpaid") !== "paid";
    const warnings: string[] = [];
    const editWarn = await this.syncEditedEventToSheet(prev, next, cfg);
    if (editWarn) warnings.push(editWarn);
    const payWarn = await this.syncPaymentStatusTransitionToSheet(prev, next, cfg);
    if (payWarn) warnings.push(payWarn);

    const calRes = await this.syncPerformanceToGoogleCalendar(next, cfg);

    const fresh = await this.store.getPerformance(id);
    return {
      ...fresh,
      ...(warnings.length > 0 ? { sheet_warning: warnings.join(" | ") } : {}),
      ...(calRes.warning ? { calendar_warning: calRes.warning } : {}),
      ...(refundedCredit ? { refunded_credit: true } : {}),
    };
  }

  async deletePerformance(
    id: number,
  ): Promise<{ sheet_warning?: string; calendar_warning?: string; refunded_credit?: boolean }> {
    const cfg = await this.store.loadRuntimeConfig();
    const deleted = await this.store.deletePerformance(id);
    const refundedCredit =
      deleted.status !== "canceled" &&
      (deleted.payment_status ?? "unpaid") === "paid" &&
      deleted.payment_source === "bundle";
    const locator = this.locatorOf(deleted, cfg);
    let sheetWarning: string | undefined;
    if (this.incomeSheet.enabled && locator && (deleted.payment_status ?? "unpaid") === "unpaid") {
      try {
        await this.incomeSheet.deleteMatchingRows([locator]);
      } catch (err) {
        sheetWarning = await this.recordSheetWarning(
          deleted.customer_id,
          `הסרת אירוע שנמחק (${deleted.customer_name})`,
          err,
        );
      }
    }
    let calendarWarning: string | undefined;
    if (this.googleCalendar.enabled && deleted.google_event_id) {
      calendarWarning = await this.deleteCalendarEventById(
        deleted.google_event_id,
        deleted.customer_id,
        `הסרת אירוע שנמחק (${deleted.customer_name})`,
      );
    }
    return {
      ...(sheetWarning ? { sheet_warning: sheetWarning } : {}),
      ...(calendarWarning ? { calendar_warning: calendarWarning } : {}),
      ...(refundedCredit ? { refunded_credit: true } : {}),
    };
  }

  // ------------------------------------------------ recurring lesson series
  async listRecurringSeries(customerId?: number): Promise<RecurringLessonSeries[]> {
    return this.store.listRecurringSeries(customerId);
  }

  async createRecurringSeries(
    data: RecurringSeriesCreateData,
  ): Promise<{
    series: RecurringLessonSeries;
    performances: Performance[];
    customer: Customer;
    sheet_warning?: string;
    calendar_warning?: string;
  }> {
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
    let sheetWarning: string | undefined;
    if (this.incomeSheet.enabled) {
      const rollingEnd = shiftIsoDate(todayIso(this.store.tz), REPEATING_SHEET_ROLLING_DAYS);
      for (const p of result.performances) {
        if (p.event_date <= rollingEnd && (p.payment_status ?? "unpaid") === "unpaid") {
          const w = await this.syncNewUnpaidEventToSheet(p, cfg);
          if (w && !sheetWarning) {
            sheetWarning = w;
            break;
          }
        }
      }
    }
    let calendarWarning: string | undefined;
    if (this.googleCalendar.enabled) {
      for (const p of result.performances) {
        const res = await this.syncPerformanceToGoogleCalendar(p, cfg);
        if (res.warning && !calendarWarning) {
          calendarWarning = res.warning;
          break;
        }
      }
    }
    const freshPerformances = this.googleCalendar.enabled || this.incomeSheet.enabled
      ? await Promise.all(result.performances.map((p) => this.store.getPerformance(p.id)))
      : result.performances;
    return {
      ...result,
      performances: freshPerformances,
      ...(sheetWarning ? { sheet_warning: sheetWarning } : {}),
      ...(calendarWarning ? { calendar_warning: calendarWarning } : {}),
    };
  }

  async updateRecurringSeriesFromDate(
    seriesId: number,
    fromDate: string,
    data: RecurringSeriesUpdateFromDateData,
  ): Promise<{
    series: RecurringLessonSeries;
    updatedCount: number;
    sheet_warning?: string;
    calendar_warning?: string;
  }> {
    const cfg = await this.store.loadRuntimeConfig();
    const { series, updatedPerformances, previousSnapshots, removedPerformances } =
      await this.store.updateRecurringSeriesFromDate(seriesId, fromDate, data, cfg);

    let sheetWarning: string | undefined;
    for (const next of updatedPerformances) {
      const prev = previousSnapshots.get(next.id);
      if (prev) {
        const w = await this.syncEditedEventToSheet(prev, next, cfg);
        if (w && !sheetWarning) sheetWarning = w;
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
          for (const p of removedPerformances) {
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
          const w = await this.recordSheetWarning(series.customer_id, "הסרת שיעורים שקוצרו בסדרה", err);
          if (!sheetWarning) sheetWarning = w;
        }
      }
    }
    if (this.incomeSheet.enabled && !sheetWarning) {
      const rollingEnd = shiftIsoDate(todayIso(this.store.tz), REPEATING_SHEET_ROLLING_DAYS);
      for (const p of updatedPerformances) {
        if (!p.sheet_synced_at && p.event_date <= rollingEnd && (p.payment_status ?? "unpaid") === "unpaid") {
          const w = await this.syncNewUnpaidEventToSheet(p, cfg);
          if (w && !sheetWarning) {
            sheetWarning = w;
            break;
          }
        }
      }
    }

    let calendarWarning: string | undefined;
    if (this.googleCalendar.enabled) {
      for (const p of removedPerformances) {
        if (p.google_event_id) {
          const res = await this.syncPerformanceToGoogleCalendar(p, cfg);
          if (res.warning && !calendarWarning) {
            calendarWarning = res.warning;
            break;
          }
        }
      }
      if (!calendarWarning) {
        for (const p of updatedPerformances) {
          const res = await this.syncPerformanceToGoogleCalendar(p, cfg);
          if (res.warning && !calendarWarning) {
            calendarWarning = res.warning;
            break;
          }
        }
      }
    }

    return {
      series,
      updatedCount: updatedPerformances.length,
      ...(sheetWarning ? { sheet_warning: sheetWarning } : {}),
      ...(calendarWarning ? { calendar_warning: calendarWarning } : {}),
    };
  }

  async cancelRecurringSeriesFromDate(
    seriesId: number,
    fromDate: string,
  ): Promise<{
    series: RecurringLessonSeries;
    canceledCount: number;
    refundedCredits: number;
    sheet_warning?: string;
    calendar_warning?: string;
  }> {
    const cfg = await this.store.loadRuntimeConfig();
    const { series, canceledPerformances, refundedCredits } =
      await this.store.cancelRecurringSeriesFromDate(seriesId, fromDate);
    let sheetWarning: string | undefined;
    if (this.incomeSheet.enabled && canceledPerformances.length > 0) {
      const locators = canceledPerformances
        .filter((p) => (p.payment_status ?? "unpaid") === "unpaid")
        .map((p) => this.locatorOf(p, cfg))
        .filter((l): l is SheetRowLocator => l !== null);
      if (locators.length > 0) {
        try {
          await this.incomeSheet.deleteMatchingRows(locators);
          for (const p of canceledPerformances) {
            if (p.sheet_synced_at && (p.payment_status ?? "unpaid") === "unpaid") {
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
          sheetWarning = await this.recordSheetWarning(
            series.customer_id,
            `הסרת שיעורים מבוטלים של ${series.customer_name}`,
            err,
          );
        }
      }
    }
    let calendarWarning: string | undefined;
    if (this.googleCalendar.enabled && canceledPerformances.length > 0) {
      for (const p of canceledPerformances) {
        if (p.google_event_id) {
          const res = await this.syncPerformanceToGoogleCalendar(p, cfg);
          if (res.warning && !calendarWarning) {
            calendarWarning = res.warning;
            break;
          }
        }
      }
    }
    return {
      series,
      canceledCount: canceledPerformances.length,
      refundedCredits,
      ...(sheetWarning ? { sheet_warning: sheetWarning } : {}),
      ...(calendarWarning ? { calendar_warning: calendarWarning } : {}),
    };
  }

  // ------------------------------------------------- payments & reminders
  async updateEventPayment(
    id: number,
    input: { payment_status: PaymentStatus; payment_source?: PaymentSource; paid_at?: string | null },
  ): Promise<
    Performance & { sheet_warning?: string; calendar_warning?: string; refunded_credit?: boolean }
  > {
    const cfg = await this.store.loadRuntimeConfig();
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

    const { prev, next, refundedCredit } = await this.store.withTransaction(async (conn) => {
      const lockedPrev = await this.store.getPerformanceForUpdate(id, conn);
      const shouldRefund =
        (lockedPrev.payment_status ?? "unpaid") === "paid" &&
        lockedPrev.payment_source === "bundle" &&
        input.payment_status !== "paid";
      if (shouldRefund) {
        await this.store.adjustCustomerPrepaidCredits(lockedPrev.customer_id, 1, conn);
      }
      const updated = await this.store.markPerformancePayment(
        id,
        {
          payment_status: input.payment_status,
          payment_source: source,
          paid_at: paidAt,
          clear_payment_links: input.payment_status !== "paid",
        },
        conn,
      );
      return { prev: lockedPrev, next: updated, refundedCredit: shouldRefund };
    });

    let sheetWarning: string | undefined;
    if (input.payment_status === "paid" && source !== "bundle" && next.status !== "canceled") {
      const res = await this.syncPaidEventToSheet(prev, cfg, {
        paidDateIso: paidAt!,
        source,
      });
      sheetWarning = res.warning;
    } else if (input.payment_status !== (prev.payment_status ?? "unpaid")) {
      sheetWarning = await this.syncPaymentStatusTransitionToSheet(prev, next, cfg);
    }

    let calendarWarning: string | undefined;
    if (this.googleCalendar.enabled && next.status !== "canceled" && next.google_event_id) {
      const calRes = await this.syncPerformanceToGoogleCalendar(next, cfg);
      calendarWarning = calRes.warning;
    }

    const fresh = await this.store.getPerformance(id);
    return {
      ...fresh,
      ...(sheetWarning ? { sheet_warning: sheetWarning } : {}),
      ...(calendarWarning ? { calendar_warning: calendarWarning } : {}),
      ...(refundedCredit ? { refunded_credit: true } : {}),
    };
  }

  async previewPaymentLink(performanceId: number): Promise<PaymentLinkPreviewResponse> {
    const [cfg, performance] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.getPerformance(performanceId),
    ]);
    return buildPaymentLinkPreview(
      performance,
      cfg,
      this.paymentSender,
      this.ycloud.mode,
      this.templateBodyCache,
    );
  }

  async markPaymentLinkSent(performanceId: number): Promise<Performance> {
    return this.store.markPerformancePaymentLinkSent(performanceId);
  }

  async listPaymentReminders(): Promise<PaymentReminderItem[]> {
    const [cfg, performances, latestDeliveryByKey] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.listPerformances(),
      this.buildLatestDeliveryMap(),
    ]);
    return computePendingPaymentReminders(
      performances,
      cfg,
      todayIso(this.store.tz),
      this.paymentSender,
      {
        whatsappMode: this.ycloud.mode,
        latestDeliveryByKey,
        templateBodiesByKey: this.templateBodyCache,
      },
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

  // ------------------------------------ YCloud WhatsApp sending & templates
  async sendPaymentLinkViaYCloud(performanceId: number): Promise<{
    performance: Performance;
    send_result: WhatsappApiSendResult;
  }> {
    const [cfg, performance] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.getPerformance(performanceId),
    ]);
    if (performance.status === "canceled") {
      throw new ApiError("לא ניתן לשלוח קישור תשלום לאירוע שבוטל", 400);
    }
    const ev = evaluateWhatsappApiTemplate(
      performance,
      "payment_link",
      cfg,
      this.getCachedTemplateBody(cfg, "payment_link"),
    );
    if (!ev.canSend || !ev.recipientE164) {
      throw new ApiError(
        `לא ניתן לשלוח ישירות ב-WhatsApp — חסרים: ${ev.missingFields.join(", ")}`,
        400,
      );
    }

    const externalId = `crm:payment_link:${performance.id}:${Date.now()}`;
    const subject = `קישור תשלום ב-WhatsApp (${ev.templateName})`;
    try {
      const res = await this.ycloud.sendTemplateMessage({
        to: ev.recipientE164,
        templateName: ev.templateName,
        language: ev.templateLanguage,
        bodyParams: ev.params,
        externalId,
      });
      await this.store.logMessage(
        performance.customer_id,
        "whatsapp",
        subject,
        ev.previewText,
        res.mode,
        "",
        undefined,
        {
          direction: "outbound",
          delivery_status: res.status,
          external_id: externalId,
          provider_message_id: res.providerMessageId,
          wamid: res.wamid,
          performance_id: performance.id,
          reminder_phase: "payment_link",
        },
      );
      const updatedPerformance = await this.store.markPerformancePaymentLinkSent(performance.id);
      return {
        performance: updatedPerformance,
        send_result: {
          mode: res.mode,
          delivery_status: res.status,
          provider_message_id: res.providerMessageId,
          wamid: res.wamid,
          external_id: externalId,
          template_name: ev.templateName,
          template_language: ev.templateLanguage,
          preview_text: ev.previewText,
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.store.logMessage(
        performance.customer_id,
        "whatsapp",
        subject,
        ev.previewText,
        "failed",
        msg,
        undefined,
        {
          direction: "outbound",
          delivery_status: "failed",
          external_id: externalId,
          performance_id: performance.id,
          reminder_phase: "payment_link",
        },
      );
      const statusCode =
        err instanceof YCloudApiError && err.statusCode >= 400 && err.statusCode < 500 ? 400 : 502;
      throw new ApiError(`שליחת קישור התשלום ב-WhatsApp נכשלה: ${msg}`, statusCode);
    }
  }

  async sendPaymentReminderViaYCloud(
    performanceId: number,
    phase: PaymentReminderPhase,
    options: { source?: "manual" | "auto" } = {},
  ): Promise<{
    performance: Performance;
    send_result: WhatsappApiSendResult;
  }> {
    const lockKey = `${performanceId}:${phase}`;
    if (this.reminderSendInFlight.has(lockKey)) {
      throw new ApiError("שליחת תזכורת זו כבר מתבצעת כרגע", 409);
    }
    this.reminderSendInFlight.add(lockKey);
    try {
      const [cfg, performance] = await Promise.all([
        this.store.loadRuntimeConfig(),
        this.store.getPerformance(performanceId),
      ]);
      if (performance.status === "canceled") {
        throw new ApiError("לא ניתן לשלוח תזכורת לאירוע שבוטל", 400);
      }
      if ((performance.payment_status ?? "unpaid") !== "unpaid") {
        throw new ApiError("האירוע כבר סומן כשולם", 400);
      }
      const slot: WhatsappTemplateSlot =
        phase === "before" ? "payment_reminder_before" : "payment_reminder_after";
      const ev = evaluateWhatsappApiTemplate(
        performance,
        slot,
        cfg,
        this.getCachedTemplateBody(cfg, slot),
      );
      if (!ev.canSend || !ev.recipientE164) {
        throw new ApiError(
          `לא ניתן לשלוח ישירות ב-WhatsApp — חסרים: ${ev.missingFields.join(", ")}`,
          400,
        );
      }

      const externalId = `crm:reminder:${phase}:${performance.id}:${Date.now()}`;
      const phaseLabel = phase === "before" ? "לפני" : "אחרי";
      const subject = `תזכורת תשלום (${phaseLabel}) ב-WhatsApp (${ev.templateName})`;
      try {
        const res = await this.ycloud.sendTemplateMessage({
          to: ev.recipientE164,
          templateName: ev.templateName,
          language: ev.templateLanguage,
          bodyParams: ev.params,
          externalId,
        });
        await this.store.logMessage(
          performance.customer_id,
          "whatsapp",
          subject,
          ev.previewText,
          res.mode,
          "",
          undefined,
          {
            direction: "outbound",
            delivery_status: res.status,
            external_id: externalId,
            provider_message_id: res.providerMessageId,
            wamid: res.wamid,
            performance_id: performance.id,
            reminder_phase: phase,
          },
        );
        const updatedPerformance = await this.store.markPerformanceReminderSent(
          performance.id,
          phase,
        );
        if (this.store.upsertWhatsappReminderAttempt) {
          const prev = (await this.store.getWhatsappReminderAttempt?.(performance.id, phase)) ?? null;
          await this.store.upsertWhatsappReminderAttempt({
            performance_id: performance.id,
            phase,
            attempt_count: (prev?.attempt_count ?? 0) + 1,
            status: "sent",
            last_error: "",
            next_retry_at: null,
          });
        }
        return {
          performance: updatedPerformance,
          send_result: {
            mode: res.mode,
            delivery_status: res.status,
            provider_message_id: res.providerMessageId,
            wamid: res.wamid,
            external_id: externalId,
            template_name: ev.templateName,
            template_language: ev.templateLanguage,
            preview_text: ev.previewText,
          },
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await this.store.logMessage(
          performance.customer_id,
          "whatsapp",
          subject,
          ev.previewText,
          "failed",
          msg,
          undefined,
          {
            direction: "outbound",
            delivery_status: "failed",
            external_id: externalId,
            performance_id: performance.id,
            reminder_phase: phase,
          },
        );
        if (options.source === "auto") {
          throw err;
        }
        if (this.store.upsertWhatsappReminderAttempt) {
          const prev = (await this.store.getWhatsappReminderAttempt?.(performance.id, phase)) ?? null;
          await this.store.upsertWhatsappReminderAttempt({
            performance_id: performance.id,
            phase,
            attempt_count: (prev?.attempt_count ?? 0) + 1,
            status: "failed",
            last_error: msg,
            next_retry_at: null,
          });
        }
        const statusCode =
          err instanceof YCloudApiError && err.statusCode >= 400 && err.statusCode < 500
            ? 400
            : 502;
        throw new ApiError(`שליחת תזכורת התשלום ב-WhatsApp נכשלה: ${msg}`, statusCode);
      }
    } finally {
      this.reminderSendInFlight.delete(lockKey);
    }
  }

  async processDueWhatsappPaymentReminders(now = new Date()): Promise<{
    checked: number;
    sent: number;
    skipped_disabled: boolean;
    skipped_window: boolean;
    window_reason?: "outside_hours" | "shabbat";
    skipped_missing: number;
    retry_scheduled: number;
    failed: number;
  }> {
    const cfg = await this.store.loadRuntimeConfig();
    if (!cfg.settings.whatsapp_auto_reminders_enabled) {
      return {
        checked: 0,
        sent: 0,
        skipped_disabled: true,
        skipped_window: false,
        skipped_missing: 0,
        retry_scheduled: 0,
        failed: 0,
      };
    }

    const win = evaluateWhatsappSendWindow(cfg.settings, now, this.store.tz);
    if (!win.allowed) {
      return {
        checked: 0,
        sent: 0,
        skipped_disabled: false,
        skipped_window: true,
        window_reason: win.reason === "ok" ? undefined : win.reason,
        skipped_missing: 0,
        retry_scheduled: 0,
        failed: 0,
      };
    }

    const performances = await this.store.listPerformances();
    const candidates = computeAutoSendablePaymentReminders(performances, cfg, now, this.store.tz);

    let sent = 0;
    let skippedMissing = 0;
    let retryScheduled = 0;
    let failed = 0;

    for (const candidate of candidates) {
      const { performance, phase, evaluation } = candidate;
      const attempt =
        (await this.store.getWhatsappReminderAttempt?.(performance.id, phase)) ?? null;

      if (attempt?.status === "sent" || attempt?.status === "failed") {
        continue;
      }
      if (attempt?.status === "retry_scheduled" && attempt.next_retry_at) {
        const retryAtMs = Date.parse(attempt.next_retry_at);
        if (Number.isFinite(retryAtMs) && retryAtMs > now.getTime()) {
          continue;
        }
      }

      if (!evaluation.canSend) {
        const missingSummary = evaluation.missingFields.join(", ");
        if (attempt?.status !== "skipped_missing" || attempt.last_error !== missingSummary) {
          await this.store.upsertWhatsappReminderAttempt?.({
            performance_id: performance.id,
            phase,
            attempt_count: attempt?.attempt_count ?? 0,
            status: "skipped_missing",
            last_error: missingSummary,
            next_retry_at: null,
          });
          await this.store.notifyOnceIfUnread(
            performance.customer_id,
            "whatsapp_warning",
            `לא ניתן לשלוח תזכורת תשלום אוטומטית ל-${performance.customer_name} (${formatHebrewDate(performance.event_date)}): חסרים ${missingSummary}`,
          );
        }
        skippedMissing += 1;
        continue;
      }

      try {
        await this.sendPaymentReminderViaYCloud(performance.id, phase, { source: "auto" });
        sent += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const prevCount = attempt?.attempt_count ?? 0;
        const isRetryable = err instanceof YCloudApiError && err.retryable;

        if (isRetryable && prevCount === 0) {
          const retryAt = new Date(now.getTime() + WHATSAPP_TRANSIENT_RETRY_MS).toISOString();
          await this.store.upsertWhatsappReminderAttempt?.({
            performance_id: performance.id,
            phase,
            attempt_count: 1,
            status: "retry_scheduled",
            last_error: msg,
            next_retry_at: retryAt,
          });
          retryScheduled += 1;
        } else {
          await this.store.upsertWhatsappReminderAttempt?.({
            performance_id: performance.id,
            phase,
            attempt_count: prevCount + 1,
            status: "failed",
            last_error: msg,
            next_retry_at: null,
          });
          await this.store.notifyOnceIfUnread(
            performance.customer_id,
            "error",
            `שליחת תזכורת תשלום ב-WhatsApp ל-${performance.customer_name} (${formatHebrewDate(performance.event_date)}) נכשלה: ${msg}`,
          );
          failed += 1;
        }
      }
    }

    return {
      checked: candidates.length,
      sent,
      skipped_disabled: false,
      skipped_window: false,
      skipped_missing: skippedMissing,
      retry_scheduled: retryScheduled,
      failed,
    };
  }

  async listYCloudTemplates(): Promise<YCloudTemplatesListResponse> {
    try {
      const res = await this.ycloud.listTemplates();
      this.cacheYCloudTemplates(res.templates);
      return {
        whatsapp_mode: this.ycloud.mode,
        waba_id: res.wabaId,
        templates: res.templates,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const statusCode =
        err instanceof YCloudApiError && err.statusCode >= 400 && err.statusCode < 500 ? 400 : 502;
      throw new ApiError(`טעינת תבניות WhatsApp נכשלה: ${msg}`, statusCode);
    }
  }

  async upsertYCloudTemplate(input: {
    mode: "create" | "edit";
    slot?: WhatsappTemplateSlot;
    name: string;
    language: string;
    body_text: string;
    variables?: WhatsappTemplateVarKey[];
    sample_values?: string[];
    assign_to_slot?: boolean;
  }): Promise<{
    template: YCloudTemplateRecord;
    assigned_slot: WhatsappTemplateSlot | null;
    variables: WhatsappTemplateVarKey[];
  }> {
    const compiled = compileWhatsappTemplateBody(input.body_text, input.variables);
    if (!compiled.ok) {
      throw new ApiError(compiled.error, 400);
    }
    const sampleValues =
      input.sample_values && input.sample_values.length === compiled.placeholderCount
        ? input.sample_values
        : compiled.samples;

    let template: YCloudTemplateRecord;
    try {
      if (input.mode === "edit") {
        template = await this.ycloud.editTemplate({
          name: input.name,
          language: input.language,
          bodyText: compiled.metaBody,
          sampleValues,
        });
      } else {
        template = await this.ycloud.createTemplate({
          name: input.name,
          language: input.language,
          bodyText: compiled.metaBody,
          sampleValues,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const statusCode =
        err instanceof YCloudApiError && err.statusCode >= 400 && err.statusCode < 500 ? 400 : 502;
      throw new ApiError(`שמירת התבנית נכשלה: ${msg}`, statusCode);
    }

    this.cacheYCloudTemplates([template]);

    let assignedSlot: WhatsappTemplateSlot | null = null;
    if (input.assign_to_slot && input.slot) {
      const cfg = await this.store.loadRuntimeConfig();
      const nextSettings: BusinessSettings = { ...cfg.settings };
      if (input.slot === "payment_link") {
        nextSettings.whatsapp_template_payment_link_name = template.name;
        nextSettings.whatsapp_template_payment_link_lang = template.language;
        nextSettings.whatsapp_template_payment_link_vars = compiled.variables;
      } else if (input.slot === "payment_reminder_before") {
        nextSettings.whatsapp_template_before_name = template.name;
        nextSettings.whatsapp_template_before_lang = template.language;
        nextSettings.whatsapp_template_before_vars = compiled.variables;
      } else {
        nextSettings.whatsapp_template_after_name = template.name;
        nextSettings.whatsapp_template_after_lang = template.language;
        nextSettings.whatsapp_template_after_vars = compiled.variables;
      }
      await this.store.updateSettings(nextSettings);
      assignedSlot = input.slot;
    }

    return { template, assigned_slot: assignedSlot, variables: compiled.variables };
  }

  async sendTestWhatsapp(input: {
    to: string;
    slot: WhatsappTemplateSlot;
    template_name?: string;
    template_language?: string;
  }): Promise<WhatsappApiSendResult> {
    const e164 = normalizePhoneToE164(input.to);
    if (!e164) {
      throw new ApiError("מספר הטלפון לשליחת בדיקה אינו תקין", 400);
    }
    const cfg = await this.store.loadRuntimeConfig();
    const slotCfg = resolveWhatsappTemplateSlotConfig(cfg.settings, input.slot);
    const templateName = input.template_name?.trim() || slotCfg.name;
    const templateLanguage = input.template_language?.trim() || slotCfg.language || "he";
    if (!templateName) {
      throw new ApiError("יש לבחור או לשמור שם תבנית WhatsApp לפני שליחת בדיקה", 400);
    }

    const cachedBody = this.templateBodyCache.get(`${templateName}:${templateLanguage}`);
    let effectiveVars = slotCfg.vars;
    if (cachedBody) {
      const expectedCount = extractMetaPlaceholderIndices(cachedBody).length;
      if (effectiveVars.length !== expectedCount) {
        effectiveVars = [
          ...effectiveVars,
          ...WHATSAPP_TEMPLATE_VAR_KEYS.filter((k) => !effectiveVars.includes(k)),
        ].slice(0, expectedCount);
      }
    }

    const params = defaultMetaTemplateSamples(effectiveVars);
    const previewText = cachedBody
      ? renderMetaTemplatePreview(cachedBody, params)
      : renderMetaTemplatePreview(
          RECOMMENDED_META_TEMPLATES[input.slot].recommendedBody,
          defaultMetaTemplateSamples(),
        );
    const externalId = `crm:test:${input.slot}:${Date.now()}`;
    try {
      const res = await this.ycloud.sendTemplateMessage({
        to: e164,
        templateName,
        language: templateLanguage,
        bodyParams: params,
        externalId,
      });
      return {
        mode: res.mode,
        delivery_status: res.status,
        provider_message_id: res.providerMessageId,
        wamid: res.wamid,
        external_id: externalId,
        template_name: templateName,
        template_language: templateLanguage,
        preview_text: previewText,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const statusCode =
        err instanceof YCloudApiError && err.statusCode >= 400 && err.statusCode < 500 ? 400 : 502;
      throw new ApiError(`שליחת הודעת הבדיקה ב-WhatsApp נכשלה: ${msg}`, statusCode);
    }
  }

  async handleYCloudWebhook(
    rawBody: string,
    signatureHeader: string | undefined,
  ): Promise<Record<string, unknown>> {
    if (!this.ycloud.webhookSecret) {
      throw new ApiError("YCLOUD_WEBHOOK_SECRET אינו מוגדר בשרת", 503);
    }
    const validSig = verifyYCloudWebhookSignature(
      rawBody,
      signatureHeader,
      this.ycloud.webhookSecret,
    );
    if (!validSig) {
      throw new ApiError("חתימת Webhook של YCloud לא תקינה", 401);
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      throw new ApiError("גוף בקשת Webhook אינו JSON תקין", 400);
    }

    const evt = parseYCloudWebhookEvent(payload);
    if (!evt) {
      return { ok: true, handled: "ignored" };
    }

    if (this.store.recordWebhookEventOnce) {
      const isNew = await this.store.recordWebhookEventOnce(evt.eventId, evt.kind);
      if (!isNew) {
        return { ok: true, duplicate: true, event_id: evt.eventId };
      }
    }

    switch (evt.kind) {
      case "message_updated": {
        const updated =
          (await this.store.updateWhatsappMessageStatus?.({
            providerMessageId: evt.providerMessageId,
            wamid: evt.wamid,
            externalId: evt.externalId,
            status: evt.status,
            error: evt.errorMessage,
          })) ?? null;

        if (evt.status === "failed" && updated) {
          if (
            updated.performance_id &&
            (updated.reminder_phase === "before" || updated.reminder_phase === "after")
          ) {
            await this.store.clearPerformanceReminderSent?.(
              updated.performance_id,
              updated.reminder_phase,
            );
            const prevAttempt =
              (await this.store.getWhatsappReminderAttempt?.(
                updated.performance_id,
                updated.reminder_phase,
              )) ?? null;
            await this.store.upsertWhatsappReminderAttempt?.({
              performance_id: updated.performance_id,
              phase: updated.reminder_phase,
              attempt_count: Math.max(1, prevAttempt?.attempt_count ?? 1),
              status: "failed",
              last_error: evt.errorMessage || "המסירה ב-WhatsApp נכשלה",
              next_retry_at: null,
            });
            await this.store.notifyOnceIfUnread(
              updated.customer_id,
              "error",
              `הודעת תזכורת התשלום ב-WhatsApp נכשלה במסירה: ${evt.errorMessage || "שגיאת מסירה"}`,
            );
          } else if (updated.reminder_phase === "payment_link") {
            await this.store.notifyOnceIfUnread(
              updated.customer_id,
              "error",
              `הודעת קישור התשלום ב-WhatsApp נכשלה במסירה: ${evt.errorMessage || "שגיאת מסירה"}`,
            );
          }
        }

        return {
          ok: true,
          handled: "message_updated",
          matched: Boolean(updated),
          status: evt.status,
        };
      }

      case "inbound_message": {
        if (!evt.fromPhone) {
          return { ok: true, handled: "inbound_discarded" };
        }
        if (evt.wamid && (await this.store.hasMessageLogByWamid?.(evt.wamid))) {
          return { ok: true, handled: "inbound_duplicate" };
        }
        const matched = (await this.store.findCustomersByPhoneDigits?.(evt.fromPhone)) ?? [];
        // Privacy invariant: non-CRM phone numbers are immediately discarded without storing anything.
        if (matched.length === 0) {
          return { ok: true, handled: "inbound_discarded" };
        }
        const subject = evt.senderName
          ? `הודעת WhatsApp נכנסת (${evt.senderName})`
          : "הודעת WhatsApp נכנסת";
        for (const customer of matched) {
          await this.store.logMessage(
            customer.id,
            "whatsapp",
            subject,
            evt.body,
            "sent",
            "",
            undefined,
            {
              direction: "inbound",
              delivery_status: "delivered",
              provider_message_id: evt.providerMessageId,
              wamid: evt.wamid,
            },
          );
        }
        return {
          ok: true,
          handled: "inbound_logged",
          customer_ids: matched.map((c) => c.id),
        };
      }

      case "smb_message_echo": {
        if (evt.wamid && (await this.store.hasMessageLogByWamid?.(evt.wamid))) {
          return { ok: true, handled: "echo_deduped" };
        }
        if (!evt.toPhone) {
          return { ok: true, handled: "echo_discarded" };
        }
        const matched = (await this.store.findCustomersByPhoneDigits?.(evt.toPhone)) ?? [];
        // Privacy invariant: non-CRM chats from the phone app are immediately discarded.
        if (matched.length === 0) {
          return { ok: true, handled: "echo_discarded" };
        }
        for (const customer of matched) {
          await this.store.logMessage(
            customer.id,
            "whatsapp",
            "הודעה שנשלחה מהטלפון (WhatsApp Business)",
            evt.body,
            "sent",
            "",
            undefined,
            {
              direction: "outbound_app",
              delivery_status: "sent",
              provider_message_id: evt.providerMessageId,
              wamid: evt.wamid,
            },
          );
        }
        return {
          ok: true,
          handled: "echo_logged",
          customer_ids: matched.map((c) => c.id),
        };
      }

      case "template_reviewed": {
        if (evt.status === "APPROVED") {
          await this.store.notifyOnceIfUnread(
            null,
            "whatsapp_sent",
            `תבנית ה-WhatsApp "${evt.name}" (${evt.language}) אושרה על ידי Meta ומוכנה לשימוש`,
          );
        } else if (
          evt.status === "REJECTED" ||
          evt.status === "PAUSED" ||
          evt.status === "DISABLED" ||
          evt.status === "ARCHIVED" ||
          evt.status === "PENDING_DELETION"
        ) {
          await this.store.notifyOnceIfUnread(
            null,
            "whatsapp_warning",
            `תבנית ה-WhatsApp "${evt.name}" (${evt.language}) במצב ${evt.status}${evt.reason ? ` (${evt.reason})` : ""}`,
          );
        }
        return { ok: true, handled: "template_reviewed", status: evt.status };
      }

      case "template_category_updated": {
        if (evt.newCategory && evt.newCategory !== "UTILITY") {
          await this.store.notifyOnceIfUnread(
            null,
            "whatsapp_warning",
            `Meta שינתה את קטגוריית תבנית ה-WhatsApp "${evt.name}" ל-${evt.newCategory} (במקום UTILITY) — ייתכן חיוב גבוה יותר להודעה`,
          );
        }
        return { ok: true, handled: "template_category_updated", category: evt.newCategory };
      }

      default:
        return { ok: true, handled: "ignored", event_type: evt.eventType };
    }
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
    errors: number;
  }> {
    const run = () => this.ingestSumitReceiptsSerialized(receipts);
    const next = this.sumitIngestQueue.then(run, run);
    this.sumitIngestQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async ingestSumitReceiptsSerialized(
    receipts: readonly IncomingSumitReceipt[],
  ): Promise<{
    ingested: number;
    skipped: number;
    auto_matched: number;
    pending_review: number;
    refunds: number;
    errors: number;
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
    let errors = 0;

    for (const receipt of receipts) {
      try {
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
          const sheetResult = await this.syncPaidEventToSheet(target, cfg, {
            paidDateIso: receipt.date,
            source: "sumit",
            grossAmount: amountShekels,
            customerOverride: receipt.customer || target.customer_payer_name || target.customer_name,
          });
          const resolutionNote = sheetResult.warning
            ? `הותאם אוטומטית (${det.reason}) – אך עדכון האקסל נכשל: ${sheetResult.warning}`
            : `הותאם אוטומטית (${det.reason})`;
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
            resolution_note: resolutionNote,
            sheet_synced_at: sheetResult.ok ? nowIso(this.store.tz) : null,
            resolved_at: nowIso(this.store.tz),
          });
          await this.store.notify(
            target.customer_id,
            sheetResult.warning ? "error" : "sumit_matched",
            sheetResult.warning
              ? `קבלה ${receiptLabel} מ-Sumit (₪${amountShekels}) סומנה כשולמה ב-CRM, אך עדכון האקסל נכשל: ${sheetResult.warning}`
              : `קבלה ${receiptLabel} מ-Sumit (₪${amountShekels}, ${receipt.customer || target.customer_name}) הותאמה אוטומטית וסומנה כשולמה`,
          );
          ingested += 1;
          autoMatched += 1;
          continue;
        }

        // Ambiguous, bundle/כרטיסייה, parent-name variant, or unmatched -> ask Gemini AI and queue for approval.
        const { suggestion: aiSuggestion, error: aiError } = await runReceiptAiCorrelator(
          this.aiCorrelator,
          receipt,
          customers,
          openUnpaid,
          cfg,
        );
        const note = aiError
          ? `הצעת AI לא זמינה (${aiError}) – ניתן להתאים ידנית`
          : "";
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
          resolution_note: note,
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
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/ER_DUP_ENTRY|Duplicate entry/i.test(msg)) {
          skipped += 1;
          continue;
        }
        errors += 1;
        console.error(`[sumit] failed to ingest receipt doc_id=${receipt.doc_id}:`, msg);
        await this.store
          .notifyOnceIfUnread(
            null,
            "error",
            `קליטת קבלת Sumit #${receipt.number ?? receipt.doc_id} נכשלה: ${msg}`,
          )
          .catch(() => {});
      }
    }

    return {
      ingested,
      skipped,
      auto_matched: autoMatched,
      pending_review: pendingReview,
      refunds,
      errors,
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
  ): Promise<SumitReceiptRecord & { sheet_warning?: string }> {
    if (this.resolvingReceiptIds.has(docId)) {
      throw new ApiError("הקבלה כבר נמצאת בעיבוד – אנא המתן רגע", 409);
    }
    this.resolvingReceiptIds.add(docId);
    try {
      return await this.resolveSumitReceiptLocked(docId, input);
    } finally {
      this.resolvingReceiptIds.delete(docId);
    }
  }

  private async resolveSumitReceiptLocked(
    docId: number,
    input: {
      action: SumitAiAction;
      customer_id?: number | null;
      performance_ids?: number[];
      bundle_lesson_count?: number | null;
      sheet_title?: string;
      note?: string;
    },
  ): Promise<SumitReceiptRecord & { sheet_warning?: string }> {
    const [cfg, receipt] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.getSumitReceipt(docId),
    ]);
    if (!receipt) throw new ApiError("הקבלה לא נמצאה", 404);
    if (receipt.status !== "pending_review" && receipt.status !== "refund_notice") {
      throw new ApiError("הקבלה כבר טופלה בעבר – לא ניתן לבצע שוב כדי למנוע כפילות", 409);
    }
    if (receipt.status === "refund_notice" && input.action !== "ignore") {
      throw new ApiError("זיכוי מ-Sumit דורש טיפול ידני – ניתן רק לסמן כטופל", 400);
    }

    const amountShekels = Math.abs(receipt.total_agorot) / 100;
    const paidDateFormatted = formatSheetDate(receipt.doc_date);
    const receiptTab = this.resolveYearTab(receipt.doc_date);
    const defaultItemTitle =
      input.sheet_title?.trim() ||
      receipt.items.map((i) => i.name).filter(Boolean).join(" + ") ||
      receipt.description ||
      "הכנסה מ-Sumit";

    if (input.action === "ignore") {
      return this.store.withTransaction(async (conn) => {
        const locked = await this.store.getSumitReceiptForUpdate(docId, conn);
        if (!locked) throw new ApiError("הקבלה לא נמצאה", 404);
        if (locked.status !== "pending_review" && locked.status !== "refund_notice") {
          throw new ApiError("הקבלה כבר טופלה בעבר – לא ניתן לבצע שוב כדי למנוע כפילות", 409);
        }
        return this.store.updateSumitReceiptResolution(
          docId,
          {
            status: "ignored",
            matched_customer_id: null,
            matched_performance_ids: [],
            resolution_note:
              input.note?.trim() ||
              (locked.status === "refund_notice" ? "סומן כטופל ידנית" : "סומן כהתעלם"),
          },
          conn,
        );
      });
    }

    if (input.action === "append_sheet") {
      let sheetSyncedAt: string | null = null;
      if (this.incomeSheet.enabled) {
        try {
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
        } catch (err) {
          throw new ApiError(
            `שמירת השורה באקסל ההכנסות נכשלה (הקבלה נשארה ממתינה לאישור): ${
              err instanceof Error ? err.message : String(err)
            }`,
            502,
          );
        }
      }
      return this.store.withTransaction(async (conn) => {
        const locked = await this.store.getSumitReceiptForUpdate(docId, conn);
        if (!locked) throw new ApiError("הקבלה לא נמצאה", 404);
        if (locked.status !== "pending_review") {
          throw new ApiError("הקבלה כבר טופלה בעבר – לא ניתן לבצע שוב כדי למנוע כפילות", 409);
        }
        return this.store.updateSumitReceiptResolution(
          docId,
          {
            status: "appended_to_sheet",
            matched_customer_id: input.customer_id ?? null,
            matched_performance_ids: [],
            resolution_note: input.note?.trim() || "נוסף כשורה חדשה באקסל הכנסות",
            sheet_synced_at: sheetSyncedAt,
          },
          conn,
        );
      });
    }

    if (input.action === "match_events") {
      const ids = Array.from(new Set(input.performance_ids ?? []));
      if (ids.length === 0) {
        throw new ApiError("יש לבחור לפחות אירוע או שיעור אחד להתאמה", 400);
      }
      const events: Performance[] = [];
      for (const pid of ids) {
        const ev = await this.store.getPerformance(pid);
        if (ev.status === "canceled") {
          throw new ApiError(`לא ניתן לשייך קבלה לאירוע מבוטל (${ev.event_date})`, 409);
        }
        if ((ev.payment_status ?? "unpaid") === "paid") {
          throw new ApiError(`האירוע בתאריך ${ev.event_date} (${ev.customer_name}) כבר מסומן כשולם`, 409);
        }
        events.push(ev);
      }

      if (events.length === 1) {
        const single = events[0]!;
        const desc = buildSheetRowDescriptor(single, cfg);
        const customer =
          receipt.customer_name || single.customer_payer_name || single.customer_name;
        let sheetSyncedAt: string | null = null;
        if (this.incomeSheet.enabled) {
          try {
            const locator = this.locatorOf(single, cfg);
            let updated = false;
            if (locator) {
              updated = await this.incomeSheet.markRowPaid(locator, {
                targetTab: receiptTab,
                receivedText: paidDateFormatted,
                receiptIssued: "כן",
                grossAmount: amountShekels,
                netAmount: amountShekels,
                customer,
                title: desc.title,
                eventDate: desc.date,
              });
            }
            if (!updated) {
              await this.incomeSheet.appendPaidRow({
                tab: receiptTab,
                receivedText: paidDateFormatted,
                customer,
                grossAmount: amountShekels,
                netAmount: amountShekels,
                receiptIssued: "כן",
                title: desc.title,
                eventDate: desc.date,
              });
            }
            sheetSyncedAt = nowIso(this.store.tz);
          } catch (err) {
            throw new ApiError(
              `עדכון אקסל ההכנסות נכשל (הקבלה והשיעור לא שונו – ניתן לנסות שוב): ${
                err instanceof Error ? err.message : String(err)
              }`,
              502,
            );
          }
        }

        return this.store.withTransaction(async (conn) => {
          const locked = await this.store.getSumitReceiptForUpdate(docId, conn);
          if (!locked) throw new ApiError("הקבלה לא נמצאה", 404);
          if (locked.status !== "pending_review") {
            throw new ApiError("הקבלה כבר טופלה בעבר – לא ניתן לבצע שוב כדי למנוע כפילות", 409);
          }
          await this.store.markPerformancePayment(
            single.id,
            {
              payment_status: "paid",
              payment_source: "sumit",
              paid_at: receipt.doc_date,
              sumit_doc_id: receipt.doc_id,
              sumit_doc_number: receipt.doc_number,
            },
            conn,
          );
          if (sheetSyncedAt) {
            await this.store.updatePerformanceSheetSync(
              single.id,
              {
                sheet_synced_at: sheetSyncedAt,
                sheet_row_tab: receiptTab,
                sheet_row_customer: customer,
                sheet_row_date: desc.date,
                sheet_row_title: desc.title,
              },
              conn,
            );
          }
          return this.store.updateSumitReceiptResolution(
            docId,
            {
              status: "approved",
              matched_customer_id: single.customer_id,
              matched_performance_ids: [single.id],
              resolution_note: input.note?.trim() || "הותאם ואושר ידנית",
              sheet_synced_at: sheetSyncedAt,
            },
            conn,
          );
        });
      }

      // Multi-lesson payment: write consolidated paid row FIRST (zero data loss if Sheets fails),
      // then delete the N unpaid "טרם" rows (across year tabs if needed).
      const locators = events
        .map((e) => this.locatorOf(e, cfg))
        .filter((l): l is SheetRowLocator => l !== null);
      let sheetSyncedAt: string | null = null;
      let sheetWarning: string | undefined;
      const firstEvent = events[0]!;
      const consolidatedCustomer =
        receipt.customer_name || firstEvent.customer_payer_name || firstEvent.customer_name;
      const consolidatedTitle =
        input.sheet_title?.trim() ||
        `${defaultItemTitle} (${events.length} מפגשים – ${firstEvent.customer_name})`;

      if (this.incomeSheet.enabled) {
        try {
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
        } catch (err) {
          throw new ApiError(
            `כתיבת השורה המאוחדת לאקסל ההכנסות נכשלה (שורות 'טרם' לא נמחקו – ניתן לנסות שוב): ${
              err instanceof Error ? err.message : String(err)
            }`,
            502,
          );
        }
        if (locators.length > 0) {
          try {
            await this.incomeSheet.deleteMatchingRows(locators);
          } catch (err) {
            sheetWarning = await this.recordSheetWarning(
              firstEvent.customer_id,
              "הסרת שורות 'טרם' הישנות לאחר איחוד שיעורים (השורה המשולמת נוספה בהצלחה)",
              err,
            );
          }
        }
      }

      const resolved = await this.store.withTransaction(async (conn) => {
        const locked = await this.store.getSumitReceiptForUpdate(docId, conn);
        if (!locked) throw new ApiError("הקבלה לא נמצאה", 404);
        if (locked.status !== "pending_review") {
          throw new ApiError("הקבלה כבר טופלה בעבר – לא ניתן לבצע שוב כדי למנוע כפילות", 409);
        }
        for (const e of events) {
          await this.store.markPerformancePayment(
            e.id,
            {
              payment_status: "paid",
              payment_source: "sumit",
              paid_at: receipt.doc_date,
              sumit_doc_id: receipt.doc_id,
              sumit_doc_number: receipt.doc_number,
              sheet_consolidated_by_doc_id: receipt.doc_id,
            },
            conn,
          );
        }
        return this.store.updateSumitReceiptResolution(
          docId,
          {
            status: "approved",
            matched_customer_id: firstEvent.customer_id,
            matched_performance_ids: events.map((e) => e.id),
            resolution_note:
              input.note?.trim() || `אוחד ל-${events.length} שיעורים בשורה מרוכזת אחת באקסל`,
            sheet_synced_at: sheetSyncedAt,
          },
          conn,
        );
      });
      return sheetWarning ? { ...resolved, sheet_warning: sheetWarning } : resolved;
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
      if (ev.customer_id !== customerId) {
        throw new ApiError("כל השיעורים שנבחרו לכרטיסייה חייבים להשתייך לאותו תלמיד/ה", 400);
      }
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

    // Write consolidated bundle paid row FIRST (never lose data), then delete covered unpaid rows.
    const locators = covered
      .map((e) => this.locatorOf(e, cfg))
      .filter((l): l is SheetRowLocator => l !== null);
    let sheetSyncedAt: string | null = null;
    let sheetWarning: string | undefined;
    const bundleTitle =
      input.sheet_title?.trim() ||
      `${customer.full_name} – כרטיסיית ${totalCount} שיעורי פיתוח קול`;

    if (this.incomeSheet.enabled) {
      try {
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
      } catch (err) {
        throw new ApiError(
          `כתיבת כרטיסייה לאקסל ההכנסות נכשלה (הקרדיטים והשיעורים לא שונו – ניתן לנסות שוב): ${
            err instanceof Error ? err.message : String(err)
          }`,
          502,
        );
      }
      if (locators.length > 0) {
        try {
          await this.incomeSheet.deleteMatchingRows(locators);
        } catch (err) {
          sheetWarning = await this.recordSheetWarning(
            customerId,
            "הסרת שורות 'טרם' הישנות לאחר רישום כרטיסייה (שורת הכרטיסייה נוספה בהצלחה)",
            err,
          );
        }
      }
    }

    const resolved = await this.store.withTransaction(async (conn) => {
      const locked = await this.store.getSumitReceiptForUpdate(docId, conn);
      if (!locked) throw new ApiError("הקבלה לא נמצאה", 404);
      if (locked.status !== "pending_review") {
        throw new ApiError("הקבלה כבר טופלה בעבר – לא ניתן לבצע שוב כדי למנוע כפילות", 409);
      }
      for (const ev of covered) {
        await this.store.markPerformancePayment(
          ev.id,
          {
            payment_status: "paid",
            payment_source: "bundle",
            paid_at: receipt.doc_date,
            sumit_doc_id: receipt.doc_id,
            sumit_doc_number: receipt.doc_number,
            sheet_consolidated_by_doc_id: receipt.doc_id,
          },
          conn,
        );
      }
      if (remainingCredits > 0) {
        await this.store.adjustCustomerPrepaidCredits(customerId, remainingCredits, conn);
      }
      return this.store.updateSumitReceiptResolution(
        docId,
        {
          status: "approved",
          matched_customer_id: customerId,
          matched_performance_ids: covered.map((e) => e.id),
          resolution_note:
            input.note?.trim() ||
            `כרטיסייה (${totalCount} שיעורים): ${covered.length} סומנו כשולמו, ${remainingCredits} יתרת שיעורים מראש`,
          sheet_synced_at: sheetSyncedAt,
        },
        conn,
      );
    });
    return sheetWarning ? { ...resolved, sheet_warning: sheetWarning } : resolved;
  }

  /** Pulls cached receipts from budget-tracking over the internal Docker network (0 Sumit API calls). */
  async pullCachedSumitReceipts(triggerPoll = false): Promise<{
    polled: boolean;
    ingested: number;
    skipped: number;
    auto_matched: number;
    pending_review: number;
    refunds: number;
    errors: number;
  }> {
    if (!this.sumitSync.budgetInternalUrl) {
      throw new ApiError("סנכרון Sumit מול אפליקציית התקציב לא מוגדר (BUDGET_INTERNAL_URL)", 503);
    }
    const headers: Record<string, string> = {};
    if (this.sumitSync.internalSecret) {
      headers["X-Internal-Secret"] = this.sumitSync.internalSecret;
    }

    if (triggerPoll) {
      let pollResp: Response;
      try {
        pollResp = await fetch(`${this.sumitSync.budgetInternalUrl}/api/internal/sumit/poll`, {
          method: "POST",
          headers,
          signal: AbortSignal.timeout(45_000),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new ApiError(
          `לא ניתן להתחבר לשירות Sumit באפליקציית התקציב (${this.sumitSync.budgetInternalUrl}): ${msg}`,
          502,
        );
      }
      if (!pollResp.ok) {
        const detail = extractRemoteErrorMessage(await pollResp.text().catch(() => ""));
        if (pollResp.status === 401) {
          throw new ApiError(
            "אימות מול אפליקציית התקציב נכשל (HTTP 401) – יש לוודא ש-INTERNAL_SUMIT_SECRET זהה בשתי האפליקציות",
            502,
          );
        }
        if (pollResp.status === 400 && /not configured/i.test(detail)) {
          throw new ApiError(
            "חיבור Sumit אינו מוגדר באפליקציית התקציב (חסרים SUMIT_API_KEY / SUMIT_COMPANY_ID)",
            502,
          );
        }
        throw new ApiError(
          `רענון מ-Sumit נכשל (HTTP ${pollResp.status})${detail ? `: ${detail}` : ""}`,
          502,
        );
      }
    }

    // Fetch full recent cache (up to 200 receipts, ~30KB) without since_id so out-of-order
    // or previously-held receipts are never missed; ingestSumitReceipts deduplicates by doc_id.
    const url = `${this.sumitSync.budgetInternalUrl}/api/internal/sumit/receipts?limit=200`;
    let resp: Response;
    try {
      resp = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new ApiError(
        `לא ניתן למשוך קבלות מאפליקציית התקציב (${this.sumitSync.budgetInternalUrl}): ${msg}`,
        502,
      );
    }
    if (!resp.ok) {
      const detail = extractRemoteErrorMessage(await resp.text().catch(() => ""));
      if (resp.status === 401) {
        throw new ApiError(
          "אימות מול אפליקציית התקציב נכשל (HTTP 401) – יש לוודא ש-INTERNAL_SUMIT_SECRET זהה בשתי האפליקציות",
          502,
        );
      }
      throw new ApiError(
        `משיכת קבלות מאפליקציית התקציב נכשלה (HTTP ${resp.status})${detail ? `: ${detail}` : ""}`,
        502,
      );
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
    const contact = resolveCustomerContact(customer);
    if (!contact.phone) {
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
    const contact = resolveCustomerContact(customer);
    if (!contact.phone) {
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
      customer_name: contact.name,
      phone: contact.phone,
      phone_digits: normalizePhoneForWa(contact.phone),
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
    const contact = resolveCustomerContact(customer);
    if (!contact.email) {
      throw new ApiError("ללקוח הזה אין כתובת מייל – הוסף אותה בעריכה");
    }
    const { subject, body } = offerEmail(customer, cfg);
    const product_titles = customer.products
      .map((k) => cfg.products[k]?.title)
      .filter((t): t is string => Boolean(t));
    return {
      customer_id: customer.id,
      customer_name: contact.name,
      to: contact.email,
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
    const contact = resolveCustomerContact(customer);
    if (!contact.email) {
      throw new ApiError("ללקוח הזה אין כתובת מייל – הוסף אותה בעריכה");
    }
    const rendered = offerEmail(customer, cfg);
    const subject = overrides?.subject?.trim() || rendered.subject;
    const body = overrides?.body?.trim() || rendered.body;
    let mode: "sent" | "simulated";
    try {
      mode = await sendMail(this.smtp, cfg.settings.sender_name, contact.email, subject, body);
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
      payment_links_by_duration: {},
    });
  }

  async upsertProduct(rawKey: string, input: Omit<ProductConfig, "key">): Promise<ProductConfig> {
    const key = rawKey.trim();
    if (!KEY_RE.test(key)) {
      throw new ApiError("מזהה מוצר חייב להכיל אותיות אנגליות קטנות, ספרות, מקף או קו תחתון בלבד");
    }
    const prevTitle = this.googleCalendar.enabled
      ? (await this.store.loadRuntimeConfig()).products[key]?.title
      : undefined;
    const saved = await this.store.upsertProduct({ key, ...input });
    if (this.googleCalendar.enabled && prevTitle && prevTitle !== saved.title) {
      const marked = await this.store.markProductPerformancesCalendarStale(key);
      if (marked > 0) {
        void this.syncDueEventsToGoogleCalendar(true).catch((err) => {
          console.warn(
            "[calendar] background sync after product rename failed:",
            err instanceof Error ? err.message : err,
          );
        });
      }
    }
    return saved;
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
