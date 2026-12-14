import type {
  AppStateResponse,
  Lead,
  LeadStatus,
  MessageChannel,
  MessageLogEntry,
  MessageMode,
} from "../shared/types.js";
import { api, esc, qs, toast } from "./api.js";
import { initImportDialog } from "./import.js";
import { initSettingsDialog } from "./settings.js";

let state: AppStateResponse | null = null;
let view: "board" | "table" = localStorage.getItem("crmView") === "table" ? "table" : "board";
let editingId: number | null = null;

const fmtDate = (iso: string | null): string =>
  iso ? new Date(iso).toLocaleDateString("he-IL", { day: "2-digit", month: "2-digit" }) : "";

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

  for (const sel of [
    qs<HTMLSelectElement>("#quickAdd [name=product]"),
    qs<HTMLSelectElement>("#editForm [name=product]"),
  ]) {
    const keep = sel.value;
    sel.innerHTML = Object.entries(cfg.products)
      .map(([k, p]) => `<option value="${esc(k)}">${esc(p.title)}</option>`)
      .join("");
    if (keep && keep in cfg.products) sel.value = keep;
  }

  qs<HTMLSelectElement>("#editForm [name=status]").innerHTML = Object.entries(cfg.statuses)
    .map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`)
    .join("");

  renderAlerts();
  qs("#board").hidden = view !== "board";
  qs("#tableWrap").hidden = view !== "table";
  qs("#viewBoard").classList.toggle("on", view === "board");
  qs("#viewTable").classList.toggle("on", view === "table");
  if (view === "board") renderBoard();
  else renderTable();
}

function renderAlerts(): void {
  if (!state) return;
  qs("#alerts").innerHTML = state.notifications
    .map(
      (n) => `
    <div class="alert ${n.kind === "followup_manual" ? "manual" : n.kind === "error" ? "error" : ""}">
      <span>${n.kind === "error" ? "⚠️" : n.kind === "followup_manual" ? "📞" : "🔔"}</span>
      <span>${esc(n.text)}</span>
      <button type="button" data-read="${n.id}">הבנתי</button>
    </div>`,
    )
    .join("");
}

function visibleLeads(): Lead[] {
  if (!state) return [];
  const q = qs<HTMLInputElement>("#search").value.trim().toLowerCase();
  if (!q) return state.leads;
  return state.leads.filter((l) =>
    [l.full_name, l.phone, l.email, l.organization, l.notes, l.city, l.tags]
      .join(" ")
      .toLowerCase()
      .includes(q),
  );
}

function timerInfo(l: Lead): string {
  if (l.status === "offer_sent" && l.followup_due_at) {
    const days = Math.ceil((new Date(l.followup_due_at).getTime() - Date.now()) / 86_400_000);
    return `<div class="timer">⏳ מעקב אוטומטי ${days > 0 ? `בעוד ${days} ימים` : "היום"} (${fmtDate(l.followup_due_at)})</div>`;
  }
  if (l.followup_sent_at) {
    return `<div class="timer done">✓ מעקב נשלח ב-${fmtDate(l.followup_sent_at)}</div>`;
  }
  return "";
}

function eventInfo(l: Lead): string {
  if (!l.event_date) return "";
  const days = Math.ceil((new Date(l.event_date).getTime() - Date.now()) / 86_400_000);
  const cls = days >= 0 && days <= 14 ? "soon" : "";
  return `<div class="meta ${cls}">📅 אירוע: ${fmtDate(l.event_date)}${cls ? ` (בעוד ${days} ימים)` : ""}</div>`;
}

function actionButtons(l: Lead): string {
  return `<div class="actions">
    <button type="button" class="btn-wa" data-act="wa" data-id="${l.id}" ${l.phone ? "" : "disabled"} title="${l.phone ? "פותח וואטסאפ עם הודעה מוכנה" : "אין טלפון – הוסף בעריכה"}">💬 וואטסאפ</button>
    <button type="button" class="btn-mail" data-act="mail" data-id="${l.id}" ${l.email ? "" : "disabled"} title="${l.email ? "שולח ל-" + esc(l.email) : "אין אימייל – הוסף בעריכה"}">✉️ מייל</button>
  </div>`;
}

function renderBoard(): void {
  if (!state) return;
  const leads = visibleLeads();
  const board = qs("#board");
  const statusEntries = Object.entries(state.config.statuses) as Array<[LeadStatus, string]>;
  board.style.gridTemplateColumns = `repeat(${statusEntries.length}, minmax(220px, 1fr))`;
  board.innerHTML = statusEntries
    .map(([key, label]) => {
      const items = leads.filter((l) => l.status === key);
      return `<div class="col" data-status="${key}">
      <h3>${esc(label)} <span class="count">${items.length}</span></h3>
      ${items
        .map(
          (l) => `
        <div class="card" draggable="true" data-id="${l.id}">
          <div class="name"><span>${esc(l.full_name)}</span><button type="button" data-act="edit" data-id="${l.id}" title="עריכה">✎</button></div>
          <div class="meta" dir="ltr" style="text-align:start">${esc(l.phone)}</div>
          <span class="badge ${l.product === "general" ? "review" : ""}">${esc(state!.config.products[l.product]?.title || l.product)}</span>
          ${l.organization ? `<div class="meta">🏢 ${esc(l.organization)}</div>` : ""}
          ${l.city ? `<div class="meta">📍 ${esc(l.city)}${l.region === "שרון והסביבה" ? " · שרון" : ""}</div>` : ""}
          ${l.tags ? `<div class="tags">${l.tags.split(",").map((t) => `<span>${esc(t.trim())}</span>`).join("")}</div>` : ""}
          ${eventInfo(l)}${timerInfo(l)}${actionButtons(l)}
        </div>`,
        )
        .join("")}
    </div>`;
    })
    .join("");
}

function renderTable(): void {
  if (!state) return;
  const rows = visibleLeads()
    .map(
      (l) => `<tr>
    <td><b>${esc(l.full_name)}</b></td><td dir="ltr">${esc(l.phone)}</td><td>${esc(l.organization)}</td>
    <td>${esc(state!.config.products[l.product]?.title || l.product)}</td>
    <td>${esc(state!.config.statuses[l.status])}</td>
    <td>${fmtDate(l.event_date)}</td>
    <td>${l.status === "offer_sent" && l.followup_due_at ? "מעקב " + fmtDate(l.followup_due_at) : l.followup_sent_at ? "✓ נשלח " + fmtDate(l.followup_sent_at) : ""}</td>
    <td>${actionButtons(l)}</td>
    <td><button type="button" data-act="edit" data-id="${l.id}">✎</button></td></tr>`,
    )
    .join("");
  qs("#tableWrap").innerHTML =
    `<table><thead><tr><th>שם</th><th>טלפון</th><th>ארגון</th><th>מוצר</th><th>סטטוס</th><th>אירוע</th><th>מעקב</th><th>פעולות</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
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
    toast(
      mode === "simulated"
        ? `מצב הדגמה: המייל ל${lead.full_name} נרשם (לא נשלח בפועל)`
        : `המייל נשלח ל${lead.full_name} ✓ מעקב בעוד ${days} ימים`,
    );
    await load();
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
}

