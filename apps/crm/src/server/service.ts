import crypto from "node:crypto";
import { resolveCustomerContact } from "../shared/contact.js";
import {
  filterAndSortCustomers,
  type NextContactFilter,
  type SortDir,
  type SortKey,
} from "../shared/filters.js";
import {
  getRemainingBalanceIls,
  isOpenForPayment,
  isOpenPaymentStatus,
  roundIls,
} from "../shared/paymentBalance.js";
import { sortInstallmentsByDate } from "../shared/paymentTerms.js";
import {
  assessPendingReceiptForLesson,
  findPendingReceiptsForCustomer,
  formatReceiptNumberLabel,
  isManualReceipt,
  isPaymentRequestDoc,
  receiptToPaymentSource,
} from "../shared/pendingReceipts.js";
import type {
  AppConfigProductSummary,
  AppStateResponse,
  BusinessSettings,
  CalendarLessonImportRecord,
  CalendarLessonImportStatus,
  CalendarLessonMissingField,
  Customer,
  CustomerActivity,
  CustomerTimelineItem,
  CustomerTimelineResponse,
  EmailPreviewResponse,
  GoogleCalendarSyncResult,
  ManualPaymentMethod,
  ManualReceiptSuggestionResponse,
  MessageLogEntry,
  NotificationItem,
  NotificationKind,
  PaymentInstallment,
  PaymentLinkPreviewResponse,
  PaymentReminderItem,
  PaymentSource,
  PaymentStatus,
  PaymentTerms,
  Performance,
  ProductConfig,
  ProductKind,
  RecurrenceIntervalWeeks,
  RecurringLessonSeries,
  RuntimeConfig,
  SettingsResponse,
  StatusConfig,
  SumitAiAction,
  SumitAiSuggestion,
  SumitCustomerLinkStatus,
  SumitCustomerSummary,
  SumitCustomersResponse,
  SumitDocumentIssueRequest,
  SumitDocumentIssueResponse,
  SumitDocumentPreviewRequest,
  SumitDocumentPreviewResponse,
  SumitProductsResponse,
  SumitReceiptRecord,
  SumitReceiptStatus,
  WhatsappPreviewResponse,
} from "../shared/types.js";
import {
  SUMIT_DOC_TYPE_INVOICE_RECEIPT,
  SUMIT_DOC_TYPE_PAYMENT_REQUEST,
} from "../shared/types.js";
import {
  evaluateCalendarLessonExtraction,
  MISSING_FIELD_LABELS_HE,
  NoopCalendarLessonExtractor,
  type CalendarLessonExtractor,
} from "./calendarLessonAgent.js";
import type { SmtpConfig, SumitSyncConfig } from "./config.js";
import {
  ApiError,
  inferEventKind,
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
  buildInstallmentSheetTitle,
  buildSheetRowDescriptor,
  NoopIncomeSheetClient,
  type IncomeSheetClient,
  type SheetPaidRowUpdateInput,
  type SheetRowLocator,
} from "./incomeSheet.js";
import { normalizePhoneForWa, offerEmail, sendMail, whatsappMessage } from "./mailer.js";
import {
  buildPaymentLinkPreview,
  computePendingPaymentReminders,
  defaultPaymentSender,
  resolveEventTitle,
  type PaymentMessageSender,
} from "./messaging.js";
import { KEY_RE } from "./schemas.js";
import {
  findDeterministicMatch,
  findDeterministicReceiptSuggestion,
  NoopReceiptAiCorrelator,
  runReceiptAiCorrelator,
  selectHighConfidenceAiAutoMatch,
  type IncomingSumitReceipt,
  type ReceiptAiCorrelator,
} from "./sumitCorrelator.js";
import {
  buildBillingCustomer,
  buildDefaultDocumentDescription,
  buildDocumentLines,
  buildSumitCreatePayload,
  buildSumitDocumentWhatsappMessage,
  computeSumitPreviewToken,
  findSumitCustomerMatches,
  formatIls,
  formatIsoDateShort,
  inferOriginalPaymentRequest,
  mapSumitPaymentMethodToManual,
  resolveSumitItemName,
  roundShekels,
  type SumitCustomerCreateMode,
} from "./sumitDocumentBuilder.js";
import {
  addDaysIso,
  daysBetweenIso,
  extractSheetYear,
  formatHebrewDate,
  formatSheetDate,
  isoWeekday,
  nowIso,
  shiftIsoDate,
  todayIso,
} from "./time.js";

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
  | "autoCompletePastPerformances"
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
  | "markInstallmentPayment"
  | "clearInstallmentsForSumitDoc"
  | "markPerformancePaymentRequest"
  | "recordPerformanceReceiptPayment"
  | "deletePerformanceReceiptPayment"
  | "deleteAllPerformanceReceiptPayments"
  | "listPerformanceReceiptPayments"
  | "markPerformancePaymentLinkSent"
  | "markPerformanceReminderSent"
  | "dismissPerformanceReminder"
  | "snoozePerformanceReminder"
  | "updatePerformanceSheetSync"
  | "updateInstallmentSheetSync"
  | "listEventsDueForSheetSync"
  | "updatePerformanceGoogleSync"
  | "markCustomerPerformancesCalendarStale"
  | "markProductPerformancesCalendarStale"
  | "listEventsDueForGoogleCalendarSync"
  | "findPerformanceByGoogleEventId"
  | "resetPerformanceBeforePaymentReminder"
  | "getGoogleCalendarSyncToken"
  | "saveGoogleCalendarSyncToken"
  | "getGoogleCalendarWatchChannel"
  | "saveGoogleCalendarWatchChannel"
  | "getCalendarLessonImport"
  | "getCalendarLessonImportByGoogleEventId"
  | "listCalendarLessonImports"
  | "listPendingCalendarLessonImports"
  | "upsertCalendarLessonImport"
  | "updateCalendarLessonImportResolution"
  | "getSumitReceipt"
  | "getSumitReceiptForUpdate"
  | "listSumitReceipts"
  | "listPendingSumitReceipts"
  | "getMaxSumitDocId"
  | "listPerformancesBySumitDocId"
  | "listPerformancesByPaymentRequestDocId"
  | "insertSumitReceipt"
  | "insertManualReceipt"
  | "deleteManualReceipt"
  | "updateSumitReceiptResolution"
  | "updateSumitReceiptSheetSync"
  | "resetSumitReceiptToPending"
  | "logMessage"
  | "getMessageLog"
  | "notify"
  | "notifyWithId"
  | "notifyOnceIfUnread"
  | "markNotificationRead"
> &
  Partial<Pick<CrmStore, "setCustomerSumitId">>;

const CONTACT_ACTIVITY_KINDS = new Set(["call", "meeting", "quote"]);
const REPEATING_SHEET_ROLLING_DAYS = 7;
const SERIES_CALENDAR_CONCURRENCY = 4;

/** Runs an async worker over `items` with at most `concurrency` in-flight promises. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const workers = Array.from({ length: limit }, async () => {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await fn(items[current]!, current);
    }
  });
  await Promise.all(workers);
  return results;
}
const SHEET_SWEEP_BACKOFF_MS = 5 * 60_000;
const CALENDAR_SWEEP_BACKOFF_MS = 5 * 60_000;
const MAX_NEW_CALENDAR_EVENTS_PER_PULL = 15;
const CALENDAR_WATCH_TTL_MS = 7 * 24 * 60 * 60_000;
const CALENDAR_WATCH_RENEW_BEFORE_MS = 24 * 60 * 60_000;
const CALENDAR_WATCH_BACKOFF_MS = 15 * 60_000;
export const CALENDAR_SAFETY_PULL_INTERVAL_MS = 60 * 60_000;
const CALENDAR_WEBHOOK_DEBOUNCE_MS = 1_500;

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface GoogleCalendarWebhookHeaders {
  channelId: string;
  channelToken: string;
  resourceId: string;
  resourceState: string;
  messageNumber: string;
}

export interface GoogleCalendarWebhookOutcome {
  status: 204 | 401 | 404;
  action: "disabled" | "rejected" | "sync" | "scheduled" | "ignored";
}

/**
 * Structured payload emitted whenever the CRM requires user attention (e.g. incomplete calendar
 * lesson import). Designed as a clean integration seam for future Web Push notifications.
 */
export interface ActionRequiredNotificationEvent {
  notificationId: number;
  kind: NotificationKind;
  title: string;
  body: string;
  customerId: number | null;
  actionUrl: string;
  tag: string;
  dedupeKey?: string;
  missingFields?: CalendarLessonMissingField[];
}

export type ActionRequiredNotificationSink = (
  event: ActionRequiredNotificationEvent,
) => void | Promise<void>;

