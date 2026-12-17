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

export const PERFORMANCE_STATUSES = ["scheduled", "completed", "canceled"] as const;
export type PerformanceStatus = (typeof PERFORMANCE_STATUSES)[number];

export interface Performance {
  id: number;
  customer_id: number;
  customer_name: string;
  customer_organization: string;
  customer_phone: string;
  product_key: string | null;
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
  created_at: string;
  updated_at: string | null;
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

export type NotificationKind = "followup_sent" | "followup_manual" | "error";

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
}

export interface BusinessSettings {
  business_name: string;
  sender_name: string;
  followup_days: number;
  whatsapp_template: string;
  followup_subject: string;
  followup_body: string;
}

export interface RuntimeConfig {
  settings: BusinessSettings;
  products: Record<string, ProductConfig>;
  productOrder: string[];
  statuses: Record<string, StatusConfig>;
  statusOrder: string[];
}

export type EmailMode = "real" | "simulated";

export interface AppConfigSummary {
  statuses: StatusConfig[];
  products: Record<string, { title: string }>;
  followup_days: number;
  email_mode: EmailMode;
  business_name: string;
}

export interface AppStateResponse {
  customers: Customer[];
  performances?: Performance[];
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
