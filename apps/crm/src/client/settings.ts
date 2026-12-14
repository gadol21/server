import type { BusinessSettings, ProductConfig, SettingsResponse } from "../shared/types.js";
import { api, esc, qs, toast } from "./api.js";

export function initSettingsDialog(reload: () => Promise<void>): void {
  const dlg = qs<HTMLDialogElement>("#settingsDlg");
  const tabGeneral = qs<HTMLButtonElement>("#tabGeneral");
  const tabProducts = qs<HTMLButtonElement>("#tabProducts");
  const paneGeneral = qs("#settingsGeneral");
  const paneProducts = qs("#settingsProducts");
  const generalForm = qs<HTMLFormElement>("#generalForm");
  const testEmailForm = qs<HTMLFormElement>("#testEmailForm");
  const testEmailTo = qs<HTMLInputElement>("#testEmailTo");
  const mailPill = qs("#settingsMailMode");
  const prodSelect = qs<HTMLSelectElement>("#prodSelect");
  const productForm = qs<HTMLFormElement>("#productForm");
  const delProdBtn = qs<HTMLButtonElement>("#delProdBtn");

  let products: ProductConfig[] = [];
  let creatingNew = false;

  function showTab(tab: "general" | "products"): void {
    paneGeneral.hidden = tab !== "general";
    paneProducts.hidden = tab !== "products";
    tabGeneral.classList.toggle("on", tab === "general");
    tabProducts.classList.toggle("on", tab === "products");
  }

  function fillGeneral(s: BusinessSettings, data: SettingsResponse): void {
    (generalForm.elements.namedItem("business_name") as HTMLInputElement).value = s.business_name;
    (generalForm.elements.namedItem("sender_name") as HTMLInputElement).value = s.sender_name;
    (generalForm.elements.namedItem("followup_days") as HTMLInputElement).value = String(s.followup_days);
    (generalForm.elements.namedItem("whatsapp_template") as HTMLTextAreaElement).value = s.whatsapp_template;
    (generalForm.elements.namedItem("followup_subject") as HTMLInputElement).value = s.followup_subject;
    (generalForm.elements.namedItem("followup_body") as HTMLTextAreaElement).value = s.followup_body;

    mailPill.textContent =
      data.email_mode === "real" ? "מייל: פעיל (SMTP)" : "מייל: מצב הדגמה (לא נשלח בפועל)";
    mailPill.classList.toggle("real", data.email_mode === "real");
    if (!testEmailTo.value && data.smtp_from) {
      testEmailTo.value = data.smtp_from;
    }
  }

  function fillProductForm(p: ProductConfig | null): void {
    const keyInput = productForm.elements.namedItem("key") as HTMLInputElement;
    const titleInput = productForm.elements.namedItem("title") as HTMLInputElement;
    const summaryInput = productForm.elements.namedItem("summary") as HTMLTextAreaElement;
    const videosInput = productForm.elements.namedItem("videos") as HTMLTextAreaElement;
    const pdfInput = productForm.elements.namedItem("pdf") as HTMLInputElement;
    const subjectInput = productForm.elements.namedItem("email_subject") as HTMLInputElement;
    const bodyInput = productForm.elements.namedItem("email_body") as HTMLTextAreaElement;

    if (!p) {
      creatingNew = true;
      keyInput.value = "";
      keyInput.readOnly = false;
      titleInput.value = "";
      summaryInput.value = "";
      videosInput.value = "";
      pdfInput.value = "";
      subjectInput.value = "";
      bodyInput.value =
        "היי {first_name},\n\nמצורפים הפרטים על {product_title}:\n{summary}\n\n{links}\n\nבברכה,\n{business_name}";
      delProdBtn.disabled = true;
      keyInput.focus();
      return;
    }

    creatingNew = false;
    keyInput.value = p.key;
    keyInput.readOnly = true;
    titleInput.value = p.title;
    summaryInput.value = p.summary;
    videosInput.value = p.videos.join("\n");
    pdfInput.value = p.pdf;
    subjectInput.value = p.email_subject;
    bodyInput.value = p.email_body;
    delProdBtn.disabled = p.key === "general";
  }

  function renderProductSelect(selectedKey?: string): void {
    prodSelect.innerHTML = products
      .map((p) => `<option value="${esc(p.key)}">${esc(p.title)} (${esc(p.key)})</option>`)
      .join("");
    const active =
      (selectedKey && products.find((p) => p.key === selectedKey)) || products[0] || null;
    if (active) {
      prodSelect.value = active.key;
    }
    fillProductForm(active);
  }

  async function openSettings(): Promise<void> {
    try {
      const data = await api<SettingsResponse>("GET", "/api/settings");
      products = data.products;
      fillGeneral(data.settings, data);
      renderProductSelect();
      showTab("general");
      dlg.showModal();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    }
  }

  qs("#settingsBtn").addEventListener("click", () => void openSettings());
  qs("#settingsClose").addEventListener("click", () => dlg.close());
  tabGeneral.addEventListener("click", () => showTab("general"));
  tabProducts.addEventListener("click", () => showTab("products"));

  prodSelect.addEventListener("change", () => {
    const found = products.find((p) => p.key === prodSelect.value) ?? null;
    fillProductForm(found);
  });

  qs("#newProdBtn").addEventListener("click", () => {
    fillProductForm(null);
  });

  generalForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(generalForm);
    const payload: BusinessSettings = {
      business_name: String(fd.get("business_name") ?? "").trim(),
      sender_name: String(fd.get("sender_name") ?? "").trim(),
      followup_days: Number(fd.get("followup_days") ?? 4),
      whatsapp_template: String(fd.get("whatsapp_template") ?? ""),
      followup_subject: String(fd.get("followup_subject") ?? "").trim(),
      followup_body: String(fd.get("followup_body") ?? ""),
    };
    try {
      await api<BusinessSettings>("PUT", "/api/settings", payload);
      toast("ההגדרות הכלליות נשמרו ✓");
      await reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    }
  });

  testEmailForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await api<{ mode: "sent" | "simulated"; to: string }>(
        "POST",
        "/api/settings/test-email",
        { to: testEmailTo.value.trim() },
      );
      toast(
        res.mode === "simulated"
          ? `מצב הדגמה: מייל בדיקה ל-${res.to} דולג (SMTP לא מוגדר)`
          : `מייל בדיקה נשלח בהצלחה ל-${res.to} ✓`,
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    }
  });

  productForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(productForm);
    const key = String(fd.get("key") ?? "").trim().toLowerCase();
    const existing = products.find((p) => p.key === key);
    const videos = String(fd.get("videos") ?? "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const payload = {
      title: String(fd.get("title") ?? "").trim(),
      summary: String(fd.get("summary") ?? "").trim(),
      videos,
      pdf: String(fd.get("pdf") ?? "").trim(),
      email_subject: String(fd.get("email_subject") ?? "").trim(),
      email_body: String(fd.get("email_body") ?? ""),
      sort_order: existing ? existing.sort_order : products.length,
    };

    try {
      const saved = await api<ProductConfig>(
        "PUT",
        `/api/settings/products/${encodeURIComponent(key)}`,
        payload,
      );
      if (creatingNew || !existing) {
        products = [...products, saved];
      } else {
        products = products.map((p) => (p.key === saved.key ? saved : p));
      }
      renderProductSelect(saved.key);
      toast(`המוצר "${saved.title}" נשמר ✓`);
      await reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    }
  });

  delProdBtn.addEventListener("click", async () => {
    const key = prodSelect.value;
    if (!key || creatingNew) return;
    const prod = products.find((p) => p.key === key);
    if (!confirm(`למחוק את המוצר "${prod?.title ?? key}"?`)) return;
    try {
      await api("DELETE", `/api/settings/products/${encodeURIComponent(key)}`);
      products = products.filter((p) => p.key !== key);
      renderProductSelect();
      toast("המוצר נמחק ✓");
      await reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    }
  });
}
