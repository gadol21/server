import type {
  AppStateResponse,
  Lead,
  MessageChannel,
  MessageLogEntry,
  MessageMode,
  ProductConfig,
} from "../shared/types.js";
import { api, esc, qs, toast } from "./api.js";
import {
  applyDatePreset,
  filterAndSortLeads,
  hasAnyFilter,
  type NextContactFilter,
  type SortDir,
  type SortKey,
  type TableFilters,
} from "./filters.js";
import { hydrateIcons, renderIcon } from "./icons.js";
import { initImportDialog } from "./import.js";
import { initSettingsDialog } from "./settings.js";

hydrateIcons();

let state: AppStateResponse | null = null;
let editingId: number | null = null;
let sortKey: SortKey = "next_contact_date";
let sortDir: SortDir = "asc";

function localTodayIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function addLocalDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function fmtDateFull(iso: string | null): string {
  if (!iso) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  return new Date(iso).toLocaleDateString("he-IL");
}

function statusLabelMap(): Record<string, string> {
  const map: Record<string, string> = {};
  for (const s of state?.config.statuses ?? []) {
    map[s.key] = s.label;
  }
  return map;
}

function defaultStatusKey(): string {
  const statuses = state?.config.statuses ?? [];
  const hasNew = statuses.find((s) => s.key === "new");
  return hasNew ? hasNew.key : (statuses[0]?.key ?? "");
}

