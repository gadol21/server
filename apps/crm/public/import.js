"use strict";
// ממשק ייבוא לקוחות: העלאה ← בדיקת מיפוי (3 שורות ראשונות) ← אישור ← סיכום.
// תלוי בפונקציות הגלובליות של app.js: $, api, esc, toast, load.
const imp = { id: null, data: null, use: [] };

function impShow(step) {
  $("#impStep1").hidden = step !== 1;
  $("#impStep2").hidden = step !== 2;
  $("#impStep3").hidden = step !== 3;
  $("#impCommit").hidden = step !== 2;
  $("#impCancel").textContent = step === 3 ? "סגור" : "ביטול";
}

function impMsg(text, isError) {
  const el = $("#impMsg");
  el.textContent = text || "";
  el.classList.toggle("err", !!isError);
}

$("#importBtn").onclick = () => { impMsg(""); impShow(1); $("#importDlg").showModal(); };
$("#impCancel").onclick = () => $("#importDlg").close();
$("#pickBtn").onclick = () => $("#fileInput").click();
$("#fileInput").onchange = (e) => e.target.files[0] && uploadFile(e.target.files[0]);

const dz = $("#dropZone");
dz.addEventListener("click", (e) => { if (e.target === dz) $("#fileInput").click(); });
["dragenter", "dragover"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("over"); }));
["dragleave", "drop"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("over"); }));
dz.addEventListener("drop", (e) => { const f = e.dataTransfer.files[0]; if (f) uploadFile(f); });
// קובץ שנשמט מחוץ לאזור לא אמור לנווט את הדפדפן אליו
for (const ev of ["dragover", "drop"]) {
  document.addEventListener(ev, (e) => { if (e.dataTransfer?.types?.includes("Files")) e.preventDefault(); });
}

async function uploadFile(file) {
  impMsg(`קורא את ${file.name}…`);
  try {
    const res = await fetch("/api/import/file", { method: "POST", headers: { "X-Filename": encodeURIComponent(file.name) }, body: file }).catch(serverDown);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "שגיאה");
    startReview(data);
  } catch (e) { impMsg(e.message, true); }
  $("#fileInput").value = "";
}

$("#urlForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  impMsg("טוען מגוגל…");
  try { startReview(await api("POST", "/api/import/url", { url: $("#urlInput").value })); }
  catch (err) { impMsg(err.message, true); }
});

function startReview(data) {
  imp.id = data.import_id;
  imp.data = data;
  imp.use = data.tables.map((t) => t.valid_count > 0);
  renderReview();
  impShow(2);
}

