import "./style.css";
import * as api from "./api";
import * as push from "./push";
import {
  ALL_TAB,
  filterLeadsForTab,
  markLeadsSeen,
  resolveActiveTab,
  saveActiveTab,
  syncSeenWithLeads,
  unseenCountsByTab,
} from "./seen";
import { computeStats, parseRange } from "./stats";
import { statsView } from "./stats-view";
import {
  ALL_STAGE,
  DEFAULT_STAGE_ID,
  STAGE_COLORS,
  arrowDownIcon,
  arrowUpIcon,
  checkIcon,
  defaultStageFilter,
  leadView,
  leadsCenterUrl,
  listView,
  pageTabsView,
  removeStageIcon,
  resolveStage,
  resolveStageFilter,
} from "./views";
import { bidi, esc, importSummary } from "./format";
import { enablePullToRefresh } from "./gestures";
import { t } from "./strings";
import { isWorkerMessage, type AppConfig, type Lead, type LeadSummary, type Stage, type StageColor } from "./types";

function $<T extends HTMLElement>(sel: string): T {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`missing element ${sel}`);
  return el;
}
const view = $("#view");
const menu = $("#menu");
const pageTabs = $("#page-tabs");
const statsLink = $<HTMLAnchorElement>("#stats-link");
const markSeenBtn = $<HTMLButtonElement>('[data-action="mark-seen"]');
const testNotifyBtn = $<HTMLButtonElement>('[data-action="test-notification"]');
const notifyBtn = $<HTMLButtonElement>("#notify-btn");
const toastEl = $("#toast");
const toastText = $("#toast-text");
const toastAction = $<HTMLButtonElement>("#toast-action");

const stageSheet = $<HTMLDialogElement>("#stage-sheet");
const stageSheetLead = $("#stage-sheet-lead");
const stageSheetOptions = $("#stage-sheet-options");
const stageSheetNote = $("#stage-sheet-note");

const deleteDialog = $<HTMLDialogElement>("#delete-dialog");
const deleteDialogBody = $("#delete-dialog-body");

const stagesDialog = $<HTMLDialogElement>("#stages-dialog");
const stagesListEl = $("#stages-list");
const stagesAddBtn = $<HTMLButtonElement>("#stages-add-btn");
const stagesErrorEl = $("#stages-error");
const stagesSaveBtn = $<HTMLButtonElement>("#stages-save-btn");

let config: AppConfig;
let cachedLeads: LeadSummary[] = [];
let seenSet: Set<string> = new Set();
let activeTab = ALL_TAB;
let activeStageFilter = DEFAULT_STAGE_ID;
let currentLead: Lead | null = null;
let sheetLeadId: string | null = null;
let pendingDeleteLead: { id: string; title: string; pageId?: string | null } | null = null;
let draftStages: Stage[] = [];
const capiRefreshTimers = new Map<string, number>();

const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

let toastTimer: number | undefined;
let toastActionHandler: (() => void) | null = null;

function toast(msg: string, ms = 3000, action?: { label: string; onClick: () => void }): void {
  toastText.textContent = msg;
  toastActionHandler = action?.onClick ?? null;
  if (action) {
    toastAction.textContent = action.label;
    toastAction.hidden = false;
  } else {
    toastAction.textContent = "";
    toastAction.hidden = true;
  }
  toastEl.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.hidden = true;
    toastActionHandler = null;
    toastAction.hidden = true;
  }, ms);
}

toastAction.addEventListener("click", () => {
  const fn = toastActionHandler;
  toastActionHandler = null;
  toastEl.hidden = true;
  toastAction.hidden = true;
  window.clearTimeout(toastTimer);
  fn?.();
});

function stagesList(): Stage[] {
  return config.stages ?? [];
}

function capiEnabledForPage(pageId?: string | null): boolean {
  if (pageId) {
    const match = (config.pages ?? []).find((p) => p.id === pageId);
    if (match && typeof match.capiEnabled === "boolean") return match.capiEnabled;
  }
  return Boolean(config.capiEnabled);
}

function crmUrlForPage(pageId?: string | null): string | null {
  if (pageId) {
    const match = (config.pages ?? []).find((p) => p.id === pageId);
    if (match?.crmUrl) return match.crmUrl;
  }
  return config.crmUrl ?? null;
}

