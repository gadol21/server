export type CustomerStatus = string;

export interface StatusConfig {
  key: string;
  label: string;
  sort_order: number;
}

export const FIELD_LABELS = {
  full_name: "שם איש קשר",
  first_name: "שם פרטי",
  last_name: "שם משפחה",
  role: "תפקיד",
  organization: "ארגון / מוסד",
  phone: "טלפון",
  email: "אימייל",
  city: "עיר / יישוב",
  notes: "הערות",
  ignore: "התעלם",
} as const;

export type ImportField = keyof typeof FIELD_LABELS;

export interface Customer {
  id: number;
  full_name: string;
  role: string;
  id_number: string;
  phone: string;
  email: string;
  address: string;
  city: string;
  region: string;
  organization: string;
  status: CustomerStatus;
  products: string[];
  next_contact_date: string | null;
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
  lesson_default_price_ils?: number | null;
  lesson_default_location?: string;
  prepaid_lesson_credits?: number;
  trusted_student?: boolean;
  sumit_customer_id?: number | null;
}

export const MANUAL_ACTIVITY_KINDS = ["note", "call", "meeting", "quote"] as const;
export type ManualActivityKind = (typeof MANUAL_ACTIVITY_KINDS)[number];
export type SystemActivityKind = "status_change" | "next_contact_change";
export type ActivityKind = ManualActivityKind | SystemActivityKind;

export function isManualActivityKind(kind: string): kind is ManualActivityKind {
  return (MANUAL_ACTIVITY_KINDS as readonly string[]).includes(kind);
}

export interface CustomerActivity {
  id: number;
  customer_id: number;
  kind: ActivityKind;
  content: string;
  amount_ils: number | null;
  metadata: Record<string, string | null>;
  created_at: string;
  updated_at: string | null;
}

export type MessageChannel = "whatsapp" | "email" | "followup";
export type MessageMode = "sent" | "simulated" | "failed" | "opened";

export interface MessageLogEntry {
  id: number;
  customer_id: number;
  channel: MessageChannel;
  subject: string;
  body: string;
  mode: MessageMode;
  error: string;
  sent_at: string;
}

export const PRODUCT_KINDS = ["performance", "lesson"] as const;
export type ProductKind = (typeof PRODUCT_KINDS)[number];

