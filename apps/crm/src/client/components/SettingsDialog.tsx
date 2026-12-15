import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type {
  BusinessSettings,
  EmailMode,
  ProductConfig,
  SettingsResponse,
  StatusConfig,
} from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import { Icon } from "./Icon.js";
import { ModalDialog } from "./ModalDialog.js";
import { useToast } from "./Toast.js";

export type SettingsTab = "general" | "statuses" | "products";

export interface SettingsDialogProps {
  open: boolean;
  initialTab: SettingsTab;
  onClose: () => void;
  onChanged: () => Promise<void>;
}

interface ProductFormState {
  key: string;
  title: string;
  summary: string;
  videos: string;
  pdf: string;
  email_subject: string;
  email_body: string;
}

const DEFAULT_PRODUCT_BODY =
  "היי {first_name},\n\nמצורפים הפרטים על {product_title}:\n{summary}\n\n{links}\n\nבברכה,\n{business_name}";

const EMPTY_SETTINGS: BusinessSettings = {
  business_name: "",
  sender_name: "",
  followup_days: 4,
  whatsapp_template: "",
  followup_subject: "",
  followup_body: "",
};

const TABS: ReadonlyArray<{ id: SettingsTab; label: string }> = [
  { id: "general", label: "כללי ותבניות" },
  { id: "statuses", label: "סטטוסים" },
  { id: "products", label: "מוצרים וקישורים" },
];

function productToForm(p: ProductConfig | null): ProductFormState {
  if (!p) {
    return {
      key: "",
      title: "",
      summary: "",
      videos: "",
      pdf: "",
      email_subject: "",
      email_body: DEFAULT_PRODUCT_BODY,
    };
  }
  return {
    key: p.key,
    title: p.title,
    summary: p.summary,
    videos: p.videos.join("\n"),
    pdf: p.pdf,
    email_subject: p.email_subject,
    email_body: p.email_body,
  };
}