function filterLeadsByStage(leads: LeadSummary[], stageId: string): LeadSummary[] {
  const stages = stagesList();
  if (!stages.length || stageId === ALL_STAGE) return leads;
  return leads.filter((l) => resolveStage(l.stage_id, stages)?.id === stageId);
}

let stageStripObserver: IntersectionObserver | undefined;

function disconnectStageStripObserver(): void {
  stageStripObserver?.disconnect();
  stageStripObserver = undefined;
}

function scrollActiveChipIntoView(strip: HTMLElement): void {
  const active = strip.querySelector<HTMLElement>(".stage-filter-chip.active");
  if (!active) return;
  const pad = 24;
  const stripRect = strip.getBoundingClientRect();
  const chipRect = active.getBoundingClientRect();
  if (chipRect.left < stripRect.left + pad) {
    strip.scrollLeft += chipRect.left - (stripRect.left + pad);
  } else if (chipRect.right > stripRect.right - pad) {
    strip.scrollLeft += chipRect.right - (stripRect.right - pad);
  }
}

function observeStageStripEdges(strip: HTMLElement): void {
  disconnectStageStripObserver();
  if (typeof CSS !== "undefined" && CSS.supports("animation-timeline", "scroll()")) return;
  const first = strip.firstElementChild;
  const last = strip.lastElementChild;
  if (!first || !last || first === last) return;
  stageStripObserver = new IntersectionObserver(
    (entries) => {
      for (const { target, intersectionRatio } of entries) {
        strip.classList.toggle(target === first ? "more-start" : "more-end", intersectionRatio < 1);
      }
    },
    { root: strip, threshold: 1, rootMargin: "1px" },
  );
  stageStripObserver.observe(first);
  stageStripObserver.observe(last);
}

function renderListFromCache(): void {
  const prevScrollLeft = view.querySelector<HTMLElement>(".stage-filter-strip")?.scrollLeft;
  const pages = config.pages ?? [];
  const tabLeads = filterLeadsForTab(cachedLeads, activeTab, pages);
  const filtered = filterLeadsByStage(tabLeads, activeStageFilter);
  view.innerHTML = listView(filtered, config, {
    activeTab,
    seen: seenSet,
    stageFilter: activeStageFilter,
    allStageLeads: tabLeads,
  });
  const strip = view.querySelector<HTMLElement>(".stage-filter-strip");
  if (strip) {
    if (prevScrollLeft !== undefined) strip.scrollLeft = prevScrollLeft;
    scrollActiveChipIntoView(strip);
    observeStageStripEdges(strip);
  } else {
    disconnectStageStripObserver();
  }
}

// ---------- native dialog helpers (closedby="any" + Safari fallback) ----------

function setupDialogLightDismiss(dialog: HTMLDialogElement): void {
  dialog.querySelectorAll<HTMLButtonElement>("[data-dialog-close]").forEach((btn) => {
    btn.addEventListener("click", () => dialog.close("cancel"));
  });
  let startedOutside = false;
  const isOutside = (ev: PointerEvent): boolean => {
    const rect = dialog.getBoundingClientRect();
    return (
      ev.clientX < rect.left ||
      ev.clientX > rect.right ||
      ev.clientY < rect.top ||
      ev.clientY > rect.bottom
    );
  };
  dialog.addEventListener("pointerdown", (ev) => {
    startedOutside = ev.target === dialog && isOutside(ev);
  });
  dialog.addEventListener("pointerup", (ev) => {
    if (startedOutside && ev.target === dialog && isOutside(ev)) {
      dialog.close("cancel");
    }
    startedOutside = false;
  });
}

[stageSheet, deleteDialog, stagesDialog].forEach(setupDialogLightDismiss);

deleteDialog.addEventListener("close", () => {
  const returnVal = deleteDialog.returnValue;
  deleteDialog.returnValue = "";
  const target = pendingDeleteLead;
  pendingDeleteLead = null;
  if (returnVal === "confirm" && target) {
    void confirmDeleteLead(target);
  }
});

stageSheet.addEventListener("close", () => {
  stageSheet.returnValue = "";
  sheetLeadId = null;
});

stagesDialog.addEventListener("close", () => {
  stagesDialog.returnValue = "";
});

// ---------- stage changes & CAPI undo ----------

