export const STATUSES = {
  imported: "ליד חדש (יובא מקובץ)",
  new: "פנייה ראשונית",
  offer_sent: "נשלחה הצעה",
  followup: "מעקב",
  closed: "סגור",
  irrelevant: "לא רלוונטי",
} as const;

export type LeadStatus = keyof typeof STATUSES;

export const LEAD_STATUS_LIST = Object.keys(STATUSES) as LeadStatus[];

export const NEW_STATUSES: readonly LeadStatus[] = ["new", "imported"];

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

export interface Lead {
  id: number;
  full_name: string;
  phone: string;
  email: string;
  organization: string;
  status: LeadStatus;
  product: string;
  contact_date: string | null;
  event_date: string | null;
  notes: string;
  followup_due_at: string | null;
  followup_sent_at: string | null;
  created_at: string;
  city: string;
  region: string;
  tags: string;
  source: string;
}

export type MessageChannel = "whatsapp" | "email" | "followup";
export type MessageMode = "sent" | "simulated" | "failed" | "opened";

export interface MessageLogEntry {
  id: number;
  lead_id: number;
  channel: MessageChannel;
  subject: string;
  body: string;
  mode: MessageMode;
  error: string;
  sent_at: string;
}

export type NotificationKind = "followup_sent" | "followup_manual" | "error";

export interface NotificationItem {
  id: number;
  lead_id: number | null;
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
}

export type EmailMode = "real" | "simulated";

export interface AppConfigSummary {
  statuses: Record<LeadStatus, string>;
  products: Record<string, { title: string }>;
  followup_days: number;
  email_mode: EmailMode;
  business_name: string;
}

export interface AppStateResponse {
  leads: Lead[];
  notifications: NotificationItem[];
  config: AppConfigSummary;
}

export interface SettingsResponse {
  settings: BusinessSettings;
  products: ProductConfig[];
  email_mode: EmailMode;
  smtp_from: string;
}

export interface ImportColumnDetail {
  field: ImportField;
  reason: string;
  score: number;
}

export interface ImportCard {
  row: number;
  full_name: string;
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