export const EVENT_KINDS = ["performance", "lesson"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export const PERFORMANCE_STATUSES = ["scheduled", "completed", "canceled"] as const;
export type PerformanceStatus = (typeof PERFORMANCE_STATUSES)[number];

export const PAYMENT_STATUSES = ["unpaid", "partially_paid", "paid"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const PAYMENT_SOURCES = ["none", "sumit", "manual", "manual_cash", "bundle"] as const;
export type PaymentSource = (typeof PAYMENT_SOURCES)[number];

export const RELATIVE_PAYMENT_TERMS = [
  "same_day",
  "end_of_month",
  "net_15",
  "net_30",
  "net_45",
  "net_60",
] as const;
export type RelativePaymentTerms = (typeof RELATIVE_PAYMENT_TERMS)[number];

export const PAYMENT_TERMS = [
  "same_day",
  "end_of_month",
  "net_15",
  "net_30",
  "net_45",
  "net_60",
  "specific_date",
  "installments",
] as const;
export type PaymentTerms = (typeof PAYMENT_TERMS)[number];

export interface PaymentInstallment {
  id: number;
  performance_id: number;
  due_date: string;
  amount_ils: number;
  label: string;
  payment_status: PaymentStatus;
  payment_source: PaymentSource;
  paid_at: string | null;
  sumit_doc_id: number | null;
  sumit_doc_number: number | null;
  reminder_after_sent_at: string | null;
  reminder_dismissed_at: string | null;
  reminder_snoozed_until: string | null;
  sheet_synced_at?: string | null;
  sheet_row_tab?: string | null;
  sheet_row_customer?: string | null;
  sheet_row_date?: string | null;
  sheet_row_title?: string | null;
}

export interface PaymentInstallmentInput {
  id?: number;
  due_date: string;
  amount_ils: number;
  label?: string;
}

export interface PerformancePaymentEntry {
  doc_id: number;
  doc_number: number | null;
  amount_ils: number;
  paid_at: string;
  payment_source: PaymentSource;
}

export interface Performance {
  id: number;
  customer_id: number;
  customer_name: string;
  customer_organization: string;
  customer_phone: string;
  customer_payer_name?: string;
  customer_payer_phone?: string;
  customer_payer_email?: string;
  product_key: string | null;
  event_kind?: EventKind;
  event_date: string;
  event_time: string | null;
  duration_minutes: number;
  location: string;
  price_ils: number | null;
  status: PerformanceStatus;
  notes: string;
  google_event_id: string | null;
  google_synced_at: string | null;
  reminder_sent_at: string | null;
  thank_you_sent_at: string | null;
  skip_automations: boolean;
  series_id?: number | null;
  series_original_date?: string | null;
  series_exception?: boolean;
  payment_status?: PaymentStatus;
  payment_source?: PaymentSource;
  payment_terms?: PaymentTerms;
  payment_due_date?: string | null;
  payment_installments?: PaymentInstallment[];
  paid_at?: string | null;
  paid_amount_ils?: number;
  partial_payments?: PerformancePaymentEntry[];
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
  payment_reminders_enabled?: boolean;
  payment_reminder_before_enabled?: boolean;
  payment_reminder_after_enabled?: boolean;
  sheet_synced_at?: string | null;
  sheet_row_tab?: string | null;
  sheet_row_customer?: string | null;
  sheet_row_date?: string | null;
  sheet_row_title?: string | null;
  sheet_consolidated_by_doc_id?: number | null;
  created_at: string;
  updated_at: string | null;
}

export const RECURRENCE_INTERVAL_WEEKS = [1, 2] as const;
export type RecurrenceIntervalWeeks = (typeof RECURRENCE_INTERVAL_WEEKS)[number];

export function normalizeRecurrenceIntervalWeeks(value: unknown): RecurrenceIntervalWeeks {
  return value === 2 || value === "2" ? 2 : 1;
}

export interface RecurringLessonSeries {
  id: number;
  customer_id: number;
  customer_name: string;
  product_key: string | null;
  weekday: number; // 0 = Sunday .. 6 = Saturday
  interval_weeks?: RecurrenceIntervalWeeks; // 1 = weekly (default), 2 = every two weeks
  anchor_date?: string | null;
  event_time: string | null;
  duration_minutes: number;
  location: string;
  price_ils: number | null;
  start_date: string;
  end_date: string | null;
  notes: string;
  payment_terms?: PaymentTerms;
  payment_reminders_enabled: boolean;
  payment_reminder_before_enabled?: boolean;
  payment_reminder_after_enabled?: boolean;
  active: boolean;
  created_at: string;
  updated_at: string | null;
}

export type PaymentReminderPhase = "before" | "after";

export interface PaymentReminderItem {
  performance_id: number;
  installment_id?: number | null;
  installment_index?: number | null;
  installment_count?: number | null;
  installment_label?: string;
  customer_id: number;
  customer_name: string;
  customer_phone: string;
  event_kind: EventKind;
  event_title: string;
  event_date: string;
  event_time: string | null;
  price_ils: number | null;
  payment_terms?: PaymentTerms;
  payment_due_date?: string;
  phase: PaymentReminderPhase;
  payment_link: string;
  message_text: string;
  whatsapp_url: string | null;
  delivery_mode: "manual_whatsapp" | "whatsapp_business_api";
}

export interface PaymentLinkPreviewResponse {
  performance_id: number;
  customer_id: number;
  customer_name: string;
  phone: string;
  payment_link: string;
  text: string;
  url: string | null;
  delivery_mode: "manual_whatsapp" | "whatsapp_business_api";
}

export interface SumitReceiptItem {
  name: string;
  quantity: number;
  total: number;
  business_id?: number | null;
}

export const SUMIT_RECEIPT_STATUSES = [
  "auto_matched",
  "pending_review",
  "approved",
  "appended_to_sheet",
  "ignored",
  "refund_notice",
] as const;
export type SumitReceiptStatus = (typeof SUMIT_RECEIPT_STATUSES)[number];

export type SumitAiAction = "match_events" | "prepaid_bundle" | "append_sheet" | "ignore";
export type ReceiptResolutionAction = SumitAiAction | "partial_payment";

export interface SumitAiSuggestion {
  action: SumitAiAction;
  customer_id: number | null;
  performance_ids: number[];
  installment_id?: number | null;
  bundle_lesson_count: number | null;
  confidence: "high" | "medium" | "low";
  reason: string;
  sheet_title?: string;
}

export type ManualReceiptSuggestionSource = "deterministic" | "ai" | "none";

export interface ManualReceiptSuggestionResponse {
  suggestion: SumitAiSuggestion | null;
  source: ManualReceiptSuggestionSource;
  warning?: string;
}

export const RECEIPT_SOURCES = ["sumit", "manual"] as const;
export type ReceiptSource = (typeof RECEIPT_SOURCES)[number];

export const MANUAL_PAYMENT_METHODS = ["cash", "bank_transfer", "bit_paybox", "other"] as const;
export type ManualPaymentMethod = (typeof MANUAL_PAYMENT_METHODS)[number];

/**
 * Positive safe-integer base for synthetic manual receipt `doc_id`s so they never collide with
 * Sumit document IDs while remaining valid positive integers across all API/MCP endpoints.
 */
export const MANUAL_RECEIPT_DOC_ID_BASE = 900_000_000_000_000;

/** Sumit DocumentType enum value for חשבון/קבלה (InvoiceAndReceipt — used for VAT-exempt itemized receipts). */
export const SUMIT_DOC_TYPE_INVOICE_RECEIPT = 1 as const;

/** Sumit DocumentType enum value for דרישת תשלום (PaymentRequest). */
export const SUMIT_DOC_TYPE_PAYMENT_REQUEST = 13 as const;

export const SUMIT_ISSUE_DOCUMENT_TYPES = ["payment_request", "receipt"] as const;
export type SumitIssueDocumentType = (typeof SUMIT_ISSUE_DOCUMENT_TYPES)[number];

export const SUMIT_LINE_MODES = ["per_event", "consolidated"] as const;
export type SumitLineMode = (typeof SUMIT_LINE_MODES)[number];

export const SUMIT_PAYMENT_METHODS = [
  "bank_transfer",
  "bit_paybox",
  "cash",
  "credit_card",
  "cheque",
  "other",
] as const;
export type SumitPaymentMethod = (typeof SUMIT_PAYMENT_METHODS)[number];

export interface SumitProductSummary {
  name: string;
  business_id: number | null;
  category_id: number | null;
}

export interface SumitProductsResponse {
  configured: boolean;
  calls_this_month: number;
  monthly_limit: number;
  products: SumitProductSummary[];
}

export interface SumitCustomerSummary {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  company_number: string | null;
}

export interface SumitCustomersResponse {
  configured: boolean;
  calls_this_month: number;
  monthly_limit: number;
  updated_at: string | null;
  customers: SumitCustomerSummary[];
}

export interface SumitCustomerMatchSuggestion {
  customer: SumitCustomerSummary;
  score: number;
  reasons: string[];
}

export type SumitCustomerLinkStatus =
  | "linked"
  | "suggested_match"
  | "cache_empty"
  | "will_create_new";

export interface SumitDocumentLineItemPreview {
  performance_ids: number[];
  item_name: string;
  description: string;
  quantity: number;
  unit_price_ils: number;
  total_ils: number;
}

export interface SumitDocumentCustomerPreview {
  customer_id: number;
  sumit_customer_id: number | null;
  name: string;
  email: string;
  phone: string;
  company_number: string;
  address: string;
  city: string;
}

export interface SumitDocumentPreviewRequest {
  document_type: SumitIssueDocumentType;
  customer_id: number;
  performance_ids?: number[];
  month?: string;
  from?: string;
  to?: string;
  only_occurred?: boolean;
  only_unpaid?: boolean;
  exclude_already_requested?: boolean;
  line_mode?: SumitLineMode;
  /** Actual payment date (YYYY-MM-DD) for receipts; defaults to today. Document issue date is always today. */
  payment_date?: string;
  due_date?: string | null;
  description?: string;
  payment_request_text?: string;
  payment_method?: SumitPaymentMethod;
  payment_reference?: string;
  send_email?: boolean;
  email_address?: string;
  prepare_whatsapp?: boolean;
  whatsapp_phone?: string;
  customer_name_override?: string;
  customer_id_number_override?: string;
  /** Explicitly link to an existing Sumit customer ID (overrides/saves CRM customer link). */
  sumit_customer_id?: number | null;
  /** Explicitly confirm creating a new Sumit customer even when similar names exist in Sumit. */
  create_new_sumit_customer?: boolean;
  as_draft?: boolean;
}

export interface SumitDocumentPreviewResponse {
  preview_token: string;
  document_type: SumitIssueDocumentType;
  sumit_doc_type: number;
  line_mode: SumitLineMode;
  /** Document issue date — always today in Israel time. */
  document_date: string;
  /** Actual payment date for receipts (drives Income Sheet column A & year tab); null for payment requests. */
  payment_date: string | null;
  due_date: string | null;
  description: string;
  payment_request_text: string;
  as_draft: boolean;
  customer: SumitDocumentCustomerPreview;
  sumit_link: {
    status: SumitCustomerLinkStatus;
    linked_customer: SumitCustomerSummary | null;
    suggested_matches: SumitCustomerMatchSuggestion[];
    cache_updated_at: string | null;
    cached_count: number;
  };
  performances: Array<{
    id: number;
    event_date: string;
    event_time: string | null;
    product_key: string | null;
    product_title: string;
    sumit_item_name: string;
    price_ils: number | null;
    status: PerformanceStatus;
    payment_status: PaymentStatus;
    payment_request_doc_id: number | null;
    payment_request_doc_number: number | null;
    sumit_doc_id: number | null;
    sumit_doc_number: number | null;
  }>;
  lines: SumitDocumentLineItemPreview[];
  total_ils: number;
  original_document_id: number | null;
  original_document_number: number | null;
  payment_method: SumitPaymentMethod | null;
  payment_reference: string;
  delivery: {
    send_email: boolean;
    email_address: string;
    prepare_whatsapp: boolean;
    whatsapp_phone: string;
    whatsapp_preview_text: string;
  };
  warnings: string[];
  blocking_errors: string[];
  sumit_configured: boolean;
}

export interface SumitDocumentIssueRequest extends SumitDocumentPreviewRequest {
  preview_token?: string;
  confirm_duplicate?: boolean;
  lines_override?: Array<{
    item_name: string;
    description?: string;
    quantity: number;
    unit_price_ils: number;
  }>;
}

export interface SumitDocumentIssueResponse {
  doc_id: number;
  doc_number: number | null;
  document_type: SumitIssueDocumentType;
  sumit_doc_type: number;
  is_draft: boolean;
  customer_id: number;
  sumit_customer_id: number | null;
  performance_ids: number[];
  total_ils: number;
  document_date: string;
  payment_date: string | null;
  document_download_url: string | null;
  document_payment_url: string | null;
  email_sent: boolean;
  email_address: string | null;
  whatsapp: {
    prepared: boolean;
    phone: string;
    text: string;
    url: string | null;
  };
  calls_this_month: number;
  monthly_limit: number;
  budget_imported: boolean;
  budget_held: boolean;
  receipt: SumitReceiptRecord | null;
  sheet_warning?: string;
  calendar_warning?: string;
  resolution_warning?: string;
}

export interface SumitReceiptRecord {
  doc_id: number;
  doc_number: number | null;
  doc_date: string;
  /** Optional actual payment date when different from document issue date (drives Sheet tab & Col A). */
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
  created_at: string;
  resolved_at: string | null;
}

export type CustomerTimelineItem =
  | {
      item_type: "activity";
      timestamp: string;
      activity: CustomerActivity;
    }
  | {
      item_type: "message";
      timestamp: string;
      message: MessageLogEntry;
    }
  | {
      item_type: "performance";
      timestamp: string;
      performance: Performance;
    };

export interface CustomerTimelineResponse {
  customer_id: number;
  last_contact_at: string | null;
  items: CustomerTimelineItem[];
}

export const CALENDAR_LESSON_IMPORT_STATUSES = [
  "pending_review",
  "auto_created",
  "approved_created",
  "dismissed",
  "not_lesson",
] as const;
export type CalendarLessonImportStatus = (typeof CALENDAR_LESSON_IMPORT_STATUSES)[number];

export type CalendarLessonMissingField =
  | "customer"
  | "event_date"
  | "event_time"
  | "duration_minutes"
  | "product_key"
  | "price_ils"
  | "ambiguous_customer"
  | "ambiguous_event"
  | "recurring_event"
  | "duplicate_lesson"
  | "ai_error"
  | "create_failed";

export interface CalendarLessonExtraction {
  classification: "lesson" | "not_lesson" | "uncertain";
  confidence: "high" | "medium" | "low";
  customer_id: number | null;
  student_name: string | null;
  student_phone: string | null;
  student_email: string | null;
  product_key: string | null;
  event_date: string | null;
  event_time: string | null;
  duration_minutes: number | null;
  price_ils: number | null;
  location: string;
  notes: string;
  reason: string;
  is_recurring_weekly?: boolean;
  recurrence_interval_weeks?: RecurrenceIntervalWeeks;
  series_end_date?: string | null;
}

export interface CalendarLessonImportRecord {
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
  is_recurring: boolean;
  recurrence_rule: string | null;
  status: CalendarLessonImportStatus;
  extracted: CalendarLessonExtraction | null;
  missing_fields: CalendarLessonMissingField[];
  error_message: string;
  created_performance_id: number | null;
  matched_customer_id: number | null;
  notification_id: number | null;
  created_at: string;
  updated_at: string | null;
  resolved_at: string | null;
}

export type NotificationKind =
  | "followup_sent"
  | "followup_manual"
  | "error"
  | "sumit_matched"
  | "sumit_review"
  | "sumit_refund"
  | "calendar_sync"
  | "calendar_warning"
  | "calendar_lesson_review";

export interface NotificationItem {
  id: number;
  customer_id: number | null;
  kind: NotificationKind;
  text: string;
  created_at: string;
  read: boolean;
}

export interface ProductConfig {
  key: string;
  title: string;
  summary: string;
  videos: string[];
  pdf: string;
  email_subject: string;
  email_body: string;
  sort_order: number;
  kind?: ProductKind;
  default_duration_minutes?: number | null;
  default_price_ils?: number | null;
  payment_link?: string;
  payment_links_by_duration?: Record<string, string>;
  supports_recurrence?: boolean;
  uses_prepaid_credits?: boolean;
  default_payment_terms?: PaymentTerms;
  default_reminder_before?: boolean;
  default_reminder_after?: boolean;
  track_missing_next_event?: boolean;
  sumit_item_name?: string;
}

export interface BusinessSettings {
  business_name: string;
  sender_name: string;
  followup_days: number;
  whatsapp_template: string;
  followup_subject: string;
  followup_body: string;
  payment_link_whatsapp_template?: string;
  payment_reminder_before_template?: string;
  payment_reminder_after_template?: string;
}

export interface RuntimeConfig {
  settings: BusinessSettings;
  products: Record<string, ProductConfig>;
  productOrder: string[];
  statuses: Record<string, StatusConfig>;
  statusOrder: string[];
}

export type EmailMode = "real" | "simulated";

export interface AppConfigProductSummary {
  title: string;
  kind?: ProductKind;
  default_duration_minutes?: number | null;
  default_price_ils?: number | null;
  payment_link?: string;
  payment_links_by_duration?: Record<string, string>;
  supports_recurrence?: boolean;
  uses_prepaid_credits?: boolean;
  default_payment_terms?: PaymentTerms;
  default_reminder_before?: boolean;
  default_reminder_after?: boolean;
  track_missing_next_event?: boolean;
  sumit_item_name?: string;
}

export interface GoogleCalendarSyncResult {
  created: number;
  updated: number;
  deleted: number;
  failed: number;
  total_active: number;
  synced_total: number;
  pulled_updated?: number;
  pulled_canceled?: number;
  pulled_blocked?: number;
  pulled_created?: number;
  pulled_pending_review?: number;
  warning?: string;
}

export interface AppConfigSummary {
  statuses: StatusConfig[];
  products: Record<string, AppConfigProductSummary>;
  followup_days: number;
  email_mode: EmailMode;
  business_name: string;
  income_sheet_configured?: boolean;
  sumit_sync_configured?: boolean;
  google_calendar_configured?: boolean;
  google_calendar_target?: string;
  gemini_configured?: boolean;
  push_enabled?: boolean;
}

export interface AppStateResponse {
  customers: Customer[];
  performances?: Performance[];
  recurring_series?: RecurringLessonSeries[];
  payment_reminders?: PaymentReminderItem[];
  pending_sumit_receipts?: SumitReceiptRecord[];
  pending_calendar_lessons?: CalendarLessonImportRecord[];
  notifications: NotificationItem[];
  config: AppConfigSummary;
}

export interface SettingsResponse {
  settings: BusinessSettings;
  products: ProductConfig[];
  statuses: StatusConfig[];
  email_mode: EmailMode;
  smtp_from: string;
}

export interface EmailPreviewResponse {
  customer_id: number;
  customer_name: string;
  to: string;
  subject: string;
  body: string;
  email_mode: EmailMode;
  followup_days: number;
  product_titles: string[];
}

export interface WhatsappPreviewResponse {
  customer_id: number;
  customer_name: string;
  phone: string;
  phone_digits: string;
  text: string;
  url: string;
  product_key: string;
  product_options: Array<{ key: string; title: string }>;
}

export interface ImportColumnDetail {
  field: ImportField;
  reason: string;
  score: number;
}

export interface ImportCard {
  row: number;
  full_name: string;
  role: string;
  organization: string;
  phone: string;
  email: string;
  city: string;
  region: string;
  notes: string;
  product: string;
  needs_review: boolean;
  matched: string[];
  warnings: string[];
}

export interface ImportPreviewCard extends ImportCard {
  product_title: string;
}

export interface ImportSkippedRow {
  row: number;
  reason: string;
  table?: string;
}

export interface ImportTableDescription {
  index: number;
  name: string;
  has_header: boolean;
  headers: string[];
  fields: ImportField[];
  detail: ImportColumnDetail[];
  row_count: number;
  valid_count: number;
  skipped: ImportSkippedRow[];
  skipped_count: number;
  needs_review: number;
  warning_count: number;
  preview: ImportPreviewCard[];
}

export interface ImportStartResponse {
  import_id: string;
  source: string;
  field_labels: Record<ImportField, string>;
  tables: ImportTableDescription[];
}

export interface ImportPreviewResponse {
  tables: ImportTableDescription[];
}

export interface ImportCommitResponse {
  created: number;
  updated: number;
  unchanged: number;
  needs_review: number;
  skipped: ImportSkippedRow[];
  warnings: number;
  by_product: Record<string, number>;
}

export const PUSH_NOTIFICATION_CATEGORIES = [
  "morning_digest",
  "upcoming_event",
  "payment_reminders",
  "sumit_receipts",
  "calendar_and_followups",
] as const;
export type PushNotificationCategory = (typeof PUSH_NOTIFICATION_CATEGORIES)[number];

export interface PushNotificationPreferences {
  morning_digest_enabled: boolean;
  /** Israel local time in HH:MM format (e.g. "08:30"). */
  morning_digest_time: string;
  upcoming_event_enabled: boolean;
  /** Minutes before a scheduled performance or lesson to send the reminder (15..240). */
  upcoming_event_lead_minutes: number;
  payment_reminders_enabled: boolean;
  /** Israel local time in HH:MM format (e.g. "18:00"). */
  payment_reminders_time: string;
  sumit_receipts_enabled: boolean;
  calendar_and_followups_enabled: boolean;
}

export interface PushSubscriptionSummary {
  id: string;
  device_label: string;
  created_at: string;
  last_seen_at: string;
  last_sent_at: string | null;
  preferences: PushNotificationPreferences;
}

export interface PushConfigResponse {
  enabled: boolean;
  public_key: string | null;
  preferences: PushNotificationPreferences;
  subscriptions: PushSubscriptionSummary[];
  subscriber_count: number;
}

export interface PushNotificationPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
  renotify?: boolean;
  category: PushNotificationCategory | "test";
}

export interface PushTestResponse {
  sent: number;
  failed: number;
  removed: number;
}