function scheduleCapiRefresh(leadId: string, delaySecs: number): void {
  const prev = capiRefreshTimers.get(leadId);
  if (prev !== undefined) window.clearTimeout(prev);
  const timer = window.setTimeout(async () => {
    capiRefreshTimers.delete(leadId);
    try {
      const fresh = await api.getLead(leadId);
      const idx = cachedLeads.findIndex((l) => l.id === leadId);
      if (idx !== -1 && cachedLeads[idx]) {
        cachedLeads[idx] = {
          ...cachedLeads[idx],
          stage_id: fresh.stage_id,
          capi_sync: fresh.capi_sync,
        };
      }
      if (currentLead?.id === leadId) {
        currentLead = fresh;
        view.innerHTML = leadView(
          fresh,
          config.pages ?? [],
          stagesList(),
          capiEnabledForPage(fresh.page_id),
          config.capiDelaySecs ?? 10,
          crmUrlForPage(fresh.page_id),
        );
      } else if (location.pathname === "/") {
        renderListFromCache();
      }
    } catch {
      // Quiet background refresh; ignore transient failures.
    }
  }, (delaySecs + 2) * 1000);
  capiRefreshTimers.set(leadId, timer);
}

async function moveLeadStage(
  leadId: string,
  targetStageId: string,
  previousStageId: string,
  undo = false,
): Promise<void> {
  const stages = stagesList();
  const targetStage = stages.find((s) => s.id === targetStageId);
  if (!targetStage) return;
  try {
    const res = await api.updateLeadStage(leadId, targetStageId, undo);
    const idx = cachedLeads.findIndex((l) => l.id === leadId);
    if (idx !== -1 && cachedLeads[idx]) {
      cachedLeads[idx] = {
        ...cachedLeads[idx],
        stage_id: res.lead.stage_id,
        capi_sync: res.lead.capi_sync,
      };
    }
    if (currentLead?.id === leadId) {
      currentLead = res.lead;
      view.innerHTML = leadView(
        res.lead,
        config.pages ?? [],
        stages,
        capiEnabledForPage(res.lead.page_id),
        config.capiDelaySecs ?? 10,
        crmUrlForPage(res.lead.page_id),
      );
    } else if (location.pathname === "/") {
      renderListFromCache();
    }
    if (undo) {
      const pendingTimer = capiRefreshTimers.get(leadId);
      if (pendingTimer !== undefined) {
        window.clearTimeout(pendingTimer);
        capiRefreshTimers.delete(leadId);
      }
      toast(t.stages.undone);
    } else if (res.capi_queued) {
      const secs = res.capi_delay_secs ?? config.capiDelaySecs ?? 10;
      toast(
        t.stages.movedCapi(targetStage.name, secs),
        Math.max((secs + 1) * 1000, 4500),
        previousStageId !== targetStageId
          ? {
              label: t.stages.undo,
              onClick: () => void moveLeadStage(leadId, previousStageId, targetStageId, true),
            }
          : undefined,
      );
      scheduleCapiRefresh(leadId, secs);
    } else {
      toast(
        t.stages.movedLocal(targetStage.name),
        5000,
        previousStageId !== targetStageId
          ? {
              label: t.stages.undo,
              onClick: () => void moveLeadStage(leadId, previousStageId, targetStageId, true),
            }
          : undefined,
      );
    }
  } catch (err) {
    toast(errorMessage(err), 5000);
  }
}

function stageCapiNote(pageId?: string | null): string {
  if (!capiEnabledForPage(pageId)) return t.stages.sheetNoteLocal;
  const delaySecs = config.capiDelaySecs ?? 10;
  return delaySecs > 0 ? t.stages.sheetNoteCapi(delaySecs) : t.stages.sheetNoteCapiImmediate;
}

function openStageSheet(leadId: string): void {
  const lead = cachedLeads.find((l) => l.id === leadId) ?? (currentLead?.id === leadId ? currentLead : undefined);
  const stages = stagesList();
  if (!lead || !stages.length) return;
  sheetLeadId = leadId;
  const activeStage = resolveStage(lead.stage_id, stages);
  stageSheetLead.textContent = lead.title;
  stageSheetOptions.innerHTML = stages
    .map((s) => {
      const active = activeStage?.id === s.id;
      const desc = s.description?.trim();
      return `<button type="button" class="stage-sheet-option stage-c-${esc(s.color)}${active ? " active" : ""}" data-sheet-stage="${esc(s.id)}">
        <span class="opt-content">
          <span class="opt-label"><span class="stage-dot stage-c-${esc(s.color)}" aria-hidden="true"></span><span>${bidi(s.name)}</span></span>
          ${desc ? `<span class="stage-option-desc">${bidi(desc)}</span>` : ""}
        </span>
        ${active ? checkIcon() : ""}
      </button>`;
    })
    .join("");
  stageSheetNote.textContent = stageCapiNote(lead.page_id);
  stageSheet.showModal();
}

