import mysql, { type Pool, type PoolConnection, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import { normalizePaymentLinksByDuration } from "../shared/paymentLinks.js";
import {
  isManualActivityKind,
  type ActivityKind,
  type BusinessSettings,
  type Customer,
  type CustomerActivity,
  type CustomerStatus,
  type EventKind,
  type ImportCard,
  type ImportCommitResponse,
  type ImportSkippedRow,
  type ManualActivityKind,
  type MessageChannel,
  type MessageDirection,
  type MessageLogEntry,
  type MessageMode,
  type NotificationItem,
  type NotificationKind,
  type PaymentReminderPhase,
  type PaymentSource,
  type PaymentStatus,
  type Performance,
  type PerformanceStatus,
  type ProductConfig,
  type ProductKind,
  type RecurringLessonSeries,
  type RuntimeConfig,
  type StatusConfig,
  type SumitAiSuggestion,
  type SumitReceiptItem,
  type SumitReceiptRecord,
  type SumitReceiptStatus,
  type WhatsappDeliveryStatus,
  type WhatsappTemplateVarKey,
} from "../shared/types.js";
import {
  DEFAULT_WHATSAPP_FRIDAY_CUTOFF,
  DEFAULT_WHATSAPP_SEND_END,
  DEFAULT_WHATSAPP_SEND_START,
  normalizeWhatsappTemplateVars,
} from "../shared/whatsappTemplates.js";
import {
  DEFAULT_PAYMENT_LINK_TEMPLATE,
  DEFAULT_PAYMENT_REMINDER_AFTER_TEMPLATE,
  DEFAULT_PAYMENT_REMINDER_BEFORE_TEMPLATE,
  DEFAULT_PRODUCTS,
  DEFAULT_SETTINGS,
  DEFAULT_STATUSES,
  DEFAULT_VOCAL_LESSON_PRODUCT,
} from "./defaults.js";
import * as ingest from "./ingest.js";
import { normalizePhoneForWa } from "./mailer.js";
import { addDaysIso, daysBetweenIso, isoWeekday, nowIso, shiftIsoDate, todayIso, todayStamp } from "./time.js";

export class ApiError extends Error {
  readonly code: number;

  constructor(message: string, code = 400) {
    super(message);
    this.name = "ApiError";
    this.code = code;
  }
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
    direction VARCHAR(24) NOT NULL DEFAULT 'outbound',
    delivery_status VARCHAR(24) NULL,
    external_id VARCHAR(128) NULL,
    provider_message_id VARCHAR(128) NULL,
    wamid VARCHAR(191) NULL,
    performance_id BIGINT NULL,
    reminder_phase VARCHAR(24) NULL,
    INDEX idx_message_log_lead (lead_id),
    INDEX idx_message_log_provider (provider_message_id),
    INDEX idx_message_log_wamid (wamid),
    INDEX idx_message_log_external (external_id),
    INDEX idx_message_log_perf (performance_id, reminder_phase)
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
    payment_reminder_after_template TEXT NULL,
    whatsapp_auto_reminders_enabled TINYINT(1) NOT NULL DEFAULT 0,
    whatsapp_auto_reminders_enabled_at VARCHAR(32) NULL,
    whatsapp_send_start_time VARCHAR(10) NOT NULL DEFAULT '10:00',
    whatsapp_send_end_time VARCHAR(10) NOT NULL DEFAULT '20:00',
    whatsapp_skip_shabbat TINYINT(1) NOT NULL DEFAULT 1,
    whatsapp_friday_cutoff_time VARCHAR(10) NOT NULL DEFAULT '14:00',
    whatsapp_template_payment_link_name VARCHAR(512) NOT NULL DEFAULT '',
    whatsapp_template_payment_link_lang VARCHAR(32) NOT NULL DEFAULT 'he',
    whatsapp_template_payment_link_vars VARCHAR(255) NULL DEFAULT NULL,
    whatsapp_template_before_name VARCHAR(512) NOT NULL DEFAULT '',
    whatsapp_template_before_lang VARCHAR(32) NOT NULL DEFAULT 'he',
    whatsapp_template_before_vars VARCHAR(255) NULL DEFAULT NULL,
    whatsapp_template_after_name VARCHAR(512) NOT NULL DEFAULT '',
    whatsapp_template_after_lang VARCHAR(32) NOT NULL DEFAULT 'he',
    whatsapp_template_after_vars VARCHAR(255) NULL DEFAULT NULL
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
    payment_links_by_duration_json TEXT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS recurring_lesson_series (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    lead_id BIGINT NOT NULL,
    product_key VARCHAR(64) NULL,
    weekday TINYINT NOT NULL,
    event_time VARCHAR(10) NULL,
    duration_minutes INT NOT NULL DEFAULT 45,
    location VARCHAR(255) NOT NULL DEFAULT '',
    price_ils DECIMAL(12, 2) NULL,
    start_date VARCHAR(20) NOT NULL,
    end_date VARCHAR(20) NULL,
    notes TEXT NOT NULL,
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
    paid_at VARCHAR(20) NULL,
    sumit_doc_id BIGINT NULL,
    sumit_doc_number BIGINT NULL,
    payment_link_sent_at VARCHAR(32) NULL,
    payment_reminder_before_sent_at VARCHAR(32) NULL,
    payment_reminder_after_sent_at VARCHAR(32) NULL,
    payment_reminder_dismissed_at VARCHAR(32) NULL,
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
  `CREATE TABLE IF NOT EXISTS sumit_receipts (
    doc_id BIGINT PRIMARY KEY,
    doc_number BIGINT NULL,
    doc_date VARCHAR(20) NOT NULL,
    customer_name VARCHAR(255) NOT NULL DEFAULT '',
    customer_phone VARCHAR(100) NULL,
    customer_email VARCHAR(255) NULL,
    description TEXT NOT NULL,
    total_agorot BIGINT NOT NULL,
    doc_type INT NOT NULL DEFAULT 2,
    is_credit TINYINT(1) NOT NULL DEFAULT 0,
    items_json TEXT NOT NULL,
    status VARCHAR(32) NOT NULL,
    matched_customer_id BIGINT NULL,
    matched_performance_ids_json TEXT NOT NULL,
    ai_suggestion_json TEXT NULL,
    resolution_note TEXT NOT NULL,
    sheet_synced_at VARCHAR(32) NULL,
    created_at VARCHAR(32) NOT NULL,
    resolved_at VARCHAR(32) NULL,
    INDEX idx_sumit_receipts_status (status, doc_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS google_calendar_sync_state (
    calendar_id VARCHAR(255) PRIMARY KEY,
    sync_token TEXT NULL,
    updated_at VARCHAR(32) NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS whatsapp_webhook_events (
    event_id VARCHAR(191) PRIMARY KEY,
    event_type VARCHAR(64) NOT NULL,
    received_at VARCHAR(32) NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS whatsapp_reminder_attempts (
    performance_id BIGINT NOT NULL,
    phase VARCHAR(16) NOT NULL,
    attempt_count INT NOT NULL DEFAULT 0,
    status VARCHAR(24) NOT NULL DEFAULT 'pending',
    last_error TEXT NOT NULL,
    next_retry_at VARCHAR(32) NULL,
    updated_at VARCHAR(32) NOT NULL,
    PRIMARY KEY (performance_id, phase)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

export type WhatsappReminderAttemptStatus =
  | "pending"
  | "sent"
  | "retry_scheduled"
  | "failed"
  | "skipped_missing";

export interface WhatsappReminderAttempt {
  performance_id: number;
  phase: PaymentReminderPhase;
  attempt_count: number;
  status: WhatsappReminderAttemptStatus;
  last_error: string;
  next_retry_at: string | null;
  updated_at: string;
}

export interface MessageLogMetadata {
  direction?: MessageDirection;
  delivery_status?: WhatsappDeliveryStatus | null;
  external_id?: string | null;
  provider_message_id?: string | null;
  wamid?: string | null;
  performance_id?: number | null;
  reminder_phase?: PaymentReminderPhase | "payment_link" | null;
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
  direction?: string | null;
  delivery_status?: string | null;
  external_id?: string | null;
  provider_message_id?: string | null;
  wamid?: string | null;
  performance_id?: number | null;
  reminder_phase?: string | null;
}

interface WhatsappReminderAttemptRow extends RowDataPacket {
  performance_id: number;
  phase: PaymentReminderPhase;
  attempt_count: number;
  status: WhatsappReminderAttemptStatus;
  last_error: string;
  next_retry_at: string | null;
  updated_at: string;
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
  whatsapp_auto_reminders_enabled?: number;
  whatsapp_auto_reminders_enabled_at?: string | null;
  whatsapp_send_start_time?: string | null;
  whatsapp_send_end_time?: string | null;
  whatsapp_skip_shabbat?: number;
  whatsapp_friday_cutoff_time?: string | null;
  whatsapp_template_payment_link_name?: string | null;
  whatsapp_template_payment_link_lang?: string | null;
  whatsapp_template_payment_link_vars?: string | null;
  whatsapp_template_before_name?: string | null;
  whatsapp_template_before_lang?: string | null;
  whatsapp_template_before_vars?: string | null;
  whatsapp_template_after_name?: string | null;
  whatsapp_template_after_lang?: string | null;
  whatsapp_template_after_vars?: string | null;
}

function parseTemplateVarsJson(raw: string | null | undefined): WhatsappTemplateVarKey[] {
  if (raw === null || raw === undefined) return normalizeWhatsappTemplateVars(null);
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return normalizeWhatsappTemplateVars(parsed);
  } catch {
    // Fall back to default all-5 variables on corrupt legacy data.
  }
  return normalizeWhatsappTemplateVars(null);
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
}

interface RecurringSeriesRow extends RowDataPacket {
  id: number;
  lead_id: number;
  customer_name: string;
  product_key: string | null;
  weekday: number;
  event_time: string | null;
  duration_minutes: number;
  location: string;
  price_ils: string | number | null;
  start_date: string;
  end_date: string | null;
  notes: string;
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
  paid_at?: string | null;
  sumit_doc_id?: number | null;
  sumit_doc_number?: number | null;
  payment_link_sent_at?: string | null;
  payment_reminder_before_sent_at?: string | null;
  payment_reminder_after_sent_at?: string | null;
  payment_reminder_dismissed_at?: string | null;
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

interface SumitReceiptRow extends RowDataPacket {
  doc_id: number;
  doc_number: number | null;
  doc_date: string;
  customer_name: string;
  customer_phone: string | null;
  customer_email: string | null;
  description: string;
  total_agorot: number;
  doc_type: number;
  is_credit: number;
  items_json: string;
  status: SumitReceiptStatus;
  matched_customer_id: number | null;
  matched_performance_ids_json: string;
  ai_suggestion_json: string | null;
  resolution_note: string;
  sheet_synced_at: string | null;
  created_at: string;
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
  const direction: MessageDirection =
    row.direction === "inbound" || row.direction === "outbound_app" ? row.direction : "outbound";
  const deliveryStatus: WhatsappDeliveryStatus | null =
    row.delivery_status === "accepted" ||
    row.delivery_status === "sent" ||
    row.delivery_status === "delivered" ||
    row.delivery_status === "read" ||
    row.delivery_status === "failed"
      ? row.delivery_status
      : null;
  const reminderPhase =
    row.reminder_phase === "before" ||
    row.reminder_phase === "after" ||
    row.reminder_phase === "payment_link"
      ? row.reminder_phase
      : null;
  return {
    id: Number(row.id),
    customer_id: Number(row.lead_id),
    channel: row.channel,
    subject: row.subject,
    body: row.body,
    mode: row.mode,
    error: row.error,
    sent_at: row.sent_at,
    direction,
    delivery_status: deliveryStatus,
    external_id: row.external_id ?? null,
    provider_message_id: row.provider_message_id ?? null,
    wamid: row.wamid ?? null,
    performance_id:
      row.performance_id !== null && row.performance_id !== undefined
        ? Number(row.performance_id)
        : null,
    reminder_phase: reminderPhase,
  };
}

function rowToWhatsappAttempt(row: WhatsappReminderAttemptRow): WhatsappReminderAttempt {
  return {
    performance_id: Number(row.performance_id),
    phase: row.phase === "after" ? "after" : "before",
    attempt_count: Number(row.attempt_count) || 0,
    status: row.status,
    last_error: row.last_error ?? "",
    next_retry_at: row.next_retry_at ?? null,
    updated_at: row.updated_at,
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
    event_time: row.event_time ?? null,
    duration_minutes: Number(row.duration_minutes) || 45,
    location: row.location ?? "",
    price_ils: parseNullableNumber(row.price_ils),
    start_date: row.start_date,
    end_date: row.end_date ?? null,
    notes: row.notes ?? "",
    payment_reminders_enabled: beforeEnabled || afterEnabled,
    payment_reminder_before_enabled: beforeEnabled,
    payment_reminder_after_enabled: afterEnabled,
    active: Boolean(row.active),
    created_at: row.created_at,
    updated_at: row.updated_at ?? null,
  };
}

function rowToPerformance(row: PerformanceRow): Performance {
  const eventKind: EventKind = row.event_kind === "lesson" ? "lesson" : "performance";
  const paymentStatus: PaymentStatus =
    row.payment_status === "paid" || row.payment_status === "waived" ? row.payment_status : "unpaid";
  const paymentSource: PaymentSource =
    row.payment_source === "sumit" ||
    row.payment_source === "manual" ||
    row.payment_source === "manual_cash" ||
    row.payment_source === "bundle"
      ? row.payment_source
      : "none";
  const legacyReminders = Boolean(row.payment_reminders_enabled);
  const beforeEnabled =
    row.payment_reminder_before_enabled !== undefined
      ? Boolean(row.payment_reminder_before_enabled)
      : legacyReminders;
  const afterEnabled =
    row.payment_reminder_after_enabled !== undefined
      ? Boolean(row.payment_reminder_after_enabled)
      : legacyReminders;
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
    paid_at: row.paid_at ?? null,
    sumit_doc_id:
      row.sumit_doc_id === null || row.sumit_doc_id === undefined ? null : Number(row.sumit_doc_id),
    sumit_doc_number:
      row.sumit_doc_number === null || row.sumit_doc_number === undefined
        ? null
        : Number(row.sumit_doc_number),
    payment_link_sent_at: row.payment_link_sent_at ?? null,
    payment_reminder_before_sent_at: row.payment_reminder_before_sent_at ?? null,
    payment_reminder_after_sent_at: row.payment_reminder_after_sent_at ?? null,
    payment_reminder_dismissed_at: row.payment_reminder_dismissed_at ?? null,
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
  return {
    doc_id: Number(row.doc_id),
    doc_number: row.doc_number === null ? null : Number(row.doc_number),
    doc_date: row.doc_date,
    customer_name: row.customer_name ?? "",
    customer_phone: row.customer_phone ?? null,
    customer_email: row.customer_email ?? null,
    description: row.description ?? "",
    total_agorot: Number(row.total_agorot),
    doc_type: Number(row.doc_type),
    is_credit: Boolean(row.is_credit),
    items,
    status: row.status,
    matched_customer_id: row.matched_customer_id === null ? null : Number(row.matched_customer_id),
    matched_performance_ids: matchedPerformanceIds,
    ai_suggestion: aiSuggestion,
    resolution_note: row.resolution_note ?? "",
    sheet_synced_at: row.sheet_synced_at ?? null,
    created_at: row.created_at,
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
  payment_status?: PaymentStatus;
  payment_source?: PaymentSource;
  paid_at?: string | null;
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
  payment_status?: PaymentStatus;
  payment_source?: PaymentSource;
  paid_at?: string | null;
  mark_series_exception?: boolean;
}

export interface RecurringSeriesCreateData {
  customer_id: number;
  product_key?: string | null;
  start_date: string;
  end_date?: string | null;
  weekday?: number;
  event_time?: string | null;
  duration_minutes?: number;
  location?: string;
  price_ils?: number | null;
  notes?: string;
  payment_reminders_enabled?: boolean;
  payment_reminder_before_enabled?: boolean;
  payment_reminder_after_enabled?: boolean;
  activate_customer?: boolean;
}

export interface RecurringSeriesUpdateFromDateData {
  target_date?: string;
  product_key?: string | null;
  weekday?: number;
  event_time?: string | null;
  duration_minutes?: number;
  location?: string;
  price_ils?: number | null;
  end_date?: string | null;
  notes?: string;
  payment_reminders_enabled?: boolean;
  payment_reminder_before_enabled?: boolean;
  payment_reminder_after_enabled?: boolean;
}

export interface SumitReceiptInsertData {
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
  status: SumitReceiptStatus;
  matched_customer_id: number | null;
  matched_performance_ids: number[];
  ai_suggestion: SumitAiSuggestion | null;
  resolution_note: string;
  sheet_synced_at: string | null;
  resolved_at: string | null;
}

function defaultStatusKey(cfg: RuntimeConfig): string {
  if ("new" in cfg.statuses) return "new";
  return cfg.statusOrder[0] ?? "";
}

function inferEventKind(productKey: string | null | undefined, explicit: EventKind | undefined, cfg: RuntimeConfig): EventKind {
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
    const prefixRe = new RegExp(`^ALTER\\s+TABLE\\s+${tableName}\\s+`, "i");
    const batchClauses: string[] = [];
    const fallbackSqls: string[] = [];

    for (const [col, sql] of additions) {
      if (!existing.has(col.toLowerCase())) {
        if (prefixRe.test(sql)) {
          batchClauses.push(sql.replace(prefixRe, ""));
        } else {
          fallbackSqls.push(sql);
        }
        existing.add(col.toLowerCase());
      }
    }

    if (batchClauses.length > 0) {
      await this.pool.query(`ALTER TABLE ${tableName} ${batchClauses.join(", ")}`);
    }
    for (const sql of fallbackSqls) {
      await this.pool.query(sql);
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
    ]);
  }

  private async ensureSettingsColumns(): Promise<void> {
    await this.ensureColumns("app_settings", [
      ["payment_link_whatsapp_template", "ALTER TABLE app_settings ADD COLUMN payment_link_whatsapp_template TEXT NULL"],
      ["payment_reminder_before_template", "ALTER TABLE app_settings ADD COLUMN payment_reminder_before_template TEXT NULL"],
      ["payment_reminder_after_template", "ALTER TABLE app_settings ADD COLUMN payment_reminder_after_template TEXT NULL"],
      ["whatsapp_auto_reminders_enabled", "ALTER TABLE app_settings ADD COLUMN whatsapp_auto_reminders_enabled TINYINT(1) NOT NULL DEFAULT 0"],
      ["whatsapp_auto_reminders_enabled_at", "ALTER TABLE app_settings ADD COLUMN whatsapp_auto_reminders_enabled_at VARCHAR(32) NULL"],
      ["whatsapp_send_start_time", "ALTER TABLE app_settings ADD COLUMN whatsapp_send_start_time VARCHAR(10) NOT NULL DEFAULT '10:00'"],
      ["whatsapp_send_end_time", "ALTER TABLE app_settings ADD COLUMN whatsapp_send_end_time VARCHAR(10) NOT NULL DEFAULT '20:00'"],
      ["whatsapp_skip_shabbat", "ALTER TABLE app_settings ADD COLUMN whatsapp_skip_shabbat TINYINT(1) NOT NULL DEFAULT 1"],
      ["whatsapp_friday_cutoff_time", "ALTER TABLE app_settings ADD COLUMN whatsapp_friday_cutoff_time VARCHAR(10) NOT NULL DEFAULT '14:00'"],
      ["whatsapp_template_payment_link_name", "ALTER TABLE app_settings ADD COLUMN whatsapp_template_payment_link_name VARCHAR(512) NOT NULL DEFAULT ''"],
      ["whatsapp_template_payment_link_lang", "ALTER TABLE app_settings ADD COLUMN whatsapp_template_payment_link_lang VARCHAR(32) NOT NULL DEFAULT 'he'"],
      ["whatsapp_template_payment_link_vars", "ALTER TABLE app_settings ADD COLUMN whatsapp_template_payment_link_vars VARCHAR(255) NULL DEFAULT NULL"],
      ["whatsapp_template_before_name", "ALTER TABLE app_settings ADD COLUMN whatsapp_template_before_name VARCHAR(512) NOT NULL DEFAULT ''"],
      ["whatsapp_template_before_lang", "ALTER TABLE app_settings ADD COLUMN whatsapp_template_before_lang VARCHAR(32) NOT NULL DEFAULT 'he'"],
      ["whatsapp_template_before_vars", "ALTER TABLE app_settings ADD COLUMN whatsapp_template_before_vars VARCHAR(255) NULL DEFAULT NULL"],
      ["whatsapp_template_after_name", "ALTER TABLE app_settings ADD COLUMN whatsapp_template_after_name VARCHAR(512) NOT NULL DEFAULT ''"],
      ["whatsapp_template_after_lang", "ALTER TABLE app_settings ADD COLUMN whatsapp_template_after_lang VARCHAR(32) NOT NULL DEFAULT 'he'"],
      ["whatsapp_template_after_vars", "ALTER TABLE app_settings ADD COLUMN whatsapp_template_after_vars VARCHAR(255) NULL DEFAULT NULL"],
    ]);
  }

  private async ensureMessageLogColumns(): Promise<void> {
    await this.ensureColumns("message_log", [
      ["direction", "ALTER TABLE message_log ADD COLUMN direction VARCHAR(24) NOT NULL DEFAULT 'outbound'"],
      ["delivery_status", "ALTER TABLE message_log ADD COLUMN delivery_status VARCHAR(24) NULL"],
      ["external_id", "ALTER TABLE message_log ADD COLUMN external_id VARCHAR(128) NULL"],
      ["provider_message_id", "ALTER TABLE message_log ADD COLUMN provider_message_id VARCHAR(128) NULL"],
      ["wamid", "ALTER TABLE message_log ADD COLUMN wamid VARCHAR(191) NULL"],
      ["performance_id", "ALTER TABLE message_log ADD COLUMN performance_id BIGINT NULL"],
      ["reminder_phase", "ALTER TABLE message_log ADD COLUMN reminder_phase VARCHAR(24) NULL"],
    ]);
    const [idxRows] = await this.pool.query<Array<RowDataPacket & { INDEX_NAME: string }>>(
      `SELECT DISTINCT INDEX_NAME
       FROM INFORMATION_SCHEMA.STATISTICS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'message_log'`,
    );
    const existingIdx = new Set(idxRows.map((r) => r.INDEX_NAME.toLowerCase()));
    const indexDefs: ReadonlyArray<[string, string]> = [
      ["idx_message_log_provider", "ADD INDEX idx_message_log_provider (provider_message_id)"],
      ["idx_message_log_wamid", "ADD INDEX idx_message_log_wamid (wamid)"],
      ["idx_message_log_external", "ADD INDEX idx_message_log_external (external_id)"],
      ["idx_message_log_perf", "ADD INDEX idx_message_log_perf (performance_id, reminder_phase)"],
    ];
    const missingIdx = indexDefs.filter(([name]) => !existingIdx.has(name)).map(([, clause]) => clause);
    if (missingIdx.length > 0) {
      await this.pool.query(`ALTER TABLE message_log ${missingIdx.join(", ")}`);
    }
  }

  private async ensurePerformanceColumns(): Promise<void> {
    const existing = await this.ensureColumns("performances", [
      ["event_kind", "ALTER TABLE performances ADD COLUMN event_kind VARCHAR(32) NOT NULL DEFAULT 'performance' AFTER product_key"],
      ["series_id", "ALTER TABLE performances ADD COLUMN series_id BIGINT NULL"],
      ["series_original_date", "ALTER TABLE performances ADD COLUMN series_original_date VARCHAR(20) NULL"],
      ["series_exception", "ALTER TABLE performances ADD COLUMN series_exception TINYINT(1) NOT NULL DEFAULT 0"],
      ["payment_status", "ALTER TABLE performances ADD COLUMN payment_status VARCHAR(32) NOT NULL DEFAULT 'unpaid'"],
      ["payment_source", "ALTER TABLE performances ADD COLUMN payment_source VARCHAR(32) NOT NULL DEFAULT 'none'"],
      ["paid_at", "ALTER TABLE performances ADD COLUMN paid_at VARCHAR(20) NULL"],
      ["sumit_doc_id", "ALTER TABLE performances ADD COLUMN sumit_doc_id BIGINT NULL"],
      ["sumit_doc_number", "ALTER TABLE performances ADD COLUMN sumit_doc_number BIGINT NULL"],
      ["payment_link_sent_at", "ALTER TABLE performances ADD COLUMN payment_link_sent_at VARCHAR(32) NULL"],
      ["payment_reminder_before_sent_at", "ALTER TABLE performances ADD COLUMN payment_reminder_before_sent_at VARCHAR(32) NULL"],
      ["payment_reminder_after_sent_at", "ALTER TABLE performances ADD COLUMN payment_reminder_after_sent_at VARCHAR(32) NULL"],
      ["payment_reminder_dismissed_at", "ALTER TABLE performances ADD COLUMN payment_reminder_dismissed_at VARCHAR(32) NULL"],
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

  private async ensureRecurringSeriesColumns(): Promise<void> {
    const existing = await this.getExistingColumns("recurring_lesson_series");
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

  private async initSchema(): Promise<void> {
    for (const ddl of SCHEMA_STATEMENTS) {
      await this.pool.query(ddl);
    }
    await this.ensureCustomerColumns();
    await this.ensureProductColumns();
    await this.ensureSettingsColumns();
    await this.ensureMessageLogColumns();
    await this.ensurePerformanceColumns();
    await this.ensureRecurringSeriesColumns();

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
              payment_link_whatsapp_template, payment_reminder_before_template, payment_reminder_after_template,
              whatsapp_auto_reminders_enabled, whatsapp_auto_reminders_enabled_at,
              whatsapp_send_start_time, whatsapp_send_end_time,
              whatsapp_skip_shabbat, whatsapp_friday_cutoff_time,
              whatsapp_template_payment_link_name, whatsapp_template_payment_link_lang, whatsapp_template_payment_link_vars,
              whatsapp_template_before_name, whatsapp_template_before_lang, whatsapp_template_before_vars,
              whatsapp_template_after_name, whatsapp_template_after_lang, whatsapp_template_after_vars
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
          whatsapp_auto_reminders_enabled: Boolean(sRow.whatsapp_auto_reminders_enabled),
          whatsapp_auto_reminders_enabled_at: sRow.whatsapp_auto_reminders_enabled_at ?? null,
          whatsapp_send_start_time:
            sRow.whatsapp_send_start_time?.trim() || DEFAULT_WHATSAPP_SEND_START,
          whatsapp_send_end_time:
            sRow.whatsapp_send_end_time?.trim() || DEFAULT_WHATSAPP_SEND_END,
          whatsapp_skip_shabbat:
            sRow.whatsapp_skip_shabbat !== undefined ? Boolean(sRow.whatsapp_skip_shabbat) : true,
          whatsapp_friday_cutoff_time:
            sRow.whatsapp_friday_cutoff_time?.trim() || DEFAULT_WHATSAPP_FRIDAY_CUTOFF,
          whatsapp_template_payment_link_name: sRow.whatsapp_template_payment_link_name ?? "",
          whatsapp_template_payment_link_lang:
            sRow.whatsapp_template_payment_link_lang?.trim() || "he",
          whatsapp_template_payment_link_vars: parseTemplateVarsJson(
            sRow.whatsapp_template_payment_link_vars,
          ),
          whatsapp_template_before_name: sRow.whatsapp_template_before_name ?? "",
          whatsapp_template_before_lang: sRow.whatsapp_template_before_lang?.trim() || "he",
          whatsapp_template_before_vars: parseTemplateVarsJson(sRow.whatsapp_template_before_vars),
          whatsapp_template_after_name: sRow.whatsapp_template_after_name ?? "",
          whatsapp_template_after_lang: sRow.whatsapp_template_after_lang?.trim() || "he",
          whatsapp_template_after_vars: parseTemplateVarsJson(sRow.whatsapp_template_after_vars),
        }
      : { ...DEFAULT_SETTINGS };

    const [prodRows] = await this.pool.query<ProductRow[]>(
      `SELECT product_key, title, summary, videos_json, pdf, email_subject, email_body, sort_order,
              kind, default_duration_minutes, default_price_ils, payment_link, payment_links_by_duration_json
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
    const existing = (await this.loadRuntimeConfig()).settings;
    const linkTemplate =
      settings.payment_link_whatsapp_template?.trim() ||
      existing.payment_link_whatsapp_template ||
      DEFAULT_PAYMENT_LINK_TEMPLATE;
    const beforeTemplate =
      settings.payment_reminder_before_template?.trim() ||
      existing.payment_reminder_before_template ||
      DEFAULT_PAYMENT_REMINDER_BEFORE_TEMPLATE;
    const afterTemplate =
      settings.payment_reminder_after_template?.trim() ||
      existing.payment_reminder_after_template ||
      DEFAULT_PAYMENT_REMINDER_AFTER_TEMPLATE;

    const autoEnabled =
      settings.whatsapp_auto_reminders_enabled !== undefined
        ? Boolean(settings.whatsapp_auto_reminders_enabled)
        : Boolean(existing.whatsapp_auto_reminders_enabled);
    // Stamp go-live time when transitioning OFF -> ON so historical unpaid lessons are never backfilled.
    const autoEnabledAt =
      autoEnabled && !existing.whatsapp_auto_reminders_enabled
        ? nowIso(this.tz)
        : autoEnabled
          ? (existing.whatsapp_auto_reminders_enabled_at ?? nowIso(this.tz))
          : (existing.whatsapp_auto_reminders_enabled_at ?? null);
    const sendStart =
      settings.whatsapp_send_start_time?.trim() ||
      existing.whatsapp_send_start_time ||
      DEFAULT_WHATSAPP_SEND_START;
    const sendEnd =
      settings.whatsapp_send_end_time?.trim() ||
      existing.whatsapp_send_end_time ||
      DEFAULT_WHATSAPP_SEND_END;
    const skipShabbat =
      settings.whatsapp_skip_shabbat !== undefined
        ? Boolean(settings.whatsapp_skip_shabbat)
        : existing.whatsapp_skip_shabbat !== false;
    const fridayCutoff =
      settings.whatsapp_friday_cutoff_time?.trim() ||
      existing.whatsapp_friday_cutoff_time ||
      DEFAULT_WHATSAPP_FRIDAY_CUTOFF;
    const tplLinkName =
      settings.whatsapp_template_payment_link_name !== undefined
        ? settings.whatsapp_template_payment_link_name.trim()
        : (existing.whatsapp_template_payment_link_name ?? "");
    const tplLinkLang =
      settings.whatsapp_template_payment_link_lang?.trim() ||
      existing.whatsapp_template_payment_link_lang ||
      "he";
    const tplLinkVars = normalizeWhatsappTemplateVars(
      settings.whatsapp_template_payment_link_vars !== undefined
        ? settings.whatsapp_template_payment_link_vars
        : existing.whatsapp_template_payment_link_vars,
    );
    const tplBeforeName =
      settings.whatsapp_template_before_name !== undefined
        ? settings.whatsapp_template_before_name.trim()
        : (existing.whatsapp_template_before_name ?? "");
    const tplBeforeLang =
      settings.whatsapp_template_before_lang?.trim() ||
      existing.whatsapp_template_before_lang ||
      "he";
    const tplBeforeVars = normalizeWhatsappTemplateVars(
      settings.whatsapp_template_before_vars !== undefined
        ? settings.whatsapp_template_before_vars
        : existing.whatsapp_template_before_vars,
    );
    const tplAfterName =
      settings.whatsapp_template_after_name !== undefined
        ? settings.whatsapp_template_after_name.trim()
        : (existing.whatsapp_template_after_name ?? "");
    const tplAfterLang =
      settings.whatsapp_template_after_lang?.trim() ||
      existing.whatsapp_template_after_lang ||
      "he";
    const tplAfterVars = normalizeWhatsappTemplateVars(
      settings.whatsapp_template_after_vars !== undefined
        ? settings.whatsapp_template_after_vars
        : existing.whatsapp_template_after_vars,
    );

    await this.pool.execute(
      `UPDATE app_settings
       SET business_name = ?, sender_name = ?, followup_days = ?,
           whatsapp_template = ?, followup_subject = ?, followup_body = ?,
           payment_link_whatsapp_template = ?,
           payment_reminder_before_template = ?,
           payment_reminder_after_template = ?,
           whatsapp_auto_reminders_enabled = ?,
           whatsapp_auto_reminders_enabled_at = ?,
           whatsapp_send_start_time = ?,
           whatsapp_send_end_time = ?,
           whatsapp_skip_shabbat = ?,
           whatsapp_friday_cutoff_time = ?,
           whatsapp_template_payment_link_name = ?,
           whatsapp_template_payment_link_lang = ?,
           whatsapp_template_payment_link_vars = ?,
           whatsapp_template_before_name = ?,
           whatsapp_template_before_lang = ?,
           whatsapp_template_before_vars = ?,
           whatsapp_template_after_name = ?,
           whatsapp_template_after_lang = ?,
           whatsapp_template_after_vars = ?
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
        autoEnabled ? 1 : 0,
        autoEnabledAt,
        sendStart,
        sendEnd,
        skipShabbat ? 1 : 0,
        fridayCutoff,
        tplLinkName,
        tplLinkLang,
        JSON.stringify(tplLinkVars),
        tplBeforeName,
        tplBeforeLang,
        JSON.stringify(tplBeforeVars),
        tplAfterName,
        tplAfterLang,
        JSON.stringify(tplAfterVars),
      ],
    );
    return {
      ...settings,
      payment_link_whatsapp_template: linkTemplate,
      payment_reminder_before_template: beforeTemplate,
      payment_reminder_after_template: afterTemplate,
      whatsapp_auto_reminders_enabled: autoEnabled,
      whatsapp_auto_reminders_enabled_at: autoEnabledAt,
      whatsapp_send_start_time: sendStart,
      whatsapp_send_end_time: sendEnd,
      whatsapp_skip_shabbat: skipShabbat,
      whatsapp_friday_cutoff_time: fridayCutoff,
      whatsapp_template_payment_link_name: tplLinkName,
      whatsapp_template_payment_link_lang: tplLinkLang,
      whatsapp_template_payment_link_vars: tplLinkVars,
      whatsapp_template_before_name: tplBeforeName,
      whatsapp_template_before_lang: tplBeforeLang,
      whatsapp_template_before_vars: tplBeforeVars,
      whatsapp_template_after_name: tplAfterName,
      whatsapp_template_after_lang: tplAfterLang,
      whatsapp_template_after_vars: tplAfterVars,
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
    };
    const paymentLinksJson =
      Object.keys(paymentLinksByDuration).length > 0 ? JSON.stringify(paymentLinksByDuration) : null;
    await this.pool.execute(
      `INSERT INTO products
        (product_key, title, summary, videos_json, pdf, email_subject, email_body, sort_order,
         kind, default_duration_minutes, default_price_ils, payment_link, payment_links_by_duration_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        payment_links_by_duration_json = VALUES(payment_links_by_duration_json)`,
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
      throw new ApiError("לא ניתן למחוק מוצר שמשויך להופעות או שיעורים קיימים", 409);
    }
    const [seriesRows] = await this.pool.query<Array<RowDataPacket & { id: number }>>(
      "SELECT id FROM recurring_lesson_series WHERE product_key = ? LIMIT 1",
      [productKey],
    );
    if (seriesRows.length > 0) {
      throw new ApiError("לא ניתן למחוק מוצר שמשויך לסדרת שיעורים קיימת", 409);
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
      await conn.execute("DELETE FROM leads WHERE id = ?", [customerId]);
      await conn.execute("DELETE FROM message_log WHERE lead_id = ?", [customerId]);
      await conn.execute("DELETE FROM customer_activities WHERE lead_id = ?", [customerId]);
      await conn.execute("DELETE FROM performances WHERE lead_id = ?", [customerId]);
    });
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
    return rows.map(rowToPerformance);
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
    return rowToPerformance(row);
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

  async createPerformance(
    data: PerformanceCreateData,
    cfg: RuntimeConfig,
  ): Promise<{ performance: Performance; customer: Customer }> {
    const productKey = data.product_key ? data.product_key.trim() : null;
    if (productKey !== null && !(productKey in cfg.products)) {
      throw new ApiError("מוצר לא קיים במערכת", 400);
    }
    const eventKind = inferEventKind(productKey, data.event_kind, cfg);

    return this.withTransaction(async (conn) => {
      const previous = await this.getCustomer(data.customer_id, conn);
      const reminderFlags = resolveReminderFlags(data, {
        before: eventKind === "lesson" ? !previous.trusted_student : false,
        after: eventKind === "lesson",
      });
      const createdAt = nowIso(this.tz);

      let paymentStatus: PaymentStatus = data.payment_status ?? "unpaid";
      let paymentSource: PaymentSource = data.payment_source ?? "none";
      let paidAt: string | null = data.paid_at ?? null;
      let consolidatedByDocId: number | null = null;

      // Auto-consume a prepaid bundle credit atomically for newly scheduled vocal lessons when available.
      if (
        eventKind === "lesson" &&
        paymentStatus === "unpaid" &&
        (data.status ?? "scheduled") !== "canceled"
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
           payment_status, payment_source, paid_at, sheet_consolidated_by_doc_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        [
          data.customer_id,
          productKey,
          eventKind,
          data.event_date,
          data.event_time ?? null,
          data.duration_minutes ?? (eventKind === "lesson" ? 45 : 60),
          data.location ?? "",
          data.price_ils ?? null,
          data.status ?? "scheduled",
          data.notes ?? "",
          data.skip_automations ? 1 : 0,
          reminderFlags.combined ? 1 : 0,
          reminderFlags.before ? 1 : 0,
          reminderFlags.after ? 1 : 0,
          paymentStatus,
          paymentSource,
          paidAt,
          consolidatedByDocId,
          createdAt,
        ],
      );
      const insertedId = Number(res.insertId);

      if (data.activate_customer) {
        await this.activateCustomerIfRequested(data.customer_id, previous, cfg, conn);
      }

      const [performance, customer] = await Promise.all([
        this.getPerformance(insertedId, conn),
        this.getCustomer(data.customer_id, conn),
      ]);
      return { performance, customer };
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
      if (data.status !== undefined) {
        updates.push("status = ?");
        values.push(data.status);
      }
      if (data.notes !== undefined) {
        updates.push("notes = ?");
        values.push(data.notes);
      }
      if (data.skip_automations !== undefined) {
        updates.push("skip_automations = ?");
        values.push(data.skip_automations ? 1 : 0);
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
        data.status === "canceled" &&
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
        }
        if (data.payment_source !== undefined) {
          updates.push("payment_source = ?");
          values.push(data.payment_source);
        }
        if (data.paid_at !== undefined) {
          updates.push("paid_at = ?");
          values.push(data.paid_at);
        }
        if (
          data.payment_status !== undefined &&
          data.payment_status !== "paid" &&
          existing.payment_status === "paid"
        ) {
          if (existing.payment_source === "bundle") {
            await this.adjustCustomerPrepaidCredits(existing.customer_id, 1, conn);
          }
          updates.push("sumit_doc_id = ?");
          values.push(null);
          updates.push("sumit_doc_number = ?");
          values.push(null);
          updates.push("sheet_consolidated_by_doc_id = ?");
          values.push(null);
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
        data.notes !== undefined;
      if (existing.series_id && (data.mark_series_exception || scheduleFieldChanged)) {
        updates.push("series_exception = 1");
      }

      if (updates.length > 0) {
        updates.push("updated_at = ?");
        values.push(nowIso(this.tz));
        await conn.execute(`UPDATE performances SET ${updates.join(", ")} WHERE id = ?`, [
          ...values,
          performanceId,
        ]);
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
    if (!row) throw new ApiError("סדרת השיעורים לא נמצאה", 404);
    return rowToRecurringSeries(row);
  }

  /** Materializes weekly occurrences for one series up to `horizonEndIso` (~3 months ahead). */
  private async materializeSeriesInConn(
    series: RecurringLessonSeries,
    horizonStartIso: string,
    horizonEndIso: string,
    conn: PoolConnection,
  ): Promise<Performance[]> {
    // Lock the series row so concurrent getState()/scheduler calls can never insert duplicate occurrences.
    await conn.query("SELECT id FROM recurring_lesson_series WHERE id = ? FOR UPDATE", [series.id]);

    if (!series.active) return [];
    const effectiveEnd =
      series.end_date && series.end_date < horizonEndIso ? series.end_date : horizonEndIso;
    const effectiveStart =
      series.start_date > horizonStartIso ? series.start_date : horizonStartIso;
    if (effectiveStart > effectiveEnd) return [];

    // Align first occurrence date on or after effectiveStart matching series.weekday.
    const startDow = isoWeekday(effectiveStart);
    const offset = (series.weekday - startDow + 7) % 7;
    let cursor = shiftIsoDate(effectiveStart, offset);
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

    const createdIds: number[] = [];
    const createdAt = nowIso(this.tz);
    const today = todayIso(this.tz);

    while (cursor <= effectiveEnd) {
      if (!existingDates.has(cursor)) {
        let paymentStatus: PaymentStatus = "unpaid";
        let paymentSource: PaymentSource = "none";
        let paidAt: string | null = null;
        let consolidatedByDocId: number | null = null;

        if (await this.consumeOnePrepaidCredit(series.customer_id, conn)) {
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

        const [res] = await conn.execute<ResultSetHeader>(
          `INSERT INTO performances
            (lead_id, product_key, event_kind, event_date, event_time, duration_minutes, location, price_ils,
             status, notes, skip_automations, series_id, series_original_date, series_exception,
             payment_reminders_enabled, payment_reminder_before_enabled, payment_reminder_after_enabled,
             payment_status, payment_source, paid_at,
             sheet_consolidated_by_doc_id, created_at, updated_at)
           VALUES (?, ?, 'lesson', ?, ?, ?, ?, ?, 'scheduled', ?, 0, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
          [
            series.customer_id,
            series.product_key,
            cursor,
            series.event_time,
            series.duration_minutes,
            series.location,
            series.price_ils,
            series.notes,
            series.id,
            cursor,
            combinedEnabled ? 1 : 0,
            beforeEnabled ? 1 : 0,
            afterEnabled ? 1 : 0,
            paymentStatus,
            paymentSource,
            paidAt,
            consolidatedByDocId,
            createdAt,
          ],
        );
        createdIds.push(Number(res.insertId));
        existingDates.add(cursor);
      }
      cursor = shiftIsoDate(cursor, 7);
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
  ): Promise<{ series: RecurringLessonSeries; performances: Performance[]; customer: Customer }> {
    const productKey = data.product_key ? data.product_key.trim() : null;
    if (productKey !== null && !(productKey in cfg.products)) {
      throw new ApiError("מוצר לא קיים במערכת", 400);
    }
    if (data.end_date && data.end_date < data.start_date) {
      throw new ApiError("תאריך הסיום חייב להיות אחרי תאריך ההתחלה", 400);
    }
    const weekday = data.weekday !== undefined ? data.weekday : isoWeekday(data.start_date);
    if (data.end_date) {
      const firstOffset = (weekday - isoWeekday(data.start_date) + 7) % 7;
      const firstDate = shiftIsoDate(data.start_date, firstOffset);
      if (firstDate > data.end_date) {
        throw new ApiError("לא נמצא אף תאריך תואם בין תאריך ההתחלה לתאריך הסיום שנבחרו", 400);
      }
    }
    const horizonEnd = shiftIsoDate(todayIso(this.tz), 92);

    return this.withTransaction(async (conn) => {
      const previous = await this.getCustomer(data.customer_id, conn);
      const reminderFlags = resolveReminderFlags(data, {
        before: !previous.trusted_student,
        after: true,
      });
      const createdAt = nowIso(this.tz);
      const [res] = await conn.execute<ResultSetHeader>(
        `INSERT INTO recurring_lesson_series
          (lead_id, product_key, weekday, event_time, duration_minutes, location, price_ils,
           start_date, end_date, notes, payment_reminders_enabled,
           payment_reminder_before_enabled, payment_reminder_after_enabled,
           active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NULL)`,
        [
          data.customer_id,
          productKey,
          weekday,
          data.event_time ?? null,
          data.duration_minutes ?? 45,
          data.location ?? "",
          data.price_ils ?? null,
          data.start_date,
          data.end_date ?? null,
          data.notes ?? "",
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
      );
      const customer = await this.getCustomer(data.customer_id, conn);
      return { series, performances, customer };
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
      const nextReminders = resolveReminderFlags(data, {
        before: current.payment_reminder_before_enabled ?? current.payment_reminders_enabled,
        after: current.payment_reminder_after_enabled ?? current.payment_reminders_enabled,
      });

      const updatedAt = nowIso(this.tz);
      await conn.execute(
        `UPDATE recurring_lesson_series
         SET product_key = ?, weekday = ?, event_time = ?, duration_minutes = ?,
             location = ?, price_ils = ?, start_date = ?, end_date = ?, notes = ?,
             payment_reminders_enabled = ?, payment_reminder_before_enabled = ?,
             payment_reminder_after_enabled = ?, updated_at = ?
         WHERE id = ?`,
        [
          nextProductKey,
          nextWeekday,
          nextTime,
          nextDuration,
          nextLocation,
          nextPrice,
          nextStartDate,
          nextEndDate,
          nextNotes,
          nextReminders.combined ? 1 : 0,
          nextReminders.before ? 1 : 0,
          nextReminders.after ? 1 : 0,
          updatedAt,
          seriesId,
        ],
      );

      // Select unmodified future unpaid scheduled occurrences from fromDate onward,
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
           AND p.status = 'scheduled'
           AND p.payment_status = 'unpaid'
           AND (p.series_exception = 0 OR p.event_date = ?)
         ORDER BY p.event_date ASC`,
        [seriesId, fromDate, fromDate],
      );

      const previousSnapshots = new Map<number, Performance>();
      const updatedIds: number[] = [];
      const removedPerformances: Performance[] = [];

      for (const row of rows) {
        const prev = rowToPerformance(row);
        const shiftedDate = dayDelta !== 0 ? shiftIsoDate(prev.event_date, dayDelta) : prev.event_date;

        // If new end_date truncates this occurrence, cancel it.
        if (nextEndDate && shiftedDate > nextEndDate) {
          await conn.execute(
            "UPDATE performances SET status = 'canceled', updated_at = ? WHERE id = ?",
            [updatedAt, prev.id],
          );
          removedPerformances.push(prev);
          continue;
        }

        previousSnapshots.set(prev.id, prev);
        await conn.execute(
          `UPDATE performances
           SET product_key = ?, event_date = ?, series_original_date = ?, series_exception = 0,
               event_time = ?, duration_minutes = ?, location = ?, price_ils = ?, notes = ?,
               payment_reminders_enabled = ?, payment_reminder_before_enabled = ?,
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
            nextNotes,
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
      const newlyMaterialized = await this.materializeSeriesInConn(
        series,
        materializeStart,
        horizonEnd,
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
   * "Cancel this occurrence onwards": ends the series before `fromDate`, cancels all future
   * unpaid (and auto-consumed prepaid bundle) scheduled occurrences on or after `fromDate`,
   * refunds canceled bundle credits back to the student, and keeps individually paid/completed history intact.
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
           AND p.status = 'scheduled'
           AND (p.payment_status = 'unpaid' OR (p.payment_status = 'paid' AND p.payment_source = 'bundle'))
         ORDER BY p.event_date ASC`,
        [seriesId, fromDate],
      );

      const canceledPerformances: Performance[] = [];
      let refundedCredits = 0;
      for (const row of rows) {
        const perf = rowToPerformance(row);
        if (perf.payment_status === "paid" && perf.payment_source === "bundle") {
          refundedCredits += 1;
          await conn.execute(
            `UPDATE performances
             SET status = 'canceled',
                 payment_status = 'unpaid',
                 payment_source = 'none',
                 paid_at = NULL,
                 sumit_doc_id = NULL,
                 sumit_doc_number = NULL,
                 sheet_consolidated_by_doc_id = NULL,
                 updated_at = ?
             WHERE id = ?`,
            [updatedAt, row.id],
          );
        } else {
          await conn.execute(
            "UPDATE performances SET status = 'canceled', updated_at = ? WHERE id = ?",
            [updatedAt, row.id],
          );
        }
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
      sumit_doc_id?: number | null;
      sumit_doc_number?: number | null;
      sheet_consolidated_by_doc_id?: number | null;
      clear_payment_links?: boolean;
    },
    conn?: PoolConnection,
  ): Promise<Performance> {
    const q = conn ?? this.pool;
    const updatedAt = nowIso(this.tz);
    if (data.clear_payment_links || data.payment_status !== "paid") {
      await q.execute(
        `UPDATE performances
         SET payment_status = ?,
             payment_source = ?,
             paid_at = ?,
             sumit_doc_id = NULL,
             sumit_doc_number = NULL,
             sheet_consolidated_by_doc_id = NULL,
             updated_at = ?
         WHERE id = ?`,
        [data.payment_status, data.payment_source, data.paid_at, updatedAt, performanceId],
      );
    } else {
      await q.execute(
        `UPDATE performances
         SET payment_status = ?,
             payment_source = ?,
             paid_at = ?,
             sumit_doc_id = COALESCE(?, sumit_doc_id),
             sumit_doc_number = COALESCE(?, sumit_doc_number),
             sheet_consolidated_by_doc_id = COALESCE(?, sheet_consolidated_by_doc_id),
             updated_at = ?
         WHERE id = ?`,
        [
          data.payment_status,
          data.payment_source,
          data.paid_at,
          data.sumit_doc_id ?? null,
          data.sumit_doc_number ?? null,
          data.sheet_consolidated_by_doc_id ?? null,
          updatedAt,
          performanceId,
        ],
      );
    }
    return this.getPerformance(performanceId, conn);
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
  ): Promise<Performance> {
    const now = nowIso(this.tz);
    const col =
      phase === "before" ? "payment_reminder_before_sent_at" : "payment_reminder_after_sent_at";
    await this.pool.execute(`UPDATE performances SET ${col} = ?, updated_at = ? WHERE id = ?`, [
      now,
      now,
      performanceId,
    ]);
    await this.pool.execute(
      `INSERT INTO whatsapp_reminder_attempts (performance_id, phase, attempt_count, status, last_error, next_retry_at, updated_at)
       VALUES (?, ?, 1, 'sent', '', NULL, ?)
       ON DUPLICATE KEY UPDATE status = 'sent', last_error = '', next_retry_at = NULL, updated_at = VALUES(updated_at)`,
      [performanceId, phase, now],
    );
    return this.getPerformance(performanceId);
  }

  async clearPerformanceReminderSent(
    performanceId: number,
    phase: "before" | "after",
  ): Promise<void> {
    const now = nowIso(this.tz);
    const col =
      phase === "before" ? "payment_reminder_before_sent_at" : "payment_reminder_after_sent_at";
    await this.pool.execute(`UPDATE performances SET ${col} = NULL, updated_at = ? WHERE id = ?`, [
      now,
      performanceId,
    ]);
  }

  async dismissPerformanceReminder(performanceId: number): Promise<Performance> {
    const now = nowIso(this.tz);
    await this.pool.execute(
      "UPDATE performances SET payment_reminder_dismissed_at = ?, updated_at = ? WHERE id = ?",
      [now, now, performanceId],
    );
    await this.pool.execute("DELETE FROM whatsapp_reminder_attempts WHERE performance_id = ?", [
      performanceId,
    ]);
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

  /**
   * Lists non-canceled events eligible to have their initial "טרם" row added to the Income Sheet:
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
         AND p.payment_status = 'unpaid'
         AND p.sheet_synced_at IS NULL
         AND p.sheet_consolidated_by_doc_id IS NULL
         AND (p.series_id IS NULL OR p.event_date <= ?)
       ORDER BY p.event_date ASC, p.id ASC`,
      [rollingWindowEndIso],
    );
    return rows.map(rowToPerformance);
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
           payment_reminder_dismissed_at = NULL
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
      "SELECT MAX(doc_id) AS max_id FROM sumit_receipts",
    );
    return Number(rows[0]?.max_id ?? 0);
  }

  async insertSumitReceipt(data: SumitReceiptInsertData, conn?: PoolConnection): Promise<SumitReceiptRecord> {
    const q = conn ?? this.pool;
    const createdAt = nowIso(this.tz);
    await q.execute(
      `INSERT INTO sumit_receipts
        (doc_id, doc_number, doc_date, customer_name, customer_phone, customer_email, description,
         total_agorot, doc_type, is_credit, items_json, status, matched_customer_id,
         matched_performance_ids_json, ai_suggestion_json, resolution_note, sheet_synced_at,
         created_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        data.doc_id,
        data.doc_number,
        data.doc_date,
        data.customer_name,
        data.customer_phone,
        data.customer_email,
        data.description,
        data.total_agorot,
        data.doc_type,
        data.is_credit ? 1 : 0,
        JSON.stringify(data.items),
        data.status,
        data.matched_customer_id,
        JSON.stringify(data.matched_performance_ids),
        data.ai_suggestion ? JSON.stringify(data.ai_suggestion) : null,
        data.resolution_note,
        data.sheet_synced_at,
        createdAt,
        data.resolved_at,
      ],
    );
    const inserted = await this.getSumitReceipt(data.doc_id, conn);
    if (!inserted) throw new ApiError("שמירת הקבלה נכשלה", 500);
    return inserted;
  }

  async updateSumitReceiptResolution(
    docId: number,
    data: {
      status: SumitReceiptStatus;
      matched_customer_id?: number | null;
      matched_performance_ids?: number[];
      resolution_note?: string;
      sheet_synced_at?: string | null;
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
           sheet_synced_at = COALESCE(?, sheet_synced_at),
           resolved_at = ?
       WHERE doc_id = ?`,
      [
        data.status,
        data.matched_customer_id ?? null,
        JSON.stringify(data.matched_performance_ids ?? []),
        data.resolution_note ?? "",
        data.sheet_synced_at ?? null,
        resolvedAt,
        docId,
      ],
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
    meta?: MessageLogMetadata,
  ): Promise<void> {
    const q = conn ?? this.pool;
    await q.execute(
      `INSERT INTO message_log
        (lead_id, channel, subject, body, mode, error, sent_at,
         direction, delivery_status, external_id, provider_message_id, wamid, performance_id, reminder_phase)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        customerId,
        channel,
        subject,
        body,
        mode,
        error,
        nowIso(this.tz),
        meta?.direction ?? "outbound",
        meta?.delivery_status ?? null,
        meta?.external_id ?? null,
        meta?.provider_message_id ?? null,
        meta?.wamid ?? null,
        meta?.performance_id ?? null,
        meta?.reminder_phase ?? null,
      ],
    );
  }

  async getMessageLog(customerId: number): Promise<MessageLogEntry[]> {
    const [rows] = await this.pool.query<MessageLogRow[]>(
      "SELECT * FROM message_log WHERE lead_id = ? ORDER BY id DESC",
      [customerId],
    );
    return rows.map(rowToMessageLog);
  }

  async hasMessageLogByWamid(wamid: string): Promise<boolean> {
    if (!wamid) return false;
    const [rows] = await this.pool.query<Array<RowDataPacket & { id: number }>>(
      "SELECT id FROM message_log WHERE wamid = ? LIMIT 1",
      [wamid],
    );
    return rows.length > 0;
  }

  async updateWhatsappMessageStatus(update: {
    providerMessageId?: string | null;
    wamid?: string | null;
    externalId?: string | null;
    status: WhatsappDeliveryStatus;
    error?: string;
  }): Promise<MessageLogEntry | null> {
    const clauses: string[] = [];
    const params: string[] = [];
    if (update.providerMessageId) {
      clauses.push("provider_message_id = ?");
      params.push(update.providerMessageId);
    }
    if (update.wamid) {
      clauses.push("wamid = ?");
      params.push(update.wamid);
    }
    if (update.externalId) {
      clauses.push("external_id = ?");
      params.push(update.externalId);
    }
    if (clauses.length === 0) return null;

    const [rows] = await this.pool.query<MessageLogRow[]>(
      `SELECT * FROM message_log WHERE channel = 'whatsapp' AND (${clauses.join(" OR ")}) ORDER BY id DESC LIMIT 1`,
      params,
    );
    const matched = rows[0];
    if (!matched) return null;

    const statusRank = (s: string | null | undefined): number => {
      switch (s) {
        case "accepted":
          return 1;
        case "sent":
          return 2;
        case "delivered":
          return 3;
        case "read":
          return 4;
        case "failed":
          return 2;
        default:
          return 0;
      }
    };
    const currentStatus = (matched.delivery_status ?? null) as WhatsappDeliveryStatus | null;
    const isOutOfOrderRegression =
      currentStatus !== null &&
      (update.status === "failed"
        ? currentStatus === "delivered" || currentStatus === "read"
        : statusRank(update.status) < statusRank(currentStatus));
    const effectiveStatus = isOutOfOrderRegression ? currentStatus : update.status;

    const nextMode: MessageMode = effectiveStatus === "failed" ? "failed" : matched.mode;
    const nextError = effectiveStatus === "failed" ? (update.error ?? matched.error) : matched.error;
    const nextWamid = update.wamid || matched.wamid || null;

    await this.pool.execute(
      `UPDATE message_log
       SET delivery_status = ?, mode = ?, error = ?, wamid = ?
       WHERE id = ?`,
      [effectiveStatus, nextMode, nextError, nextWamid, matched.id],
    );
    return rowToMessageLog({
      ...matched,
      delivery_status: effectiveStatus,
      mode: nextMode,
      error: nextError,
      wamid: nextWamid,
    });
  }

  async recordWebhookEventOnce(eventId: string, eventType: string): Promise<boolean> {
    const [res] = await this.pool.execute<ResultSetHeader>(
      "INSERT IGNORE INTO whatsapp_webhook_events (event_id, event_type, received_at) VALUES (?, ?, ?)",
      [eventId, eventType, nowIso(this.tz)],
    );
    return res.affectedRows === 1;
  }

  /** Matches CRM customers whose normalized `phone` or `payer_phone` equals `phoneDigits` (digits-only E.164). */
  async findCustomersByPhoneDigits(phoneDigits: string): Promise<Customer[]> {
    const target = normalizePhoneForWa(phoneDigits);
    if (!target || target.length < 8) return [];
    const all = await this.listCustomers();
    const matched = all.filter((c) => {
      const p1 = c.phone ? normalizePhoneForWa(c.phone) : "";
      const p2 = c.payer_phone ? normalizePhoneForWa(c.payer_phone) : "";
      return p1 === target || p2 === target;
    });
    // Prefer active/non-irrelevant records first if multiple customers share a parent payer phone.
    const active = matched.filter((c) => c.status !== "irrelevant");
    return active.length > 0 ? active : matched;
  }

  async listWhatsappReminderAttempts(): Promise<WhatsappReminderAttempt[]> {
    const [rows] = await this.pool.query<WhatsappReminderAttemptRow[]>(
      "SELECT * FROM whatsapp_reminder_attempts",
    );
    return rows.map(rowToWhatsappAttempt);
  }

  async getWhatsappReminderAttempt(
    performanceId: number,
    phase: PaymentReminderPhase,
  ): Promise<WhatsappReminderAttempt | null> {
    const [rows] = await this.pool.query<WhatsappReminderAttemptRow[]>(
      "SELECT * FROM whatsapp_reminder_attempts WHERE performance_id = ? AND phase = ?",
      [performanceId, phase],
    );
    return rows[0] ? rowToWhatsappAttempt(rows[0]) : null;
  }

  async upsertWhatsappReminderAttempt(data: {
    performance_id: number;
    phase: PaymentReminderPhase;
    attempt_count: number;
    status: WhatsappReminderAttemptStatus;
    last_error: string;
    next_retry_at: string | null;
  }): Promise<WhatsappReminderAttempt> {
    const now = nowIso(this.tz);
    await this.pool.execute(
      `INSERT INTO whatsapp_reminder_attempts
        (performance_id, phase, attempt_count, status, last_error, next_retry_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         attempt_count = VALUES(attempt_count),
         status = VALUES(status),
         last_error = VALUES(last_error),
         next_retry_at = VALUES(next_retry_at),
         updated_at = VALUES(updated_at)`,
      [
        data.performance_id,
        data.phase,
        data.attempt_count,
        data.status,
        data.last_error,
        data.next_retry_at,
        now,
      ],
    );
    return {
      ...data,
      updated_at: now,
    };
  }

  async notify(
    customerId: number | null,
    kind: NotificationKind,
    text: string,
    conn?: PoolConnection,
  ): Promise<void> {
    const q = conn ?? this.pool;
    await q.execute(
      "INSERT INTO notifications (lead_id, kind, text, created_at, is_read) VALUES (?, ?, ?, ?, 0)",
      [customerId, kind, text, nowIso(this.tz)],
    );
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
}
