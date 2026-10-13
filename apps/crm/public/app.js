"use strict";
const $ = (sel) => document.querySelector(sel);
let state = { leads: [], notifications: [], config: null };
let view = localStorage.getItem("crmView") || "board";
let editingId = null;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtDate = (iso) => iso ? new Date(iso).toLocaleDateString("he-IL", { day: "2-digit", month: "2-digit" }) : "";

function serverDown() {
  throw new Error("אין חיבור לשרת. ודא שהחלון של run.bat (או server.py) פתוח, ואז רענן את הדף");
}

async function api(method, url, body) {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }).catch(serverDown);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "שגיאה");
  return data;
}

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove("show"), 3200);
}

async function load() {
  state = await api("GET", "/api/state");
  render();
}

// ------------------------------------------------------------------ render
function render() {
  const cfg = state.config;
  $("#bizName").textContent = cfg.business_name;
  const pill = $("#mailMode");
  pill.textContent = cfg.email_mode === "real" ? "מייל: פעיל" : "מייל: מצב הדגמה (לא נשלח בפועל)";
  pill.classList.toggle("real", cfg.email_mode === "real");

  for (const sel of [$("#quickAdd [name=product]"), $("#editForm [name=product]")]) {
    const keep = sel.value;
    sel.innerHTML = Object.entries(cfg.products).map(([k, p]) => `<option value="${k}">${esc(p.title)}</option>`).join("");
    if (keep) sel.value = keep;
  }
  $("#editForm [name=status]").innerHTML = Object.entries(cfg.statuses).map(([k, v]) => `<option value="${k}">${v}</option>`).join("");

  renderAlerts();
  $("#board").hidden = view !== "board";
  $("#tableWrap").hidden = view !== "table";
  $("#viewBoard").classList.toggle("on", view === "board");
  $("#viewTable").classList.toggle("on", view === "table");
  view === "board" ? renderBoard() : renderTable();
}

function renderAlerts() {
  $("#alerts").innerHTML = state.notifications.map((n) => `
    <div class="alert ${n.kind === "followup_manual" ? "manual" : n.kind === "error" ? "error" : ""}">
      <span>${n.kind === "error" ? "⚠️" : n.kind === "followup_manual" ? "📞" : "🔔"}</span>
      <span>${esc(n.text)}</span>
      <button data-read="${n.id}">הבנתי</button>
    </div>`).join("");
}

function visibleLeads() {
  const q = $("#search").value.trim().toLowerCase();
  if (!q) return state.leads;
  return state.leads.filter((l) => [l.full_name, l.phone, l.email, l.organization, l.notes, l.city, l.tags].join(" ").toLowerCase().includes(q));
}

function timerInfo(l) {
  if (l.status === "offer_sent" && l.followup_due_at) {
    const days = Math.ceil((new Date(l.followup_due_at) - Date.now()) / 86400000);
    return `<div class="timer">⏳ מעקב אוטומטי ${days > 0 ? `בעוד ${days} ימים` : "היום"} (${fmtDate(l.followup_due_at)})</div>`;
  }
  if (l.followup_sent_at) return `<div class="timer done">✓ מעקב נשלח ב-${fmtDate(l.followup_sent_at)}</div>`;
  return "";
}

function eventInfo(l) {
  if (!l.event_date) return "";
  const days = Math.ceil((new Date(l.event_date) - Date.now()) / 86400000);
  const cls = days >= 0 && days <= 14 ? "soon" : "";
  return `<div class="meta ${cls}">📅 אירוע: ${fmtDate(l.event_date)}${cls ? ` (בעוד ${days} ימים)` : ""}</div>`;
}

function actionButtons(l) {
  return `<div class="actions">
    <button class="btn-wa" data-act="wa" data-id="${l.id}" ${l.phone ? "" : "disabled"} title="${l.phone ? "פותח וואטסאפ עם הודעה מוכנה" : "אין טלפון – הוסף בעריכה"}">💬 וואטסאפ</button>
    <button class="btn-mail" data-act="mail" data-id="${l.id}" ${l.email ? "" : "disabled"} title="${l.email ? "שולח ל-" + esc(l.email) : "אין אימייל – הוסף בעריכה"}">✉️ מייל</button>
  </div>`;
}