export function SettingsDialog({
  open,
  initialTab,
  onClose,
  onChanged,
}: SettingsDialogProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const toast = useToast();
  const productKeyRef = useRef<HTMLInputElement>(null);
  const tabRefs = useRef<Record<SettingsTab, HTMLButtonElement | null>>({
    general: null,
    statuses: null,
    products: null,
  });

  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [general, setGeneral] = useState<BusinessSettings>(EMPTY_SETTINGS);
  const [emailMode, setEmailMode] = useState<EmailMode>("simulated");
  const [testEmailTo, setTestEmailTo] = useState("");
  const [statuses, setStatuses] = useState<StatusConfig[]>([]);
  const [statusDrafts, setStatusDrafts] = useState<Record<string, string>>({});
  const [newStatusLabel, setNewStatusLabel] = useState("");
  const [products, setProducts] = useState<ProductConfig[]>([]);
  const [selectedProdKey, setSelectedProdKey] = useState("");
  const [creatingNewProd, setCreatingNewProd] = useState(false);
  const [productForm, setProductForm] = useState<ProductFormState>(() => productToForm(null));

  const syncProductSelection = (list: ProductConfig[], preferredKey?: string) => {
    const active =
      (preferredKey && list.find((p) => p.key === preferredKey)) || list[0] || null;
    if (active) {
      setSelectedProdKey(active.key);
      setCreatingNewProd(false);
      setProductForm(productToForm(active));
    } else {
      setSelectedProdKey("");
      setCreatingNewProd(true);
      setProductForm(productToForm(null));
    }
  };

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);

    let cancelled = false;
    void api<SettingsResponse>("GET", "/api/settings")
      .then((data) => {
        if (cancelled) return;
        setGeneral(data.settings);
        setEmailMode(data.email_mode);
        setTestEmailTo((prev) => prev || data.smtp_from || "");
        setStatuses(data.statuses);
        setStatusDrafts(
          Object.fromEntries(data.statuses.map((s) => [s.key, s.label])),
        );
        setProducts(data.products);
        syncProductSelection(data.products);
      })
      .catch((err) => {
        if (!cancelled) toast(getErrorMessage(err));
      });

    return () => {
      cancelled = true;
    };
  }, [open, initialTab, toast]);

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, currentIdx: number) => {
    // RTL tablist: ArrowLeft moves to next tab, ArrowRight moves to previous tab.
    let nextIdx: number | null = null;
    if (e.key === "ArrowLeft") nextIdx = (currentIdx + 1) % TABS.length;
    else if (e.key === "ArrowRight") nextIdx = (currentIdx - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = TABS.length - 1;

    if (nextIdx !== null) {
      e.preventDefault();
      const nextTab = TABS[nextIdx];
      if (nextTab) {
        setActiveTab(nextTab.id);
        tabRefs.current[nextTab.id]?.focus();
      }
    }
  };

  const handleGeneralSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const payload: BusinessSettings = {
      business_name: general.business_name.trim(),
      sender_name: general.sender_name.trim(),
      followup_days: Number(general.followup_days || 4),
      whatsapp_template: general.whatsapp_template,
      followup_subject: general.followup_subject.trim(),
      followup_body: general.followup_body,
    };
    try {
      await api<BusinessSettings>("PUT", "/api/settings", payload);
      toast("ההגדרות הכלליות נשמרו", "success");
      await onChanged();
    } catch (err) {
      toast(getErrorMessage(err));
    }
  };

  const handleTestEmailSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    try {
      const res = await api<{ mode: "sent" | "simulated"; to: string }>(
        "POST",
        "/api/settings/test-email",
        { to: testEmailTo.trim() },
      );
      if (res.mode === "simulated") {
        toast(`מצב הדגמה: מייל בדיקה ל-${res.to} דולג (SMTP לא מוגדר)`);
      } else {
        toast(`מייל בדיקה נשלח בהצלחה ל-${res.to}`, "success");
      }
    } catch (err) {
      toast(getErrorMessage(err));
    }
  };

  const handleAddStatus = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const label = newStatusLabel.trim();
    if (!label) return;
    try {
      const saved = await api<StatusConfig>("POST", "/api/settings/statuses", { label });
      setStatuses((prev) => [...prev, saved]);
      setStatusDrafts((prev) => ({ ...prev, [saved.key]: saved.label }));
      setNewStatusLabel("");
      toast(`הסטטוס "${saved.label}" נוסף`, "success");
      await onChanged();
    } catch (err) {
      toast(getErrorMessage(err));
    }
  };

  const handleSaveStatus = async (status: StatusConfig) => {
    const label = (statusDrafts[status.key] ?? "").trim();
    if (!label) {
      toast("שם הסטטוס לא יכול להיות ריק");
      return;
    }
    try {
      const saved = await api<StatusConfig>(
        "PUT",
        `/api/settings/statuses/${encodeURIComponent(status.key)}`,
        { label, sort_order: status.sort_order },
      );
      setStatuses((prev) => prev.map((s) => (s.key === saved.key ? saved : s)));
      setStatusDrafts((prev) => ({ ...prev, [saved.key]: saved.label }));
      toast(`הסטטוס "${saved.label}" עודכן`, "success");
      await onChanged();
    } catch (err) {
      toast(getErrorMessage(err));
    }
  };

  const handleDeleteStatus = async (status: StatusConfig) => {
    if (!window.confirm(`למחוק את הסטטוס "${status.label}"?`)) return;
    try {
      await api("DELETE", `/api/settings/statuses/${encodeURIComponent(status.key)}`);
      setStatuses((prev) => prev.filter((s) => s.key !== status.key));
      toast("הסטטוס נמחק", "success");
      await onChanged();
    } catch (err) {
      toast(getErrorMessage(err));
    }
  };

  const handleSelectProduct = (key: string) => {
    setSelectedProdKey(key);
    const found = products.find((p) => p.key === key) ?? null;
    setCreatingNewProd(!found);
    setProductForm(productToForm(found));
  };

  const handleNewProduct = () => {
    setCreatingNewProd(true);
    setProductForm(productToForm(null));
    queueMicrotask(() => productKeyRef.current?.focus());
  };

  const handleProductSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const key = productForm.key.trim().toLowerCase();
    const existing = products.find((p) => p.key === key);
    const videos = productForm.videos
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    const payload = {
      title: productForm.title.trim(),
      summary: productForm.summary.trim(),
      videos,
      pdf: productForm.pdf.trim(),
      email_subject: productForm.email_subject.trim(),
      email_body: productForm.email_body,
      sort_order: existing ? existing.sort_order : products.length,
    };

    try {
      const saved = await api<ProductConfig>(
        "PUT",
        `/api/settings/products/${encodeURIComponent(key)}`,
        payload,
      );
      const nextProducts =
        creatingNewProd || !existing
          ? [...products, saved]
          : products.map((p) => (p.key === saved.key ? saved : p));
      setProducts(nextProducts);
      syncProductSelection(nextProducts, saved.key);
      toast(`המוצר "${saved.title}" נשמר`, "success");
      await onChanged();
    } catch (err) {
      toast(getErrorMessage(err));
    }
  };

  const handleDeleteProduct = async () => {
    if (!selectedProdKey || creatingNewProd) return;
    const prod = products.find((p) => p.key === selectedProdKey);
    if (!window.confirm(`למחוק את המוצר "${prod?.title ?? selectedProdKey}"?`)) return;
    try {
      await api("DELETE", `/api/settings/products/${encodeURIComponent(selectedProdKey)}`);
      const nextProducts = products.filter((p) => p.key !== selectedProdKey);
      setProducts(nextProducts);
      syncProductSelection(nextProducts);
      toast("המוצר נמחק", "success");
      await onChanged();
    } catch (err) {
      toast(getErrorMessage(err));
    }
  };

  const canDeleteStatus = statuses.length > 1;
  const canDeleteProduct = !creatingNewProd && selectedProdKey !== "" && selectedProdKey !== "general";

  return (
    <ModalDialog id="settingsDlg" className="wide" open={open} onClose={onClose} labelledBy={titleId}>
      <div className="settings-head">
        <h2 id={titleId}>
          <span className="icon-slot">
            <Icon name="settings" size={20} />
          </span>
          <span>הגדרות עסק, סטטוסים ומוצרים</span>
        </h2>
        <div className="seg" role="tablist" aria-label="קטגוריות הגדרות">
          {TABS.map((tab, idx) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[tab.id] = el;
                }}
                id={`${baseId}-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                className={selected ? "on" : undefined}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {activeTab === "general" && (
        <div
          id="settingsGeneral"
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-general`}
        >
          <form id="generalForm" onSubmit={(e) => void handleGeneralSubmit(e)}>
            <div className="grid">
              <label>
                שם העסק
                <input
                  name="business_name"
                  required
                  value={general.business_name}
                  onChange={(e) =>
                    setGeneral((prev) => ({ ...prev, business_name: e.target.value }))
                  }
                />
              </label>

              <label>
                שם השולח
                <input
                  name="sender_name"
                  required
                  value={general.sender_name}
                  onChange={(e) =>
                    setGeneral((prev) => ({ ...prev, sender_name: e.target.value }))
                  }
                />
              </label>

              <label>
                מעקב אוטומטי אחרי (ימים)
                <input
                  name="followup_days"
                  type="number"
                  min={1}
                  max={365}
                  required
                  value={general.followup_days}
                  onChange={(e) =>
                    setGeneral((prev) => ({
                      ...prev,
                      followup_days: Number(e.target.value),
                    }))
                  }
                />
              </label>

              <div className="settings-vars">
                <strong>משתנים זמינים בתבניות:</strong>
                <code dir="ltr">
                  {"{first_name} {full_name} {product_title} {summary} {links} {business_name} {sender_name}"}
                </code>
              </div>

              <label className="wide">
                תבנית הודעת וואטסאפ
                <textarea
                  name="whatsapp_template"
                  rows={5}
                  required
                  value={general.whatsapp_template}
                  onChange={(e) =>
                    setGeneral((prev) => ({ ...prev, whatsapp_template: e.target.value }))
                  }
                />
              </label>

              <label className="wide">
                נושא מייל מעקב
                <input
                  name="followup_subject"
                  required
                  value={general.followup_subject}
                  onChange={(e) =>
                    setGeneral((prev) => ({ ...prev, followup_subject: e.target.value }))
                  }
                />
              </label>

              <label className="wide">
                תוכן מייל מעקב
                <textarea
                  name="followup_body"
                  rows={5}
                  required
                  value={general.followup_body}
                  onChange={(e) =>
                    setGeneral((prev) => ({ ...prev, followup_body: e.target.value }))
                  }
                />
              </label>
            </div>

            <div className="dlg-actions">
              <button type="submit" className="primary">
                שמור הגדרות כלליות
              </button>
            </div>
          </form>

          <hr className="sep" />

          <form
            id="testEmailForm"
            className="smtp-box"
            onSubmit={(e) => void handleTestEmailSubmit(e)}
          >
            <div className="smtp-info">
              <strong>בדיקת שליחת מייל (SMTP)</strong>
              <span
                id="settingsMailMode"
                className={emailMode === "real" ? "pill real" : "pill"}
              >
                {emailMode === "real"
                  ? "מייל: פעיל (SMTP)"
                  : "מייל: מצב הדגמה (לא נשלח בפועל)"}
              </span>
              <small>
                הגדרות שרת ה-SMTP (שרת, משתמש וסיסמה) מנוהלות בצורה מאובטחת ב-
                <code>CRM_ENV</code>.
              </small>
            </div>
            <div className="urlrow">
              <input
                id="testEmailTo"
                type="email"
                dir="ltr"
                placeholder="you@example.com"
                value={testEmailTo}
                onChange={(e) => setTestEmailTo(e.target.value)}
              />
              <button type="submit" className="ghost">
                שלח מייל בדיקה
              </button>
            </div>
          </form>
        </div>
      )}

      {activeTab === "statuses" && (
        <div
          id="settingsStatuses"
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-statuses`}
        >
          <p className="hint settings-hint-top">
            הוסף, שנה שם או מחק סטטוסים שיופיעו בכרטיס הלקוח ובסינון הטבלה.
          </p>

          <form
            id="addStatusForm"
            className="urlrow status-add-row"
            onSubmit={(e) => void handleAddStatus(e)}
          >
            <input
              id="newStatusLabel"
              type="text"
              placeholder="שם סטטוס חדש (למשל: נשלחה הצעה)"
              required
              value={newStatusLabel}
              onChange={(e) => setNewStatusLabel(e.target.value)}
            />
            <button type="submit" className="primary">
              <span className="icon-slot">
                <Icon name="plus" size={15} />
              </span>
              <span>הוסף סטטוס</span>
            </button>
          </form>

          <div id="statusList" className="status-list">
            {statuses.map((s) => (
              <div key={s.key} className="status-row">
                <input
                  type="text"
                  className="status-label-input"
                  aria-label="שם סטטוס"
                  value={statusDrafts[s.key] ?? s.label}
                  onChange={(e) =>
                    setStatusDrafts((prev) => ({ ...prev, [s.key]: e.target.value }))
                  }
                />
                <button
                  type="button"
                  className="ghost"
                  onClick={() => void handleSaveStatus(s)}
                >
                  שמור
                </button>
                <button
                  type="button"
                  className="danger"
                  disabled={!canDeleteStatus}
                  title={canDeleteStatus ? "מחק סטטוס" : "חייב להישאר לפחות סטטוס אחד"}
                  onClick={() => void handleDeleteStatus(s)}
                >
                  מחק
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {activeTab === "products" && (
        <div
          id="settingsProducts"
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-products`}
        >
          <div className="prod-bar">
            <select
              id="prodSelect"
              aria-label="בחר מוצר לעריכה"
              value={selectedProdKey}
              onChange={(e) => handleSelectProduct(e.target.value)}
            >
              {products.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.title} ({p.key})
                </option>
              ))}
            </select>
            <button type="button" id="newProdBtn" className="ghost" onClick={handleNewProduct}>
              <span className="icon-slot">
                <Icon name="plus" size={15} />
              </span>
              <span>מוצר חדש</span>
            </button>
          </div>

          <form id="productForm" onSubmit={(e) => void handleProductSubmit(e)}>
            <div className="grid">
              <label>
                מזהה מוצר (באנגלית, למשל <code>workshop_kids</code>)
                <input
                  ref={productKeyRef}
                  name="key"
                  dir="ltr"
                  required
                  pattern="[a-z0-9][a-z0-9_-]{0,63}"
                  readOnly={!creatingNewProd}
                  value={productForm.key}
                  onChange={(e) =>
                    setProductForm((prev) => ({ ...prev, key: e.target.value }))
                  }
                />
              </label>

              <label>
                שם מוצר לתצוגה
                <input
                  name="title"
                  required
                  value={productForm.title}
                  onChange={(e) =>
                    setProductForm((prev) => ({ ...prev, title: e.target.value }))
                  }
                />
              </label>

              <label className="wide">
                תקציר המוצר
                <textarea
                  name="summary"
                  rows={2}
                  value={productForm.summary}
                  onChange={(e) =>
                    setProductForm((prev) => ({ ...prev, summary: e.target.value }))
                  }
                />
              </label>

              <label className="wide">
                קישורי סרטונים (YouTube / Drive – קישור אחד בכל שורה)
                <textarea
                  name="videos"
                  dir="ltr"
                  rows={3}
                  placeholder="https://youtube.com/..."
                  value={productForm.videos}
                  onChange={(e) =>
                    setProductForm((prev) => ({ ...prev, videos: e.target.value }))
                  }
                />
              </label>

              <label className="wide">
                קישור לקובץ PDF
                <input
                  name="pdf"
                  type="url"
                  dir="ltr"
                  placeholder="https://drive.google.com/..."
                  value={productForm.pdf}
                  onChange={(e) =>
                    setProductForm((prev) => ({ ...prev, pdf: e.target.value }))
                  }
                />
              </label>

              <label className="wide">
                נושא מייל הצעה
                <input
                  name="email_subject"
                  required
                  value={productForm.email_subject}
                  onChange={(e) =>
                    setProductForm((prev) => ({ ...prev, email_subject: e.target.value }))
                  }
                />
              </label>

              <label className="wide">
                תוכן מייל הצעה
                <textarea
                  name="email_body"
                  rows={6}
                  required
                  value={productForm.email_body}
                  onChange={(e) =>
                    setProductForm((prev) => ({ ...prev, email_body: e.target.value }))
                  }
                />
              </label>
            </div>

            <div className="dlg-actions">
              <button
                type="button"
                id="delProdBtn"
                className="danger"
                disabled={!canDeleteProduct}
                onClick={() => void handleDeleteProduct()}
              >
                מחק מוצר
              </button>
              <div className="spacer" />
              <button type="submit" className="primary">
                שמור מוצר
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="dlg-actions settings-footer">
        <div className="spacer" />
        <button type="button" id="settingsClose" className="ghost" onClick={onClose}>
          סגור
        </button>
      </div>
    </ModalDialog>
  );
}