stageSheetOptions.addEventListener("click", (e) => {
  const btn = e.target instanceof Element ? e.target.closest<HTMLButtonElement>("[data-sheet-stage]") : null;
  const targetStageId = btn?.dataset.sheetStage;
  if (!targetStageId || !sheetLeadId) return;
  const leadId = sheetLeadId;
  const lead = cachedLeads.find((l) => l.id === leadId) ?? (currentLead?.id === leadId ? currentLead : undefined);
  const prevStageId = resolveStage(lead?.stage_id, stagesList())?.id ?? targetStageId;
  stageSheet.close("selected");
  if (prevStageId !== targetStageId) {
    void moveLeadStage(leadId, targetStageId, prevStageId, false);
  }
});

// ---------- delete lead ----------

async function confirmDeleteLead(target: { id: string; title: string; pageId?: string | null }): Promise<void> {
  const delBtn = document.querySelector<HTMLButtonElement>("#delete-lead-btn");
  if (delBtn) delBtn.disabled = true;
  try {
    const res = await api.deleteLead(target.id);
    const pendingTimer = capiRefreshTimers.get(target.id);
    if (pendingTimer !== undefined) {
      window.clearTimeout(pendingTimer);
      capiRefreshTimers.delete(target.id);
    }
    cachedLeads = cachedLeads.filter((l) => l.id !== target.id);
    currentLead = null;
    const msg =
      res.meta_deletion === "deleted"
        ? t.del.deletedBoth
        : res.meta_deletion === "not_found"
          ? t.del.deletedNotFound
          : t.del.deletedLocalOnly;
    toast(msg, 5000);
    const multiPage = (config.pages ?? []).length > 1;
    const nextUrl = multiPage && target.pageId ? `/?page=${encodeURIComponent(target.pageId)}` : "/";
    navigate(nextUrl, true);
  } catch (err) {
    if (delBtn) delBtn.disabled = false;
    toast(errorMessage(err), 5000);
  }
}

// ---------- manage stages dialog ----------

function renderStagesEditor(): void {
  stagesErrorEl.hidden = true;
  stagesAddBtn.disabled = draftStages.length >= 30;
  const canRemove = draftStages.length > 1;
  stagesListEl.innerHTML = draftStages
    .map((s, idx) => {
      const colorOptions = STAGE_COLORS.map(
        (c) => `<option value="${c}"${s.color === c ? " selected" : ""}>${t.stages.colorNames[c]}</option>`,
      ).join("");
      return `
      <div class="stage-editor-row" data-stage-idx="${idx}">
        <div class="stage-editor-main">
          <select class="stage-color-select stage-c-${esc(s.color)}" data-stage-color="${idx}" aria-label="${esc(t.stages.colorAria)}">${colorOptions}</select>
          <input type="text" class="stage-name-input" data-stage-name="${idx}" value="${esc(s.name)}" maxlength="64" placeholder="${esc(t.stages.namePlaceholder)}" aria-label="${esc(t.stages.namePlaceholder)}">
          <div class="stage-row-controls">
            <button type="button" class="stage-ctrl-btn" data-stage-move="up" data-idx="${idx}" aria-label="${esc(t.stages.moveUp)}"${idx === 0 ? " disabled" : ""}>${arrowUpIcon()}</button>
            <button type="button" class="stage-ctrl-btn" data-stage-move="down" data-idx="${idx}" aria-label="${esc(t.stages.moveDown)}"${idx === draftStages.length - 1 ? " disabled" : ""}>${arrowDownIcon()}</button>
            <button type="button" class="stage-ctrl-btn danger" data-stage-remove="${idx}" aria-label="${esc(t.stages.remove)}"${!canRemove ? " disabled" : ""}>${removeStageIcon()}</button>
          </div>
        </div>
        <input type="text" class="stage-desc-input" data-stage-desc="${idx}" value="${esc(s.description ?? "")}" maxlength="160" placeholder="${esc(t.stages.descriptionPlaceholder)}" aria-label="${esc(t.stages.descriptionPlaceholder)}">
      </div>`;
    })
    .join("");
}

