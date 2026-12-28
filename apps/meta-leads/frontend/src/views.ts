import { bidi, esc, fmtDate, linkify, platformBadge, platformInfo, relTime } from "./format";
import { ALL_TAB } from "./seen";
import { t } from "./strings";
import type { AppConfig, CapiSyncState, Lead, LeadSummary, PageInfo, Stage, StageColor } from "./types";

export const ALL_STAGE = "all";
export const DEFAULT_STAGE_ID = "intake";
export const STAGE_COLORS: readonly StageColor[] = ["blue", "amber", "green", "slate", "rose", "violet", "teal"];

const chevronDownIcon = (): string =>
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

export const checkIcon = (): string =>
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg>';

const trashIcon = (): string =>
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>';

const externalLinkIcon = (): string =>
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 5h5v5M10 14L19 5M19 14v5H5V5h5"/></svg>';

const userPlusIcon = (): string =>
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/></svg>';

export function arrowUpIcon(): string {
  return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 15l-6-6-6 6"/></svg>';
}

export function arrowDownIcon(): string {
  return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
}

export function removeStageIcon(): string {
  return trashIcon();
}

export function resolveStage(stageId: string | null | undefined, stages: Stage[]): Stage | undefined {
  if (!stages.length) return undefined;
  return stages.find((s) => s.id === stageId) ?? stages[0];
}

export function defaultStageFilter(stages: readonly Stage[]): string {
  if (!stages.length) return ALL_STAGE;
  return stages.find((s) => s.id === DEFAULT_STAGE_ID)?.id ?? stages[0]!.id;
}

export function resolveStageFilter(raw: string | null | undefined, stages: readonly Stage[]): string {
  if (raw === ALL_STAGE) return ALL_STAGE;
  if (raw && stages.some((s) => s.id === raw)) return raw;
  return defaultStageFilter(stages);
}

export function leadsCenterUrl(pageId?: string | null): string {
  const base = "https://business.facebook.com/latest/leads_center";
  if (pageId && pageId.trim()) {
    return `${base}?asset_id=${encodeURIComponent(pageId.trim())}`;
  }
  return base;
}

const FALLBACK_LEAD_TITLE = "ליד חדש";
const MAX_CRM_NOTES_CHARS = 1500;

/**
 * Converts Israeli international phone numbers (`+972…`, `00972…`, or `972…`) to local `0…`
 * format (e.g. `+972541234567` → `0541234567`), leaving local and non-Israeli numbers unchanged.
 */
export function normalizeIsraeliPhone(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || !/^\+?[\d\s().-]+$/.test(trimmed)) return trimmed;
  const digits = trimmed.replace(/\D/g, "");
  let national: string | null = null;
  if (trimmed.startsWith("+972")) {
    national = digits.slice(3).replace(/^0+/, "");
  } else if (digits.startsWith("00972")) {
    national = digits.slice(5).replace(/^0+/, "");
  } else if (digits.startsWith("972") && digits.length >= 11 && digits.length <= 13) {
    national = digits.slice(3).replace(/^0+/, "");
  }
  if (national && (national.length === 8 || national.length === 9)) {
    return `0${national}`;
  }
  return trimmed;
}

/**
 * Builds a CRM "new customer" launch URL prefilled with the lead's details and marked as a vocal
 * lesson student. Returns `null` if `crmBaseUrl` is missing or not a valid http(s) URL.
 */