export interface ApproveCalendarLessonImportData {
  customer_id: number;
  product_key?: string | null;
  event_date: string;
  event_time: string;
  duration_minutes?: number;
  location?: string;
  price_ils?: number | null;
  notes?: string;
  activate_customer?: boolean;
  payment_reminder_before_enabled?: boolean;
  payment_reminder_after_enabled?: boolean;
  payment_terms?: PaymentTerms;
  create_recurring_weekly?: boolean;
  recurrence_interval_weeks?: RecurrenceIntervalWeeks;
  series_end_date?: string | null;
}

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
  calendarLessonExtractor?: CalendarLessonExtractor;
  notificationSink?: ActionRequiredNotificationSink;
  pushEnabled?: boolean;
  sumitSync?: SumitSyncConfig;
  paymentSender?: PaymentMessageSender;
  nowMs?: () => number;
  calendarSafetyPullIntervalMs?: number;
  calendarWebhookDebounceMs?: number;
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
  readonly calendarLessonExtractor: CalendarLessonExtractor;
  readonly sumitSync: SumitSyncConfig;
  readonly paymentSender: PaymentMessageSender;
  private readonly notificationSink: ActionRequiredNotificationSink | null;
  private readonly pushEnabled: boolean;
  private readonly nowMs: () => number;
  private readonly calendarSafetyPullIntervalMs: number;
  private readonly calendarWebhookDebounceMs: number;
  private readonly sheetSyncInFlight = new Set<number>();
  private readonly pendingSeriesSyncTasks = new Set<Promise<void>>();

  private enqueueSeriesBackgroundSync(label: string, task: () => Promise<void>): void {
    const startedAt = Date.now();
    console.log(`[series-sync] Starting background sync: ${label}`);
    let promise: Promise<void>;
    promise = task()
      .then(() => {
        console.log(`[series-sync] Completed background sync: ${label} (${Date.now() - startedAt}ms)`);
      })
      .catch((err) => {
        console.error(
          `[series-sync] Background sync failed: ${label} (${Date.now() - startedAt}ms)`,
          err instanceof Error ? err.message : String(err),
        );
      })
      .finally(() => {
        this.pendingSeriesSyncTasks.delete(promise);
      });
    this.pendingSeriesSyncTasks.add(promise);
  }

  /** Waits for any in-flight background recurring-series sync tasks (useful for tests/shutdown). */
  async awaitPendingSeriesSync(): Promise<void> {
    while (this.pendingSeriesSyncTasks.size > 0) {
      await Promise.all([...this.pendingSeriesSyncTasks]);
    }
  }
  private readonly calendarSyncInFlight = new Set<number>();
  private readonly resolvingReceiptIds = new Set<number>();
  private readonly issuingSumitCustomerIds = new Set<number>();
  private readonly resolvingCalendarImportIds = new Set<number>();
  private sumitIngestQueue: Promise<unknown> = Promise.resolve();
  private sheetSweepBackoffUntilMs = 0;
  private calendarSweepBackoffUntilMs = 0;
  private calendarWatchBackoffUntilMs = 0;
  private lastCalendarPullAtMs = 0;
  private pendingWatchChannel: { channelId: string; token: string } | null = null;
  private calendarWatchInFlight: Promise<boolean> | null = null;
  private calendarWebhookTimer: NodeJS.Timeout | null = null;
  private calendarWebhookRepullRequested = false;
  private shuttingDown = false;
  private calendarBulkSyncInFlight: Promise<GoogleCalendarSyncResult> | null = null;
  private calendarPullInFlight: Promise<{
    pulledUpdated: number;
    pulledCanceled: number;
    pulledBlocked: number;
    pulledCreated: number;
    pulledPendingReview: number;
    warning?: string;
  }> | null = null;

  constructor({
    store,
    smtp,
    scheduler,
    incomeSheet,
    googleCalendar,
    aiCorrelator,
    calendarLessonExtractor,
    notificationSink,
    pushEnabled,
    sumitSync,
    paymentSender,
    nowMs,
    calendarSafetyPullIntervalMs,
    calendarWebhookDebounceMs,
  }: CrmServiceDeps) {
    this.store = store;
    this.smtp = smtp;
    this.scheduler = scheduler;
    this.incomeSheet = incomeSheet ?? new NoopIncomeSheetClient();
    this.googleCalendar = googleCalendar ?? new NoopGoogleCalendarClient();
    this.aiCorrelator = aiCorrelator ?? new NoopReceiptAiCorrelator();
    this.calendarLessonExtractor = calendarLessonExtractor ?? new NoopCalendarLessonExtractor();
    this.notificationSink = notificationSink ?? null;
    this.pushEnabled = Boolean(pushEnabled);
    this.sumitSync = sumitSync ?? { budgetInternalUrl: "", internalSecret: "" };
    this.paymentSender = paymentSender ?? defaultPaymentSender;
    this.nowMs = nowMs ?? (() => Date.now());
    this.calendarSafetyPullIntervalMs =
      calendarSafetyPullIntervalMs ?? CALENDAR_SAFETY_PULL_INTERVAL_MS;
    this.calendarWebhookDebounceMs = calendarWebhookDebounceMs ?? CALENDAR_WEBHOOK_DEBOUNCE_MS;
  }

  close(): void {
    this.shuttingDown = true;
    if (this.calendarWebhookTimer) {
      clearTimeout(this.calendarWebhookTimer);
      this.calendarWebhookTimer = null;
    }
    this.calendarWebhookRepullRequested = false;
  }

  private async dispatchNotificationSink(event: ActionRequiredNotificationEvent): Promise<void> {
    if (!this.notificationSink) return;
    try {
      await this.notificationSink(event);
    } catch (err) {
      console.warn(
        "[crm] notificationSink failed:",
        err instanceof Error ? err.message : err,
      );
    }
  }

  async getState(): Promise<AppStateResponse> {
    await this.store.ensureSeriesHorizon();
    await this.store.autoCompletePastPerformances();
    const [
      cfg,
      customers,
      performances,
      recurringSeries,
      pendingSumitReceipts,
      pendingCalendarLessons,
      notifications,
    ] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.listCustomers(),
      this.store.listPerformances(),
      this.store.listRecurringSeries(),
      this.store.listPendingSumitReceipts(),
      this.store.listPendingCalendarLessonImports(),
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
          payment_links_by_duration: p.payment_links_by_duration ?? {},
          ...(p.supports_recurrence !== undefined ? { supports_recurrence: p.supports_recurrence } : {}),
          ...(p.uses_prepaid_credits !== undefined ? { uses_prepaid_credits: p.uses_prepaid_credits } : {}),
          ...(p.default_payment_terms !== undefined ? { default_payment_terms: p.default_payment_terms } : {}),
          ...(p.default_reminder_before !== undefined ? { default_reminder_before: p.default_reminder_before } : {}),
          ...(p.default_reminder_after !== undefined ? { default_reminder_after: p.default_reminder_after } : {}),
          ...(p.track_missing_next_event !== undefined ? { track_missing_next_event: p.track_missing_next_event } : {}),
          ...(p.sumit_item_name ? { sumit_item_name: p.sumit_item_name } : {}),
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
      pending_calendar_lessons: pendingCalendarLessons,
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
        gemini_configured: this.calendarLessonExtractor.enabled,
        push_enabled: this.pushEnabled,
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
        unpaidLocators = perfs.flatMap((p) => this.unpaidLocatorsOf(p, cfg));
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
    await this.store.autoCompletePastPerformances();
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
    await this.dispatchNotificationSink({
      notificationId: 0,
      kind: "error",
      title: "שגיאה בסנכרון אקסל ההכנסות",
      body: warning,
      customerId,
      actionUrl: customerId ? `/?customer=${customerId}` : "/?section=performances",
      tag: "crm-sheet-error",
    });
    return warning;
  }

  private isInstallmentEvent(p: Performance): boolean {
    return p.payment_terms === "installments" && (p.payment_installments?.length ?? 0) > 0;
  }

  private installmentUnpaidTab(p: Performance, inst: PaymentInstallment): string {
    return (
      extractSheetYear(inst.due_date) ||
      extractSheetYear(p.event_date) ||
      todayIso(this.store.tz).slice(0, 4)
    );
  }

  private installmentLocatorOf(
    p: Performance,
    inst: PaymentInstallment,
    index: number,
    total: number,
    cfg: RuntimeConfig,
  ): SheetRowLocator | null {
    if (!inst.sheet_synced_at) return null;
    const desc = buildSheetRowDescriptor(p, cfg);
    const tab =
      inst.sheet_row_tab ||
      extractSheetYear(inst.paid_at) ||
      extractSheetYear(inst.due_date) ||
      desc.year ||
      todayIso(this.store.tz).slice(0, 4);
    return {
      tab,
      customer: inst.sheet_row_customer || desc.customer,
      date: inst.sheet_row_date || desc.date,
      title: inst.sheet_row_title || buildInstallmentSheetTitle(desc.title, inst, index, total),
      strictTitle: true,
    };
  }

  private unpaidLocatorsOf(p: Performance, cfg: RuntimeConfig): SheetRowLocator[] {
    if (this.isInstallmentEvent(p)) {
      const insts = p.payment_installments ?? [];
      const out: SheetRowLocator[] = [];
      for (let i = 0; i < insts.length; i += 1) {
        const inst = insts[i]!;
        if (inst.payment_status !== "unpaid") continue;
        const loc = this.installmentLocatorOf(p, inst, i, insts.length, cfg);
        if (loc) out.push(loc);
      }
      return out;
    }
    if (!isOpenPaymentStatus(p.payment_status)) return [];
    const loc = this.locatorOf(p, cfg);
    return loc ? [loc] : [];
  }

  private isEventEligibleForRollingSheetSync(p: Performance): boolean {
    if (p.status === "canceled" || !isOpenPaymentStatus(p.payment_status)) return false;
    if (p.sheet_consolidated_by_doc_id) return false;
    if (!p.series_id) return true;
    const rollingEnd = shiftIsoDate(todayIso(this.store.tz), REPEATING_SHEET_ROLLING_DAYS);
    return p.event_date <= rollingEnd;
  }

  private locatorOf(p: Performance, cfg: RuntimeConfig): SheetRowLocator | null {
    if (!p.sheet_synced_at) return null;
    if (this.isInstallmentEvent(p) && !p.sheet_row_title && !p.sheet_row_tab) return null;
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
    const hasUnsyncedInstallments =
      this.isInstallmentEvent(p) &&
      (p.payment_installments ?? []).some(
        (inst) => inst.payment_status === "unpaid" && !inst.sheet_synced_at,
      );
    if ((p.sheet_synced_at && !hasUnsyncedInstallments) || p.sheet_consolidated_by_doc_id) {
      return undefined;
    }
    if (this.sheetSyncInFlight.has(p.id)) return undefined;

    this.sheetSyncInFlight.add(p.id);
    try {
      // Re-check fresh DB state in case another concurrent path already synced/canceled/paid this event.
      const fresh = await this.store.getPerformance(p.id);
      if (!this.isEventEligibleForRollingSheetSync(fresh)) return undefined;

      const desc = buildSheetRowDescriptor(fresh, cfg);
      if (this.isInstallmentEvent(fresh)) {
        const insts = fresh.payment_installments ?? [];
        const unsynced = insts.some(
          (inst) => inst.payment_status === "unpaid" && !inst.sheet_synced_at,
        );
        if (!unsynced && fresh.sheet_synced_at) return undefined;

        for (let i = 0; i < insts.length; i += 1) {
          const inst = insts[i]!;
          if (inst.payment_status !== "unpaid" || inst.sheet_synced_at) continue;
          const tab = this.installmentUnpaidTab(fresh, inst);
          const title = buildInstallmentSheetTitle(desc.title, inst, i, insts.length);
          await this.incomeSheet.appendUnpaidRow({
            tab,
            customer: desc.customer,
            grossAmount: inst.amount_ils,
            netAmount: inst.amount_ils,
            title,
            eventDate: desc.date,
          });
          await this.store.updateInstallmentSheetSync(inst.id, {
            sheet_synced_at: nowIso(this.store.tz),
            sheet_row_tab: tab,
            sheet_row_customer: desc.customer,
            sheet_row_date: desc.date,
            sheet_row_title: title,
          });
        }
        await this.store.updatePerformanceSheetSync(fresh.id, {
          sheet_synced_at: nowIso(this.store.tz),
          sheet_row_tab: null,
          sheet_row_customer: null,
          sheet_row_date: null,
          sheet_row_title: null,
        });
        this.sheetSweepBackoffUntilMs = 0;
        return undefined;
      }

      if (fresh.sheet_synced_at) return undefined;
      const tab = desc.year || this.resolveYearTab(fresh.event_date);
      const remainingAmount = getRemainingBalanceIls(fresh);
      await this.incomeSheet.appendUnpaidRow({
        tab,
        customer: desc.customer,
        grossAmount: remainingAmount,
        netAmount: remainingAmount,
        title: desc.title,
        eventDate: desc.date,
        ...(fresh.payment_request_doc_id ? { preservedColF: "כן" } : {}),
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

  private buildFallbackSheetLocators(
    prev: Performance,
    prevDesc: { customer: string; date: string; year: string | null; title: string },
    primary: SheetRowLocator,
    allowTabFallback: boolean,
  ): SheetRowLocator[] {
    const seen = new Set<string>([
      `${primary.tab}\0${primary.customer}\0${primary.date}\0${primary.title ?? ""}`,
    ]);
    const out: SheetRowLocator[] = [];
    const pushIfNew = (loc: SheetRowLocator): void => {
      if (!loc.tab || !loc.customer || !loc.date) return;
      const key = `${loc.tab}\0${loc.customer}\0${loc.date}\0${loc.title ?? ""}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(loc);
    };

    if (prevDesc.date !== primary.date) {
      pushIfNew({
        tab: primary.tab,
        customer: primary.customer,
        date: prevDesc.date,
        title: primary.title || prevDesc.title,
      });
      if (allowTabFallback && prevDesc.year && prevDesc.year !== primary.tab) {
        pushIfNew({
          tab: prevDesc.year,
          customer: primary.customer,
          date: prevDesc.date,
          title: primary.title || prevDesc.title,
        });
      }
    }
    if (prevDesc.customer !== primary.customer) {
      pushIfNew({ ...primary, customer: prevDesc.customer });
    }
    const studentName = prev.customer_name.trim();
    if (studentName && studentName !== primary.customer && studentName !== prevDesc.customer) {
      pushIfNew({ ...primary, customer: studentName });
    }
    return out;
  }

  private async syncLinkedSingleReceiptSheetLocator(
    docId: number,
    performanceId: number,
    sync: {
      sheet_row_tab: string;
      sheet_row_customer: string;
      sheet_row_date: string;
      sheet_row_title: string;
    },
  ): Promise<void> {
    try {
      const receipt = await this.store.getSumitReceipt(docId);
      if (!receipt) return;
      if (
        receipt.resolution_action !== "match_events" ||
        receipt.matched_performance_ids.length !== 1 ||
        receipt.matched_performance_ids[0] !== performanceId
      ) {
        return;
      }
      await this.store.updateSumitReceiptSheetSync(docId, {
        sheet_row_tab: sync.sheet_row_tab,
        sheet_row_customer: sync.sheet_row_customer,
        sheet_row_date: sync.sheet_row_date,
        sheet_row_title: sync.sheet_row_title,
      });
    } catch (err) {
      console.warn(
        `[sheets] failed to update linked receipt sheet locator doc_id=${docId} perf=${performanceId}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  private async syncEditedEventToSheet(
    prev: Performance,
    next: Performance,
    cfg: RuntimeConfig,
  ): Promise<string | undefined> {
    if (!this.incomeSheet.enabled) return undefined;
    const prevIsInstallments = this.isInstallmentEvent(prev);
    const nextIsInstallments = this.isInstallmentEvent(next);
    const locator = this.locatorOf(prev, cfg);

    // If an event was canceled, delete its unpaid "טרם" row(s) from the Sheet (never delete paid rows).
    if (next.status === "canceled") {
      if (prevIsInstallments) {
        const unpaidLocators = this.unpaidLocatorsOf(prev, cfg);
        try {
          if (unpaidLocators.length > 0) {
            await this.incomeSheet.deleteMatchingRows(unpaidLocators);
          }
          for (const inst of next.payment_installments ?? []) {
            if (inst.payment_status === "unpaid" && inst.sheet_synced_at) {
              await this.store.updateInstallmentSheetSync(inst.id, {
                sheet_synced_at: null,
                sheet_row_tab: null,
                sheet_row_customer: null,
                sheet_row_date: null,
                sheet_row_title: null,
              });
            }
          }
          const hasAnyPaid = (next.payment_installments ?? []).some(
            (i) => i.payment_status === "paid",
          );
          if (!hasAnyPaid) {
            await this.store.updatePerformanceSheetSync(next.id, {
              sheet_synced_at: null,
              sheet_row_tab: null,
              sheet_row_customer: null,
              sheet_row_date: null,
              sheet_row_title: null,
            });
          }
        } catch (err) {
          return this.recordSheetWarning(next.customer_id, `הסרת אירוע מבוטל של ${next.customer_name}`, err);
        }
        return undefined;
      }
      if (locator && isOpenPaymentStatus(prev.payment_status)) {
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

    const prevPaymentStatus = prev.payment_status ?? "unpaid";
    const nextPaymentStatus = next.payment_status ?? "unpaid";

    // SPLIT: single unpaid event -> multiple installments (1 row -> N rows).
    if (!prevIsInstallments && nextIsInstallments) {
      if (prevPaymentStatus === "unpaid" && !next.sheet_consolidated_by_doc_id) {
        const prevDesc = buildSheetRowDescriptor(prev, cfg);
        const desc = buildSheetRowDescriptor(next, cfg);
        const nextInsts = next.payment_installments ?? [];
        try {
          for (let i = 0; i < nextInsts.length; i += 1) {
            const inst = nextInsts[i]!;
            if (inst.payment_status !== "unpaid") continue;
            const targetTab = this.installmentUnpaidTab(next, inst);
            const title = buildInstallmentSheetTitle(desc.title, inst, i, nextInsts.length);
            const rowInput = {
              tab: targetTab,
              customer: desc.customer,
              grossAmount: inst.amount_ils,
              netAmount: inst.amount_ils,
              title,
              eventDate: desc.date,
            };
            let reusedExisting = false;
            if (i === 0 && locator) {
              reusedExisting = await this.incomeSheet.updateUnpaidRow(locator, rowInput);
              if (!reusedExisting) {
                for (const alt of this.buildFallbackSheetLocators(prev, prevDesc, locator, true)) {
                  reusedExisting = await this.incomeSheet.updateUnpaidRow(alt, rowInput);
                  if (reusedExisting) break;
                }
              }
            }
            if (!reusedExisting) {
              await this.incomeSheet.appendUnpaidRow(rowInput);
            }
            await this.store.updateInstallmentSheetSync(inst.id, {
              sheet_synced_at: nowIso(this.store.tz),
              sheet_row_tab: targetTab,
              sheet_row_customer: desc.customer,
              sheet_row_date: desc.date,
              sheet_row_title: title,
            });
          }
          await this.store.updatePerformanceSheetSync(next.id, {
            sheet_synced_at: nowIso(this.store.tz),
            sheet_row_tab: null,
            sheet_row_customer: null,
            sheet_row_date: null,
            sheet_row_title: null,
          });
        } catch (err) {
          return this.recordSheetWarning(next.customer_id, `פיצול שורות תשלום של ${next.customer_name}`, err);
        }
      }
      return undefined;
    }

    // MERGE: split unpaid installments -> single payment term (N rows -> 1 row).
    if (prevIsInstallments && !nextIsInstallments) {
      if (nextPaymentStatus === "unpaid" && !next.sheet_consolidated_by_doc_id) {
        const prevUnpaidLocators = this.unpaidLocatorsOf(prev, cfg);
        const desc = buildSheetRowDescriptor(next, cfg);
        const targetTab = desc.year || this.resolveYearTab(next.event_date);
        const mergedRowInput = {
          tab: targetTab,
          customer: desc.customer,
          grossAmount: desc.amount,
          netAmount: desc.amount,
          title: desc.title,
          eventDate: desc.date,
        };
        try {
          let mergedIntoFirst = false;
          if (prevUnpaidLocators.length > 0) {
            mergedIntoFirst = await this.incomeSheet.updateUnpaidRow(
              prevUnpaidLocators[0]!,
              mergedRowInput,
            );
          }
          if (!mergedIntoFirst) {
            await this.incomeSheet.appendUnpaidRow(mergedRowInput);
          }
          const extraLocators = mergedIntoFirst
            ? prevUnpaidLocators.slice(1)
            : prevUnpaidLocators;
          if (extraLocators.length > 0) {
            await this.incomeSheet.deleteMatchingRows(extraLocators);
          }
          await this.store.updatePerformanceSheetSync(next.id, {
            sheet_synced_at: nowIso(this.store.tz),
            sheet_row_tab: targetTab,
            sheet_row_customer: desc.customer,
            sheet_row_date: desc.date,
            sheet_row_title: desc.title,
          });
        } catch (err) {
          return this.recordSheetWarning(next.customer_id, `איחוד שורות תשלום של ${next.customer_name}`, err);
        }
      }
      return undefined;
    }

    // EDIT STAYING INSTALLMENTS: diff by installment id (delete removed, update kept, append added).
    if (prevIsInstallments && nextIsInstallments) {
      const prevInsts = prev.payment_installments ?? [];
      const nextInsts = next.payment_installments ?? [];
      const prevById = new Map<number, { inst: PaymentInstallment; index: number }>();
      prevInsts.forEach((inst, index) => prevById.set(inst.id, { inst, index }));
      const nextIds = new Set(nextInsts.map((i) => i.id));
      const desc = buildSheetRowDescriptor(next, cfg);

      try {
        // 1. Delete rows for removed unpaid installments.
        const removedLocators: SheetRowLocator[] = [];
        for (let i = 0; i < prevInsts.length; i += 1) {
          const prevInst = prevInsts[i]!;
          if (!nextIds.has(prevInst.id) && prevInst.payment_status === "unpaid") {
            const loc = this.installmentLocatorOf(prev, prevInst, i, prevInsts.length, cfg);
            if (loc) removedLocators.push(loc);
          }
        }
        if (removedLocators.length > 0) {
          await this.incomeSheet.deleteMatchingRows(removedLocators);
        }

        // 2. Plan updates for kept installments, avoiding title collisions if order swapped.
        interface KeptPlan {
          prevInst: PaymentInstallment;
          prevLocator: SheetRowLocator | null;
          nextInst: PaymentInstallment;
          targetTab: string;
          nextTitle: string;
          changed: boolean;
        }
        const keptPlans: KeptPlan[] = [];
        for (let i = 0; i < nextInsts.length; i += 1) {
          const nextInst = nextInsts[i]!;
          const prevEntry = prevById.get(nextInst.id);
          if (!prevEntry) continue;
          const prevInst = prevEntry.inst;
          const prevLocator = this.installmentLocatorOf(
            prev,
            prevInst,
            prevEntry.index,
            prevInsts.length,
            cfg,
          );
          const nextTitle = buildInstallmentSheetTitle(desc.title, nextInst, i, nextInsts.length);
          if (nextInst.payment_status === "unpaid") {
            const targetTab = this.installmentUnpaidTab(next, nextInst);
            const changed =
              !prevLocator ||
              targetTab !== prevLocator.tab ||
              desc.customer !== prevLocator.customer ||
              desc.date !== prevLocator.date ||
              nextTitle !== prevLocator.title ||
              nextInst.amount_ils !== prevInst.amount_ils;
            keptPlans.push({
              prevInst,
              prevLocator,
              nextInst,
              targetTab,
              nextTitle,
              changed,
            });
          } else if (nextInst.payment_status === "paid" && prevLocator) {
            const dateChanged = desc.date !== prevLocator.date;
            const titleChanged = nextTitle !== prevLocator.title;
            const customerChanged =
              next.customer_id !== prev.customer_id && desc.customer !== prevLocator.customer;
            keptPlans.push({
              prevInst,
              prevLocator,
              nextInst,
              targetTab: prevLocator.tab,
              nextTitle,
              changed: dateChanged || titleChanged || customerChanged,
            });
          }
        }

        // Detect title collisions between kept unpaid installments (e.g., two due dates swapped order).
        const pendingPrevTitles = new Set(
          keptPlans
            .filter((p) => p.nextInst.payment_status === "unpaid" && p.prevLocator?.title)
            .map((p) => `${p.prevLocator!.tab}\0${p.prevLocator!.title!.toLowerCase()}`),
        );
        const hasUnpaidTitleCollision = keptPlans.some(
          (p) =>
            p.changed &&
            p.nextInst.payment_status === "unpaid" &&
            p.prevLocator &&
            p.nextTitle.toLowerCase() !== (p.prevLocator.title ?? "").toLowerCase() &&
            pendingPrevTitles.has(`${p.targetTab}\0${p.nextTitle.toLowerCase()}`),
        );

        const activeLocators = new Map<number, SheetRowLocator | null>();
        for (const p of keptPlans) {
          activeLocators.set(p.nextInst.id, p.prevLocator);
        }

        if (hasUnpaidTitleCollision) {
          // Pass 1: give colliding unpaid rows temporary unique titles so pass 2 never collides.
          for (const plan of keptPlans) {
            if (!plan.changed || plan.nextInst.payment_status !== "unpaid" || !plan.prevLocator) {
              continue;
            }
            const tempTitle = `${plan.nextTitle} [tmp:${plan.nextInst.id}]`;
            const moved = await this.incomeSheet.updateUnpaidRow(plan.prevLocator, {
              tab: plan.prevLocator.tab,
              customer: plan.prevLocator.customer,
              grossAmount: plan.prevInst.amount_ils,
              netAmount: plan.prevInst.amount_ils,
              title: tempTitle,
              eventDate: plan.prevLocator.date,
            });
            if (moved) {
              activeLocators.set(plan.nextInst.id, {
                ...plan.prevLocator,
                title: tempTitle,
                strictTitle: true,
              });
            }
          }
        }

        // Pass 2: apply final updates for kept installments.
        for (const plan of keptPlans) {
          if (!plan.changed) continue;
          const loc = activeLocators.get(plan.nextInst.id) ?? null;
          if (plan.nextInst.payment_status === "unpaid") {
            const rowInput = {
              tab: plan.targetTab,
              customer: desc.customer,
              grossAmount: plan.nextInst.amount_ils,
              netAmount: plan.nextInst.amount_ils,
              title: plan.nextTitle,
              eventDate: desc.date,
            };
            let updated = false;
            if (loc) {
              updated = await this.incomeSheet.updateUnpaidRow(loc, rowInput);
            }
            if (!updated) {
              await this.incomeSheet.appendUnpaidRow(rowInput);
            }
            await this.store.updateInstallmentSheetSync(plan.nextInst.id, {
              sheet_synced_at: nowIso(this.store.tz),
              sheet_row_tab: plan.targetTab,
              sheet_row_customer: desc.customer,
              sheet_row_date: desc.date,
              sheet_row_title: plan.nextTitle,
            });
          } else if (plan.nextInst.payment_status === "paid" && loc) {
            const paidUpdate: SheetPaidRowUpdateInput = {
              eventDate: desc.date,
              title: plan.nextTitle,
              ...(next.customer_id !== prev.customer_id && desc.customer !== loc.customer
                ? { customer: desc.customer }
                : {}),
            };
            const updated = await this.incomeSheet.updatePaidRow(loc, paidUpdate);
            if (updated) {
              const nextCustomer = paidUpdate.customer ?? loc.customer;
              await this.store.updateInstallmentSheetSync(plan.nextInst.id, {
                sheet_synced_at: nowIso(this.store.tz),
                sheet_row_tab: loc.tab,
                sheet_row_customer: nextCustomer,
                sheet_row_date: desc.date,
                sheet_row_title: plan.nextTitle,
              });
              if (plan.nextInst.sumit_doc_id) {
                await this.syncLinkedSingleReceiptSheetLocator(
                  plan.nextInst.sumit_doc_id,
                  next.id,
                  {
                    sheet_row_tab: loc.tab,
                    sheet_row_customer: nextCustomer,
                    sheet_row_date: desc.date,
                    sheet_row_title: plan.nextTitle,
                  },
                );
              }
            }
          }
        }

        // 3. Append rows for newly added installments.
        for (let i = 0; i < nextInsts.length; i += 1) {
          const nextInst = nextInsts[i]!;
          if (prevById.has(nextInst.id)) continue;
          if (nextInst.payment_status !== "unpaid") continue;
          const targetTab = this.installmentUnpaidTab(next, nextInst);
          const title = buildInstallmentSheetTitle(desc.title, nextInst, i, nextInsts.length);
          await this.incomeSheet.appendUnpaidRow({
            tab: targetTab,
            customer: desc.customer,
            grossAmount: nextInst.amount_ils,
            netAmount: nextInst.amount_ils,
            title,
            eventDate: desc.date,
          });
          await this.store.updateInstallmentSheetSync(nextInst.id, {
            sheet_synced_at: nowIso(this.store.tz),
            sheet_row_tab: targetTab,
            sheet_row_customer: desc.customer,
            sheet_row_date: desc.date,
            sheet_row_title: title,
          });
        }

        await this.store.updatePerformanceSheetSync(next.id, {
          sheet_synced_at: nowIso(this.store.tz),
          sheet_row_tab: null,
          sheet_row_customer: null,
          sheet_row_date: null,
          sheet_row_title: null,
        });
      } catch (err) {
        return this.recordSheetWarning(next.customer_id, `עדכון שורות תשלום של ${next.customer_name}`, err);
      }
      return undefined;
    }

    // Unpaid/partially paid event not yet synced to Sheet (e.g., uncanceled, or recurring lesson moved
    // into the 7-day rolling window in-app or via Google Calendar): sync immediately as "טרם" if eligible.
    if (!locator && !next.sheet_synced_at && isOpenPaymentStatus(nextPaymentStatus)) {
      if (this.isEventEligibleForRollingSheetSync(next)) {
        return this.syncNewUnpaidEventToSheet(next, cfg);
      }
      return undefined;
    }

    // Unpaid or partially paid synced event staying open: update the remaining "טרם" row in place
    // (or move across calendar year tabs), using the remaining balance.
    if (locator && isOpenPaymentStatus(prevPaymentStatus) && isOpenPaymentStatus(nextPaymentStatus)) {
      const prevDesc = buildSheetRowDescriptor(prev, cfg);
      const desc = buildSheetRowDescriptor(next, cfg);
      const targetTab = desc.year || this.resolveYearTab(next.event_date);
      const prevRemaining = getRemainingBalanceIls(prev);
      const nextRemaining = getRemainingBalanceIls(next);
      const changed =
        targetTab !== locator.tab ||
        desc.customer !== locator.customer ||
        desc.date !== locator.date ||
        desc.title !== locator.title ||
        nextRemaining !== prevRemaining;
      if (changed) {
        const nextRowInput = {
          tab: targetTab,
          customer: desc.customer,
          grossAmount: nextRemaining,
          netAmount: nextRemaining,
          title: desc.title,
          eventDate: desc.date,
        };
        try {
          let updated = await this.incomeSheet.updateUnpaidRow(locator, nextRowInput);
          if (!updated) {
            for (const alt of this.buildFallbackSheetLocators(prev, prevDesc, locator, true)) {
              updated = await this.incomeSheet.updateUnpaidRow(alt, nextRowInput);
              if (updated) break;
            }
          }
          if (updated) {
            await this.store.updatePerformanceSheetSync(next.id, {
              sheet_synced_at: nowIso(this.store.tz),
              sheet_row_tab: targetTab,
              sheet_row_customer: desc.customer,
              sheet_row_date: desc.date,
              sheet_row_title: desc.title,
            });
            console.log(
              `[sheets] updated unpaid row perf=${next.id} tab=${locator.tab}->${targetTab} date=${locator.date}->${desc.date}`,
            );
          } else {
            console.warn(
              `[sheets] unpaid row not found for edit perf=${next.id} tab=${locator.tab} date=${locator.date}->${desc.date}`,
            );
          }
        } catch (err) {
          return this.recordSheetWarning(next.customer_id, `עדכון שורה של ${next.customer_name}`, err);
        }
      }
      return undefined;
    }

    // Paid individual synced event (staying paid, non-bundle, non-consolidated):
    // keep payment year tab & accounting cells intact, but update Col I (event date) and
    // optionally Col H (title) / Col B (customer) if changed.
    if (
      locator &&
      prevPaymentStatus === "paid" &&
      nextPaymentStatus === "paid" &&
      next.payment_source !== "bundle" &&
      !next.sheet_consolidated_by_doc_id
    ) {
      const prevDesc = buildSheetRowDescriptor(prev, cfg);
      const desc = buildSheetRowDescriptor(next, cfg);
      const dateChanged = desc.date !== locator.date;
      const titleChanged = desc.title !== prevDesc.title && desc.title !== locator.title;
      const customerChanged =
        next.customer_id !== prev.customer_id && desc.customer !== locator.customer;
      if (dateChanged || titleChanged || customerChanged) {
        const paidUpdate: SheetPaidRowUpdateInput = {
          eventDate: desc.date,
          ...(titleChanged ? { title: desc.title } : {}),
          ...(customerChanged ? { customer: desc.customer } : {}),
        };
        try {
          let updated = await this.incomeSheet.updatePaidRow(locator, paidUpdate);
          if (!updated) {
            for (const alt of this.buildFallbackSheetLocators(prev, prevDesc, locator, false)) {
              updated = await this.incomeSheet.updatePaidRow(alt, paidUpdate);
              if (updated) break;
            }
          }
          if (updated) {
            const nextCustomer = customerChanged ? desc.customer : locator.customer;
            const nextTitle = titleChanged ? desc.title : (locator.title || desc.title);
            await this.store.updatePerformanceSheetSync(next.id, {
              sheet_synced_at: nowIso(this.store.tz),
              sheet_row_tab: locator.tab,
              sheet_row_customer: nextCustomer,
              sheet_row_date: desc.date,
              sheet_row_title: nextTitle,
            });
            if (next.sumit_doc_id) {
              await this.syncLinkedSingleReceiptSheetLocator(next.sumit_doc_id, next.id, {
                sheet_row_tab: locator.tab,
                sheet_row_customer: nextCustomer,
                sheet_row_date: desc.date,
                sheet_row_title: nextTitle,
              });
            }
            console.log(
              `[sheets] updated paid row perf=${next.id} tab=${locator.tab} date=${locator.date}->${desc.date}`,
            );
          } else {
            console.warn(
              `[sheets] paid row not found for edit perf=${next.id} tab=${locator.tab} date=${locator.date}->${desc.date}`,
            );
          }
        } catch (err) {
          return this.recordSheetWarning(
            next.customer_id,
            `עדכון תאריך שורה משולמת של ${next.customer_name}`,
            err,
          );
        }
      }
    }
    return undefined;
  }

  private async syncPaidInstallmentToSheet(
    p: Performance,
    inst: PaymentInstallment,
    prevInst: PaymentInstallment | null,
    index: number,
    total: number,
    cfg: RuntimeConfig,
    opts: {
      paidDateIso: string;
      source: PaymentSource;
      hasReceipt?: boolean;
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
          : opts.hasReceipt
            ? formattedPaidDate
            : `שולם ${formattedPaidDate}`;
    const receiptIssued = opts.hasReceipt || opts.source === "sumit" ? "כן" : "להנפיק קבלה";
    const amount = opts.grossAmount ?? inst.amount_ils;
    const customer = opts.customerOverride?.trim() || desc.customer;
    const title = buildInstallmentSheetTitle(desc.title, inst, index, total);
    const locator = this.installmentLocatorOf(p, prevInst ?? inst, index, total, cfg);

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
          title,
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
          title,
          eventDate: desc.date,
        });
      }
      await this.store.updateInstallmentSheetSync(inst.id, {
        sheet_synced_at: nowIso(this.store.tz),
        sheet_row_tab: targetTab,
        sheet_row_customer: customer,
        sheet_row_date: desc.date,
        sheet_row_title: title,
      });
      this.sheetSweepBackoffUntilMs = 0;
      return { ok: true };
    } catch (err) {
      const warning = await this.recordSheetWarning(
        p.customer_id,
        `סימון תשלום מפוצל עבור ${p.customer_name}`,
        err,
      );
      return { ok: false, warning };
    }
  }

  private async revertInstallmentToUnpaidOnSheet(
    p: Performance,
    nextInst: PaymentInstallment,
    prevInst: PaymentInstallment,
    index: number,
    total: number,
    cfg: RuntimeConfig,
  ): Promise<string | undefined> {
    if (!this.incomeSheet.enabled) return undefined;
    const desc = buildSheetRowDescriptor(p, cfg);
    const unpaidTab = this.installmentUnpaidTab(p, nextInst);
    const title = buildInstallmentSheetTitle(desc.title, nextInst, index, total);
    const locator = this.installmentLocatorOf(p, prevInst, index, total, cfg);
    const unpaidInput = {
      tab: unpaidTab,
      customer: desc.customer,
      grossAmount: nextInst.amount_ils,
      netAmount: nextInst.amount_ils,
      title,
      eventDate: desc.date,
    };

    try {
      let reverted = false;
      if (locator) {
        reverted = await this.incomeSheet.revertRowToUnpaid(locator, unpaidInput);
      }
      if (!reverted) {
        await this.incomeSheet.appendUnpaidRow(unpaidInput);
      }
      await this.store.updateInstallmentSheetSync(nextInst.id, {
        sheet_synced_at: nowIso(this.store.tz),
        sheet_row_tab: unpaidTab,
        sheet_row_customer: desc.customer,
        sheet_row_date: desc.date,
        sheet_row_title: title,
      });
      return undefined;
    } catch (err) {
      return this.recordSheetWarning(
        p.customer_id,
        `החזרה ל'טרם' לתשלום מפוצל עבור ${p.customer_name}`,
        err,
      );
    }
  }

  private async syncPaidEventToSheet(
    p: Performance,
    cfg: RuntimeConfig,
    opts: {
      paidDateIso: string;
      source: PaymentSource;
      hasReceipt?: boolean;
      grossAmount?: number | null;
      customerOverride?: string;
      locatorOverride?: SheetRowLocator | null;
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
          : opts.hasReceipt
            ? formattedPaidDate
            : `שולם ${formattedPaidDate}`;
    const receiptIssued = opts.hasReceipt || opts.source === "sumit" ? "כן" : "להנפיק קבלה";
    const amount = opts.grossAmount !== undefined ? opts.grossAmount : desc.amount;
    const customer = opts.customerOverride?.trim() || desc.customer;
    const locator = opts.locatorOverride !== undefined ? opts.locatorOverride : this.locatorOf(p, cfg);

    const paymentRequestIssued = p.payment_request_doc_id ? "כן" : undefined;

    try {
      let updated = false;
      if (locator) {
        updated = await this.incomeSheet.markRowPaid(locator, {
          targetTab,
          receivedText,
          receiptIssued,
          paymentRequestIssued,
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
          ...(paymentRequestIssued ? { preservedColF: paymentRequestIssued } : {}),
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

  private async syncPaymentRequestIssuedToSheet(
    p: Performance,
    cfg: RuntimeConfig,
    issued: "כן" | "",
    opts: { throwOnError?: boolean } = {},
  ): Promise<{
    ok: boolean;
    warning?: string;
    sheetSync?: {
      sheet_synced_at: string;
      sheet_row_tab: string;
      sheet_row_customer: string;
      sheet_row_date: string;
      sheet_row_title: string;
    };
  }> {
    if (!this.incomeSheet.enabled) return { ok: false };
    const desc = buildSheetRowDescriptor(p, cfg);
    const primary = this.locatorOf(p, cfg);
    const locators: SheetRowLocator[] = primary
      ? [primary, ...this.buildFallbackSheetLocators(p, desc, primary, true)]
      : [];

    try {
      let updated = false;
      for (const loc of locators) {
        if (await this.incomeSheet.setPaymentRequestIssued(loc, issued)) {
          updated = true;
          break;
        }
      }
      if (
        !updated &&
        issued === "כן" &&
        p.status !== "canceled" &&
        (p.payment_status ?? "unpaid") === "unpaid" &&
        !p.sheet_consolidated_by_doc_id
      ) {
        // Row was not yet in the Sheet (e.g. future recurring lesson >7d out or unsynced): append it with Col F = "כן".
        const tab = desc.year || this.resolveYearTab(p.event_date);
        await this.incomeSheet.appendUnpaidRow({
          tab,
          customer: desc.customer,
          grossAmount: desc.amount,
          netAmount: desc.amount,
          title: desc.title,
          eventDate: desc.date,
          preservedColF: "כן",
        });
        const sheetSync = {
          sheet_synced_at: nowIso(this.store.tz),
          sheet_row_tab: tab,
          sheet_row_customer: desc.customer,
          sheet_row_date: desc.date,
          sheet_row_title: desc.title,
        };
        await this.store.updatePerformanceSheetSync(p.id, sheetSync);
        this.sheetSweepBackoffUntilMs = 0;
        return { ok: true, sheetSync };
      }
      if (updated) {
        this.sheetSweepBackoffUntilMs = 0;
      }
      return { ok: updated };
    } catch (err) {
      if (opts.throwOnError) throw err;
      const warning = await this.recordSheetWarning(
        p.customer_id,
        issued === "כן"
          ? `סימון דרישת תשלום באקסל עבור ${p.customer_name}`
          : `ניקוי סימון דרישת תשלום באקסל עבור ${p.customer_name}`,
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

    if (this.isInstallmentEvent(next)) {
      const prevInsts = prev.payment_installments ?? [];
      const nextInsts = next.payment_installments ?? [];
      const prevById = new Map(prevInsts.map((inst) => [inst.id, inst]));
      const warnings: string[] = [];
      for (let i = 0; i < nextInsts.length; i += 1) {
        const nextInst = nextInsts[i]!;
        const prevInst = prevById.get(nextInst.id) ?? null;
        const prevInstStatus = prevInst?.payment_status ?? "unpaid";
        if (nextInst.payment_status === prevInstStatus) continue;
        if (nextInst.payment_status === "paid" && nextInst.payment_source !== "bundle") {
          const source: PaymentSource =
            nextInst.payment_source && nextInst.payment_source !== "none"
              ? nextInst.payment_source
              : "manual";
          const res = await this.syncPaidInstallmentToSheet(
            next,
            nextInst,
            prevInst,
            i,
            nextInsts.length,
            cfg,
            {
              paidDateIso: nextInst.paid_at || todayIso(this.store.tz),
              source,
            },
          );
          if (res.warning) warnings.push(res.warning);
        } else if (nextInst.payment_status === "unpaid" && prevInst?.payment_status === "paid") {
          const w = await this.revertInstallmentToUnpaidOnSheet(
            next,
            nextInst,
            prevInst,
            i,
            nextInsts.length,
            cfg,
          );
          if (w) warnings.push(w);
        }
      }
      return warnings.length > 0 ? warnings.join(" | ") : undefined;
    }

    const prevStatus = prev.payment_status ?? "unpaid";
    const nextStatus = next.payment_status ?? "unpaid";
    if (prevStatus === nextStatus) return undefined;

    if (nextStatus === "paid" && next.payment_source !== "bundle") {
      // If price was lowered on a partially_paid event so already-paid >= price, just delete the obsolete "טרם" row
      // without appending another paid row (previous partial receipts already cover the full amount).
      if (
        prevStatus === "partially_paid" &&
        next.price_ils !== null &&
        (prev.paid_amount_ils ?? 0) >= next.price_ils - 0.005
      ) {
        const locator = this.locatorOf(prev, cfg);
        if (locator) {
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
            return this.recordSheetWarning(
              next.customer_id,
              `הסרת שורת יתרה לאחר עדכון מחיר עבור ${next.customer_name}`,
              err,
            );
          }
        }
        return undefined;
      }

      const source: PaymentSource =
        next.payment_source && next.payment_source !== "none" ? next.payment_source : "manual";
      const remainingToSettle =
        prevStatus === "partially_paid" ? getRemainingBalanceIls(prev) : undefined;
      const res = await this.syncPaidEventToSheet(next, cfg, {
        paidDateIso: next.paid_at || todayIso(this.store.tz),
        source,
        ...(remainingToSettle !== undefined ? { grossAmount: remainingToSettle } : {}),
        locatorOverride: this.locatorOf(prev, cfg),
      });
      return res.warning;
    }

    if (nextStatus === "unpaid") {
      // Reverting from partially_paid back to unpaid: update the existing "טרם" row back to full price.
      if (prevStatus === "partially_paid") {
        const locator = this.locatorOf(prev, cfg);
        const desc = buildSheetRowDescriptor(next, cfg);
        const eventTab = desc.year || this.resolveYearTab(next.event_date);
        if (locator) {
          try {
            const updated = await this.incomeSheet.updateUnpaidRow(locator, {
              tab: eventTab,
              customer: desc.customer,
              grossAmount: desc.amount,
              netAmount: desc.amount,
              title: desc.title,
              eventDate: desc.date,
            });
            if (updated) {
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
        return this.syncNewUnpaidEventToSheet(next, cfg);
      }

      // Reverting from paid back to unpaid.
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
      // If previously bundle-paid (or row not found), re-sync as unpaid if eligible.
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
    await this.dispatchNotificationSink({
      notificationId: 0,
      kind: "error",
      title: "שגיאה בסנכרון יומן Google",
      body: warning,
      customerId,
      actionUrl: "/?section=performances",
      tag: "crm-calendar-error",
    });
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

  private async emitActionRequiredNotification(params: {
    customerId: number | null;
    kind: NotificationKind;
    title: string;
    body: string;
    actionUrl: string;
    tag: string;
    missingFields?: CalendarLessonMissingField[];
  }): Promise<number> {
    const notificationId = await this.store.notifyWithId(
      params.customerId,
      params.kind,
      params.body,
    );
    if (this.notificationSink) {
      try {
        await this.notificationSink({
          notificationId,
          kind: params.kind,
          title: params.title,
          body: params.body,
          customerId: params.customerId,
          actionUrl: params.actionUrl,
          tag: params.tag,
          ...(params.missingFields ? { missingFields: params.missingFields } : {}),
        });
      } catch (err) {
        console.warn(
          "[crm] notificationSink failed:",
          err instanceof Error ? err.message : err,
        );
      }
    }
    return notificationId;
  }

  private formatCalendarLessonReviewMessage(
    summary: string,
    eventDate: string | null,
    missingFields: readonly CalendarLessonMissingField[],
    errorMessage: string,
  ): string {
    const label = summary.trim() ? `"${summary.trim()}"` : "אירוע ללא כותרת";
    const datePart = eventDate ? `, ${formatHebrewDate(eventDate)}` : "";
    const reasonParts: string[] = [];
    for (const field of missingFields) {
      if (field === "ai_error" || field === "create_failed") continue;
      const text = MISSING_FIELD_LABELS_HE[field];
      if (text && !reasonParts.includes(text)) reasonParts.push(text);
    }
    if (errorMessage.trim()) {
      reasonParts.push(errorMessage.trim());
    } else if (reasonParts.length === 0) {
      for (const field of missingFields) {
        const text = MISSING_FIELD_LABELS_HE[field];
        if (text && !reasonParts.includes(text)) reasonParts.push(text);
      }
    }
    const detail = reasonParts.length > 0 ? `: ${reasonParts.slice(0, 3).join(" · ")}` : "";
    return `אירוע חדש מיומן Google (${label}${datePart}) דורש בדיקה והשלמה לפני יצירת אירוע${detail}`;
  }

  private async createLessonLinkedToCalendarEvent(
    data: PerformanceCreateData,
    googleEventId: string,
    cfg: RuntimeConfig,
  ): Promise<{
    performance: Performance;
    customer: Customer;
    sheet_warning?: string;
    calendar_warning?: string;
  }> {
    const result = await this.store.createPerformance(
      { ...data, event_kind: "lesson" },
      cfg,
    );
    await this.store.updatePerformanceGoogleSync(result.performance.id, {
      google_event_id: googleEventId,
      google_synced_at: null,
    });
    let sheetWarning: string | undefined;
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
    const linked = await this.store.getPerformance(result.performance.id);
    const calRes = await this.syncPerformanceToGoogleCalendar(linked, cfg);
    return {
      performance: await this.store.getPerformance(result.performance.id),
      customer: result.customer,
      ...(sheetWarning ? { sheet_warning: sheetWarning } : {}),
      ...(calRes.warning ? { calendar_warning: calRes.warning } : {}),
    };
  }

  private async createRecurringSeriesFromCalendarImport(
    seriesData: RecurringSeriesCreateData,
    originalGoogleEventId: string,
  ): Promise<{
    series: RecurringLessonSeries;
    performances: Performance[];
    customer: Customer;
    sheet_warning?: string;
    calendar_warning?: string;
  }> {
    const created = await this.createRecurringSeries(seriesData);
    let calendarWarning = created.calendar_warning;
    if (this.googleCalendar.enabled && originalGoogleEventId) {
      const deleteWarning = await this.deleteCalendarEventById(
        originalGoogleEventId,
        seriesData.customer_id,
        `החלפת אירוע חוזר מקורי בסדרת אירועים (${created.customer.full_name})`,
      );
      if (deleteWarning) {
        calendarWarning = calendarWarning
          ? `${calendarWarning}; ${deleteWarning}`
          : deleteWarning;
      }
    }
    return {
      series: created.series,
      performances: created.performances,
      customer: created.customer,
      ...(created.sheet_warning ? { sheet_warning: created.sheet_warning } : {}),
      ...(calendarWarning ? { calendar_warning: calendarWarning } : {}),
    };
  }

  private isAncientCalendarEvent(
    remote: GoogleCalendarRemoteEvent,
    eventDate: string | null,
    today: string,
  ): boolean {
    if (remote.created) {
      const createdMs = Date.parse(remote.created);
      const thirtyDaysAgoMs = Date.now() - 30 * 86_400_000;
      if (Number.isFinite(createdMs) && createdMs < thirtyDaysAgoMs) {
        if (!eventDate || eventDate < shiftIsoDate(today, -14)) {
          return true;
        }
      }
    }
    if (eventDate && eventDate < shiftIsoDate(today, -90)) {
      return true;
    }
    return false;
  }

  private async processInboundCalendarEvent(
    remote: GoogleCalendarRemoteEvent,
    existingImport: CalendarLessonImportRecord | null,
    cfg: RuntimeConfig,
    customers: readonly Customer[],
    existingPerformances: Performance[],
    existingSeries: RecurringLessonSeries[],
  ): Promise<{
    outcome: "auto_created" | "pending_review" | "not_lesson";
    record: CalendarLessonImportRecord;
    createdPerformance?: Performance;
    createdSeries?: RecurringLessonSeries;
    performancesCreated?: number;
    sheetWarning?: string;
    calendarWarning?: string;
  }> {
    const schedule = parseGoogleCalendarSchedule(remote, this.store.tz, 45);
    const summary = (remote.summary ?? "").trim();
    const description = (remote.description ?? "").trim();
    const location = (remote.location ?? "").trim();
    const isRecurring = Boolean(remote.recurrence && remote.recurrence.length > 0);
    const recurrenceRule = isRecurring
      ? remote.recurrence!.map((r) => r.trim()).filter(Boolean).join("\n").slice(0, 255) || null
      : null;

    const aiOutcome = await this.calendarLessonExtractor.extract(
      remote,
      schedule,
      customers,
      cfg,
    );
    const evaluation = evaluateCalendarLessonExtraction({
      event: remote,
      schedule,
      outcome: aiOutcome,
      customers,
      existingPerformances,
      existingSeries,
      timeZone: this.store.tz,
      cfg,
    });

    const baseUpsert = {
      google_event_id: remote.id,
      calendar_id: this.googleCalendar.calendarId,
      remote_updated_at: remote.updated ?? null,
      event_summary: summary,
      event_description: description,
      event_location: location,
      event_date: schedule?.event_date ?? null,
      event_time: schedule?.event_time ?? null,
      duration_minutes: schedule?.event_time !== null ? (schedule?.duration_minutes ?? null) : null,
      is_recurring: isRecurring,
      recurrence_rule: recurrenceRule,
    };

    if (evaluation.decision === "not_lesson") {
      if (existingImport?.notification_id) {
        await this.store.markNotificationRead(existingImport.notification_id).catch(() => {});
      }
      const saved = await this.store.upsertCalendarLessonImport({
        ...baseUpsert,
        status: "not_lesson",
        extracted: evaluation.extracted,
        missing_fields: [],
        error_message: "",
        created_performance_id: null,
        matched_customer_id: null,
        notification_id: null,
        resolved_at: nowIso(this.store.tz),
      });
      return { outcome: "not_lesson", record: saved };
    }

    if (evaluation.decision === "ready_series") {
      try {
        const created = await this.createRecurringSeriesFromCalendarImport(
          evaluation.seriesData,
          remote.id,
        );
        existingSeries.push(created.series);
        existingPerformances.push(...created.performances);
        if (existingImport?.notification_id) {
          await this.store.markNotificationRead(existingImport.notification_id).catch(() => {});
        }
        const firstPerf = created.performances[0] ?? null;
        const saved = await this.store.upsertCalendarLessonImport({
          ...baseUpsert,
          status: "auto_created",
          extracted: evaluation.extracted,
          missing_fields: [],
          error_message: "",
          created_performance_id: firstPerf?.id ?? null,
          matched_customer_id: created.customer.id,
          notification_id: null,
          resolved_at: nowIso(this.store.tz),
        });
        // Routine successful Google Calendar imports sync silently; notifications are reserved for
        // items that need manual review/correction or failed to sync.
        return {
          outcome: "auto_created",
          record: saved,
          ...(firstPerf ? { createdPerformance: firstPerf } : {}),
          createdSeries: created.series,
          performancesCreated: created.performances.length,
          ...(created.sheet_warning ? { sheetWarning: created.sheet_warning } : {}),
          ...(created.calendar_warning ? { calendarWarning: created.calendar_warning } : {}),
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[calendar-ai] auto-create weekly series failed for event=${remote.id}:`, msg);
        const missingFields: CalendarLessonMissingField[] = ["create_failed"];
        const saved = await this.store.upsertCalendarLessonImport({
          ...baseUpsert,
          status: "pending_review",
          extracted: evaluation.extracted,
          missing_fields: missingFields,
          error_message: msg,
          created_performance_id: null,
          matched_customer_id: evaluation.extracted.customer_id,
          notification_id: existingImport?.notification_id ?? null,
          resolved_at: null,
        });
        if (existingImport?.notification_id) {
          await this.store.markNotificationRead(existingImport.notification_id).catch(() => {});
        }
        const notifBody = this.formatCalendarLessonReviewMessage(
          summary,
          schedule?.event_date ?? null,
          missingFields,
          msg,
        );
        const notifId = await this.emitActionRequiredNotification({
          customerId: evaluation.extracted.customer_id,
          kind: "calendar_lesson_review",
          title: "נדרשת השלמת פרטי אירוע מיומן Google",
          body: notifBody,
          actionUrl: `/?section=performances&calendarReview=${saved.id}`,
          tag: `calendar-lesson-import:${saved.id}`,
          missingFields,
        });
        const finalRecord = await this.store.updateCalendarLessonImportResolution(saved.id, {
          status: "pending_review",
          notification_id: notifId,
          resolved_at: null,
        });
        return { outcome: "pending_review", record: finalRecord };
      }
    }

    if (evaluation.decision === "ready") {
      try {
        const created = await this.createLessonLinkedToCalendarEvent(
          evaluation.createData,
          remote.id,
          cfg,
        );
        existingPerformances.push(created.performance);
        if (existingImport?.notification_id) {
          await this.store.markNotificationRead(existingImport.notification_id).catch(() => {});
        }
        const saved = await this.store.upsertCalendarLessonImport({
          ...baseUpsert,
          status: "auto_created",
          extracted: evaluation.extracted,
          missing_fields: [],
          error_message: "",
          created_performance_id: created.performance.id,
          matched_customer_id: created.performance.customer_id,
          notification_id: null,
          resolved_at: nowIso(this.store.tz),
        });
        // Routine successful Google Calendar imports sync silently; notifications are reserved for
        // items that need manual review/correction or failed to sync.
        return {
          outcome: "auto_created",
          record: saved,
          createdPerformance: created.performance,
          ...(created.sheet_warning ? { sheetWarning: created.sheet_warning } : {}),
          ...(created.calendar_warning ? { calendarWarning: created.calendar_warning } : {}),
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[calendar-ai] auto-create lesson failed for event=${remote.id}:`, msg);
        const missingFields: CalendarLessonMissingField[] = ["create_failed"];
        const saved = await this.store.upsertCalendarLessonImport({
          ...baseUpsert,
          status: "pending_review",
          extracted: evaluation.extracted,
          missing_fields: missingFields,
          error_message: msg,
          created_performance_id: null,
          matched_customer_id: evaluation.extracted.customer_id,
          notification_id: existingImport?.notification_id ?? null,
          resolved_at: null,
        });
        if (existingImport?.notification_id) {
          await this.store.markNotificationRead(existingImport.notification_id).catch(() => {});
        }
        const notifBody = this.formatCalendarLessonReviewMessage(
          summary,
          schedule?.event_date ?? null,
          missingFields,
          msg,
        );
        const notifId = await this.emitActionRequiredNotification({
          customerId: evaluation.extracted.customer_id,
          kind: "calendar_lesson_review",
          title: "נדרשת השלמת פרטי אירוע מיומן Google",
          body: notifBody,
          actionUrl: `/?section=performances&calendarReview=${saved.id}`,
          tag: `calendar-lesson-import:${saved.id}`,
          missingFields,
        });
        const finalRecord = await this.store.updateCalendarLessonImportResolution(saved.id, {
          status: "pending_review",
          notification_id: notifId,
          resolved_at: null,
        });
        return { outcome: "pending_review", record: finalRecord };
      }
    }

    // decision === "needs_review"
    const saved = await this.store.upsertCalendarLessonImport({
      ...baseUpsert,
      status: "pending_review",
      extracted: evaluation.extracted,
      missing_fields: evaluation.missingFields,
      error_message: evaluation.errorMessage,
      created_performance_id: null,
      matched_customer_id: evaluation.extracted?.customer_id ?? null,
      notification_id: existingImport?.notification_id ?? null,
      resolved_at: null,
    });
    if (existingImport?.notification_id) {
      await this.store.markNotificationRead(existingImport.notification_id).catch(() => {});
    }
    const notifBody = this.formatCalendarLessonReviewMessage(
      summary,
      schedule?.event_date ?? null,
      evaluation.missingFields,
      evaluation.errorMessage,
    );
    const notifId = await this.emitActionRequiredNotification({
      customerId: evaluation.extracted?.customer_id ?? null,
      kind: "calendar_lesson_review",
      title: "נדרשת השלמת פרטי אירוע מיומן Google",
      body: notifBody,
      actionUrl: `/?section=performances&calendarReview=${saved.id}`,
      tag: `calendar-lesson-import:${saved.id}`,
      missingFields: evaluation.missingFields,
    });
    const finalRecord = await this.store.updateCalendarLessonImportResolution(saved.id, {
      status: "pending_review",
      notification_id: notifId,
      resolved_at: null,
    });
    return { outcome: "pending_review", record: finalRecord };
  }

  private async pullChangesFromGoogleCalendar(
    cfg: RuntimeConfig,
    fromBackground: boolean,
  ): Promise<{
    pulledUpdated: number;
    pulledCanceled: number;
    pulledBlocked: number;
    pulledCreated: number;
    pulledPendingReview: number;
    warning?: string;
  }> {
    if (!this.googleCalendar.enabled) {
      return {
        pulledUpdated: 0,
        pulledCanceled: 0,
        pulledBlocked: 0,
        pulledCreated: 0,
        pulledPendingReview: 0,
      };
    }
    if (this.calendarPullInFlight) {
      return this.calendarPullInFlight;
    }
    const task = this.executeGoogleCalendarPull(cfg, fromBackground).finally(() => {
      this.calendarPullInFlight = null;
      if (this.calendarWebhookRepullRequested && !this.shuttingDown) {
        this.calendarWebhookRepullRequested = false;
        this.scheduleWebhookCalendarPull();
      }
    });
    this.calendarPullInFlight = task;
    return task;
  }

  /**
   * Ensures a Google Calendar push notification channel (`events.watch`) is registered when
   * `PUBLIC_URL` (https) is configured. Reuses persisted channels across restarts and renews
   * proactively 24h before expiration (creating the replacement before stopping the old channel).
   * Returns `true` if a live watch channel is active for the current webhook URL.
   */
  async ensureGoogleCalendarWatchChannel(): Promise<boolean> {
    if (!this.googleCalendar.enabled || !this.googleCalendar.webhookUrl) {
      return false;
    }
    if (this.calendarWatchInFlight) {
      return this.calendarWatchInFlight;
    }
    const task = this.executeEnsureGoogleCalendarWatchChannel().finally(() => {
      this.calendarWatchInFlight = null;
    });
    this.calendarWatchInFlight = task;
    return task;
  }

  private async executeEnsureGoogleCalendarWatchChannel(): Promise<boolean> {
    const webhookUrl = this.googleCalendar.webhookUrl;
    if (!this.googleCalendar.enabled || !webhookUrl) return false;

    const now = this.nowMs();
    const existing = await this.store.getGoogleCalendarWatchChannel(this.googleCalendar.calendarId);
    const existingStillUnexpired = Boolean(
      existing && existing.webhookUrl === webhookUrl && existing.expirationMs > now,
    );

    // Healthy channel already registered for this webhook URL: reuse across restarts without API calls.
    if (
      existing &&
      existing.webhookUrl === webhookUrl &&
      existing.expirationMs - now > CALENDAR_WATCH_RENEW_BEFORE_MS
    ) {
      this.calendarWatchBackoffUntilMs = 0;
      return true;
    }

    if (now < this.calendarWatchBackoffUntilMs) {
      return existingStillUnexpired;
    }

    const channelId = crypto.randomUUID();
    const token = crypto.randomBytes(32).toString("hex");
    const requestedExpirationMs = now + CALENDAR_WATCH_TTL_MS;

    // Track pending channel before calling watchEvents because Google may deliver the initial
    // `sync` handshake POST before the HTTP response to `events.watch` completes.
    this.pendingWatchChannel = { channelId, token };
    try {
      const created = await this.googleCalendar.watchEvents({
        channelId,
        address: webhookUrl,
        token,
        expirationMs: requestedExpirationMs,
      });
      const savedChannel = {
        channelId: created.channelId,
        resourceId: created.resourceId,
        token,
        webhookUrl,
        expirationMs: created.expirationMs,
      };
      await this.store.saveGoogleCalendarWatchChannel(this.googleCalendar.calendarId, savedChannel);
      this.calendarWatchBackoffUntilMs = 0;
      console.log(
        `[calendar] registered push watch channel id=${savedChannel.channelId} expires=${new Date(savedChannel.expirationMs).toISOString()}`,
      );

      if (existing && existing.channelId !== savedChannel.channelId) {
        try {
          await this.googleCalendar.stopChannel(existing.channelId, existing.resourceId);
        } catch (stopErr) {
          console.warn(
            `[calendar] failed to stop previous watch channel id=${existing.channelId}:`,
            stopErr instanceof Error ? stopErr.message : stopErr,
          );
        }
      }
      return true;
    } catch (err) {
      this.calendarWatchBackoffUntilMs = this.nowMs() + CALENDAR_WATCH_BACKOFF_MS;
      console.warn(
        "[calendar] failed to register push watch channel (falling back to polling):",
        err instanceof Error ? err.message : err,
      );
      return existingStillUnexpired;
    } finally {
      this.pendingWatchChannel = null;
    }
  }

  /**
   * Validates and handles an incoming Google Calendar push notification webhook POST.
   * Responds fast without awaiting the remote pull; coalesces bursts via a short debounce.
   */
  async handleGoogleCalendarWebhook(
    headers: GoogleCalendarWebhookHeaders,
  ): Promise<GoogleCalendarWebhookOutcome> {
    if (!this.googleCalendar.enabled || !this.googleCalendar.webhookUrl) {
      return { status: 404, action: "disabled" };
    }

    const channelId = headers.channelId.trim();
    const channelToken = headers.channelToken.trim();
    const resourceId = headers.resourceId.trim();
    const resourceState = headers.resourceState.trim().toLowerCase();

    if (!channelId || !channelToken) {
      console.warn("[calendar] webhook rejected (missing channel id or token)");
      return { status: 401, action: "rejected" };
    }

    const stored = await this.store.getGoogleCalendarWatchChannel(this.googleCalendar.calendarId);
    const matchesStored = Boolean(
      stored &&
        stored.channelId === channelId &&
        stored.resourceId === resourceId &&
        timingSafeEqualStr(channelToken, stored.token),
    );
    const matchesPending = Boolean(
      this.pendingWatchChannel &&
        this.pendingWatchChannel.channelId === channelId &&
        timingSafeEqualStr(channelToken, this.pendingWatchChannel.token),
    );

    if (!matchesStored && !matchesPending) {
      console.warn(
        `[calendar] webhook rejected (invalid channel or token) state=${resourceState || "unknown"}`,
      );
      return { status: 401, action: "rejected" };
    }

    if (resourceState === "sync") {
      console.log(`[calendar] push watch channel sync verified id=${channelId}`);
      return { status: 204, action: "sync" };
    }

    if (resourceState === "exists" || resourceState === "not_exists") {
      this.scheduleWebhookCalendarPull();
      return { status: 204, action: "scheduled" };
    }

    return { status: 204, action: "ignored" };
  }

  private scheduleWebhookCalendarPull(): void {
    if (this.shuttingDown || !this.googleCalendar.enabled) return;
    if (this.calendarPullInFlight) {
      this.calendarWebhookRepullRequested = true;
      return;
    }
    if (this.calendarWebhookTimer) {
      return;
    }

    const runPull = (): void => {
      this.calendarWebhookTimer = null;
      if (this.shuttingDown || !this.googleCalendar.enabled) return;
      void this.store
        .loadRuntimeConfig()
        .then((cfg) => this.pullChangesFromGoogleCalendar(cfg, true))
        .catch((err) => {
          console.warn(
            "[calendar] webhook-triggered pull failed:",
            err instanceof Error ? err.message : err,
          );
        });
    };

    if (this.calendarWebhookDebounceMs <= 0) {
      runPull();
      return;
    }

    this.calendarWebhookTimer = setTimeout(runPull, this.calendarWebhookDebounceMs);
    this.calendarWebhookTimer.unref();
  }

  private async executeGoogleCalendarPull(
    cfg: RuntimeConfig,
    fromBackground: boolean,
  ): Promise<{
    pulledUpdated: number;
    pulledCanceled: number;
    pulledBlocked: number;
    pulledCreated: number;
    pulledPendingReview: number;
    warning?: string;
  }> {
    let syncToken = await this.store.getGoogleCalendarSyncToken(this.googleCalendar.calendarId);
    let hadSyncToken = Boolean(syncToken);
    let listed;
    try {
      listed = await this.googleCalendar.listChanges(syncToken);
    } catch (err) {
      if (err instanceof GoogleCalendarSyncTokenExpiredError) {
        console.warn("[calendar] syncToken expired (HTTP 410), clearing token and re-running full pull");
        await this.store.saveGoogleCalendarSyncToken(this.googleCalendar.calendarId, null);
        syncToken = null;
        hadSyncToken = false;
        try {
          listed = await this.googleCalendar.listChanges(null);
        } catch (retryErr) {
          const warning = await this.recordCalendarWarning(null, "משיכת שינויים מיומן Google", retryErr);
          if (fromBackground) {
            this.calendarSweepBackoffUntilMs = this.nowMs() + CALENDAR_SWEEP_BACKOFF_MS;
          }
          return {
            pulledUpdated: 0,
            pulledCanceled: 0,
            pulledBlocked: 0,
            pulledCreated: 0,
            pulledPendingReview: 0,
            warning,
          };
        }
      } else {
        const warning = await this.recordCalendarWarning(null, "משיכת שינויים מיומן Google", err);
        if (fromBackground) {
          this.calendarSweepBackoffUntilMs = this.nowMs() + CALENDAR_SWEEP_BACKOFF_MS;
        }
        return {
          pulledUpdated: 0,
          pulledCanceled: 0,
          pulledBlocked: 0,
          pulledCreated: 0,
          pulledPendingReview: 0,
          warning,
        };
      }
    }

    let pulledUpdated = 0;
    let pulledCanceled = 0;
    let pulledBlocked = 0;
    let pulledCreated = 0;
    let pulledPendingReview = 0;
    let newEventsAnalyzed = 0;
    let firstWarning: string | undefined;
    const today = todayIso(this.store.tz);
    let cachedCustomers: Customer[] | null = null;
    let cachedPerformances: Performance[] | null = null;
    let cachedSeries: RecurringLessonSeries[] | null = null;

    for (const remote of listed.items) {
      const perf = await this.matchPerformanceForRemoteEvent(remote);
      if (!perf) {
        // Unlinked event: ignore CRM-owned events whose performance was already deleted.
        if (remote.crmPerformanceId !== null) continue;

        const existingImport = await this.store.getCalendarLessonImportByGoogleEventId(
          this.googleCalendar.calendarId,
          remote.id,
        );

        if (remote.status === "cancelled") {
          if (existingImport && existingImport.status === "pending_review") {
            await this.store.updateCalendarLessonImportResolution(existingImport.id, {
              status: "dismissed",
              error_message: "האירוע נמחק מיומן Google",
            });
            if (existingImport.notification_id) {
              await this.store.markNotificationRead(existingImport.notification_id).catch(() => {});
            }
          }
          continue;
        }

        // Ignore child exception instances of a recurring event whose master is already tracked.
        if (remote.recurringEventId) {
          const masterImport = await this.store.getCalendarLessonImportByGoogleEventId(
            this.googleCalendar.calendarId,
            remote.recurringEventId,
          );
          if (masterImport) {
            continue;
          }
        }

        // Only run AI new-lesson extraction on incremental pulls (never on initial full-calendar baseline).
        if (!hadSyncToken || !this.calendarLessonExtractor.enabled) continue;
        if (newEventsAnalyzed >= MAX_NEW_CALENDAR_EVENTS_PER_PULL) {
          console.warn(
            `[calendar-ai] reached per-pull cap (${MAX_NEW_CALENDAR_EVENTS_PER_PULL}); deferring remaining unlinked events`,
          );
          continue;
        }

        const nextSummary = (remote.summary ?? "").trim();
        const nextDescription = (remote.description ?? "").trim();
        if (!nextSummary && !nextDescription) continue;

        if (existingImport) {
          if (
            existingImport.status === "auto_created" ||
            existingImport.status === "approved_created" ||
            existingImport.status === "dismissed"
          ) {
            continue;
          }
          if (
            existingImport.status === "not_lesson" &&
            existingImport.event_summary === nextSummary
          ) {
            continue;
          }
          if (
            existingImport.status === "pending_review" &&
            existingImport.remote_updated_at !== null &&
            remote.updated === existingImport.remote_updated_at
          ) {
            continue;
          }
        } else {
          const schedulePreview = parseGoogleCalendarSchedule(remote, this.store.tz, 45);
          if (this.isAncientCalendarEvent(remote, schedulePreview?.event_date ?? null, today)) {
            continue;
          }
        }

        if (!cachedCustomers || !cachedPerformances || !cachedSeries) {
          [cachedCustomers, cachedPerformances, cachedSeries] = await Promise.all([
            this.store.listCustomers(),
            this.store.listPerformances(),
            this.store.listRecurringSeries(),
          ]);
        }

        newEventsAnalyzed += 1;
        const inboundRes = await this.processInboundCalendarEvent(
          remote,
          existingImport,
          cfg,
          cachedCustomers,
          cachedPerformances,
          cachedSeries,
        );
        if (inboundRes.outcome === "auto_created") {
          pulledCreated += 1;
        } else if (inboundRes.outcome === "pending_review") {
          pulledPendingReview += 1;
        }
        continue;
      }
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
          const blockedText = `מחיקת ${title} של ${perf.customer_name} (${this.formatEventSlotHebrew(perf.event_date, perf.event_time)}) ביומן Google נחסמה כי האירוע ${reason} – האירוע שוחזר אוטומטית ליומן`;
          const blockedNotifId = await this.store.notifyWithId(
            perf.customer_id,
            "calendar_warning",
            blockedText,
          );
          await this.dispatchNotificationSink({
            notificationId: blockedNotifId,
            kind: "calendar_warning",
            title: "נחסמה מחיקת אירוע מוגן ביומן Google",
            body: blockedText,
            customerId: perf.customer_id,
            actionUrl: `/?customer=${perf.customer_id}`,
            tag: `crm-calendar-warning-${perf.id}`,
          });
          pulledBlocked += 1;
          continue;
        }

        // Scheduled/unpaid or bundle-paid event -> cancel in CRM (preserves history & refunds bundle credit if any)
        // and sync side effects. Routine user-initiated calendar cancellations sync silently (Sheet sync errors still notify).
        const canceled = await this.store.updatePerformance(perf.id, { status: "canceled" }, cfg);
        await this.store.updatePerformanceGoogleSync(perf.id, {
          google_event_id: null,
          google_synced_at: null,
        });
        const cancelSheetWarn = await this.syncEditedEventToSheet(perf, canceled, cfg);
        if (cancelSheetWarn && !firstWarning) firstWarning = cancelSheetWarn;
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

      // Routine user-initiated calendar edits (including rescheduling paid lessons) sync silently;
      // notifications are reserved for blocked actions, items needing review, or sync errors.
      const editSheetWarn = await this.syncEditedEventToSheet(perf, next, cfg);
      if (editSheetWarn && !firstWarning) firstWarning = editSheetWarn;
      pulledUpdated += 1;
    }

    if (listed.nextSyncToken) {
      await this.store.saveGoogleCalendarSyncToken(
        this.googleCalendar.calendarId,
        listed.nextSyncToken,
      );
    }

    this.calendarSweepBackoffUntilMs = 0;
    this.lastCalendarPullAtMs = this.nowMs();
    if (pulledUpdated + pulledCanceled + pulledBlocked + pulledCreated + pulledPendingReview > 0) {
      console.log(
        `[calendar] pulled changes: updated=${pulledUpdated} canceled=${pulledCanceled} blocked=${pulledBlocked} created=${pulledCreated} pending_review=${pulledPendingReview}`,
      );
    }
    return {
      pulledUpdated,
      pulledCanceled,
      pulledBlocked,
      pulledCreated,
      pulledPendingReview,
      ...(firstWarning ? { warning: firstWarning } : {}),
    };
  }

  /**
   * Two-way background sweep: ensures any configured Google Calendar push watch channel is active,
   * pulls incremental Google Calendar changes (hourly safety-net when push is active, or every sweep
   * when falling back to polling), and pushes any unsynced, modified, or canceled CRM events.
   */
  async syncDueEventsToGoogleCalendar(fromBackground = false): Promise<number> {
    if (!this.googleCalendar.enabled) return 0;
    if (fromBackground && this.nowMs() < this.calendarSweepBackoffUntilMs) return 0;

    let shouldPull = true;
    if (fromBackground) {
      const watchActive = await this.ensureGoogleCalendarWatchChannel();
      if (watchActive) {
        const elapsedMs = this.nowMs() - this.lastCalendarPullAtMs;
        shouldPull = this.lastCalendarPullAtMs === 0 || elapsedMs >= this.calendarSafetyPullIntervalMs;
      }
    }

    let cfg: RuntimeConfig | null = null;
    let pullRes: {
      pulledUpdated: number;
      pulledCanceled: number;
      pulledBlocked: number;
      pulledCreated: number;
      pulledPendingReview: number;
      warning?: string;
    } = {
      pulledUpdated: 0,
      pulledCanceled: 0,
      pulledBlocked: 0,
      pulledCreated: 0,
      pulledPendingReview: 0,
    };
    if (shouldPull) {
      cfg = await this.store.loadRuntimeConfig();
      pullRes = await this.pullChangesFromGoogleCalendar(cfg, fromBackground);
      if (pullRes.warning && fromBackground && this.nowMs() < this.calendarSweepBackoffUntilMs) {
        return pullRes.pulledUpdated + pullRes.pulledCanceled + pullRes.pulledCreated;
      }
    }

    const due = await this.store.listEventsDueForGoogleCalendarSync();
    let pushed = 0;
    if (due.length > 0) {
      const runtimeCfg = cfg ?? (await this.store.loadRuntimeConfig());
      for (const p of due) {
        const res = await this.syncPerformanceToGoogleCalendar(p, runtimeCfg);
        if (res.warning) {
          if (fromBackground) {
            this.calendarSweepBackoffUntilMs = this.nowMs() + CALENDAR_SWEEP_BACKOFF_MS;
          }
          break;
        }
        if (res.action !== "noop") {
          pushed += 1;
        }
      }
    }
    const totalProcessed =
      pushed + pullRes.pulledUpdated + pullRes.pulledCanceled + pullRes.pulledCreated;
    if (pushed > 0) {
      console.log(`[calendar] background sweep pushed ${pushed} event(s)`);
    }
    return totalProcessed;
  }

  // ----------------------------------------------- calendar lesson imports
  async listCalendarLessonImports(
    status?: CalendarLessonImportStatus,
  ): Promise<CalendarLessonImportRecord[]> {
    return this.store.listCalendarLessonImports(status);
  }

  async approveCalendarLessonImport(
    id: number,
    data: ApproveCalendarLessonImportData,
  ): Promise<{
    import_record: CalendarLessonImportRecord;
    performance: Performance;
    series?: RecurringLessonSeries;
    performances_created?: number;
    customer: Customer;
    sheet_warning?: string;
    calendar_warning?: string;
  }> {
    if (this.resolvingCalendarImportIds.has(id)) {
      throw new ApiError("אירוע זה נמצא כרגע בעיבוד", 409);
    }
    this.resolvingCalendarImportIds.add(id);
    try {
      const existing = await this.store.getCalendarLessonImport(id);
      if (!existing) throw new ApiError("אירוע היומן הממתין לא נמצא", 404);
      if (existing.status !== "pending_review") {
        throw new ApiError("אירוע זה כבר טופל", 409);
      }

      const cfg = await this.store.loadRuntimeConfig();
      const customer = await this.store.getCustomer(data.customer_id);
      const productKey =
        data.product_key !== undefined
          ? data.product_key
          : customer.products.find((k) => k !== "general" && Boolean(cfg.products[k])) ??
            cfg.productOrder.find((k) => k !== "general" && Boolean(cfg.products[k])) ??
            null;
      const productCfg = productKey ? cfg.products[productKey] : undefined;
      const fallbackDuration = productCfg?.default_duration_minutes ?? 60;

      if (data.create_recurring_weekly) {
        const seriesEndDate = data.series_end_date ?? null;
        if (seriesEndDate && seriesEndDate < data.event_date) {
          throw new ApiError("תאריך סיום הסדרה חייב להיות אחרי תאריך ההתחלה", 400);
        }
        const createdSeries = await this.createRecurringSeriesFromCalendarImport(
          {
            customer_id: data.customer_id,
            product_key: productKey,
            start_date: data.event_date,
            end_date: seriesEndDate,
            ...(data.recurrence_interval_weeks !== undefined
              ? { interval_weeks: data.recurrence_interval_weeks }
              : {}),
            event_time: data.event_time,
            duration_minutes: data.duration_minutes ?? fallbackDuration,
            location: data.location ?? "",
            price_ils: data.price_ils ?? null,
            notes: data.notes ?? "",
            activate_customer: data.activate_customer ?? true,
            ...(data.payment_reminder_before_enabled !== undefined
              ? { payment_reminder_before_enabled: data.payment_reminder_before_enabled }
              : {}),
            ...(data.payment_reminder_after_enabled !== undefined
              ? { payment_reminder_after_enabled: data.payment_reminder_after_enabled }
              : {}),
            ...(data.payment_terms !== undefined ? { payment_terms: data.payment_terms } : {}),
          },
          existing.google_event_id,
        );

        if (existing.notification_id) {
          await this.store.markNotificationRead(existing.notification_id).catch(() => {});
        }

        const firstPerf = createdSeries.performances[0]!;
        const updated = await this.store.updateCalendarLessonImportResolution(id, {
          status: "approved_created",
          missing_fields: [],
          error_message: "",
          created_performance_id: firstPerf?.id ?? null,
          matched_customer_id: createdSeries.customer.id,
        });

        return {
          import_record: updated,
          performance: firstPerf,
          series: createdSeries.series,
          performances_created: createdSeries.performances.length,
          customer: createdSeries.customer,
          ...(createdSeries.sheet_warning ? { sheet_warning: createdSeries.sheet_warning } : {}),
          ...(createdSeries.calendar_warning ? { calendar_warning: createdSeries.calendar_warning } : {}),
        };
      }

      const created = await this.createLessonLinkedToCalendarEvent(
        {
          customer_id: data.customer_id,
          product_key: productKey,
          event_kind: productCfg?.kind ?? "performance",
          event_date: data.event_date,
          event_time: data.event_time,
          duration_minutes: data.duration_minutes ?? fallbackDuration,
          location: data.location ?? "",
          price_ils: data.price_ils ?? null,
          status: "scheduled",
          notes: data.notes ?? "",
          activate_customer: data.activate_customer ?? true,
          ...(data.payment_reminder_before_enabled !== undefined
            ? { payment_reminder_before_enabled: data.payment_reminder_before_enabled }
            : {}),
          ...(data.payment_reminder_after_enabled !== undefined
            ? { payment_reminder_after_enabled: data.payment_reminder_after_enabled }
            : {}),
          ...(data.payment_terms !== undefined ? { payment_terms: data.payment_terms } : {}),
        },
        existing.google_event_id,
        cfg,
      );

      if (existing.notification_id) {
        await this.store.markNotificationRead(existing.notification_id).catch(() => {});
      }

      const updated = await this.store.updateCalendarLessonImportResolution(id, {
        status: "approved_created",
        missing_fields: [],
        error_message: "",
        created_performance_id: created.performance.id,
        matched_customer_id: created.performance.customer_id,
      });

      return {
        import_record: updated,
        performance: created.performance,
        customer: created.customer,
        ...(created.sheet_warning ? { sheet_warning: created.sheet_warning } : {}),
        ...(created.calendar_warning ? { calendar_warning: created.calendar_warning } : {}),
      };
    } finally {
      this.resolvingCalendarImportIds.delete(id);
    }
  }

  async dismissCalendarLessonImport(id: number): Promise<CalendarLessonImportRecord> {
    if (this.resolvingCalendarImportIds.has(id)) {
      throw new ApiError("אירוע זה נמצא כרגע בעיבוד", 409);
    }
    this.resolvingCalendarImportIds.add(id);
    try {
      const existing = await this.store.getCalendarLessonImport(id);
      if (!existing) throw new ApiError("אירוע היומן הממתין לא נמצא", 404);
      if (existing.status !== "pending_review") {
        throw new ApiError("אירוע זה כבר טופל", 409);
      }
      if (existing.notification_id) {
        await this.store.markNotificationRead(existing.notification_id).catch(() => {});
      }
      return this.store.updateCalendarLessonImportResolution(id, {
        status: "dismissed",
      });
    } finally {
      this.resolvingCalendarImportIds.delete(id);
    }
  }

  async retryCalendarLessonImport(id: number): Promise<{
    outcome: "auto_created" | "pending_review" | "not_lesson";
    import_record: CalendarLessonImportRecord;
    performance?: Performance;
    series?: RecurringLessonSeries;
    performances_created?: number;
    sheet_warning?: string;
    calendar_warning?: string;
  }> {
    if (!this.calendarLessonExtractor.enabled) {
      throw new ApiError("שירות Gemini AI אינו מוגדר בשרת (חסר GEMINI_API_KEY)", 400);
    }
    if (this.resolvingCalendarImportIds.has(id)) {
      throw new ApiError("אירוע זה נמצא כרגע בעיבוד", 409);
    }
    this.resolvingCalendarImportIds.add(id);
    try {
      const existing = await this.store.getCalendarLessonImport(id);
      if (!existing) throw new ApiError("אירוע היומן הממתין לא נמצא", 404);
      if (existing.status !== "pending_review") {
        throw new ApiError("אירוע זה כבר טופל", 409);
      }
      const [cfg, customers, performances, recurringSeries] = await Promise.all([
        this.store.loadRuntimeConfig(),
        this.store.listCustomers(),
        this.store.listPerformances(),
        this.store.listRecurringSeries(),
      ]);

      // Reconstruct the GoogleCalendarRemoteEvent from the persisted record for AI re-extraction.
      let start: GoogleCalendarRemoteEvent["start"] = null;
      let end: GoogleCalendarRemoteEvent["end"] = null;
      if (existing.event_date && existing.event_time) {
        const startMs = localIsoToUtcMs(
          `${existing.event_date}T${existing.event_time}:00`,
          this.store.tz,
        );
        const durMin = existing.duration_minutes ?? 45;
        if (Number.isFinite(startMs)) {
          start = { dateTime: new Date(startMs).toISOString(), timeZone: this.store.tz };
          end = {
            dateTime: new Date(startMs + durMin * 60_000).toISOString(),
            timeZone: this.store.tz,
          };
        }
      } else if (existing.event_date) {
        start = { date: existing.event_date };
        end = { date: shiftIsoDate(existing.event_date, 1) };
      }

      const persistedRecurrence = existing.is_recurring
        ? existing.recurrence_rule
          ? existing.recurrence_rule.split("\n").map((s) => s.trim()).filter(Boolean)
          : ["RRULE:FREQ=WEEKLY"]
        : null;

      const syntheticEvent: GoogleCalendarRemoteEvent = {
        id: existing.google_event_id,
        status: "confirmed",
        updated: existing.remote_updated_at,
        summary: existing.event_summary,
        description: existing.event_description,
        location: existing.event_location,
        recurrence: persistedRecurrence && persistedRecurrence.length > 0 ? persistedRecurrence : null,
        start,
        end,
        crmPerformanceId: null,
      };

      const res = await this.processInboundCalendarEvent(
        syntheticEvent,
        existing,
        cfg,
        customers,
        performances,
        recurringSeries,
      );
      return {
        outcome: res.outcome,
        import_record: res.record,
        ...(res.createdPerformance ? { performance: res.createdPerformance } : {}),
        ...(res.createdSeries ? { series: res.createdSeries } : {}),
        ...(res.performancesCreated !== undefined
          ? { performances_created: res.performancesCreated }
          : {}),
        ...(res.sheetWarning ? { sheet_warning: res.sheetWarning } : {}),
        ...(res.calendarWarning ? { calendar_warning: res.calendarWarning } : {}),
      };
    } finally {
      this.resolvingCalendarImportIds.delete(id);
    }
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
      `[calendar] manual sync (force=${force}, include_past=${includePast}): pulled_updated=${pullRes.pulledUpdated} pulled_canceled=${pullRes.pulledCanceled} pulled_blocked=${pullRes.pulledBlocked} pulled_created=${pullRes.pulledCreated} pulled_pending_review=${pullRes.pulledPendingReview} created=${created} updated=${updated} deleted=${deleted} failed=${failed} synced=${syncedTotal}/${active.length}`,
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
      pulled_created: pullRes.pulledCreated,
      pulled_pending_review: pullRes.pulledPendingReview,
      ...(firstWarning ? { warning: firstWarning } : {}),
    };
  }

  // ------------------------------------------------------------ performances
  async listPerformances(filters: PerformanceListFilters = {}): Promise<Performance[]> {
    await this.store.ensureSeriesHorizon();
    await this.store.autoCompletePastPerformances();
    return this.store.listPerformances(filters);
  }

  async getPerformance(id: number): Promise<Performance> {
    return this.store.getPerformance(id);
  }

  private async withReceiptResolutionLock<T>(
    docId: number | null,
    fn: () => Promise<T>,
  ): Promise<T> {
    if (docId === null) return fn();
    if (this.resolvingReceiptIds.has(docId)) {
      throw new ApiError("הקבלה כבר נמצאת בעיבוד – אנא המתן רגע", 409);
    }
    this.resolvingReceiptIds.add(docId);
    try {
      return await fn();
    } finally {
      this.resolvingReceiptIds.delete(docId);
    }
  }

  private async findAutoSettlePendingReceipt(
    customerId: number,
    eventDate: string,
    priceIls: number | null,
  ): Promise<SumitReceiptRecord | null> {
    const [customer, pending] = await Promise.all([
      this.store.getCustomer(customerId),
      this.store.listSumitReceipts("pending_review"),
    ]);
    if ((customer.prepaid_lesson_credits ?? 0) > 0) return null;
    const matching = findPendingReceiptsForCustomer(pending, customer).filter(
      (r) => !this.resolvingReceiptIds.has(r.doc_id),
    );
    if (matching.length === 0) return null;
    const effectivePrice =
      priceIls !== null && priceIls > 0
        ? priceIls
        : customer.lesson_default_price_ils !== undefined &&
            customer.lesson_default_price_ils !== null &&
            customer.lesson_default_price_ils > 0
          ? customer.lesson_default_price_ils
          : null;
    const eligible = matching.filter((r) => {
      const assessment = assessPendingReceiptForLesson(r, {
        lessonPriceIls: effectivePrice,
        customerDefaultPriceIls: customer.lesson_default_price_ils,
      });
      if (assessment.isLikelyBundle) return false;
      if (effectivePrice !== null && assessment.priceMismatch) return false;
      if (Math.abs(daysBetweenIso(eventDate, r.doc_date)) > 31) return false;
      return true;
    });
    return eligible.length === 1 ? eligible[0]! : null;
  }

  private async finalizeSettledReceiptAfterLessonCreation(
    perf: Performance,
    settledReceipt: SumitReceiptRecord,
    mode: "approved" | "auto_matched",
    cfg: RuntimeConfig,
  ): Promise<{ receipt: SumitReceiptRecord; sheetWarning?: string }> {
    const amountShekels = Math.abs(settledReceipt.total_agorot) / 100;
    const isManual = isManualReceipt(settledReceipt);
    const receiptLabel = formatReceiptNumberLabel(settledReceipt);
    const sourceLabel = isManual ? "ידנית" : "מ-Sumit";
    const desc = buildSheetRowDescriptor(perf, cfg);
    const sheetCustomer =
      settledReceipt.customer_name || perf.customer_payer_name || perf.customer_name;
    const sheetTab = this.resolveYearTab(settledReceipt.doc_date);
    const sheetRes = await this.syncPaidEventToSheet(perf, cfg, {
      paidDateIso: settledReceipt.doc_date,
      source: receiptToPaymentSource(settledReceipt),
      hasReceipt: true,
      grossAmount: amountShekels,
      customerOverride: sheetCustomer,
    });
    let updatedReceipt: SumitReceiptRecord = settledReceipt;
    if (sheetRes.ok) {
      const synced = await this.store.updateSumitReceiptSheetSync(settledReceipt.doc_id, {
        sheet_synced_at: nowIso(this.store.tz),
        sheet_row_tab: sheetTab,
        sheet_row_customer: sheetCustomer,
        sheet_row_date: desc.date,
        sheet_row_title: desc.title,
      });
      if (synced) updatedReceipt = synced;
    } else if (sheetRes.warning) {
      const synced = await this.store.updateSumitReceiptSheetSync(settledReceipt.doc_id, {
        resolution_note: `${settledReceipt.resolution_note} – אך עדכון האקסל נכשל: ${sheetRes.warning}`,
      });
      if (synced) updatedReceipt = synced;
    }

    console.log(
      `[sumit] settled pending receipt doc_id=${settledReceipt.doc_id} (${mode}) with performance=${perf.id} customer=${perf.customer_id}`,
    );

    if (mode === "auto_matched") {
      await this.store.notify(
        perf.customer_id,
        sheetRes.warning ? "error" : "sumit_matched",
        sheetRes.warning
          ? `קבלה ממתינה ${receiptLabel} (${sourceLabel}, ₪${amountShekels}) שויכה אוטומטית לאירוע החדש, אך עדכון האקסל נכשל: ${sheetRes.warning}`
          : `קבלה ממתינה ${receiptLabel} (${sourceLabel}, ₪${amountShekels}, ${settledReceipt.customer_name || perf.customer_name}) שויכה אוטומטית לאירוע החדש וסומנה כשולמה`,
      );
    }

    return {
      receipt: updatedReceipt,
      ...(sheetRes.warning ? { sheetWarning: sheetRes.warning } : {}),
    };
  }

  async createPerformance(
    data: PerformanceCreateData,
  ): Promise<{
    performance: Performance;
    customer: Customer;
    settled_receipt?: SumitReceiptRecord;
    sheet_warning?: string;
    calendar_warning?: string;
  }> {
    const cfg = await this.store.loadRuntimeConfig();
    const productKey = data.product_key ? data.product_key.trim() : null;
    const eventKind = inferEventKind(productKey, data.event_kind, cfg);
    const targetStatus = data.status ?? "scheduled";
    const targetPaymentStatus = data.payment_status ?? "unpaid";

    let targetReceiptDocId: number | null = null;
    let settleMode: "approved" | "auto_matched" = "approved";
    if (typeof data.settle_sumit_doc_id === "number") {
      targetReceiptDocId = data.settle_sumit_doc_id;
      settleMode = "approved";
    } else if (
      data.settle_sumit_doc_id === undefined &&
      targetStatus !== "canceled" &&
      targetPaymentStatus === "unpaid"
    ) {
      const autoCandidate = await this.findAutoSettlePendingReceipt(
        data.customer_id,
        data.event_date,
        data.price_ils ?? null,
      );
      if (autoCandidate) {
        targetReceiptDocId = autoCandidate.doc_id;
        settleMode = "auto_matched";
      }
    }

    const { result, settledReceipt, sheetWarning } = await this.withReceiptResolutionLock(
      targetReceiptDocId,
      async () => {
        const created = await this.store.createPerformance(
          {
            ...data,
            settle_sumit_doc_id: targetReceiptDocId,
            settle_sumit_mode: settleMode,
          },
          cfg,
        );
        let warning: string | undefined;
        let finalReceipt: SumitReceiptRecord | undefined;

        if (created.settledReceipt) {
          const settled = await this.finalizeSettledReceiptAfterLessonCreation(
            created.performance,
            created.settledReceipt,
            settleMode,
            cfg,
          );
          finalReceipt = settled.receipt;
          warning = settled.sheetWarning;
        } else if (
          created.performance.status !== "canceled" &&
          (created.performance.payment_status ?? "unpaid") === "unpaid"
        ) {
          // Performances & ad-hoc lessons sync immediately to the Income Sheet as unpaid ("טרם").
          warning = await this.syncNewUnpaidEventToSheet(created.performance, cfg);
        } else if (
          created.performance.status !== "canceled" &&
          created.performance.payment_status === "paid" &&
          created.performance.payment_source !== "bundle"
        ) {
          const source: PaymentSource =
            created.performance.payment_source && created.performance.payment_source !== "none"
              ? created.performance.payment_source
              : "manual";
          if (this.isInstallmentEvent(created.performance)) {
            const insts = created.performance.payment_installments ?? [];
            const warnings: string[] = [];
            for (let i = 0; i < insts.length; i += 1) {
              const inst = insts[i]!;
              const res = await this.syncPaidInstallmentToSheet(
                created.performance,
                inst,
                null,
                i,
                insts.length,
                cfg,
                {
                  paidDateIso: inst.paid_at || created.performance.paid_at || todayIso(this.store.tz),
                  source,
                },
              );
              if (res.warning) warnings.push(res.warning);
            }
            await this.store.updatePerformanceSheetSync(created.performance.id, {
              sheet_synced_at: nowIso(this.store.tz),
              sheet_row_tab: null,
              sheet_row_customer: null,
              sheet_row_date: null,
              sheet_row_title: null,
            });
            warning = warnings.length > 0 ? warnings.join(" | ") : undefined;
          } else {
            const res = await this.syncPaidEventToSheet(created.performance, cfg, {
              paidDateIso: created.performance.paid_at || todayIso(this.store.tz),
              source,
            });
            warning = res.warning;
          }
        }
        return { result: created, settledReceipt: finalReceipt, sheetWarning: warning };
      },
    );

    const calRes = await this.syncPerformanceToGoogleCalendar(result.performance, cfg);
    return {
      performance: await this.store.getPerformance(result.performance.id),
      customer: result.customer,
      ...(settledReceipt ? { settled_receipt: settledReceipt } : {}),
      ...(sheetWarning ? { sheet_warning: sheetWarning } : {}),
      ...(calRes.warning ? { calendar_warning: calRes.warning } : {}),
    };
  }

  async updatePerformance(
    id: number,
    data: PerformanceUpdateData,
  ): Promise<
    Performance & {
      sheet_warning?: string;
      calendar_warning?: string;
      refunded_credit?: boolean;
    }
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
    const unpaidLocators = this.unpaidLocatorsOf(deleted, cfg);
    let sheetWarning: string | undefined;
    if (this.incomeSheet.enabled && unpaidLocators.length > 0) {
      try {
        await this.incomeSheet.deleteMatchingRows(unpaidLocators);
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
    options?: { syncInBackground?: boolean },
  ): Promise<{
    series: RecurringLessonSeries;
    performances: Performance[];
    customer: Customer;
    settled_receipt?: SumitReceiptRecord;
    sheet_warning?: string;
    calendar_warning?: string;
  }> {
    const cfg = await this.store.loadRuntimeConfig();
    const defaultLessonKey =
      data.product_key ??
      (cfg.products.vocal_lesson
        ? "vocal_lesson"
        : cfg.productOrder.find((k) => cfg.products[k]?.kind === "lesson") ?? null);

    let targetReceiptDocId: number | null = null;
    let settleMode: "approved" | "auto_matched" = "approved";
    if (typeof data.settle_sumit_doc_id === "number") {
      targetReceiptDocId = data.settle_sumit_doc_id;
      settleMode = "approved";
    } else if (data.settle_sumit_doc_id === undefined) {
      const weekday = data.weekday !== undefined ? data.weekday : isoWeekday(data.start_date);
      const firstOffset = (weekday - isoWeekday(data.start_date) + 7) % 7;
      const firstDate = shiftIsoDate(data.start_date, firstOffset);
      const autoCandidate = await this.findAutoSettlePendingReceipt(
        data.customer_id,
        firstDate,
        data.price_ils ?? null,
      );
      if (autoCandidate) {
        targetReceiptDocId = autoCandidate.doc_id;
        settleMode = "auto_matched";
      }
    }

    const { result, settledReceipt, sheetWarning: receiptSheetWarning } =
      await this.withReceiptResolutionLock(targetReceiptDocId, async () => {
        const created = await this.store.createRecurringSeries(
          {
            ...data,
            product_key: defaultLessonKey,
            settle_sumit_doc_id: targetReceiptDocId,
            settle_sumit_mode: settleMode,
          },
          cfg,
        );
        let warning: string | undefined;
        let finalReceipt: SumitReceiptRecord | undefined;

        if (created.settledReceipt && created.performances.length > 0) {
          const settled = await this.finalizeSettledReceiptAfterLessonCreation(
            created.performances[0]!,
            created.settledReceipt,
            settleMode,
            cfg,
          );
          finalReceipt = settled.receipt;
          if (settled.sheetWarning) warning = settled.sheetWarning;
        }
        return { result: created, settledReceipt: finalReceipt, sheetWarning: warning };
      });

    const runSync = async (): Promise<{
      sheetWarning?: string;
      calendarWarning?: string;
    }> => {
      let sWarning = receiptSheetWarning;
      if (this.incomeSheet.enabled) {
        const rollingEnd = shiftIsoDate(todayIso(this.store.tz), REPEATING_SHEET_ROLLING_DAYS);
        for (const p of result.performances) {
          if (p.event_date <= rollingEnd && (p.payment_status ?? "unpaid") === "unpaid") {
            const w = await this.syncNewUnpaidEventToSheet(p, cfg);
            if (w && !sWarning) {
              sWarning = w;
              break;
            }
          }
        }
      }
      let cWarning: string | undefined;
      if (this.googleCalendar.enabled && result.performances.length > 0) {
        const calResults = await mapWithConcurrency(
          result.performances,
          SERIES_CALENDAR_CONCURRENCY,
          (p) => this.syncPerformanceToGoogleCalendar(p, cfg),
        );
        cWarning = calResults.find((r) => Boolean(r.warning))?.warning;
      }
      return { sheetWarning: sWarning, calendarWarning: cWarning };
    };

    if (options?.syncInBackground) {
      if (this.incomeSheet.enabled || this.googleCalendar.enabled) {
        this.enqueueSeriesBackgroundSync(
          `create series #${result.series.id} (${result.performances.length} occurrences)`,
          async () => {
            await runSync();
          },
        );
      }
      return {
        series: result.series,
        performances: result.performances,
        customer: result.customer,
        ...(settledReceipt ? { settled_receipt: settledReceipt } : {}),
        ...(receiptSheetWarning ? { sheet_warning: receiptSheetWarning } : {}),
      };
    }

    const { sheetWarning, calendarWarning } = await runSync();
    const freshPerformances =
      this.googleCalendar.enabled || this.incomeSheet.enabled
        ? await Promise.all(result.performances.map((p) => this.store.getPerformance(p.id)))
        : result.performances;
    return {
      series: result.series,
      performances: freshPerformances,
      customer: result.customer,
      ...(settledReceipt ? { settled_receipt: settledReceipt } : {}),
      ...(sheetWarning ? { sheet_warning: sheetWarning } : {}),
      ...(calendarWarning ? { calendar_warning: calendarWarning } : {}),
    };
  }

  async updateRecurringSeriesFromDate(
    seriesId: number,
    fromDate: string,
    data: RecurringSeriesUpdateFromDateData,
    options?: { syncInBackground?: boolean },
  ): Promise<{
    series: RecurringLessonSeries;
    updatedCount: number;
    sheet_warning?: string;
    calendar_warning?: string;
  }> {
    const cfg = await this.store.loadRuntimeConfig();
    const { series, updatedPerformances, previousSnapshots, removedPerformances } =
      await this.store.updateRecurringSeriesFromDate(seriesId, fromDate, data, cfg);

    const runSync = async (): Promise<{
      sheetWarning?: string;
      calendarWarning?: string;
    }> => {
      let sWarning: string | undefined;
      for (const next of updatedPerformances) {
        const prev = previousSnapshots.get(next.id);
        if (prev) {
          const w = await this.syncEditedEventToSheet(prev, next, cfg);
          if (w && !sWarning) sWarning = w;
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
            const w = await this.recordSheetWarning(
              series.customer_id,
              "הסרת אירועים שקוצרו בסדרה",
              err,
            );
            if (!sWarning) sWarning = w;
          }
        }
      }
      if (this.incomeSheet.enabled && !sWarning) {
        const rollingEnd = shiftIsoDate(todayIso(this.store.tz), REPEATING_SHEET_ROLLING_DAYS);
        for (const p of updatedPerformances) {
          if (
            !p.sheet_synced_at &&
            p.event_date <= rollingEnd &&
            (p.payment_status ?? "unpaid") === "unpaid"
          ) {
            const w = await this.syncNewUnpaidEventToSheet(p, cfg);
            if (w && !sWarning) {
              sWarning = w;
              break;
            }
          }
        }
      }

      let cWarning: string | undefined;
      if (this.googleCalendar.enabled) {
        const toDelete = removedPerformances.filter((p) => Boolean(p.google_event_id));
        if (toDelete.length > 0) {
          const deleteWarnings = await mapWithConcurrency(
            toDelete,
            SERIES_CALENDAR_CONCURRENCY,
            (p) =>
              this.deleteCalendarEventById(
                p.google_event_id!,
                series.customer_id,
                `הסרת אירוע שקוצר בסדרה (${series.customer_name})`,
              ),
          );
          cWarning = deleteWarnings.find((w): w is string => Boolean(w));
        }
        if (!cWarning && updatedPerformances.length > 0) {
          const calResults = await mapWithConcurrency(
            updatedPerformances,
            SERIES_CALENDAR_CONCURRENCY,
            (p) => this.syncPerformanceToGoogleCalendar(p, cfg),
          );
          cWarning = calResults.find((r) => Boolean(r.warning))?.warning;
        }
      }
      return { sheetWarning: sWarning, calendarWarning: cWarning };
    };

    if (options?.syncInBackground) {
      if (this.incomeSheet.enabled || this.googleCalendar.enabled) {
        this.enqueueSeriesBackgroundSync(
          `update series #${series.id} (${updatedPerformances.length} updated, ${removedPerformances.length} removed)`,
          async () => {
            await runSync();
          },
        );
      }
      return {
        series,
        updatedCount: updatedPerformances.length,
      };
    }

    const { sheetWarning, calendarWarning } = await runSync();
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
    options?: { syncInBackground?: boolean },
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

    const runSync = async (): Promise<{
      sheetWarning?: string;
      calendarWarning?: string;
    }> => {
      let sWarning: string | undefined;
      if (this.incomeSheet.enabled && canceledPerformances.length > 0) {
        const locators = canceledPerformances
          .filter((p) => (p.payment_status ?? "unpaid") === "unpaid")
          .map((p) => this.locatorOf(p, cfg))
          .filter((l): l is SheetRowLocator => l !== null);
        if (locators.length > 0) {
          try {
            await this.incomeSheet.deleteMatchingRows(locators);
          } catch (err) {
            sWarning = await this.recordSheetWarning(
              series.customer_id,
              `הסרת אירועים שנמחקו של ${series.customer_name}`,
              err,
            );
          }
        }
      }
      let cWarning: string | undefined;
      if (this.googleCalendar.enabled && canceledPerformances.length > 0) {
        const toDelete = canceledPerformances.filter((p) => Boolean(p.google_event_id));
        if (toDelete.length > 0) {
          const deleteWarnings = await mapWithConcurrency(
            toDelete,
            SERIES_CALENDAR_CONCURRENCY,
            (p) =>
              this.deleteCalendarEventById(
                p.google_event_id!,
                series.customer_id,
                `הסרת אירוע שנמחק בסדרה (${series.customer_name})`,
              ),
          );
          cWarning = deleteWarnings.find((w): w is string => Boolean(w));
        }
      }
      return { sheetWarning: sWarning, calendarWarning: cWarning };
    };

    if (options?.syncInBackground) {
      if (this.incomeSheet.enabled || this.googleCalendar.enabled) {
        this.enqueueSeriesBackgroundSync(
          `cancel series #${series.id} (${canceledPerformances.length} removed)`,
          async () => {
            await runSync();
          },
        );
      }
      return {
        series,
        canceledCount: canceledPerformances.length,
        refundedCredits,
      };
    }

    const { sheetWarning, calendarWarning } = await runSync();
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
    if (input.payment_status === "partially_paid") {
      throw new ApiError("לרישום תשלום חלקי יש לשייך קבלה מתאימה (במסך קבלות והתאמות)", 400);
    }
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
      if (input.payment_status !== "paid") {
        await this.store.deleteAllPerformanceReceiptPayments(id, conn);
      }
      const paidAmount =
        input.payment_status === "paid"
          ? lockedPrev.price_ils ?? lockedPrev.paid_amount_ils ?? null
          : 0;
      const updated = await this.store.markPerformancePayment(
        id,
        {
          payment_status: input.payment_status,
          payment_source: source,
          paid_at: paidAt,
          paid_amount_ils: paidAmount,
          clear_payment_links: input.payment_status !== "paid",
        },
        conn,
      );
      return { prev: lockedPrev, next: updated, refundedCredit: shouldRefund };
    });

    let sheetWarning: string | undefined;
    if (this.isInstallmentEvent(next)) {
      if (next.status !== "canceled") {
        sheetWarning = await this.syncPaymentStatusTransitionToSheet(prev, next, cfg);
      }
    } else if (input.payment_status === "paid" && source !== "bundle" && next.status !== "canceled") {
      const remainingToSettle =
        prev.payment_status === "partially_paid" ? getRemainingBalanceIls(prev) : undefined;
      const res = await this.syncPaidEventToSheet(prev, cfg, {
        paidDateIso: paidAt!,
        source,
        ...(remainingToSettle !== undefined ? { grossAmount: remainingToSettle } : {}),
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

  async updateInstallmentPayment(
    performanceId: number,
    installmentId: number,
    input: { payment_status: PaymentStatus; payment_source?: PaymentSource; paid_at?: string | null },
  ): Promise<Performance & { sheet_warning?: string; calendar_warning?: string }> {
    if (input.payment_status === "partially_paid") {
      throw new ApiError("לא ניתן לסמן תשלום מפוצל בודד כשולם חלקית", 400);
    }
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

    const { prev, next } = await this.store.withTransaction(async (conn) => {
      const lockedPrev = await this.store.getPerformanceForUpdate(performanceId, conn);
      const updated = await this.store.markInstallmentPayment(
        performanceId,
        installmentId,
        {
          payment_status: input.payment_status,
          payment_source: source,
          paid_at: paidAt,
          clear_payment_links: input.payment_status !== "paid",
        },
        conn,
      );
      return { prev: lockedPrev, next: updated };
    });

    let sheetWarning: string | undefined;
    if (next.status !== "canceled") {
      sheetWarning = await this.syncPaymentStatusTransitionToSheet(prev, next, cfg);
    }

    let calendarWarning: string | undefined;
    if (this.googleCalendar.enabled && next.status !== "canceled" && next.google_event_id) {
      const calRes = await this.syncPerformanceToGoogleCalendar(next, cfg);
      calendarWarning = calRes.warning;
    }

    const fresh = await this.store.getPerformance(performanceId);
    return {
      ...fresh,
      ...(sheetWarning ? { sheet_warning: sheetWarning } : {}),
      ...(calendarWarning ? { calendar_warning: calendarWarning } : {}),
    };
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
    installmentId?: number | null,
  ): Promise<Performance> {
    return this.store.markPerformanceReminderSent(performanceId, phase, installmentId);
  }

  async dismissPaymentReminder(
    performanceId: number,
    installmentId?: number | null,
  ): Promise<Performance> {
    return this.store.dismissPerformanceReminder(performanceId, installmentId);
  }

  async snoozePaymentReminder(
    performanceId: number,
    untilIso: string | null,
    installmentId?: number | null,
  ): Promise<Performance> {
    return this.store.snoozePerformanceReminder(performanceId, untilIso, installmentId);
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
          const refundText = `התקבל זיכוי מ-Sumit (${receiptLabel}) על סך ₪${amountShekels} מ-${receipt.customer || "לקוח"} – לטיפול ידני`;
          const refundNotifId = await this.store.notifyWithId(
            null,
            "sumit_refund",
            refundText,
          );
          await this.dispatchNotificationSink({
            notificationId: refundNotifId,
            kind: "sumit_refund",
            title: `זיכוי מ-Sumit (₪${amountShekels})`,
            body: refundText,
            customerId: null,
            actionUrl: "/?sumitReview=1",
            tag: `crm-sumit-refund-${receipt.doc_id}`,
            dedupeKey: `sumit_refund:${receipt.doc_id}`,
          });
          ingested += 1;
          refunds += 1;
          continue;
        }

        const paymentRequest = isPaymentRequestDoc(receipt);
        const openUnpaid = await this.store.listPerformances({ openForPayment: true });
        const det = findDeterministicMatch(receipt, customers, openUnpaid);

        if (det.matched && det.performance) {
          if (paymentRequest) {
            await this.autoMatchSumitPaymentRequestEvents(receipt, [det.performance], cfg, {
              source: "deterministic",
              reason: det.reason,
            });
          } else {
            await this.autoMatchSumitReceiptEvents(receipt, [det.performance], cfg, {
              source: "deterministic",
              reason: det.reason,
              installmentId: det.installment_id ?? null,
            });
          }
          ingested += 1;
          autoMatched += 1;
          continue;
        }

        // Ambiguous, bundle/כרטיסייה, parent-name variant, or unmatched -> ask Gemini AI.
        // If AI returns a high-confidence `match_events` whose event prices sum to the document amount
        // (or matches a single pre-split installment for a receipt), auto-match without requiring manual
        // approval; otherwise queue for review.
        const { suggestion: aiSuggestion, error: aiError } = await runReceiptAiCorrelator(
          this.aiCorrelator,
          receipt,
          customers,
          openUnpaid,
          cfg,
        );
        if (
          aiSuggestion &&
          aiSuggestion.action === "match_events" &&
          aiSuggestion.confidence === "high" &&
          aiSuggestion.performance_ids.length > 0
        ) {
          const freshOpenUnpaid = await this.store.listPerformances({ openForPayment: true });
          const aiAutoMatch = selectHighConfidenceAiAutoMatch(
            receipt,
            aiSuggestion,
            freshOpenUnpaid,
          );
          if (aiAutoMatch) {
            if (paymentRequest) {
              await this.autoMatchSumitPaymentRequestEvents(receipt, aiAutoMatch.performances, cfg, {
                source: "ai",
                aiSuggestion,
              });
            } else {
              await this.autoMatchSumitReceiptEvents(receipt, aiAutoMatch.performances, cfg, {
                source: "ai",
                aiSuggestion,
                installmentId: aiAutoMatch.installment_id ?? null,
              });
            }
            ingested += 1;
            autoMatched += 1;
            continue;
          }
        }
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
        const reviewText = paymentRequest
          ? `דרישת תשלום ${receiptLabel} מ-Sumit (₪${amountShekels}, ${receipt.customer || "לקוח"}) ממתינה לבחירת התאמה`
          : `קבלה ${receiptLabel} מ-Sumit (₪${amountShekels}, ${receipt.customer || "לקוח"}) ממתינה לאישור התאמה`;
        const reviewNotifId = await this.store.notifyWithId(
          aiSuggestion?.customer_id ?? det.customer_id,
          "sumit_review",
          reviewText,
        );
        await this.dispatchNotificationSink({
          notificationId: reviewNotifId,
          kind: "sumit_review",
          title: paymentRequest
            ? `דרישת תשלום לאישור מ-Sumit (₪${amountShekels})`
            : `קבלה לאישור מ-Sumit (₪${amountShekels})`,
          body: reviewText,
          customerId: aiSuggestion?.customer_id ?? det.customer_id,
          actionUrl: "/?sumitReview=1",
          tag: `crm-sumit-review-${receipt.doc_id}`,
          dedupeKey: `sumit_review:${receipt.doc_id}`,
        });
        ingested += 1;
        pendingReview += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/ER_DUP_ENTRY|Duplicate entry/i.test(msg)) {
          skipped += 1;
          continue;
        }
        errors += 1;
        console.error(`[sumit] failed to ingest doc_id=${receipt.doc_id}:`, msg);
        const docKindLabel = isPaymentRequestDoc(receipt) ? "דרישת תשלום" : "קבלת";
        const errText = `קליטת ${docKindLabel} Sumit #${receipt.number ?? receipt.doc_id} נכשלה: ${msg}`;
        await this.store.notifyOnceIfUnread(null, "error", errText).catch(() => {});
        await this.dispatchNotificationSink({
          notificationId: 0,
          kind: "error",
          title: isPaymentRequestDoc(receipt)
            ? "שגיאה בקליטת דרישת תשלום מ-Sumit"
            : "שגיאה בקליטת קבלה מ-Sumit",
          body: errText,
          customerId: null,
          actionUrl: "/?sumitReview=1",
          tag: `crm-sumit-error-${receipt.doc_id}`,
        });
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

  private async autoMatchSumitPaymentRequestEvents(
    receipt: IncomingSumitReceipt,
    targets: readonly Performance[],
    cfg: RuntimeConfig,
    origin:
      | { source: "deterministic"; reason: string }
      | { source: "ai"; aiSuggestion: SumitAiSuggestion },
  ): Promise<void> {
    const firstTarget = targets[0]!;
    const amountShekels = Math.abs(receipt.total_agorot) / 100;
    const docLabel = receipt.number ? `#${receipt.number}` : `#${receipt.doc_id}`;
    const aiSuggestion = origin.source === "ai" ? origin.aiSuggestion : null;

    await this.store.withTransaction(async (conn) => {
      for (const target of targets) {
        await this.store.markPerformancePaymentRequest(
          target.id,
          {
            payment_request_doc_id: receipt.doc_id,
            payment_request_doc_number: receipt.number ?? null,
            payment_request_issued_at: receipt.date,
          },
          conn,
        );
      }
    });

    const sheetWarnings: string[] = [];
    let anySheetSynced = false;
    for (const target of targets) {
      const sheetRes = await this.syncPaymentRequestIssuedToSheet(target, cfg, "כן");
      if (sheetRes.ok) anySheetSynced = true;
      if (sheetRes.warning) sheetWarnings.push(sheetRes.warning);
    }
    const sheetSyncedAt = anySheetSynced ? nowIso(this.store.tz) : null;
    const sheetWarning = sheetWarnings.length > 0 ? sheetWarnings.join(" · ") : undefined;

    let baseNote: string;
    if (origin.source === "deterministic") {
      baseNote = `דרישת תשלום הותאמה אוטומטית (${origin.reason})`;
    } else {
      const aiReasonSuffix = origin.aiSuggestion.reason.trim()
        ? `: ${origin.aiSuggestion.reason.trim()}`
        : "";
      baseNote =
        targets.length > 1
          ? `דרישת תשלום הותאמה אוטומטית ע״י AI ל-${targets.length} מפגשים (ודאות גבוהה${aiReasonSuffix})`
          : `דרישת תשלום הותאמה אוטומטית ע״י AI (ודאות גבוהה${aiReasonSuffix})`;
    }
    const resolutionNote = sheetWarning
      ? `${baseNote} – אך עדכון האקסל נכשל: ${sheetWarning}`
      : baseNote;

    const firstDesc = buildSheetRowDescriptor(firstTarget, cfg);
    const firstTab = firstTarget.sheet_row_tab || firstDesc.year || this.resolveYearTab(firstTarget.event_date);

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
      matched_customer_id: firstTarget.customer_id,
      matched_performance_ids: targets.map((t) => t.id),
      ai_suggestion: aiSuggestion,
      resolution_note: resolutionNote,
      resolution_action: "match_events",
      bundle_lesson_count: null,
      sheet_synced_at: sheetSyncedAt,
      sheet_row_tab: sheetSyncedAt ? firstTab : null,
      sheet_row_customer: sheetSyncedAt ? (firstTarget.sheet_row_customer || firstDesc.customer) : null,
      sheet_row_date: sheetSyncedAt ? (firstTarget.sheet_row_date || firstDesc.date) : null,
      sheet_row_title: sheetSyncedAt ? (firstTarget.sheet_row_title || firstDesc.title) : null,
      resolved_at: nowIso(this.store.tz),
    });

    const matchedKind = sheetWarning ? "error" : "sumit_matched";
    const matchOrigin = origin.source === "ai" ? "הותאמה אוטומטית ע״י AI" : "הותאמה אוטומטית";
    const matchedText = sheetWarning
      ? `דרישת תשלום ${docLabel} מ-Sumit (₪${amountShekels}) קושרה ב-CRM, אך עדכון האקסל נכשל: ${sheetWarning}`
      : targets.length > 1
        ? `דרישת תשלום ${docLabel} מ-Sumit (₪${amountShekels}, ${receipt.customer || firstTarget.customer_name}) ${matchOrigin} ל-${targets.length} מפגשים וסומנה 'כן' באקסל`
        : `דרישת תשלום ${docLabel} מ-Sumit (₪${amountShekels}, ${receipt.customer || firstTarget.customer_name}) ${matchOrigin} וסומנה 'כן' באקסל`;
    const matchedNotifId = await this.store.notifyWithId(
      firstTarget.customer_id,
      matchedKind,
      matchedText,
    );
    await this.dispatchNotificationSink({
      notificationId: matchedNotifId,
      kind: matchedKind,
      title: sheetWarning
        ? `שגיאה בעדכון אקסל לדרישת תשלום (₪${amountShekels})`
        : `דרישת תשלום סומנה: ₪${amountShekels} · ${receipt.customer || firstTarget.customer_name}`,
      body: matchedText,
      customerId: firstTarget.customer_id,
      actionUrl: `/?customer=${firstTarget.customer_id}`,
      tag: `crm-sumit-matched-${receipt.doc_id}`,
      dedupeKey: `sumit_matched:${receipt.doc_id}`,
    });
  }

  private async autoMatchSumitReceiptEvents(
    receipt: IncomingSumitReceipt,
    targets: readonly Performance[],
    cfg: RuntimeConfig,
    origin:
      | { source: "deterministic"; reason: string; installmentId?: number | null }
      | { source: "ai"; aiSuggestion: SumitAiSuggestion; installmentId?: number | null },
  ): Promise<void> {
    const firstTarget = targets[0]!;
    const amountShekels = Math.abs(receipt.total_agorot) / 100;
    const receiptLabel = receipt.number ? `#${receipt.number}` : `#${receipt.doc_id}`;
    const sheetCustomer =
      receipt.customer || firstTarget.customer_payer_name || firstTarget.customer_name;
    const sheetTab = this.resolveYearTab(receipt.date);
    const aiSuggestion = origin.source === "ai" ? origin.aiSuggestion : null;
    const installmentId = origin.installmentId ?? null;

    let sheetSyncedAt: string | null = null;
    let sheetWarning: string | undefined;
    let sheetRowDate: string | null = null;
    let sheetRowTitle: string | null = null;
    let resolutionAction: "match_events" | "partial_payment" = "match_events";
    let matchedInstallmentNoteSuffix = "";

    if (targets.length === 1) {
      const target = firstTarget;
      const desc = buildSheetRowDescriptor(target, cfg);

      if (installmentId !== null && this.isInstallmentEvent(target)) {
        const prevAllInsts = target.payment_installments ?? [];
        const instIdx = prevAllInsts.findIndex((i) => i.id === installmentId);
        const prevInst = instIdx >= 0 ? prevAllInsts[instIdx]! : null;
        const updatedPerf = await this.store.markInstallmentPayment(target.id, installmentId, {
          payment_status: "paid",
          payment_source: "sumit",
          paid_at: receipt.date,
          sumit_doc_id: receipt.doc_id,
          sumit_doc_number: receipt.number ?? null,
        });
        const nextInst =
          updatedPerf.payment_installments?.find((i) => i.id === installmentId) ?? prevInst;
        const remainingAfter = getRemainingBalanceIls(updatedPerf) ?? 0;
        const isStillPartial =
          updatedPerf.payment_status === "partially_paid" && remainingAfter > 0.005;
        if (isStillPartial) {
          resolutionAction = "partial_payment";
        }
        const instLabel = prevInst?.label?.trim() ? ` (${prevInst.label.trim()})` : "";
        matchedInstallmentNoteSuffix = isStillPartial
          ? ` · תשלום מפוצל${instLabel}, נותרה יתרה ₪${remainingAfter}`
          : ` · השלמת תשלום מפוצל${instLabel}`;

        if (this.incomeSheet.enabled && nextInst && instIdx >= 0) {
          const sheetResult = await this.syncPaidInstallmentToSheet(
            updatedPerf,
            nextInst,
            prevInst,
            instIdx,
            prevAllInsts.length,
            cfg,
            {
              paidDateIso: receipt.date,
              source: "sumit",
              hasReceipt: true,
              grossAmount: amountShekels,
              customerOverride: sheetCustomer,
            },
          );
          if (sheetResult.ok) {
            sheetSyncedAt = nowIso(this.store.tz);
            sheetRowDate = desc.date;
            sheetRowTitle = buildInstallmentSheetTitle(
              desc.title,
              nextInst,
              instIdx,
              prevAllInsts.length,
            );
          }
          sheetWarning = sheetResult.warning;
        }
      } else if (this.isInstallmentEvent(target)) {
        // Full remaining installment sum settled in a single receipt: write consolidated paid row FIRST,
        // then mutate DB and clean up unpaid "טרם" rows.
        const unpaidInsts = (target.payment_installments ?? []).filter(
          (i) => i.payment_status === "unpaid",
        );
        const unpaidLocators = this.unpaidLocatorsOf(target, cfg);
        let consolidatedRowAppended = false;
        if (this.incomeSheet.enabled) {
          try {
            await this.incomeSheet.appendPaidRow({
              tab: sheetTab,
              receivedText: formatSheetDate(receipt.date),
              customer: sheetCustomer,
              grossAmount: amountShekels,
              netAmount: amountShekels,
              receiptIssued: "כן",
              title: desc.title,
              eventDate: desc.date,
              ...(target.payment_request_doc_id ? { preservedColF: "כן" } : {}),
            });
            consolidatedRowAppended = true;
            sheetSyncedAt = nowIso(this.store.tz);
            sheetRowDate = desc.date;
            sheetRowTitle = desc.title;
            this.sheetSweepBackoffUntilMs = 0;
          } catch (err) {
            sheetWarning = await this.recordSheetWarning(
              target.customer_id,
              "עדכון אקסל ההכנסות לאחר איחוד תשלומים מפוצלים",
              err,
            );
          }
        }
        await this.store.markPerformancePayment(target.id, {
          payment_status: "paid",
          payment_source: "sumit",
          paid_at: receipt.date,
          paid_amount_ils: target.price_ils ?? amountShekels,
          sumit_doc_id: receipt.doc_id,
          sumit_doc_number: receipt.number ?? null,
          ...(consolidatedRowAppended && unpaidInsts.length > 1
            ? { sheet_consolidated_by_doc_id: receipt.doc_id }
            : {}),
        });
        if (consolidatedRowAppended) {
          if (unpaidLocators.length > 0) {
            try {
              await this.incomeSheet.deleteMatchingRows(unpaidLocators);
            } catch (err) {
              sheetWarning = await this.recordSheetWarning(
                target.customer_id,
                "הסרת שורות 'טרם' הישנות לאחר איחוד תשלומים מפוצלים (השורה המשולמת נוספה בהצלחה)",
                err,
              );
            }
          }
          for (const inst of unpaidInsts) {
            await this.store.updateInstallmentSheetSync(inst.id, {
              sheet_synced_at: null,
              sheet_row_tab: null,
              sheet_row_customer: null,
              sheet_row_date: null,
              sheet_row_title: null,
            });
          }
        }
      } else {
        await this.store.markPerformancePayment(target.id, {
          payment_status: "paid",
          payment_source: "sumit",
          paid_at: receipt.date,
          paid_amount_ils: target.price_ils ?? amountShekels,
          sumit_doc_id: receipt.doc_id,
          sumit_doc_number: receipt.number ?? null,
        });
        const sheetResult = await this.syncPaidEventToSheet(target, cfg, {
          paidDateIso: receipt.date,
          source: "sumit",
          grossAmount: amountShekels,
          customerOverride: sheetCustomer,
        });
        if (sheetResult.ok) {
          sheetSyncedAt = nowIso(this.store.tz);
          sheetRowDate = desc.date;
          sheetRowTitle = desc.title;
        }
        sheetWarning = sheetResult.warning;
      }
    } else {
      await this.store.withTransaction(async (conn) => {
        for (const target of targets) {
          await this.store.markPerformancePayment(
            target.id,
            {
              payment_status: "paid",
              payment_source: "sumit",
              paid_at: receipt.date,
              sumit_doc_id: receipt.doc_id,
              sumit_doc_number: receipt.number ?? null,
              sheet_consolidated_by_doc_id: receipt.doc_id,
            },
            conn,
          );
        }
      });

      const paidDateFormatted = formatSheetDate(receipt.date);
      const defaultItemTitle =
        aiSuggestion?.sheet_title?.trim() ||
        receipt.items.map((i) => i.name).filter(Boolean).join(" + ") ||
        receipt.description ||
        "הכנסה מ-Sumit";
      const consolidatedTitle = (
        aiSuggestion?.sheet_title?.trim() ||
        `${defaultItemTitle} (${targets.length} מפגשים – ${firstTarget.customer_name})`
      ).slice(0, 255);
      const hasPaymentRequest = targets.some((t) => Boolean(t.payment_request_doc_id));

      if (this.incomeSheet.enabled) {
        const locators = targets
          .map((e) => this.locatorOf(e, cfg))
          .filter((l): l is SheetRowLocator => l !== null);
        try {
          await this.incomeSheet.appendPaidRow({
            tab: sheetTab,
            receivedText: paidDateFormatted,
            customer: sheetCustomer,
            grossAmount: amountShekels,
            netAmount: amountShekels,
            receiptIssued: "כן",
            title: consolidatedTitle,
            eventDate: paidDateFormatted,
            ...(hasPaymentRequest ? { preservedColF: "כן" } : {}),
          });
          sheetSyncedAt = nowIso(this.store.tz);
          sheetRowDate = paidDateFormatted;
          sheetRowTitle = consolidatedTitle;
          this.sheetSweepBackoffUntilMs = 0;
        } catch (err) {
          sheetWarning = await this.recordSheetWarning(
            firstTarget.customer_id,
            "כתיבת שורה מאוחדת לאקסל ההכנסות",
            err,
          );
        }
        if (sheetSyncedAt && locators.length > 0) {
          try {
            await this.incomeSheet.deleteMatchingRows(locators);
          } catch (err) {
            sheetWarning = await this.recordSheetWarning(
              firstTarget.customer_id,
              "הסרת שורות 'טרם' הישנות לאחר איחוד אירועים (השורה המשולמת נוספה בהצלחה)",
              err,
            );
          }
        }
      }
    }

    let baseNote: string;
    if (origin.source === "deterministic") {
      baseNote = `הותאם אוטומטית (${origin.reason})${matchedInstallmentNoteSuffix}`;
    } else {
      const aiReasonSuffix = origin.aiSuggestion.reason.trim()
        ? `: ${origin.aiSuggestion.reason.trim()}`
        : "";
      baseNote =
        targets.length > 1
          ? `הותאם אוטומטית ע״י AI ל-${targets.length} מפגשים (ודאות גבוהה${aiReasonSuffix})`
          : `הותאם אוטומטית ע״י AI (ודאות גבוהה${aiReasonSuffix})${matchedInstallmentNoteSuffix}`;
    }
    const resolutionNote = sheetWarning
      ? `${baseNote} – אך עדכון האקסל נכשל: ${sheetWarning}`
      : baseNote;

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
      matched_customer_id: firstTarget.customer_id,
      matched_performance_ids: targets.map((t) => t.id),
      ai_suggestion: aiSuggestion,
      resolution_note: resolutionNote,
      resolution_action: resolutionAction,
      bundle_lesson_count: null,
      sheet_synced_at: sheetSyncedAt,
      sheet_row_tab: sheetSyncedAt ? sheetTab : null,
      sheet_row_customer: sheetSyncedAt ? sheetCustomer : null,
      sheet_row_date: sheetSyncedAt ? sheetRowDate : null,
      sheet_row_title: sheetSyncedAt ? sheetRowTitle : null,
      resolved_at: nowIso(this.store.tz),
    });

    const matchedKind = sheetWarning ? "error" : "sumit_matched";
    const matchOrigin = origin.source === "ai" ? "הותאמה אוטומטית ע״י AI" : "הותאמה אוטומטית";
    const matchedText = sheetWarning
      ? `קבלה ${receiptLabel} מ-Sumit (₪${amountShekels}) סומנה כשולמה ב-CRM, אך עדכון האקסל נכשל: ${sheetWarning}`
      : targets.length > 1
        ? `קבלה ${receiptLabel} מ-Sumit (₪${amountShekels}, ${receipt.customer || firstTarget.customer_name}) ${matchOrigin} ל-${targets.length} מפגשים וסומנה כשולמה`
        : `קבלה ${receiptLabel} מ-Sumit (₪${amountShekels}, ${receipt.customer || firstTarget.customer_name}) ${matchOrigin} וסומנה כשולמה`;
    const matchedNotifId = await this.store.notifyWithId(
      firstTarget.customer_id,
      matchedKind,
      matchedText,
    );
    await this.dispatchNotificationSink({
      notificationId: matchedNotifId,
      kind: matchedKind,
      title: sheetWarning
        ? `שגיאה בעדכון אקסל לקבלה (₪${amountShekels})`
        : `התקבל תשלום: ₪${amountShekels} · ${receipt.customer || firstTarget.customer_name}`,
      body: matchedText,
      customerId: firstTarget.customer_id,
      actionUrl: `/?customer=${firstTarget.customer_id}`,
      tag: `crm-sumit-matched-${receipt.doc_id}`,
      dedupeKey: `sumit_matched:${receipt.doc_id}`,
    });
  }

  async resolveSumitReceipt(
    docId: number,
    input: {
      action: SumitAiAction;
      customer_id?: number | null;
      performance_ids?: number[];
      partial_payment?: boolean;
      installment_id?: number | null;
      bundle_lesson_count?: number | null;
      sheet_title?: string;
      note?: string;
      allow_overwrite_payment_request?: boolean;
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
      partial_payment?: boolean;
      installment_id?: number | null;
      bundle_lesson_count?: number | null;
      sheet_title?: string;
      note?: string;
      allow_overwrite_payment_request?: boolean;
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
    if (isPaymentRequestDoc(receipt)) {
      return this.resolveSumitPaymentRequestLocked(docId, receipt, cfg, input);
    }

    const amountShekels = Math.abs(receipt.total_agorot) / 100;
    const effectivePaidDate = receipt.payment_date || receipt.doc_date;
    const paidDateFormatted = formatSheetDate(effectivePaidDate);
    const sheetReceivedText = this.receiptSheetReceivedText({
      ...receipt,
      doc_date: effectivePaidDate,
    });
    const resolvedPaymentSource = receiptToPaymentSource(receipt);
    const receiptTab = this.resolveYearTab(effectivePaidDate);
    const defaultItemTitle =
      input.sheet_title?.trim() ||
      receipt.items.map((i) => i.name).filter(Boolean).join(" + ") ||
      receipt.description ||
      (isManualReceipt(receipt) ? "הכנסה מקבלה ידנית" : "הכנסה מ-Sumit");

    if (input.partial_payment && input.action !== "match_events") {
      throw new ApiError("תשלום חלקי נתמך רק בעת שיוך לאירוע או שיעור אחד", 400);
    }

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
            resolution_action: "ignore",
            bundle_lesson_count: null,
            sheet_row_tab: null,
            sheet_row_customer: null,
            sheet_row_date: null,
            sheet_row_title: null,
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
            receivedText: sheetReceivedText,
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
            resolution_action: "append_sheet",
            bundle_lesson_count: null,
            sheet_synced_at: sheetSyncedAt,
            sheet_row_tab: sheetSyncedAt ? receiptTab : null,
            sheet_row_customer: sheetSyncedAt ? receipt.customer_name : null,
            sheet_row_date: sheetSyncedAt ? paidDateFormatted : null,
            sheet_row_title: sheetSyncedAt ? defaultItemTitle : null,
          },
          conn,
        );
      });
    }

    if (input.action === "match_events") {
      const ids = Array.from(new Set(input.performance_ids ?? []));
      if (ids.length === 0) {
        throw new ApiError("יש לבחור לפחות אירוע אחד להתאמה", 400);
      }
      if (input.partial_payment && ids.length !== 1) {
        throw new ApiError("תשלום חלקי נתמך רק בעת שיוך לאירוע או שיעור אחד", 400);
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
        const isInstallments = this.isInstallmentEvent(single);
        const allInstallments = isInstallments ? (single.payment_installments ?? []) : [];
        const unpaidInstallments = allInstallments.filter((i) => i.payment_status === "unpaid");

        let matchedInstallment: PaymentInstallment | null = null;
        if (input.installment_id != null) {
          if (!isInstallments) {
            throw new ApiError("מזהה תשלום מפוצל נתמך רק באירועים עם תשלום מפוצל", 400);
          }
          const found = unpaidInstallments.find((i) => i.id === input.installment_id) ?? null;
          if (!found) {
            throw new ApiError("התשלום המפוצל שנבחר לא נמצא או שכבר שולם", 409);
          }
          matchedInstallment = found;
        } else if (isInstallments && unpaidInstallments.length > 1) {
          matchedInstallment =
            unpaidInstallments.find((i) => Math.abs(i.amount_ils - amountShekels) <= 0.5) ?? null;
        } else if (isInstallments && unpaidInstallments.length === 1) {
          matchedInstallment = unpaidInstallments[0]!;
        }
        const matchedInstallmentIdx = matchedInstallment
          ? allInstallments.findIndex((i) => i.id === matchedInstallment.id)
          : -1;
        const isMultiInstallmentConsolidation =
          isInstallments && !matchedInstallment && unpaidInstallments.length > 1;
        const isInstallmentPartial =
          matchedInstallment !== null && unpaidInstallments.length > 1;

        const desc = buildSheetRowDescriptor(single, cfg);
        const customer =
          receipt.customer_name || single.customer_payer_name || single.customer_name;
        const sheetRowTitle =
          matchedInstallment && matchedInstallmentIdx >= 0
            ? buildInstallmentSheetTitle(
                desc.title,
                matchedInstallment,
                matchedInstallmentIdx,
                allInstallments.length,
              )
            : desc.title;

        const prevStatus = single.payment_status ?? "unpaid";
        const prevPaid = prevStatus === "partially_paid" ? (single.paid_amount_ils ?? 0) : 0;
        const nextPaid = roundIls(prevPaid + amountShekels);
        const adHocNextRemaining =
          single.price_ils !== null ? roundIls(Math.max(0, single.price_ils - nextPaid)) : null;
        const isAdHocPartialSplit =
          !isInstallments &&
          Boolean(input.partial_payment) &&
          (adHocNextRemaining === null || adHocNextRemaining > 0.005);
        const wasAlreadyPartiallyPaid =
          prevStatus === "partially_paid" || (single.partial_payments?.length ?? 0) > 0;

        if (isAdHocPartialSplit) {
          // Ad-hoc manual partial payment on a non-installment event:
          // append a separate paid row for this receipt FIRST (zero data loss),
          // then update (or create) the remaining "טרם" row with the reduced balance.
          const eventTab = desc.year || this.resolveYearTab(single.event_date);
          let sheetSyncedAt: string | null = null;
          let unpaidRowSynced = false;
          let sheetWarning: string | undefined;

          if (this.incomeSheet.enabled) {
            try {
              await this.incomeSheet.appendPaidRow({
                tab: receiptTab,
                receivedText: sheetReceivedText,
                customer,
                grossAmount: amountShekels,
                netAmount: amountShekels,
                receiptIssued: "כן",
                title: desc.title,
                eventDate: desc.date,
                ...(single.payment_request_doc_id ? { preservedColF: "כן" } : {}),
              });
              sheetSyncedAt = nowIso(this.store.tz);
            } catch (err) {
              throw new ApiError(
                `עדכון אקסל ההכנסות נכשל (הקבלה והאירוע לא שונו – ניתן לנסות שוב): ${
                  err instanceof Error ? err.message : String(err)
                }`,
                502,
              );
            }

            try {
              const locator = this.locatorOf(single, cfg);
              const unpaidRowInput = {
                tab: eventTab,
                customer: desc.customer,
                grossAmount: adHocNextRemaining,
                netAmount: adHocNextRemaining,
                title: desc.title,
                eventDate: desc.date,
              };
              let updated = false;
              if (locator) {
                updated = await this.incomeSheet.updateUnpaidRow(locator, unpaidRowInput);
              }
              if (!updated) {
                await this.incomeSheet.appendUnpaidRow(unpaidRowInput);
              }
              unpaidRowSynced = true;
            } catch (err) {
              sheetWarning = await this.recordSheetWarning(
                single.customer_id,
                `עדכון יתרת שורת 'טרם' לאחר תשלום חלקי (השורה המשולמת של ₪${amountShekels} נוספה בהצלחה)`,
                err,
              );
            }
          }

          const defaultPartialNote =
            adHocNextRemaining !== null && single.price_ils !== null
              ? `תשלום חלקי (₪${amountShekels} מתוך ₪${single.price_ils}, נותרה יתרה ₪${adHocNextRemaining})`
              : `תשלום חלקי (₪${amountShekels})`;

          const resolved = await this.store.withTransaction(async (conn) => {
            const locked = await this.store.getSumitReceiptForUpdate(docId, conn);
            if (!locked) throw new ApiError("הקבלה לא נמצאה", 404);
            if (locked.status !== "pending_review") {
              throw new ApiError("הקבלה כבר טופלה בעבר – לא ניתן לבצע שוב כדי למנוע כפילות", 409);
            }
            await this.store.recordPerformanceReceiptPayment(
              {
                performance_id: single.id,
                doc_id: receipt.doc_id,
                doc_number: receipt.doc_number,
                amount_ils: amountShekels,
                paid_at: effectivePaidDate,
                payment_source: resolvedPaymentSource,
              },
              conn,
            );
            await this.store.markPerformancePayment(
              single.id,
              {
                payment_status: "partially_paid",
                payment_source: resolvedPaymentSource,
                paid_at: effectivePaidDate,
                paid_amount_ils: nextPaid,
                sumit_doc_id: receipt.doc_id,
                sumit_doc_number: receipt.doc_number,
              },
              conn,
            );
            if (unpaidRowSynced && sheetSyncedAt) {
              await this.store.updatePerformanceSheetSync(
                single.id,
                {
                  sheet_synced_at: sheetSyncedAt,
                  sheet_row_tab: eventTab,
                  sheet_row_customer: desc.customer,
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
                resolution_note: input.note?.trim() || defaultPartialNote,
                resolution_action: "partial_payment",
                bundle_lesson_count: null,
                sheet_synced_at: sheetSyncedAt,
                sheet_row_tab: sheetSyncedAt ? receiptTab : null,
                sheet_row_customer: sheetSyncedAt ? customer : null,
                sheet_row_date: sheetSyncedAt ? desc.date : null,
                sheet_row_title: sheetSyncedAt ? desc.title : null,
              },
              conn,
            );
          });
          return sheetWarning ? { ...resolved, sheet_warning: sheetWarning } : resolved;
        }

        let sheetSyncedAt: string | null = null;
        if (this.incomeSheet.enabled) {
          if (isMultiInstallmentConsolidation) {
            // One receipt pays multiple remaining installments at once: write 1 paid row, delete N unpaid "טרם" rows.
            const unpaidLocators = this.unpaidLocatorsOf(single, cfg);
            try {
              await this.incomeSheet.appendPaidRow({
                tab: receiptTab,
                receivedText: sheetReceivedText,
                customer,
                grossAmount: amountShekels,
                netAmount: amountShekels,
                receiptIssued: "כן",
                title: sheetRowTitle,
                eventDate: desc.date,
                ...(single.payment_request_doc_id ? { preservedColF: "כן" } : {}),
              });
              sheetSyncedAt = nowIso(this.store.tz);
            } catch (err) {
              throw new ApiError(
                `עדכון אקסל ההכנסות נכשל (הקבלה והאירוע לא שונו – ניתן לנסות שוב): ${
                  err instanceof Error ? err.message : String(err)
                }`,
                502,
              );
            }
            if (unpaidLocators.length > 0) {
              try {
                await this.incomeSheet.deleteMatchingRows(unpaidLocators);
              } catch (err) {
                await this.recordSheetWarning(
                  single.customer_id,
                  "הסרת שורות 'טרם' הישנות לאחר איחוד תשלומים מפוצלים (השורה המשולמת נוספה בהצלחה)",
                  err,
                );
              }
            }
          } else {
            try {
              const locator =
                matchedInstallment && matchedInstallmentIdx >= 0
                  ? this.installmentLocatorOf(
                      single,
                      matchedInstallment,
                      matchedInstallmentIdx,
                      allInstallments.length,
                      cfg,
                    )
                  : this.locatorOf(single, cfg);
              let updated = false;
              if (locator) {
                updated = await this.incomeSheet.markRowPaid(locator, {
                  targetTab: receiptTab,
                  receivedText: sheetReceivedText,
                  receiptIssued: "כן",
                  paymentRequestIssued: single.payment_request_doc_id ? "כן" : undefined,
                  grossAmount: amountShekels,
                  netAmount: amountShekels,
                  customer,
                  title: sheetRowTitle,
                  eventDate: desc.date,
                });
              }
              if (!updated) {
                await this.incomeSheet.appendPaidRow({
                  tab: receiptTab,
                  receivedText: sheetReceivedText,
                  customer,
                  grossAmount: amountShekels,
                  netAmount: amountShekels,
                  receiptIssued: "כן",
                  title: sheetRowTitle,
                  eventDate: desc.date,
                  ...(single.payment_request_doc_id ? { preservedColF: "כן" } : {}),
                });
              }
              sheetSyncedAt = nowIso(this.store.tz);
            } catch (err) {
              throw new ApiError(
                `עדכון אקסל ההכנסות נכשל (הקבלה והאירוע לא שונו – ניתן לנסות שוב): ${
                  err instanceof Error ? err.message : String(err)
                }`,
                502,
              );
            }
          }
        }

        const installmentRemainingAfter = matchedInstallment
          ? roundIls(
              unpaidInstallments
                .filter((i) => i.id !== matchedInstallment!.id)
                .reduce((sum, i) => sum + i.amount_ils, 0),
            )
          : 0;
        const instLabel = matchedInstallment?.label?.trim()
          ? ` (${matchedInstallment.label.trim()})`
          : "";
        const defaultNote = isInstallmentPartial
          ? `תשלום מפוצל${instLabel} (₪${amountShekels}, נותרה יתרה ₪${installmentRemainingAfter})`
          : wasAlreadyPartiallyPaid
            ? "השלמת יתרת תשלום ואישור ידני"
            : "הותאם ואושר ידנית";

        return this.store.withTransaction(async (conn) => {
          const locked = await this.store.getSumitReceiptForUpdate(docId, conn);
          if (!locked) throw new ApiError("הקבלה לא נמצאה", 404);
          if (locked.status !== "pending_review") {
            throw new ApiError("הקבלה כבר טופלה בעבר – לא ניתן לבצע שוב כדי למנוע כפילות", 409);
          }
          if (matchedInstallment) {
            await this.store.markInstallmentPayment(
              single.id,
              matchedInstallment.id,
              {
                payment_status: "paid",
                payment_source: resolvedPaymentSource,
                paid_at: effectivePaidDate,
                sumit_doc_id: receipt.doc_id,
                sumit_doc_number: receipt.doc_number,
              },
              conn,
            );
            if (sheetSyncedAt) {
              await this.store.updateInstallmentSheetSync(
                matchedInstallment.id,
                {
                  sheet_synced_at: sheetSyncedAt,
                  sheet_row_tab: receiptTab,
                  sheet_row_customer: customer,
                  sheet_row_date: desc.date,
                  sheet_row_title: sheetRowTitle,
                },
                conn,
              );
            }
          } else {
            if (!isInstallments && wasAlreadyPartiallyPaid) {
              await this.store.recordPerformanceReceiptPayment(
                {
                  performance_id: single.id,
                  doc_id: receipt.doc_id,
                  doc_number: receipt.doc_number,
                  amount_ils: amountShekels,
                  paid_at: effectivePaidDate,
                  payment_source: resolvedPaymentSource,
                },
                conn,
              );
            }
            await this.store.markPerformancePayment(
              single.id,
              {
                payment_status: "paid",
                payment_source: resolvedPaymentSource,
                paid_at: effectivePaidDate,
                paid_amount_ils: isInstallments
                  ? single.price_ils ?? nextPaid
                  : wasAlreadyPartiallyPaid
                    ? nextPaid
                    : amountShekels,
                sumit_doc_id: receipt.doc_id,
                sumit_doc_number: receipt.doc_number,
                ...(isMultiInstallmentConsolidation
                  ? { sheet_consolidated_by_doc_id: receipt.doc_id }
                  : {}),
              },
              conn,
            );
            if (isMultiInstallmentConsolidation) {
              for (const inst of unpaidInstallments) {
                await this.store.updateInstallmentSheetSync(
                  inst.id,
                  {
                    sheet_synced_at: null,
                    sheet_row_tab: null,
                    sheet_row_customer: null,
                    sheet_row_date: null,
                    sheet_row_title: null,
                  },
                  conn,
                );
              }
            }
            if (sheetSyncedAt && !isInstallments) {
              await this.store.updatePerformanceSheetSync(
                single.id,
                {
                  sheet_synced_at: sheetSyncedAt,
                  sheet_row_tab: receiptTab,
                  sheet_row_customer: customer,
                  sheet_row_date: desc.date,
                  sheet_row_title: sheetRowTitle,
                },
                conn,
              );
            }
          }
          return this.store.updateSumitReceiptResolution(
            docId,
            {
              status: "approved",
              matched_customer_id: single.customer_id,
              matched_performance_ids: [single.id],
              resolution_note: input.note?.trim() || defaultNote,
              resolution_action: isInstallmentPartial ? "partial_payment" : "match_events",
              bundle_lesson_count: null,
              sheet_synced_at: sheetSyncedAt,
              sheet_row_tab: sheetSyncedAt ? receiptTab : null,
              sheet_row_customer: sheetSyncedAt ? customer : null,
              sheet_row_date: sheetSyncedAt ? desc.date : null,
              sheet_row_title: sheetSyncedAt ? sheetRowTitle : null,
            },
            conn,
          );
        });
      }

      // Multi-lesson payment: write consolidated paid row FIRST (zero data loss if Sheets fails),
      // then delete the N unpaid "טרם" rows (across year tabs if needed).
      const locators = events.flatMap((e) => this.unpaidLocatorsOf(e, cfg));
      let sheetSyncedAt: string | null = null;
      let sheetWarning: string | undefined;
      const firstEvent = events[0]!;
      const consolidatedCustomer =
        receipt.customer_name || firstEvent.customer_payer_name || firstEvent.customer_name;
      const consolidatedTitle =
        input.sheet_title?.trim() ||
        `${defaultItemTitle} (${events.length} מפגשים – ${firstEvent.customer_name})`;

      if (this.incomeSheet.enabled) {
        const hasPaymentRequest = events.some((e) => Boolean(e.payment_request_doc_id));
        try {
          await this.incomeSheet.appendPaidRow({
            tab: receiptTab,
            receivedText: sheetReceivedText,
            customer: consolidatedCustomer,
            grossAmount: amountShekels,
            netAmount: amountShekels,
            receiptIssued: "כן",
            title: consolidatedTitle,
            eventDate: paidDateFormatted,
            ...(hasPaymentRequest ? { preservedColF: "כן" } : {}),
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
              "הסרת שורות 'טרם' הישנות לאחר איחוד אירועים (השורה המשולמת נוספה בהצלחה)",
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
          const wasPartial =
            e.payment_status === "partially_paid" || (e.partial_payments?.length ?? 0) > 0;
          const remaining = getRemainingBalanceIls(e) ?? 0;
          if (wasPartial) {
            await this.store.recordPerformanceReceiptPayment(
              {
                performance_id: e.id,
                doc_id: receipt.doc_id,
                doc_number: receipt.doc_number,
                amount_ils: remaining,
                paid_at: effectivePaidDate,
                payment_source: resolvedPaymentSource,
              },
              conn,
            );
          }
          await this.store.markPerformancePayment(
            e.id,
            {
              payment_status: "paid",
              payment_source: resolvedPaymentSource,
              paid_at: effectivePaidDate,
              paid_amount_ils: wasPartial
                ? roundIls((e.paid_amount_ils ?? 0) + remaining)
                : e.price_ils ?? null,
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
              input.note?.trim() || `אוחד ל-${events.length} אירועים בשורה מרוכזת אחת באקסל`,
            resolution_action: "match_events",
            bundle_lesson_count: null,
            sheet_synced_at: sheetSyncedAt,
            sheet_row_tab: sheetSyncedAt ? receiptTab : null,
            sheet_row_customer: sheetSyncedAt ? consolidatedCustomer : null,
            sheet_row_date: sheetSyncedAt ? paidDateFormatted : null,
            sheet_row_title: sheetSyncedAt ? consolidatedTitle : null,
          },
          conn,
        );
      });
      return sheetWarning ? { ...resolved, sheet_warning: sheetWarning } : resolved;
    }

    // action === "prepaid_bundle"
    const customerId = input.customer_id ?? receipt.matched_customer_id;
    if (!customerId) {
      throw new ApiError("יש לבחור לקוח עבור כרטיסייה", 400);
    }
    const customer = await this.store.getCustomer(customerId);
    const totalCount = input.bundle_lesson_count ?? Math.max(1, input.performance_ids?.length ?? 1);

    // Gather explicitly selected events first, then upcoming unpaid scheduled events of this customer.
    const selectedIds = new Set<number>(input.performance_ids ?? []);
    const toCover: Performance[] = [];
    for (const pid of selectedIds) {
      const ev = await this.store.getPerformance(pid);
      if (ev.customer_id !== customerId) {
        throw new ApiError("כל האירועים שנבחרו לכרטיסייה חייבים להשתייך לאותו לקוח", 400);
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
    const bundleCustomer = receipt.customer_name || customer.payer_name || customer.full_name;
    const bundleTitle =
      input.sheet_title?.trim() ||
      `${customer.full_name} – כרטיסיית ${totalCount} אירועים`;

    if (this.incomeSheet.enabled) {
      try {
        await this.incomeSheet.appendPaidRow({
          tab: receiptTab,
          receivedText: sheetReceivedText,
          customer: bundleCustomer,
          grossAmount: amountShekels,
          netAmount: amountShekels,
          receiptIssued: "כן",
          title: bundleTitle,
          eventDate: paidDateFormatted,
        });
        sheetSyncedAt = nowIso(this.store.tz);
      } catch (err) {
        throw new ApiError(
          `כתיבת כרטיסייה לאקסל ההכנסות נכשלה (הקרדיטים והאירועים לא שונו – ניתן לנסות שוב): ${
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
            paid_at: effectivePaidDate,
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
            `כרטיסייה (${totalCount} אירועים): ${covered.length} סומנו כשולמו, ${remainingCredits} יתרת זיכויים מראש`,
          resolution_action: "prepaid_bundle",
          bundle_lesson_count: totalCount,
          sheet_synced_at: sheetSyncedAt,
          sheet_row_tab: sheetSyncedAt ? receiptTab : null,
          sheet_row_customer: sheetSyncedAt ? bundleCustomer : null,
          sheet_row_date: sheetSyncedAt ? paidDateFormatted : null,
          sheet_row_title: sheetSyncedAt ? bundleTitle : null,
        },
        conn,
      );
    });
    return sheetWarning ? { ...resolved, sheet_warning: sheetWarning } : resolved;
  }

  private async resolveSumitPaymentRequestLocked(
    docId: number,
    receipt: SumitReceiptRecord,
    cfg: RuntimeConfig,
    input: {
      action: SumitAiAction;
      customer_id?: number | null;
      performance_ids?: number[];
      note?: string;
      allow_overwrite_payment_request?: boolean;
    },
  ): Promise<SumitReceiptRecord & { sheet_warning?: string }> {
    if (input.action === "ignore") {
      return this.store.withTransaction(async (conn) => {
        const locked = await this.store.getSumitReceiptForUpdate(docId, conn);
        if (!locked) throw new ApiError("דרישת התשלום לא נמצאה", 404);
        if (locked.status !== "pending_review") {
          throw new ApiError("דרישת התשלום כבר טופלה בעבר – לא ניתן לבצע שוב", 409);
        }
        return this.store.updateSumitReceiptResolution(
          docId,
          {
            status: "ignored",
            matched_customer_id: null,
            matched_performance_ids: [],
            resolution_note: input.note?.trim() || "סומן כהתעלם",
            resolution_action: "ignore",
            bundle_lesson_count: null,
            sheet_row_tab: null,
            sheet_row_customer: null,
            sheet_row_date: null,
            sheet_row_title: null,
          },
          conn,
        );
      });
    }

    if (input.action !== "match_events") {
      throw new ApiError(
        "דרישת תשלום ניתן לשייך רק לאירוע/שיעורים קיימים או לסמן כהתעלמות",
        400,
      );
    }

    const ids = Array.from(new Set(input.performance_ids ?? []));
    if (ids.length === 0) {
      throw new ApiError("יש לבחור לפחות אירוע או שיעור אחד להתאמה", 400);
    }

    const events: Performance[] = [];
    for (const pid of ids) {
      const ev = await this.store.getPerformance(pid);
      if (ev.status === "canceled") {
        throw new ApiError(`לא ניתן לשייך דרישת תשלום לאירוע מבוטל (${ev.event_date})`, 409);
      }
      if (
        !input.allow_overwrite_payment_request &&
        ev.payment_request_doc_id &&
        ev.payment_request_doc_id !== docId
      ) {
        throw new ApiError(
          `לאירוע בתאריך ${ev.event_date} (${ev.customer_name}) כבר משויכת דרישת תשלום אחרת`,
          409,
        );
      }
      events.push(ev);
    }

    let sheetSyncedAt: string | null = null;
    if (this.incomeSheet.enabled) {
      try {
        let anySynced = false;
        for (const ev of events) {
          const res = await this.syncPaymentRequestIssuedToSheet(ev, cfg, "כן", {
            throwOnError: true,
          });
          if (res.ok) anySynced = true;
        }
        if (anySynced) {
          sheetSyncedAt = nowIso(this.store.tz);
        }
      } catch (err) {
        throw new ApiError(
          `עדכון עמודת "הנפקתי דרישת תשלום?" באקסל נכשל (דרישת התשלום נשארה ממתינה לאישור): ${
            err instanceof Error ? err.message : String(err)
          }`,
          502,
        );
      }
    }

    const firstEvent = events[0]!;
    const firstDesc = buildSheetRowDescriptor(firstEvent, cfg);
    const firstTab =
      firstEvent.sheet_row_tab || firstDesc.year || this.resolveYearTab(firstEvent.event_date);

    return this.store.withTransaction(async (conn) => {
      const locked = await this.store.getSumitReceiptForUpdate(docId, conn);
      if (!locked) throw new ApiError("דרישת התשלום לא נמצאה", 404);
      if (locked.status !== "pending_review") {
        throw new ApiError("דרישת התשלום כבר טופלה בעבר – לא ניתן לבצע שוב", 409);
      }
      for (const ev of events) {
        await this.store.markPerformancePaymentRequest(
          ev.id,
          {
            payment_request_doc_id: receipt.doc_id,
            payment_request_doc_number: receipt.doc_number,
            payment_request_issued_at: receipt.doc_date,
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
            input.note?.trim() ||
            (events.length > 1
              ? `דרישת תשלום אושרה ל-${events.length} מפגשים וסומנה 'כן' באקסל`
              : "דרישת תשלום הותאמה ואושרה ידנית"),
          resolution_action: "match_events",
          bundle_lesson_count: null,
          sheet_synced_at: sheetSyncedAt,
          sheet_row_tab: sheetSyncedAt ? firstTab : null,
          sheet_row_customer: sheetSyncedAt
            ? firstEvent.sheet_row_customer || firstDesc.customer
            : null,
          sheet_row_date: sheetSyncedAt ? firstEvent.sheet_row_date || firstDesc.date : null,
          sheet_row_title: sheetSyncedAt ? firstEvent.sheet_row_title || firstDesc.title : null,
        },
        conn,
      );
    });
  }

  private async unassignSumitPaymentRequestLocked(
    docId: number,
    cfg: RuntimeConfig,
    input: { note?: string } = {},
  ): Promise<SumitReceiptRecord & { sheet_warning?: string }> {
    const { previousReceipt, updatedReceipt, unlinkedPerfs } = await this.store.withTransaction(
      async (conn) => {
        const locked = await this.store.getSumitReceiptForUpdate(docId, conn);
        if (!locked) throw new ApiError("דרישת התשלום לא נמצאה", 404);
        if (locked.status === "pending_review") {
          throw new ApiError("דרישת התשלום כבר ממתינה לאישור ואינה משויכת", 409);
        }

        const linkedPerfs = await this.store.listPerformancesByPaymentRequestDocId(docId, conn, {
          forUpdate: true,
        });
        for (const prevPerf of linkedPerfs) {
          await this.store.markPerformancePaymentRequest(
            prevPerf.id,
            {
              payment_request_doc_id: null,
              payment_request_doc_number: null,
              payment_request_issued_at: null,
            },
            conn,
          );
        }
        const reset = await this.store.resetSumitReceiptToPending(
          docId,
          {
            status: "pending_review",
            resolution_note: input.note?.trim() || "דרישת התשלום הוחזרה להמתנה",
          },
          conn,
        );
        return {
          previousReceipt: locked,
          updatedReceipt: reset,
          unlinkedPerfs: linkedPerfs,
        };
      },
    );

    const sheetWarnings: string[] = [];
    if (this.incomeSheet.enabled && previousReceipt.status !== "ignored") {
      for (const prevPerf of unlinkedPerfs) {
        const res = await this.syncPaymentRequestIssuedToSheet(prevPerf, cfg, "");
        if (res.warning) sheetWarnings.push(res.warning);
      }
    }

    console.log(
      `[sumit] unassigned payment_request doc_id=${docId} prev_status=${previousReceipt.status} unlinked_events=${unlinkedPerfs.length}`,
    );

    const sheetWarning = sheetWarnings.length > 0 ? sheetWarnings.join(" · ") : undefined;
    return sheetWarning ? { ...updatedReceipt, sheet_warning: sheetWarning } : updatedReceipt;
  }

  private inferReceiptBundleLessonCount(
    receipt: SumitReceiptRecord,
    linkedPerfs: readonly Performance[],
  ): number | null {
    if (receipt.resolution_action === "prepaid_bundle") {
      return receipt.bundle_lesson_count ?? Math.max(1, linkedPerfs.length);
    }
    if (receipt.resolution_action) return null;
    const match = receipt.resolution_note.match(/כרטיסייה\s*\((\d+)\s*(?:שיעורים|מפגשים|אירועים)\)/);
    if (match?.[1]) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isInteger(parsed) && parsed > 0) return parsed;
    }
    const bundlePaid = linkedPerfs.filter((p) => p.payment_source === "bundle");
    if (bundlePaid.length > 0) return bundlePaid.length;
    return null;
  }

  async unassignSumitReceipt(
    docId: number,
    input: { note?: string } = {},
  ): Promise<
    SumitReceiptRecord & {
      sheet_warning?: string;
      calendar_warning?: string;
      credit_warning?: string;
    }
  > {
    if (this.resolvingReceiptIds.has(docId)) {
      throw new ApiError("הקבלה כבר נמצאת בעיבוד – אנא המתן רגע", 409);
    }
    this.resolvingReceiptIds.add(docId);
    try {
      return await this.unassignSumitReceiptLocked(docId, input);
    } finally {
      this.resolvingReceiptIds.delete(docId);
    }
  }

  private async unassignSumitReceiptLocked(
    docId: number,
    input: { note?: string } = {},
  ): Promise<
    SumitReceiptRecord & {
      sheet_warning?: string;
      calendar_warning?: string;
      credit_warning?: string;
    }
  > {
    const [cfg, existing] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.getSumitReceipt(docId),
    ]);
    if (!existing) throw new ApiError("הקבלה לא נמצאה", 404);
    if (isPaymentRequestDoc(existing)) {
      return this.unassignSumitPaymentRequestLocked(docId, cfg, input);
    }

    const {
      previousReceipt,
      updatedReceipt,
      revertedPairs,
      wasBundle,
      wasConsolidated,
      creditWarning,
    } = await this.store.withTransaction(async (conn) => {
      const locked = await this.store.getSumitReceiptForUpdate(docId, conn);
      if (!locked) throw new ApiError("הקבלה לא נמצאה", 404);
      if (locked.status === "pending_review" || locked.status === "refund_notice") {
        throw new ApiError("הקבלה כבר ממתינה לאישור ואינה משויכת", 409);
      }

      const linkedPerfs = await this.store.listPerformancesBySumitDocId(docId, conn, {
        forUpdate: true,
      });
      const activeLinked = linkedPerfs.filter((p) => {
        const st = p.payment_status ?? "unpaid";
        return (
          st === "paid" ||
          st === "partially_paid" ||
          Boolean(p.payment_installments?.some((i) => i.sumit_doc_id === docId))
        );
      });

      const bundleCount = this.inferReceiptBundleLessonCount(locked, activeLinked);
      const isBundle = bundleCount !== null;
      const isConsolidated =
        isBundle ||
        activeLinked.some((p) => p.sheet_consolidated_by_doc_id === docId) ||
        locked.matched_performance_ids.length > 1;

      const pairs: Array<{
        prev: Performance;
        next: Performance;
        hadPaymentEntry: boolean;
        hadInstallmentLink: boolean;
      }> = [];
      for (const prevPerf of activeLinked) {
        const hasInstallments =
          prevPerf.payment_terms === "installments" &&
          Boolean(prevPerf.payment_installments?.some((i) => i.sumit_doc_id === docId));
        const prevEntries = await this.store.listPerformanceReceiptPayments(prevPerf.id, conn);
        const hadPaymentEntry = prevEntries.some((entry) => entry.doc_id === docId);

        if (hasInstallments) {
          await this.store.clearInstallmentsForSumitDoc(prevPerf.id, docId, conn);
        } else if (hadPaymentEntry) {
          await this.store.deletePerformanceReceiptPayment(prevPerf.id, docId, conn);
          const remainingEntries = prevEntries.filter((entry) => entry.doc_id !== docId);
          const nextPaidAmount = roundIls(
            remainingEntries.reduce((sum, entry) => sum + entry.amount_ils, 0),
          );

          if (remainingEntries.length === 0) {
            await this.store.markPerformancePayment(
              prevPerf.id,
              {
                payment_status: "unpaid",
                payment_source: "none",
                paid_at: null,
                paid_amount_ils: 0,
                clear_payment_links: true,
              },
              conn,
            );
          } else {
            const latest = remainingEntries[remainingEntries.length - 1]!;
            const stillPaid =
              prevPerf.price_ils !== null && nextPaidAmount >= prevPerf.price_ils - 0.005;
            await this.store.markPerformancePayment(
              prevPerf.id,
              {
                payment_status: stillPaid ? "paid" : "partially_paid",
                payment_source: latest.payment_source,
                paid_at: latest.paid_at,
                paid_amount_ils: nextPaidAmount,
                sumit_doc_id: latest.doc_id,
                sumit_doc_number: latest.doc_number,
              },
              conn,
            );
          }
        } else {
          await this.store.markPerformancePayment(
            prevPerf.id,
            {
              payment_status: "unpaid",
              payment_source: "none",
              paid_at: null,
              paid_amount_ils: 0,
              clear_payment_links: true,
            },
            conn,
          );
        }

        if (prevPerf.sheet_consolidated_by_doc_id === docId || isConsolidated) {
          // Old individual "טרם" rows were deleted during consolidation; clear stale sync fields so they re-sync cleanly.
          await this.store.updatePerformanceSheetSync(
            prevPerf.id,
            {
              sheet_synced_at: null,
              sheet_row_tab: null,
              sheet_row_customer: null,
              sheet_row_date: null,
              sheet_row_title: null,
              sheet_consolidated_by_doc_id: null,
            },
            conn,
          );
          for (const inst of prevPerf.payment_installments ?? []) {
            if (inst.sumit_doc_id === docId) {
              await this.store.updateInstallmentSheetSync(
                inst.id,
                {
                  sheet_synced_at: null,
                  sheet_row_tab: null,
                  sheet_row_customer: null,
                  sheet_row_date: null,
                  sheet_row_title: null,
                },
                conn,
              );
            }
          }
        }
        const nextPerf = await this.store.getPerformance(prevPerf.id, conn);
        pairs.push({
          prev: prevPerf,
          next: nextPerf,
          hadPaymentEntry,
          hadInstallmentLink: hasInstallments,
        });
      }

      let creditWarn: string | undefined;
      if (isBundle && bundleCount !== null && locked.matched_customer_id) {
        const creditsToDeduct = Math.max(0, bundleCount - pairs.length);
        if (creditsToDeduct > 0) {
          try {
            const student = await this.store.getCustomer(locked.matched_customer_id);
            const available = student.prepaid_lesson_credits ?? 0;
            if (available < creditsToDeduct) {
              const missing = creditsToDeduct - available;
              creditWarn = `חלק מיתרת הכרטיסייה (${missing} זיכויים) כבר נוצלו או עודכנו ידנית — מומלץ לבדוק את יתרת הכרטיסייה של ${student.full_name}`;
            }
            await this.store.adjustCustomerPrepaidCredits(
              locked.matched_customer_id,
              -creditsToDeduct,
              conn,
            );
          } catch (err) {
            if (!(err instanceof ApiError && err.code === 404)) throw err;
          }
        }
      }

      const nextStatus: "pending_review" | "refund_notice" = locked.is_credit
        ? "refund_notice"
        : "pending_review";
      const nextNote =
        input.note?.trim() ||
        (locked.is_credit ? "זיכוי מ-Sumit – לטיפול ידני" : "הוחזרה להמתנה מהיסטוריית הקבלות");
      const reset = await this.store.resetSumitReceiptToPending(
        docId,
        { status: nextStatus, resolution_note: nextNote },
        conn,
      );

      return {
        previousReceipt: locked,
        updatedReceipt: reset,
        revertedPairs: pairs,
        wasBundle: isBundle,
        wasConsolidated: isConsolidated,
        creditWarning: creditWarn,
      };
    });

    const sheetWarnings: string[] = [];
    const paidDateFormatted = formatSheetDate(previousReceipt.doc_date);
    const previousReceivedText = this.receiptSheetReceivedText(previousReceipt);
    const receiptTab = previousReceipt.sheet_row_tab || this.resolveYearTab(previousReceipt.doc_date);
    const prevAmountShekels = Math.abs(previousReceipt.total_agorot) / 100;

    if (this.incomeSheet.enabled && previousReceipt.status !== "ignored") {
      if (previousReceipt.status === "appended_to_sheet" || wasConsolidated || wasBundle) {
        // Re-add unpaid "טרם" rows for reverted non-canceled events FIRST so unpaid tracking is never lost.
        for (const { next } of revertedPairs) {
          if (next.status !== "canceled" && isOpenPaymentStatus(next.payment_status)) {
            const w = await this.syncNewUnpaidEventToSheet(next, cfg);
            if (w) sheetWarnings.push(w);
          }
        }
        const receiptLocator: SheetRowLocator | null =
          previousReceipt.sheet_row_tab &&
          previousReceipt.sheet_row_customer &&
          previousReceipt.sheet_row_date
            ? {
                tab: previousReceipt.sheet_row_tab,
                customer: previousReceipt.sheet_row_customer,
                date: previousReceipt.sheet_row_date,
                title: previousReceipt.sheet_row_title ?? undefined,
              }
            : previousReceipt.customer_name || revertedPairs[0]?.prev.customer_name
              ? {
                  tab: receiptTab,
                  customer:
                    previousReceipt.customer_name ||
                    revertedPairs[0]?.prev.customer_payer_name ||
                    revertedPairs[0]?.prev.customer_name ||
                    "",
                  date: paidDateFormatted,
                  title: previousReceipt.sheet_row_title ?? undefined,
                }
              : null;

        if (receiptLocator && (previousReceipt.sheet_synced_at || previousReceipt.sheet_row_tab)) {
          try {
            const deleted = await this.incomeSheet.deletePaidRow(receiptLocator, {
              receivedText: previousReceivedText,
              grossAmount: prevAmountShekels,
            });
            if (!deleted) {
              sheetWarnings.push(
                "השורה הישנה באקסל ההכנסות לא נמצאה להסרה אוטומטית – מומלץ לוודא באקסל שאין כפילות",
              );
            }
          } catch (err) {
            const w = await this.recordSheetWarning(
              previousReceipt.matched_customer_id,
              `הסרת שורת קבלה ${formatReceiptNumberLabel(previousReceipt)} מאקסל ההכנסות`,
              err,
            );
            sheetWarnings.push(w);
          }
        }
      } else if (revertedPairs.length > 0) {
        const isAdHocPartialUnassign =
          !revertedPairs.some(({ prev }) => this.isInstallmentEvent(prev)) &&
          (previousReceipt.resolution_action === "partial_payment" ||
            revertedPairs.some(
              ({ prev, next, hadPaymentEntry }) =>
                hadPaymentEntry &&
                (prev.payment_status === "partially_paid" || next.payment_status === "partially_paid"),
            ));

        if (isAdHocPartialUnassign) {
          for (const { prev, next } of revertedPairs) {
            const desc = buildSheetRowDescriptor(next, cfg);
            const eventTab = desc.year || this.resolveYearTab(next.event_date);
            const nextRemaining = getRemainingBalanceIls(next);
            const receiptLocator: SheetRowLocator | null =
              previousReceipt.sheet_row_tab &&
              previousReceipt.sheet_row_customer &&
              previousReceipt.sheet_row_date
                ? {
                    tab: previousReceipt.sheet_row_tab,
                    customer: previousReceipt.sheet_row_customer,
                    date: previousReceipt.sheet_row_date,
                    title: previousReceipt.sheet_row_title ?? desc.title,
                  }
                : {
                    tab: receiptTab,
                    customer: previousReceipt.customer_name || desc.customer,
                    date: desc.date,
                    title: previousReceipt.sheet_row_title ?? desc.title,
                  };

            // Step 1: Ensure the "טרם" row reflects the restored remaining balance FIRST (zero data loss).
            if (next.status !== "canceled" && isOpenPaymentStatus(next.payment_status)) {
              const unpaidRowInput = {
                tab: eventTab,
                customer: desc.customer,
                grossAmount: nextRemaining,
                netAmount: nextRemaining,
                title: desc.title,
                eventDate: desc.date,
              };
              try {
                let updatedUnpaid = false;
                if (prev.payment_status === "partially_paid") {
                  const unpaidLocator = this.locatorOf(prev, cfg);
                  if (unpaidLocator) {
                    updatedUnpaid = await this.incomeSheet.updateUnpaidRow(
                      unpaidLocator,
                      unpaidRowInput,
                    );
                  }
                }
                if (!updatedUnpaid) {
                  await this.incomeSheet.appendUnpaidRow(unpaidRowInput);
                }
                await this.store.updatePerformanceSheetSync(next.id, {
                  sheet_synced_at: nowIso(this.store.tz),
                  sheet_row_tab: eventTab,
                  sheet_row_customer: desc.customer,
                  sheet_row_date: desc.date,
                  sheet_row_title: desc.title,
                });
              } catch (err) {
                const w = await this.recordSheetWarning(
                  prev.customer_id,
                  `עדכון שורת 'טרם' לאחר ביטול תשלום חלקי עבור ${prev.customer_name}`,
                  err,
                );
                sheetWarnings.push(w);
              }
            }

            // Step 2: Delete ONLY this receipt's paid row (leaving other partial receipt rows intact).
            if (receiptLocator && (previousReceipt.sheet_synced_at || previousReceipt.sheet_row_tab)) {
              try {
                const deleted = await this.incomeSheet.deletePaidRow(receiptLocator, {
                  receivedText: previousReceivedText,
                  grossAmount: prevAmountShekels,
                });
                if (!deleted) {
                  sheetWarnings.push(
                    "השורה הישנה באקסל ההכנסות לא נמצאה להסרה אוטומטית – מומלץ לוודא באקסל שאין כפילות",
                  );
                }
              } catch (err) {
                const w = await this.recordSheetWarning(
                  prev.customer_id,
                  `הסרת שורת קבלה ${formatReceiptNumberLabel(previousReceipt)} מאקסל ההכנסות`,
                  err,
                );
                sheetWarnings.push(w);
              }
            }
          }
        } else {
          // Single 1:1 matched performance(s) (including individual pre-split installment rows)
          for (const { prev, next } of revertedPairs) {
            if (next.status !== "canceled") {
              const w = await this.syncPaymentStatusTransitionToSheet(prev, next, cfg);
              if (w) sheetWarnings.push(w);
            } else if (this.isInstallmentEvent(prev)) {
              const prevInsts = prev.payment_installments ?? [];
              for (let i = 0; i < prevInsts.length; i += 1) {
                const prevInst = prevInsts[i]!;
                if (prevInst.sumit_doc_id !== docId) continue;
                const instLoc = this.installmentLocatorOf(prev, prevInst, i, prevInsts.length, cfg);
                if (!instLoc) continue;
                try {
                  await this.incomeSheet.deletePaidRow(instLoc, {
                    receivedText: previousReceivedText,
                    grossAmount: prevAmountShekels,
                  });
                  await this.store.updateInstallmentSheetSync(prevInst.id, {
                    sheet_synced_at: null,
                    sheet_row_tab: null,
                    sheet_row_customer: null,
                    sheet_row_date: null,
                    sheet_row_title: null,
                  });
                } catch (err) {
                  const w = await this.recordSheetWarning(
                    prev.customer_id,
                    `הסרת שורת קבלה שבוטלה עבור ${prev.customer_name}`,
                    err,
                  );
                  sheetWarnings.push(w);
                }
              }
            } else {
              const locator = this.locatorOf(prev, cfg);
              if (locator) {
                try {
                  await this.incomeSheet.deletePaidRow(locator, {
                    receivedText: previousReceivedText,
                    grossAmount: prevAmountShekels,
                  });
                  await this.store.updatePerformanceSheetSync(next.id, {
                    sheet_synced_at: null,
                    sheet_row_tab: null,
                    sheet_row_customer: null,
                    sheet_row_date: null,
                    sheet_row_title: null,
                  });
                } catch (err) {
                  const w = await this.recordSheetWarning(
                    prev.customer_id,
                    `הסרת שורת קבלה שבוטלה עבור ${prev.customer_name}`,
                    err,
                  );
                  sheetWarnings.push(w);
                }
              }
            }
          }
        }
      }
    }

    let calendarWarning: string | undefined;
    if (this.googleCalendar.enabled) {
      for (const { next } of revertedPairs) {
        if (next.status !== "canceled" && next.google_event_id) {
          const calRes = await this.syncPerformanceToGoogleCalendar(next, cfg);
          if (calRes.warning && !calendarWarning) {
            calendarWarning = calRes.warning;
          }
        }
      }
    }

    console.log(
      `[sumit] unassigned receipt doc_id=${docId} prev_status=${previousReceipt.status} reverted_events=${revertedPairs.length}`,
    );

    const sheetWarning = sheetWarnings.length > 0 ? sheetWarnings.join(" · ") : undefined;
    return {
      ...updatedReceipt,
      ...(sheetWarning ? { sheet_warning: sheetWarning } : {}),
      ...(calendarWarning ? { calendar_warning: calendarWarning } : {}),
      ...(creditWarning ? { credit_warning: creditWarning } : {}),
    };
  }

  async reassignSumitReceipt(
    docId: number,
    input: {
      action: SumitAiAction;
      customer_id?: number | null;
      performance_ids?: number[];
      partial_payment?: boolean;
      installment_id?: number | null;
      bundle_lesson_count?: number | null;
      sheet_title?: string;
      note?: string;
    },
  ): Promise<
    SumitReceiptRecord & {
      sheet_warning?: string;
      calendar_warning?: string;
      credit_warning?: string;
    }
  > {
    if (this.resolvingReceiptIds.has(docId)) {
      throw new ApiError("הקבלה כבר נמצאת בעיבוד – אנא המתן רגע", 409);
    }
    this.resolvingReceiptIds.add(docId);
    try {
      return await this.reassignSumitReceiptLocked(docId, input);
    } finally {
      this.resolvingReceiptIds.delete(docId);
    }
  }

  private async reassignSumitReceiptLocked(
    docId: number,
    input: {
      action: SumitAiAction;
      customer_id?: number | null;
      performance_ids?: number[];
      partial_payment?: boolean;
      installment_id?: number | null;
      bundle_lesson_count?: number | null;
      sheet_title?: string;
      note?: string;
    },
  ): Promise<
    SumitReceiptRecord & {
      sheet_warning?: string;
      calendar_warning?: string;
      credit_warning?: string;
    }
  > {
    const receipt = await this.store.getSumitReceipt(docId);
    if (!receipt) throw new ApiError("הקבלה לא נמצאה", 404);
    if (receipt.status === "pending_review" || receipt.status === "refund_notice") {
      throw new ApiError("הקבלה עדיין ממתינה לאישור – ניתן לשייך אותה ישירות", 409);
    }
    if (receipt.is_credit && input.action !== "ignore") {
      throw new ApiError("זיכוי מ-Sumit דורש טיפול ידני – ניתן רק לסמן כטופל", 400);
    }
    if (input.partial_payment && input.action !== "match_events") {
      throw new ApiError("תשלום חלקי נתמך רק בעת שיוך לאירוע או שיעור אחד", 400);
    }

    const isLinkedToCurrentDoc = (ev: Performance): boolean =>
      ev.sumit_doc_id === docId ||
      Boolean(ev.partial_payments?.some((entry) => entry.doc_id === docId)) ||
      Boolean(ev.payment_installments?.some((inst) => inst.sumit_doc_id === docId));

    const paymentRequest = isPaymentRequestDoc(receipt);
    if (paymentRequest && input.action !== "match_events" && input.action !== "ignore") {
      throw new ApiError(
        "דרישת תשלום ניתן לשייך רק לאירוע/שיעורים קיימים או לסמן כהתעלמות",
        400,
      );
    }

    // Pre-validate the new target BEFORE reverting the previous assignment so invalid requests leave everything untouched.
    if (input.action === "match_events") {
      const ids = Array.from(new Set(input.performance_ids ?? []));
      if (ids.length === 0) {
        throw new ApiError("יש לבחור לפחות אירוע אחד להתאמה", 400);
      }
      if (input.partial_payment && ids.length !== 1) {
        throw new ApiError("תשלום חלקי נתמך רק בעת שיוך לאירוע או שיעור אחד", 400);
      }
      for (const pid of ids) {
        const ev = await this.store.getPerformance(pid);
        if (ev.status === "canceled") {
          throw new ApiError(
            paymentRequest
              ? `לא ניתן לשייך דרישת תשלום לאירוע מבוטל (${ev.event_date})`
              : `לא ניתן לשייך קבלה לאירוע מבוטל (${ev.event_date})`,
            409,
          );
        }
        if (paymentRequest) {
          if (ev.payment_request_doc_id && ev.payment_request_doc_id !== docId) {
            throw new ApiError(
              `לאירוע בתאריך ${ev.event_date} (${ev.customer_name}) כבר משויכת דרישת תשלום אחרת`,
              409,
            );
          }
        } else if ((ev.payment_status ?? "unpaid") === "paid" && !isLinkedToCurrentDoc(ev)) {
          throw new ApiError(
            `האירוע בתאריך ${ev.event_date} (${ev.customer_name}) כבר מסומן כשולם`,
            409,
          );
        }
      }
    } else if (input.action === "prepaid_bundle") {
      const customerId = input.customer_id ?? receipt.matched_customer_id;
      if (!customerId) {
        throw new ApiError("יש לבחור לקוח עבור כרטיסייה", 400);
      }
      await this.store.getCustomer(customerId);
      for (const pid of new Set(input.performance_ids ?? [])) {
        const ev = await this.store.getPerformance(pid);
        if (ev.customer_id !== customerId) {
          throw new ApiError("כל האירועים שנבחרו לכרטיסייה חייבים להשתייך לאותו לקוח", 400);
        }
        if (ev.status === "canceled") {
          throw new ApiError(`לא ניתן לשייך קבלה לאירוע מבוטל (${ev.event_date})`, 409);
        }
        if ((ev.payment_status ?? "unpaid") === "paid" && !isLinkedToCurrentDoc(ev)) {
          throw new ApiError(
            `האירוע בתאריך ${ev.event_date} (${ev.customer_name}) כבר מסומן כשולם`,
            409,
          );
        }
      }
    }

    const unassigned = await this.unassignSumitReceiptLocked(docId, {
      note: "מועבר לשיוך מחדש",
    });

    const resolveInput =
      input.action === "prepaid_bundle" && input.customer_id === undefined
        ? { ...input, customer_id: receipt.matched_customer_id }
        : input;

    let resolved: SumitReceiptRecord & { sheet_warning?: string };
    try {
      resolved = await this.resolveSumitReceiptLocked(docId, resolveInput);
    } catch (err) {
      if (err instanceof ApiError) {
        throw new ApiError(
          paymentRequest
            ? `השיוך הקודם בוטל ודרישת התשלום הועברה לממתינות לאישור, אך השיוך החדש נכשל: ${err.message}`
            : `השיוך הקודם בוטל והקבלה הועברה לממתינות לאישור, אך השיוך החדש נכשל: ${err.message}`,
          err.code,
        );
      }
      throw err;
    }

    // Sync Google Calendar for any newly paid events that have a linked calendar event.
    let calendarWarning = unassigned.calendar_warning;
    if (!paymentRequest && this.googleCalendar.enabled && resolved.matched_performance_ids.length > 0) {
      const cfg = await this.store.loadRuntimeConfig();
      for (const pid of resolved.matched_performance_ids) {
        try {
          const perf = await this.store.getPerformance(pid);
          if (perf.status !== "canceled" && perf.google_event_id) {
            const calRes = await this.syncPerformanceToGoogleCalendar(perf, cfg);
            if (calRes.warning && !calendarWarning) {
              calendarWarning = calRes.warning;
            }
          }
        } catch {
          // ignore if event was concurrently removed
        }
      }
    }

    const combinedSheetWarning = [unassigned.sheet_warning, resolved.sheet_warning]
      .filter((w): w is string => Boolean(w))
      .join(" · ");

    console.log(
      `[sumit] reassigned receipt doc_id=${docId} new_action=${input.action} new_status=${resolved.status}`,
    );

    return {
      ...resolved,
      ...(combinedSheetWarning ? { sheet_warning: combinedSheetWarning } : {}),
      ...(calendarWarning ? { calendar_warning: calendarWarning } : {}),
      ...(unassigned.credit_warning ? { credit_warning: unassigned.credit_warning } : {}),
    };
  }

  private receiptSheetReceivedText(
    receipt: Pick<SumitReceiptRecord, "doc_id" | "source" | "payment_method" | "doc_date">,
  ): string {
    const formatted = formatSheetDate(receipt.doc_date);
    if (isManualReceipt(receipt) && receipt.payment_method === "cash") {
      return `שולם במזומן ${formatted}`;
    }
    return formatted;
  }

  /**
   * Suggests matching CRM lessons/events (or bundle/sheet action) for a manual receipt draft
   * using the same deterministic + Gemini AI correlation pipeline used for Sumit receipts.
   */
  async suggestManualReceiptMatch(input: {
    doc_date: string;
    amount_ils: number;
    customer_id?: number | null;
    customer_name?: string;
    description?: string;
    payment_method?: ManualPaymentMethod;
  }): Promise<ManualReceiptSuggestionResponse> {
    const totalAgorot = Math.round(input.amount_ils * 100);
    if (!Number.isFinite(totalAgorot) || totalAgorot <= 0) {
      throw new ApiError("הסכום חייב להיות גדול מ-0", 400);
    }

    const [cfg, customers, openUnpaid] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.listCustomers(),
      this.store.listPerformances({ openForPayment: true }),
    ]);

    const explicitCustomerId = input.customer_id ?? null;
    const customerRecord =
      explicitCustomerId !== null
        ? customers.find((c) => c.id === explicitCustomerId) ?? null
        : null;
    const explicitName = (input.customer_name ?? "").trim();
    const resolvedCustomerName =
      explicitName ||
      (customerRecord
        ? (customerRecord.payer_name || "").trim() || customerRecord.full_name.trim()
        : "");
    const description = (input.description ?? "").trim();

    const syntheticReceipt: IncomingSumitReceipt = {
      doc_id: 0,
      number: null,
      date: input.doc_date,
      customer: resolvedCustomerName,
      customer_phone: customerRecord ? (customerRecord.payer_phone || customerRecord.phone || null) : null,
      customer_email: customerRecord ? (customerRecord.payer_email || customerRecord.email || null) : null,
      description,
      total_agorot: totalAgorot,
      doc_type: 2,
      is_credit: false,
      items: description ? [{ name: description, quantity: 1, total: totalAgorot / 100 }] : [],
    };

    const detSuggestion = findDeterministicReceiptSuggestion(
      syntheticReceipt,
      customers,
      openUnpaid,
      { explicitCustomerId },
    );
    if (detSuggestion && detSuggestion.confidence === "high") {
      console.log(
        `[receipt-suggest] deterministic high-confidence match customer_id=${detSuggestion.customer_id} events=${detSuggestion.performance_ids.length} amount_ils=${input.amount_ils}`,
      );
      return {
        suggestion: detSuggestion,
        source: "deterministic",
      };
    }

    // Scope AI candidates to the explicitly selected customer when provided so AI never picks a different customer.
    const aiCustomers = customerRecord ? [customerRecord] : customers;
    const aiOpenEvents = customerRecord
      ? openUnpaid.filter((e) => e.customer_id === customerRecord.id)
      : openUnpaid;

    const { suggestion: aiSuggestion, error: aiError } = await runReceiptAiCorrelator(
      this.aiCorrelator,
      syntheticReceipt,
      aiCustomers,
      aiOpenEvents,
      cfg,
    );

    if (aiSuggestion) {
      const normalizedAiSuggestion =
        customerRecord && aiSuggestion.customer_id === null
          ? { ...aiSuggestion, customer_id: customerRecord.id }
          : aiSuggestion;
      console.log(
        `[receipt-suggest] ai match action=${normalizedAiSuggestion.action} confidence=${normalizedAiSuggestion.confidence} events=${normalizedAiSuggestion.performance_ids.length}`,
      );
      return {
        suggestion: normalizedAiSuggestion,
        source: "ai",
      };
    }

    if (detSuggestion) {
      console.log(
        `[receipt-suggest] deterministic fallback match customer_id=${detSuggestion.customer_id} events=${detSuggestion.performance_ids.length}`,
      );
      return {
        suggestion: detSuggestion,
        source: "deterministic",
        ...(aiError ? { warning: aiError } : {}),
      };
    }

    if (aiError) {
      console.warn("[receipt-suggest] AI correlation failed:", aiError);
      return {
        suggestion: null,
        source: "none",
        warning: aiError,
      };
    }

    return {
      suggestion: null,
      source: "none",
    };
  }

  async createManualReceipt(input: {
    doc_date: string;
    amount_ils: number;
    customer_id?: number | null;
    customer_name?: string;
    doc_number?: number | null;
    payment_method?: ManualPaymentMethod;
    description?: string;
    action?: "pending" | "match_events" | "prepaid_bundle" | "append_sheet";
    performance_ids?: number[];
    partial_payment?: boolean;
    installment_id?: number | null;
    bundle_lesson_count?: number | null;
    sheet_title?: string;
    note?: string;
  }): Promise<SumitReceiptRecord & { sheet_warning?: string; calendar_warning?: string }> {
    const action = input.action ?? "pending";
    const paymentMethod: ManualPaymentMethod = input.payment_method ?? "cash";
    const totalAgorot = Math.round(input.amount_ils * 100);
    if (!Number.isFinite(totalAgorot) || totalAgorot <= 0) {
      throw new ApiError("הסכום חייב להיות גדול מ-0", 400);
    }
    if (input.partial_payment && action !== "match_events") {
      throw new ApiError("תשלום חלקי נתמך רק בעת שיוך לאירוע או שיעור אחד", 400);
    }

    const perfIds = Array.from(new Set(input.performance_ids ?? []));
    let customerId: number | null = input.customer_id ?? null;
    let customerRecord: Customer | null = null;
    if (customerId !== null) {
      customerRecord = await this.store.getCustomer(customerId);
    }

    // Pre-validate assignment targets BEFORE inserting the manual receipt so invalid requests
    // never leave behind an orphaned pending receipt.
    let firstEvent: Performance | null = null;
    if (action === "match_events") {
      if (perfIds.length === 0) {
        throw new ApiError("יש לבחור לפחות אירוע אחד להתאמה", 400);
      }
      if (input.partial_payment && perfIds.length !== 1) {
        throw new ApiError("תשלום חלקי נתמך רק בעת שיוך לאירוע או שיעור אחד", 400);
      }
      for (const pid of perfIds) {
        const ev = await this.store.getPerformance(pid);
        if (ev.status === "canceled") {
          throw new ApiError(`לא ניתן לשייך קבלה לאירוע מבוטל (${ev.event_date})`, 409);
        }
        if ((ev.payment_status ?? "unpaid") === "paid") {
          throw new ApiError(`האירוע בתאריך ${ev.event_date} (${ev.customer_name}) כבר מסומן כשולם`, 409);
        }
        if (!firstEvent) firstEvent = ev;
      }
      if (customerId === null && firstEvent) {
        customerId = firstEvent.customer_id;
        customerRecord = await this.store.getCustomer(customerId).catch(() => null);
      }
    } else if (action === "prepaid_bundle") {
      if (customerId === null) {
        throw new ApiError("יש לבחור לקוח עבור כרטיסייה", 400);
      }
      for (const pid of perfIds) {
        const ev = await this.store.getPerformance(pid);
        if (ev.customer_id !== customerId) {
          throw new ApiError("כל האירועים שנבחרו לכרטיסייה חייבים להשתייך לאותו לקוח", 400);
        }
        if (ev.status === "canceled") {
          throw new ApiError(`לא ניתן לשייך קבלה לאירוע מבוטל (${ev.event_date})`, 409);
        }
        if ((ev.payment_status ?? "unpaid") === "paid") {
          throw new ApiError(`האירוע בתאריך ${ev.event_date} (${ev.customer_name}) כבר מסומן כשולם`, 409);
        }
      }
    }

    const explicitName = (input.customer_name ?? "").trim();
    const resolvedCustomerName =
      explicitName ||
      (customerRecord ? (customerRecord.payer_name || "").trim() || customerRecord.full_name.trim() : "") ||
      (firstEvent ? (firstEvent.customer_payer_name || "").trim() || firstEvent.customer_name.trim() : "");

    if (!resolvedCustomerName) {
      throw new ApiError("יש לבחור לקוח או להזין שם לקוח לקבלה", 400);
    }

    const description = (input.description ?? "").trim();
    const items = description
      ? [{ name: description, quantity: 1, total: totalAgorot / 100 }]
      : [];

    let pendingSuggestion: SumitReceiptRecord["ai_suggestion"] = null;
    if (action === "pending") {
      try {
        const suggested = await this.suggestManualReceiptMatch({
          doc_date: input.doc_date,
          amount_ils: input.amount_ils,
          customer_id: customerId,
          customer_name: resolvedCustomerName,
          description,
          payment_method: paymentMethod,
        });
        pendingSuggestion = suggested.suggestion;
      } catch (err) {
        console.warn(
          "[receipt] best-effort suggestion for pending manual receipt failed:",
          err instanceof Error ? err.message : String(err),
        );
      }
    }

    const created = await this.store.insertManualReceipt({
      doc_number: input.doc_number ?? null,
      doc_date: input.doc_date,
      customer_name: resolvedCustomerName,
      customer_phone: customerRecord ? (customerRecord.payer_phone || customerRecord.phone || null) : null,
      customer_email: customerRecord ? (customerRecord.payer_email || customerRecord.email || null) : null,
      description,
      total_agorot: totalAgorot,
      doc_type: 2,
      is_credit: false,
      items,
      payment_method: paymentMethod,
      status: "pending_review",
      matched_customer_id: customerId ?? pendingSuggestion?.customer_id ?? null,
      matched_performance_ids: pendingSuggestion?.performance_ids ?? [],
      ai_suggestion: pendingSuggestion,
      resolution_note: action === "pending" ? "קבלה ידנית – ממתינה לשיוך" : "",
      sheet_synced_at: null,
      resolved_at: null,
    });

    if (action === "pending") {
      console.log(
        `[receipt] created manual pending receipt doc_id=${created.doc_id} method=${paymentMethod} amount_ils=${totalAgorot / 100}`,
      );
      return created;
    }

    let resolved: SumitReceiptRecord & { sheet_warning?: string };
    try {
      resolved = await this.resolveSumitReceipt(created.doc_id, {
        action,
        customer_id: customerId,
        performance_ids: perfIds,
        partial_payment: input.partial_payment,
        installment_id: input.installment_id,
        bundle_lesson_count: action === "prepaid_bundle" ? input.bundle_lesson_count : null,
        sheet_title: input.sheet_title,
        note: input.note,
      });
    } catch (err) {
      // Clean up the newly created manual receipt if resolution aborted before committing, so retrying never duplicates it.
      const stillExists = await this.store.getSumitReceipt(created.doc_id).catch(() => null);
      if (stillExists && stillExists.status === "pending_review") {
        await this.store.deleteManualReceipt(created.doc_id).catch(() => {});
      }
      throw err;
    }

    let calendarWarning: string | undefined;
    if (this.googleCalendar.enabled && resolved.matched_performance_ids.length > 0) {
      const cfg = await this.store.loadRuntimeConfig();
      for (const pid of resolved.matched_performance_ids) {
        try {
          const perf = await this.store.getPerformance(pid);
          if (perf.status !== "canceled" && perf.google_event_id) {
            const calRes = await this.syncPerformanceToGoogleCalendar(perf, cfg);
            if (calRes.warning && !calendarWarning) {
              calendarWarning = calRes.warning;
            }
          }
        } catch {
          // ignore if event was concurrently removed
        }
      }
    }

    console.log(
      `[receipt] created manual receipt doc_id=${resolved.doc_id} method=${paymentMethod} action=${action} status=${resolved.status}`,
    );

    return {
      ...resolved,
      ...(calendarWarning ? { calendar_warning: calendarWarning } : {}),
    };
  }

  async deleteManualReceipt(docId: number): Promise<{
    deleted: true;
    doc_id: number;
    sheet_warning?: string;
    calendar_warning?: string;
    credit_warning?: string;
  }> {
    if (this.resolvingReceiptIds.has(docId)) {
      throw new ApiError("הקבלה כבר נמצאת בעיבוד – אנא המתן רגע", 409);
    }
    this.resolvingReceiptIds.add(docId);
    try {
      const receipt = await this.store.getSumitReceipt(docId);
      if (!receipt) throw new ApiError("הקבלה לא נמצאה", 404);
      if (!isManualReceipt(receipt)) {
        throw new ApiError("לא ניתן למחוק קבלה שהגיעה מ-Sumit – ניתן להתעלם ממנה", 400);
      }

      let sheetWarning: string | undefined;
      let calendarWarning: string | undefined;
      let creditWarning: string | undefined;

      if (receipt.status !== "pending_review" && receipt.status !== "refund_notice") {
        const unassigned = await this.unassignSumitReceiptLocked(docId, {
          note: "נמחקה קבלה ידנית",
        });
        sheetWarning = unassigned.sheet_warning;
        calendarWarning = unassigned.calendar_warning;
        creditWarning = unassigned.credit_warning;
      }

      const deleted = await this.store.deleteManualReceipt(docId);
      if (!deleted) {
        throw new ApiError("מחיקת הקבלה הידנית נכשלה", 500);
      }

      console.log(`[receipt] deleted manual receipt doc_id=${docId} prev_status=${receipt.status}`);

      return {
        deleted: true,
        doc_id: docId,
        ...(sheetWarning ? { sheet_warning: sheetWarning } : {}),
        ...(calendarWarning ? { calendar_warning: calendarWarning } : {}),
        ...(creditWarning ? { credit_warning: creditWarning } : {}),
      };
    } finally {
      this.resolvingReceiptIds.delete(docId);
    }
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

  /** Fetches cached Sumit income items from budget-tracking (0 API calls unless refresh=true). */
  async listSumitProducts(refresh = false): Promise<SumitProductsResponse> {
    if (!this.sumitSync.budgetInternalUrl) {
      if (refresh) {
        throw new ApiError("סנכרון Sumit מול אפליקציית התקציב לא מוגדר (BUDGET_INTERNAL_URL)", 503);
      }
      return { configured: false, calls_this_month: 0, monthly_limit: 0, products: [] };
    }
    const headers: Record<string, string> = {};
    if (this.sumitSync.internalSecret) {
      headers["X-Internal-Secret"] = this.sumitSync.internalSecret;
    }
    const url = `${this.sumitSync.budgetInternalUrl}/api/internal/sumit/products${refresh ? "?refresh=true" : ""}`;
    let resp: Response;
    try {
      resp = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(refresh ? 30_000 : 10_000),
      });
    } catch (err) {
      if (!refresh) {
        return { configured: false, calls_this_month: 0, monthly_limit: 0, products: [] };
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new ApiError(
        `לא ניתן להתחבר לשירות Sumit באפליקציית התקציב (${this.sumitSync.budgetInternalUrl}): ${msg}`,
        502,
      );
    }
    if (!resp.ok) {
      const detail = extractRemoteErrorMessage(await resp.text().catch(() => ""));
      if (!refresh) {
        return { configured: false, calls_this_month: 0, monthly_limit: 0, products: [] };
      }
      if (resp.status === 429) {
        throw new ApiError(`חרגת ממכסת קריאות ה-API החודשית ל-Sumit${detail ? `: ${detail}` : ""}`, 429);
      }
      throw new ApiError(
        `טעינת רשימת המוצרים מ-Sumit נכשלה (HTTP ${resp.status})${detail ? `: ${detail}` : ""}`,
        502,
      );
    }
    const data = (await resp.json()) as Partial<SumitProductsResponse>;
    return {
      configured: Boolean(data.configured),
      calls_this_month: Number(data.calls_this_month ?? 0),
      monthly_limit: Number(data.monthly_limit ?? 0),
      products: Array.isArray(data.products) ? data.products : [],
    };
  }

  /** Fetches cached Sumit customers from budget-tracking (0 API calls unless refresh=true). */
  async listSumitCustomers(refresh = false): Promise<SumitCustomersResponse> {
    if (!this.sumitSync.budgetInternalUrl) {
      if (refresh) {
        throw new ApiError("סנכרון Sumit מול אפליקציית התקציב לא מוגדר (BUDGET_INTERNAL_URL)", 503);
      }
      return {
        configured: false,
        calls_this_month: 0,
        monthly_limit: 0,
        updated_at: null,
        customers: [],
      };
    }
    const headers: Record<string, string> = {};
    if (this.sumitSync.internalSecret) {
      headers["X-Internal-Secret"] = this.sumitSync.internalSecret;
    }
    const url = `${this.sumitSync.budgetInternalUrl}/api/internal/sumit/customers${refresh ? "?refresh=true" : ""}`;
    let resp: Response;
    try {
      resp = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(refresh ? 30_000 : 4_000),
      });
    } catch (err) {
      if (!refresh) {
        return {
          configured: false,
          calls_this_month: 0,
          monthly_limit: 0,
          updated_at: null,
          customers: [],
        };
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new ApiError(
        `לא ניתן להתחבר לשירות Sumit באפליקציית התקציב (${this.sumitSync.budgetInternalUrl}): ${msg}`,
        502,
      );
    }
    if (!resp.ok) {
      const detail = extractRemoteErrorMessage(await resp.text().catch(() => ""));
      if (!refresh) {
        return {
          configured: false,
          calls_this_month: 0,
          monthly_limit: 0,
          updated_at: null,
          customers: [],
        };
      }
      if (resp.status === 429) {
        throw new ApiError(`חרגת ממכסת קריאות ה-API החודשית ל-Sumit${detail ? `: ${detail}` : ""}`, 429);
      }
      throw new ApiError(
        `טעינת רשימת הלקוחות מ-Sumit נכשלה (HTTP ${resp.status})${detail ? `: ${detail}` : ""}`,
        502,
      );
    }
    const data = (await resp.json()) as Partial<SumitCustomersResponse>;
    return {
      configured: Boolean(data.configured),
      calls_this_month: Number(data.calls_this_month ?? 0),
      monthly_limit: Number(data.monthly_limit ?? 0),
      updated_at: typeof data.updated_at === "string" ? data.updated_at : null,
      customers: Array.isArray(data.customers) ? data.customers : [],
    };
  }

  /** Explicitly links (or unlinks) a CRM customer to an existing Sumit customer ID. */
  async linkCustomerToSumit(
    customerId: number,
    sumitCustomerId: number | null,
  ): Promise<Customer> {
    const existing = await this.store.getCustomer(customerId);
    if (this.store.setCustomerSumitId) {
      await this.store.setCustomerSumitId(customerId, sumitCustomerId);
    }
    if (existing.sumit_customer_id !== sumitCustomerId) {
      await this.store
        .createActivity(customerId, {
          kind: "note",
          content: sumitCustomerId
            ? `הלקוח קושר לכרטיס לקוח ב-Sumit (#${sumitCustomerId})`
            : "הוסר הקישור לכרטיס לקוח ב-Sumit",
        })
        .catch(() => {});
    }
    return this.store.getCustomer(customerId);
  }

  /**
   * Builds a complete, read-only preview of a Sumit payment request or receipt (0 Sumit API calls).
   * Document issue date is always today; for receipts, `payment_date` can differ from today and
   * drives the Income Sheet first column, year tab, and CRM `paid_at`.
   */
  async previewSumitDocument(
    input: SumitDocumentPreviewRequest,
  ): Promise<SumitDocumentPreviewResponse> {
    const [cfg, customer, sumitCustomersCache] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.getCustomer(input.customer_id),
      this.listSumitCustomers(false),
    ]);
    const today = todayIso(this.store.tz);
    const lineMode = input.line_mode ?? "per_event";
    const asDraft = Boolean(input.as_draft);
    const sumitDocType =
      input.document_type === "payment_request"
        ? SUMIT_DOC_TYPE_PAYMENT_REQUEST
        : SUMIT_DOC_TYPE_INVOICE_RECEIPT;

    let performances: Performance[] = [];
    if (Array.isArray(input.performance_ids) && input.performance_ids.length > 0) {
      const uniqueIds = Array.from(new Set(input.performance_ids));
      for (const pid of uniqueIds) {
        const perf = await this.store.getPerformance(pid);
        if (perf.customer_id !== customer.id) {
          throw new ApiError(
            `האירוע בתאריך ${formatIsoDateShort(perf.event_date)} שייך ללקוח אחר (${perf.customer_name})`,
            400,
          );
        }
        performances.push(perf);
      }
    } else {
      let from = input.from;
      let to = input.to;
      if (input.month) {
        const [yStr, mStr] = input.month.split("-");
        const year = Number.parseInt(yStr!, 10);
        const monthNum = Number.parseInt(mStr!, 10);
        const lastDay = new Date(Date.UTC(year, monthNum, 0)).getUTCDate();
        from = `${input.month}-01`;
        to = `${input.month}-${String(lastDay).padStart(2, "0")}`;
      }
      const listed = await this.store.listPerformances({
        customerId: customer.id,
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
      });
      const onlyOccurred = input.only_occurred ?? true;
      const onlyUnpaid = input.only_unpaid ?? true;
      const excludeAlreadyRequested =
        input.exclude_already_requested ?? (input.document_type === "payment_request");
      performances = listed.filter((p) => {
        if (p.status === "canceled") return false;
        if (onlyOccurred && p.event_date > today) return false;
        if (onlyUnpaid && p.payment_status === "paid") return false;
        if (excludeAlreadyRequested && p.payment_request_doc_id) return false;
        return true;
      });
    }

    performances.sort(
      (a, b) =>
        a.event_date.localeCompare(b.event_date) ||
        (a.event_time ?? "").localeCompare(b.event_time ?? "") ||
        a.id - b.id,
    );

    const createNewSumitCustomer = Boolean(input.create_new_sumit_customer);
    const effectiveSumitCustomerId = createNewSumitCustomer
      ? null
      : input.sumit_customer_id !== undefined
        ? input.sumit_customer_id
        : (customer.sumit_customer_id ?? null);

    const billingCustomer = buildBillingCustomer(customer, {
      customer_name_override: input.customer_name_override,
      email_address: input.email_address,
      whatsapp_phone: input.whatsapp_phone,
      customer_id_number_override: input.customer_id_number_override,
    });
    billingCustomer.sumit_customer_id = effectiveSumitCustomerId;

    let linkedSumitCustomer: SumitCustomerSummary | null = null;
    let suggestedMatches: ReturnType<typeof findSumitCustomerMatches> = [];
    let sumitLinkStatus: SumitCustomerLinkStatus;

    if (effectiveSumitCustomerId !== null) {
      sumitLinkStatus = "linked";
      linkedSumitCustomer =
        sumitCustomersCache.customers.find((c) => c.id === effectiveSumitCustomerId) ?? null;
    } else {
      suggestedMatches = findSumitCustomerMatches(
        customer,
        billingCustomer,
        sumitCustomersCache.customers,
      );
      if (createNewSumitCustomer) {
        sumitLinkStatus = "will_create_new";
      } else if (suggestedMatches.length > 0) {
        sumitLinkStatus = "suggested_match";
      } else if (
        sumitCustomersCache.configured &&
        sumitCustomersCache.customers.length === 0 &&
        !sumitCustomersCache.updated_at
      ) {
        sumitLinkStatus = "cache_empty";
      } else {
        sumitLinkStatus = "will_create_new";
      }
    }

    const lines = buildDocumentLines(performances, cfg, lineMode);
    const totalIls = roundShekels(lines.reduce((sum, l) => sum + l.total_ils, 0));
    // Document issue date is ALWAYS today (statutory accounting rule in Israel).
    const documentDate = today;
    const paymentDate =
      input.document_type === "receipt" ? (input.payment_date || today) : null;

    let dueDate: string | null = null;
    if (input.document_type === "payment_request") {
      if (input.due_date !== undefined) {
        dueDate = input.due_date;
      } else {
        const dueDates = performances
          .map((p) => p.payment_due_date)
          .filter((d): d is string => Boolean(d))
          .sort();
        dueDate = dueDates.length > 0 ? dueDates[dueDates.length - 1]! : null;
      }
    }

    const description =
      input.description?.trim() ||
      buildDefaultDocumentDescription(performances, cfg, billingCustomer.name, input.month);
    const paymentRequestText =
      input.document_type === "payment_request" ? (input.payment_request_text?.trim() ?? "") : "";
    const paymentMethod =
      input.document_type === "receipt" ? (input.payment_method ?? "bank_transfer") : null;
    const paymentReference =
      input.document_type === "receipt" ? (input.payment_reference?.trim() ?? "") : "";

    const emailAddress = (input.email_address ?? billingCustomer.email).trim();
    const sendEmail = asDraft ? false : (input.send_email ?? Boolean(emailAddress));
    const whatsappPhone = (input.whatsapp_phone ?? billingCustomer.phone).trim();
    const prepareWhatsapp = asDraft ? false : (input.prepare_whatsapp ?? Boolean(whatsappPhone));

    const originalPr =
      input.document_type === "receipt" ? inferOriginalPaymentRequest(performances) : null;

    const blockingErrors: string[] = [];
    const warnings: string[] = [];

    if (performances.length === 0) {
      blockingErrors.push("לא נמצאו אירועים או שיעורים מתאימים להפקת מסמך");
    }
    if (!billingCustomer.name) {
      blockingErrors.push("חסר שם לקוח להפקת המסמך");
    }
    for (const p of performances) {
      const d = formatIsoDateShort(p.event_date);
      if (p.status === "canceled") {
        blockingErrors.push(`לא ניתן להפיק מסמך לאירוע מבוטל (${d})`);
      }
      if (p.price_ils === null || p.price_ils <= 0) {
        blockingErrors.push(`לאירוע בתאריך ${d} חסר מחיר – יש להזין מחיר לפני הפקת המסמך`);
      }
      if (input.document_type === "payment_request") {
        if (p.payment_request_doc_id) {
          const num = p.payment_request_doc_number ? ` #${p.payment_request_doc_number}` : "";
          warnings.push(`לאירוע בתאריך ${d} כבר הופקה דרישת תשלום${num}`);
        }
        if (p.payment_status === "paid") {
          warnings.push(`האירוע בתאריך ${d} כבר מסומן כשולם`);
        }
      } else if (p.sumit_doc_id || p.payment_status === "paid") {
        const num = p.sumit_doc_number ? ` #${p.sumit_doc_number}` : "";
        warnings.push(`האירוע בתאריך ${d} כבר משויך לקבלה${num} או מסומן כשולם`);
      }
    }

    if (sumitLinkStatus === "suggested_match" && suggestedMatches.length > 0) {
      const topLabels = suggestedMatches
        .slice(0, 2)
        .map((m) => `"${m.customer.name}" (#${m.customer.id})`)
        .join(" או ");
      warnings.push(
        `לקוח זה אינו מקושר עדיין ל-Sumit ונמצא לקוח דומה ב-Sumit (${topLabels}) – בחר לקישור כדי למנוע כפילות, או אשר יצירת לקוח חדש`,
      );
    } else if (sumitLinkStatus === "cache_empty") {
      warnings.push(
        "רשימת הלקוחות מ-Sumit טרם סונכרנה – מומלץ לרענן לקוחות מ-Sumit (קריאת API אחת) כדי למנוע כפילות לקוח",
      );
    }

    if (sendEmail && !emailAddress) {
      blockingErrors.push("סומנה שליחה במייל אך חסרה כתובת אימייל ללקוח");
    }
    if (prepareWhatsapp && !whatsappPhone) {
      blockingErrors.push("סומנה שליחה בוואטסאפ אך חסר מספר טלפון ללקוח");
    }
    if (!this.sumitSync.budgetInternalUrl) {
      warnings.push("חיבור Sumit מול אפליקציית התקציב אינו מוגדר (BUDGET_INTERNAL_URL)");
    }

    const whatsappPreview = buildSumitDocumentWhatsappMessage({
      document_type: input.document_type,
      customer_name: billingCustomer.name,
      contact_name: customer.payer_name?.trim() || customer.full_name.trim(),
      description,
      total_ils: totalIls,
      doc_number: null,
      document_url: "[קישור למסמך יתווסף אוטומטית לאחר ההפקה]",
      sender_name: cfg.settings.sender_name,
      phone: whatsappPhone,
    });

    const previewToken = computeSumitPreviewToken({
      document_type: input.document_type,
      customer_id: customer.id,
      performance_ids: performances.map((p) => p.id),
      total_ils: totalIls,
      document_date: documentDate,
      payment_date: paymentDate,
      sumit_customer_id: effectiveSumitCustomerId,
      create_new_sumit_customer: createNewSumitCustomer,
      as_draft: asDraft,
    });

    return {
      preview_token: previewToken,
      document_type: input.document_type,
      sumit_doc_type: sumitDocType,
      line_mode: lineMode,
      document_date: documentDate,
      payment_date: paymentDate,
      due_date: dueDate,
      description,
      payment_request_text: paymentRequestText,
      as_draft: asDraft,
      customer: billingCustomer,
      sumit_link: {
        status: sumitLinkStatus,
        linked_customer: linkedSumitCustomer,
        suggested_matches: suggestedMatches,
        cache_updated_at: sumitCustomersCache.updated_at,
        cached_count: sumitCustomersCache.customers.length,
      },
      performances: performances.map((p) => {
        const { productTitle, sumitItemName } = resolveSumitItemName(p, cfg);
        return {
          id: p.id,
          event_date: p.event_date,
          event_time: p.event_time,
          product_key: p.product_key,
          product_title: productTitle,
          sumit_item_name: sumitItemName,
          price_ils: p.price_ils,
          status: p.status,
          payment_status: p.payment_status ?? "unpaid",
          payment_request_doc_id: p.payment_request_doc_id ?? null,
          payment_request_doc_number: p.payment_request_doc_number ?? null,
          sumit_doc_id: p.sumit_doc_id ?? null,
          sumit_doc_number: p.sumit_doc_number ?? null,
        };
      }),
      lines,
      total_ils: totalIls,
      original_document_id: originalPr?.doc_id ?? null,
      original_document_number: originalPr?.doc_number ?? null,
      payment_method: paymentMethod,
      payment_reference: paymentReference,
      delivery: {
        send_email: sendEmail,
        email_address: emailAddress,
        prepare_whatsapp: prepareWhatsapp,
        whatsapp_phone: whatsappPhone,
        whatsapp_preview_text: whatsappPreview.text,
      },
      warnings,
      blocking_errors: blockingErrors,
      sumit_configured: Boolean(this.sumitSync.budgetInternalUrl),
    };
  }

  /**
   * Issues a Sumit payment request (Type=13) or VAT-exempt invoice/receipt (Type=1) through
   * budget-tracking's quota-guarded gateway, immediately updates CRM performances + Income Sheet +
   * Google Calendar, and returns PDF/payment/WhatsApp links.
   */
  async issueSumitDocument(
    input: SumitDocumentIssueRequest,
    opts?: { requirePreviewToken?: boolean },
  ): Promise<SumitDocumentIssueResponse> {
    if (!this.sumitSync.budgetInternalUrl) {
      throw new ApiError("סנכרון Sumit מול אפליקציית התקציב לא מוגדר (BUDGET_INTERNAL_URL)", 503);
    }
    if (this.issuingSumitCustomerIds.has(input.customer_id)) {
      throw new ApiError("מסמך עבור לקוח זה כבר נמצא בתהליך הפקה – אנא המתן רגע", 409);
    }
    this.issuingSumitCustomerIds.add(input.customer_id);
    try {
      const preview = await this.previewSumitDocument(input);
      const effectiveLines =
        input.lines_override && input.lines_override.length > 0
          ? input.lines_override.map((l) => ({
              item_name: l.item_name.trim(),
              description: (l.description ?? "").trim(),
              quantity: l.quantity,
              unit_price_ils: roundShekels(l.unit_price_ils),
              total_ils: roundShekels(l.quantity * l.unit_price_ils),
            }))
          : preview.lines;
      const effectiveTotal = roundShekels(
        effectiveLines.reduce((sum, l) => sum + l.total_ils, 0),
      );

      if (preview.blocking_errors.length > 0) {
        // If custom lines were supplied and the only blocking error was missing event price, allow it.
        const remainingBlocking =
          input.lines_override && input.lines_override.length > 0
            ? preview.blocking_errors.filter((e) => !e.includes("חסר מחיר"))
            : preview.blocking_errors;
        if (remainingBlocking.length > 0) {
          throw new ApiError(remainingBlocking[0]!, 400);
        }
      }
      if (effectiveTotal <= 0) {
        throw new ApiError("סכום המסמך חייב להיות גדול מ-0", 400);
      }

      if (opts?.requirePreviewToken) {
        const provided = input.preview_token?.trim();
        if (!provided || provided !== preview.preview_token) {
          throw new ApiError(
            "נדרש אישור על תצוגה מקדימה עדכנית לפני הפקת מסמך ב-Sumit – יש להריץ preview_sumit_document ולהציג למשתמש לאישור",
            409,
          );
        }
      }

      // Guard against accidental duplicate Sumit customers when similar names/phones/emails exist in Sumit.
      if (
        !preview.as_draft &&
        preview.customer.sumit_customer_id === null &&
        preview.sumit_link.suggested_matches.length > 0 &&
        !input.create_new_sumit_customer
      ) {
        const top = preview.sumit_link.suggested_matches
          .slice(0, 2)
          .map((m) => `"${m.customer.name}" (#${m.customer.id})`)
          .join(" או ");
        throw new ApiError(
          `לקוח זה אינו מקושר ל-Sumit ונמצאו לקוחות דומים ב-Sumit (${top}). בחר לקוח קיים לקישור כדי למנוע כפילות, או אשר במפורש יצירת לקוח חדש`,
          409,
        );
      }

      if (!preview.as_draft && !input.confirm_duplicate) {
        if (preview.document_type === "payment_request") {
          const alreadyReq = preview.performances.find((p) => Boolean(p.payment_request_doc_id));
          if (alreadyReq) {
            throw new ApiError(
              `לאירוע בתאריך ${formatIsoDateShort(alreadyReq.event_date)} כבר הופקה דרישת תשלום קיימת – אשר במפורש אם ברצונך להפיק שוב`,
              409,
            );
          }
        } else {
          const alreadyPaid = preview.performances.find(
            (p) => Boolean(p.sumit_doc_id) || p.payment_status === "paid",
          );
          if (alreadyPaid) {
            throw new ApiError(
              `לאירוע בתאריך ${formatIsoDateShort(alreadyPaid.event_date)} כבר קיימת קבלה או שהוא מסומן כשולם – אשר במפורש אם ברצונך להפיק שוב`,
              409,
            );
          }
        }
      }

      const paymentMethod = preview.payment_method ?? "bank_transfer";
      const customerCreateMode: SumitCustomerCreateMode = preview.customer.sumit_customer_id
        ? "linked"
        : input.create_new_sumit_customer || preview.sumit_link.cache_updated_at !== null
          ? "create_new"
          : "auto";
      const sumitPayload = buildSumitCreatePayload({
        document_type: preview.document_type,
        document_date: preview.document_date,
        payment_date: preview.payment_date,
        due_date: preview.due_date,
        description: preview.description,
        payment_request_text: preview.payment_request_text,
        as_draft: preview.as_draft,
        customer: preview.customer,
        customer_create_mode: customerCreateMode,
        lines: effectiveLines,
        total_ils: effectiveTotal,
        original_document_id: preview.original_document_id,
        payment_method: paymentMethod,
        payment_reference: preview.payment_reference,
        send_email: preview.delivery.send_email,
        email_address: preview.delivery.email_address,
      });

      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (this.sumitSync.internalSecret) {
        headers["X-Internal-Secret"] = this.sumitSync.internalSecret;
      }

      // Budget-tracking records income transactions by actual payment date (matching the Income Sheet).
      const budgetDate =
        preview.document_type === "receipt"
          ? (preview.payment_date ?? preview.document_date)
          : preview.document_date;

      let resp: Response;
      try {
        resp = await fetch(`${this.sumitSync.budgetInternalUrl}/api/internal/sumit/documents`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            payload: sumitPayload,
            doc_type: preview.sumit_doc_type,
            date: budgetDate,
            customer: preview.customer.name,
            customer_phone: preview.customer.phone || null,
            customer_email: preview.customer.email || null,
            description: preview.description || null,
            is_draft: preview.as_draft,
            total_shekels: effectiveTotal,
            items: effectiveLines.map((l) => ({
              name: l.item_name,
              quantity: l.quantity,
              total: l.total_ils,
            })),
          }),
          signal: AbortSignal.timeout(35_000),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new ApiError(
          `לא ניתן להתחבר לשירות Sumit באפליקציית התקציב (${this.sumitSync.budgetInternalUrl}): ${msg}`,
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
        if (resp.status === 429) {
          throw new ApiError(
            `חרגת ממכסת קריאות ה-API החודשית ל-Sumit${detail ? `: ${detail}` : ""}`,
            429,
          );
        }
        if (resp.status === 400 && /not configured/i.test(detail)) {
          throw new ApiError(
            "חיבור Sumit אינו מוגדר באפליקציית התקציב (חסרים SUMIT_API_KEY / SUMIT_COMPANY_ID)",
            502,
          );
        }
        throw new ApiError(
          `הפקת המסמך ב-Sumit נכשלה (HTTP ${resp.status})${detail ? `: ${detail}` : ""}`,
          502,
        );
      }

      const created = (await resp.json()) as {
        doc_id: number;
        doc_number: number | null;
        customer_id: number | null;
        document_download_url: string | null;
        document_payment_url: string | null;
        calls_this_month: number;
        monthly_limit: number;
        budget_imported: boolean;
        budget_held: boolean;
      };

      const sumitCustomerId = created.customer_id ?? preview.customer.sumit_customer_id;
      if (sumitCustomerId && this.store.setCustomerSumitId) {
        await this.store
          .setCustomerSumitId(preview.customer.customer_id, sumitCustomerId)
          .catch((err: unknown) => {
            console.warn(
              `[sumit] failed to persist sumit_customer_id=${sumitCustomerId} on customer=${preview.customer.customer_id}:`,
              err instanceof Error ? err.message : String(err),
            );
          });
      }

      const [cfg, freshCustomer] = await Promise.all([
        this.store.loadRuntimeConfig(),
        this.store.getCustomer(preview.customer.customer_id),
      ]);
      const whatsappLinkTarget =
        preview.document_type === "payment_request"
          ? created.document_payment_url || created.document_download_url
          : created.document_download_url;
      const whatsappMsg = buildSumitDocumentWhatsappMessage({
        document_type: preview.document_type,
        customer_name: preview.customer.name,
        contact_name: freshCustomer.payer_name?.trim() || freshCustomer.full_name.trim(),
        description: preview.description,
        total_ils: effectiveTotal,
        doc_number: created.doc_number,
        document_url: whatsappLinkTarget,
        sender_name: cfg.settings.sender_name,
        phone: preview.delivery.whatsapp_phone,
      });

      const perfIds = preview.performances.map((p) => p.id);
      const docTypeLabel =
        preview.document_type === "payment_request" ? "דרישת תשלום" : "קבלה";
      const docNumLabel = created.doc_number ? ` #${created.doc_number}` : "";

      if (preview.as_draft) {
        await this.store
          .createActivity(preview.customer.customer_id, {
            kind: "note",
            content: `הופקה טיוטת ${docTypeLabel}${docNumLabel} ב-Sumit על סך ${formatIls(effectiveTotal)} (${preview.description})`,
          })
          .catch(() => {});

        return {
          doc_id: created.doc_id,
          doc_number: created.doc_number,
          document_type: preview.document_type,
          sumit_doc_type: preview.sumit_doc_type,
          is_draft: true,
          customer_id: preview.customer.customer_id,
          sumit_customer_id: sumitCustomerId,
          performance_ids: perfIds,
          total_ils: effectiveTotal,
          document_date: preview.document_date,
          payment_date: preview.payment_date,
          document_download_url: created.document_download_url ?? null,
          document_payment_url: created.document_payment_url ?? null,
          email_sent: false,
          email_address: null,
          whatsapp: {
            prepared: false,
            phone: preview.delivery.whatsapp_phone,
            text: whatsappMsg.text,
            url: null,
          },
          calls_this_month: Number(created.calls_this_month ?? 0),
          monthly_limit: Number(created.monthly_limit ?? 0),
          budget_imported: false,
          budget_held: false,
          receipt: null,
        };
      }

      const inserted = await this.store.insertSumitReceipt({
        doc_id: created.doc_id,
        doc_number: created.doc_number,
        doc_date: preview.document_date,
        payment_date: preview.payment_date,
        customer_name: preview.customer.name,
        customer_phone: preview.customer.phone || null,
        customer_email: preview.customer.email || null,
        description: preview.description,
        total_agorot: Math.round(effectiveTotal * 100),
        doc_type: preview.sumit_doc_type,
        is_credit: false,
        items: effectiveLines.map((l) => ({
          name: l.item_name,
          quantity: l.quantity,
          total: l.total_ils,
        })),
        source: "sumit",
        payment_method:
          preview.document_type === "receipt" ? mapSumitPaymentMethodToManual(paymentMethod) : null,
        status: "pending_review",
        matched_customer_id: preview.customer.customer_id,
        matched_performance_ids: perfIds,
        ai_suggestion: null,
        resolution_note: `הופק ישירות מה-CRM (${docTypeLabel}${docNumLabel})`,
        sheet_synced_at: null,
        document_download_url: created.document_download_url ?? null,
        document_payment_url: created.document_payment_url ?? null,
        resolved_at: null,
      });

      let resolvedReceipt: SumitReceiptRecord = inserted;
      let sheetWarning: string | undefined;
      let resolutionWarning: string | undefined;
      let calendarWarning: string | undefined;

      try {
        const resolved = await this.resolveSumitReceipt(created.doc_id, {
          action: "match_events",
          customer_id: preview.customer.customer_id,
          performance_ids: perfIds,
          note: `הופק ישירות מה-CRM (${docTypeLabel}${docNumLabel})`,
          allow_overwrite_payment_request: Boolean(input.confirm_duplicate),
        });
        resolvedReceipt = resolved;
        sheetWarning = resolved.sheet_warning;
      } catch (err) {
        resolutionWarning =
          err instanceof Error
            ? `המסמך הופק ב-Sumit בהצלחה, אך שיוך האירועים/האקסל ב-CRM דורש השלמה ידנית: ${err.message}`
            : "המסמך הופק ב-Sumit בהצלחה, אך שיוך האירועים ב-CRM נכשל";
      }

      if (
        !resolutionWarning &&
        this.googleCalendar.enabled &&
        resolvedReceipt.matched_performance_ids.length > 0
      ) {
        for (const pid of resolvedReceipt.matched_performance_ids) {
          try {
            const perf = await this.store.getPerformance(pid);
            if (perf.status !== "canceled" && perf.google_event_id) {
              const calRes = await this.syncPerformanceToGoogleCalendar(perf, cfg);
              if (calRes.warning && !calendarWarning) {
                calendarWarning = calRes.warning;
              }
            }
          } catch {
            // ignore if event was concurrently removed
          }
        }
      }

      const emailNote =
        preview.delivery.send_email && preview.delivery.email_address
          ? ` · נשלח במייל ל-${preview.delivery.email_address}`
          : "";
      await this.store
        .createActivity(preview.customer.customer_id, {
          kind: "note",
          content: `הופקה ${docTypeLabel}${docNumLabel} ב-Sumit על סך ${formatIls(effectiveTotal)} (${preview.description})${emailNote}`,
        })
        .catch(() => {});

      console.log(
        `[sumit] issued ${preview.document_type} doc_id=${created.doc_id} number=${created.doc_number ?? "-"} customer=${preview.customer.customer_id} events=${perfIds.length} total=${effectiveTotal} docDate=${preview.document_date} payDate=${preview.payment_date ?? "-"} email=${preview.delivery.send_email}`,
      );

      return {
        doc_id: created.doc_id,
        doc_number: created.doc_number,
        document_type: preview.document_type,
        sumit_doc_type: preview.sumit_doc_type,
        is_draft: false,
        customer_id: preview.customer.customer_id,
        sumit_customer_id: sumitCustomerId,
        performance_ids: perfIds,
        total_ils: effectiveTotal,
        document_date: preview.document_date,
        payment_date: preview.payment_date,
        document_download_url: created.document_download_url ?? null,
        document_payment_url: created.document_payment_url ?? null,
        email_sent: Boolean(preview.delivery.send_email && preview.delivery.email_address),
        email_address:
          preview.delivery.send_email && preview.delivery.email_address
            ? preview.delivery.email_address
            : null,
        whatsapp: {
          prepared: Boolean(preview.delivery.prepare_whatsapp && whatsappMsg.url),
          phone: preview.delivery.whatsapp_phone,
          text: whatsappMsg.text,
          url: preview.delivery.prepare_whatsapp ? whatsappMsg.url : null,
        },
        calls_this_month: Number(created.calls_this_month ?? 0),
        monthly_limit: Number(created.monthly_limit ?? 0),
        budget_imported: Boolean(created.budget_imported),
        budget_held: Boolean(created.budget_held),
        receipt: resolvedReceipt,
        ...(sheetWarning ? { sheet_warning: sheetWarning } : {}),
        ...(calendarWarning ? { calendar_warning: calendarWarning } : {}),
        ...(resolutionWarning ? { resolution_warning: resolutionWarning } : {}),
      };
    } finally {
      this.issuingSumitCustomerIds.delete(input.customer_id);
    }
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