function openStagesDialog(): void {
  draftStages = stagesList().map((s) => ({ ...s }));
  if (!draftStages.length) {
    draftStages = [{ id: "intake", name: "Intake", color: "blue", description: "" }];
  }
  renderStagesEditor();
  stagesDialog.showModal();
}

stagesListEl.addEventListener("input", (e) => {
  const input = e.target instanceof HTMLInputElement ? e.target : null;
  if (!input) return;
  if (input.dataset.stageName !== undefined) {
    const idx = Number(input.dataset.stageName);
    const entry = draftStages[idx];
    if (entry) entry.name = input.value;
    return;
  }
  if (input.dataset.stageDesc !== undefined) {
    const idx = Number(input.dataset.stageDesc);
    const entry = draftStages[idx];
    if (entry) entry.description = input.value;
  }
});

stagesListEl.addEventListener("change", (e) => {
  const select = e.target instanceof HTMLSelectElement ? e.target : null;
  if (!select || select.dataset.stageColor === undefined) return;
  const idx = Number(select.dataset.stageColor);
  const entry = draftStages[idx];
  const color = select.value as StageColor;
  if (entry && STAGE_COLORS.includes(color)) {
    entry.color = color;
    select.className = `stage-color-select stage-c-${color}`;
  }
});

stagesListEl.addEventListener("click", (e) => {
  const moveBtn = e.target instanceof Element ? e.target.closest<HTMLButtonElement>("[data-stage-move]") : null;
  if (moveBtn) {
    const idx = Number(moveBtn.dataset.idx);
    const dir = moveBtn.dataset.stageMove;
    const targetIdx = dir === "up" ? idx - 1 : idx + 1;
    const a = draftStages[idx];
    const b = draftStages[targetIdx];
    if (a && b) {
      draftStages[idx] = b;
      draftStages[targetIdx] = a;
      renderStagesEditor();
    }
    return;
  }
  const removeBtn = e.target instanceof Element ? e.target.closest<HTMLButtonElement>("[data-stage-remove]") : null;
  if (removeBtn) {
    if (draftStages.length <= 1) {
      stagesErrorEl.textContent = t.stages.needOne;
      stagesErrorEl.hidden = false;
      return;
    }
    const idx = Number(removeBtn.dataset.stageRemove);
    draftStages.splice(idx, 1);
    renderStagesEditor();
  }
});

stagesAddBtn.addEventListener("click", () => {
  if (draftStages.length >= 30) {
    stagesErrorEl.textContent = t.stages.maxReached;
    stagesErrorEl.hidden = false;
    return;
  }
  const color = STAGE_COLORS[draftStages.length % STAGE_COLORS.length] ?? "blue";
  draftStages.push({ id: "", name: "", color, description: "" });
  renderStagesEditor();
  const inputs = stagesListEl.querySelectorAll<HTMLInputElement>(".stage-name-input");
  inputs[inputs.length - 1]?.focus();
});

stagesSaveBtn.addEventListener("click", async () => {
  if (!draftStages.length) {
    stagesErrorEl.textContent = t.stages.needOne;
    stagesErrorEl.hidden = false;
    return;
  }
  const cleaned = draftStages.map((s) => ({
    ...s,
    name: s.name.trim(),
    description: s.description?.trim() || undefined,
  }));
  if (cleaned.some((s) => !s.name)) {
    stagesErrorEl.textContent = t.stages.emptyName;
    stagesErrorEl.hidden = false;
    return;
  }
  stagesSaveBtn.disabled = true;
  stagesErrorEl.hidden = true;
  try {
    const res = await api.updateStages(cleaned);
    config.stages = res.stages;
    stagesDialog.close("saved");
    toast(t.stages.saved(res.reassigned));
    await route(true);
  } catch (err) {
    stagesErrorEl.textContent = errorMessage(err);
    stagesErrorEl.hidden = false;
  } finally {
    stagesSaveBtn.disabled = false;
  }
});

// ---------- routing ----------

/** Pages the app opened itself carry `{ app: true }`, so "back" knows there is app history to return to. */
function navigate(url: string, replace = false): void {
  if (replace) history.replaceState(history.state, "", url);
  else history.pushState({ app: true }, "", url);
  void route();
}