export function crmNewCustomerUrl(crmBaseUrl: string | null | undefined, lead: Lead): string | null {
  const rawBase = crmBaseUrl?.trim();
  if (!rawBase) return null;
  let url: URL;
  try {
    url = new URL(rawBase);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;

  const consumed = new Set<number>();
  const takeField = (matcher: (lowerName: string) => boolean): string => {
    for (let i = 0; i < lead.fields.length; i += 1) {
      if (consumed.has(i)) continue;
      const f = lead.fields[i]!;
      const value = f.value.trim();
      if (!value) continue;
      if (matcher(f.name.trim().toLowerCase())) {
        consumed.add(i);
        return value;
      }
    }
    return "";
  };

  const fullNameField = takeField((n) => n === "full_name" || n === "name");
  let fullName = fullNameField;
  if (!fullName) {
    const first = takeField((n) => n === "first_name");
    const last = takeField((n) => n === "last_name");
    fullName = [first, last].filter(Boolean).join(" ");
  }

  const rawPhone =
    takeField((n) => n === "phone_number" || n === "phone" || n === "work_phone_number") ||
    takeField((n) => /phone/.test(n));
  const phone = normalizeIsraeliPhone(rawPhone);
  const email =
    takeField((n) => n === "email" || n === "work_email") ||
    takeField((n) => /email/.test(n));
  const city = takeField((n) => n === "city");
  const address = takeField((n) => n === "street_address" || n === "address");

  if (!fullName) {
    const title = lead.title.trim();
    if (
      title &&
      title !== FALLBACK_LEAD_TITLE &&
      title !== email &&
      title !== rawPhone &&
      title !== phone
    ) {
      fullName = title;
    }
  }

  const noteLines: string[] = [];
  const platformLabel = platformInfo(lead.platform)?.label;
  const sourceParts = [
    t.lead.crmLeadSource(platformLabel),
    lead.form_name?.trim(),
    lead.campaign_name?.trim() && lead.campaign_name.trim() !== lead.form_name?.trim()
      ? lead.campaign_name.trim()
      : undefined,
  ].filter(Boolean);
  if (sourceParts.length > 0) {
    noteLines.push(sourceParts.join(" · "));
  }
  for (let i = 0; i < lead.fields.length; i += 1) {
    if (consumed.has(i)) continue;
    const f = lead.fields[i]!;
    const value = f.value.trim();
    if (!value) continue;
    const label = f.label.trim() || f.name.trim();
    noteLines.push(label ? `${label}: ${value}` : value);
  }
  const notes = noteLines.join("\n").slice(0, MAX_CRM_NOTES_CHARS).trim();

  const params = new URLSearchParams();
  params.set("action", "new-customer");
  params.set("vocal_student", "1");
  if (fullName) params.set("full_name", fullName);
  if (phone) params.set("phone", phone);
  if (email) params.set("email", email);
  if (city) params.set("city", city);
  if (address) params.set("address", address);
  if (notes) params.set("notes", notes);

  url.search = params.toString();
  url.hash = "";
  return url.toString();
}

function stageDot(color: string): string {
  return `<span class="stage-dot stage-c-${esc(color)}" aria-hidden="true"></span>`;
}

function capiStatusBadge(sync?: CapiSyncState | null): string {
  if (!sync) return "";
  if (sync.status === "pending") {
    return `<span id="capi-status" class="capi-status pending">${esc(t.capi.pending(sync.event_name))}</span>`;
  }
  if (sync.status === "sent") {
    return `<span id="capi-status" class="capi-status sent">${esc(t.capi.sent(sync.event_name))}</span>`;
  }
  const titleAttr = sync.error ? ` title="${esc(sync.error)}"` : "";
  return `<span id="capi-status" class="capi-status failed"${titleAttr}>${esc(t.capi.failed(sync.event_name))}</span>`;
}

/** A visible back button. It steps back through the app's own history when there is some (so the
 * phone's back gesture and this button agree), and goes to the list otherwise. */
export function backLink(href = "/"): string {
  return `<a href="${esc(href)}" data-link data-back class="back"><span class="arrow" aria-hidden="true">←</span> ${t.nav.backToLeads}</a>`;
}

function pageNameFor(pageId: string | null | undefined, pages: PageInfo[]): string | undefined {
  if (!pages.length) return undefined;
  const match = pageId ? pages.find((p) => p.id === pageId) : pages[0];
  return match?.name ?? pageId ?? undefined;
}

/** Sticky per-Page tabs (plus combined "All" tab) with per-device unseen counts. */
export function pageTabsView(
  pages: PageInfo[],
  activeTab: string,
  unseenCounts: Record<string, number>,
  basePath: "/" | "/stats",
  days?: number,
): string {
  if (pages.length <= 1) return "";
  const tabs: { id: string; label: string }[] = [
    { id: ALL_TAB, label: t.nav.allPages },
    ...pages.map((p) => ({ id: p.id, label: p.name })),
  ];
  const hrefFor = (tabId: string): string => {
    const params = new URLSearchParams();
    params.set("page", tabId);
    if (basePath === "/stats" && days) params.set("days", String(days));
    return `${basePath}?${params.toString()}`;
  };
  return `<div class="page-tabs-inner">${tabs
    .map((tb) => {
      const count = unseenCounts[tb.id] ?? 0;
      const active = activeTab === tb.id;
      const badge = count > 0 ? `<span class="unseen-badge">${count}</span>` : "";
      return `<a href="${esc(hrefFor(tb.id))}" data-link data-replace class="page-tab${active ? " active" : ""}" role="tab" aria-selected="${active ? "true" : "false"}">${bidi(tb.label)}${badge}</a>`;
    })
    .join("")}</div>`;
}

export interface ListViewOptions {
  activeTab?: string;
  seen?: ReadonlySet<string>;
  stageFilter?: string;
  allStageLeads?: LeadSummary[];
}

function stageFilterStrip(stages: Stage[], activeFilter: string, allLeads: LeadSummary[]): string {
  if (!stages.length || !allLeads.length) return "";
  const counts = new Map<string, number>();
  for (const l of allLeads) {
    const st = resolveStage(l.stage_id, stages);
    if (st) counts.set(st.id, (counts.get(st.id) ?? 0) + 1);
  }
  const allActive = activeFilter === ALL_STAGE;
  const chips = [
    `<button type="button" class="stage-filter-chip${allActive ? " active" : ""}" data-stage-filter="${ALL_STAGE}" aria-pressed="${allActive ? "true" : "false"}"><span>${t.stages.all}</span><span class="stage-count">${allLeads.length}</span></button>`,
    ...stages.map((s) => {
      const active = activeFilter === s.id;
      const count = counts.get(s.id) ?? 0;
      const desc = s.description?.trim();
      const titleAttr = desc ? ` title="${esc(desc)}"` : "";
      return `<button type="button" class="stage-filter-chip stage-c-${esc(s.color)}${active ? " active" : ""}" data-stage-filter="${esc(s.id)}" aria-pressed="${active ? "true" : "false"}"${titleAttr}>${stageDot(s.color)}<span>${bidi(s.name)}</span><span class="stage-count">${count}</span></button>`;
    }),
  ];
  const activeStage = allActive ? undefined : stages.find((s) => s.id === activeFilter);
  const activeDesc = activeStage?.description?.trim();
  const descBar =
    activeStage && activeDesc
      ? `<p class="stage-filter-desc muted small">${stageDot(activeStage.color)}<strong>${bidi(activeStage.name)}</strong><span>— ${bidi(activeDesc)}</span></p>`
      : "";
  return `<div class="stage-filter-strip" role="group" aria-label="${esc(t.stages.filterAria)}">${chips.join("")}</div>${descBar}`;
}

export function listView(leads: LeadSummary[], config: AppConfig, options: ListViewOptions = {}): string {
  const banner = config.metaConfigured
    ? ""
    : `<p class="banner">${t.list.noToken}</p>`;
  const pages = config.pages ?? [];
  const stages = config.stages ?? [];
  const activeTab = options.activeTab ?? ALL_TAB;
  const stageFilter = options.stageFilter ?? defaultStageFilter(stages);
  const allStageLeads = options.allStageLeads ?? leads;
  const filterStrip = stageFilterStrip(stages, stageFilter, allStageLeads);
  const multiPage = pages.length > 1;
  if (!leads.length) {
    if (stages.length > 0 && stageFilter !== ALL_STAGE && allStageLeads.length > 0) {
      return `${banner}${filterStrip}<div class="empty empty-filtered"><p>${t.list.emptyStage}</p><button type="button" class="chip" data-stage-filter="${ALL_STAGE}">${t.list.showAllStages}</button></div>`;
    }
    const msg = multiPage && activeTab !== ALL_TAB ? t.list.emptyPage : t.list.empty;
    return `${banner}${filterStrip}<p class="empty">${msg}</p>`;
  }
  const showPagePill = multiPage && activeTab === ALL_TAB;
  const rows = leads
    .map((l) => {
      const unseen = options.seen ? !options.seen.has(l.id) : false;
      const pName = showPagePill ? pageNameFor(l.page_id, pages) : undefined;
      const stage = resolveStage(l.stage_id, stages);
      const syncIndicator =
        l.capi_sync?.status === "pending"
          ? `<span class="capi-dot pending" title="${esc(t.capi.pending(l.capi_sync.event_name))}" aria-hidden="true"></span>`
          : l.capi_sync?.status === "failed"
            ? `<span class="capi-dot failed" title="${esc(t.capi.failed(l.capi_sync.event_name))}" aria-hidden="true"></span>`
            : "";
      const stageDesc = stage?.description?.trim();
      const stageTitleAttr = stageDesc ? ` title="${esc(stageDesc)}"` : "";
      const stageBtn = stage
        ? `<button type="button" class="lead-row-stage stage-pill stage-c-${esc(stage.color)}" data-stage-btn data-lead-id="${esc(l.id)}" data-stage-id="${esc(stage.id)}" aria-label="${esc(t.stages.changeAria(stage.name))}"${stageTitleAttr}>${stageDot(stage.color)}<span class="stage-pill-label">${bidi(stage.name)}</span>${syncIndicator}${chevronDownIcon()}</button>`
        : "";
      return `
      <li class="lead-item${unseen ? " unseen" : ""}">
        <a href="/leads/${encodeURIComponent(l.id)}" data-link class="lead-row">
          <div class="lead-main">
            <div class="lead-name">${unseen ? '<span class="unseen-dot" aria-hidden="true"></span>' : ""}${bidi(l.title)}</div>
            <div class="muted small lead-sub">${bidi([l.form_name, l.campaign_name].filter(Boolean).join(" · ") || l.id)}</div>
            ${pName ? `<span class="page-pill">${bidi(pName)}</span>` : ""}
          </div>
        </a>
        <div class="lead-item-side">
          <div class="date muted small">${bidi(relTime(l.created_time))}${platformBadge(l.platform)}</div>
          ${stageBtn}
        </div>
      </li>`;
    })
    .join("");
  return `${banner}${filterStrip}<ul class="lead-list">${rows}</ul>`;
}

export function leadView(
  lead: Lead,
  pages: PageInfo[] = [],
  stages: Stage[] = [],
  capiEnabled = false,
  capiDelaySecs = 10,
  crmUrl?: string | null,
): string {
  const multiPage = pages.length > 1;
  const pName = multiPage ? pageNameFor(lead.page_id, pages) : undefined;
  const backHref = multiPage && lead.page_id ? `/?page=${encodeURIComponent(lead.page_id)}` : "/";
  const activeStage = resolveStage(lead.stage_id, stages);
  const stageNote = capiEnabled
    ? capiDelaySecs > 0
      ? t.stages.sheetNoteCapi(capiDelaySecs)
      : t.stages.sheetNoteCapiImmediate
    : t.stages.sheetNoteLocal;
  const stageSection = stages.length
    ? `
    <section class="card stage-section">
      <div class="stage-section-header">
        <h2>${t.stages.label}</h2>
        ${capiStatusBadge(lead.capi_sync)}
      </div>
      <div class="stage-pills" role="group" aria-label="${esc(t.stages.label)}">
        ${stages
          .map((s) => {
            const active = activeStage?.id === s.id;
            const desc = s.description?.trim();
            const titleAttr = desc ? ` title="${esc(desc)}"` : "";
            return `<button type="button" class="stage-pill stage-c-${esc(s.color)}${active ? " active" : ""}" data-detail-stage="${esc(s.id)}" aria-pressed="${active ? "true" : "false"}"${titleAttr}>
              <span class="opt-content">
                <span class="opt-label">${stageDot(s.color)}<span>${bidi(s.name)}</span></span>
                ${desc ? `<span class="stage-option-desc">${bidi(desc)}</span>` : ""}
              </span>
              ${active ? checkIcon() : ""}
            </button>`;
          })
          .join("")}
      </div>
      <p class="muted small stage-note">${esc(stageNote)}</p>
    </section>`
    : "";
  const adRows: [string, string | undefined][] = [
    ...(pName ? ([[t.lead.page, pName]] as [string, string | undefined][]) : []),
    [t.lead.received, fmtDate(lead.created_time)],
    [t.lead.form, lead.form_name ?? lead.form_id],
    [t.lead.campaign, lead.campaign_name ?? undefined],
    [t.lead.adSet, lead.adset_name],
    [t.lead.ad, lead.ad_name ?? lead.ad_id],
    [t.lead.organic, lead.is_organic === undefined ? undefined : lead.is_organic ? t.lead.yes : t.lead.no],
    [t.lead.partner, lead.partner_name],
    [t.lead.leadId, lead.id],
  ];
  const disclaimers = (lead.disclaimers ?? []).map((d) => [d.key, d.checked ? t.lead.checked : t.lead.notChecked] as const);
  const lcUrl = leadsCenterUrl(lead.page_id ?? pages[0]?.id);
  const crmHref = crmNewCustomerUrl(crmUrl, lead);
  const crmAction = crmHref
    ? `<div class="lead-card-actions"><a href="${esc(crmHref)}" target="_blank" rel="noopener noreferrer" id="add-to-crm-btn" class="btn primary action-link">${userPlusIcon()}<span>${t.lead.addToCrm}</span></a></div>`
    : "";
  return `
    ${backLink(backHref)}
    <section class="card">
      <h1>${bidi(lead.title)} ${platformBadge(lead.platform)}</h1>
      ${lead.fetch_error ? `<p class="banner">${esc(lead.fetch_error)} <button class="link" id="refresh-btn">${t.lead.retry}</button></p>` : ""}
      <dl class="fields">
        ${lead.fields
          .map((f) => `<dt>${bidi(f.label)}</dt><dd>${linkify(f.name, f.value) || '<span class="muted">—</span>'}</dd>`)
          .join("")}
        ${disclaimers.map(([k, v]) => `<dt>${bidi(k)}</dt><dd>${bidi(v ?? "")}</dd>`).join("")}
      </dl>
      ${crmAction}
    </section>
    ${stageSection}
    <section class="card">
      <h2>${t.lead.adDetails}</h2>
      <dl class="fields">${adRows
        .filter(([, v]) => v)
        .map(([k, v]) => `<dt>${bidi(k)}</dt><dd>${bidi(v ?? "")}</dd>`)
        .join("")}</dl>
    </section>
    <div class="lead-actions">
      <a href="${esc(lcUrl)}" target="_blank" rel="noopener noreferrer" class="btn ghost action-link">${externalLinkIcon()}<span>${t.lead.openLeadsCenter}</span></a>
      <button type="button" id="delete-lead-btn" class="btn danger-outline">${trashIcon()}<span>${t.del.button}</span></button>
    </div>`;
}
