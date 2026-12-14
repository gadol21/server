import type {
  ImportCommitResponse,
  ImportPreviewResponse,
  ImportStartResponse,
  ImportTableDescription,
} from "../shared/types.js";
import { api, esc, qs, serverDown, toast } from "./api.js";

interface ImportUiState {
  id: string | null;
  data: ImportStartResponse | null;
  use: boolean[];
}

export function initImportDialog(reload: () => Promise<void>): void {
  const imp: ImportUiState = { id: null, data: null, use: [] };

  const dlg = qs<HTMLDialogElement>("#importDlg");
  const step1 = qs("#impStep1");
  const step2 = qs("#impStep2");
  const step3 = qs("#impStep3");
  const commitBtn = qs<HTMLButtonElement>("#impCommit");
  const cancelBtn = qs<HTMLButtonElement>("#impCancel");
  const fileInput = qs<HTMLInputElement>("#fileInput");
  const urlInput = qs<HTMLInputElement>("#urlInput");
  const dz = qs("#dropZone");

  function impShow(step: 1 | 2 | 3): void {
    step1.hidden = step !== 1;
    step2.hidden = step !== 2;
    step3.hidden = step !== 3;
    commitBtn.hidden = step !== 2;
    cancelBtn.textContent = step === 3 ? "סגור" : "ביטול";
  }

  function impMsg(text: string, isError = false): void {
    const el = qs("#impMsg");
    el.textContent = text || "";
    el.classList.toggle("err", isError);
  }

  qs("#importBtn").addEventListener("click", () => {
    impMsg("");
    impShow(1);
    dlg.showModal();
  });
  cancelBtn.addEventListener("click", () => dlg.close());
  qs("#pickBtn").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (file) void uploadFile(file);
  });

  dz.addEventListener("click", (e) => {
    if (e.target === dz) fileInput.click();
  });
  for (const ev of ["dragenter", "dragover"] as const) {
    dz.addEventListener(ev, (e) => {
      e.preventDefault();
      dz.classList.add("over");
    });
  }
  for (const ev of ["dragleave", "drop"] as const) {
    dz.addEventListener(ev, (e) => {
      e.preventDefault();
      dz.classList.remove("over");
    });
  }
  dz.addEventListener("drop", (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) void uploadFile(file);
  });
  for (const ev of ["dragover", "drop"] as const) {
    document.addEventListener(ev, (e) => {
      if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
    });
  }

  async function uploadFile(file: File): Promise<void> {
    impMsg(`קורא את ${file.name}…`);
    try {
      const res = await fetch("/api/import/file", {
        method: "POST",
        headers: { "X-Filename": encodeURIComponent(file.name) },
        body: file,
      }).catch(serverDown);
      const data = (await res.json()) as ImportStartResponse & { error?: string };
      if (!res.ok) throw new Error(data.error || "שגיאה");
      startReview(data);
    } catch (err) {
      impMsg(err instanceof Error ? err.message : String(err), true);
    }
    fileInput.value = "";
  }

  qs<HTMLFormElement>("#urlForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    impMsg("טוען מגוגל…");
    try {
      const data = await api<ImportStartResponse>("POST", "/api/import/url", {
        url: urlInput.value,
      });
      startReview(data);
    } catch (err) {
      impMsg(err instanceof Error ? err.message : String(err), true);
    }
  });

  function startReview(data: ImportStartResponse): void {
    imp.id = data.import_id;
    imp.data = data;
    imp.use = data.tables.map((t) => t.valid_count > 0);
    renderReview();
    impShow(2);
  }

  function tableHtml(t: ImportTableDescription): string {
    const labels = imp.data!.field_labels;
    const opts = (sel: string) =>
      Object.entries(labels)
        .map(([k, v]) => `<option value="${k}" ${k === sel ? "selected" : ""}>${esc(v)}</option>`)
        .join("");
    const map = t.headers
      .map(
        (h, i) => `
      <div class="map-cell ${t.fields[i] === "ignore" ? "dim" : ""}">
        <div class="map-head" title="${esc(h)}">${esc(h)}</div>
        <select class="map-sel" data-t="${t.index}" data-c="${i}">${opts(t.fields[i] ?? "ignore")}</select>
        <small>${esc(t.detail[i]?.reason ?? "")}</small>
      </div>`,
      )
      .join("");
    const rows = t.preview
      .map(
        (p) => `<tr>
        <td>${p.row}</td><td><b>${esc(p.full_name)}</b></td><td>${esc(p.organization)}</td>
        <td dir="ltr">${esc(p.phone) || "—"}</td><td dir="ltr">${esc(p.email) || "—"}</td>
        <td>${esc(p.city) || "—"}</td>
        <td><span class="badge ${p.needs_review ? "review" : ""}">${esc(p.product_title)}</span>${p.matched.length ? `<br><small>זוהה: ${esc(p.matched.join(", "))}</small>` : ""}</td>
        <td class="warn">${esc(p.warnings.join(" · "))}</td></tr>`,
      )
      .join("");
    const skipped = t.skipped_count
      ? `<div class="imp-skipped">${t.skipped_count} שורות ידולגו: ${t.skipped.map((s) => `שורה ${s.row} (${esc(s.reason)})`).join(", ")}${t.skipped_count > t.skipped.length ? "…" : ""}</div>`
      : "";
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

  function renderReview(): void {
    const d = imp.data!;
    step2.innerHTML = `<p class="imp-sum">מקור: <b>${esc(d.source)}</b> · ${d.tables.length === 1 ? "נמצאה טבלה אחת" : `נמצאו ${d.tables.length} טבלאות`}.
      בדוק שהעמודות זוהו נכון (אפשר לשנות בתפריטים), ואשר.</p>${d.tables.map(tableHtml).join("")}`;
    updateCommit();
  }

  function updateCommit(): void {
    const n = imp.data!.tables.reduce((sum, t) => sum + (imp.use[t.index] ? t.valid_count : 0), 0);
    commitBtn.textContent = `המר וצור ${n} כרטיסי לקוח`;
    commitBtn.disabled = n === 0;
  }

  step2.addEventListener("change", async (e) => {
    const target = e.target as HTMLElement | null;
    if (!target || !imp.data) return;
    if (target instanceof HTMLInputElement && target.classList.contains("imp-use")) {
      imp.use[Number(target.dataset.t)] = target.checked;
      updateCommit();
      return;
    }
    if (!(target instanceof HTMLSelectElement) || !target.classList.contains("map-sel")) return;
    const idx = Number(target.dataset.t);
    const fields = Array.from(
      document.querySelectorAll<HTMLSelectElement>(`.map-sel[data-t="${idx}"]`),
    ).map((s) => s.value);
    try {
      const res = await api<ImportPreviewResponse>("POST", "/api/import/preview", {
        import_id: imp.id,
        fields: { [idx]: fields },
      });
      imp.data.tables = res.tables;
      imp.use[idx] = (res.tables[idx]?.valid_count ?? 0) > 0;
      renderReview();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    }
  });

  commitBtn.addEventListener("click", async () => {
    if (!imp.data) return;
    const tables = imp.data.tables.map((t) => t.index).filter((i) => imp.use[i]);
    commitBtn.disabled = true;
    try {
      const r = await api<ImportCommitResponse>("POST", "/api/import/commit", {
        import_id: imp.id,
        tables,
      });
      showResult(r);
      await reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
      commitBtn.disabled = false;
    }
  });

  function showResult(r: ImportCommitResponse): void {
    const byProduct = Object.entries(r.by_product)
      .map(([k, v]) => `<li>${esc(k)}: ${v}</li>`)
      .join("");
    step3.innerHTML = `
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
      ${r.skipped.length ? `<details><summary>שורות שדולגו</summary>${r.skipped.slice(0, 30).map((s) => `<div>${esc(s.table ?? "")} · שורה ${s.row}: ${esc(s.reason)}</div>`).join("")}</details>` : ""}`;
    impShow(3);
  }
}