const hasAppHistory = (): boolean => (history.state as { app?: boolean } | null)?.app === true;

// Delegated interactions inside `#view`.
view.addEventListener("click", (e) => {
  const target = e.target instanceof Element ? e.target : null;
  if (!target) return;

  // Tapping a bar in a stats chart shows its value in the line above the chart.
  const tip = target.closest<SVGElement>("[data-tip]")?.dataset.tip;
  const readout = target.closest(".card")?.querySelector(".readout");
  if (tip && readout) {
    readout.textContent = tip;
    return;
  }

  // Stage filter chip in inbox.
  const filterBtn = target.closest<HTMLButtonElement>("[data-stage-filter]");
  if (filterBtn && filterBtn.dataset.stageFilter) {
    const stages = stagesList();
    activeStageFilter = resolveStageFilter(filterBtn.dataset.stageFilter, stages);
    const params = new URLSearchParams(location.search);
    if (activeStageFilter === defaultStageFilter(stages)) params.delete("stage");
    else params.set("stage", activeStageFilter);
    const qs = params.toString();
    history.replaceState(history.state, "", qs ? `/?${qs}` : "/");
    renderListFromCache();
    return;
  }

  // Sibling stage pill on a lead list row.
  const rowStageBtn = target.closest<HTMLButtonElement>("[data-stage-btn]");
  if (rowStageBtn?.dataset.leadId) {
    openStageSheet(rowStageBtn.dataset.leadId);
    return;
  }

  // Inline stage pill in lead detail.
  const detailStageBtn = target.closest<HTMLButtonElement>("[data-detail-stage]");
  if (detailStageBtn?.dataset.detailStage && currentLead) {
    const prevStageId = resolveStage(currentLead.stage_id, stagesList())?.id ?? detailStageBtn.dataset.detailStage;
    const nextStageId = detailStageBtn.dataset.detailStage;
    if (prevStageId !== nextStageId) {
      void moveLeadStage(currentLead.id, nextStageId, prevStageId, false);
    }
    return;
  }

  // Delete lead button in lead detail.
  if (target.closest("#delete-lead-btn") && currentLead) {
    pendingDeleteLead = { id: currentLead.id, title: currentLead.title, pageId: currentLead.page_id };
    deleteDialogBody.textContent = t.del.dialogBody(currentLead.title);
    deleteDialog.showModal();
    return;
  }

  // Retry Graph lookup button in lead detail.
  if (target.closest("#refresh-btn") && currentLead) {
    const id = currentLead.id;
    void api.getLead(id, true).then(() => renderLead(id)).catch((err) => toast(errorMessage(err)));
  }
});

document.addEventListener("click", (e) => {
  const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[data-link]") : null;
  if (a && a.origin === location.origin && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    if (a.hasAttribute("data-back") && hasAppHistory()) history.back();
    else navigate(a.pathname + a.search, a.hasAttribute("data-replace"));
  }
});
// A long press on a lead row opens the browser's link menu (Android); the rows are tap targets only.
document.addEventListener("contextmenu", (e) => {
  if (e.target instanceof Element && e.target.closest(".lead-row")) e.preventDefault();
});
window.addEventListener("popstate", () => void route());

function updateChrome(leads: LeadSummary[], basePath: "/" | "/stats" | null, days?: number): void {
  const pages = config.pages ?? [];
  const multiPage = pages.length > 1;
  const counts = unseenCountsByTab(leads, pages, seenSet);
  if (multiPage && basePath) {
    pageTabs.innerHTML = pageTabsView(pages, activeTab, counts, basePath, days);
    pageTabs.hidden = false;
    document.body.classList.add("has-tabs");
  } else {
    pageTabs.innerHTML = "";
    pageTabs.hidden = true;
    document.body.classList.remove("has-tabs");
  }
  statsLink.href = multiPage ? `/stats?page=${encodeURIComponent(activeTab)}` : "/stats";
  const currentUnseen = multiPage ? (counts[activeTab] ?? 0) : (counts[ALL_TAB] ?? 0);
  markSeenBtn.hidden = currentUnseen === 0;
}

/** Shows the current page. `quiet` (a pull to refresh or a resume) keeps what is on screen
 * while loading and, on failure, keeps it and says so. Resolves to false on failure. */