function renderBoard() {
  const leads = visibleLeads();
  $("#board").style.gridTemplateColumns = `repeat(${Object.keys(state.config.statuses).length}, minmax(220px, 1fr))`;
  $("#board").innerHTML = Object.entries(state.config.statuses).map(([key, label]) => {
    const items = leads.filter((l) => l.status === key);
    return `<div class="col" data-status="${key}">
      <h3>${label} <span class="count">${items.length}</span></h3>
      ${items.map((l) => `
        <div class="card" draggable="true" data-id="${l.id}">
          <div class="name"><span>${esc(l.full_name)}</span><button data-act="edit" data-id="${l.id}" title="עריכה">✎</button></div>
          <div class="meta" dir="ltr" style="text-align:start">${esc(l.phone)}</div>
          <span class="badge ${l.product === "general" ? "review" : ""}">${esc(state.config.products[l.product]?.title || l.product)}</span>
          ${l.organization ? `<div class="meta">🏢 ${esc(l.organization)}</div>` : ""}
          ${l.city ? `<div class="meta">📍 ${esc(l.city)}${l.region === "שרון והסביבה" ? " · שרון" : ""}</div>` : ""}
          ${l.tags ? `<div class="tags">${l.tags.split(",").map((t) => `<span>${esc(t.trim())}</span>`).join("")}</div>` : ""}
          ${eventInfo(l)}${timerInfo(l)}${actionButtons(l)}
        </div>`).join("")}
    </div>`;
  }).join("");
}