function tableHtml(t) {
  const labels = imp.data.field_labels;
  const opts = (sel) => Object.entries(labels).map(([k, v]) => `<option value="${k}" ${k === sel ? "selected" : ""}>${esc(v)}</option>`).join("");
  const map = t.headers.map((h, i) => `
    <div class="map-cell ${t.fields[i] === "ignore" ? "dim" : ""}">
      <div class="map-head" title="${esc(h)}">${esc(h)}</div>
      <select class="map-sel" data-t="${t.index}" data-c="${i}">${opts(t.fields[i])}</select>
      <small>${esc(t.detail[i].reason)}</small>
    </div>`).join("");
  const rows = t.preview.map((p) => `<tr>
      <td>${p.row}</td><td><b>${esc(p.full_name)}</b></td><td>${esc(p.organization)}</td>
      <td dir="ltr">${esc(p.phone) || "—"}</td><td dir="ltr">${esc(p.email) || "—"}</td>
      <td>${esc(p.city) || "—"}</td>
      <td><span class="badge ${p.needs_review ? "review" : ""}">${esc(p.product_title)}</span>${p.matched.length ? `<br><small>זוהה: ${esc(p.matched.join(", "))}</small>` : ""}</td>
      <td class="warn">${esc(p.warnings.join(" · "))}</td></tr>`).join("");
  const skipped = t.skipped_count ? `<div class="imp-skipped">${t.skipped_count} שורות ידולגו: ${t.skipped.map((s) => `שורה ${s.row} (${esc(s.reason)})`).join(", ")}${t.skipped_count > t.skipped.length ? "…" : ""}</div>` : "";
  return `<section class="imp-table">
    <header>
      <label><input type="checkbox" class="imp-use" data-t="${t.index}" ${imp.use[t.index] ? "checked" : ""}> <b>${esc(t.name)}</b></label>
      <span class="imp-stats">${t.valid_count} מתוך ${t.row_count} שורות תקינות${t.needs_review ? ` · <span class="warn">${t.needs_review} לסיווג ידני</span>` : ""}${t.warning_count ? ` · ${t.warning_count} עם אזהרות` : ""}${t.has_header ? "" : " · לא נמצאה שורת כותרות"}</span>
    </header>
    <div class="map-grid">${map}</div>
    <div class="prev-wrap"><table class="prev">
      <thead><tr><th>שורה</th><th>שם</th><th>ארגון</th><th>טלפון</th><th>אימייל</th><th>עיר</th><th>קטגוריה</th><th>הערות המערכת</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="8">אין שורות תקינות. בדוק את המיפוי למעלה.</td></tr>`}</tbody>
    </table></div>
    ${skipped}
  </section>`;
}

function renderReview() {
  const d = imp.data;
  $("#impStep2").innerHTML = `<p class="imp-sum">מקור: <b>${esc(d.source)}</b> · ${d.tables.length === 1 ? "נמצאה טבלה אחת" : `נמצאו ${d.tables.length} טבלאות`}.
    בדוק שהעמודות זוהו נכון (אפשר לשנות בתפריטים), ואשר.</p>${d.tables.map(tableHtml).join("")}`;
  updateCommit();
}

function updateCommit() {
  const n = imp.data.tables.reduce((sum, t) => sum + (imp.use[t.index] ? t.valid_count : 0), 0);
  const btn = $("#impCommit");
  btn.textContent = `המר וצור ${n} כרטיסי לקוח`;
  btn.disabled = n === 0;
}

$("#impStep2").addEventListener("change", async (e) => {
  if (e.target.classList.contains("imp-use")) {
    imp.use[Number(e.target.dataset.t)] = e.target.checked;
    return updateCommit();
  }
  if (!e.target.classList.contains("map-sel")) return;
  const idx = Number(e.target.dataset.t);
  const fields = [...document.querySelectorAll(`.map-sel[data-t="${idx}"]`)].map((s) => s.value);
  try {
    const res = await api("POST", "/api/import/preview", { import_id: imp.id, fields: { [idx]: fields } });
    imp.data.tables = res.tables;
    imp.use[idx] = res.tables[idx].valid_count > 0;
    renderReview();
  } catch (err) { toast(err.message); }
});

$("#impCommit").onclick = async () => {
  const tables = imp.data.tables.map((t) => t.index).filter((i) => imp.use[i]);
  $("#impCommit").disabled = true;
  try {
    const r = await api("POST", "/api/import/commit", { import_id: imp.id, tables });
    showResult(r);
    await load();
  } catch (err) { toast(err.message); $("#impCommit").disabled = false; }
};

function showResult(r) {
  const byProduct = Object.entries(r.by_product).map(([k, v]) => `<li>${esc(k)}: ${v}</li>`).join("");
  $("#impStep3").innerHTML = `
    <div class="res-grid">
      <div class="res ok"><b>${r.created}</b>כרטיסים חדשים</div>
      <div class="res"><b>${r.updated}</b>עודכנו (כפילויות)</div>
      <div class="res"><b>${r.unchanged}</b>ללא שינוי</div>
      <div class="res ${r.skipped.length ? "bad" : ""}"><b>${r.skipped.length}</b>שורות דולגו</div>
    </div>
    <p>הכרטיסים החדשים נמצאים בעמודה <b>"ליד חדש (יובא מקובץ)"</b>, מוכנים לשליחת וואטסאפ או מייל.</p>
    ${byProduct ? `<ul class="res-list">${byProduct}</ul>` : ""}
    ${r.needs_review ? `<p class="warn">${r.needs_review} כרטיסים סומנו "כללי – נדרש סיווג ידני" (חפש "דרוש סיווג ידני" בתגיות).</p>` : ""}
    ${r.warnings ? `<p>${r.warnings} שורות עם טלפון/אימייל לא תקין. הערכים נשמרו בהערות הכרטיס.</p>` : ""}
    ${r.skipped.length ? `<details><summary>שורות שדולגו</summary>${r.skipped.slice(0, 30).map((s) => `<div>${esc(s.table)} · שורה ${s.row}: ${esc(s.reason)}</div>`).join("")}</details>` : ""}`;
  impShow(3);
}