async function route(quiet = false): Promise<boolean> {
  menu.hidden = true;
  const leadId = location.pathname.match(/^\/leads\/([^/]+)$/)?.[1];
  const params = new URLSearchParams(location.search);
  const pages = config.pages ?? [];
  try {
    if (location.pathname === "/stats") {
      disconnectStageStripObserver();
      currentLead = null;
      cachedLeads = await api.listLeads();
      seenSet = syncSeenWithLeads(cachedLeads);
      activeTab = resolveActiveTab(params.get("page"), pages);
      saveActiveTab(activeTab);
      const days = parseRange(params.get("days"));
      updateChrome(cachedLeads, "/stats", days);
      const filtered = filterLeadsForTab(cachedLeads, activeTab, pages);
      view.innerHTML = statsView(computeStats(filtered, days), pages.length > 1 ? activeTab : undefined);
    } else if (leadId) {
      disconnectStageStripObserver();
      updateChrome(cachedLeads, null);
      await renderLead(decodeURIComponent(leadId), quiet);
    } else {
      currentLead = null;
      const [leads, stages] = await Promise.all([api.listLeads(), api.listStages()]);
      cachedLeads = leads;
      config.stages = stages;
      seenSet = syncSeenWithLeads(cachedLeads);
      activeTab = resolveActiveTab(params.get("page"), pages);
      activeStageFilter = resolveStageFilter(params.get("stage"), stages);
      saveActiveTab(activeTab);
      updateChrome(cachedLeads, "/");
      renderListFromCache();
    }
    return true;
  } catch (err) {
    if (quiet) toast(errorMessage(err));
    else view.innerHTML = `<p class="empty">${esc(t.state.wrong(errorMessage(err)))}</p>`;
    return false;
  }
}

async function renderLead(id: string, quiet = false): Promise<void> {
  if (!quiet) view.innerHTML = `<p class="empty">${t.state.loading}</p>`;
  try {
    const [lead, stages] = await Promise.all([api.getLead(id), api.listStages()]);
    config.stages = stages;
    currentLead = lead;
    seenSet = markLeadsSeen([lead.id]);
    updateChrome(cachedLeads, null);
    view.innerHTML = leadView(
      lead,
      config.pages ?? [],
      stages,
      capiEnabledForPage(lead.page_id),
      config.capiDelaySecs ?? 10,
      crmUrlForPage(lead.page_id),
    );
  } catch (err) {
    currentLead = null;
    if (err instanceof api.ApiError && err.status === 404) {
      view.innerHTML = `<p class="empty">${t.lead.gone} <a href="/" data-link>${t.nav.backToLeads}</a></p>`;
      return;
    }
    throw err;
  }
}

// ---------- menu and notifications ----------

const PUSH_SYNC_INTERVAL_MS = 60_000;
let lastPushSync = 0;

function syncNotifyUi(): Promise<push.PushState> {
  lastPushSync = Date.now();
  return push.updateNotifyButton(notifyBtn, config, testNotifyBtn);
}

notifyBtn.addEventListener("click", async () => {
  if (notifyBtn.dataset.state === "denied") {
    toast(t.notifications.blockedHelp, 8000);
    return;
  }
  try {
    const res = await push.subscribe(config);
    if (res === "subscribed") {
      toast(t.notifications.on);
    } else if (res === "denied") {
      const blocked = typeof Notification !== "undefined" && Notification.permission === "denied";
      toast(blocked ? t.notifications.blockedHelp : t.notifications.notAllowed, blocked ? 8000 : 4000);
    } else {
      toast(t.notifications.notAllowed);
    }
    await syncNotifyUi();
  } catch (e) {
    toast(errorMessage(e));
  }
});