async function openEdit(id: number): Promise<void> {
  if (!state) return;
  const lead = state.leads.find((x) => x.id === id);
  if (!lead) return;
  editingId = id;
  const f = qs<HTMLFormElement>("#editForm");
  const fields: Array<keyof Lead> = [
    "full_name",
    "phone",
    "email",
    "organization",
    "product",
    "status",
    "contact_date",
    "event_date",
    "notes",
    "city",
    "region",
    "tags",
  ];
  for (const k of fields) {
    const el = f.elements.namedItem(k) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null;
    if (el) el.value = String(lead[k] ?? "");
  }
  const dueEl = f.elements.namedItem("followup_due_at") as HTMLInputElement;
  dueEl.value = (lead.followup_due_at || "").slice(0, 16);
  qs("#editTitle").textContent = `עריכת ${lead.full_name}`;
  qs<HTMLDetailsElement>("#logBox").open = false;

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
  qs<HTMLDialogElement>("#editDlg").showModal();
}

// ------------------------------------------------------------------ events
document.addEventListener("click", async (e) => {
  const target = e.target as HTMLElement | null;
  const btn = target?.closest<HTMLButtonElement>("button");
  if (!btn) return;
  const id = Number(btn.dataset.id);
  if (btn.dataset.act === "wa") await sendWhatsapp(id);
  else if (btn.dataset.act === "mail") await sendMailAction(id);
  else if (btn.dataset.act === "edit") await openEdit(id);
  else if (btn.dataset.read) {
    await api("POST", "/api/notifications/read", { id: Number(btn.dataset.read) });
    await load();
  }
});

