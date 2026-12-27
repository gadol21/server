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
export type MessageDirection = "outbound" | "inbound" | "outbound_app";
export type WhatsappDeliveryStatus = "accepted" | "sent" | "delivered" | "read" | "failed";
export type WhatsappMode = "real" | "simulated";
export type WhatsappTemplateSlot =
  | "payment_link"
  | "payment_reminder_before"
  | "payment_reminder_after";
export type WhatsappTemplateVarKey =
  | "first_name"
  | "event_title"
  | "date"
  | "price"
  | "payment_link";

export interface MessageLogEntry {
  id: number;
  customer_id: number;
  channel: MessageChannel;
  subject: string;
  body: string;
  mode: MessageMode;
  error: string;
  sent_at: string;
  direction?: MessageDirection;
  delivery_status?: WhatsappDeliveryStatus | null;
  external_id?: string | null;
  provider_message_id?: string | null;
  wamid?: string | null;
  performance_id?: number | null;
  reminder_phase?: PaymentReminderPhase | "payment_link" | null;
}

export const PRODUCT_KINDS = ["performance", "lesson"] as const;
export type ProductKind = (typeof PRODUCT_KINDS)[number];

export const EVENT_KINDS = ["performance", "lesson"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export const PERFORMANCE_STATUSES = ["scheduled", "completed", "canceled"] as const;
export type PerformanceStatus = (typeof PERFORMANCE_STATUSES)[number];

export const PAYMENT_STATUSES = ["unpaid", "paid", "waived"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const PAYMENT_SOURCES = ["none", "sumit", "manual", "manual_cash", "bundle"] as const;
export type PaymentSource = (typeof PAYMENT_SOURCES)[number];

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
  paid_at?: string | null;
  sumit_doc_id?: number | null;
  sumit_doc_number?: number | null;
  payment_link_sent_at?: string | null;
  payment_reminder_before_sent_at?: string | null;
  payment_reminder_after_sent_at?: string | null;
  payment_reminder_dismissed_at?: string | null;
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

export interface RecurringLessonSeries {
  id: number;
  customer_id: number;
  customer_name: string;
  product_key: string | null;
  weekday: number; // 0 = Sunday .. 6 = Saturday
  event_time: string | null;
  duration_minutes: number;
  location: string;
  price_ils: number | null;
  start_date: string;
  end_date: string | null;
  notes: string;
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
  customer_id: number;
  customer_name: string;
  customer_phone: string;
  event_kind: EventKind;
  event_title: string;
  event_date: string;
  event_time: string | null;
  price_ils: number | null;
  phase: PaymentReminderPhase;
  payment_link: string;
  message_text: string;
  whatsapp_url: string | null;
  delivery_mode: "manual_whatsapp" | "whatsapp_business_api";
  whatsapp_mode?: WhatsappMode;
  can_send_via_api?: boolean;
  api_missing_fields?: string[];
  api_template_name?: string;
  api_template_language?: string;
  api_template_params?: string[];
  api_preview_text?: string;
  last_delivery_status?: WhatsappDeliveryStatus | null;
  last_delivery_error?: string | null;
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
  whatsapp_mode?: WhatsappMode;
  can_send_via_api?: boolean;
  api_missing_fields?: string[];
  api_template_name?: string;
  api_template_language?: string;
  api_template_params?: string[];
  api_preview_text?: string;
}

export interface YCloudTemplateRecord {
  waba_id: string;
  name: string;
  language: string;
  category: string;
  status: string;
  reason?: string;
  body_text: string;
  placeholder_count: number;
}

export interface YCloudTemplatesListResponse {
  whatsapp_mode: WhatsappMode;
  waba_id: string;
  templates: YCloudTemplateRecord[];
}

export interface WhatsappApiSendResult {
  mode: "sent" | "simulated";
  delivery_status: WhatsappDeliveryStatus;
  provider_message_id: string | null;
  wamid: string | null;
  external_id: string;
  template_name: string;
  template_language: string;
  preview_text: string;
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

export interface SumitAiSuggestion {
  action: SumitAiAction;
  customer_id: number | null;
  performance_ids: number[];
  bundle_lesson_count: number | null;
  confidence: "high" | "medium" | "low";
  reason: string;
  sheet_title?: string;
}

export interface SumitReceiptRecord {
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

export type NotificationKind =
  | "followup_sent"
  | "followup_manual"
  | "error"
  | "sumit_matched"
  | "sumit_review"
  | "sumit_refund"
  | "calendar_sync"
  | "calendar_warning"
  | "whatsapp_sent"
  | "whatsapp_warning";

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
  whatsapp_auto_reminders_enabled?: boolean;
  whatsapp_auto_reminders_enabled_at?: string | null;
  whatsapp_send_start_time?: string;
  whatsapp_send_end_time?: string;
  whatsapp_skip_shabbat?: boolean;
  whatsapp_friday_cutoff_time?: string;
  whatsapp_template_payment_link_name?: string;
  whatsapp_template_payment_link_lang?: string;
  whatsapp_template_payment_link_vars?: WhatsappTemplateVarKey[];
  whatsapp_template_before_name?: string;
  whatsapp_template_before_lang?: string;
  whatsapp_template_before_vars?: WhatsappTemplateVarKey[];
  whatsapp_template_after_name?: string;
  whatsapp_template_after_lang?: string;
  whatsapp_template_after_vars?: WhatsappTemplateVarKey[];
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
  whatsapp_mode?: WhatsappMode;
  whatsapp_from?: string;
  whatsapp_auto_reminders_enabled?: boolean;
}

export interface AppStateResponse {
  customers: Customer[];
  performances?: Performance[];
  recurring_series?: RecurringLessonSeries[];
  payment_reminders?: PaymentReminderItem[];
  pending_sumit_receipts?: SumitReceiptRecord[];
  notifications: NotificationItem[];
  config: AppConfigSummary;
}

export interface SettingsResponse {
  settings: BusinessSettings;
  products: ProductConfig[];
  statuses: StatusConfig[];
  email_mode: EmailMode;
  smtp_from: string;
  whatsapp_mode?: WhatsappMode;
  whatsapp_from?: string;
  whatsapp_webhook_configured?: boolean;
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