function renderTable() {
  const rows = visibleLeads().map((l) => `<tr>
    <td><b>${esc(l.full_name)}</b></td><td dir="ltr">${esc(l.phone)}</td><td>${esc(l.organization)}</td>
    <td>${esc(state.config.products[l.product]?.title)}</td>
    <td>${state.config.statuses[l.status]}</td>
    <td>${fmtDate(l.event_date)}</td>
    <td>${l.status === "offer_sent" && l.followup_due_at ? "מעקב " + fmtDate(l.followup_due_at) : l.followup_sent_at ? "✓ נשלח " + fmtDate(l.followup_sent_at) : ""}</td>
    <td>${actionButtons(l)}</td>
    <td><button data-act="edit" data-id="${l.id}">✎</button></td></tr>`).join("");
  $("#tableWrap").innerHTML = `<table><thead><tr><th>שם</th><th>טלפון</th><th>ארגון</th><th>מוצר</th><th>סטטוס</th><th>אירוע</th><th>מעקב</th><th>פעולות</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
}

// ----------------------------------------------------------------- actions
async function sendWhatsapp(id) {
  const win = window.open("about:blank", "_blank");  // נפתח מיד כדי שחוסם החלונות לא יחסום
  try {
    const { url } = await api("POST", `/api/leads/${id}/whatsapp`);
    win ? (win.location = url) : (location.href = url);
    toast("וואטסאפ נפתח עם הודעה מוכנה – לחץ שליחה");
    await load();
  } catch (e) { win?.close(); toast(e.message); }
}

async function sendMail(id) {
  try {
    const { mode, lead } = await api("POST", `/api/leads/${id}/email`);
    toast(mode === "simulated" ? `מצב הדגמה: המייל ל${lead.full_name} נרשם (לא נשלח בפועל)` : `המייל נשלח ל${lead.full_name} ✓ מעקב בעוד ${state.config.followup_days} ימים`);
    await load();
  } catch (e) { toast(e.message); }
}

async function openEdit(id) {
  const l = state.leads.find((x) => x.id === id);
  editingId = id;
  const f = $("#editForm");
  for (const k of ["full_name", "phone", "email", "organization", "product", "status", "contact_date", "event_date", "notes", "city", "region", "tags"]) f.elements[k].value = l[k] ?? "";
  f.elements.followup_due_at.value = (l.followup_due_at || "").slice(0, 16);
  $("#editTitle").textContent = `עריכת ${l.full_name}`;
  $("#logBox").open = false;
  const log = await api("GET", `/api/leads/${id}/log`);
  const label = { whatsapp: "וואטסאפ", email: "מייל", followup: "מייל מעקב" };
  const modeLabel = { sent: "נשלח", simulated: "הדגמה", failed: "נכשל", opened: "נפתח" };
  $("#logList").innerHTML = log.length ? log.map((m) => `<div><b>${label[m.channel]}</b> · ${modeLabel[m.mode]} · ${new Date(m.sent_at).toLocaleString("he-IL")}${m.error ? `<br><small>${esc(m.error)}</small>` : ""}</div>`).join("") : "<div>עדיין לא נשלחו הודעות</div>";
  $("#editDlg").showModal();
}

// ------------------------------------------------------------------ events
document.addEventListener("click", async (e) => {
  const btn = e.target.closest("button");
  if (!btn) return;
  const id = Number(btn.dataset.id);
  if (btn.dataset.act === "wa") await sendWhatsapp(id);
  else if (btn.dataset.act === "mail") await sendMail(id);
  else if (btn.dataset.act === "edit") await openEdit(id);
  else if (btn.dataset.read) { await api("POST", "/api/notifications/read", { id: Number(btn.dataset.read) }); load(); }
});

$("#quickAdd").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  const data = Object.fromEntries(new FormData(form));
  try {
    await api("POST", "/api/leads", data);
    const product = form.elements.product.value;
    form.reset();
    form.elements.product.value = product;  // זוכר את המוצר האחרון להזנה רציפה
    form.elements.full_name.focus();
    toast("הליד נוסף ✓");
    load();
  } catch (err) { toast(err.message); }
});

$("#moreToggle").onclick = () => { const m = $("#moreFields"); m.hidden = !m.hidden; };
$("#search").oninput = render;
$("#viewBoard").onclick = () => { view = "board"; localStorage.setItem("crmView", view); render(); };
$("#viewTable").onclick = () => { view = "table"; localStorage.setItem("crmView", view); render(); };
$("#runNow").onclick = async () => { await api("POST", "/api/run-followups"); toast("הבדיקה הושלמה"); load(); };

$("#cancelBtn").onclick = () => $("#editDlg").close();
$("#editForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target));
  try { await api("PUT", `/api/leads/${editingId}`, data); $("#editDlg").close(); load(); }
  catch (err) { toast(err.message); }
});
$("#delBtn").onclick = async () => {
  if (!confirm("למחוק את הליד לצמיתות?")) return;
  await api("DELETE", `/api/leads/${editingId}`);
  $("#editDlg").close();
  load();
};

// גרירה בין עמודות = שינוי סטטוס
let dragId = null;
document.addEventListener("dragstart", (e) => { const c = e.target.closest?.(".card"); if (c) { dragId = Number(c.dataset.id); c.classList.add("dragging"); } });
document.addEventListener("dragend", (e) => { e.target.closest?.(".card")?.classList.remove("dragging"); document.querySelectorAll(".col.over").forEach((c) => c.classList.remove("over")); });
document.addEventListener("dragover", (e) => { const col = e.target.closest?.(".col"); if (col && dragId) { e.preventDefault(); col.classList.add("over"); } });
document.addEventListener("dragleave", (e) => e.target.closest?.(".col")?.classList.remove("over"));
document.addEventListener("drop", async (e) => {
  const col = e.target.closest?.(".col");
  if (!col || !dragId) return;
  e.preventDefault();
  const lead = state.leads.find((l) => l.id === dragId);
  dragId = null;
  if (lead.status === col.dataset.status) return render();
  await api("PUT", `/api/leads/${lead.id}`, { status: col.dataset.status });
  if (col.dataset.status === "offer_sent") toast(`טיימר מעקב הופעל – בעוד ${state.config.followup_days} ימים יישלח מייל`);
  load();
});

load();
setInterval(load, 60000);  // רענון כדי שהתראות מעקב יופיעו בלי לרענן ידנית