async function load(): Promise<void> {
  try {
    state = await api<AppStateResponse>("GET", "/api/state");
    render();
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
}

// ------------------------------------------------------------------ render
function render(): void {
  if (!state) return;
  const cfg = state.config;
  qs("#bizName").textContent = cfg.business_name;
  const pill = qs("#mailMode");
  pill.textContent = cfg.email_mode === "real" ? "מייל: פעיל" : "מייל: מצב הדגמה (לא נשלח בפועל)";
  pill.classList.toggle("real", cfg.email_mode === "real");

  // Populate filter & form status selects preserving current values
  const filterStatus = qs<HTMLSelectElement>("#filterStatus");
  const keepFilterStatus = filterStatus.value;
  filterStatus.innerHTML =
    `<option value="">סטטוס: הכל</option>` +
    cfg.statuses.map((s) => `<option value="${esc(s.key)}">${esc(s.label)}</option>`).join("");
  if (keepFilterStatus && cfg.statuses.some((s) => s.key === keepFilterStatus)) {
    filterStatus.value = keepFilterStatus;
  }

  const filterProduct = qs<HTMLSelectElement>("#filterProduct");
  const keepFilterProd = filterProduct.value;
  filterProduct.innerHTML =
    `<option value="">מוצר / מופע: הכל</option>` +
    Object.entries(cfg.products)
      .map(([k, p]) => `<option value="${esc(k)}">${esc(p.title)}</option>`)
      .join("");
  if (keepFilterProd && keepFilterProd in cfg.products) {
    filterProduct.value = keepFilterProd;
  }

  const editStatus = qs<HTMLSelectElement>("#editForm [name=status]");
  const keepEditStatus = editStatus.value;
  editStatus.innerHTML = cfg.statuses
    .map((s) => `<option value="${esc(s.key)}">${esc(s.label)}</option>`)
    .join("");
  if (keepEditStatus && cfg.statuses.some((s) => s.key === keepEditStatus)) {
    editStatus.value = keepEditStatus;
  }

  // If edit dialog is currently open, refresh product chips preserving checked items
  if (qs<HTMLDialogElement>("#editDlg").open) {
    renderProductChips(getSelectedProducts());
  }

  renderAlerts();
  renderDueBanner();
  renderTable();
}

function renderAlerts(): void {
  if (!state) return;
  qs("#alerts").innerHTML = state.notifications
    .map((n) => {
      const iconName =
        n.kind === "error" ? "alert-triangle" : n.kind === "followup_manual" ? "phone" : "bell";
      return `
    <div class="alert ${n.kind === "followup_manual" ? "manual" : n.kind === "error" ? "error" : ""}">
      <span class="alert-icon">${renderIcon(iconName, { size: 17 })}</span>
      <span>${esc(n.text)}</span>
      <button type="button" data-read="${n.id}">הבנתי</button>
    </div>`;
    })
    .join("");
}

function renderDueBanner(): void {
  if (!state) return;
  const today = localTodayIso();
  const dueCount = state.leads.filter((l) => l.next_contact_date && l.next_contact_date <= today).length;
  const btn = qs<HTMLButtonElement>("#dueBannerBtn");
  if (dueCount > 0) {
    btn.hidden = false;
    btn.innerHTML = `${renderIcon("calendar-clock", { size: 15 })}<span>${dueCount} לקוחות ליצירת קשר היום / באיחור</span>`;
  } else {
    btn.hidden = true;
  }

  const overdueChip = document.querySelector<HTMLButtonElement>('#mobileQuickDates button[data-qdate="overdue_today"]');
  if (overdueChip) {
    overdueChip.textContent = dueCount > 0 ? `באיחור והיום (${dueCount})` : "באיחור והיום";
  }
}

function readFilters(): TableFilters {
  return {
    name: qs<HTMLInputElement>("#filterName").value,
    phone: qs<HTMLInputElement>("#filterPhone").value,
    email: qs<HTMLInputElement>("#filterEmail").value,
    nextContact: qs<HTMLSelectElement>("#filterNextContact").value as NextContactFilter,
    status: qs<HTMLSelectElement>("#filterStatus").value,
    product: qs<HTMLSelectElement>("#filterProduct").value,
  };
}

function syncFilterControls(): void {
  const f = readFilters();
  const secondaryCount = [f.phone.trim(), f.email.trim(), f.status, f.product].filter(Boolean).length;
  const toggleBtn = qs<HTMLButtonElement>("#toggleFiltersBtn");
  toggleBtn.innerHTML = `${renderIcon("sliders", { size: 15 })}<span>${secondaryCount > 0 ? `סינון (${secondaryCount})` : "סינון"}</span>`;
  toggleBtn.classList.toggle("has-active", secondaryCount > 0);

  document.querySelectorAll<HTMLButtonElement>("#mobileQuickDates .qchip").forEach((chip) => {
    chip.classList.toggle("on", (chip.dataset.qdate ?? "") === f.nextContact);
  });

  const mobileSort = qs<HTMLSelectElement>("#mobileSort");
  const sortVal = `${sortKey}:${sortDir}`;
  if (Array.from(mobileSort.options).some((o) => o.value === sortVal)) {
    mobileSort.value = sortVal;
  }
}

function hasActiveFilters(): boolean {
  return hasAnyFilter(readFilters());
}

function visibleLeads(): Lead[] {
  if (!state) return [];
  return filterAndSortLeads(
    state.leads,
    readFilters(),
    { key: sortKey, dir: sortDir },
    statusLabelMap(),
    localTodayIso(),
    addLocalDaysIso(7),
  );
}

function nextContactBadge(iso: string | null): string {
  if (!iso) return `<span class="muted">—</span>`;
  const today = localTodayIso();
  const formatted = fmtDateFull(iso);
  if (iso < today) {
    return `<span class="date-pill overdue" title="תאריך יצירת קשר עבר">באיחור · ${esc(formatted)}</span>`;
  }
  if (iso === today) {
    return `<span class="date-pill today" title="ליצירת קשר היום">היום · ${esc(formatted)}</span>`;
  }
  return `<span class="date-pill upcoming">${esc(formatted)}</span>`;
}

function nextContactUrgency(iso: string | null): "" | "is-overdue" | "is-today" {
  if (!iso) return "";
  const today = localTodayIso();
  if (iso < today) return "is-overdue";
  if (iso === today) return "is-today";
  return "";
}

function renderProductsCell(products: string[]): string {
  if (!state || products.length === 0) return `<span class="muted">—</span>`;
  return `<div class="prod-tags">${products
    .map((k) => `<span class="badge">${esc(state!.config.products[k]?.title || k)}</span>`)
    .join("")}</div>`;
}

function sortIndicator(key: SortKey): string {
  if (sortKey !== key) return "";
  return renderIcon(sortDir === "asc" ? "arrow-up" : "arrow-down", { size: 13, className: "sort-icon" });
}

function buildStatusOptions(leadStatus: string): string {
  const statuses = state?.config.statuses ?? [];
  const statusOptions = statuses
    .map(
      (s) =>
        `<option value="${esc(s.key)}" ${s.key === leadStatus ? "selected" : ""}>${esc(s.label)}</option>`,
    )
    .join("");
  const unknownStatusOpt =
    leadStatus && !statuses.some((s) => s.key === leadStatus)
      ? `<option value="${esc(leadStatus)}" selected>${esc(leadStatus)}</option>`
      : "";
  return `${unknownStatusOpt}${statusOptions}`;
}

function renderMobileCards(leads: Lead[]): string {
  if (leads.length === 0) {
    return `<div class="mobile-cards"><div class="no-results-card">לא נמצאו לקוחות התואמים לסינון</div></div>`;
  }
  const cards = leads
    .map((l) => {
      const urgency = nextContactUrgency(l.next_contact_date);
      const location = [l.city, l.address].filter(Boolean).join(" · ");
      const phoneHref = l.phone.replace(/[^\d+]/g, "");
      const prodsHtml =
        l.products.length > 0
          ? `<div class="prod-tags">${l.products
              .map((k) => `<span class="badge">${esc(state!.config.products[k]?.title || k)}</span>`)
              .join("")}</div>`
          : "";

      return `<article class="m-card ${urgency}">
        <div class="m-card-head">
          <div class="m-card-title">
            <button type="button" class="name-link m-name" data-act="edit" data-id="${l.id}">${esc(l.full_name)}</button>
            ${l.organization ? `<div class="sub-meta">${esc(l.organization)}</div>` : ""}
          </div>
          <div class="m-card-date">${l.next_contact_date ? nextContactBadge(l.next_contact_date) : ""}</div>
        </div>
        <div class="m-card-meta">
          <select class="status-inline" data-status-lead="${l.id}" aria-label="סטטוס עבור ${esc(l.full_name)}">
            ${buildStatusOptions(l.status)}
          </select>
          ${l.phone ? `<span class="m-meta-item">${renderIcon("phone", { size: 13 })}<span dir="ltr">${esc(l.phone)}</span></span>` : ""}
          ${location ? `<span class="m-meta-item">${renderIcon("map-pin", { size: 13 })}<span>${esc(location)}</span></span>` : ""}
          ${l.email ? `<span class="m-meta-item m-email">${renderIcon("mail", { size: 13 })}<span class="m-email-text" dir="ltr">${esc(l.email)}</span></span>` : ""}
          ${l.id_number ? `<span class="m-meta-item" dir="ltr">ת"ז/ח"פ: ${esc(l.id_number)}</span>` : ""}
        </div>
        ${prodsHtml}
        ${l.notes ? `<div class="m-notes">${esc(l.notes)}</div>` : ""}
        <div class="m-card-actions">
          ${l.phone ? `<a class="m-act-btn btn-call" href="tel:${esc(phoneHref)}">${renderIcon("phone", { size: 15 })}<span>התקשר</span></a>` : ""}
          <button type="button" class="m-act-btn btn-wa" data-act="wa" data-id="${l.id}" ${l.phone ? "" : "disabled"}>${renderIcon("whatsapp", { size: 15 })}<span>וואטסאפ</span></button>
          <button type="button" class="m-act-btn btn-mail" data-act="mail" data-id="${l.id}" ${l.email ? "" : "disabled"}>${renderIcon("mail", { size: 15 })}<span>מייל</span></button>
          <button type="button" class="m-act-btn btn-edit" data-act="edit" data-id="${l.id}">${renderIcon("pencil", { size: 15 })}<span>כרטיס</span></button>
        </div>
      </article>`;
    })
    .join("");
  return `<div class="mobile-cards">${cards}</div>`;
}

function renderTable(): void {
  if (!state) return;
  syncFilterControls();
  const leads = visibleLeads();
  const total = state.leads.length;
  const filtered = hasActiveFilters();

  qs<HTMLButtonElement>("#clearFiltersBtn").hidden = !filtered;
  qs("#tableCount").textContent = filtered
    ? `מציג ${leads.length} מתוך ${total} לקוחות`
    : `${total} לקוחות`;

  if (total === 0) {
    qs("#tableWrap").innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">${renderIcon("clipboard-list", { size: 32 })}</div>
        <h3>עדיין אין לקוחות במערכת</h3>
        <p>לחץ על "יצירת לקוח/ה" כדי להוסיף לקוח ראשון, או ייבא קובץ לקוחות קיים.</p>
        <button type="button" class="primary" data-act="create">${renderIcon("user-plus", { size: 16 })}<span>יצירת לקוח/ה</span></button>
      </div>`;
    return;
  }

  const rows = leads
    .map(
      (l) => `<tr>
        <td class="col-name">
          <button type="button" class="name-link" data-act="edit" data-id="${l.id}">${esc(l.full_name)}</button>
          ${l.organization ? `<div class="sub-meta">${esc(l.organization)}</div>` : ""}
        </td>
        <td dir="ltr">${esc(l.id_number) || '<span class="muted">—</span>'}</td>
        <td dir="ltr">${esc(l.phone) || '<span class="muted">—</span>'}</td>
        <td dir="ltr">${l.email ? `<a class="email-link" href="mailto:${esc(l.email)}">${esc(l.email)}</a>` : '<span class="muted">—</span>'}</td>
        <td class="col-addr">${esc(l.address) || '<span class="muted">—</span>'}</td>
        <td>${esc(l.city) || '<span class="muted">—</span>'}</td>
        <td>${nextContactBadge(l.next_contact_date)}</td>
        <td>
          <select class="status-inline" data-status-lead="${l.id}" aria-label="סטטוס עבור ${esc(l.full_name)}">
            ${buildStatusOptions(l.status)}
          </select>
        </td>
        <td class="col-prods">${renderProductsCell(l.products)}</td>
        <td class="col-actions">
          <div class="row-actions">
            <button type="button" class="icon-btn btn-wa" data-act="wa" data-id="${l.id}" ${l.phone ? "" : "disabled"} title="${l.phone ? "שלח וואטסאפ" : "אין טלפון"}" aria-label="שלח וואטסאפ">${renderIcon("whatsapp", { size: 16 })}</button>
            <button type="button" class="icon-btn btn-mail" data-act="mail" data-id="${l.id}" ${l.email ? "" : "disabled"} title="${l.email ? "שלח מייל ל-" + esc(l.email) : "אין אימייל"}" aria-label="שלח מייל">${renderIcon("mail", { size: 16 })}</button>
            <button type="button" class="icon-btn" data-act="edit" data-id="${l.id}" title="פתח כרטיס לקוח" aria-label="פתח כרטיס לקוח">${renderIcon("pencil", { size: 15 })}</button>
          </div>
        </td>
      </tr>`,
    )
    .join("");

  qs("#tableWrap").innerHTML = `
    <div class="table-card">
      <table>
        <thead>
          <tr>
            <th><button type="button" class="th-sort" data-sort="full_name">שם מלא${sortIndicator("full_name")}</button></th>
            <th>ת"ז/ח"פ</th>
            <th>טלפון</th>
            <th>כתובת מייל</th>
            <th>פרטי כתובת</th>
            <th>יישוב</th>
            <th><button type="button" class="th-sort" data-sort="next_contact_date">התאריך הבא ליצירת קשר${sortIndicator("next_contact_date")}</button></th>
            <th><button type="button" class="th-sort" data-sort="status">סטטוס${sortIndicator("status")}</button></th>
            <th>מוצרים / מופעים</th>
            <th>פעולות</th>
          </tr>
        </thead>
        <tbody>${rows || `<tr><td colspan="10" class="no-results">לא נמצאו לקוחות התואמים לסינון</td></tr>`}</tbody>
      </table>
    </div>
    ${renderMobileCards(leads)}`;
}

// ----------------------------------------------------------------- product chips
function renderProductChips(selected: string[]): void {
  if (!state) return;
  const selectedSet = new Set(selected);
  const entries = Object.entries(state.config.products);
  const container = qs("#productChips");
  if (entries.length === 0) {
    container.innerHTML = `<span class="muted">אין מוצרים עדיין – הוסף למטה</span>`;
    return;
  }
  container.innerHTML = entries
    .map(
      ([key, p]) => `
    <label class="prod-chip ${selectedSet.has(key) ? "checked" : ""}">
      <input type="checkbox" name="products" value="${esc(key)}" ${selectedSet.has(key) ? "checked" : ""}>
      <span>${esc(p.title)}</span>
    </label>`,
    )
    .join("");
}

function getSelectedProducts(): string[] {
  return Array.from(
    document.querySelectorAll<HTMLInputElement>('#productChips input[type="checkbox"]:checked'),
  ).map((el) => el.value);
}

// ----------------------------------------------------------------- actions
async function sendWhatsapp(id: number): Promise<void> {
  const win = window.open("about:blank", "_blank");
  try {
    const { url } = await api<{ url: string; lead: Lead }>("POST", `/api/leads/${id}/whatsapp`);
    if (win) win.location.href = url;
    else window.location.href = url;
    toast("וואטסאפ נפתח עם הודעה מוכנה – לחץ שליחה");
    await load();
  } catch (err) {
    win?.close();
    toast(err instanceof Error ? err.message : String(err));
  }
}

async function sendMailAction(id: number): Promise<void> {
  try {
    const { mode, lead } = await api<{ mode: MessageMode; lead: Lead }>("POST", `/api/leads/${id}/email`);
    const days = state?.config.followup_days ?? 4;
    if (mode === "simulated") {
      toast(`מצב הדגמה: המייל ל${lead.full_name} נרשם (לא נשלח בפועל)`);
    } else {
      toast(`המייל נשלח ל${lead.full_name} · מעקב בעוד ${days} ימים`, "success");
    }
    await load();
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
}

function openCreate(): void {
  if (!state) return;
  editingId = null;
  const f = qs<HTMLFormElement>("#editForm");
  f.reset();
  (f.elements.namedItem("status") as HTMLSelectElement).value = defaultStatusKey();
  (f.elements.namedItem("contact_date") as HTMLInputElement).value = localTodayIso();
  renderProductChips([]);
  qs<HTMLInputElement>("#newProductInline").value = "";
  qs("#editTitle").textContent = "יצירת לקוח/ה";
  qs("#delBtn").hidden = true;
  qs("#logBox").hidden = true;
  qs("#followupDueWrap").hidden = true;
  qs<HTMLDialogElement>("#editDlg").showModal();
  (f.elements.namedItem("full_name") as HTMLInputElement).focus();
}

async function openEdit(id: number): Promise<void> {
  if (!state) return;
  const lead = state.leads.find((x) => x.id === id);
  if (!lead) return;
  editingId = id;
  const f = qs<HTMLFormElement>("#editForm");
  const fields: Array<keyof Lead> = [
    "full_name",
    "id_number",
    "phone",
    "email",
    "address",
    "city",
    "region",
    "organization",
    "status",
    "next_contact_date",
    "contact_date",
    "event_date",
    "notes",
    "tags",
  ];
  for (const k of fields) {
    const el = f.elements.namedItem(k) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null;
    if (el) el.value = String(lead[k] ?? "");
  }
  const dueEl = f.elements.namedItem("followup_due_at") as HTMLInputElement;
  dueEl.value = (lead.followup_due_at || "").slice(0, 16);
  renderProductChips(lead.products);
  qs<HTMLInputElement>("#newProductInline").value = "";
  qs("#editTitle").textContent = `כרטיס לקוח – ${lead.full_name}`;
  qs("#delBtn").hidden = false;
  qs("#logBox").hidden = false;
  qs("#followupDueWrap").hidden = false;
  qs<HTMLDetailsElement>("#logBox").open = false;

  qs("#logList").innerHTML = "<div>טוען…</div>";
  qs<HTMLDialogElement>("#editDlg").showModal();

  try {
    const log = await api<MessageLogEntry[]>("GET", `/api/leads/${id}/log`);
    const channelLabel: Record<MessageChannel, string> = {
      whatsapp: "וואטסאפ",
      email: "מייל",
      followup: "מייל מעקב",
    };
    const modeLabel: Record<MessageMode, string> = {
      sent: "נשלח",
      simulated: "הדגמה",
      failed: "נכשל",
      opened: "נפתח",
    };
    qs("#logList").innerHTML = log.length
      ? log
          .map(
            (m) =>
              `<div><b>${channelLabel[m.channel]}</b> · ${modeLabel[m.mode]} · ${new Date(m.sent_at).toLocaleString("he-IL")}${m.error ? `<br><small>${esc(m.error)}</small>` : ""}</div>`,
          )
          .join("")
      : "<div>עדיין לא נשלחו הודעות</div>";
  } catch {
    qs("#logList").innerHTML = "<div>לא ניתן לטעון היסטוריית הודעות</div>";
  }
}

async function addInlineProduct(): Promise<void> {
  const input = qs<HTMLInputElement>("#newProductInline");
  const title = input.value.trim();
  if (!title || !state) return;
  try {
    const saved = await api<ProductConfig>("POST", "/api/settings/products", { title });
    const currentSelected = getSelectedProducts();
    if (!currentSelected.includes(saved.key)) {
      currentSelected.push(saved.key);
    }
    state.config.products[saved.key] = { title: saved.title };
    const filterProduct = qs<HTMLSelectElement>("#filterProduct");
    const keepFilterProd = filterProduct.value;
    filterProduct.innerHTML =
      `<option value="">מוצר / מופע: הכל</option>` +
      Object.entries(state.config.products)
        .map(([k, p]) => `<option value="${esc(k)}">${esc(p.title)}</option>`)
        .join("");
    if (keepFilterProd && keepFilterProd in state.config.products) {
      filterProduct.value = keepFilterProd;
    }
    input.value = "";
    renderProductChips(currentSelected);
    toast(`המוצר "${saved.title}" נוסף ונבחר`, "success");
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
}

// ------------------------------------------------------------------ events
const settingsController = initSettingsDialog(load);
initImportDialog(load);

qs("#newCustomerBtn").addEventListener("click", openCreate);

qs("#manageStatusesShortcut").addEventListener("click", () => {
  void settingsController.open("statuses");
});

qs("#toggleFiltersBtn").addEventListener("click", () => {
  const box = qs("#extraFilters");
  const open = box.classList.toggle("open");
  qs("#toggleFiltersBtn").setAttribute("aria-expanded", String(open));
});

qs("#mobileQuickDates").addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>("button[data-qdate]");
  if (!btn) return;
  qs<HTMLSelectElement>("#filterNextContact").value = btn.dataset.qdate ?? "";
  renderTable();
});

qs<HTMLSelectElement>("#mobileSort").addEventListener("change", (e) => {
  const [k, d] = (e.currentTarget as HTMLSelectElement).value.split(":");
  if (k && (d === "asc" || d === "desc")) {
    sortKey = k as SortKey;
    sortDir = d;
    renderTable();
  }
});

qs("#dueBannerBtn").addEventListener("click", () => {
  qs<HTMLSelectElement>("#filterNextContact").value = "overdue_today";
  sortKey = "next_contact_date";
  sortDir = "asc";
  renderTable();
});

for (const id of ["#filterName", "#filterPhone", "#filterEmail"]) {
  qs<HTMLInputElement>(id).addEventListener("input", renderTable);
}
for (const id of ["#filterNextContact", "#filterStatus", "#filterProduct"]) {
  qs<HTMLSelectElement>(id).addEventListener("change", renderTable);
}

qs("#clearFiltersBtn").addEventListener("click", () => {
  qs<HTMLInputElement>("#filterName").value = "";
  qs<HTMLInputElement>("#filterPhone").value = "";
  qs<HTMLInputElement>("#filterEmail").value = "";
  qs<HTMLSelectElement>("#filterNextContact").value = "";
  qs<HTMLSelectElement>("#filterStatus").value = "";
  qs<HTMLSelectElement>("#filterProduct").value = "";
  renderTable();
});

qs("#productChips").addEventListener("change", (e) => {
  const cb = (e.target as HTMLElement | null)?.closest<HTMLInputElement>('input[type="checkbox"]');
  if (cb) {
    cb.closest(".prod-chip")?.classList.toggle("checked", cb.checked);
  }
});

qs("#addProductInlineBtn").addEventListener("click", () => void addInlineProduct());
qs<HTMLInputElement>("#newProductInline").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    void addInlineProduct();
  }
});

document.addEventListener("click", async (e) => {
  const target = e.target as HTMLElement | null;
  const btn = target?.closest<HTMLButtonElement>("button");
  if (!btn) return;

  if (btn.dataset.sort) {
    const nextKey = btn.dataset.sort as SortKey;
    if (sortKey === nextKey) {
      sortDir = sortDir === "asc" ? "desc" : "asc";
    } else {
      sortKey = nextKey;
      sortDir = "asc";
    }
    renderTable();
    return;
  }

  if (btn.dataset.dateOffset !== undefined) {
    const input = qs<HTMLFormElement>("#editForm").elements.namedItem("next_contact_date") as HTMLInputElement;
    input.value = applyDatePreset(btn.dataset.dateOffset);
    return;
  }

  const id = Number(btn.dataset.id);
  if (btn.dataset.act === "create") openCreate();
  else if (btn.dataset.act === "wa") await sendWhatsapp(id);
  else if (btn.dataset.act === "mail") await sendMailAction(id);
  else if (btn.dataset.act === "edit") await openEdit(id);
  else if (btn.dataset.read) {
    await api("POST", "/api/notifications/read", { id: Number(btn.dataset.read) });
    await load();
  }
});

document.addEventListener("change", async (e) => {
  const sel = (e.target as HTMLElement | null)?.closest<HTMLSelectElement>("select[data-status-lead]");
  if (!sel) return;
  const leadId = Number(sel.dataset.statusLead);
  try {
    await api<Lead>("PUT", `/api/leads/${leadId}`, { status: sel.value });
    toast("הסטטוס עודכן", "success");
    await load();
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
    await load();
  }
});

qs("#runNow").addEventListener("click", async () => {
  try {
    await api("POST", "/api/run-followups");
    toast("הבדיקה הושלמה", "success");
    await load();
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
});

qs("#cancelBtn").addEventListener("click", () => qs<HTMLDialogElement>("#editDlg").close());
qs("#closeEditX").addEventListener("click", () => qs<HTMLDialogElement>("#editDlg").close());

qs<HTMLFormElement>("#editForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.currentTarget as HTMLFormElement;
  const fd = new FormData(form);
  const payload: Record<string, unknown> = {
    full_name: String(fd.get("full_name") ?? ""),
    id_number: String(fd.get("id_number") ?? ""),
    phone: String(fd.get("phone") ?? ""),
    email: String(fd.get("email") ?? ""),
    address: String(fd.get("address") ?? ""),
    city: String(fd.get("city") ?? ""),
    region: String(fd.get("region") ?? ""),
    organization: String(fd.get("organization") ?? ""),
    status: String(fd.get("status") ?? ""),
    products: getSelectedProducts(),
    next_contact_date: String(fd.get("next_contact_date") ?? "") || null,
    contact_date: String(fd.get("contact_date") ?? "") || null,
    event_date: String(fd.get("event_date") ?? "") || null,
    tags: String(fd.get("tags") ?? ""),
    notes: String(fd.get("notes") ?? ""),
  };
  if (editingId !== null) {
    payload.followup_due_at = String(fd.get("followup_due_at") ?? "") || null;
  }

  try {
    if (editingId === null) {
      await api<Lead>("POST", "/api/leads", payload);
      toast("הלקוח נוסף", "success");
    } else {
      await api<Lead>("PUT", `/api/leads/${editingId}`, payload);
      toast("השינויים נשמרו", "success");
    }
    qs<HTMLDialogElement>("#editDlg").close();
    await load();
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
});

qs("#delBtn").addEventListener("click", async () => {
  if (editingId === null) return;
  if (!confirm("למחוק את הלקוח לצמיתות?")) return;
  try {
    await api("DELETE", `/api/leads/${editingId}`);
    qs<HTMLDialogElement>("#editDlg").close();
    toast("הלקוח נמחק", "success");
    await load();
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
});

void load();
window.setInterval(() => void load(), 60_000);