qs<HTMLFormElement>("#quickAdd").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.currentTarget as HTMLFormElement;
  const data = Object.fromEntries(new FormData(form));
  try {
    await api<Lead>("POST", "/api/leads", data);
    const productSelect = form.elements.namedItem("product") as HTMLSelectElement;
    const product = productSelect.value;
    form.reset();
    productSelect.value = product;
    (form.elements.namedItem("full_name") as HTMLInputElement).focus();
    toast("הליד נוסף ✓");
    await load();
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
});

qs("#moreToggle").addEventListener("click", () => {
  const m = qs("#moreFields");
  m.hidden = !m.hidden;
});
qs<HTMLInputElement>("#search").addEventListener("input", render);
qs("#viewBoard").addEventListener("click", () => {
  view = "board";
  localStorage.setItem("crmView", view);
  render();
});
qs("#viewTable").addEventListener("click", () => {
  view = "table";
  localStorage.setItem("crmView", view);
  render();
});
qs("#runNow").addEventListener("click", async () => {
  try {
    await api("POST", "/api/run-followups");
    toast("הבדיקה הושלמה");
    await load();
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
});

qs("#cancelBtn").addEventListener("click", () => qs<HTMLDialogElement>("#editDlg").close());
qs<HTMLFormElement>("#editForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (editingId === null) return;
  const data = Object.fromEntries(new FormData(e.currentTarget as HTMLFormElement));
  try {
    await api<Lead>("PUT", `/api/leads/${editingId}`, data);
    qs<HTMLDialogElement>("#editDlg").close();
    await load();
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
});
qs("#delBtn").addEventListener("click", async () => {
  if (editingId === null) return;
  if (!confirm("למחוק את הליד לצמיתות?")) return;
  try {
    await api("DELETE", `/api/leads/${editingId}`);
    qs<HTMLDialogElement>("#editDlg").close();
    await load();
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
});

// Drag & drop between columns = status change
let dragId: number | null = null;
document.addEventListener("dragstart", (e) => {
  const card = (e.target as HTMLElement | null)?.closest<HTMLElement>(".card");
  if (card) {
    dragId = Number(card.dataset.id);
    card.classList.add("dragging");
  }
});
document.addEventListener("dragend", (e) => {
  (e.target as HTMLElement | null)?.closest(".card")?.classList.remove("dragging");
  document.querySelectorAll(".col.over").forEach((c) => c.classList.remove("over"));
});
document.addEventListener("dragover", (e) => {
  const col = (e.target as HTMLElement | null)?.closest(".col");
  if (col && dragId) {
    e.preventDefault();
    col.classList.add("over");
  }
});
document.addEventListener("dragleave", (e) => {
  (e.target as HTMLElement | null)?.closest(".col")?.classList.remove("over");
});
document.addEventListener("drop", async (e) => {
  const col = (e.target as HTMLElement | null)?.closest<HTMLElement>(".col");
  if (!col || !dragId || !state) return;
  e.preventDefault();
  const lead = state.leads.find((l) => l.id === dragId);
  dragId = null;
  if (!lead) return;
  const nextStatus = col.dataset.status as LeadStatus | undefined;
  if (!nextStatus || lead.status === nextStatus) {
    render();
    return;
  }
  try {
    await api<Lead>("PUT", `/api/leads/${lead.id}`, { status: nextStatus });
    if (nextStatus === "offer_sent") {
      toast(`טיימר מעקב הופעל – בעוד ${state.config.followup_days} ימים יישלח מייל`);
    }
    await load();
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
});

initImportDialog(load);
initSettingsDialog(load);

void load();
window.setInterval(() => void load(), 60_000);
