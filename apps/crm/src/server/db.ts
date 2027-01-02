import crypto from "node:crypto";
import mysql, { type Pool, type PoolConnection, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import { computeAutoEventStatus, hasEventEnded } from "../shared/eventStatus.js";
import { normalizePaymentLinksByDuration } from "../shared/paymentLinks.js";
import {
  deriveAggregatePaymentFromInstallments,
  doInstallmentsMatchPrice,
  normalizePaymentTerms,
  normalizeRelativePaymentTerms,
  sortInstallmentsByDate,
} from "../shared/paymentTerms.js";
import { receiptToPaymentSource } from "../shared/pendingReceipts.js";
import {
  productDefaultPaymentTerms,
  productDefaultReminderAfter,
  productDefaultReminderBefore,
  productUsesPrepaidCredits,
} from "../shared/productCapabilities.js";
import {
  isManualActivityKind,
  MANUAL_RECEIPT_DOC_ID_BASE,
  normalizeRecurrenceIntervalWeeks,
  type ActivityKind,
  type BusinessSettings,
  type CalendarLessonExtraction,
  type CalendarLessonImportRecord,
  type CalendarLessonImportStatus,
  type CalendarLessonMissingField,
  type Customer,
  type CustomerActivity,
  type CustomerStatus,
  type EventKind,
  type ImportCard,
  type ImportCommitResponse,
  type ImportSkippedRow,
  type ManualActivityKind,
  type ManualPaymentMethod,
  type MessageChannel,
  type MessageLogEntry,
  type MessageMode,
  type NotificationItem,
  type NotificationKind,
  type PaymentInstallment,
  type PaymentInstallmentInput,
  type PaymentSource,
  type PaymentStatus,
  type PaymentTerms,
  type Performance,
  type PerformancePaymentEntry,
  type PerformanceStatus,
  type ProductConfig,
  type ProductKind,
  type PushNotificationPreferences,
  type PushSubscriptionSummary,
  type ReceiptResolutionAction,
  type ReceiptSource,
  type RecurrenceIntervalWeeks,
  type RecurringLessonSeries,
  type RuntimeConfig,
  type StatusConfig,
  type SumitAiAction,
  type SumitAiSuggestion,
  type SumitReceiptItem,
  type SumitReceiptRecord,
  type SumitReceiptStatus,
} from "../shared/types.js";
import {
  DEFAULT_PAYMENT_LINK_TEMPLATE,
  DEFAULT_PAYMENT_REMINDER_AFTER_TEMPLATE,
  DEFAULT_PAYMENT_REMINDER_BEFORE_TEMPLATE,
  DEFAULT_PRODUCTS,
  DEFAULT_PUSH_PREFERENCES,
  DEFAULT_SETTINGS,
  DEFAULT_STATUSES,
  DEFAULT_VOCAL_LESSON_PRODUCT,
} from "./defaults.js";
import * as ingest from "./ingest.js";
import {
  addDaysIso,
  daysBetweenIso,
  isoWeekday,
  localDateTimeParts,
  nowIso,
  shiftIsoDate,
  todayIso,
  todayStamp,
} from "./time.js";

export class ApiError extends Error {
  readonly code: number;

  constructor(message: string, code = 400) {
    super(message);
    this.name = "ApiError";
    this.code = code;
  }
}

export interface GoogleCalendarWatchChannel {
  channelId: string;
  resourceId: string;
  token: string;
  webhookUrl: string;
  expirationMs: number;
}

// Physical MySQL table `leads` and foreign-key columns `lead_id` are kept as-is
// for non-destructive backwards compatibility with the live production database and safe rollbacks.
const SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS leads (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    full_name VARCHAR(255) NOT NULL,
    role VARCHAR(120) NOT NULL DEFAULT '',
    id_number VARCHAR(64) NOT NULL DEFAULT '',
    phone VARCHAR(100) NOT NULL DEFAULT '',
    email VARCHAR(255) NOT NULL DEFAULT '',
    address VARCHAR(255) NOT NULL DEFAULT '',
    city VARCHAR(120) NOT NULL DEFAULT '',
    region VARCHAR(120) NOT NULL DEFAULT '',
    organization VARCHAR(255) NOT NULL DEFAULT '',
    status VARCHAR(64) NOT NULL DEFAULT 'new',
    products_json TEXT NOT NULL,
    next_contact_date VARCHAR(20) NULL,
    notes TEXT NOT NULL,
    followup_due_at VARCHAR(32) NULL,
    followup_sent_at VARCHAR(32) NULL,
    created_at VARCHAR(32) NOT NULL,
    tags VARCHAR(500) NOT NULL DEFAULT '',
    source VARCHAR(255) NOT NULL DEFAULT '',
    payer_name VARCHAR(255) NOT NULL DEFAULT '',
    payer_phone VARCHAR(100) NOT NULL DEFAULT '',
    payer_email VARCHAR(255) NOT NULL DEFAULT '',
    lesson_default_duration INT NULL,
    lesson_default_price_ils DECIMAL(12, 2) NULL,
    lesson_default_location VARCHAR(255) NOT NULL DEFAULT '',
    prepaid_lesson_credits INT NOT NULL DEFAULT 0,
    trusted_student TINYINT(1) NOT NULL DEFAULT 0,
    sumit_customer_id BIGINT NULL,
    INDEX idx_leads_followup (followup_sent_at, followup_due_at),
    INDEX idx_leads_next_contact (next_contact_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS customer_activities (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    lead_id BIGINT NOT NULL,
    kind VARCHAR(32) NOT NULL,
    content TEXT NOT NULL,
    amount_ils DECIMAL(12, 2) NULL,
    metadata_json TEXT NOT NULL,
    created_at VARCHAR(32) NOT NULL,
    updated_at VARCHAR(32) NULL,
    INDEX idx_activities_lead_created (lead_id, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS statuses (
    status_key VARCHAR(64) PRIMARY KEY,
    label VARCHAR(120) NOT NULL,
    sort_order INT NOT NULL DEFAULT 0
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS message_log (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    lead_id BIGINT NOT NULL,
    channel VARCHAR(32) NOT NULL,
    subject VARCHAR(500) NOT NULL DEFAULT '',
    body TEXT NOT NULL,
    mode VARCHAR(32) NOT NULL,
    error TEXT NOT NULL,
    sent_at VARCHAR(32) NOT NULL,
    INDEX idx_message_log_lead (lead_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS notifications (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    lead_id BIGINT NULL,
    kind VARCHAR(32) NOT NULL,
    text TEXT NOT NULL,
    created_at VARCHAR(32) NOT NULL,
    is_read TINYINT(1) NOT NULL DEFAULT 0,
    INDEX idx_notifications_unread (is_read, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS app_settings (
    id TINYINT PRIMARY KEY,
    business_name VARCHAR(255) NOT NULL,
    sender_name VARCHAR(255) NOT NULL,
    followup_days INT NOT NULL DEFAULT 4,
    whatsapp_template TEXT NOT NULL,
    followup_subject VARCHAR(500) NOT NULL,
    followup_body TEXT NOT NULL,
    payment_link_whatsapp_template TEXT NULL,
    payment_reminder_before_template TEXT NULL,
    payment_reminder_after_template TEXT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS products (
    product_key VARCHAR(64) PRIMARY KEY,
    title VARCHAR(255) NOT NULL,
    summary TEXT NOT NULL,
    videos_json TEXT NOT NULL,
    pdf VARCHAR(1000) NOT NULL DEFAULT '',
    email_subject VARCHAR(500) NOT NULL,
    email_body TEXT NOT NULL,
    sort_order INT NOT NULL DEFAULT 0,
    kind VARCHAR(32) NOT NULL DEFAULT 'performance',
    default_duration_minutes INT NULL,
    default_price_ils DECIMAL(12, 2) NULL,
    payment_link VARCHAR(1000) NOT NULL DEFAULT '',
    payment_links_by_duration_json TEXT NULL,
    supports_recurrence TINYINT(1) NULL,
    uses_prepaid_credits TINYINT(1) NULL,
    default_payment_terms VARCHAR(32) NULL,
    default_reminder_before TINYINT(1) NULL,
    default_reminder_after TINYINT(1) NULL,
    track_missing_next_event TINYINT(1) NULL,
    sumit_item_name VARCHAR(255) NOT NULL DEFAULT ''
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS recurring_lesson_series (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    lead_id BIGINT NOT NULL,
    product_key VARCHAR(64) NULL,
    weekday TINYINT NOT NULL,
    interval_weeks TINYINT NOT NULL DEFAULT 1,
    anchor_date VARCHAR(20) NULL,
    event_time VARCHAR(10) NULL,
    duration_minutes INT NOT NULL DEFAULT 45,
    location VARCHAR(255) NOT NULL DEFAULT '',
    price_ils DECIMAL(12, 2) NULL,
    start_date VARCHAR(20) NOT NULL,
    end_date VARCHAR(20) NULL,
    notes TEXT NOT NULL,
    payment_terms VARCHAR(32) NOT NULL DEFAULT 'same_day',
    payment_reminders_enabled TINYINT(1) NOT NULL DEFAULT 1,
    payment_reminder_before_enabled TINYINT(1) NOT NULL DEFAULT 1,
    payment_reminder_after_enabled TINYINT(1) NOT NULL DEFAULT 1,
    active TINYINT(1) NOT NULL DEFAULT 1,
    created_at VARCHAR(32) NOT NULL,
    updated_at VARCHAR(32) NULL,
    INDEX idx_recurring_series_lead (lead_id, active)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS recurring_series_skips (
    series_id BIGINT NOT NULL,
    original_date VARCHAR(20) NOT NULL,
    PRIMARY KEY (series_id, original_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS performances (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    lead_id BIGINT NOT NULL,
    product_key VARCHAR(64) NULL,
    event_kind VARCHAR(32) NOT NULL DEFAULT 'performance',
    event_date VARCHAR(20) NOT NULL,
    event_time VARCHAR(10) NULL,
    duration_minutes INT NOT NULL DEFAULT 60,
    location VARCHAR(255) NOT NULL DEFAULT '',
    price_ils DECIMAL(12, 2) NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'scheduled',
    notes TEXT NOT NULL,
    google_event_id VARCHAR(255) NULL,
    google_synced_at VARCHAR(32) NULL,
    reminder_sent_at VARCHAR(32) NULL,
    thank_you_sent_at VARCHAR(32) NULL,
    skip_automations TINYINT(1) NOT NULL DEFAULT 0,
    series_id BIGINT NULL,
    series_original_date VARCHAR(20) NULL,
    series_exception TINYINT(1) NOT NULL DEFAULT 0,
    payment_status VARCHAR(32) NOT NULL DEFAULT 'unpaid',
    payment_source VARCHAR(32) NOT NULL DEFAULT 'none',
    payment_terms VARCHAR(32) NOT NULL DEFAULT 'same_day',
    payment_due_date VARCHAR(20) NULL,
    paid_at VARCHAR(20) NULL,
    paid_amount_ils DECIMAL(12, 2) NOT NULL DEFAULT 0,
    sumit_doc_id BIGINT NULL,
    sumit_doc_number BIGINT NULL,
    payment_request_doc_id BIGINT NULL,
    payment_request_doc_number BIGINT NULL,
    payment_request_issued_at VARCHAR(20) NULL,
    payment_link_sent_at VARCHAR(32) NULL,
    payment_reminder_before_sent_at VARCHAR(32) NULL,
    payment_reminder_after_sent_at VARCHAR(32) NULL,
    payment_reminder_dismissed_at VARCHAR(32) NULL,
    payment_reminder_snoozed_until VARCHAR(20) NULL,
    payment_reminders_enabled TINYINT(1) NOT NULL DEFAULT 0,
    payment_reminder_before_enabled TINYINT(1) NOT NULL DEFAULT 0,
    payment_reminder_after_enabled TINYINT(1) NOT NULL DEFAULT 0,
    sheet_synced_at VARCHAR(32) NULL,
    sheet_row_tab VARCHAR(32) NULL,
    sheet_row_customer VARCHAR(255) NULL,
    sheet_row_date VARCHAR(32) NULL,
    sheet_row_title VARCHAR(255) NULL,
    sheet_consolidated_by_doc_id BIGINT NULL,
    created_at VARCHAR(32) NOT NULL,
    updated_at VARCHAR(32) NULL,
    INDEX idx_performances_date (event_date, event_time),
    INDEX idx_performances_lead_date (lead_id, event_date),
    INDEX idx_performances_status_date (status, event_date),
    INDEX idx_performances_series (series_id, series_original_date),
    INDEX idx_performances_payment (payment_status, event_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS performance_payment_installments (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    performance_id BIGINT NOT NULL,
    due_date VARCHAR(20) NOT NULL,
    amount_ils DECIMAL(12, 2) NOT NULL,
    label VARCHAR(120) NOT NULL DEFAULT '',
    payment_status VARCHAR(32) NOT NULL DEFAULT 'unpaid',
    payment_source VARCHAR(32) NOT NULL DEFAULT 'none',
    paid_at VARCHAR(20) NULL,
    sumit_doc_id BIGINT NULL,
    sumit_doc_number BIGINT NULL,
    reminder_after_sent_at VARCHAR(32) NULL,
    reminder_dismissed_at VARCHAR(32) NULL,
    reminder_snoozed_until VARCHAR(20) NULL,
    sheet_synced_at VARCHAR(32) NULL,
    sheet_row_tab VARCHAR(32) NULL,
    sheet_row_customer VARCHAR(255) NULL,
    sheet_row_date VARCHAR(32) NULL,
    sheet_row_title VARCHAR(255) NULL,
    created_at VARCHAR(32) NOT NULL,
    updated_at VARCHAR(32) NULL,
    INDEX idx_perf_installments_perf (performance_id, due_date, id),
    INDEX idx_perf_installments_sumit (sumit_doc_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS performance_receipt_payments (
    performance_id BIGINT NOT NULL,
    doc_id BIGINT NOT NULL,
    doc_number BIGINT NULL,
    amount_ils DECIMAL(12, 2) NOT NULL,
    paid_at VARCHAR(20) NOT NULL,
    payment_source VARCHAR(32) NOT NULL DEFAULT 'sumit',
    created_at VARCHAR(32) NOT NULL,
    PRIMARY KEY (performance_id, doc_id),
    INDEX idx_perf_receipt_payments_doc (doc_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS sumit_receipts (
    doc_id BIGINT PRIMARY KEY,
    doc_number BIGINT NULL,
    doc_date VARCHAR(20) NOT NULL,
    payment_date VARCHAR(20) NULL,
    customer_name VARCHAR(255) NOT NULL DEFAULT '',
    customer_phone VARCHAR(100) NULL,
    customer_email VARCHAR(255) NULL,
    description TEXT NOT NULL,
    total_agorot BIGINT NOT NULL,
    doc_type INT NOT NULL DEFAULT 2,
    is_credit TINYINT(1) NOT NULL DEFAULT 0,
    items_json TEXT NOT NULL,
    source VARCHAR(32) NOT NULL DEFAULT 'sumit',
    payment_method VARCHAR(32) NULL,
    status VARCHAR(32) NOT NULL,
    matched_customer_id BIGINT NULL,
    matched_performance_ids_json TEXT NOT NULL,
    ai_suggestion_json TEXT NULL,
    resolution_note TEXT NOT NULL,
    resolution_action VARCHAR(32) NULL,
    bundle_lesson_count INT NULL,
    sheet_synced_at VARCHAR(32) NULL,
    sheet_row_tab VARCHAR(32) NULL,
    sheet_row_customer VARCHAR(255) NULL,
    sheet_row_date VARCHAR(32) NULL,
    sheet_row_title VARCHAR(255) NULL,
    document_download_url TEXT NULL,
    document_payment_url TEXT NULL,
    created_at VARCHAR(32) NOT NULL,
    resolved_at VARCHAR(32) NULL,
    INDEX idx_sumit_receipts_status (status, doc_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS google_calendar_sync_state (
    calendar_id VARCHAR(255) PRIMARY KEY,
    sync_token TEXT NULL,
    watch_channel_id VARCHAR(128) NULL,
    watch_resource_id VARCHAR(255) NULL,
    watch_token VARCHAR(255) NULL,
    watch_webhook_url VARCHAR(512) NULL,
    watch_expiration_ms BIGINT NULL,
    updated_at VARCHAR(32) NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS calendar_lesson_imports (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    google_event_id VARCHAR(255) NOT NULL,
    calendar_id VARCHAR(255) NOT NULL DEFAULT '',
    remote_updated_at VARCHAR(64) NULL,
    event_summary VARCHAR(500) NOT NULL DEFAULT '',
    event_description TEXT NOT NULL,
    event_location VARCHAR(255) NOT NULL DEFAULT '',
    event_date VARCHAR(20) NULL,
    event_time VARCHAR(10) NULL,
    duration_minutes INT NULL,
    is_recurring TINYINT(1) NOT NULL DEFAULT 0,
    recurrence_rule VARCHAR(255) NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'pending_review',
    extracted_json TEXT NULL,
    missing_fields_json TEXT NOT NULL,
    error_message TEXT NOT NULL,
    created_performance_id BIGINT NULL,
    matched_customer_id BIGINT NULL,
    notification_id BIGINT NULL,
    created_at VARCHAR(32) NOT NULL,
    updated_at VARCHAR(32) NULL,
    resolved_at VARCHAR(32) NULL,
    UNIQUE KEY uq_calendar_lesson_imports_event (calendar_id, google_event_id),
    INDEX idx_calendar_lesson_imports_status (status, event_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS push_config (
    id TINYINT PRIMARY KEY,
    vapid_public_key VARCHAR(255) NOT NULL,
    vapid_private_key VARCHAR(255) NOT NULL,
    vapid_subject VARCHAR(255) NOT NULL DEFAULT '',
    preferences_json TEXT NOT NULL,
    updated_at VARCHAR(32) NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS push_subscriptions (
    endpoint_hash CHAR(64) PRIMARY KEY,
    endpoint VARCHAR(2048) NOT NULL,
    p256dh VARCHAR(255) NOT NULL,
    auth VARCHAR(255) NOT NULL,
    user_agent VARCHAR(500) NOT NULL DEFAULT '',
    device_label VARCHAR(120) NOT NULL DEFAULT '',
    preferences_json TEXT NULL,
    created_at VARCHAR(32) NOT NULL,
    last_seen_at VARCHAR(32) NOT NULL,
    last_sent_at VARCHAR(32) NULL,
    INDEX idx_push_subscriptions_seen (last_seen_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS push_deliveries (
    delivery_key VARCHAR(160) PRIMARY KEY,
    category VARCHAR(40) NOT NULL,
    sent_at VARCHAR(32) NOT NULL,
    INDEX idx_push_deliveries_sent (sent_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

export interface StoredPushConfig {
  vapid_public_key: string;
  vapid_private_key: string;
  vapid_subject: string;
  preferences: PushNotificationPreferences;
}

export interface StoredPushSubscription extends PushSubscriptionSummary {
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent: string;
}

interface PushConfigRow extends RowDataPacket {
  vapid_public_key: string;
  vapid_private_key: string;
  vapid_subject: string;
  preferences_json: string;
}

interface PushSubscriptionRow extends RowDataPacket {
  endpoint_hash: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent: string;
  device_label: string;
  preferences_json: string | null;
  created_at: string;
  last_seen_at: string;
  last_sent_at: string | null;
}

const MAX_PUSH_SUBSCRIPTIONS = 50;

export function hashPushEndpoint(endpoint: string): string {
  return crypto.createHash("sha256").update(endpoint).digest("hex");
}

function parsePushPreferencesJson(
  raw: string | null | undefined,
  fallback?: PushNotificationPreferences,
): PushNotificationPreferences {
  if (!raw || !raw.trim()) {
    return fallback ? { ...fallback } : { ...DEFAULT_PUSH_PREFERENCES };
  }
  try {
    return normalizePushPreferences(JSON.parse(raw));
  } catch {
    return fallback ? { ...fallback } : { ...DEFAULT_PUSH_PREFERENCES };
  }
}

export function normalizePushPreferences(raw: unknown): PushNotificationPreferences {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;
  const morningTime =
    typeof obj.morning_digest_time === "string" && timeRe.test(obj.morning_digest_time)
      ? obj.morning_digest_time
      : DEFAULT_PUSH_PREFERENCES.morning_digest_time;
  const paymentTime =
    typeof obj.payment_reminders_time === "string" && timeRe.test(obj.payment_reminders_time)
      ? obj.payment_reminders_time
      : DEFAULT_PUSH_PREFERENCES.payment_reminders_time;
  const rawLead = Number(obj.upcoming_event_lead_minutes);
  const leadMinutes =
    Number.isInteger(rawLead) && rawLead >= 15 && rawLead <= 240
      ? rawLead
      : DEFAULT_PUSH_PREFERENCES.upcoming_event_lead_minutes;

  return {
    morning_digest_enabled:
      typeof obj.morning_digest_enabled === "boolean"
        ? obj.morning_digest_enabled
        : DEFAULT_PUSH_PREFERENCES.morning_digest_enabled,
    morning_digest_time: morningTime,
    upcoming_event_enabled:
      typeof obj.upcoming_event_enabled === "boolean"
        ? obj.upcoming_event_enabled
        : DEFAULT_PUSH_PREFERENCES.upcoming_event_enabled,
    upcoming_event_lead_minutes: leadMinutes,
    payment_reminders_enabled:
      typeof obj.payment_reminders_enabled === "boolean"
        ? obj.payment_reminders_enabled
        : DEFAULT_PUSH_PREFERENCES.payment_reminders_enabled,
    payment_reminders_time: paymentTime,
    sumit_receipts_enabled:
      typeof obj.sumit_receipts_enabled === "boolean"
        ? obj.sumit_receipts_enabled
        : DEFAULT_PUSH_PREFERENCES.sumit_receipts_enabled,
    calendar_and_followups_enabled:
      typeof obj.calendar_and_followups_enabled === "boolean"
        ? obj.calendar_and_followups_enabled
        : DEFAULT_PUSH_PREFERENCES.calendar_and_followups_enabled,
  };
}

interface CustomerRow extends RowDataPacket {
  id: number;
  full_name: string;
  role?: string;
  id_number?: string;
  phone: string;
  email: string;
  address?: string;
  city: string;
  region: string;
  organization: string;
  status: CustomerStatus;
  products_json?: string;
  next_contact_date?: string | null;
  notes: string;
  followup_due_at: string | null;
  followup_sent_at: string | null;
  created_at: string;
  tags: string;
  source: string;
  payer_name?: string;
  payer_phone?: string;
  payer_email?: string;
  lesson_default_duration?: number | null;
  lesson_default_price_ils?: string | number | null;
  lesson_default_location?: string;
  prepaid_lesson_credits?: number;
  trusted_student?: number;
  sumit_customer_id?: number | null;
}

interface ActivityRow extends RowDataPacket {
  id: number;
  lead_id: number;
  kind: ActivityKind;
  content: string;
  amount_ils: string | number | null;
  metadata_json: string;
  created_at: string;
  updated_at: string | null;
}

interface StatusRow extends RowDataPacket {
  status_key: string;
  label: string;
  sort_order: number;
}

interface MessageLogRow extends RowDataPacket {
  id: number;
  lead_id: number;
  channel: MessageChannel;
  subject: string;
  body: string;
  mode: MessageMode;
  error: string;
  sent_at: string;
}

interface NotificationRow extends RowDataPacket {
  id: number;
  lead_id: number | null;
  kind: NotificationKind;
  text: string;
  created_at: string;
  is_read: number;
}

interface SettingsRow extends RowDataPacket {
  business_name: string;
  sender_name: string;
  followup_days: number;
  whatsapp_template: string;
  followup_subject: string;
  followup_body: string;
  payment_link_whatsapp_template?: string | null;
  payment_reminder_before_template?: string | null;
  payment_reminder_after_template?: string | null;
}

interface ProductRow extends RowDataPacket {
  product_key: string;
  title: string;
  summary: string;
  videos_json: string;
  pdf: string;
  email_subject: string;
  email_body: string;
  sort_order: number;
  kind?: string;
  default_duration_minutes?: number | null;
  default_price_ils?: string | number | null;
  payment_link?: string;
  payment_links_by_duration_json?: string | null;
  supports_recurrence?: number | null;
  uses_prepaid_credits?: number | null;
  default_payment_terms?: string | null;
  default_reminder_before?: number | null;
  default_reminder_after?: number | null;
  track_missing_next_event?: number | null;
  sumit_item_name?: string | null;
}

interface RecurringSeriesRow extends RowDataPacket {
  id: number;
  lead_id: number;
  customer_name: string;
  product_key: string | null;
  weekday: number;
  interval_weeks?: number;
  anchor_date?: string | null;
  event_time: string | null;
  duration_minutes: number;
  location: string;
  price_ils: string | number | null;
  start_date: string;
  end_date: string | null;
  notes: string;
  payment_terms?: string;
  payment_reminders_enabled: number;
  payment_reminder_before_enabled?: number;
  payment_reminder_after_enabled?: number;
  active: number;
  created_at: string;
  updated_at: string | null;
}

interface PerformanceRow extends RowDataPacket {
  id: number;
  lead_id: number;
  customer_name: string;
  customer_organization: string;
  customer_phone: string;
  customer_payer_name?: string;
  customer_payer_phone?: string;
  customer_payer_email?: string;
  product_key: string | null;
  event_kind?: string;
  event_date: string;
  event_time: string | null;
  duration_minutes: number;
  location: string;
  price_ils: string | number | null;
  status: PerformanceStatus;
  notes: string;
  google_event_id: string | null;
  google_synced_at: string | null;
  reminder_sent_at: string | null;
  thank_you_sent_at: string | null;
  skip_automations: number;
  series_id?: number | null;
  series_original_date?: string | null;
  series_exception?: number;
  payment_status?: string;
  payment_source?: string;
  payment_terms?: string;
  payment_due_date?: string | null;
  paid_at?: string | null;
  paid_amount_ils?: string | number | null;
  sumit_doc_id?: number | null;
  sumit_doc_number?: number | null;
  payment_request_doc_id?: number | null;
  payment_request_doc_number?: number | null;
  payment_request_issued_at?: string | null;
  payment_link_sent_at?: string | null;
  payment_reminder_before_sent_at?: string | null;
  payment_reminder_after_sent_at?: string | null;
  payment_reminder_dismissed_at?: string | null;
  payment_reminder_snoozed_until?: string | null;
  payment_reminders_enabled?: number;
  payment_reminder_before_enabled?: number;
  payment_reminder_after_enabled?: number;
  sheet_synced_at?: string | null;
  sheet_row_tab?: string | null;
  sheet_row_customer?: string | null;
  sheet_row_date?: string | null;
  sheet_row_title?: string | null;
  sheet_consolidated_by_doc_id?: number | null;
  created_at: string;
  updated_at: string | null;
}

interface PerformanceInstallmentRow extends RowDataPacket {
  id: number;
  performance_id: number;
  due_date: string;
  amount_ils: string | number;
  label: string;
  payment_status: string;
  payment_source: string;
  paid_at: string | null;
  sumit_doc_id: number | null;
  sumit_doc_number: number | null;
  reminder_after_sent_at: string | null;
  reminder_dismissed_at: string | null;
  reminder_snoozed_until: string | null;
  sheet_synced_at: string | null;
  sheet_row_tab: string | null;
  sheet_row_customer: string | null;
  sheet_row_date: string | null;
  sheet_row_title: string | null;
  created_at: string;
  updated_at: string | null;
}

interface PerformanceReceiptPaymentRow extends RowDataPacket {
  performance_id: number;
  doc_id: number;
  doc_number: number | null;
  amount_ils: string | number;
  paid_at: string;
  payment_source: string;
  created_at: string;
}

interface SumitReceiptRow extends RowDataPacket {
  doc_id: number;
  doc_number: number | null;
  doc_date: string;
  payment_date?: string | null;
  customer_name: string;
  customer_phone: string | null;
  customer_email: string | null;
  description: string;
  total_agorot: number;
  doc_type: number;
  is_credit: number;
  items_json: string;
  source?: string | null;
  payment_method?: string | null;
  status: SumitReceiptStatus;
  matched_customer_id: number | null;
  matched_performance_ids_json: string;
  ai_suggestion_json: string | null;
  resolution_note: string;
  resolution_action?: string | null;
  bundle_lesson_count?: number | null;
  sheet_synced_at: string | null;
  sheet_row_tab?: string | null;
  sheet_row_customer?: string | null;
  sheet_row_date?: string | null;
  sheet_row_title?: string | null;
  document_download_url?: string | null;
  document_payment_url?: string | null;
  created_at: string;
  resolved_at: string | null;
}

interface CalendarLessonImportRow extends RowDataPacket {
  id: number;
  google_event_id: string;
  calendar_id: string;
  remote_updated_at: string | null;
  event_summary: string;
  event_description: string;
  event_location: string;
  event_date: string | null;
  event_time: string | null;
  duration_minutes: number | null;
  is_recurring: number;
  recurrence_rule: string | null;
  status: CalendarLessonImportStatus;
  extracted_json: string | null;
  missing_fields_json: string;
  error_message: string;
  created_performance_id: number | null;
  matched_customer_id: number | null;
  notification_id: number | null;
  created_at: string;
  updated_at: string | null;
  resolved_at: string | null;
}

function parseProductsJson(raw: string | undefined | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return Array.from(new Set(parsed.map((v) => String(v).trim()).filter(Boolean)));
    }
  } catch {
    // ignore malformed JSON
  }
  return [];
}

function parseMetadataJson(raw: string | undefined | null): Record<string, string | null> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const out: Record<string, string | null> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        out[k] = v === null || v === undefined ? null : String(v);
      }
      return out;
    }
  } catch {
    // ignore malformed JSON
  }
  return {};
}

function formatIsoDateDisplay(iso: string | null): string {
  if (!iso) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
}

/** Replaces legacy combined `band_duo` product key with separate `band` and `duo` keys (deduplicated). */
export function splitLegacyBandDuoProducts(products: readonly string[]): string[] {
  return Array.from(new Set(products.flatMap((key) => (key === "band_duo" ? ["band", "duo"] : [key]))));
}

function parseNullableNumber(val: string | number | null | undefined): number | null {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function rowToCustomer(row: CustomerRow): Customer {
  return {
    id: Number(row.id),
    full_name: row.full_name,
    role: row.role ?? "",
    id_number: row.id_number ?? "",
    phone: row.phone,
    email: row.email,
    address: row.address ?? "",
    city: row.city,
    region: row.region,
    organization: row.organization,
    status: row.status,
    products: parseProductsJson(row.products_json),
    next_contact_date: row.next_contact_date ?? null,
    notes: row.notes,
    followup_due_at: row.followup_due_at,
    followup_sent_at: row.followup_sent_at,
    created_at: row.created_at,
    tags: row.tags,
    source: row.source,
    payer_name: row.payer_name ?? "",
    payer_phone: row.payer_phone ?? "",
    payer_email: row.payer_email ?? "",
    lesson_default_duration: parseNullableNumber(row.lesson_default_duration),
    lesson_default_price_ils: parseNullableNumber(row.lesson_default_price_ils),
    lesson_default_location: row.lesson_default_location ?? "",
    prepaid_lesson_credits: Number(row.prepaid_lesson_credits ?? 0) || 0,
    trusted_student: Boolean(row.trusted_student),
    sumit_customer_id: parseNullableNumber(row.sumit_customer_id),
  };
}

function rowToActivity(row: ActivityRow): CustomerActivity {
  return {
    id: Number(row.id),
    customer_id: Number(row.lead_id),
    kind: row.kind,
    content: row.content,
    amount_ils: parseNullableNumber(row.amount_ils),
    metadata: parseMetadataJson(row.metadata_json),
    created_at: row.created_at,
    updated_at: row.updated_at ?? null,
  };
}

function rowToStatus(row: StatusRow): StatusConfig {
  return {
    key: row.status_key,
    label: row.label,
    sort_order: Number(row.sort_order),
  };
}

function rowToNotification(row: NotificationRow): NotificationItem {
  return {
    id: Number(row.id),
    customer_id: row.lead_id === null ? null : Number(row.lead_id),
    kind: row.kind,
    text: row.text,
    created_at: row.created_at,
    read: Boolean(row.is_read),
  };
}

function rowToMessageLog(row: MessageLogRow): MessageLogEntry {
  return {
    id: Number(row.id),
    customer_id: Number(row.lead_id),
    channel: row.channel,
    subject: row.subject,
    body: row.body,
    mode: row.mode,
    error: row.error,
    sent_at: row.sent_at,
  };
}

function parsePaymentLinksByDurationJson(raw: string | null | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const record: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string") record[k] = v;
    }
    return normalizePaymentLinksByDuration(record);
  } catch {
    return {};
  }
}

function rowToProduct(row: ProductRow): ProductConfig {
  let videos: string[] = [];
  try {
    const parsed = JSON.parse(row.videos_json) as unknown;
    if (Array.isArray(parsed)) {
      videos = parsed.map((v) => String(v)).filter(Boolean);
    }
  } catch {
    videos = [];
  }
  const kind: ProductKind = row.kind === "lesson" ? "lesson" : "performance";
  return {
    key: row.product_key,
    title: row.title,
    summary: row.summary,
    videos,
    pdf: row.pdf,
    email_subject: row.email_subject,
    email_body: row.email_body,
    sort_order: Number(row.sort_order),
    kind,
    default_duration_minutes: parseNullableNumber(row.default_duration_minutes),
    default_price_ils: parseNullableNumber(row.default_price_ils),
    payment_link: row.payment_link ?? "",
    payment_links_by_duration: parsePaymentLinksByDurationJson(row.payment_links_by_duration_json),
    ...(row.supports_recurrence !== null && row.supports_recurrence !== undefined
      ? { supports_recurrence: Boolean(row.supports_recurrence) }
      : {}),
    ...(row.uses_prepaid_credits !== null && row.uses_prepaid_credits !== undefined
      ? { uses_prepaid_credits: Boolean(row.uses_prepaid_credits) }
      : {}),
    ...(row.default_payment_terms
      ? { default_payment_terms: normalizeRelativePaymentTerms(row.default_payment_terms) }
      : {}),
    ...(row.default_reminder_before !== null && row.default_reminder_before !== undefined
      ? { default_reminder_before: Boolean(row.default_reminder_before) }
      : {}),
    ...(row.default_reminder_after !== null && row.default_reminder_after !== undefined
      ? { default_reminder_after: Boolean(row.default_reminder_after) }
      : {}),
    ...(row.track_missing_next_event !== null && row.track_missing_next_event !== undefined
      ? { track_missing_next_event: Boolean(row.track_missing_next_event) }
      : {}),
    sumit_item_name: (row.sumit_item_name ?? "").trim(),
  };
}

function rowToRecurringSeries(row: RecurringSeriesRow): RecurringLessonSeries {
  const legacyEnabled = Boolean(row.payment_reminders_enabled);
  const beforeEnabled =
    row.payment_reminder_before_enabled !== undefined
      ? Boolean(row.payment_reminder_before_enabled)
      : legacyEnabled;
  const afterEnabled =
    row.payment_reminder_after_enabled !== undefined
      ? Boolean(row.payment_reminder_after_enabled)
      : legacyEnabled;
  return {
    id: Number(row.id),
    customer_id: Number(row.lead_id),
    customer_name: row.customer_name ?? "",
    product_key: row.product_key ?? null,
    weekday: Number(row.weekday),
    interval_weeks: normalizeRecurrenceIntervalWeeks(row.interval_weeks),
    anchor_date: row.anchor_date ?? null,
    event_time: row.event_time ?? null,
    duration_minutes: Number(row.duration_minutes) || 45,
    location: row.location ?? "",
    price_ils: parseNullableNumber(row.price_ils),
    start_date: row.start_date,
    end_date: row.end_date ?? null,
    notes: row.notes ?? "",
    payment_terms: normalizeRelativePaymentTerms(row.payment_terms),
    payment_reminders_enabled: beforeEnabled || afterEnabled,
    payment_reminder_before_enabled: beforeEnabled,
    payment_reminder_after_enabled: afterEnabled,
    active: Boolean(row.active),
    created_at: row.created_at,
    updated_at: row.updated_at ?? null,
  };
}

function normalizePaymentSource(raw: string | undefined | null): PaymentSource {
  return raw === "sumit" || raw === "manual" || raw === "manual_cash" || raw === "bundle"
    ? raw
    : "none";
}

function rowToInstallment(row: PerformanceInstallmentRow): PaymentInstallment {
  const paymentStatus: PaymentStatus = row.payment_status === "paid" ? "paid" : "unpaid";
  return {
    id: Number(row.id),
    performance_id: Number(row.performance_id),
    due_date: row.due_date,
    amount_ils: Number(row.amount_ils),
    label: row.label ?? "",
    payment_status: paymentStatus,
    payment_source: normalizePaymentSource(row.payment_source),
    paid_at: row.paid_at ?? null,
    sumit_doc_id:
      row.sumit_doc_id === null || row.sumit_doc_id === undefined ? null : Number(row.sumit_doc_id),
    sumit_doc_number:
      row.sumit_doc_number === null || row.sumit_doc_number === undefined
        ? null
        : Number(row.sumit_doc_number),
    reminder_after_sent_at: row.reminder_after_sent_at ?? null,
    reminder_dismissed_at: row.reminder_dismissed_at ?? null,
    reminder_snoozed_until: row.reminder_snoozed_until ?? null,
    sheet_synced_at: row.sheet_synced_at ?? null,
    sheet_row_tab: row.sheet_row_tab ?? null,
    sheet_row_customer: row.sheet_row_customer ?? null,
    sheet_row_date: row.sheet_row_date ?? null,
    sheet_row_title: row.sheet_row_title ?? null,
  };
}

function rowToPerformancePaymentEntry(row: PerformanceReceiptPaymentRow): PerformancePaymentEntry {
  return {
    doc_id: Number(row.doc_id),
    doc_number:
      row.doc_number === null || row.doc_number === undefined ? null : Number(row.doc_number),
    amount_ils: Number(row.amount_ils) || 0,
    paid_at: row.paid_at,
    payment_source: normalizePaymentSource(row.payment_source),
  };
}

function rowToPerformance(row: PerformanceRow): Performance {
  const eventKind: EventKind = row.event_kind === "lesson" ? "lesson" : "performance";
  const paymentStatus: PaymentStatus =
    row.payment_status === "paid" || row.payment_status === "partially_paid"
      ? row.payment_status
      : "unpaid";
  const paymentSource: PaymentSource = normalizePaymentSource(row.payment_source);
  const legacyReminders = Boolean(row.payment_reminders_enabled);
  const beforeEnabled =
    row.payment_reminder_before_enabled !== undefined
      ? Boolean(row.payment_reminder_before_enabled)
      : legacyReminders;
  const afterEnabled =
    row.payment_reminder_after_enabled !== undefined
      ? Boolean(row.payment_reminder_after_enabled)
      : legacyReminders;
  const paidAmountIls = parseNullableNumber(row.paid_amount_ils) ?? 0;
  return {
    id: Number(row.id),
    customer_id: Number(row.lead_id),
    customer_name: row.customer_name ?? "",
    customer_organization: row.customer_organization ?? "",
    customer_phone: row.customer_phone ?? "",
    customer_payer_name: row.customer_payer_name ?? "",
    customer_payer_phone: row.customer_payer_phone ?? "",
    customer_payer_email: row.customer_payer_email ?? "",
    product_key: row.product_key ?? null,
    event_kind: eventKind,
    event_date: row.event_date,
    event_time: row.event_time ?? null,
    duration_minutes: Number(row.duration_minutes) || 60,
    location: row.location ?? "",
    price_ils: parseNullableNumber(row.price_ils),
    status: row.status,
    notes: row.notes ?? "",
    google_event_id: row.google_event_id ?? null,
    google_synced_at: row.google_synced_at ?? null,
    reminder_sent_at: row.reminder_sent_at ?? null,
    thank_you_sent_at: row.thank_you_sent_at ?? null,
    skip_automations: Boolean(row.skip_automations),
    series_id: row.series_id === null || row.series_id === undefined ? null : Number(row.series_id),
    series_original_date: row.series_original_date ?? null,
    series_exception: Boolean(row.series_exception),
    payment_status: paymentStatus,
    payment_source: paymentSource,
    payment_terms: normalizePaymentTerms(row.payment_terms),
    payment_due_date: row.payment_due_date ?? null,
    paid_at: row.paid_at ?? null,
    paid_amount_ils: paidAmountIls > 0 ? paidAmountIls : 0,
    sumit_doc_id:
      row.sumit_doc_id === null || row.sumit_doc_id === undefined ? null : Number(row.sumit_doc_id),
    sumit_doc_number:
      row.sumit_doc_number === null || row.sumit_doc_number === undefined
        ? null
        : Number(row.sumit_doc_number),
    payment_request_doc_id:
      row.payment_request_doc_id === null || row.payment_request_doc_id === undefined
        ? null
        : Number(row.payment_request_doc_id),
    payment_request_doc_number:
      row.payment_request_doc_number === null || row.payment_request_doc_number === undefined
        ? null
        : Number(row.payment_request_doc_number),
    payment_request_issued_at: row.payment_request_issued_at ?? null,
    payment_link_sent_at: row.payment_link_sent_at ?? null,
    payment_reminder_before_sent_at: row.payment_reminder_before_sent_at ?? null,
    payment_reminder_after_sent_at: row.payment_reminder_after_sent_at ?? null,
    payment_reminder_dismissed_at: row.payment_reminder_dismissed_at ?? null,
    payment_reminder_snoozed_until: row.payment_reminder_snoozed_until ?? null,
    payment_reminders_enabled: beforeEnabled || afterEnabled,
    payment_reminder_before_enabled: beforeEnabled,
    payment_reminder_after_enabled: afterEnabled,
    sheet_synced_at: row.sheet_synced_at ?? null,
    sheet_row_tab: row.sheet_row_tab ?? null,
    sheet_row_customer: row.sheet_row_customer ?? null,
    sheet_row_date: row.sheet_row_date ?? null,
    sheet_row_title: row.sheet_row_title ?? null,
    sheet_consolidated_by_doc_id:
      row.sheet_consolidated_by_doc_id === null || row.sheet_consolidated_by_doc_id === undefined
        ? null
        : Number(row.sheet_consolidated_by_doc_id),
    created_at: row.created_at,
    updated_at: row.updated_at ?? null,
  };
}

function rowToSumitReceipt(row: SumitReceiptRow): SumitReceiptRecord {
  let items: SumitReceiptItem[] = [];
  try {
    const parsed = JSON.parse(row.items_json) as unknown;
    if (Array.isArray(parsed)) items = parsed as SumitReceiptItem[];
  } catch {
    items = [];
  }
  let matchedPerformanceIds: number[] = [];
  try {
    const parsed = JSON.parse(row.matched_performance_ids_json) as unknown;
    if (Array.isArray(parsed)) {
      matchedPerformanceIds = parsed.map(Number).filter((n) => Number.isInteger(n) && n > 0);
    }
  } catch {
    matchedPerformanceIds = [];
  }
  let aiSuggestion: SumitAiSuggestion | null = null;
  if (row.ai_suggestion_json) {
    try {
      aiSuggestion = JSON.parse(row.ai_suggestion_json) as SumitAiSuggestion;
    } catch {
      aiSuggestion = null;
    }
  }
  const resolutionAction: ReceiptResolutionAction | null =
    row.resolution_action === "match_events" ||
    row.resolution_action === "partial_payment" ||
    row.resolution_action === "prepaid_bundle" ||
    row.resolution_action === "append_sheet" ||
    row.resolution_action === "ignore"
      ? row.resolution_action
      : null;
  const source: ReceiptSource =
    row.source === "manual" || Number(row.doc_id) >= MANUAL_RECEIPT_DOC_ID_BASE ? "manual" : "sumit";
  const paymentMethod: ManualPaymentMethod | null =
    row.payment_method === "cash" ||
    row.payment_method === "bank_transfer" ||
    row.payment_method === "bit_paybox" ||
    row.payment_method === "other"
      ? row.payment_method
      : null;
  return {
    doc_id: Number(row.doc_id),
    doc_number: row.doc_number === null ? null : Number(row.doc_number),
    doc_date: row.doc_date,
    payment_date: row.payment_date ?? null,
    customer_name: row.customer_name ?? "",
    customer_phone: row.customer_phone ?? null,
    customer_email: row.customer_email ?? null,
    description: row.description ?? "",
    total_agorot: Number(row.total_agorot),
    doc_type: Number(row.doc_type),
    is_credit: Boolean(row.is_credit),
    items,
    source,
    payment_method: paymentMethod,
    status: row.status,
    matched_customer_id: row.matched_customer_id === null ? null : Number(row.matched_customer_id),
    matched_performance_ids: matchedPerformanceIds,
    ai_suggestion: aiSuggestion,
    resolution_note: row.resolution_note ?? "",
    resolution_action: resolutionAction,
    bundle_lesson_count:
      row.bundle_lesson_count === null || row.bundle_lesson_count === undefined
        ? null
        : Number(row.bundle_lesson_count),
    sheet_synced_at: row.sheet_synced_at ?? null,
    sheet_row_tab: row.sheet_row_tab ?? null,
    sheet_row_customer: row.sheet_row_customer ?? null,
    sheet_row_date: row.sheet_row_date ?? null,
    sheet_row_title: row.sheet_row_title ?? null,
    document_download_url: row.document_download_url ?? null,
    document_payment_url: row.document_payment_url ?? null,
    created_at: row.created_at,
    resolved_at: row.resolved_at ?? null,
  };
}

function rowToCalendarLessonImport(row: CalendarLessonImportRow): CalendarLessonImportRecord {
  let extracted: CalendarLessonExtraction | null = null;
  if (row.extracted_json) {
    try {
      extracted = JSON.parse(row.extracted_json) as CalendarLessonExtraction;
    } catch {
      extracted = null;
    }
  }
  let missingFields: CalendarLessonMissingField[] = [];
  if (row.missing_fields_json) {
    try {
      const parsed = JSON.parse(row.missing_fields_json) as unknown;
      if (Array.isArray(parsed)) {
        missingFields = parsed.filter((v): v is CalendarLessonMissingField => typeof v === "string");
      }
    } catch {
      missingFields = [];
    }
  }
  return {
    id: Number(row.id),
    google_event_id: row.google_event_id,
    calendar_id: row.calendar_id ?? "",
    remote_updated_at: row.remote_updated_at ?? null,
    event_summary: row.event_summary ?? "",
    event_description: row.event_description ?? "",
    event_location: row.event_location ?? "",
    event_date: row.event_date ?? null,
    event_time: row.event_time ?? null,
    duration_minutes:
      row.duration_minutes === null || row.duration_minutes === undefined
        ? null
        : Number(row.duration_minutes),
    is_recurring: Boolean(row.is_recurring),
    recurrence_rule: row.recurrence_rule ?? null,
    status: row.status,
    extracted,
    missing_fields: missingFields,
    error_message: row.error_message ?? "",
    created_performance_id:
      row.created_performance_id === null || row.created_performance_id === undefined
        ? null
        : Number(row.created_performance_id),
    matched_customer_id:
      row.matched_customer_id === null || row.matched_customer_id === undefined
        ? null
        : Number(row.matched_customer_id),
    notification_id:
      row.notification_id === null || row.notification_id === undefined
        ? null
        : Number(row.notification_id),
    created_at: row.created_at,
    updated_at: row.updated_at ?? null,
    resolved_at: row.resolved_at ?? null,
  };
}

function splitTags(text: string): string[] {
  return (text || "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

export function mergeCustomerChanges(customer: Customer, card: ImportCard, stamp: string): Partial<Customer> {
  const changes: Partial<Customer> = {};
  for (const field of ["email", "phone", "role", "organization", "city", "region"] as const) {
    if (card[field] && !(customer[field] || "").trim()) {
      changes[field] = card[field];
    }
  }

  const existingNotes = customer.notes || "";
  const lines: string[] = card.notes ? [card.notes] : [];
  if (card.phone && customer.phone && ingest.phoneKey(card.phone) !== ingest.phoneKey(customer.phone)) {
    lines.push(`טלפון נוסף מהקובץ: ${card.phone}`);
  }
  if (card.email && customer.email && card.email !== ingest.emailKey(customer.email)) {
    lines.push(`אימייל נוסף מהקובץ: ${card.email}`);
  }
  if (
    card.full_name !== card.organization &&
    card.full_name &&
    ingest.normText(card.full_name) !== ingest.normText(customer.full_name)
  ) {
    lines.push(`איש קשר נוסף בקובץ: ${card.full_name}`);
  }
  if (
    card.organization &&
    customer.organization &&
    ingest.normText(card.organization) !== ingest.normText(customer.organization)
  ) {
    lines.push(`ארגון נוסף בקובץ: ${card.organization}`);
  }

  const newLines = lines.filter((line) => !existingNotes.includes(line));
  if (newLines.length > 0) {
    changes.notes = `${existingNotes ? `${existingNotes}\n` : ""}[ייבוא ${stamp}] ${newLines.join("\n")}`;
  }

  const tags = splitTags(customer.tags);
  const tag = `עודכן מקובץ חיצוני ${stamp}`;
  if (!tags.includes(tag)) {
    changes.tags = [...tags, tag].join(", ");
  }
  return changes;
}

export interface CustomerCreateData {
  full_name: string;
  role?: string;
  id_number?: string;
  phone?: string;
  email?: string;
  address?: string;
  city?: string;
  region?: string;
  organization?: string;
  status?: CustomerStatus;
  products?: string[];
  next_contact_date?: string | null;
  notes?: string;
  tags?: string;
  payer_name?: string;
  payer_phone?: string;
  payer_email?: string;
  lesson_default_duration?: number | null;
  lesson_default_price_ils?: number | null;
  lesson_default_location?: string;
  prepaid_lesson_credits?: number;
  trusted_student?: boolean;
}

export interface CustomerUpdateData {
  full_name?: string;
  role?: string;
  id_number?: string;
  phone?: string;
  email?: string;
  address?: string;
  city?: string;
  region?: string;
  organization?: string;
  status?: CustomerStatus;
  products?: string[];
  next_contact_date?: string | null;
  notes?: string;
  followup_due_at?: string | null;
  tags?: string;
  payer_name?: string;
  payer_phone?: string;
  payer_email?: string;
  lesson_default_duration?: number | null;
  lesson_default_price_ils?: number | null;
  lesson_default_location?: string;
  prepaid_lesson_credits?: number;
  trusted_student?: boolean;
}

export interface ActivityCreateData {
  kind?: ManualActivityKind;
  content: string;
  amount_ils?: number | null;
  next_contact_date?: string | null;
}

export interface ActivityUpdateData {
  kind?: ManualActivityKind;
  content?: string;
  amount_ils?: number | null;
}

export interface PerformanceListFilters {
  from?: string;
  to?: string;
  customerId?: number;
  status?: PerformanceStatus;
  eventKind?: EventKind;
  paymentStatus?: PaymentStatus;
  openForPayment?: boolean;
}

export interface PerformanceCreateData {
  customer_id: number;
  event_date: string;
  event_time?: string | null;
  duration_minutes?: number;
  product_key?: string | null;
  event_kind?: EventKind;
  location?: string;
  price_ils?: number | null;
  status?: PerformanceStatus;
  notes?: string;
  skip_automations?: boolean;
  activate_customer?: boolean;
  payment_reminders_enabled?: boolean;
  payment_reminder_before_enabled?: boolean;
  payment_reminder_after_enabled?: boolean;
  payment_terms?: PaymentTerms;
  payment_due_date?: string | null;
  payment_installments?: PaymentInstallmentInput[];
  payment_status?: PaymentStatus;
  payment_source?: PaymentSource;
  paid_at?: string | null;
  settle_sumit_doc_id?: number | null;
  settle_sumit_mode?: "approved" | "auto_matched";
}

export interface PerformanceUpdateData {
  customer_id?: number;
  event_date?: string;
  event_time?: string | null;
  duration_minutes?: number;
  product_key?: string | null;
  event_kind?: EventKind;
  location?: string;
  price_ils?: number | null;
  status?: PerformanceStatus;
  notes?: string;
  skip_automations?: boolean;
  payment_reminders_enabled?: boolean;
  payment_reminder_before_enabled?: boolean;
  payment_reminder_after_enabled?: boolean;
  payment_terms?: PaymentTerms;
  payment_due_date?: string | null;
  payment_installments?: PaymentInstallmentInput[];
  payment_status?: PaymentStatus;
  payment_source?: PaymentSource;
  paid_at?: string | null;
  payment_reminder_snoozed_until?: string | null;
  mark_series_exception?: boolean;
}

export interface RecurringSeriesCreateData {
  customer_id: number;
  product_key?: string | null;
  start_date: string;
  end_date?: string | null;
  weekday?: number;
  interval_weeks?: RecurrenceIntervalWeeks;
  event_time?: string | null;
  duration_minutes?: number;
  location?: string;
  price_ils?: number | null;
  notes?: string;
  payment_terms?: PaymentTerms;
  payment_reminders_enabled?: boolean;
  payment_reminder_before_enabled?: boolean;
  payment_reminder_after_enabled?: boolean;
  activate_customer?: boolean;
  settle_sumit_doc_id?: number | null;
  settle_sumit_mode?: "approved" | "auto_matched";
}

export interface RecurringSeriesUpdateFromDateData {
  target_date?: string;
  product_key?: string | null;
  weekday?: number;
  interval_weeks?: RecurrenceIntervalWeeks;
  event_time?: string | null;
  duration_minutes?: number;
  location?: string;
  price_ils?: number | null;
  end_date?: string | null;
  notes?: string;
  payment_terms?: PaymentTerms;
  payment_reminders_enabled?: boolean;
  payment_reminder_before_enabled?: boolean;
  payment_reminder_after_enabled?: boolean;
}

export interface SumitReceiptInsertData {
  doc_id: number;
  doc_number: number | null;
  doc_date: string;
  payment_date?: string | null;
  customer_name: string;
  customer_phone: string | null;
  customer_email: string | null;
  description: string;
  total_agorot: number;
  doc_type: number;
  is_credit: boolean;
  items: SumitReceiptItem[];
  source?: ReceiptSource;
  payment_method?: ManualPaymentMethod | null;
  status: SumitReceiptStatus;
  matched_customer_id: number | null;
  matched_performance_ids: number[];
  ai_suggestion: SumitAiSuggestion | null;
  resolution_note: string;
  resolution_action?: ReceiptResolutionAction | null;
  bundle_lesson_count?: number | null;
  sheet_synced_at: string | null;
  sheet_row_tab?: string | null;
  sheet_row_customer?: string | null;
  sheet_row_date?: string | null;
  sheet_row_title?: string | null;
  document_download_url?: string | null;
  document_payment_url?: string | null;
  resolved_at: string | null;
}

export interface CalendarLessonImportUpsertData {
  google_event_id: string;
  calendar_id: string;
  remote_updated_at: string | null;
  event_summary: string;
  event_description: string;
  event_location: string;
  event_date: string | null;
  event_time: string | null;
  duration_minutes: number | null;
  is_recurring: boolean;
  recurrence_rule: string | null;
  status: CalendarLessonImportStatus;
  extracted: CalendarLessonExtraction | null;
  missing_fields: CalendarLessonMissingField[];
  error_message: string;
  created_performance_id: number | null;
  matched_customer_id: number | null;
  notification_id: number | null;
  resolved_at: string | null;
}

function defaultStatusKey(cfg: RuntimeConfig): string {
  if ("new" in cfg.statuses) return "new";
  return cfg.statusOrder[0] ?? "";
}

export function inferEventKind(productKey: string | null | undefined, explicit: EventKind | undefined, cfg: RuntimeConfig): EventKind {
  if (explicit === "lesson" || explicit === "performance") return explicit;
  if (productKey && cfg.products[productKey]?.kind === "lesson") return "lesson";
  return "performance";
}

interface ReminderFlagInput {
  payment_reminders_enabled?: boolean;
  payment_reminder_before_enabled?: boolean;
  payment_reminder_after_enabled?: boolean;
}

function resolveReminderFlags(
  input: ReminderFlagInput,
  defaults: { before: boolean; after: boolean },
): { before: boolean; after: boolean; combined: boolean } {
  const fallbackBefore =
    input.payment_reminders_enabled !== undefined ? input.payment_reminders_enabled : defaults.before;
  const fallbackAfter =
    input.payment_reminders_enabled !== undefined ? input.payment_reminders_enabled : defaults.after;
  const before = input.payment_reminder_before_enabled ?? fallbackBefore;
  const after = input.payment_reminder_after_enabled ?? fallbackAfter;
  return { before, after, combined: before || after };
}

export class CrmStore {
  readonly pool: Pool;
  readonly tz: string;
  private horizonInFlight: Promise<Performance[]> | null = null;

  private constructor(pool: Pool, tz: string) {
    this.pool = pool;
    this.tz = tz;
  }

  static async connect(mysqlUrl: string, tz = "Asia/Jerusalem"): Promise<CrmStore> {
    const parsed = new URL(mysqlUrl);
    const dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));

    // Create database on first run (matching budget-tracking). If the account lacks
    // CREATE privilege and the database already exists, ignore the error.
    if (dbName) {
      const serverUrl = new URL(mysqlUrl);
      serverUrl.pathname = "/";
      let conn: mysql.Connection | undefined;
      try {
        conn = await mysql.createConnection({ uri: serverUrl.toString() });
        const escaped = dbName.replace(/`/g, "``");
        await conn.query(
          `CREATE DATABASE IF NOT EXISTS \`${escaped}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
        );
      } catch (err) {
        console.warn(`[db] skipping CREATE DATABASE ${dbName}:`, err instanceof Error ? err.message : err);
      } finally {
        if (conn) await conn.end().catch(() => {});
      }
    }

    // Small pool: the Always Free HeatWave instance is shared with budget-tracking and ai-app.
    const pool = mysql.createPool({
      uri: mysqlUrl,
      connectionLimit: 5,
      charset: "utf8mb4",
      dateStrings: true,
      enableKeepAlive: true,
      keepAliveInitialDelay: 10_000,
    });

    const store = new CrmStore(pool, tz);
    await store.initSchema();
    return store;
  }

  private async getExistingColumns(tableName: string): Promise<Set<string>> {
    const [cols] = await this.pool.query<Array<RowDataPacket & { COLUMN_NAME: string }>>(
      `SELECT COLUMN_NAME
       FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
      [tableName],
    );
    return new Set(cols.map((c) => c.COLUMN_NAME.toLowerCase()));
  }

  private async ensureColumns(tableName: string, additions: ReadonlyArray<[string, string]>): Promise<Set<string>> {
    const existing = await this.getExistingColumns(tableName);
    for (const [col, sql] of additions) {
      if (!existing.has(col.toLowerCase())) {
        await this.pool.query(sql);
        existing.add(col.toLowerCase());
      }
    }
    return existing;
  }

  private async ensureCustomerColumns(): Promise<void> {
    const existing = await this.ensureColumns("leads", [
      ["role", "ALTER TABLE leads ADD COLUMN role VARCHAR(120) NOT NULL DEFAULT '' AFTER full_name"],
      ["id_number", "ALTER TABLE leads ADD COLUMN id_number VARCHAR(64) NOT NULL DEFAULT '' AFTER full_name"],
      ["address", "ALTER TABLE leads ADD COLUMN address VARCHAR(255) NOT NULL DEFAULT '' AFTER email"],
      ["next_contact_date", "ALTER TABLE leads ADD COLUMN next_contact_date VARCHAR(20) NULL"],
      ["payer_name", "ALTER TABLE leads ADD COLUMN payer_name VARCHAR(255) NOT NULL DEFAULT ''"],
      ["payer_phone", "ALTER TABLE leads ADD COLUMN payer_phone VARCHAR(100) NOT NULL DEFAULT ''"],
      ["payer_email", "ALTER TABLE leads ADD COLUMN payer_email VARCHAR(255) NOT NULL DEFAULT ''"],
      ["lesson_default_duration", "ALTER TABLE leads ADD COLUMN lesson_default_duration INT NULL"],
      ["lesson_default_price_ils", "ALTER TABLE leads ADD COLUMN lesson_default_price_ils DECIMAL(12, 2) NULL"],
      ["lesson_default_location", "ALTER TABLE leads ADD COLUMN lesson_default_location VARCHAR(255) NOT NULL DEFAULT ''"],
      ["prepaid_lesson_credits", "ALTER TABLE leads ADD COLUMN prepaid_lesson_credits INT NOT NULL DEFAULT 0"],
      ["trusted_student", "ALTER TABLE leads ADD COLUMN trusted_student TINYINT(1) NOT NULL DEFAULT 0"],
      ["sumit_customer_id", "ALTER TABLE leads ADD COLUMN sumit_customer_id BIGINT NULL"],
    ]);
    if (!existing.has("products_json")) {
      await this.pool.query("ALTER TABLE leads ADD COLUMN products_json TEXT NULL");
      await this.pool.query("UPDATE leads SET products_json = '[]' WHERE products_json IS NULL");
      await this.pool.query("ALTER TABLE leads MODIFY COLUMN products_json TEXT NOT NULL");
    }
    if (existing.has("product")) {
      await this.pool.query("ALTER TABLE leads MODIFY COLUMN product VARCHAR(64) NOT NULL DEFAULT ''");
    }
    await this.pool.query("ALTER TABLE leads MODIFY COLUMN status VARCHAR(64) NOT NULL DEFAULT 'new'");
  }

  private async ensureProductColumns(): Promise<void> {
    await this.ensureColumns("products", [
      ["kind", "ALTER TABLE products ADD COLUMN kind VARCHAR(32) NOT NULL DEFAULT 'performance'"],
      ["default_duration_minutes", "ALTER TABLE products ADD COLUMN default_duration_minutes INT NULL"],
      ["default_price_ils", "ALTER TABLE products ADD COLUMN default_price_ils DECIMAL(12, 2) NULL"],
      ["payment_link", "ALTER TABLE products ADD COLUMN payment_link VARCHAR(1000) NOT NULL DEFAULT ''"],
      [
        "payment_links_by_duration_json",
        "ALTER TABLE products ADD COLUMN payment_links_by_duration_json TEXT NULL",
      ],
      [
        "supports_recurrence",
        "ALTER TABLE products ADD COLUMN supports_recurrence TINYINT(1) NULL",
      ],
      [
        "uses_prepaid_credits",
        "ALTER TABLE products ADD COLUMN uses_prepaid_credits TINYINT(1) NULL",
      ],
      [
        "default_payment_terms",
        "ALTER TABLE products ADD COLUMN default_payment_terms VARCHAR(32) NULL",
      ],
      [
        "default_reminder_before",
        "ALTER TABLE products ADD COLUMN default_reminder_before TINYINT(1) NULL",
      ],
      [
        "default_reminder_after",
        "ALTER TABLE products ADD COLUMN default_reminder_after TINYINT(1) NULL",
      ],
      [
        "track_missing_next_event",
        "ALTER TABLE products ADD COLUMN track_missing_next_event TINYINT(1) NULL",
      ],
      [
        "sumit_item_name",
        "ALTER TABLE products ADD COLUMN sumit_item_name VARCHAR(255) NOT NULL DEFAULT ''",
      ],
    ]);
  }

  private async ensureSettingsColumns(): Promise<void> {
    await this.ensureColumns("app_settings", [
      ["payment_link_whatsapp_template", "ALTER TABLE app_settings ADD COLUMN payment_link_whatsapp_template TEXT NULL"],
      ["payment_reminder_before_template", "ALTER TABLE app_settings ADD COLUMN payment_reminder_before_template TEXT NULL"],
      ["payment_reminder_after_template", "ALTER TABLE app_settings ADD COLUMN payment_reminder_after_template TEXT NULL"],
    ]);
  }

  private async ensurePerformanceColumns(): Promise<void> {
    const existing = await this.ensureColumns("performances", [
      ["event_kind", "ALTER TABLE performances ADD COLUMN event_kind VARCHAR(32) NOT NULL DEFAULT 'performance' AFTER product_key"],
      ["series_id", "ALTER TABLE performances ADD COLUMN series_id BIGINT NULL"],
      ["series_original_date", "ALTER TABLE performances ADD COLUMN series_original_date VARCHAR(20) NULL"],
      ["series_exception", "ALTER TABLE performances ADD COLUMN series_exception TINYINT(1) NOT NULL DEFAULT 0"],
      ["payment_status", "ALTER TABLE performances ADD COLUMN payment_status VARCHAR(32) NOT NULL DEFAULT 'unpaid'"],
      ["payment_source", "ALTER TABLE performances ADD COLUMN payment_source VARCHAR(32) NOT NULL DEFAULT 'none'"],
      ["payment_terms", "ALTER TABLE performances ADD COLUMN payment_terms VARCHAR(32) NOT NULL DEFAULT 'same_day'"],
      ["payment_due_date", "ALTER TABLE performances ADD COLUMN payment_due_date VARCHAR(20) NULL"],
      ["paid_at", "ALTER TABLE performances ADD COLUMN paid_at VARCHAR(20) NULL"],
      ["paid_amount_ils", "ALTER TABLE performances ADD COLUMN paid_amount_ils DECIMAL(12, 2) NOT NULL DEFAULT 0"],
      ["sumit_doc_id", "ALTER TABLE performances ADD COLUMN sumit_doc_id BIGINT NULL"],
      ["sumit_doc_number", "ALTER TABLE performances ADD COLUMN sumit_doc_number BIGINT NULL"],
      ["payment_request_doc_id", "ALTER TABLE performances ADD COLUMN payment_request_doc_id BIGINT NULL"],
      ["payment_request_doc_number", "ALTER TABLE performances ADD COLUMN payment_request_doc_number BIGINT NULL"],
      ["payment_request_issued_at", "ALTER TABLE performances ADD COLUMN payment_request_issued_at VARCHAR(20) NULL"],
      ["payment_link_sent_at", "ALTER TABLE performances ADD COLUMN payment_link_sent_at VARCHAR(32) NULL"],
      ["payment_reminder_before_sent_at", "ALTER TABLE performances ADD COLUMN payment_reminder_before_sent_at VARCHAR(32) NULL"],
      ["payment_reminder_after_sent_at", "ALTER TABLE performances ADD COLUMN payment_reminder_after_sent_at VARCHAR(32) NULL"],
      ["payment_reminder_dismissed_at", "ALTER TABLE performances ADD COLUMN payment_reminder_dismissed_at VARCHAR(32) NULL"],
      ["payment_reminder_snoozed_until", "ALTER TABLE performances ADD COLUMN payment_reminder_snoozed_until VARCHAR(20) NULL"],
      ["payment_reminders_enabled", "ALTER TABLE performances ADD COLUMN payment_reminders_enabled TINYINT(1) NOT NULL DEFAULT 0"],
      ["sheet_synced_at", "ALTER TABLE performances ADD COLUMN sheet_synced_at VARCHAR(32) NULL"],
      ["sheet_row_tab", "ALTER TABLE performances ADD COLUMN sheet_row_tab VARCHAR(32) NULL"],
      ["sheet_row_customer", "ALTER TABLE performances ADD COLUMN sheet_row_customer VARCHAR(255) NULL"],
      ["sheet_row_date", "ALTER TABLE performances ADD COLUMN sheet_row_date VARCHAR(32) NULL"],
      ["sheet_row_title", "ALTER TABLE performances ADD COLUMN sheet_row_title VARCHAR(255) NULL"],
      ["sheet_consolidated_by_doc_id", "ALTER TABLE performances ADD COLUMN sheet_consolidated_by_doc_id BIGINT NULL"],
      ["google_event_id", "ALTER TABLE performances ADD COLUMN google_event_id VARCHAR(255) NULL"],
      ["google_synced_at", "ALTER TABLE performances ADD COLUMN google_synced_at VARCHAR(32) NULL"],
    ]);
    // Backfill newly split before/after reminder flags from legacy combined column so existing lessons keep reminders.
    if (!existing.has("payment_reminder_before_enabled")) {
      await this.pool.query(
        "ALTER TABLE performances ADD COLUMN payment_reminder_before_enabled TINYINT(1) NOT NULL DEFAULT 0",
      );
      await this.pool.query(
        "UPDATE performances SET payment_reminder_before_enabled = payment_reminders_enabled",
      );
    }
    if (!existing.has("payment_reminder_after_enabled")) {
      await this.pool.query(
        "ALTER TABLE performances ADD COLUMN payment_reminder_after_enabled TINYINT(1) NOT NULL DEFAULT 0",
      );
      await this.pool.query(
        "UPDATE performances SET payment_reminder_after_enabled = payment_reminders_enabled",
      );
    }
  }

  private async ensurePerformanceInstallmentColumns(): Promise<void> {
    await this.ensureColumns("performance_payment_installments", [
      ["sheet_synced_at", "ALTER TABLE performance_payment_installments ADD COLUMN sheet_synced_at VARCHAR(32) NULL"],
      ["sheet_row_tab", "ALTER TABLE performance_payment_installments ADD COLUMN sheet_row_tab VARCHAR(32) NULL"],
      ["sheet_row_customer", "ALTER TABLE performance_payment_installments ADD COLUMN sheet_row_customer VARCHAR(255) NULL"],
      ["sheet_row_date", "ALTER TABLE performance_payment_installments ADD COLUMN sheet_row_date VARCHAR(32) NULL"],
      ["sheet_row_title", "ALTER TABLE performance_payment_installments ADD COLUMN sheet_row_title VARCHAR(255) NULL"],
    ]);
  }

  private async ensureRecurringSeriesColumns(): Promise<void> {
    const existing = await this.ensureColumns("recurring_lesson_series", [
      ["payment_terms", "ALTER TABLE recurring_lesson_series ADD COLUMN payment_terms VARCHAR(32) NOT NULL DEFAULT 'same_day'"],
      ["interval_weeks", "ALTER TABLE recurring_lesson_series ADD COLUMN interval_weeks TINYINT NOT NULL DEFAULT 1"],
      ["anchor_date", "ALTER TABLE recurring_lesson_series ADD COLUMN anchor_date VARCHAR(20) NULL"],
    ]);
    if (!existing.has("payment_reminder_before_enabled")) {
      await this.pool.query(
        "ALTER TABLE recurring_lesson_series ADD COLUMN payment_reminder_before_enabled TINYINT(1) NOT NULL DEFAULT 1",
      );
      await this.pool.query(
        "UPDATE recurring_lesson_series SET payment_reminder_before_enabled = payment_reminders_enabled",
      );
    }
    if (!existing.has("payment_reminder_after_enabled")) {
      await this.pool.query(
        "ALTER TABLE recurring_lesson_series ADD COLUMN payment_reminder_after_enabled TINYINT(1) NOT NULL DEFAULT 1",
      );
      await this.pool.query(
        "UPDATE recurring_lesson_series SET payment_reminder_after_enabled = payment_reminders_enabled",
      );
    }
  }

  /**
   * Idempotently splits the legacy combined `band_duo` product into separate `band`
   * ("הופעת להקה") and `duo` ("הופעת דואו") products and migrates any customer assignments.
   */
  private async migrateSplitBandDuoProduct(): Promise<void> {
    const [probe] = await this.pool.query<Array<RowDataPacket & { product_key: string }>>(
      "SELECT product_key FROM products WHERE product_key = 'band_duo'",
    );
    if (probe.length === 0) return;

    const bandDefault = DEFAULT_PRODUCTS.find((p) => p.key === "band");
    const duoDefault = DEFAULT_PRODUCTS.find((p) => p.key === "duo");
    if (!bandDefault || !duoDefault) return;

    const updatedCustomers = await this.withTransaction(async (conn) => {
      const [rows] = await conn.query<ProductRow[]>(
        `SELECT product_key, title, summary, videos_json, pdf, email_subject, email_body, sort_order,
                kind, default_duration_minutes, default_price_ils, payment_link
         FROM products
         WHERE product_key = 'band_duo'
         FOR UPDATE`,
      );
      const legacyRow = rows[0];
      if (!legacyRow) return 0;

      const legacy = rowToProduct(legacyRow);
      const [existingNew] = await conn.query<Array<RowDataPacket & { product_key: string }>>(
        "SELECT product_key FROM products WHERE product_key IN ('band', 'duo')",
      );
      const existingKeys = new Set(existingNew.map((r) => r.product_key));

      if (!existingKeys.has("duo")) {
        await conn.execute(
          "UPDATE products SET sort_order = sort_order + 1 WHERE sort_order > ? AND product_key NOT IN ('band', 'duo')",
          [legacy.sort_order],
        );
      }

      const hasDefaultVideos =
        legacy.videos.length === 1 && legacy.videos[0] === "https://example.com/video-band";
      const hasDefaultPdf = legacy.pdf === "https://example.com/band-duo.pdf";

      const toInsert: ProductConfig[] = [];
      if (!existingKeys.has("band")) {
        toInsert.push({
          ...bandDefault,
          videos: hasDefaultVideos ? bandDefault.videos : legacy.videos,
          pdf: hasDefaultPdf ? bandDefault.pdf : legacy.pdf,
          sort_order: legacy.sort_order,
        });
      }
      if (!existingKeys.has("duo")) {
        toInsert.push({
          ...duoDefault,
          videos: hasDefaultVideos ? duoDefault.videos : legacy.videos,
          pdf: hasDefaultPdf ? duoDefault.pdf : legacy.pdf,
          sort_order: legacy.sort_order + 1,
        });
      }

      for (const p of toInsert) {
        await conn.execute(
          `INSERT INTO products
            (product_key, title, summary, videos_json, pdf, email_subject, email_body, sort_order,
             kind, default_duration_minutes, default_price_ils, payment_link)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            p.key,
            p.title,
            p.summary,
            JSON.stringify(p.videos),
            p.pdf,
            p.email_subject,
            p.email_body,
            p.sort_order,
            p.kind ?? "performance",
            p.default_duration_minutes ?? null,
            p.default_price_ils ?? null,
            p.payment_link ?? "",
          ],
        );
      }

      const [customerRows] = await conn.query<Array<RowDataPacket & { id: number; products_json: string }>>(
        "SELECT id, products_json FROM leads WHERE products_json LIKE '%band_duo%'",
      );
      let migratedCount = 0;
      for (const row of customerRows) {
        const current = parseProductsJson(row.products_json);
        if (!current.includes("band_duo")) continue;
        const migrated = splitLegacyBandDuoProducts(current);
        await conn.execute("UPDATE leads SET products_json = ? WHERE id = ?", [
          JSON.stringify(migrated),
          row.id,
        ]);
        migratedCount += 1;
      }

      await conn.execute("DELETE FROM products WHERE product_key = 'band_duo'");
      return migratedCount;
    });

    console.log(
      `[db] split legacy product band_duo into band and duo (migrated ${updatedCustomers} customer${updatedCustomers === 1 ? "" : "s"})`,
    );
  }

  /** Idempotently seeds the default vocal_lesson product on existing production databases. */
  private async ensureDefaultVocalLessonProduct(): Promise<void> {
    const [existing] = await this.pool.query<Array<RowDataPacket & { product_key: string }>>(
      "SELECT product_key FROM products WHERE kind = 'lesson' OR product_key = 'vocal_lesson' LIMIT 1",
    );
    if (existing.length > 0) return;

    const p = DEFAULT_VOCAL_LESSON_PRODUCT;
    await this.pool.execute(
      `INSERT IGNORE INTO products
        (product_key, title, summary, videos_json, pdf, email_subject, email_body, sort_order,
         kind, default_duration_minutes, default_price_ils, payment_link)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        p.key,
        p.title,
        p.summary,
        JSON.stringify(p.videos),
        p.pdf,
        p.email_subject,
        p.email_body,
        p.sort_order,
        p.kind ?? "lesson",
        p.default_duration_minutes ?? 45,
        p.default_price_ils ?? 180,
        p.payment_link ?? "",
      ],
    );
  }

  private async ensureGoogleCalendarSyncStateColumns(): Promise<void> {
    await this.ensureColumns("google_calendar_sync_state", [
      ["watch_channel_id", "ALTER TABLE google_calendar_sync_state ADD COLUMN watch_channel_id VARCHAR(128) NULL"],
      ["watch_resource_id", "ALTER TABLE google_calendar_sync_state ADD COLUMN watch_resource_id VARCHAR(255) NULL"],
      ["watch_token", "ALTER TABLE google_calendar_sync_state ADD COLUMN watch_token VARCHAR(255) NULL"],
      ["watch_webhook_url", "ALTER TABLE google_calendar_sync_state ADD COLUMN watch_webhook_url VARCHAR(512) NULL"],
      ["watch_expiration_ms", "ALTER TABLE google_calendar_sync_state ADD COLUMN watch_expiration_ms BIGINT NULL"],
    ]);
  }

  private async ensureSumitReceiptColumns(): Promise<void> {
    await this.ensureColumns("sumit_receipts", [
      ["source", "ALTER TABLE sumit_receipts ADD COLUMN source VARCHAR(32) NOT NULL DEFAULT 'sumit'"],
      ["payment_method", "ALTER TABLE sumit_receipts ADD COLUMN payment_method VARCHAR(32) NULL"],
      ["resolution_action", "ALTER TABLE sumit_receipts ADD COLUMN resolution_action VARCHAR(32) NULL"],
      ["bundle_lesson_count", "ALTER TABLE sumit_receipts ADD COLUMN bundle_lesson_count INT NULL"],
      ["sheet_row_tab", "ALTER TABLE sumit_receipts ADD COLUMN sheet_row_tab VARCHAR(32) NULL"],
      ["sheet_row_customer", "ALTER TABLE sumit_receipts ADD COLUMN sheet_row_customer VARCHAR(255) NULL"],
      ["sheet_row_date", "ALTER TABLE sumit_receipts ADD COLUMN sheet_row_date VARCHAR(32) NULL"],
      ["sheet_row_title", "ALTER TABLE sumit_receipts ADD COLUMN sheet_row_title VARCHAR(255) NULL"],
      ["document_download_url", "ALTER TABLE sumit_receipts ADD COLUMN document_download_url TEXT NULL"],
      ["document_payment_url", "ALTER TABLE sumit_receipts ADD COLUMN document_payment_url TEXT NULL"],
      ["payment_date", "ALTER TABLE sumit_receipts ADD COLUMN payment_date VARCHAR(20) NULL"],
    ]);
  }

  private async ensurePushSubscriptionColumns(): Promise<void> {
    await this.ensureColumns("push_subscriptions", [
      ["preferences_json", "ALTER TABLE push_subscriptions ADD COLUMN preferences_json TEXT NULL"],
    ]);
    // Backfill legacy subscriptions created before per-device preferences existed so existing
    // devices seamlessly inherit the previously-global preferences from push_config.
    const [cfgRows] = await this.pool.query<Array<RowDataPacket & { preferences_json: string }>>(
      "SELECT preferences_json FROM push_config WHERE id = 1 LIMIT 1",
    );
    const fallbackPrefs = parsePushPreferencesJson(cfgRows[0]?.preferences_json);
    await this.pool.execute(
      "UPDATE push_subscriptions SET preferences_json = ? WHERE preferences_json IS NULL OR preferences_json = ''",
      [JSON.stringify(fallbackPrefs)],
    );
  }

  private async initSchema(): Promise<void> {
    for (const ddl of SCHEMA_STATEMENTS) {
      await this.pool.query(ddl);
    }
    await this.ensureCustomerColumns();
    await this.ensureProductColumns();
    await this.ensureSettingsColumns();
    await this.ensurePerformanceColumns();
    await this.ensurePerformanceInstallmentColumns();
    await this.ensureRecurringSeriesColumns();
    await this.ensureGoogleCalendarSyncStateColumns();
    await this.ensureSumitReceiptColumns();
    await this.ensurePushSubscriptionColumns();

    // Seed default business settings if missing.
    const [settingsRows] = await this.pool.query<SettingsRow[]>(
      "SELECT business_name FROM app_settings WHERE id = 1",
    );
    if (settingsRows.length === 0) {
      await this.pool.execute(
        `INSERT INTO app_settings
          (id, business_name, sender_name, followup_days, whatsapp_template, followup_subject, followup_body,
           payment_link_whatsapp_template, payment_reminder_before_template, payment_reminder_after_template)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          DEFAULT_SETTINGS.business_name,
          DEFAULT_SETTINGS.sender_name,
          DEFAULT_SETTINGS.followup_days,
          DEFAULT_SETTINGS.whatsapp_template,
          DEFAULT_SETTINGS.followup_subject,
          DEFAULT_SETTINGS.followup_body,
          DEFAULT_PAYMENT_LINK_TEMPLATE,
          DEFAULT_PAYMENT_REMINDER_BEFORE_TEMPLATE,
          DEFAULT_PAYMENT_REMINDER_AFTER_TEMPLATE,
        ],
      );
    }

    // Seed default statuses if statuses table is empty.
    const [statusCount] = await this.pool.query<Array<RowDataPacket & { cnt: number }>>(
      "SELECT COUNT(*) AS cnt FROM statuses",
    );
    if ((statusCount[0]?.cnt ?? 0) === 0) {
      for (const s of DEFAULT_STATUSES) {
        await this.pool.execute(
          `INSERT IGNORE INTO statuses (status_key, label, sort_order) VALUES (?, ?, ?)`,
          [s.key, s.label, s.sort_order],
        );
      }
    }

    // Seed default products if products table is empty.
    const [prodCount] = await this.pool.query<Array<RowDataPacket & { cnt: number }>>(
      "SELECT COUNT(*) AS cnt FROM products",
    );
    if ((prodCount[0]?.cnt ?? 0) === 0) {
      for (const p of DEFAULT_PRODUCTS) {
        await this.pool.execute(
          `INSERT IGNORE INTO products
            (product_key, title, summary, videos_json, pdf, email_subject, email_body, sort_order,
             kind, default_duration_minutes, default_price_ils, payment_link)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            p.key,
            p.title,
            p.summary,
            JSON.stringify(p.videos),
            p.pdf,
            p.email_subject,
            p.email_body,
            p.sort_order,
            p.kind ?? "performance",
            p.default_duration_minutes ?? null,
            p.default_price_ils ?? null,
            p.payment_link ?? "",
          ],
        );
      }
    } else {
      await this.migrateSplitBandDuoProduct();
      await this.ensureDefaultVocalLessonProduct();
    }
  }

  async ping(): Promise<void> {
    await this.pool.query("SELECT 1");
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async withTransaction<T>(fn: (conn: PoolConnection) => Promise<T>): Promise<T> {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const res = await fn(conn);
      await conn.commit();
      return res;
    } catch (err) {
      await conn.rollback().catch(() => {});
      throw err;
    } finally {
      conn.release();
    }
  }

  // ------------------------------------------------------------------ config
  async loadRuntimeConfig(): Promise<RuntimeConfig> {
    const [settingsRows] = await this.pool.query<SettingsRow[]>(
      `SELECT business_name, sender_name, followup_days, whatsapp_template, followup_subject, followup_body,
              payment_link_whatsapp_template, payment_reminder_before_template, payment_reminder_after_template
       FROM app_settings WHERE id = 1`,
    );
    const sRow = settingsRows[0];
    const settings: BusinessSettings = sRow
      ? {
          business_name: sRow.business_name,
          sender_name: sRow.sender_name,
          followup_days: Number(sRow.followup_days),
          whatsapp_template: sRow.whatsapp_template,
          followup_subject: sRow.followup_subject,
          followup_body: sRow.followup_body,
          payment_link_whatsapp_template:
            sRow.payment_link_whatsapp_template || DEFAULT_PAYMENT_LINK_TEMPLATE,
          payment_reminder_before_template:
            sRow.payment_reminder_before_template || DEFAULT_PAYMENT_REMINDER_BEFORE_TEMPLATE,
          payment_reminder_after_template:
            sRow.payment_reminder_after_template || DEFAULT_PAYMENT_REMINDER_AFTER_TEMPLATE,
        }
      : { ...DEFAULT_SETTINGS };

    const [prodRows] = await this.pool.query<ProductRow[]>(
      `SELECT product_key, title, summary, videos_json, pdf, email_subject, email_body, sort_order,
              kind, default_duration_minutes, default_price_ils, payment_link, payment_links_by_duration_json,
              supports_recurrence, uses_prepaid_credits, default_payment_terms,
              default_reminder_before, default_reminder_after, track_missing_next_event
       FROM products ORDER BY sort_order ASC, product_key ASC`,
    );
    const products: Record<string, ProductConfig> = {};
    const productOrder: string[] = [];
    for (const row of prodRows) {
      const p = rowToProduct(row);
      products[p.key] = p;
      productOrder.push(p.key);
    }

    const [statusRows] = await this.pool.query<StatusRow[]>(
      "SELECT status_key, label, sort_order FROM statuses ORDER BY sort_order ASC, status_key ASC",
    );
    const statuses: Record<string, StatusConfig> = {};
    const statusOrder: string[] = [];
    for (const row of statusRows) {
      const s = rowToStatus(row);
      statuses[s.key] = s;
      statusOrder.push(s.key);
    }

    return { settings, products, productOrder, statuses, statusOrder };
  }

  async updateSettings(settings: BusinessSettings): Promise<BusinessSettings> {
    const linkTemplate =
      settings.payment_link_whatsapp_template?.trim() || DEFAULT_PAYMENT_LINK_TEMPLATE;
    const beforeTemplate =
      settings.payment_reminder_before_template?.trim() || DEFAULT_PAYMENT_REMINDER_BEFORE_TEMPLATE;
    const afterTemplate =
      settings.payment_reminder_after_template?.trim() || DEFAULT_PAYMENT_REMINDER_AFTER_TEMPLATE;
    await this.pool.execute(
      `UPDATE app_settings
       SET business_name = ?, sender_name = ?, followup_days = ?,
           whatsapp_template = ?, followup_subject = ?, followup_body = ?,
           payment_link_whatsapp_template = ?,
           payment_reminder_before_template = ?,
           payment_reminder_after_template = ?
       WHERE id = 1`,
      [
        settings.business_name,
        settings.sender_name,
        settings.followup_days,
        settings.whatsapp_template,
        settings.followup_subject,
        settings.followup_body,
        linkTemplate,
        beforeTemplate,
        afterTemplate,
      ],
    );
    return {
      ...settings,
      payment_link_whatsapp_template: linkTemplate,
      payment_reminder_before_template: beforeTemplate,
      payment_reminder_after_template: afterTemplate,
    };
  }

  async upsertStatus(status: StatusConfig): Promise<StatusConfig> {
    await this.pool.execute(
      `INSERT INTO statuses (status_key, label, sort_order)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE
         label = VALUES(label),
         sort_order = VALUES(sort_order)`,
      [status.key, status.label, status.sort_order],
    );
    return status;
  }

  async deleteStatus(statusKey: string): Promise<void> {
    const [totalRows] = await this.pool.query<Array<RowDataPacket & { cnt: number }>>(
      "SELECT COUNT(*) AS cnt FROM statuses",
    );
    if ((totalRows[0]?.cnt ?? 0) <= 1) {
      throw new ApiError("חייב להישאר לפחות סטטוס אחד במערכת", 400);
    }
    const [used] = await this.pool.query<Array<RowDataPacket & { cnt: number }>>(
      "SELECT COUNT(*) AS cnt FROM leads WHERE status = ?",
      [statusKey],
    );
    if ((used[0]?.cnt ?? 0) > 0) {
      throw new ApiError("לא ניתן למחוק סטטוס שמשויך ללקוחות קיימים", 409);
    }
    const [res] = await this.pool.execute<ResultSetHeader>("DELETE FROM statuses WHERE status_key = ?", [
      statusKey,
    ]);
    if (res.affectedRows === 0) {
      throw new ApiError("הסטטוס לא נמצא", 404);
    }
  }

  async upsertProduct(product: ProductConfig): Promise<ProductConfig> {
    const paymentLinksByDuration = normalizePaymentLinksByDuration(product.payment_links_by_duration);
    const normalized: ProductConfig = {
      ...product,
      kind: product.kind === "lesson" ? "lesson" : "performance",
      default_duration_minutes: product.default_duration_minutes ?? null,
      default_price_ils: product.default_price_ils ?? null,
      payment_link: (product.payment_link ?? "").trim(),
      payment_links_by_duration: paymentLinksByDuration,
      ...(product.supports_recurrence !== undefined
        ? { supports_recurrence: product.supports_recurrence }
        : {}),
      ...(product.uses_prepaid_credits !== undefined
        ? { uses_prepaid_credits: product.uses_prepaid_credits }
        : {}),
      ...(product.default_payment_terms !== undefined
        ? { default_payment_terms: normalizePaymentTerms(product.default_payment_terms) }
        : {}),
      ...(product.default_reminder_before !== undefined
        ? { default_reminder_before: product.default_reminder_before }
        : {}),
      ...(product.default_reminder_after !== undefined
        ? { default_reminder_after: product.default_reminder_after }
        : {}),
      ...(product.track_missing_next_event !== undefined
        ? { track_missing_next_event: product.track_missing_next_event }
        : {}),
      sumit_item_name: (product.sumit_item_name ?? "").trim(),
    };
    const paymentLinksJson =
      Object.keys(paymentLinksByDuration).length > 0 ? JSON.stringify(paymentLinksByDuration) : null;
    await this.pool.execute(
      `INSERT INTO products
        (product_key, title, summary, videos_json, pdf, email_subject, email_body, sort_order,
         kind, default_duration_minutes, default_price_ils, payment_link, payment_links_by_duration_json,
         supports_recurrence, uses_prepaid_credits, default_payment_terms,
         default_reminder_before, default_reminder_after, track_missing_next_event, sumit_item_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
        title = VALUES(title),
        summary = VALUES(summary),
        videos_json = VALUES(videos_json),
        pdf = VALUES(pdf),
        email_subject = VALUES(email_subject),
        email_body = VALUES(email_body),
        sort_order = VALUES(sort_order),
        kind = VALUES(kind),
        default_duration_minutes = VALUES(default_duration_minutes),
        default_price_ils = VALUES(default_price_ils),
        payment_link = VALUES(payment_link),
        payment_links_by_duration_json = VALUES(payment_links_by_duration_json),
        supports_recurrence = VALUES(supports_recurrence),
        uses_prepaid_credits = VALUES(uses_prepaid_credits),
        default_payment_terms = VALUES(default_payment_terms),
        default_reminder_before = VALUES(default_reminder_before),
        default_reminder_after = VALUES(default_reminder_after),
        track_missing_next_event = VALUES(track_missing_next_event),
        sumit_item_name = VALUES(sumit_item_name)`,
      [
        normalized.key,
        normalized.title,
        normalized.summary,
        JSON.stringify(normalized.videos),
        normalized.pdf,
        normalized.email_subject,
        normalized.email_body,
        normalized.sort_order,
        normalized.kind ?? "performance",
        normalized.default_duration_minutes ?? null,
        normalized.default_price_ils ?? null,
        normalized.payment_link ?? "",
        paymentLinksJson,
        normalized.supports_recurrence === undefined ? null : normalized.supports_recurrence ? 1 : 0,
        normalized.uses_prepaid_credits === undefined ? null : normalized.uses_prepaid_credits ? 1 : 0,
        normalized.default_payment_terms ?? null,
        normalized.default_reminder_before === undefined
          ? null
          : normalized.default_reminder_before
            ? 1
            : 0,
        normalized.default_reminder_after === undefined
          ? null
          : normalized.default_reminder_after
            ? 1
            : 0,
        normalized.track_missing_next_event === undefined
          ? null
          : normalized.track_missing_next_event
            ? 1
            : 0,
        normalized.sumit_item_name ?? "",
      ],
    );
    return normalized;
  }

  async deleteProduct(productKey: string): Promise<void> {
    if (productKey === ingest.GENERAL_PRODUCT) {
      throw new ApiError('לא ניתן למחוק את המוצר "כללי"', 400);
    }
    const [customerRows] = await this.pool.query<Array<RowDataPacket & { products_json: string }>>(
      "SELECT products_json FROM leads",
    );
    const inUse = customerRows.some((row) => parseProductsJson(row.products_json).includes(productKey));
    if (inUse) {
      throw new ApiError("לא ניתן למחוק מוצר שמשויך ללקוחות קיימים", 409);
    }
    const [perfRows] = await this.pool.query<Array<RowDataPacket & { id: number }>>(
      "SELECT id FROM performances WHERE product_key = ? LIMIT 1",
      [productKey],
    );
    if (perfRows.length > 0) {
      throw new ApiError("לא ניתן למחוק שירות שמשויך לאירועים קיימים", 409);
    }
    const [seriesRows] = await this.pool.query<Array<RowDataPacket & { id: number }>>(
      "SELECT id FROM recurring_lesson_series WHERE product_key = ? LIMIT 1",
      [productKey],
    );
    if (seriesRows.length > 0) {
      throw new ApiError("לא ניתן למחוק שירות שמשויך לסדרת אירועים קיימת", 409);
    }
    const [res] = await this.pool.execute<ResultSetHeader>("DELETE FROM products WHERE product_key = ?", [
      productKey,
    ]);
    if (res.affectedRows === 0) {
      throw new ApiError("המוצר לא נמצא", 404);
    }
  }

  // --------------------------------------------------------------- customers
  async listCustomers(): Promise<Customer[]> {
    const [rows] = await this.pool.query<CustomerRow[]>("SELECT * FROM leads ORDER BY id DESC");
    return rows.map(rowToCustomer);
  }

  async listUnreadNotifications(): Promise<NotificationItem[]> {
    const [rows] = await this.pool.query<NotificationRow[]>(
      "SELECT * FROM notifications WHERE is_read = 0 ORDER BY id DESC",
    );
    return rows.map(rowToNotification);
  }

  async getCustomer(customerId: number, conn?: PoolConnection): Promise<Customer> {
    const q = conn ?? this.pool;
    const [rows] = await q.query<CustomerRow[]>("SELECT * FROM leads WHERE id = ?", [customerId]);
    const row = rows[0];
    if (!row) throw new ApiError("הלקוח לא נמצא", 404);
    return rowToCustomer(row);
  }

  async startTimer(customerId: number, followupDays: number, conn?: PoolConnection): Promise<void> {
    const q = conn ?? this.pool;
    const due = addDaysIso(followupDays, new Date(), this.tz);
    await q.execute("UPDATE leads SET followup_due_at = ?, followup_sent_at = NULL WHERE id = ?", [
      due,
      customerId,
    ]);
  }

  private validateProducts(products: string[] | undefined, cfg: RuntimeConfig): string[] {
    const list = Array.from(new Set((products ?? []).map((p) => p.trim()).filter(Boolean)));
    for (const p of list) {
      if (!(p in cfg.products)) {
        throw new ApiError("סוג מוצר לא חוקי");
      }
    }
    return list;
  }

  private validateStatus(status: string | undefined, cfg: RuntimeConfig): string {
    const chosen = (status ?? "").trim() || defaultStatusKey(cfg);
    if (chosen && !(chosen in cfg.statuses)) {
      throw new ApiError("סטטוס לא חוקי");
    }
    return chosen;
  }

  async createCustomer(data: CustomerCreateData, cfg: RuntimeConfig): Promise<Customer> {
    const products = this.validateProducts(data.products, cfg);
    const status = this.validateStatus(data.status, cfg);
    if ((data.payer_name ?? "").trim() && !(data.payer_phone ?? "").trim()) {
      throw new ApiError("יש להזין טלפון משלם כאשר הוזן שם משלם", 400);
    }

    return this.withTransaction(async (conn) => {
      const [res] = await conn.execute<ResultSetHeader>(
        `INSERT INTO leads
          (full_name, role, id_number, phone, email, address, city, region, organization,
           status, products_json, next_contact_date,
           notes, tags, source, payer_name, payer_phone, payer_email, lesson_default_duration,
           lesson_default_price_ils, lesson_default_location, prepaid_lesson_credits, trusted_student, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          data.full_name,
          data.role ?? "",
          data.id_number ?? "",
          data.phone ?? "",
          data.email ?? "",
          data.address ?? "",
          data.city ?? "",
          data.region ?? "",
          data.organization ?? "",
          status,
          JSON.stringify(products),
          data.next_contact_date || null,
          data.notes ?? "",
          data.tags ?? "",
          data.payer_name ?? "",
          data.payer_phone ?? "",
          data.payer_email ?? "",
          data.lesson_default_duration ?? null,
          data.lesson_default_price_ils ?? null,
          data.lesson_default_location ?? "",
          Math.max(0, data.prepaid_lesson_credits ?? 0),
          data.trusted_student ? 1 : 0,
          nowIso(this.tz),
        ],
      );
      const id = Number(res.insertId);
      return this.getCustomer(id, conn);
    });
  }

  private async insertActivityRow(
    customerId: number,
    kind: ActivityKind,
    content: string,
    amountIls: number | null,
    metadata: Record<string, string | null>,
    conn: PoolConnection,
  ): Promise<CustomerActivity> {
    const createdAt = nowIso(this.tz);
    const [res] = await conn.execute<ResultSetHeader>(
      `INSERT INTO customer_activities
        (lead_id, kind, content, amount_ils, metadata_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL)`,
      [customerId, kind, content, amountIls, JSON.stringify(metadata), createdAt],
    );
    return {
      id: Number(res.insertId),
      customer_id: customerId,
      kind,
      content,
      amount_ils: amountIls,
      metadata,
      created_at: createdAt,
      updated_at: null,
    };
  }

  private async logNextContactChangeIfChanged(
    customerId: number,
    prevDate: string | null,
    nextDate: string | null,
    conn: PoolConnection,
  ): Promise<void> {
    if (prevDate === nextDate) return;
    const content = nextDate
      ? `תאריך קשר הבא עודכן ל-${formatIsoDateDisplay(nextDate)}`
      : "תאריך קשר הבא נוקה";
    await this.insertActivityRow(
      customerId,
      "next_contact_change",
      content,
      null,
      { from: prevDate, to: nextDate },
      conn,
    );
  }

  async updateCustomer(customerId: number, data: CustomerUpdateData, cfg: RuntimeConfig): Promise<Customer> {
    let validatedProducts: string[] | undefined;
    if (data.products !== undefined) {
      validatedProducts = this.validateProducts(data.products, cfg);
    }
    let validatedStatus: string | undefined;
    if (data.status !== undefined) {
      validatedStatus = this.validateStatus(data.status, cfg);
    }

    return this.withTransaction(async (conn) => {
      const previous = await this.getCustomer(customerId, conn);

      if (data.payer_name !== undefined || data.payer_phone !== undefined) {
        const nextPayerName = (
          data.payer_name !== undefined ? data.payer_name : (previous.payer_name ?? "")
        ).trim();
        const nextPayerPhone = (
          data.payer_phone !== undefined ? data.payer_phone : (previous.payer_phone ?? "")
        ).trim();
        if (nextPayerName && !nextPayerPhone) {
          throw new ApiError("יש להזין טלפון משלם כאשר הוזן שם משלם", 400);
        }
      }

      const updates: string[] = [];
      const values: Array<string | number | null> = [];
      const columnMap: Array<keyof Omit<CustomerUpdateData, "products" | "status">> = [
        "full_name",
        "role",
        "id_number",
        "phone",
        "email",
        "address",
        "city",
        "region",
        "organization",
        "next_contact_date",
        "notes",
        "followup_due_at",
        "tags",
        "payer_name",
        "payer_phone",
        "payer_email",
        "lesson_default_duration",
        "lesson_default_price_ils",
        "lesson_default_location",
        "prepaid_lesson_credits",
        "trusted_student",
      ];
      let normalizedNextContact: string | null | undefined;
      for (const col of columnMap) {
        if (col in data && data[col] !== undefined) {
          updates.push(`${col} = ?`);
          const val = data[col] ?? null;
          const normalized: string | number | null =
            (col === "followup_due_at" || col === "next_contact_date") && val === ""
              ? null
              : col === "prepaid_lesson_credits" && typeof val === "number"
                ? Math.max(0, Math.floor(val))
                : col === "trusted_student"
                  ? val
                    ? 1
                    : 0
                  : (val as string | number | null);
          values.push(normalized);
          if (col === "next_contact_date") {
            normalizedNextContact = normalized === null ? null : String(normalized);
          }
        }
      }
      if (validatedProducts !== undefined) {
        updates.push("products_json = ?");
        values.push(JSON.stringify(validatedProducts));
      }
      if (validatedStatus !== undefined) {
        updates.push("status = ?");
        values.push(validatedStatus);
      }
      if (updates.length > 0) {
        await conn.execute(`UPDATE leads SET ${updates.join(", ")} WHERE id = ?`, [...values, customerId]);
      }

      if (validatedStatus !== undefined && validatedStatus !== previous.status) {
        const fromLabel = cfg.statuses[previous.status]?.label ?? previous.status;
        const toLabel = cfg.statuses[validatedStatus]?.label ?? validatedStatus;
        await this.insertActivityRow(
          customerId,
          "status_change",
          `סטטוס שונה מ-"${fromLabel}" ל-"${toLabel}"`,
          null,
          { from: previous.status, to: validatedStatus, from_label: fromLabel, to_label: toLabel },
          conn,
        );
      }
      if (normalizedNextContact !== undefined) {
        await this.logNextContactChangeIfChanged(
          customerId,
          previous.next_contact_date,
          normalizedNextContact,
          conn,
        );
      }

      return this.getCustomer(customerId, conn);
    });
  }

  async adjustCustomerPrepaidCredits(
    customerId: number,
    delta: number,
    conn?: PoolConnection,
  ): Promise<number> {
    const q = conn ?? this.pool;
    await q.execute(
      "UPDATE leads SET prepaid_lesson_credits = GREATEST(0, prepaid_lesson_credits + ?) WHERE id = ?",
      [Math.trunc(delta), customerId],
    );
    const [rows] = await q.query<Array<RowDataPacket & { prepaid_lesson_credits: number }>>(
      "SELECT prepaid_lesson_credits FROM leads WHERE id = ?",
      [customerId],
    );
    return Number(rows[0]?.prepaid_lesson_credits ?? 0);
  }

  /** Atomically decrements a single prepaid credit iff balance > 0 (safe under concurrent bookings). */
  private async consumeOnePrepaidCredit(customerId: number, conn: PoolConnection): Promise<boolean> {
    const [res] = await conn.execute<ResultSetHeader>(
      "UPDATE leads SET prepaid_lesson_credits = prepaid_lesson_credits - 1 WHERE id = ? AND prepaid_lesson_credits > 0",
      [customerId],
    );
    return res.affectedRows === 1;
  }

  async deleteCustomer(customerId: number): Promise<void> {
    await this.withTransaction(async (conn) => {
      await this.getCustomer(customerId, conn);
      const [seriesRows] = await conn.query<Array<RowDataPacket & { id: number }>>(
        "SELECT id FROM recurring_lesson_series WHERE lead_id = ?",
        [customerId],
      );
      for (const s of seriesRows) {
        await conn.execute("DELETE FROM recurring_series_skips WHERE series_id = ?", [s.id]);
      }
      await conn.execute("DELETE FROM recurring_lesson_series WHERE lead_id = ?", [customerId]);
      await conn.execute(
        `DELETE FROM performance_payment_installments
         WHERE performance_id IN (SELECT id FROM performances WHERE lead_id = ?)`,
        [customerId],
      );
      await conn.execute(
        `DELETE FROM performance_receipt_payments
         WHERE performance_id IN (SELECT id FROM performances WHERE lead_id = ?)`,
        [customerId],
      );
      await conn.execute("DELETE FROM leads WHERE id = ?", [customerId]);
      await conn.execute("DELETE FROM message_log WHERE lead_id = ?", [customerId]);
      await conn.execute("DELETE FROM customer_activities WHERE lead_id = ?", [customerId]);
      await conn.execute("DELETE FROM performances WHERE lead_id = ?", [customerId]);
    });
  }

  private async attachInstallmentsToPerformances(
    performances: Performance[],
    conn?: PoolConnection,
  ): Promise<Performance[]> {
    const ids = performances
      .filter((p) => normalizePaymentTerms(p.payment_terms) === "installments")
      .map((p) => p.id);
    if (ids.length === 0) return performances;

    const q = conn ?? this.pool;
    const placeholders = ids.map(() => "?").join(", ");
    const [instRows] = await q.query<PerformanceInstallmentRow[]>(
      `SELECT *
       FROM performance_payment_installments
       WHERE performance_id IN (${placeholders})
       ORDER BY due_date ASC, id ASC`,
      ids,
    );
    const byPerf = new Map<number, PaymentInstallment[]>();
    for (const row of instRows) {
      const inst = rowToInstallment(row);
      const list = byPerf.get(inst.performance_id);
      if (list) list.push(inst);
      else byPerf.set(inst.performance_id, [inst]);
    }
    return performances.map((p) =>
      normalizePaymentTerms(p.payment_terms) === "installments"
        ? { ...p, payment_installments: sortInstallmentsByDate(byPerf.get(p.id) ?? []) }
        : p,
    );
  }

  private async syncPerformanceInstallments(
    performanceId: number,
    inputs: readonly PaymentInstallmentInput[],
    conn: PoolConnection,
    initialStatus?: {
      payment_status: PaymentStatus;
      payment_source: PaymentSource;
      paid_at: string | null;
      sumit_doc_id: number | null;
      sumit_doc_number: number | null;
    },
  ): Promise<PaymentInstallment[]> {
    const now = nowIso(this.tz);
    const [existingRows] = await conn.query<PerformanceInstallmentRow[]>(
      `SELECT * FROM performance_payment_installments
       WHERE performance_id = ?
       ORDER BY due_date ASC, id ASC`,
      [performanceId],
    );
    const existingById = new Map<number, PerformanceInstallmentRow>();
    for (const row of existingRows) {
      existingById.set(Number(row.id), row);
    }

    const keptIds = new Set<number>();
    for (const item of inputs) {
      const cleanLabel = (item.label ?? "").trim().slice(0, 120);
      const existing = item.id !== undefined ? existingById.get(item.id) : undefined;
      if (existing) {
        keptIds.add(Number(existing.id));
        await conn.execute(
          `UPDATE performance_payment_installments
           SET due_date = ?, amount_ils = ?, label = ?, updated_at = ?
           WHERE id = ? AND performance_id = ?`,
          [item.due_date, item.amount_ils, cleanLabel, now, Number(existing.id), performanceId],
        );
      } else {
        const status: PaymentStatus = initialStatus?.payment_status ?? "unpaid";
        const source: PaymentSource = status === "paid" ? initialStatus?.payment_source ?? "manual" : "none";
        const paidAt = status === "paid" ? initialStatus?.paid_at ?? null : null;
        const sumitDocId = status === "paid" ? initialStatus?.sumit_doc_id ?? null : null;
        const sumitDocNumber = status === "paid" ? initialStatus?.sumit_doc_number ?? null : null;
        const [ins] = await conn.execute<ResultSetHeader>(
          `INSERT INTO performance_payment_installments
            (performance_id, due_date, amount_ils, label, payment_status, payment_source,
             paid_at, sumit_doc_id, sumit_doc_number, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
          [
            performanceId,
            item.due_date,
            item.amount_ils,
            cleanLabel,
            status,
            source,
            paidAt,
            sumitDocId,
            sumitDocNumber,
            now,
          ],
        );
        keptIds.add(Number(ins.insertId));
      }
    }

    const toDelete = existingRows.map((r) => Number(r.id)).filter((id) => !keptIds.has(id));
    if (toDelete.length > 0) {
      const ph = toDelete.map(() => "?").join(", ");
      await conn.execute(
        `DELETE FROM performance_payment_installments
         WHERE performance_id = ? AND id IN (${ph})`,
        [performanceId, ...toDelete],
      );
    }

    const [freshRows] = await conn.query<PerformanceInstallmentRow[]>(
      `SELECT * FROM performance_payment_installments
       WHERE performance_id = ?
       ORDER BY due_date ASC, id ASC`,
      [performanceId],
    );
    return sortInstallmentsByDate(freshRows.map(rowToInstallment));
  }

  // ------------------------------------------------------------ performances
  async listPerformances(filters: PerformanceListFilters = {}): Promise<Performance[]> {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filters.from) {
      clauses.push("p.event_date >= ?");
      params.push(filters.from);
    }
    if (filters.to) {
      clauses.push("p.event_date <= ?");
      params.push(filters.to);
    }
    if (filters.customerId !== undefined) {
      clauses.push("p.lead_id = ?");
      params.push(filters.customerId);
    }
    if (filters.status) {
      clauses.push("p.status = ?");
      params.push(filters.status);
    }
    if (filters.eventKind) {
      clauses.push("p.event_kind = ?");
      params.push(filters.eventKind);
    }
    if (filters.paymentStatus) {
      clauses.push("p.payment_status = ?");
      params.push(filters.paymentStatus);
    } else if (filters.openForPayment) {
      clauses.push("p.payment_status IN ('unpaid', 'partially_paid')");
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const [rows] = await this.pool.query<PerformanceRow[]>(
      `SELECT p.*,
              l.full_name AS customer_name,
              l.organization AS customer_organization,
              l.phone AS customer_phone,
              l.payer_name AS customer_payer_name,
              l.payer_phone AS customer_payer_phone,
              l.payer_email AS customer_payer_email
       FROM performances p
       INNER JOIN leads l ON l.id = p.lead_id
       ${whereSql}
       ORDER BY p.event_date ASC, COALESCE(p.event_time, '99:99') ASC, p.id ASC`,
      params,
    );
    return this.hydratePerformances(rows.map(rowToPerformance));
  }

  private async hydratePerformances(
    performances: Performance[],
    conn?: PoolConnection,
  ): Promise<Performance[]> {
    const withInstallments = await this.attachInstallmentsToPerformances(performances, conn);
    return this.attachPartialPayments(withInstallments, conn);
  }

  private async attachPartialPayments(
    performances: Performance[],
    conn?: PoolConnection,
  ): Promise<Performance[]> {
    if (performances.length === 0) return performances;
    const q = conn ?? this.pool;
    const ids = performances.map((p) => p.id);
    const placeholders = ids.map(() => "?").join(", ");
    const [rows] = await q.query<PerformanceReceiptPaymentRow[]>(
      `SELECT performance_id, doc_id, doc_number, amount_ils, paid_at, payment_source, created_at
       FROM performance_receipt_payments
       WHERE performance_id IN (${placeholders})
       ORDER BY paid_at ASC, doc_id ASC`,
      ids,
    );
    if (rows.length === 0) return performances;
    const byPerf = new Map<number, PerformancePaymentEntry[]>();
    for (const r of rows) {
      const pid = Number(r.performance_id);
      const list = byPerf.get(pid) ?? [];
      list.push(rowToPerformancePaymentEntry(r));
      byPerf.set(pid, list);
    }
    return performances.map((p) => {
      const entries = byPerf.get(p.id);
      return entries && entries.length > 0 ? { ...p, partial_payments: entries } : p;
    });
  }

  async getPerformance(performanceId: number, conn?: PoolConnection): Promise<Performance> {
    const q = conn ?? this.pool;
    const [rows] = await q.query<PerformanceRow[]>(
      `SELECT p.*,
              l.full_name AS customer_name,
              l.organization AS customer_organization,
              l.phone AS customer_phone,
              l.payer_name AS customer_payer_name,
              l.payer_phone AS customer_payer_phone,
              l.payer_email AS customer_payer_email
       FROM performances p
       INNER JOIN leads l ON l.id = p.lead_id
       WHERE p.id = ?`,
      [performanceId],
    );
    const row = rows[0];
    if (!row) throw new ApiError("האירוע לא נמצא", 404);
    const [hydrated] = await this.hydratePerformances([rowToPerformance(row)], conn);
    return hydrated!;
  }

  async getPerformanceForUpdate(performanceId: number, conn: PoolConnection): Promise<Performance> {
    await conn.query("SELECT id FROM performances WHERE id = ? FOR UPDATE", [performanceId]);
    return this.getPerformance(performanceId, conn);
  }

  private async activateCustomerIfRequested(
    customerId: number,
    previous: Customer,
    cfg: RuntimeConfig,
    conn: PoolConnection,
  ): Promise<void> {
    if ("active" in cfg.statuses && previous.status !== "active") {
      const fromLabel = cfg.statuses[previous.status]?.label ?? previous.status;
      const toLabel = cfg.statuses.active?.label ?? "active";
      await conn.execute("UPDATE leads SET status = ? WHERE id = ?", ["active", customerId]);
      await this.insertActivityRow(
        customerId,
        "status_change",
        `סטטוס שונה מ-"${fromLabel}" ל-"${toLabel}"`,
        null,
        { from: previous.status, to: "active", from_label: fromLabel, to_label: toLabel },
        conn,
      );
    }
    if (previous.followup_due_at !== null) {
      await conn.execute("UPDATE leads SET followup_due_at = NULL WHERE id = ?", [customerId]);
    }
  }

  private async lockPendingReceiptForLessonSettlement(
    docId: number,
    conn: PoolConnection,
  ): Promise<SumitReceiptRecord> {
    const receipt = await this.getSumitReceiptForUpdate(docId, conn);
    if (!receipt) {
      throw new ApiError("הקבלה לא נמצאה", 404);
    }
    if (receipt.status !== "pending_review") {
      throw new ApiError("הקבלה כבר טופלה בעבר – לא ניתן לשייך שוב", 409);
    }
    if (receipt.is_credit || receipt.total_agorot <= 0) {
      throw new ApiError("לא ניתן לשייך זיכוי מ-Sumit לאירוע", 400);
    }
    return receipt;
  }

  /**
   * Automatically transitions `scheduled` lessons and performances whose scheduled end time
   * has passed to `completed`. Intentionally preserves `updated_at` so Google Calendar sync
   * does not treat automatic status progression as a user schedule edit.
   */
  async autoCompletePastPerformances(now = new Date()): Promise<number> {
    const { date: today, minutesOfDay } = localDateTimeParts(now, this.tz);
    const [rows] = await this.pool.query<
      Array<
        RowDataPacket & {
          id: number;
          event_date: string;
          event_time: string | null;
          duration_minutes: number;
          event_kind: EventKind;
          status: PerformanceStatus;
        }
      >
    >(
      `SELECT id, event_date, event_time, duration_minutes, event_kind, status
       FROM performances
       WHERE status = 'scheduled' AND event_date <= ?`,
      [today],
    );

    const idsToComplete: number[] = [];
    for (const r of rows) {
      if (
        hasEventEnded(
          {
            event_date: r.event_date,
            event_time: r.event_time,
            duration_minutes:
              Number(r.duration_minutes) || (r.event_kind === "performance" ? 60 : 45),
            event_kind: r.event_kind,
            status: r.status,
          },
          today,
          minutesOfDay,
        )
      ) {
        idsToComplete.push(Number(r.id));
      }
    }
    if (idsToComplete.length === 0) return 0;

    const placeholders = idsToComplete.map(() => "?").join(", ");
    const [result] = await this.pool.execute<ResultSetHeader>(
      `UPDATE performances
       SET status = 'completed'
       WHERE status = 'scheduled' AND id IN (${placeholders})`,
      idsToComplete,
    );
    const updated = Number(result.affectedRows ?? 0);
    if (updated > 0) {
      console.log(`[db] auto-completed ${updated} past event(s)`);
    }
    return updated;
  }

  async createPerformance(
    data: PerformanceCreateData,
    cfg: RuntimeConfig,
  ): Promise<{ performance: Performance; customer: Customer; settledReceipt: SumitReceiptRecord | null }> {
    const productKey = data.product_key ? data.product_key.trim() : null;
    if (productKey !== null && !(productKey in cfg.products)) {
      throw new ApiError("מוצר לא קיים במערכת", 400);
    }
    const productCfg = productKey ? cfg.products[productKey] : undefined;
    const eventKind = inferEventKind(productKey, data.event_kind, cfg);
    const durationMinutes =
      data.duration_minutes ?? productCfg?.default_duration_minutes ?? 60;
    const nowParts = localDateTimeParts(new Date(), this.tz);
    const initialStatus: PerformanceStatus =
      data.status === "canceled" || data.status === "completed"
        ? data.status
        : computeAutoEventStatus(
            {
              event_date: data.event_date,
              event_time: data.event_time ?? null,
              duration_minutes: durationMinutes,
              event_kind: eventKind,
            },
            nowParts.date,
            nowParts.minutesOfDay,
          );

    return this.withTransaction(async (conn) => {
      const previous = await this.getCustomer(data.customer_id, conn);
      const paymentTerms = normalizePaymentTerms(
        data.payment_terms ?? (productCfg ? productDefaultPaymentTerms(productCfg) : undefined),
      );
      const effectivePrice = data.price_ils ?? null;
      const paymentDueDate =
        paymentTerms === "specific_date" ? (data.payment_due_date?.trim() || null) : null;
      if (paymentTerms === "specific_date" && !paymentDueDate) {
        throw new ApiError("יש לבחור תאריך לתשלום", 400);
      }
      const installmentsInput =
        paymentTerms === "installments" ? (data.payment_installments ?? []) : [];
      if (paymentTerms === "installments") {
        if (installmentsInput.length < 2) {
          throw new ApiError("בתשלום מפוצל יש להגדיר לפחות 2 תשלומים", 400);
        }
        if (!doInstallmentsMatchPrice(effectivePrice, installmentsInput)) {
          throw new ApiError("סכום התשלומים המפוצלים חייב להיות שווה בדיוק למחיר האירוע", 400);
        }
      }
      const defaultBefore = productCfg
        ? productDefaultReminderBefore(productCfg, productKey)
        : eventKind === "lesson";
      const defaultAfter = productCfg
        ? productDefaultReminderAfter(productCfg, productKey)
        : eventKind === "lesson";
      const reminderFlags = resolveReminderFlags(data, {
        before: defaultBefore && paymentTerms === "same_day" ? !previous.trusted_student : false,
        after: defaultAfter,
      });
      const createdAt = nowIso(this.tz);

      let paymentStatus: PaymentStatus = data.payment_status ?? "unpaid";
      let paymentSource: PaymentSource = data.payment_source ?? "none";
      let paidAt: string | null = data.paid_at ?? null;
      let sumitDocId: number | null = null;
      let sumitDocNumber: number | null = null;
      let consolidatedByDocId: number | null = null;
      let lockedReceipt: SumitReceiptRecord | null = null;

      if (typeof data.settle_sumit_doc_id === "number") {
        if (initialStatus === "canceled") {
          throw new ApiError("לא ניתן לשייך קבלה לאירוע מבוטל", 400);
        }
        if (paymentStatus !== "unpaid") {
          throw new ApiError("האירוע כבר מסומן כשולם – לא ניתן לשייך קבלה", 409);
        }
        lockedReceipt = await this.lockPendingReceiptForLessonSettlement(
          data.settle_sumit_doc_id,
          conn,
        );
        paymentStatus = "paid";
        paymentSource = receiptToPaymentSource(lockedReceipt);
        paidAt = lockedReceipt.doc_date;
        sumitDocId = lockedReceipt.doc_id;
        sumitDocNumber = lockedReceipt.doc_number;
      }

      // Auto-consume a prepaid bundle credit atomically when the product uses prepaid credits.
      const usesPrepaidCredits = productCfg
        ? productUsesPrepaidCredits(productCfg, productKey)
        : eventKind === "lesson";
      if (
        usesPrepaidCredits &&
        paymentStatus === "unpaid" &&
        initialStatus !== "canceled"
      ) {
        const consumed = await this.consumeOnePrepaidCredit(data.customer_id, conn);
        if (consumed) {
          paymentStatus = "paid";
          paymentSource = "bundle";
          paidAt = todayIso(this.tz);
          consolidatedByDocId = -1; // Covered by prepaid bundle row; do not emit duplicate Sheet row.
        }
      }

      const [res] = await conn.execute<ResultSetHeader>(
        `INSERT INTO performances
          (lead_id, product_key, event_kind, event_date, event_time, duration_minutes, location, price_ils,
           status, notes, skip_automations, payment_reminders_enabled,
           payment_reminder_before_enabled, payment_reminder_after_enabled,
           payment_status, payment_source, payment_terms, payment_due_date, paid_at, sumit_doc_id, sumit_doc_number,
           sheet_consolidated_by_doc_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        [
          data.customer_id,
          productKey,
          eventKind,
          data.event_date,
          data.event_time ?? null,
          durationMinutes,
          data.location ?? "",
          effectivePrice,
          initialStatus,
          data.notes ?? "",
          data.skip_automations ? 1 : 0,
          reminderFlags.combined ? 1 : 0,
          reminderFlags.before ? 1 : 0,
          reminderFlags.after ? 1 : 0,
          paymentStatus,
          paymentSource,
          paymentTerms,
          paymentDueDate,
          paidAt,
          sumitDocId,
          sumitDocNumber,
          consolidatedByDocId,
          createdAt,
        ],
      );
      const insertedId = Number(res.insertId);

      if (paymentTerms === "installments") {
        await this.syncPerformanceInstallments(insertedId, installmentsInput, conn, {
          payment_status: paymentStatus,
          payment_source: paymentSource,
          paid_at: paidAt,
          sumit_doc_id: sumitDocId,
          sumit_doc_number: sumitDocNumber,
        });
      }

      let settledReceipt: SumitReceiptRecord | null = null;
      if (lockedReceipt) {
        const mode = data.settle_sumit_mode ?? "approved";
        settledReceipt = await this.updateSumitReceiptResolution(
          lockedReceipt.doc_id,
          {
            status: mode,
            matched_customer_id: data.customer_id,
            matched_performance_ids: [insertedId],
            resolution_note:
              mode === "auto_matched"
                ? "הותאם אוטומטית בעת קביעת אירוע"
                : "שויך ושולם בעת קביעת אירוע",
            resolution_action: "match_events",
            bundle_lesson_count: null,
            sheet_synced_at: null,
          },
          conn,
        );
      }

      if (data.activate_customer) {
        await this.activateCustomerIfRequested(data.customer_id, previous, cfg, conn);
      }

      const [performance, customer] = await Promise.all([
        this.getPerformance(insertedId, conn),
        this.getCustomer(data.customer_id, conn),
      ]);
      return { performance, customer, settledReceipt };
    });
  }

  async updatePerformance(
    performanceId: number,
    data: PerformanceUpdateData,
    cfg: RuntimeConfig,
  ): Promise<Performance> {
    if (data.product_key !== undefined && data.product_key !== null) {
      if (!(data.product_key in cfg.products)) {
        throw new ApiError("מוצר לא קיים במערכת", 400);
      }
    }

    return this.withTransaction(async (conn) => {
      const existing = await this.getPerformanceForUpdate(performanceId, conn);
      if (data.customer_id !== undefined) {
        await this.getCustomer(data.customer_id, conn);
      }

      const updates: string[] = [];
      const values: Array<string | number | null> = [];
      if (data.customer_id !== undefined) {
        updates.push("lead_id = ?");
        values.push(data.customer_id);
      }
      if (data.product_key !== undefined) {
        updates.push("product_key = ?");
        values.push(data.product_key);
        if (data.event_kind === undefined) {
          const inferred = inferEventKind(data.product_key, undefined, cfg);
          updates.push("event_kind = ?");
          values.push(inferred);
        }
      }
      if (data.event_kind !== undefined) {
        updates.push("event_kind = ?");
        values.push(data.event_kind);
      }
      if (data.event_date !== undefined) {
        updates.push("event_date = ?");
        values.push(data.event_date);
      }
      if (data.event_time !== undefined) {
        updates.push("event_time = ?");
        values.push(data.event_time);
      }
      if (data.duration_minutes !== undefined) {
        updates.push("duration_minutes = ?");
        values.push(data.duration_minutes);
      }
      if (data.location !== undefined) {
        updates.push("location = ?");
        values.push(data.location);
      }
      if (data.price_ils !== undefined) {
        updates.push("price_ils = ?");
        values.push(data.price_ils);
      }
      const nextKind: EventKind =
        data.event_kind ??
        (data.product_key !== undefined
          ? inferEventKind(data.product_key, undefined, cfg)
          : existing.event_kind ?? "performance");
      const nextDate = data.event_date ?? existing.event_date;
      const nextTime = data.event_time !== undefined ? data.event_time : existing.event_time;
      const nextDuration = data.duration_minutes ?? existing.duration_minutes;
      const scheduleTimeChanged =
        data.event_date !== undefined ||
        data.event_time !== undefined ||
        data.duration_minutes !== undefined;

      let resolvedStatus: PerformanceStatus | undefined;
      if (data.status === "canceled" || data.status === "completed") {
        resolvedStatus = data.status;
      } else if (data.status === "scheduled") {
        const nowParts = localDateTimeParts(new Date(), this.tz);
        resolvedStatus = computeAutoEventStatus(
          {
            event_date: nextDate,
            event_time: nextTime,
            duration_minutes: nextDuration,
            event_kind: nextKind,
          },
          nowParts.date,
          nowParts.minutesOfDay,
        );
      } else if (existing.status !== "canceled" && scheduleTimeChanged) {
        const nowParts = localDateTimeParts(new Date(), this.tz);
        const autoStatus = computeAutoEventStatus(
          {
            event_date: nextDate,
            event_time: nextTime,
            duration_minutes: nextDuration,
            event_kind: nextKind,
          },
          nowParts.date,
          nowParts.minutesOfDay,
        );
        if (autoStatus !== existing.status) {
          resolvedStatus = autoStatus;
        }
      }

      if (resolvedStatus !== undefined) {
        updates.push("status = ?");
        values.push(resolvedStatus);
      }
      if (data.notes !== undefined) {
        updates.push("notes = ?");
        values.push(data.notes);
      }
      if (data.skip_automations !== undefined) {
        updates.push("skip_automations = ?");
        values.push(data.skip_automations ? 1 : 0);
      }
      const nextPaymentTerms =
        data.payment_terms !== undefined
          ? normalizePaymentTerms(data.payment_terms)
          : normalizePaymentTerms(existing.payment_terms);
      const nextPriceIls = data.price_ils !== undefined ? data.price_ils : existing.price_ils;
      const nextPaymentDueDate =
        nextPaymentTerms === "specific_date"
          ? data.payment_due_date !== undefined
            ? (data.payment_due_date?.trim() || null)
            : (existing.payment_due_date ?? null)
          : null;

      if (nextPaymentTerms === "specific_date" && !nextPaymentDueDate) {
        throw new ApiError("יש לבחור תאריך לתשלום", 400);
      }

      let shouldSyncInstallments = false;
      let installmentsToSync: PaymentInstallmentInput[] = [];
      if (nextPaymentTerms === "installments") {
        if (data.payment_installments !== undefined) {
          shouldSyncInstallments = true;
          installmentsToSync = data.payment_installments;
        } else {
          installmentsToSync = (existing.payment_installments ?? []).map((i) => ({
            id: i.id,
            due_date: i.due_date,
            amount_ils: i.amount_ils,
            label: i.label,
          }));
        }
        if (
          data.payment_terms !== undefined ||
          data.payment_installments !== undefined ||
          data.price_ils !== undefined
        ) {
          if (installmentsToSync.length < 2) {
            throw new ApiError("בתשלום מפוצל יש להגדיר לפחות 2 תשלומים", 400);
          }
          if (!doInstallmentsMatchPrice(nextPriceIls, installmentsToSync)) {
            throw new ApiError("סכום התשלומים המפוצלים חייב להיות שווה בדיוק למחיר האירוע", 400);
          }
        }
        if (existing.payment_terms !== "installments" && existing.payment_status === "partially_paid") {
          throw new ApiError(
            "לא ניתן לפצל אירוע שכבר שולם חלקית לתשלומים — יש להחזיר אותו תחילה לטרם שולם או להשלים את התשלום",
            409,
          );
        }
        if (shouldSyncInstallments && existing.payment_terms === "installments") {
          const existingPaid = (existing.payment_installments ?? []).filter(
            (i) => i.payment_status === "paid",
          );
          for (const paidInst of existingPaid) {
            const kept = installmentsToSync.find((item) => item.id === paidInst.id);
            if (!kept) {
              throw new ApiError(
                "לא ניתן למחוק תשלום שכבר סומן כשולם — יש להחזיר אותו תחילה לטרם שולם",
                409,
              );
            }
            if (Math.abs(kept.amount_ils - paidInst.amount_ils) > 0.005) {
              throw new ApiError(
                "לא ניתן לשנות סכום של תשלום שכבר סומן כשולם — יש להחזיר אותו תחילה לטרם שולם",
                409,
              );
            }
          }
        }
      } else if (existing.payment_terms === "installments") {
        const hasPaidInstallment = (existing.payment_installments ?? []).some(
          (i) => i.payment_status === "paid",
        );
        if (hasPaidInstallment) {
          throw new ApiError(
            "לא ניתן לבטל פיצול תשלומים לאחר שחלק מהתשלומים כבר סומנו כשולמו — יש להחזיר אותם תחילה לטרם שולם",
            409,
          );
        }
      }

      if (data.payment_terms !== undefined) {
        updates.push("payment_terms = ?");
        values.push(nextPaymentTerms);
      }
      if (
        data.payment_due_date !== undefined ||
        (data.payment_terms !== undefined && nextPaymentTerms !== "specific_date")
      ) {
        updates.push("payment_due_date = ?");
        values.push(nextPaymentDueDate);
      }
      if (
        data.payment_reminders_enabled !== undefined ||
        data.payment_reminder_before_enabled !== undefined ||
        data.payment_reminder_after_enabled !== undefined
      ) {
        const currentLegacy = Boolean(existing.payment_reminders_enabled);
        const nextFlags = resolveReminderFlags(data, {
          before: existing.payment_reminder_before_enabled ?? currentLegacy,
          after: existing.payment_reminder_after_enabled ?? currentLegacy,
        });
        updates.push("payment_reminders_enabled = ?");
        values.push(nextFlags.combined ? 1 : 0);
        updates.push("payment_reminder_before_enabled = ?");
        values.push(nextFlags.before ? 1 : 0);
        updates.push("payment_reminder_after_enabled = ?");
        values.push(nextFlags.after ? 1 : 0);
      }

      // Refund prepaid bundle credit when canceling a bundle-paid lesson so credits are never lost.
      const cancelingBundleLesson =
        existing.status !== "canceled" &&
        resolvedStatus === "canceled" &&
        existing.payment_status === "paid" &&
        existing.payment_source === "bundle";

      if (cancelingBundleLesson) {
        await this.adjustCustomerPrepaidCredits(existing.customer_id, 1, conn);
        updates.push("payment_status = ?");
        values.push("unpaid");
        updates.push("payment_source = ?");
        values.push("none");
        updates.push("paid_at = ?");
        values.push(null);
        updates.push("sumit_doc_id = ?");
        values.push(null);
        updates.push("sumit_doc_number = ?");
        values.push(null);
        updates.push("sheet_consolidated_by_doc_id = ?");
        values.push(null);
      } else {
        if (data.payment_status !== undefined) {
          updates.push("payment_status = ?");
          values.push(data.payment_status);
        } else if (
          existing.payment_status === "partially_paid" &&
          data.price_ils !== undefined &&
          data.price_ils !== null &&
          (existing.paid_amount_ils ?? 0) >= data.price_ils - 0.005
        ) {
          // Lowering price to <= already-paid amount settles the remaining balance automatically.
          updates.push("payment_status = ?");
          values.push("paid");
          updates.push("payment_reminder_snoozed_until = ?");
          values.push(null);
        }
        if (data.payment_source !== undefined) {
          updates.push("payment_source = ?");
          values.push(data.payment_source);
        }
        if (data.paid_at !== undefined) {
          updates.push("paid_at = ?");
          values.push(data.paid_at);
        }
        if (data.payment_reminder_snoozed_until !== undefined) {
          updates.push("payment_reminder_snoozed_until = ?");
          values.push(data.payment_reminder_snoozed_until);
        } else if (data.payment_status === "paid") {
          updates.push("payment_reminder_snoozed_until = ?");
          values.push(null);
        }
        if (
          data.payment_status !== undefined &&
          data.payment_status === "unpaid" &&
          (existing.payment_status === "paid" || existing.payment_status === "partially_paid")
        ) {
          if (existing.payment_status === "paid" && existing.payment_source === "bundle") {
            await this.adjustCustomerPrepaidCredits(existing.customer_id, 1, conn);
          }
          updates.push("paid_amount_ils = ?");
          values.push(0);
          updates.push("sumit_doc_id = ?");
          values.push(null);
          updates.push("sumit_doc_number = ?");
          values.push(null);
          updates.push("sheet_consolidated_by_doc_id = ?");
          values.push(null);
          await conn.execute("DELETE FROM performance_receipt_payments WHERE performance_id = ?", [
            performanceId,
          ]);
        }
      }

      // Mark single occurrence as customized exception when part of a recurring series and schedule/details change.
      const scheduleFieldChanged =
        data.event_date !== undefined ||
        data.event_time !== undefined ||
        data.duration_minutes !== undefined ||
        data.location !== undefined ||
        data.price_ils !== undefined ||
        data.product_key !== undefined ||
        data.notes !== undefined ||
        data.payment_terms !== undefined ||
        data.payment_due_date !== undefined ||
        data.payment_installments !== undefined;
      if (existing.series_id && (data.mark_series_exception || scheduleFieldChanged)) {
        updates.push("series_exception = 1");
      }

      if (updates.length > 0 || shouldSyncInstallments) {
        updates.push("updated_at = ?");
        values.push(nowIso(this.tz));
        await conn.execute(`UPDATE performances SET ${updates.join(", ")} WHERE id = ?`, [
          ...values,
          performanceId,
        ]);
      }

      if (nextPaymentTerms === "installments") {
        if (shouldSyncInstallments) {
          const synced = await this.syncPerformanceInstallments(
            performanceId,
            installmentsToSync,
            conn,
            existing.payment_terms !== "installments" && existing.payment_status === "paid"
              ? {
                  payment_status: "paid",
                  payment_source: existing.payment_source ?? "manual",
                  paid_at: existing.paid_at ?? null,
                  sumit_doc_id: existing.sumit_doc_id ?? null,
                  sumit_doc_number: existing.sumit_doc_number ?? null,
                }
              : undefined,
          );
          const agg = deriveAggregatePaymentFromInstallments(synced);
          await conn.execute(
            `UPDATE performances
             SET payment_status = ?, payment_source = ?, paid_at = ?, paid_amount_ils = ?, sumit_doc_id = ?, sumit_doc_number = ?, updated_at = ?
             WHERE id = ?`,
            [
              agg.payment_status,
              agg.payment_source,
              agg.paid_at,
              agg.paid_amount_ils,
              agg.sumit_doc_id,
              agg.sumit_doc_number,
              nowIso(this.tz),
              performanceId,
            ],
          );
        }
      } else if (existing.payment_terms === "installments") {
        await conn.execute(
          "DELETE FROM performance_payment_installments WHERE performance_id = ?",
          [performanceId],
        );
      }

      return this.getPerformance(performanceId, conn);
    });
  }

  async deletePerformance(performanceId: number): Promise<Performance> {
    return this.withTransaction(async (conn) => {
      const existing = await this.getPerformanceForUpdate(performanceId, conn);
      // Refund prepaid bundle credit if a non-canceled bundle-paid lesson is deleted.
      if (
        existing.status !== "canceled" &&
        existing.payment_status === "paid" &&
        existing.payment_source === "bundle"
      ) {
        await this.adjustCustomerPrepaidCredits(existing.customer_id, 1, conn);
      }
      // Record skip so a deleted occurrence of a recurring series never regenerates.
      if (existing.series_id && existing.series_original_date) {
        await conn.execute(
          "INSERT IGNORE INTO recurring_series_skips (series_id, original_date) VALUES (?, ?)",
          [existing.series_id, existing.series_original_date],
        );
      }
      await conn.execute("DELETE FROM performance_payment_installments WHERE performance_id = ?", [
        performanceId,
      ]);
      await conn.execute("DELETE FROM performance_receipt_payments WHERE performance_id = ?", [
        performanceId,
      ]);
      await conn.execute("DELETE FROM performances WHERE id = ?", [performanceId]);
      return existing;
    });
  }

  // ------------------------------------------------ recurring lesson series
  async listRecurringSeries(customerId?: number): Promise<RecurringLessonSeries[]> {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (customerId !== undefined) {
      clauses.push("s.lead_id = ?");
      params.push(customerId);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const [rows] = await this.pool.query<RecurringSeriesRow[]>(
      `SELECT s.*, l.full_name AS customer_name
       FROM recurring_lesson_series s
       INNER JOIN leads l ON l.id = s.lead_id
       ${whereSql}
       ORDER BY s.active DESC, s.weekday ASC, COALESCE(s.event_time, '99:99') ASC, s.id ASC`,
      params,
    );
    return rows.map(rowToRecurringSeries);
  }

  async getRecurringSeries(seriesId: number, conn?: PoolConnection): Promise<RecurringLessonSeries> {
    const q = conn ?? this.pool;
    const [rows] = await q.query<RecurringSeriesRow[]>(
      `SELECT s.*, l.full_name AS customer_name
       FROM recurring_lesson_series s
       INNER JOIN leads l ON l.id = s.lead_id
       WHERE s.id = ?`,
      [seriesId],
    );
    const row = rows[0];
    if (!row) throw new ApiError("סדרת האירועים לא נמצאה", 404);
    return rowToRecurringSeries(row);
  }

  /** Materializes recurring occurrences (weekly or biweekly) for one series up to `horizonEndIso` (~3 months ahead). */
  private async materializeSeriesInConn(
    series: RecurringLessonSeries,
    horizonStartIso: string,
    horizonEndIso: string,
    conn: PoolConnection,
    initialSumitReceipt?: SumitReceiptRecord | null,
  ): Promise<Performance[]> {
    // Lock the series row so concurrent getState()/scheduler calls can never insert duplicate occurrences.
    await conn.query("SELECT id FROM recurring_lesson_series WHERE id = ? FOR UPDATE", [series.id]);

    if (!series.active) return [];
    const effectiveEnd =
      series.end_date && series.end_date < horizonEndIso ? series.end_date : horizonEndIso;
    const effectiveStart =
      series.start_date > horizonStartIso ? series.start_date : horizonStartIso;
    if (effectiveStart > effectiveEnd) return [];

    const intervalWeeks = normalizeRecurrenceIntervalWeeks(series.interval_weeks);
    const stepDays = intervalWeeks * 7;

    // Anchor cadence to anchor_date (if updated by a date/interval shift) or the first matching
    // weekday on/after start_date so biweekly parity never drifts across rolling horizon runs.
    const rawAnchor = series.anchor_date
      ? series.anchor_date
      : shiftIsoDate(series.start_date, (series.weekday - isoWeekday(series.start_date) + 7) % 7);
    const anchorOffset = (series.weekday - isoWeekday(rawAnchor) + 7) % 7;
    const anchorDate = shiftIsoDate(rawAnchor, anchorOffset);

    const diffFromAnchor = daysBetweenIso(anchorDate, effectiveStart);
    let cursor =
      diffFromAnchor <= 0
        ? anchorDate
        : shiftIsoDate(anchorDate, Math.ceil(diffFromAnchor / stepDays) * stepDays);
    if (cursor > effectiveEnd) return [];

    const [existingRows] = await conn.query<
      Array<RowDataPacket & { series_original_date: string | null; event_date: string }>
    >(
      "SELECT series_original_date, event_date FROM performances WHERE series_id = ?",
      [series.id],
    );
    const existingDates = new Set<string>();
    for (const r of existingRows) {
      if (r.series_original_date) existingDates.add(r.series_original_date);
      existingDates.add(r.event_date);
    }

    const [skipRows] = await conn.query<Array<RowDataPacket & { original_date: string }>>(
      "SELECT original_date FROM recurring_series_skips WHERE series_id = ?",
      [series.id],
    );
    for (const r of skipRows) {
      existingDates.add(r.original_date);
    }

    let seriesEventKind: EventKind = "lesson";
    let seriesUsesPrepaidCredits = true;
    if (series.product_key) {
      const [prodMetaRows] = await conn.query<
        Array<RowDataPacket & { kind?: string; uses_prepaid_credits?: number | null }>
      >(
        "SELECT kind, uses_prepaid_credits FROM products WHERE product_key = ? LIMIT 1",
        [series.product_key],
      );
      const prodMeta = prodMetaRows[0];
      if (prodMeta) {
        const prodKind: ProductKind = prodMeta.kind === "lesson" ? "lesson" : "performance";
        seriesEventKind = prodKind;
        seriesUsesPrepaidCredits = productUsesPrepaidCredits(
          {
            kind: prodKind,
            ...(prodMeta.uses_prepaid_credits !== null && prodMeta.uses_prepaid_credits !== undefined
              ? { uses_prepaid_credits: Boolean(prodMeta.uses_prepaid_credits) }
              : {}),
          },
          series.product_key,
        );
      }
    }

    const createdIds: number[] = [];
    const createdAt = nowIso(this.tz);
    const nowParts = localDateTimeParts(new Date(), this.tz);
    const today = nowParts.date;
    let pendingReceiptForFirst = initialSumitReceipt ?? null;

    while (cursor <= effectiveEnd) {
      if (!existingDates.has(cursor)) {
        let paymentStatus: PaymentStatus = "unpaid";
        let paymentSource: PaymentSource = "none";
        let paidAt: string | null = null;
        let sumitDocId: number | null = null;
        let sumitDocNumber: number | null = null;
        let consolidatedByDocId: number | null = null;

        if (pendingReceiptForFirst) {
          paymentStatus = "paid";
          paymentSource = receiptToPaymentSource(pendingReceiptForFirst);
          paidAt = pendingReceiptForFirst.doc_date;
          sumitDocId = pendingReceiptForFirst.doc_id;
          sumitDocNumber = pendingReceiptForFirst.doc_number;
          pendingReceiptForFirst = null;
        } else if (
          seriesUsesPrepaidCredits &&
          (await this.consumeOnePrepaidCredit(series.customer_id, conn))
        ) {
          paymentStatus = "paid";
          paymentSource = "bundle";
          paidAt = today;
          consolidatedByDocId = -1;
        }

        const beforeEnabled =
          series.payment_reminder_before_enabled !== undefined
            ? series.payment_reminder_before_enabled
            : series.payment_reminders_enabled;
        const afterEnabled =
          series.payment_reminder_after_enabled !== undefined
            ? series.payment_reminder_after_enabled
            : series.payment_reminders_enabled;
        const combinedEnabled = beforeEnabled || afterEnabled;
        const seriesPaymentTerms = normalizePaymentTerms(series.payment_terms);
        const occurrenceStatus = computeAutoEventStatus(
          {
            event_date: cursor,
            event_time: series.event_time,
            duration_minutes: series.duration_minutes,
            event_kind: seriesEventKind,
          },
          nowParts.date,
          nowParts.minutesOfDay,
        );

        const [res] = await conn.execute<ResultSetHeader>(
          `INSERT INTO performances
            (lead_id, product_key, event_kind, event_date, event_time, duration_minutes, location, price_ils,
             status, notes, skip_automations, series_id, series_original_date, series_exception,
             payment_reminders_enabled, payment_reminder_before_enabled, payment_reminder_after_enabled,
             payment_status, payment_source, payment_terms, paid_at, sumit_doc_id, sumit_doc_number,
             sheet_consolidated_by_doc_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
          [
            series.customer_id,
            series.product_key,
            seriesEventKind,
            cursor,
            series.event_time,
            series.duration_minutes,
            series.location,
            series.price_ils,
            occurrenceStatus,
            series.notes,
            series.id,
            cursor,
            combinedEnabled ? 1 : 0,
            beforeEnabled ? 1 : 0,
            afterEnabled ? 1 : 0,
            paymentStatus,
            paymentSource,
            seriesPaymentTerms,
            paidAt,
            sumitDocId,
            sumitDocNumber,
            consolidatedByDocId,
            createdAt,
          ],
        );
        createdIds.push(Number(res.insertId));
        existingDates.add(cursor);
      }
      cursor = shiftIsoDate(cursor, stepDays);
    }

    const created: Performance[] = [];
    for (const id of createdIds) {
      created.push(await this.getPerformance(id, conn));
    }
    return created;
  }

  /** Ensures all active recurring lesson series have occurrences generated ~3 months (92 days) ahead. */
  async ensureSeriesHorizon(horizonDays = 92): Promise<Performance[]> {
    if (this.horizonInFlight) return this.horizonInFlight;
    const task = this.runEnsureSeriesHorizon(horizonDays).finally(() => {
      this.horizonInFlight = null;
    });
    this.horizonInFlight = task;
    return task;
  }

  private async runEnsureSeriesHorizon(horizonDays: number): Promise<Performance[]> {
    const today = todayIso(this.tz);
    const horizonStart = shiftIsoDate(today, -1);
    const horizonEnd = shiftIsoDate(today, horizonDays);
    const seriesList = await this.listRecurringSeries();
    const activeSeries = seriesList.filter((s) => s.active);
    if (activeSeries.length === 0) return [];

    return this.withTransaction(async (conn) => {
      const created: Performance[] = [];
      for (const s of activeSeries) {
        const items = await this.materializeSeriesInConn(s, horizonStart, horizonEnd, conn);
        created.push(...items);
      }
      return created;
    });
  }

  async createRecurringSeries(
    data: RecurringSeriesCreateData,
    cfg: RuntimeConfig,
  ): Promise<{
    series: RecurringLessonSeries;
    performances: Performance[];
    customer: Customer;
    settledReceipt: SumitReceiptRecord | null;
  }> {
    const productKey = data.product_key ? data.product_key.trim() : null;
    if (productKey !== null && !(productKey in cfg.products)) {
      throw new ApiError("מוצר לא קיים במערכת", 400);
    }
    if (data.end_date && data.end_date < data.start_date) {
      throw new ApiError("תאריך הסיום חייב להיות אחרי תאריך ההתחלה", 400);
    }
    const weekday = data.weekday !== undefined ? data.weekday : isoWeekday(data.start_date);
    const intervalWeeks = normalizeRecurrenceIntervalWeeks(data.interval_weeks);
    const firstOffset = (weekday - isoWeekday(data.start_date) + 7) % 7;
    const firstDate = shiftIsoDate(data.start_date, firstOffset);
    if (data.end_date && firstDate > data.end_date) {
      throw new ApiError("לא נמצא אף תאריך תואם בין תאריך ההתחלה לתאריך הסיום שנבחרו", 400);
    }
    const horizonEnd = shiftIsoDate(todayIso(this.tz), 92);

    return this.withTransaction(async (conn) => {
      const previous = await this.getCustomer(data.customer_id, conn);
      let lockedReceipt: SumitReceiptRecord | null = null;
      if (typeof data.settle_sumit_doc_id === "number") {
        lockedReceipt = await this.lockPendingReceiptForLessonSettlement(
          data.settle_sumit_doc_id,
          conn,
        );
      }
      const paymentTerms = normalizePaymentTerms(data.payment_terms);
      const reminderFlags = resolveReminderFlags(data, {
        before: paymentTerms === "same_day" ? !previous.trusted_student : false,
        after: true,
      });
      const createdAt = nowIso(this.tz);
      const [res] = await conn.execute<ResultSetHeader>(
        `INSERT INTO recurring_lesson_series
          (lead_id, product_key, weekday, interval_weeks, anchor_date, event_time, duration_minutes,
           location, price_ils, start_date, end_date, notes, payment_terms, payment_reminders_enabled,
           payment_reminder_before_enabled, payment_reminder_after_enabled,
           active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NULL)`,
        [
          data.customer_id,
          productKey,
          weekday,
          intervalWeeks,
          firstDate,
          data.event_time ?? null,
          data.duration_minutes ?? 45,
          data.location ?? "",
          data.price_ils ?? null,
          data.start_date,
          data.end_date ?? null,
          data.notes ?? "",
          paymentTerms,
          reminderFlags.combined ? 1 : 0,
          reminderFlags.before ? 1 : 0,
          reminderFlags.after ? 1 : 0,
          createdAt,
        ],
      );
      const seriesId = Number(res.insertId);
      if (data.activate_customer) {
        await this.activateCustomerIfRequested(data.customer_id, previous, cfg, conn);
      }
      const series = await this.getRecurringSeries(seriesId, conn);
      const effectiveHorizonEnd =
        series.start_date > horizonEnd ? shiftIsoDate(series.start_date, 92) : horizonEnd;
      const performances = await this.materializeSeriesInConn(
        series,
        series.start_date,
        effectiveHorizonEnd,
        conn,
        lockedReceipt,
      );
      let settledReceipt: SumitReceiptRecord | null = null;
      if (lockedReceipt && performances.length > 0) {
        const firstPerf = performances[0]!;
        const mode = data.settle_sumit_mode ?? "approved";
        settledReceipt = await this.updateSumitReceiptResolution(
          lockedReceipt.doc_id,
          {
            status: mode,
            matched_customer_id: data.customer_id,
            matched_performance_ids: [firstPerf.id],
            resolution_note:
              mode === "auto_matched"
                ? "הותאם אוטומטית בעת קביעת סדרת אירועים"
                : "שויך ושולם בעת קביעת סדרת אירועים",
            resolution_action: "match_events",
            bundle_lesson_count: null,
            sheet_synced_at: null,
          },
          conn,
        );
      }
      const customer = await this.getCustomer(data.customer_id, conn);
      return { series, performances, customer, settledReceipt };
    });
  }

  /**
   * "Edit this occurrence onwards": updates series template and all unmodified future unpaid
   * scheduled occurrences >= fromDate (plus the occurrence at fromDate itself even if previously edited),
   * while preserving past/completed/paid lessons and later custom single edits.
   */
  async updateRecurringSeriesFromDate(
    seriesId: number,
    fromDate: string,
    data: RecurringSeriesUpdateFromDateData,
    cfg: RuntimeConfig,
  ): Promise<{
    series: RecurringLessonSeries;
    updatedPerformances: Performance[];
    previousSnapshots: Map<number, Performance>;
    removedPerformances: Performance[];
  }> {
    if (data.product_key !== undefined && data.product_key !== null && !(data.product_key in cfg.products)) {
      throw new ApiError("מוצר לא קיים במערכת", 400);
    }

    return this.withTransaction(async (conn) => {
      await conn.query("SELECT id FROM recurring_lesson_series WHERE id = ? FOR UPDATE", [seriesId]);
      const current = await this.getRecurringSeries(seriesId, conn);

      let dayDelta = 0;
      let nextWeekday = current.weekday;
      if (data.target_date) {
        dayDelta = daysBetweenIso(fromDate, data.target_date);
        if (Math.abs(dayDelta) > 365) {
          throw new ApiError("לא ניתן להזיז סדרה ביותר משנה אחת – יש ליצור סדרה חדשה", 400);
        }
        nextWeekday = isoWeekday(data.target_date);
      } else if (data.weekday !== undefined && data.weekday !== current.weekday) {
        // Shift forward (1..6 days) rather than jumping backwards into the past (e.g. Sat -> Sun is +1, not -6).
        dayDelta = (data.weekday - current.weekday + 7) % 7;
        nextWeekday = data.weekday;
      }

      const prevIntervalWeeks = normalizeRecurrenceIntervalWeeks(current.interval_weeks);
      const nextIntervalWeeks =
        data.interval_weeks !== undefined
          ? normalizeRecurrenceIntervalWeeks(data.interval_weeks)
          : prevIntervalWeeks;
      const intervalChanged = nextIntervalWeeks !== prevIntervalWeeks;
      const shiftedAnchorDate = data.target_date
        ? data.target_date
        : dayDelta !== 0
          ? shiftIsoDate(fromDate, dayDelta)
          : fromDate;
      const nextAnchorDate =
        dayDelta !== 0 || intervalChanged || nextWeekday !== current.weekday
          ? shiftedAnchorDate
          : (current.anchor_date ?? null);

      const nextTime = data.event_time !== undefined ? data.event_time : current.event_time;
      const nextDuration = data.duration_minutes ?? current.duration_minutes;
      const nextLocation = data.location !== undefined ? data.location : current.location;
      const nextPrice = data.price_ils !== undefined ? data.price_ils : current.price_ils;
      const nextProductKey = data.product_key !== undefined ? data.product_key : current.product_key;
      const nextEndDate = data.end_date !== undefined ? data.end_date : current.end_date;
      if (nextEndDate && nextEndDate < current.start_date) {
        throw new ApiError("תאריך הסיום חייב להיות אחרי תאריך ההתחלה של הסדרה", 400);
      }
      const nextStartDate =
        data.target_date && data.target_date < current.start_date
          ? data.target_date
          : current.start_date;
      const nextNotes = data.notes !== undefined ? data.notes : current.notes;
      const nextPaymentTerms =
        data.payment_terms !== undefined
          ? normalizePaymentTerms(data.payment_terms)
          : normalizePaymentTerms(current.payment_terms);
      const nextReminders = resolveReminderFlags(data, {
        before: current.payment_reminder_before_enabled ?? current.payment_reminders_enabled,
        after: current.payment_reminder_after_enabled ?? current.payment_reminders_enabled,
      });

      const updatedAt = nowIso(this.tz);
      await conn.execute(
        `UPDATE recurring_lesson_series
         SET product_key = ?, weekday = ?, interval_weeks = ?, anchor_date = ?,
             event_time = ?, duration_minutes = ?,
             location = ?, price_ils = ?, start_date = ?, end_date = ?, notes = ?,
             payment_terms = ?, payment_reminders_enabled = ?, payment_reminder_before_enabled = ?,
             payment_reminder_after_enabled = ?, updated_at = ?
         WHERE id = ?`,
        [
          nextProductKey,
          nextWeekday,
          nextIntervalWeeks,
          nextAnchorDate,
          nextTime,
          nextDuration,
          nextLocation,
          nextPrice,
          nextStartDate,
          nextEndDate,
          nextNotes,
          nextPaymentTerms,
          nextReminders.combined ? 1 : 0,
          nextReminders.before ? 1 : 0,
          nextReminders.after ? 1 : 0,
          updatedAt,
          seriesId,
        ],
      );

      // Select unmodified unpaid non-canceled occurrences from fromDate onward,
      // plus the anchor occurrence at fromDate itself even if it was previously customized.
      const [rows] = await conn.query<PerformanceRow[]>(
        `SELECT p.*,
                l.full_name AS customer_name,
                l.organization AS customer_organization,
                l.phone AS customer_phone,
                l.payer_name AS customer_payer_name,
                l.payer_phone AS customer_payer_phone,
                l.payer_email AS customer_payer_email
         FROM performances p
         INNER JOIN leads l ON l.id = p.lead_id
         WHERE p.series_id = ?
           AND p.event_date >= ?
           AND p.status != 'canceled'
           AND p.payment_status = 'unpaid'
           AND (p.series_exception = 0 OR p.event_date = ?)
         ORDER BY p.event_date ASC`,
        [seriesId, fromDate, fromDate],
      );

      const previousSnapshots = new Map<number, Performance>();
      const updatedIds: number[] = [];
      const removedPerformances: Performance[] = [];
      const nowParts = localDateTimeParts(new Date(), this.tz);

      for (const row of rows) {
        const prev = rowToPerformance(row);
        const shiftedDate = dayDelta !== 0 ? shiftIsoDate(prev.event_date, dayDelta) : prev.event_date;

        // If new end_date truncates this occurrence, delete it (and record a skip so it never regenerates).
        if (nextEndDate && shiftedDate > nextEndDate) {
          if (prev.series_id && prev.series_original_date) {
            await conn.execute(
              "INSERT IGNORE INTO recurring_series_skips (series_id, original_date) VALUES (?, ?)",
              [prev.series_id, prev.series_original_date],
            );
          }
          await conn.execute("DELETE FROM performances WHERE id = ?", [prev.id]);
          removedPerformances.push(prev);
          continue;
        }

        // When changing cadence (e.g. weekly -> biweekly), drop future unpaid occurrences that no longer
        // fall on the new cadence anchored at shiftedAnchorDate without inserting skips so reverting works.
        if (intervalChanged) {
          const deltaFromAnchor = daysBetweenIso(shiftedAnchorDate, shiftedDate);
          if (deltaFromAnchor < 0 || deltaFromAnchor % (nextIntervalWeeks * 7) !== 0) {
            await conn.execute("DELETE FROM performances WHERE id = ?", [prev.id]);
            removedPerformances.push(prev);
            continue;
          }
        }

        const nextOccStatus = computeAutoEventStatus(
          {
            event_date: shiftedDate,
            event_time: nextTime,
            duration_minutes: nextDuration,
            event_kind: prev.event_kind,
          },
          nowParts.date,
          nowParts.minutesOfDay,
        );

        previousSnapshots.set(prev.id, prev);
        await conn.execute(
          `UPDATE performances
           SET product_key = ?, event_date = ?, series_original_date = ?, series_exception = 0,
               event_time = ?, duration_minutes = ?, location = ?, price_ils = ?, status = ?, notes = ?,
               payment_terms = ?, payment_reminders_enabled = ?, payment_reminder_before_enabled = ?,
               payment_reminder_after_enabled = ?, updated_at = ?
           WHERE id = ?`,
          [
            nextProductKey,
            shiftedDate,
            shiftedDate,
            nextTime,
            nextDuration,
            nextLocation,
            nextPrice,
            nextOccStatus,
            nextNotes,
            nextPaymentTerms,
            nextReminders.combined ? 1 : 0,
            nextReminders.before ? 1 : 0,
            nextReminders.after ? 1 : 0,
            updatedAt,
            prev.id,
          ],
        );
        updatedIds.push(prev.id);
      }

      const series = await this.getRecurringSeries(seriesId, conn);
      const horizonEnd = shiftIsoDate(todayIso(this.tz), 92);
      const materializeStart =
        data.target_date && data.target_date < fromDate ? data.target_date : fromDate;
      const effectiveHorizonEnd =
        materializeStart > horizonEnd ? shiftIsoDate(materializeStart, 92) : horizonEnd;
      const newlyMaterialized = await this.materializeSeriesInConn(
        series,
        materializeStart,
        effectiveHorizonEnd,
        conn,
      );
      const updatedPerformances: Performance[] = [...newlyMaterialized];
      for (const id of updatedIds) {
        updatedPerformances.push(await this.getPerformance(id, conn));
      }

      return { series, updatedPerformances, previousSnapshots, removedPerformances };
    });
  }

  /**
   * "Cancel/delete this occurrence onwards": ends the series before `fromDate`, deletes all unpaid
   * (and auto-consumed prepaid bundle) occurrences on or after `fromDate` (including already-canceled
   * occurrences), refunds non-canceled bundle credits back to the student, and keeps individually paid
   * and prior history intact.
   */
  async cancelRecurringSeriesFromDate(
    seriesId: number,
    fromDate: string,
  ): Promise<{
    series: RecurringLessonSeries;
    canceledPerformances: Performance[];
    refundedCredits: number;
  }> {
    return this.withTransaction(async (conn) => {
      await conn.query("SELECT id FROM recurring_lesson_series WHERE id = ? FOR UPDATE", [seriesId]);
      const current = await this.getRecurringSeries(seriesId, conn);
      const newEndDate = shiftIsoDate(fromDate, -1);
      const stillActive = newEndDate >= current.start_date && newEndDate >= todayIso(this.tz);
      const updatedAt = nowIso(this.tz);

      await conn.execute(
        `UPDATE recurring_lesson_series
         SET end_date = ?, active = ?, updated_at = ?
         WHERE id = ?`,
        [newEndDate, stillActive ? 1 : 0, updatedAt, seriesId],
      );

      const [rows] = await conn.query<PerformanceRow[]>(
        `SELECT p.*,
                l.full_name AS customer_name,
                l.organization AS customer_organization,
                l.phone AS customer_phone,
                l.payer_name AS customer_payer_name,
                l.payer_phone AS customer_payer_phone,
                l.payer_email AS customer_payer_email
         FROM performances p
         INNER JOIN leads l ON l.id = p.lead_id
         WHERE p.series_id = ?
           AND p.event_date >= ?
           AND (p.payment_status = 'unpaid' OR (p.payment_status = 'paid' AND p.payment_source = 'bundle'))
         ORDER BY p.event_date ASC`,
        [seriesId, fromDate],
      );

      const canceledPerformances: Performance[] = [];
      let refundedCredits = 0;
      for (const row of rows) {
        const perf = rowToPerformance(row);
        if (
          perf.status !== "canceled" &&
          perf.payment_status === "paid" &&
          perf.payment_source === "bundle"
        ) {
          refundedCredits += 1;
        }
        // Record skip so moved occurrences whose original date predates newEndDate never regenerate.
        if (perf.series_id && perf.series_original_date) {
          await conn.execute(
            "INSERT IGNORE INTO recurring_series_skips (series_id, original_date) VALUES (?, ?)",
            [perf.series_id, perf.series_original_date],
          );
        }
        await conn.execute("DELETE FROM performances WHERE id = ?", [row.id]);
        canceledPerformances.push(perf);
      }

      if (refundedCredits > 0) {
        await this.adjustCustomerPrepaidCredits(current.customer_id, refundedCredits, conn);
      }

      const series = await this.getRecurringSeries(seriesId, conn);
      return { series, canceledPerformances, refundedCredits };
    });
  }

  // ------------------------------------------------ payment & sheet tracking
  async markPerformancePayment(
    performanceId: number,
    data: {
      payment_status: PaymentStatus;
      payment_source: PaymentSource;
      paid_at: string | null;
      paid_amount_ils?: number | null;
      sumit_doc_id?: number | null;
      sumit_doc_number?: number | null;
      sheet_consolidated_by_doc_id?: number | null;
      clear_payment_links?: boolean;
    },
    conn?: PoolConnection,
  ): Promise<Performance> {
    const q = conn ?? this.pool;
    const updatedAt = nowIso(this.tz);
    if (data.clear_payment_links || data.payment_status === "unpaid") {
      await q.execute(
        `UPDATE performances
         SET payment_status = ?,
             payment_source = ?,
             paid_at = ?,
             paid_amount_ils = 0,
             sumit_doc_id = NULL,
             sumit_doc_number = NULL,
             sheet_consolidated_by_doc_id = NULL,
             updated_at = ?
         WHERE id = ?`,
        [data.payment_status, data.payment_source, data.paid_at, updatedAt, performanceId],
      );
      if (data.payment_status === "unpaid") {
        await q.execute(
          `UPDATE performance_payment_installments
           SET payment_status = 'unpaid',
               payment_source = 'none',
               paid_at = NULL,
               sumit_doc_id = NULL,
               sumit_doc_number = NULL,
               updated_at = ?
           WHERE performance_id = ?`,
          [updatedAt, performanceId],
        );
      } else if (data.payment_status === "paid") {
        await q.execute(
          `UPDATE performance_payment_installments
           SET payment_status = 'paid',
               payment_source = ?,
               paid_at = ?,
               sumit_doc_id = NULL,
               sumit_doc_number = NULL,
               reminder_snoozed_until = NULL,
               updated_at = ?
           WHERE performance_id = ? AND payment_status = 'unpaid'`,
          [data.payment_source, data.paid_at, updatedAt, performanceId],
        );
      }
    } else if (data.payment_status === "partially_paid") {
      const paidAmount = Math.max(0, Number(data.paid_amount_ils ?? 0) || 0);
      await q.execute(
        `UPDATE performances
         SET payment_status = 'partially_paid',
             payment_source = ?,
             paid_at = ?,
             paid_amount_ils = ?,
             sumit_doc_id = ?,
             sumit_doc_number = ?,
             sheet_consolidated_by_doc_id = NULL,
             updated_at = ?
         WHERE id = ?`,
        [
          data.payment_source,
          data.paid_at,
          paidAmount,
          data.sumit_doc_id ?? null,
          data.sumit_doc_number ?? null,
          updatedAt,
          performanceId,
        ],
      );
    } else {
      await q.execute(
        `UPDATE performances
         SET payment_status = ?,
             payment_source = ?,
             paid_at = ?,
             paid_amount_ils = COALESCE(?, paid_amount_ils),
             sumit_doc_id = COALESCE(?, sumit_doc_id),
             sumit_doc_number = COALESCE(?, sumit_doc_number),
             sheet_consolidated_by_doc_id = COALESCE(?, sheet_consolidated_by_doc_id),
             payment_reminder_snoozed_until = NULL,
             updated_at = ?
         WHERE id = ?`,
        [
          data.payment_status,
          data.payment_source,
          data.paid_at,
          data.paid_amount_ils ?? null,
          data.sumit_doc_id ?? null,
          data.sumit_doc_number ?? null,
          data.sheet_consolidated_by_doc_id ?? null,
          updatedAt,
          performanceId,
        ],
      );
      await q.execute(
        `UPDATE performance_payment_installments
         SET payment_status = 'paid',
             payment_source = ?,
             paid_at = ?,
             sumit_doc_id = COALESCE(?, sumit_doc_id),
             sumit_doc_number = COALESCE(?, sumit_doc_number),
             reminder_snoozed_until = NULL,
             updated_at = ?
         WHERE performance_id = ? AND payment_status = 'unpaid'`,
        [
          data.payment_source,
          data.paid_at,
          data.sumit_doc_id ?? null,
          data.sumit_doc_number ?? null,
          updatedAt,
          performanceId,
        ],
      );
    }
    return this.getPerformance(performanceId, conn);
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
    conn?: PoolConnection,
  ): Promise<Performance> {
    const q = conn ?? this.pool;
    const updatedAt = nowIso(this.tz);
    const [existingRows] = await q.query<PerformanceInstallmentRow[]>(
      "SELECT * FROM performance_payment_installments WHERE id = ? AND performance_id = ?",
      [installmentId, performanceId],
    );
    if (!existingRows[0]) {
      throw new ApiError("התשלום המפוצל לא נמצא", 404);
    }

    if (data.clear_payment_links || data.payment_status !== "paid") {
      await q.execute(
        `UPDATE performance_payment_installments
         SET payment_status = ?,
             payment_source = ?,
             paid_at = ?,
             sumit_doc_id = NULL,
             sumit_doc_number = NULL,
             updated_at = ?
         WHERE id = ? AND performance_id = ?`,
        [data.payment_status, data.payment_source, data.paid_at, updatedAt, installmentId, performanceId],
      );
    } else {
      await q.execute(
        `UPDATE performance_payment_installments
         SET payment_status = ?,
             payment_source = ?,
             paid_at = ?,
             sumit_doc_id = COALESCE(?, sumit_doc_id),
             sumit_doc_number = COALESCE(?, sumit_doc_number),
             reminder_snoozed_until = NULL,
             updated_at = ?
         WHERE id = ? AND performance_id = ?`,
        [
          data.payment_status,
          data.payment_source,
          data.paid_at,
          data.sumit_doc_id ?? null,
          data.sumit_doc_number ?? null,
          updatedAt,
          installmentId,
          performanceId,
        ],
      );
    }

    const [allRows] = await q.query<PerformanceInstallmentRow[]>(
      `SELECT * FROM performance_payment_installments
       WHERE performance_id = ?
       ORDER BY due_date ASC, id ASC`,
      [performanceId],
    );
    const agg = deriveAggregatePaymentFromInstallments(allRows.map(rowToInstallment));
    await q.execute(
      `UPDATE performances
       SET payment_status = ?,
           payment_source = ?,
           paid_at = ?,
           paid_amount_ils = ?,
           sumit_doc_id = ?,
           sumit_doc_number = ?,
           ${agg.payment_status === "paid" ? "payment_reminder_snoozed_until = NULL," : ""}
           updated_at = ?
       WHERE id = ?`,
      [
        agg.payment_status,
        agg.payment_source,
        agg.paid_at,
        agg.paid_amount_ils,
        agg.sumit_doc_id,
        agg.sumit_doc_number,
        updatedAt,
        performanceId,
      ],
    );
    return this.getPerformance(performanceId, conn);
  }

  async clearInstallmentsForSumitDoc(
    performanceId: number,
    docId: number,
    conn?: PoolConnection,
  ): Promise<{ clearedCount: number; performance: Performance }> {
    const q = conn ?? this.pool;
    const updatedAt = nowIso(this.tz);
    const [res] = await q.execute<ResultSetHeader>(
      `UPDATE performance_payment_installments
       SET payment_status = 'unpaid',
           payment_source = 'none',
           paid_at = NULL,
           sumit_doc_id = NULL,
           sumit_doc_number = NULL,
           updated_at = ?
       WHERE performance_id = ? AND sumit_doc_id = ?`,
      [updatedAt, performanceId, docId],
    );
    const clearedCount = Number(res.affectedRows ?? 0);
    if (clearedCount > 0) {
      const [allRows] = await q.query<PerformanceInstallmentRow[]>(
        `SELECT * FROM performance_payment_installments
         WHERE performance_id = ?
         ORDER BY due_date ASC, id ASC`,
        [performanceId],
      );
      const agg = deriveAggregatePaymentFromInstallments(allRows.map(rowToInstallment));
      await q.execute(
        `UPDATE performances
         SET payment_status = ?,
             payment_source = ?,
             paid_at = ?,
             paid_amount_ils = ?,
             sumit_doc_id = ?,
             sumit_doc_number = ?,
             sheet_consolidated_by_doc_id = NULL,
             updated_at = ?
         WHERE id = ?`,
        [
          agg.payment_status,
          agg.payment_source,
          agg.paid_at,
          agg.paid_amount_ils,
          agg.sumit_doc_id,
          agg.sumit_doc_number,
          updatedAt,
          performanceId,
        ],
      );
    }
    return { clearedCount, performance: await this.getPerformance(performanceId, conn) };
  }

  async markPerformancePaymentRequest(
    performanceId: number,
    data: {
      payment_request_doc_id: number | null;
      payment_request_doc_number: number | null;
      payment_request_issued_at: string | null;
    },
    conn?: PoolConnection,
  ): Promise<Performance> {
    const q = conn ?? this.pool;
    const updatedAt = nowIso(this.tz);
    await q.execute(
      `UPDATE performances
       SET payment_request_doc_id = ?,
           payment_request_doc_number = ?,
           payment_request_issued_at = ?,
           updated_at = ?
       WHERE id = ?`,
      [
        data.payment_request_doc_id,
        data.payment_request_doc_number,
        data.payment_request_issued_at,
        updatedAt,
        performanceId,
      ],
    );
    return this.getPerformance(performanceId, conn);
  }

  async recordPerformanceReceiptPayment(
    data: {
      performance_id: number;
      doc_id: number;
      doc_number: number | null;
      amount_ils: number;
      paid_at: string;
      payment_source: PaymentSource;
    },
    conn?: PoolConnection,
  ): Promise<void> {
    const q = conn ?? this.pool;
    const createdAt = nowIso(this.tz);
    await q.execute(
      `INSERT INTO performance_receipt_payments
        (performance_id, doc_id, doc_number, amount_ils, paid_at, payment_source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         doc_number = VALUES(doc_number),
         amount_ils = VALUES(amount_ils),
         paid_at = VALUES(paid_at),
         payment_source = VALUES(payment_source)`,
      [
        data.performance_id,
        data.doc_id,
        data.doc_number,
        data.amount_ils,
        data.paid_at,
        data.payment_source,
        createdAt,
      ],
    );
  }

  async deletePerformanceReceiptPayment(
    performanceId: number,
    docId: number,
    conn?: PoolConnection,
  ): Promise<void> {
    const q = conn ?? this.pool;
    await q.execute(
      "DELETE FROM performance_receipt_payments WHERE performance_id = ? AND doc_id = ?",
      [performanceId, docId],
    );
  }

  async deleteAllPerformanceReceiptPayments(
    performanceId: number,
    conn?: PoolConnection,
  ): Promise<void> {
    const q = conn ?? this.pool;
    await q.execute("DELETE FROM performance_receipt_payments WHERE performance_id = ?", [
      performanceId,
    ]);
  }

  async listPerformanceReceiptPayments(
    performanceId: number,
    conn?: PoolConnection,
  ): Promise<PerformancePaymentEntry[]> {
    const q = conn ?? this.pool;
    const [rows] = await q.query<PerformanceReceiptPaymentRow[]>(
      `SELECT performance_id, doc_id, doc_number, amount_ils, paid_at, payment_source, created_at
       FROM performance_receipt_payments
       WHERE performance_id = ?
       ORDER BY paid_at ASC, doc_id ASC`,
      [performanceId],
    );
    return rows.map(rowToPerformancePaymentEntry);
  }
  async markPerformancePaymentLinkSent(performanceId: number): Promise<Performance> {
    const now = nowIso(this.tz);
    await this.pool.execute(
      "UPDATE performances SET payment_link_sent_at = ?, updated_at = ? WHERE id = ?",
      [now, now, performanceId],
    );
    return this.getPerformance(performanceId);
  }

  async markPerformanceReminderSent(
    performanceId: number,
    phase: "before" | "after",
    installmentId?: number | null,
  ): Promise<Performance> {
    const now = nowIso(this.tz);
    if (installmentId !== undefined && installmentId !== null) {
      const [res] = await this.pool.execute<ResultSetHeader>(
        `UPDATE performance_payment_installments
         SET reminder_after_sent_at = ?, updated_at = ?
         WHERE id = ? AND performance_id = ?`,
        [now, now, installmentId, performanceId],
      );
      if (res.affectedRows === 0) throw new ApiError("התשלום המפוצל לא נמצא", 404);
      return this.getPerformance(performanceId);
    }
    const col =
      phase === "before" ? "payment_reminder_before_sent_at" : "payment_reminder_after_sent_at";
    await this.pool.execute(`UPDATE performances SET ${col} = ?, updated_at = ? WHERE id = ?`, [
      now,
      now,
      performanceId,
    ]);
    return this.getPerformance(performanceId);
  }

  async dismissPerformanceReminder(
    performanceId: number,
    installmentId?: number | null,
  ): Promise<Performance> {
    const now = nowIso(this.tz);
    if (installmentId !== undefined && installmentId !== null) {
      const [res] = await this.pool.execute<ResultSetHeader>(
        `UPDATE performance_payment_installments
         SET reminder_dismissed_at = ?, updated_at = ?
         WHERE id = ? AND performance_id = ?`,
        [now, now, installmentId, performanceId],
      );
      if (res.affectedRows === 0) throw new ApiError("התשלום המפוצל לא נמצא", 404);
      return this.getPerformance(performanceId);
    }
    await this.pool.execute(
      "UPDATE performances SET payment_reminder_dismissed_at = ?, updated_at = ? WHERE id = ?",
      [now, now, performanceId],
    );
    return this.getPerformance(performanceId);
  }

  async snoozePerformanceReminder(
    performanceId: number,
    untilIso: string | null,
    installmentId?: number | null,
  ): Promise<Performance> {
    const now = nowIso(this.tz);
    if (installmentId !== undefined && installmentId !== null) {
      const [res] = await this.pool.execute<ResultSetHeader>(
        `UPDATE performance_payment_installments
         SET reminder_snoozed_until = ?, updated_at = ?
         WHERE id = ? AND performance_id = ?`,
        [untilIso, now, installmentId, performanceId],
      );
      if (res.affectedRows === 0) throw new ApiError("התשלום המפוצל לא נמצא", 404);
      return this.getPerformance(performanceId);
    }
    await this.pool.execute(
      "UPDATE performances SET payment_reminder_snoozed_until = ?, updated_at = ? WHERE id = ?",
      [untilIso, now, performanceId],
    );
    return this.getPerformance(performanceId);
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
    conn?: PoolConnection,
  ): Promise<void> {
    const q = conn ?? this.pool;
    await q.execute(
      `UPDATE performances
       SET sheet_synced_at = ?,
           sheet_row_tab = ?,
           sheet_row_customer = ?,
           sheet_row_date = ?,
           sheet_row_title = ?,
           sheet_consolidated_by_doc_id = COALESCE(?, sheet_consolidated_by_doc_id)
       WHERE id = ?`,
      [
        sync.sheet_synced_at,
        sync.sheet_row_tab ?? null,
        sync.sheet_row_customer,
        sync.sheet_row_date,
        sync.sheet_row_title,
        sync.sheet_consolidated_by_doc_id ?? null,
        performanceId,
      ],
    );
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
    conn?: PoolConnection,
  ): Promise<void> {
    const q = conn ?? this.pool;
    await q.execute(
      `UPDATE performance_payment_installments
       SET sheet_synced_at = ?,
           sheet_row_tab = ?,
           sheet_row_customer = ?,
           sheet_row_date = ?,
           sheet_row_title = ?
       WHERE id = ?`,
      [
        sync.sheet_synced_at,
        sync.sheet_row_tab ?? null,
        sync.sheet_row_customer,
        sync.sheet_row_date,
        sync.sheet_row_title,
        installmentId,
      ],
    );
  }

  /**
   * Lists non-canceled events eligible to have their initial "טרם" row(s) added to the Income Sheet:
   * performances & ad-hoc lessons immediately, and repeating series lessons within the rolling window (7 days).
   */
  async listEventsDueForSheetSync(rollingWindowEndIso: string): Promise<Performance[]> {
    const [rows] = await this.pool.query<PerformanceRow[]>(
      `SELECT p.*,
              l.full_name AS customer_name,
              l.organization AS customer_organization,
              l.phone AS customer_phone,
              l.payer_name AS customer_payer_name,
              l.payer_phone AS customer_payer_phone,
              l.payer_email AS customer_payer_email
       FROM performances p
       INNER JOIN leads l ON l.id = p.lead_id
       WHERE p.status != 'canceled'
         AND p.payment_status IN ('unpaid', 'partially_paid')
         AND p.sheet_consolidated_by_doc_id IS NULL
         AND (p.series_id IS NULL OR p.event_date <= ?)
         AND (
           p.sheet_synced_at IS NULL
           OR (
             p.payment_terms = 'installments'
             AND EXISTS (
               SELECT 1 FROM performance_payment_installments pi
               WHERE pi.performance_id = p.id
                 AND pi.payment_status = 'unpaid'
                 AND pi.sheet_synced_at IS NULL
             )
           )
         )
       ORDER BY p.event_date ASC, p.id ASC`,
      [rollingWindowEndIso],
    );
    return this.hydratePerformances(rows.map(rowToPerformance));
  }

  async updatePerformanceGoogleSync(
    performanceId: number,
    sync: {
      google_event_id: string | null;
      google_synced_at: string | null;
    },
    conn?: PoolConnection,
  ): Promise<void> {
    const q = conn ?? this.pool;
    await q.execute(
      `UPDATE performances
       SET google_event_id = ?,
           google_synced_at = ?
       WHERE id = ?`,
      [sync.google_event_id, sync.google_synced_at, performanceId],
    );
  }

  async markCustomerPerformancesCalendarStale(
    customerId: number,
    conn?: PoolConnection,
  ): Promise<number> {
    const q = conn ?? this.pool;
    const [res] = await q.execute<ResultSetHeader>(
      `UPDATE performances
       SET google_synced_at = NULL
       WHERE lead_id = ?
         AND status != 'canceled'
         AND google_event_id IS NOT NULL`,
      [customerId],
    );
    return res.affectedRows;
  }

  async markProductPerformancesCalendarStale(
    productKey: string,
    conn?: PoolConnection,
  ): Promise<number> {
    const q = conn ?? this.pool;
    const [res] = await q.execute<ResultSetHeader>(
      `UPDATE performances
       SET google_synced_at = NULL
       WHERE product_key = ?
         AND status != 'canceled'
         AND google_event_id IS NOT NULL`,
      [productKey],
    );
    return res.affectedRows;
  }

  /**
   * Lists performances & vocal lessons that need to be synced to Google Calendar:
   * - non-canceled events never synced, marked stale, or updated after their last sync
   * - canceled events that still carry a google_event_id needing deletion
   */
  async listEventsDueForGoogleCalendarSync(): Promise<Performance[]> {
    const [rows] = await this.pool.query<PerformanceRow[]>(
      `SELECT p.*,
              l.full_name AS customer_name,
              l.organization AS customer_organization,
              l.phone AS customer_phone,
              l.payer_name AS customer_payer_name
       FROM performances p
       INNER JOIN leads l ON l.id = p.lead_id
       WHERE (
               p.status != 'canceled'
               AND (
                 p.google_event_id IS NULL
                 OR p.google_synced_at IS NULL
                 OR (p.updated_at IS NOT NULL AND p.updated_at > p.google_synced_at)
               )
             )
          OR (p.status = 'canceled' AND p.google_event_id IS NOT NULL)
       ORDER BY p.event_date ASC, p.id ASC`,
    );
    return rows.map(rowToPerformance);
  }

  async findPerformanceByGoogleEventId(
    googleEventId: string,
    conn?: PoolConnection,
  ): Promise<Performance | null> {
    const cleanId = googleEventId.trim();
    if (!cleanId) return null;
    const q = conn ?? this.pool;
    const [rows] = await q.query<PerformanceRow[]>(
      `SELECT p.*,
              l.full_name AS customer_name,
              l.organization AS customer_organization,
              l.phone AS customer_phone,
              l.payer_name AS customer_payer_name,
              l.payer_phone AS customer_payer_phone,
              l.payer_email AS customer_payer_email
       FROM performances p
       INNER JOIN leads l ON l.id = p.lead_id
       WHERE p.google_event_id = ?
       LIMIT 1`,
      [cleanId],
    );
    const row = rows[0];
    return row ? rowToPerformance(row) : null;
  }

  async resetPerformanceBeforePaymentReminder(
    performanceId: number,
    conn?: PoolConnection,
  ): Promise<void> {
    const q = conn ?? this.pool;
    await q.execute(
      `UPDATE performances
       SET payment_reminder_before_sent_at = NULL,
           payment_reminder_dismissed_at = NULL,
           payment_reminder_snoozed_until = NULL
       WHERE id = ?`,
      [performanceId],
    );
  }

  async getGoogleCalendarSyncToken(calendarId: string): Promise<string | null> {
    const cleanId = calendarId.trim();
    if (!cleanId) return null;
    const [rows] = await this.pool.query<Array<RowDataPacket & { sync_token: string | null }>>(
      "SELECT sync_token FROM google_calendar_sync_state WHERE calendar_id = ?",
      [cleanId],
    );
    const token = rows[0]?.sync_token;
    return token && token.trim() ? token.trim() : null;
  }

  async saveGoogleCalendarSyncToken(calendarId: string, syncToken: string | null): Promise<void> {
    const cleanId = calendarId.trim();
    if (!cleanId) return;
    const updatedAt = nowIso(this.tz);
    await this.pool.execute(
      `INSERT INTO google_calendar_sync_state (calendar_id, sync_token, updated_at)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE sync_token = VALUES(sync_token), updated_at = VALUES(updated_at)`,
      [cleanId, syncToken, updatedAt],
    );
  }

  async getGoogleCalendarWatchChannel(calendarId: string): Promise<GoogleCalendarWatchChannel | null> {
    const cleanId = calendarId.trim();
    if (!cleanId) return null;
    const [rows] = await this.pool.query<
      Array<
        RowDataPacket & {
          watch_channel_id: string | null;
          watch_resource_id: string | null;
          watch_token: string | null;
          watch_webhook_url: string | null;
          watch_expiration_ms: number | string | null;
        }
      >
    >(
      `SELECT watch_channel_id, watch_resource_id, watch_token, watch_webhook_url, watch_expiration_ms
       FROM google_calendar_sync_state
       WHERE calendar_id = ?`,
      [cleanId],
    );
    const row = rows[0];
    if (
      !row ||
      !row.watch_channel_id ||
      !row.watch_resource_id ||
      !row.watch_token ||
      !row.watch_webhook_url ||
      row.watch_expiration_ms === null ||
      row.watch_expiration_ms === undefined
    ) {
      return null;
    }
    const expirationMs = Number(row.watch_expiration_ms);
    if (!Number.isFinite(expirationMs) || expirationMs <= 0) {
      return null;
    }
    return {
      channelId: row.watch_channel_id,
      resourceId: row.watch_resource_id,
      token: row.watch_token,
      webhookUrl: row.watch_webhook_url,
      expirationMs,
    };
  }

  async saveGoogleCalendarWatchChannel(
    calendarId: string,
    channel: GoogleCalendarWatchChannel | null,
  ): Promise<void> {
    const cleanId = calendarId.trim();
    if (!cleanId) return;
    const updatedAt = nowIso(this.tz);
    await this.pool.execute(
      `INSERT INTO google_calendar_sync_state
         (calendar_id, sync_token, watch_channel_id, watch_resource_id, watch_token, watch_webhook_url, watch_expiration_ms, updated_at)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         watch_channel_id = VALUES(watch_channel_id),
         watch_resource_id = VALUES(watch_resource_id),
         watch_token = VALUES(watch_token),
         watch_webhook_url = VALUES(watch_webhook_url),
         watch_expiration_ms = VALUES(watch_expiration_ms),
         updated_at = VALUES(updated_at)`,
      [
        cleanId,
        channel?.channelId ?? null,
        channel?.resourceId ?? null,
        channel?.token ?? null,
        channel?.webhookUrl ?? null,
        channel ? Math.floor(channel.expirationMs) : null,
        updatedAt,
      ],
    );
  }

  // ----------------------------------------------- calendar lesson imports
  async getCalendarLessonImport(
    id: number,
    conn?: PoolConnection,
  ): Promise<CalendarLessonImportRecord | null> {
    const q = conn ?? this.pool;
    const [rows] = await q.query<CalendarLessonImportRow[]>(
      "SELECT * FROM calendar_lesson_imports WHERE id = ?",
      [id],
    );
    const row = rows[0];
    return row ? rowToCalendarLessonImport(row) : null;
  }

  async getCalendarLessonImportByGoogleEventId(
    calendarId: string,
    googleEventId: string,
    conn?: PoolConnection,
  ): Promise<CalendarLessonImportRecord | null> {
    const q = conn ?? this.pool;
    const [rows] = await q.query<CalendarLessonImportRow[]>(
      "SELECT * FROM calendar_lesson_imports WHERE calendar_id = ? AND google_event_id = ? LIMIT 1",
      [calendarId.trim(), googleEventId.trim()],
    );
    const row = rows[0];
    return row ? rowToCalendarLessonImport(row) : null;
  }

  async listCalendarLessonImports(
    status?: CalendarLessonImportStatus,
  ): Promise<CalendarLessonImportRecord[]> {
    const whereSql = status ? "WHERE status = ?" : "";
    const params = status ? [status] : [];
    const [rows] = await this.pool.query<CalendarLessonImportRow[]>(
      `SELECT * FROM calendar_lesson_imports ${whereSql} ORDER BY id DESC LIMIT 200`,
      params,
    );
    return rows.map(rowToCalendarLessonImport);
  }

  async listPendingCalendarLessonImports(): Promise<CalendarLessonImportRecord[]> {
    const [rows] = await this.pool.query<CalendarLessonImportRow[]>(
      `SELECT * FROM calendar_lesson_imports
       WHERE status = 'pending_review'
       ORDER BY COALESCE(event_date, '9999-99-99') ASC, id DESC
       LIMIT 200`,
    );
    return rows.map(rowToCalendarLessonImport);
  }

  async upsertCalendarLessonImport(
    data: CalendarLessonImportUpsertData,
    conn?: PoolConnection,
  ): Promise<CalendarLessonImportRecord> {
    const q = conn ?? this.pool;
    const nowStamp = nowIso(this.tz);
    await q.execute(
      `INSERT INTO calendar_lesson_imports
        (google_event_id, calendar_id, remote_updated_at, event_summary, event_description,
         event_location, event_date, event_time, duration_minutes, is_recurring, recurrence_rule,
         status, extracted_json, missing_fields_json, error_message, created_performance_id,
         matched_customer_id, notification_id, created_at, updated_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         remote_updated_at = VALUES(remote_updated_at),
         event_summary = VALUES(event_summary),
         event_description = VALUES(event_description),
         event_location = VALUES(event_location),
         event_date = VALUES(event_date),
         event_time = VALUES(event_time),
         duration_minutes = VALUES(duration_minutes),
         is_recurring = VALUES(is_recurring),
         recurrence_rule = VALUES(recurrence_rule),
         status = VALUES(status),
         extracted_json = VALUES(extracted_json),
         missing_fields_json = VALUES(missing_fields_json),
         error_message = VALUES(error_message),
         created_performance_id = VALUES(created_performance_id),
         matched_customer_id = VALUES(matched_customer_id),
         notification_id = COALESCE(VALUES(notification_id), notification_id),
         updated_at = VALUES(updated_at),
         resolved_at = VALUES(resolved_at)`,
      [
        data.google_event_id.trim(),
        data.calendar_id.trim(),
        data.remote_updated_at,
        data.event_summary.slice(0, 500),
        data.event_description.slice(0, 5000),
        data.event_location.slice(0, 255),
        data.event_date,
        data.event_time,
        data.duration_minutes,
        data.is_recurring ? 1 : 0,
        data.recurrence_rule ? data.recurrence_rule.slice(0, 255) : null,
        data.status,
        data.extracted ? JSON.stringify(data.extracted) : null,
        JSON.stringify(data.missing_fields),
        data.error_message.slice(0, 2000),
        data.created_performance_id,
        data.matched_customer_id,
        data.notification_id,
        nowStamp,
        nowStamp,
        data.resolved_at,
      ],
    );
    const saved = await this.getCalendarLessonImportByGoogleEventId(
      data.calendar_id,
      data.google_event_id,
      conn,
    );
    if (!saved) throw new ApiError("שמירת רשומת הייבוא מהיומן נכשלה", 500);
    return saved;
  }

  async updateCalendarLessonImportResolution(
    id: number,
    data: {
      status: CalendarLessonImportStatus;
      extracted?: CalendarLessonExtraction | null;
      missing_fields?: CalendarLessonMissingField[];
      error_message?: string;
      created_performance_id?: number | null;
      matched_customer_id?: number | null;
      notification_id?: number | null;
      resolved_at?: string | null;
    },
    conn?: PoolConnection,
  ): Promise<CalendarLessonImportRecord> {
    const q = conn ?? this.pool;
    const nowStamp = nowIso(this.tz);
    const resolvedAt =
      data.resolved_at !== undefined
        ? data.resolved_at
        : data.status === "pending_review"
          ? null
          : nowStamp;
    const sets: string[] = ["status = ?", "updated_at = ?", "resolved_at = ?"];
    const params: Array<string | number | null> = [data.status, nowStamp, resolvedAt];
    if (data.extracted !== undefined) {
      sets.push("extracted_json = ?");
      params.push(data.extracted ? JSON.stringify(data.extracted) : null);
    }
    if (data.missing_fields !== undefined) {
      sets.push("missing_fields_json = ?");
      params.push(JSON.stringify(data.missing_fields));
    }
    if (data.error_message !== undefined) {
      sets.push("error_message = ?");
      params.push(data.error_message.slice(0, 2000));
    }
    if (data.created_performance_id !== undefined) {
      sets.push("created_performance_id = ?");
      params.push(data.created_performance_id);
    }
    if (data.matched_customer_id !== undefined) {
      sets.push("matched_customer_id = ?");
      params.push(data.matched_customer_id);
    }
    if (data.notification_id !== undefined) {
      sets.push("notification_id = ?");
      params.push(data.notification_id);
    }
    params.push(id);
    await q.execute(`UPDATE calendar_lesson_imports SET ${sets.join(", ")} WHERE id = ?`, params);
    const updated = await this.getCalendarLessonImport(id, conn);
    if (!updated) throw new ApiError("אירוע היומן הממתין לא נמצא", 404);
    return updated;
  }

  // --------------------------------------------------------- sumit receipts
  async getSumitReceipt(docId: number, conn?: PoolConnection): Promise<SumitReceiptRecord | null> {
    const q = conn ?? this.pool;
    const [rows] = await q.query<SumitReceiptRow[]>(
      "SELECT * FROM sumit_receipts WHERE doc_id = ?",
      [docId],
    );
    const row = rows[0];
    return row ? rowToSumitReceipt(row) : null;
  }

  async getSumitReceiptForUpdate(
    docId: number,
    conn: PoolConnection,
  ): Promise<SumitReceiptRecord | null> {
    const [rows] = await conn.query<SumitReceiptRow[]>(
      "SELECT * FROM sumit_receipts WHERE doc_id = ? FOR UPDATE",
      [docId],
    );
    const row = rows[0];
    return row ? rowToSumitReceipt(row) : null;
  }

  async listSumitReceipts(status?: SumitReceiptStatus): Promise<SumitReceiptRecord[]> {
    const whereSql = status ? "WHERE status = ?" : "";
    const params = status ? [status] : [];
    const [rows] = await this.pool.query<SumitReceiptRow[]>(
      `SELECT * FROM sumit_receipts ${whereSql} ORDER BY doc_date DESC, doc_id DESC LIMIT 200`,
      params,
    );
    return rows.map(rowToSumitReceipt);
  }

  async listPendingSumitReceipts(): Promise<SumitReceiptRecord[]> {
    const [rows] = await this.pool.query<SumitReceiptRow[]>(
      `SELECT * FROM sumit_receipts
       WHERE status IN ('pending_review', 'refund_notice')
       ORDER BY doc_date DESC, doc_id DESC
       LIMIT 200`,
    );
    return rows.map(rowToSumitReceipt);
  }

  async getMaxSumitDocId(): Promise<number> {
    const [rows] = await this.pool.query<Array<RowDataPacket & { max_id: number | null }>>(
      "SELECT MAX(doc_id) AS max_id FROM sumit_receipts WHERE source = 'sumit' AND doc_id < ?",
      [MANUAL_RECEIPT_DOC_ID_BASE],
    );
    return Number(rows[0]?.max_id ?? 0);
  }

  async listPerformancesBySumitDocId(
    docId: number,
    conn?: PoolConnection,
    opts?: { forUpdate?: boolean },
  ): Promise<Performance[]> {
    const q = conn ?? this.pool;
    if (opts?.forUpdate && conn) {
      await conn.query(
        `SELECT id FROM performances
         WHERE sumit_doc_id = ?
            OR id IN (SELECT performance_id FROM performance_payment_installments WHERE sumit_doc_id = ?)
            OR id IN (SELECT performance_id FROM performance_receipt_payments WHERE doc_id = ?)
         FOR UPDATE`,
        [docId, docId, docId],
      );
    }
    const [rows] = await q.query<PerformanceRow[]>(
      `SELECT p.*,
              l.full_name AS customer_name,
              l.organization AS customer_organization,
              l.phone AS customer_phone,
              l.payer_name AS customer_payer_name,
              l.payer_phone AS customer_payer_phone,
              l.payer_email AS customer_payer_email
       FROM performances p
       INNER JOIN leads l ON l.id = p.lead_id
       WHERE p.sumit_doc_id = ?
          OR EXISTS (
            SELECT 1 FROM performance_payment_installments pi
            WHERE pi.performance_id = p.id AND pi.sumit_doc_id = ?
          )
          OR EXISTS (
            SELECT 1 FROM performance_receipt_payments prp
            WHERE prp.performance_id = p.id AND prp.doc_id = ?
          )
       ORDER BY p.event_date ASC, p.id ASC`,
      [docId, docId, docId],
    );
    return this.hydratePerformances(rows.map(rowToPerformance), conn);
  }

  async listPerformancesByPaymentRequestDocId(
    docId: number,
    conn?: PoolConnection,
    opts?: { forUpdate?: boolean },
  ): Promise<Performance[]> {
    const q = conn ?? this.pool;
    if (opts?.forUpdate && conn) {
      await conn.query(
        "SELECT id FROM performances WHERE payment_request_doc_id = ? FOR UPDATE",
        [docId],
      );
    }
    const [rows] = await q.query<PerformanceRow[]>(
      `SELECT p.*,
              l.full_name AS customer_name,
              l.organization AS customer_organization,
              l.phone AS customer_phone,
              l.payer_name AS customer_payer_name,
              l.payer_phone AS customer_payer_phone,
              l.payer_email AS customer_payer_email
       FROM performances p
       INNER JOIN leads l ON l.id = p.lead_id
       WHERE p.payment_request_doc_id = ?
       ORDER BY p.event_date ASC, p.id ASC`,
      [docId],
    );
    return rows.map(rowToPerformance);
  }

  async setCustomerSumitId(
    customerId: number,
    sumitCustomerId: number | null,
    conn?: PoolConnection,
  ): Promise<void> {
    const q = conn ?? this.pool;
    await q.execute("UPDATE leads SET sumit_customer_id = ? WHERE id = ?", [
      sumitCustomerId,
      customerId,
    ]);
  }

  async insertSumitReceipt(data: SumitReceiptInsertData, conn?: PoolConnection): Promise<SumitReceiptRecord> {
    const q = conn ?? this.pool;
    const createdAt = nowIso(this.tz);
    const source: ReceiptSource = data.source === "manual" ? "manual" : "sumit";
    const paymentMethod: ManualPaymentMethod | null = data.payment_method ?? null;
    await q.execute(
      `INSERT INTO sumit_receipts
        (doc_id, doc_number, doc_date, payment_date, customer_name, customer_phone, customer_email, description,
         total_agorot, doc_type, is_credit, items_json, source, payment_method, status, matched_customer_id,
         matched_performance_ids_json, ai_suggestion_json, resolution_note, resolution_action,
         bundle_lesson_count, sheet_synced_at, sheet_row_tab, sheet_row_customer, sheet_row_date,
         sheet_row_title, document_download_url, document_payment_url, created_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        data.doc_id,
        data.doc_number,
        data.doc_date,
        data.payment_date ?? null,
        data.customer_name,
        data.customer_phone,
        data.customer_email,
        data.description,
        data.total_agorot,
        data.doc_type,
        data.is_credit ? 1 : 0,
        JSON.stringify(data.items),
        source,
        paymentMethod,
        data.status,
        data.matched_customer_id,
        JSON.stringify(data.matched_performance_ids),
        data.ai_suggestion ? JSON.stringify(data.ai_suggestion) : null,
        data.resolution_note,
        data.resolution_action ?? null,
        data.bundle_lesson_count ?? null,
        data.sheet_synced_at,
        data.sheet_row_tab ?? null,
        data.sheet_row_customer ?? null,
        data.sheet_row_date ?? null,
        data.sheet_row_title ?? null,
        data.document_download_url ?? null,
        data.document_payment_url ?? null,
        createdAt,
        data.resolved_at,
      ],
    );
    const inserted = await this.getSumitReceipt(data.doc_id, conn);
    if (!inserted) throw new ApiError("שמירת הקבלה נכשלה", 500);
    return inserted;
  }

  async insertManualReceipt(
    data: Omit<SumitReceiptInsertData, "doc_id" | "source">,
    conn?: PoolConnection,
  ): Promise<SumitReceiptRecord> {
    const run = async (c: PoolConnection): Promise<SumitReceiptRecord> => {
      const [rows] = await c.query<Array<RowDataPacket & { max_id: number | null }>>(
        "SELECT MAX(doc_id) AS max_id FROM sumit_receipts WHERE doc_id >= ? FOR UPDATE",
        [MANUAL_RECEIPT_DOC_ID_BASE],
      );
      const maxId = Number(rows[0]?.max_id ?? MANUAL_RECEIPT_DOC_ID_BASE);
      const nextDocId = Math.max(MANUAL_RECEIPT_DOC_ID_BASE, maxId) + 1;
      return this.insertSumitReceipt(
        {
          ...data,
          doc_id: nextDocId,
          source: "manual",
        },
        c,
      );
    };
    return conn ? run(conn) : this.withTransaction(run);
  }

  async deleteManualReceipt(docId: number, conn?: PoolConnection): Promise<boolean> {
    const q = conn ?? this.pool;
    const [res] = await q.execute<ResultSetHeader>(
      "DELETE FROM sumit_receipts WHERE doc_id = ? AND source = 'manual'",
      [docId],
    );
    return res.affectedRows > 0;
  }

  async updateSumitReceiptResolution(
    docId: number,
    data: {
      status: SumitReceiptStatus;
      matched_customer_id?: number | null;
      matched_performance_ids?: number[];
      resolution_note?: string;
      resolution_action?: ReceiptResolutionAction | null;
      bundle_lesson_count?: number | null;
      sheet_synced_at?: string | null;
      sheet_row_tab?: string | null;
      sheet_row_customer?: string | null;
      sheet_row_date?: string | null;
      sheet_row_title?: string | null;
    },
    conn?: PoolConnection,
  ): Promise<SumitReceiptRecord> {
    const q = conn ?? this.pool;
    const resolvedAt = nowIso(this.tz);
    await q.execute(
      `UPDATE sumit_receipts
       SET status = ?,
           matched_customer_id = ?,
           matched_performance_ids_json = ?,
           resolution_note = ?,
           resolution_action = ?,
           bundle_lesson_count = ?,
           sheet_synced_at = COALESCE(?, sheet_synced_at),
           sheet_row_tab = ?,
           sheet_row_customer = ?,
           sheet_row_date = ?,
           sheet_row_title = ?,
           resolved_at = ?
       WHERE doc_id = ?`,
      [
        data.status,
        data.matched_customer_id ?? null,
        JSON.stringify(data.matched_performance_ids ?? []),
        data.resolution_note ?? "",
        data.resolution_action ?? null,
        data.bundle_lesson_count ?? null,
        data.sheet_synced_at ?? null,
        data.sheet_row_tab ?? null,
        data.sheet_row_customer ?? null,
        data.sheet_row_date ?? null,
        data.sheet_row_title ?? null,
        resolvedAt,
        docId,
      ],
    );
    const updated = await this.getSumitReceipt(docId, conn);
    if (!updated) throw new ApiError("הקבלה לא נמצאה", 404);
    return updated;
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
    conn?: PoolConnection,
  ): Promise<SumitReceiptRecord | null> {
    const q = conn ?? this.pool;
    const updates: string[] = [];
    const values: Array<string | number | null> = [];
    if (data.sheet_synced_at !== undefined) {
      updates.push("sheet_synced_at = ?");
      values.push(data.sheet_synced_at);
    }
    if (data.resolution_note !== undefined) {
      updates.push("resolution_note = ?");
      values.push(data.resolution_note);
    }
    if (data.sheet_row_tab !== undefined) {
      updates.push("sheet_row_tab = ?");
      values.push(data.sheet_row_tab);
    }
    if (data.sheet_row_customer !== undefined) {
      updates.push("sheet_row_customer = ?");
      values.push(data.sheet_row_customer);
    }
    if (data.sheet_row_date !== undefined) {
      updates.push("sheet_row_date = ?");
      values.push(data.sheet_row_date);
    }
    if (data.sheet_row_title !== undefined) {
      updates.push("sheet_row_title = ?");
      values.push(data.sheet_row_title);
    }
    if (updates.length === 0) return this.getSumitReceipt(docId, conn);
    values.push(docId);
    await q.execute(`UPDATE sumit_receipts SET ${updates.join(", ")} WHERE doc_id = ?`, values);
    return this.getSumitReceipt(docId, conn);
  }

  async resetSumitReceiptToPending(
    docId: number,
    data: {
      status: "pending_review" | "refund_notice";
      resolution_note: string;
    },
    conn?: PoolConnection,
  ): Promise<SumitReceiptRecord> {
    const q = conn ?? this.pool;
    await q.execute(
      `UPDATE sumit_receipts
       SET status = ?,
           matched_customer_id = NULL,
           matched_performance_ids_json = '[]',
           resolution_note = ?,
           resolution_action = NULL,
           bundle_lesson_count = NULL,
           sheet_synced_at = NULL,
           sheet_row_tab = NULL,
           sheet_row_customer = NULL,
           sheet_row_date = NULL,
           sheet_row_title = NULL,
           resolved_at = NULL
       WHERE doc_id = ?`,
      [data.status, data.resolution_note, docId],
    );
    const updated = await this.getSumitReceipt(docId, conn);
    if (!updated) throw new ApiError("הקבלה לא נמצאה", 404);
    return updated;
  }

  // -------------------------------------------------------------- activities
  async listActivities(customerId: number): Promise<CustomerActivity[]> {
    const [rows] = await this.pool.query<ActivityRow[]>(
      "SELECT * FROM customer_activities WHERE lead_id = ? ORDER BY created_at DESC, id DESC",
      [customerId],
    );
    return rows.map(rowToActivity);
  }

  async getActivity(
    customerId: number,
    activityId: number,
    conn?: PoolConnection,
  ): Promise<CustomerActivity> {
    const q = conn ?? this.pool;
    const [rows] = await q.query<ActivityRow[]>(
      "SELECT * FROM customer_activities WHERE id = ? AND lead_id = ?",
      [activityId, customerId],
    );
    const row = rows[0];
    if (!row) throw new ApiError("הפעילות לא נמצאה", 404);
    return rowToActivity(row);
  }

  async createActivity(
    customerId: number,
    data: ActivityCreateData,
  ): Promise<{ activity: CustomerActivity; customer: Customer }> {
    const kind: ManualActivityKind = data.kind ?? "note";
    const amountIls = kind === "quote" && data.amount_ils !== undefined ? data.amount_ils : null;

    return this.withTransaction(async (conn) => {
      const previous = await this.getCustomer(customerId, conn);
      const activity = await this.insertActivityRow(
        customerId,
        kind,
        data.content,
        amountIls,
        {},
        conn,
      );

      if (data.next_contact_date !== undefined) {
        const nextDate = data.next_contact_date === "" ? null : data.next_contact_date;
        if (nextDate !== previous.next_contact_date) {
          await conn.execute("UPDATE leads SET next_contact_date = ? WHERE id = ?", [nextDate, customerId]);
          await this.logNextContactChangeIfChanged(
            customerId,
            previous.next_contact_date,
            nextDate,
            conn,
          );
        }
      }

      return { activity, customer: await this.getCustomer(customerId, conn) };
    });
  }

  async updateActivity(
    customerId: number,
    activityId: number,
    data: ActivityUpdateData,
  ): Promise<CustomerActivity> {
    return this.withTransaction(async (conn) => {
      const existing = await this.getActivity(customerId, activityId, conn);
      if (!isManualActivityKind(existing.kind)) {
        throw new ApiError("לא ניתן לערוך רישום מערכת אוטומטי", 400);
      }

      const nextKind = data.kind ?? existing.kind;
      const nextContent = data.content ?? existing.content;
      const nextAmount =
        nextKind !== "quote"
          ? null
          : data.amount_ils !== undefined
            ? data.amount_ils
            : existing.amount_ils;
      const updatedAt = nowIso(this.tz);

      await conn.execute(
        `UPDATE customer_activities
         SET kind = ?, content = ?, amount_ils = ?, updated_at = ?
         WHERE id = ? AND lead_id = ?`,
        [nextKind, nextContent, nextAmount, updatedAt, activityId, customerId],
      );
      return this.getActivity(customerId, activityId, conn);
    });
  }

  async deleteActivity(customerId: number, activityId: number): Promise<void> {
    await this.withTransaction(async (conn) => {
      const existing = await this.getActivity(customerId, activityId, conn);
      if (!isManualActivityKind(existing.kind)) {
        throw new ApiError("לא ניתן למחוק רישום מערכת אוטומטי", 400);
      }
      await conn.execute("DELETE FROM customer_activities WHERE id = ? AND lead_id = ?", [
        activityId,
        customerId,
      ]);
    });
  }

  async logMessage(
    customerId: number,
    channel: MessageChannel,
    subject: string,
    body: string,
    mode: MessageMode,
    error = "",
    conn?: PoolConnection,
  ): Promise<void> {
    const q = conn ?? this.pool;
    await q.execute(
      "INSERT INTO message_log (lead_id, channel, subject, body, mode, error, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [customerId, channel, subject, body, mode, error, nowIso(this.tz)],
    );
  }

  async getMessageLog(customerId: number): Promise<MessageLogEntry[]> {
    const [rows] = await this.pool.query<MessageLogRow[]>(
      "SELECT * FROM message_log WHERE lead_id = ? ORDER BY id DESC",
      [customerId],
    );
    return rows.map(rowToMessageLog);
  }

  async notify(
    customerId: number | null,
    kind: NotificationKind,
    text: string,
    conn?: PoolConnection,
  ): Promise<void> {
    await this.notifyWithId(customerId, kind, text, conn);
  }

  async notifyWithId(
    customerId: number | null,
    kind: NotificationKind,
    text: string,
    conn?: PoolConnection,
  ): Promise<number> {
    const q = conn ?? this.pool;
    const [res] = await q.execute<ResultSetHeader>(
      "INSERT INTO notifications (lead_id, kind, text, created_at, is_read) VALUES (?, ?, ?, ?, 0)",
      [customerId, kind, text, nowIso(this.tz)],
    );
    return Number(res.insertId);
  }

  /** Inserts an unread notification only if an identical unread alert does not already exist. */
  async notifyOnceIfUnread(
    customerId: number | null,
    kind: NotificationKind,
    text: string,
    conn?: PoolConnection,
  ): Promise<void> {
    const q = conn ?? this.pool;
    const [existing] = await q.query<Array<RowDataPacket & { id: number }>>(
      "SELECT id FROM notifications WHERE is_read = 0 AND kind = ? AND text = ? LIMIT 1",
      [kind, text],
    );
    if (existing.length > 0) return;
    await this.notify(customerId, kind, text, conn);
  }

  async markNotificationRead(id?: number): Promise<void> {
    if (id !== undefined) {
      await this.pool.execute("UPDATE notifications SET is_read = 1 WHERE id = ?", [id]);
    } else {
      await this.pool.execute("UPDATE notifications SET is_read = 1");
    }
  }

  async listDueFollowups(): Promise<Customer[]> {
    const [rows] = await this.pool.query<CustomerRow[]>(
      `SELECT * FROM leads
       WHERE followup_sent_at IS NULL
         AND followup_due_at IS NOT NULL
         AND followup_due_at <= ?`,
      [nowIso(this.tz)],
    );
    return rows.map(rowToCustomer);
  }

  async markFollowupComplete(customerId: number, conn?: PoolConnection): Promise<void> {
    const q = conn ?? this.pool;
    await q.execute("UPDATE leads SET followup_sent_at = ? WHERE id = ?", [nowIso(this.tz), customerId]);
  }

  async postponeFollowup(customerId: number, dueIso: string, conn?: PoolConnection): Promise<void> {
    const q = conn ?? this.pool;
    await q.execute("UPDATE leads SET followup_due_at = ? WHERE id = ?", [dueIso, customerId]);
  }

  // ------------------------------------------------------------------ import
  async commitImport(
    analyses: ingest.TableAnalysis[],
    source: string,
    cfg: RuntimeConfig,
  ): Promise<ImportCommitResponse> {
    const stamp = todayStamp(this.tz);
    const cards: ImportCard[] = [];
    const skipped: ImportSkippedRow[] = [];
    for (const analysis of analyses) {
      const [c, s] = ingest.buildCards(analysis);
      cards.push(...c);
      for (const item of s) {
        skipped.push({ ...item, table: analysis.name });
      }
    }

    const result: ImportCommitResponse = {
      created: 0,
      updated: 0,
      unchanged: 0,
      needs_review: 0,
      skipped,
      warnings: cards.filter((c) => c.warnings.length > 0).length,
      by_product: {},
    };

    const importStatus = defaultStatusKey(cfg);

    return this.withTransaction(async (conn) => {
      const byPhone = new Map<string, number>();
      const byEmail = new Map<string, number>();
      const byName = new Map<string, number>();

      const index = (customer: Pick<Customer, "id" | "phone" | "email" | "full_name" | "organization">): void => {
        const pk = ingest.phoneKey(customer.phone);
        if (pk && !byPhone.has(pk)) byPhone.set(pk, customer.id);
        const ek = ingest.emailKey(customer.email);
        if (ek && !byEmail.has(ek)) byEmail.set(ek, customer.id);
        const nk = ingest.nameOrgKey(customer.full_name, customer.organization);
        if (!byName.has(nk)) byName.set(nk, customer.id);
      };

      const [existingRows] = await conn.query<CustomerRow[]>("SELECT * FROM leads");
      for (const row of existingRows) {
        index(rowToCustomer(row));
      }

      for (const card of cards) {
        let foundId = card.phone ? byPhone.get(ingest.phoneKey(card.phone)) : undefined;
        if (!foundId && card.email) {
          foundId = byEmail.get(ingest.emailKey(card.email));
        }
        if (!foundId && !card.phone && !card.email) {
          foundId = byName.get(ingest.nameOrgKey(card.full_name, card.organization));
        }

        if (foundId !== undefined) {
          const customer = await this.getCustomer(foundId, conn);
          const changes = mergeCustomerChanges(customer, card, stamp);
          const entries = Object.entries(changes).filter(
            (entry): entry is [string, string | number | null] => entry[1] !== undefined,
          );
          if (entries.length > 0) {
            const sets = entries.map(([k]) => `${k} = ?`).join(", ");
            const params: Array<string | number | null> = [...entries.map(([, v]) => v), foundId];
            await conn.execute(`UPDATE leads SET ${sets} WHERE id = ?`, params);
            index({ ...customer, ...changes });
            result.updated += 1;
          } else {
            result.unchanged += 1;
          }
          continue;
        }

        const matchedProduct = !card.needs_review && card.product in cfg.products ? card.product : null;
        const products = matchedProduct ? [matchedProduct] : [];
        const tags = [`יובא מקובץ ${stamp}`, ...(card.needs_review ? ["דרוש סיווג ידני"] : [])];
        const [ins] = await conn.execute<ResultSetHeader>(
          `INSERT INTO leads
            (full_name, role, id_number, phone, email, address, city, region, organization,
             status, products_json, notes, tags, source, created_at)
           VALUES (?, ?, '', ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            card.full_name,
            card.role,
            card.phone,
            card.email,
            card.city,
            card.region,
            card.organization,
            importStatus,
            JSON.stringify(products),
            card.notes,
            tags.join(", "),
            source,
            nowIso(this.tz),
          ],
        );
        index({
          id: Number(ins.insertId),
          phone: card.phone,
          email: card.email,
          full_name: card.full_name,
          organization: card.organization,
        });
        result.created += 1;
        if (card.needs_review) result.needs_review += 1;
        const title = matchedProduct ? (cfg.products[matchedProduct]?.title ?? matchedProduct) : "ללא מוצר";
        result.by_product[title] = (result.by_product[title] ?? 0) + 1;
      }

      return result;
    });
  }

  // ------------------------------------------------------- push notifications
  async getPushConfig(): Promise<StoredPushConfig | null> {
    const [rows] = await this.pool.query<PushConfigRow[]>(
      "SELECT vapid_public_key, vapid_private_key, vapid_subject, preferences_json FROM push_config WHERE id = 1",
    );
    const row = rows[0];
    if (!row) return null;
    let parsedPrefs: unknown = null;
    try {
      parsedPrefs = JSON.parse(row.preferences_json);
    } catch {
      parsedPrefs = null;
    }
    return {
      vapid_public_key: row.vapid_public_key,
      vapid_private_key: row.vapid_private_key,
      vapid_subject: row.vapid_subject,
      preferences: normalizePushPreferences(parsedPrefs),
    };
  }

  async ensurePushConfig(
    vapidPublicKey: string,
    vapidPrivateKey: string,
    vapidSubject: string,
  ): Promise<StoredPushConfig> {
    const now = nowIso(this.tz);
    await this.pool.execute(
      `INSERT IGNORE INTO push_config
        (id, vapid_public_key, vapid_private_key, vapid_subject, preferences_json, updated_at)
       VALUES (1, ?, ?, ?, ?, ?)`,
      [
        vapidPublicKey,
        vapidPrivateKey,
        vapidSubject,
        JSON.stringify(DEFAULT_PUSH_PREFERENCES),
        now,
      ],
    );
    const saved = await this.getPushConfig();
    if (!saved) {
      throw new ApiError("שגיאה באתחול הגדרות התראות Push", 500);
    }
    return saved;
  }

  async updatePushPreferences(
    preferences: PushNotificationPreferences,
  ): Promise<PushNotificationPreferences> {
    const normalized = normalizePushPreferences(preferences);
    await this.pool.execute(
      "UPDATE push_config SET preferences_json = ?, updated_at = ? WHERE id = 1",
      [JSON.stringify(normalized), nowIso(this.tz)],
    );
    return normalized;
  }

  async listPushSubscriptions(): Promise<StoredPushSubscription[]> {
    const [rows] = await this.pool.query<PushSubscriptionRow[]>(
      `SELECT endpoint_hash, endpoint, p256dh, auth, user_agent, device_label,
              preferences_json, created_at, last_seen_at, last_sent_at
       FROM push_subscriptions
       ORDER BY last_seen_at DESC, created_at DESC`,
    );
    return rows.map((row) => ({
      id: row.endpoint_hash,
      endpoint: row.endpoint,
      p256dh: row.p256dh,
      auth: row.auth,
      user_agent: row.user_agent,
      device_label: row.device_label,
      preferences: parsePushPreferencesJson(row.preferences_json),
      created_at: row.created_at,
      last_seen_at: row.last_seen_at,
      last_sent_at: row.last_sent_at ?? null,
    }));
  }

  async getPushSubscriptionById(id: string): Promise<StoredPushSubscription | null> {
    const [rows] = await this.pool.query<PushSubscriptionRow[]>(
      `SELECT endpoint_hash, endpoint, p256dh, auth, user_agent, device_label,
              preferences_json, created_at, last_seen_at, last_sent_at
       FROM push_subscriptions
       WHERE endpoint_hash = ?
       LIMIT 1`,
      [id],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.endpoint_hash,
      endpoint: row.endpoint,
      p256dh: row.p256dh,
      auth: row.auth,
      user_agent: row.user_agent,
      device_label: row.device_label,
      preferences: parsePushPreferencesJson(row.preferences_json),
      created_at: row.created_at,
      last_seen_at: row.last_seen_at,
      last_sent_at: row.last_sent_at ?? null,
    };
  }

  async updatePushSubscriptionPreferences(
    id: string,
    preferences: PushNotificationPreferences,
  ): Promise<PushNotificationPreferences | null> {
    const normalized = normalizePushPreferences(preferences);
    const [existing] = await this.pool.query<Array<RowDataPacket & { endpoint_hash: string }>>(
      "SELECT endpoint_hash FROM push_subscriptions WHERE endpoint_hash = ? LIMIT 1",
      [id],
    );
    if (existing.length === 0) return null;
    await this.pool.execute(
      "UPDATE push_subscriptions SET preferences_json = ? WHERE endpoint_hash = ?",
      [JSON.stringify(normalized), id],
    );
    return normalized;
  }

  async hasPushSubscription(endpoint: string): Promise<string | null> {
    const id = hashPushEndpoint(endpoint);
    const [rows] = await this.pool.query<Array<RowDataPacket & { endpoint_hash: string }>>(
      "SELECT endpoint_hash FROM push_subscriptions WHERE endpoint_hash = ? LIMIT 1",
      [id],
    );
    return rows[0]?.endpoint_hash ?? null;
  }

  async upsertPushSubscription(input: {
    endpoint: string;
    p256dh: string;
    auth: string;
    user_agent: string;
    device_label: string;
    preferences?: PushNotificationPreferences;
  }): Promise<{ id: string; subscriber_count: number; preferences: PushNotificationPreferences }> {
    const id = hashPushEndpoint(input.endpoint);
    const now = nowIso(this.tz);
    return this.withTransaction(async (conn) => {
      const [existing] = await conn.query<
        Array<RowDataPacket & { endpoint_hash: string; preferences_json: string | null }>
      >(
        "SELECT endpoint_hash, preferences_json FROM push_subscriptions WHERE endpoint_hash = ? FOR UPDATE",
        [id],
      );
      let effectivePrefs: PushNotificationPreferences;
      if (existing.length === 0) {
        const [countRows] = await conn.query<Array<RowDataPacket & { cnt: number }>>(
          "SELECT COUNT(*) AS cnt FROM push_subscriptions",
        );
        if (Number(countRows[0]?.cnt ?? 0) >= MAX_PUSH_SUBSCRIPTIONS) {
          throw new ApiError("הגעת למספר המכשירים המרבי להתראות. הסירי מכשיר ישן ונסו שוב.", 409);
        }
        effectivePrefs = normalizePushPreferences(input.preferences ?? DEFAULT_PUSH_PREFERENCES);
        await conn.execute(
          `INSERT INTO push_subscriptions
            (endpoint_hash, endpoint, p256dh, auth, user_agent, device_label, preferences_json, created_at, last_seen_at, last_sent_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
          [
            id,
            input.endpoint,
            input.p256dh,
            input.auth,
            input.user_agent.slice(0, 500),
            input.device_label.slice(0, 120),
            JSON.stringify(effectivePrefs),
            now,
            now,
          ],
        );
      } else {
        effectivePrefs = input.preferences
          ? normalizePushPreferences(input.preferences)
          : parsePushPreferencesJson(existing[0]?.preferences_json);
        await conn.execute(
          `UPDATE push_subscriptions
           SET endpoint = ?, p256dh = ?, auth = ?, user_agent = ?, device_label = ?, preferences_json = ?, last_seen_at = ?
           WHERE endpoint_hash = ?`,
          [
            input.endpoint,
            input.p256dh,
            input.auth,
            input.user_agent.slice(0, 500),
            input.device_label.slice(0, 120),
            JSON.stringify(effectivePrefs),
            now,
            id,
          ],
        );
      }
      const [afterCount] = await conn.query<Array<RowDataPacket & { cnt: number }>>(
        "SELECT COUNT(*) AS cnt FROM push_subscriptions",
      );
      return { id, subscriber_count: Number(afterCount[0]?.cnt ?? 0), preferences: effectivePrefs };
    });
  }

  async deletePushSubscriptionByEndpoint(endpoint: string): Promise<boolean> {
    return this.deletePushSubscriptionById(hashPushEndpoint(endpoint));
  }

  async deletePushSubscriptionById(id: string): Promise<boolean> {
    const [res] = await this.pool.execute<ResultSetHeader>(
      "DELETE FROM push_subscriptions WHERE endpoint_hash = ?",
      [id],
    );
    return res.affectedRows > 0;
  }

  async touchPushSubscriptionsSent(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const placeholders = ids.map(() => "?").join(", ");
    await this.pool.execute(
      `UPDATE push_subscriptions SET last_sent_at = ? WHERE endpoint_hash IN (${placeholders})`,
      [nowIso(this.tz), ...ids],
    );
  }

  /** Atomically claims a push delivery key so restarts/concurrent ticks never double-send. */
  async claimPushDelivery(deliveryKey: string, category: string): Promise<boolean> {
    const [res] = await this.pool.execute<ResultSetHeader>(
      "INSERT IGNORE INTO push_deliveries (delivery_key, category, sent_at) VALUES (?, ?, ?)",
      [deliveryKey.slice(0, 160), category.slice(0, 40), nowIso(this.tz)],
    );
    return res.affectedRows > 0;
  }

  async pruneOldPushDeliveries(cutoffIso: string): Promise<number> {
    const [res] = await this.pool.execute<ResultSetHeader>(
      "DELETE FROM push_deliveries WHERE sent_at < ?",
      [cutoffIso],
    );
    return res.affectedRows;
  }
}

