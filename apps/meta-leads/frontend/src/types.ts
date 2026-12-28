export interface Field {
  name: string;
  label: string;
  value: string;
}

export type StageColor = "blue" | "amber" | "green" | "slate" | "rose" | "violet" | "teal";

export interface Stage {
  id: string;
  name: string;
  color: StageColor;
  description?: string | null;
}

export type CapiSyncStatus = "pending" | "sent" | "failed";

export interface CapiSyncState {
  status: CapiSyncStatus;
  event_name: string;
  updated_at: string;
  error?: string | null;
}

export interface LeadSummary {
  id: string;
  title: string;
  created_time: string;
  page_id?: string | null;
  form_name?: string | null;
  campaign_name?: string | null;
  platform?: string | null;
  /** The ad's name, or its id when the name is unknown. */
  ad?: string | null;
  is_organic?: boolean | null;
  stage_id?: string;
  capi_sync?: CapiSyncState | null;
}

export interface Disclaimer {
  key: string;
  checked: boolean;
}

export type LeadSource = "webhook" | "sync";

export interface Lead extends LeadSummary {
  fields: Field[];
  form_id?: string;
  ad_id?: string;
  ad_name?: string;
  adset_id?: string;
  adset_name?: string;
  campaign_id?: string;
  partner_name?: string;
  disclaimers?: Disclaimer[];
  fetch_error?: string;
  stage_updated_at?: string | null;
  source: LeadSource;
  received_at: string;
}

export interface PageInfo {
  id: string;
  name: string;
  capiEnabled?: boolean;
  crmUrl?: string | null;
}

export interface AppConfig {
  vapidPublicKey: string | null;
  pushEnabled: boolean;
  metaConfigured: boolean;
  capiEnabled?: boolean;
  capiDelaySecs?: number;
  crmUrl?: string | null;
  pages: PageInfo[];
  stages?: Stage[];
}

export interface StageUpdateResponse {
  lead: Lead;
  capi_queued: boolean;
  capi_delay_secs?: number;
}

export interface StagesUpdateResponse {
  stages: Stage[];
  reassigned: number;
}

export interface DeleteLeadResponse {
  ok: boolean;
  meta_deletion: "deleted" | "not_found" | "refused" | "skipped";
  meta_error?: string | null;
}

/** Messages the service worker posts to open pages. */
export type WorkerMessage = { type: "open"; url: string } | { type: "new-lead"; leadId?: string };

export function isWorkerMessage(data: unknown): data is WorkerMessage {
  if (typeof data !== "object" || data === null) return false;
  const m = data as Record<string, unknown>;
  return (m.type === "open" && typeof m.url === "string") || m.type === "new-lead";
}

/** What an import did; mirrors the backend's `Report`. */
export interface ImportReport {
  added: number;
  refreshed: number;
  removed: number;
  skipped_forms: number;
  unverified: number;
}