const menuBtn = $("#menu-btn");
menuBtn.addEventListener("click", () => (menu.hidden = !menu.hidden));
// While the menu is open, a tap anywhere else only closes it: it must not also activate what is underneath.
document.addEventListener(
  "click",
  (e) => {
    if (menu.hidden || !(e.target instanceof Node) || menu.contains(e.target) || menuBtn.contains(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    menu.hidden = true;
  },
  true,
);
menu.addEventListener("click", async (e) => {
  const action = e.target instanceof HTMLElement ? e.target.dataset.action : undefined;
  if (!action) return;
  menu.hidden = true;
  try {
    if (action === "mark-seen") {
      const target = filterLeadsForTab(cachedLeads, activeTab, config.pages ?? []);
      seenSet = markLeadsSeen(target.map((l) => l.id));
      toast(t.list.markedSeen);
      await route(true);
    } else if (action === "manage-stages") {
      openStagesDialog();
    } else if (action === "open-leads-center") {
      const pageId = activeTab !== ALL_TAB ? activeTab : config.pages?.[0]?.id;
      window.open(leadsCenterUrl(pageId), "_blank", "noopener,noreferrer");
    } else if (action === "test-notification") {
      const res = await push.sendTestNotification(config);
      if (res === "sent") toast(t.notifications.testSent, 7000);
      else if (res === "renewed") toast(t.notifications.testRenewedAndSent, 7000);
      else if (res === "denied") toast(t.notifications.blockedHelp, 8000);
      else toast(t.notifications.notSubscribed);
      await syncNotifyUi();
    } else if (action === "unsubscribe") {
      toast((await push.unsubscribe()) ? t.notifications.off : t.notifications.notSubscribed);
      await syncNotifyUi();
    }
  } catch (err) {
    toast(errorMessage(err), 6000);
    await syncNotifyUi().catch(() => {});
  }
});

// The service worker tells us to navigate when a notification is tapped while
// the app is open, and when a new lead arrives.
navigator.serviceWorker?.addEventListener("message", (e: MessageEvent<unknown>) => {
  if (!isWorkerMessage(e.data)) return;
  if (e.data.type === "open") navigate(e.data.url);
  else if (location.pathname === "/" || location.pathname === "/stats") void route(true);
});

// An installed PWA is usually resumed from the background, not reloaded: look for a new version
// and re-read the data whenever it becomes visible again (throttled against bursts).
let lastLoad = Date.now();

function onResume(): void {
  if (document.visibilityState !== "visible" || !config || Date.now() - lastLoad < 5000) return;
  lastLoad = Date.now();
  void swRegistration?.update().catch(() => {});
  if (Date.now() - lastPushSync >= PUSH_SYNC_INTERVAL_MS) {
    void syncNotifyUi().catch(() => {});
  }
  void route(true);
}
document.addEventListener("visibilitychange", onResume);
window.addEventListener("pageshow", (e) => e.persisted && onResume());
window.addEventListener("online", onResume);

/** Pull to refresh: show the local data at once, then sync with Meta (the server answers repeated
 * syncs within 30 seconds from the last one, so pulling often is cheap). A failure keeps what is on screen. */
async function pullRefresh(): Promise<boolean> {
  lastLoad = Date.now();
  const shown = await route(true);
  if (!config.metaConfigured) return shown;
  try {
    const syncTarget = (config.pages ?? []).length > 1 ? activeTab : undefined;
    toast(importSummary(await api.syncLeads(syncTarget)), 6000);
  } catch (err) {
    toast(t.sync.failed(errorMessage(err)), 6000);
    return false;
  }
  lastLoad = Date.now();
  return route(true);
}
enablePullToRefresh(view, pullRefresh);

// ---------- updates ----------

let swRegistration: ServiceWorkerRegistration | undefined;

/** The service worker takes over as soon as a new version installs (skipWaiting and claim); reload
 * once so the page runs the new code too. Not on the very first install, which has nothing to replace. */
function reloadOnUpdate(): void {
  const sw = navigator.serviceWorker;
  if (!sw) return;
  let hadController = Boolean(sw.controller);
  let reloading = false;
  sw.addEventListener("controllerchange", () => {
    if (!hadController) {
      hadController = true; // the first install claiming this page
      return;
    }
    if (reloading || document.querySelector("dialog[open]")) return;
    reloading = true;
    location.reload();
  });
}

// ---------- boot ----------

async function boot(): Promise<void> {
  config = await api.getConfig();
  $("#menu-btn").hidden = false;
  if ("serviceWorker" in navigator) {
    reloadOnUpdate();
    // updateViaCache "none": always ask the server whether sw.js changed, so every open picks up a release.
    swRegistration = await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
    void swRegistration.update().catch(() => {});
  }
  void syncNotifyUi().catch(() => {});
  await route();
}

boot().catch((err) => {
  view.innerHTML = `<p class="empty">${esc(t.state.couldNotStart(errorMessage(err)))}</p>`;
});
