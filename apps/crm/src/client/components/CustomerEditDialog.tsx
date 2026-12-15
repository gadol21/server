import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type {
  Customer,
  MessageChannel,
  MessageLogEntry,
  MessageMode,
  ProductConfig,
  StatusConfig,
} from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import { applyDatePreset } from "../filters.js";
import { Icon } from "./Icon.js";
import { ModalDialog } from "./ModalDialog.js";
import { useToast } from "./Toast.js";

export interface CustomerEditDialogProps {
  open: boolean;
  customer: Customer | null;
  statuses: readonly StatusConfig[];
  products: Record<string, { title: string }>;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onProductAdded: (product: ProductConfig) => void;
  onManageStatuses: () => void;
}

interface CustomerFormState {
  full_name: string;
  id_number: string;
  phone: string;
  email: string;
  address: string;
  city: string;
  region: string;
  organization: string;
  status: string;
  next_contact_date: string;
  followup_due_at: string;
  tags: string;
  notes: string;
  products: string[];
}

const DATE_PRESETS: ReadonlyArray<{ offset: string; label: string }> = [
  { offset: "0d", label: "היום" },
  { offset: "3d", label: "+3 ימים" },
  { offset: "7d", label: "+שבוע" },
  { offset: "1m", label: "+חודש" },
  { offset: "3m", label: "+3 חודשים" },
  { offset: "6m", label: "+6 חודשים" },
  { offset: "1y", label: "+שנה" },
  { offset: "clear", label: "נקה" },
];

const CHANNEL_LABELS: Record<MessageChannel, string> = {
  whatsapp: "וואטסאפ",
  email: "מייל",
  followup: "מייל מעקב",
};

const MODE_LABELS: Record<MessageMode, string> = {
  sent: "נשלח",
  simulated: "הדגמה",
  failed: "נכשל",
  opened: "נפתח",
};

const ORG_SUGGESTIONS = [
  "לקוח פרטי",
  "מתנ״ס",
  "ועד עובדים",
  "גן / בית ספר",
  "עירייה / מועצה",
  "חברה עסקית",
] as const;

function defaultStatusKey(statuses: readonly StatusConfig[]): string {
  const hasNew = statuses.find((s) => s.key === "new");
  return hasNew ? hasNew.key : (statuses[0]?.key ?? "");
}

function initialFormState(
  customer: Customer | null,
  statuses: readonly StatusConfig[],
): CustomerFormState {
  if (!customer) {
    return {
      full_name: "",
      id_number: "",
      phone: "",
      email: "",
      address: "",
      city: "",
      region: "",
      organization: "",
      status: defaultStatusKey(statuses),
      next_contact_date: "",
      followup_due_at: "",
      tags: "",
      notes: "",
      products: [],
    };
  }
  return {
    full_name: customer.full_name,
    id_number: customer.id_number,
    phone: customer.phone,
    email: customer.email,
    address: customer.address,
    city: customer.city,
    region: customer.region,
    organization: customer.organization,
    status: customer.status,
    next_contact_date: customer.next_contact_date ?? "",
    followup_due_at: (customer.followup_due_at ?? "").slice(0, 16),
    tags: customer.tags,
    notes: customer.notes,
    products: [...customer.products],
  };
}

export function CustomerEditDialog({
  open,
  customer,
  statuses,
  products,
  onClose,
  onSaved,
  onProductAdded,
  onManageStatuses,
}: CustomerEditDialogProps) {
  const titleId = useId();
  const toast = useToast();
  const fullNameRef = useRef<HTMLInputElement>(null);

  const [form, setForm] = useState<CustomerFormState>(() => initialFormState(customer, statuses));
  const [newProductTitle, setNewProductTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [addingProduct, setAddingProduct] = useState(false);
  const [logState, setLogState] = useState<
    | { status: "idle" }
    | { status: "loading" }
    | { status: "loaded"; entries: MessageLogEntry[] }
    | { status: "error" }
  >({ status: "idle" });

  const isEditing = customer !== null;

  useEffect(() => {
    if (!open) return;
    setForm(initialFormState(customer, statuses));
    setNewProductTitle("");
    setSaving(false);
    setDeleting(false);

    if (!customer) {
      setLogState({ status: "idle" });
      queueMicrotask(() => fullNameRef.current?.focus());
      return;
    }

    let cancelled = false;
    setLogState({ status: "loading" });
    void api<MessageLogEntry[]>("GET", `/api/customers/${customer.id}/log`)
      .then((entries) => {
        if (!cancelled) setLogState({ status: "loaded", entries });
      })
      .catch(() => {
        if (!cancelled) setLogState({ status: "error" });
      });

    return () => {
      cancelled = true;
    };
    // Intentionally re-initialize only when dialog opens or target customer changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, customer?.id]);

  // If statuses arrive/update while creating a new customer and status is empty, pick default.
  useEffect(() => {
    if (open && !customer && !form.status && statuses.length > 0) {
      setForm((prev) => ({ ...prev, status: defaultStatusKey(statuses) }));
    }
  }, [open, customer, form.status, statuses]);

  const updateField = <K extends keyof CustomerFormState>(
    key: K,
    value: CustomerFormState[K],
  ) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const toggleProduct = (key: string) => {
    setForm((prev) => {
      const exists = prev.products.includes(key);
      return {
        ...prev,
        products: exists
          ? prev.products.filter((k) => k !== key)
          : [...prev.products, key],
      };
    });
  };

  const handleAddInlineProduct = async () => {
    const title = newProductTitle.trim();
    if (!title || addingProduct) return;
    setAddingProduct(true);
    try {
      const saved = await api<ProductConfig>("POST", "/api/settings/products", { title });
      onProductAdded(saved);
      setForm((prev) => ({
        ...prev,
        products: prev.products.includes(saved.key)
          ? prev.products
          : [...prev.products, saved.key],
      }));
      setNewProductTitle("");
      toast(`המוצר "${saved.title}" נוסף ונבחר`, "success");
    } catch (err) {
      toast(getErrorMessage(err));
    } finally {
      setAddingProduct(false);
    }
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);

    const payload: Record<string, unknown> = {
      full_name: form.full_name,
      id_number: form.id_number,
      phone: form.phone,
      email: form.email,
      address: form.address,
      city: form.city,
      region: form.region,
      organization: form.organization,
      status: form.status,
      products: form.products,
      next_contact_date: form.next_contact_date || null,
      tags: form.tags,
      notes: form.notes,
    };
    if (isEditing) {
      payload.followup_due_at = form.followup_due_at || null;
    }

    try {
      if (!isEditing) {
        await api<Customer>("POST", "/api/customers", payload);
        toast("הלקוח נוסף", "success");
      } else {
        await api<Customer>("PUT", `/api/customers/${customer.id}`, payload);
        toast("השינויים נשמרו", "success");
      }
      onClose();
      await onSaved();
    } catch (err) {
      toast(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!customer || deleting) return;
    if (!window.confirm("למחוק את הלקוח לצמיתות?")) return;
    setDeleting(true);
    try {
      await api("DELETE", `/api/customers/${customer.id}`);
      onClose();
      toast("הלקוח נמחק", "success");
      await onSaved();
    } catch (err) {
      toast(getErrorMessage(err));
    } finally {
      setDeleting(false);
    }
  };

  const productEntries = Object.entries(products);
  const hasUnknownStatus =
    Boolean(form.status) && !statuses.some((s) => s.key === form.status);

  return (
    <>
      <datalist id="orgList">
        {ORG_SUGGESTIONS.map((org) => (
          <option key={org} value={org} />
        ))}
      </datalist>

      <ModalDialog id="editDlg" open={open} onClose={onClose} labelledBy={titleId}>
        <form id="editForm" className="dlg-form" onSubmit={(e) => void handleSubmit(e)}>
          <div className="dlg-head">
            <h2 id={titleId}>
              {isEditing ? `כרטיס לקוח – ${customer.full_name}` : "יצירת לקוח/ה"}
            </h2>
            <button
              type="button"
              id="closeEditX"
              className="icon-close"
              aria-label="סגור"
              onClick={onClose}
            >
              <span className="icon-slot">
                <Icon name="x" size={18} />
              </span>
            </button>
          </div>

          <div className="dlg-scroll">
            <div className="grid">
              <label>
                שם מלא *
                <input
                  ref={fullNameRef}
                  name="full_name"
                  required
                  value={form.full_name}
                  onChange={(e) => updateField("full_name", e.target.value)}
                />
              </label>

              <label>
                ת&quot;ז/ח&quot;פ
                <input
                  name="id_number"
                  dir="ltr"
                  inputMode="numeric"
                  value={form.id_number}
                  onChange={(e) => updateField("id_number", e.target.value)}
                />
              </label>

              <label>
                טלפון
                <input
                  name="phone"
                  dir="ltr"
                  inputMode="tel"
                  value={form.phone}
                  onChange={(e) => updateField("phone", e.target.value)}
                />
              </label>

              <label>
                כתובת מייל
                <input
                  name="email"
                  type="email"
                  dir="ltr"
                  value={form.email}
                  onChange={(e) => updateField("email", e.target.value)}
                />
              </label>

              <label>
                פרטי כתובת
                <input
                  name="address"
                  placeholder="רחוב ומספר בית"
                  value={form.address}
                  onChange={(e) => updateField("address", e.target.value)}
                />
              </label>

              <label>
                יישוב
                <input
                  name="city"
                  value={form.city}
                  onChange={(e) => updateField("city", e.target.value)}
                />
              </label>

              <div className="field-group">
                <label>
                  התאריך הבא ליצירת קשר
                  <input
                    name="next_contact_date"
                    type="date"
                    value={form.next_contact_date}
                    onChange={(e) => updateField("next_contact_date", e.target.value)}
                  />
                </label>
                <div className="date-presets" aria-label="קיצורי תאריך">
                  {DATE_PRESETS.map((preset) => (
                    <button
                      key={preset.offset}
                      type="button"
                      className="chip-btn"
                      onClick={() =>
                        updateField("next_contact_date", applyDatePreset(preset.offset))
                      }
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="field-group">
                <label>
                  <span className="label-row">
                    <span>סטטוס</span>
                    <button
                      type="button"
                      id="manageStatusesShortcut"
                      className="link-inline"
                      title="עריכת רשימת הסטטוסים"
                      onClick={onManageStatuses}
                    >
                      <span className="icon-slot">
                        <Icon name="settings" size={13} />
                      </span>
                      <span>ערוך סטטוסים</span>
                    </button>
                  </span>
                  <select
                    name="status"
                    value={form.status}
                    onChange={(e) => updateField("status", e.target.value)}
                  >
                    {hasUnknownStatus && <option value={form.status}>{form.status}</option>}
                    {statuses.map((s) => (
                      <option key={s.key} value={s.key}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="wide product-picker-box">
                <span className="field-title">מוצרים / מופעים (בחירה מרובה)</span>
                <div id="productChips" className="product-chips">
                  {productEntries.length === 0 ? (
                    <span className="muted">אין מוצרים עדיין – הוסף למטה</span>
                  ) : (
                    productEntries.map(([key, prod]) => {
                      const checked = form.products.includes(key);
                      return (
                        <label
                          key={key}
                          className={`prod-chip${checked ? " checked" : ""}`}
                        >
                          <input
                            type="checkbox"
                            name="products"
                            value={key}
                            checked={checked}
                            onChange={() => toggleProduct(key)}
                          />
                          <span>{prod.title}</span>
                        </label>
                      );
                    })
                  )}
                </div>
                <div className="inline-add">
                  <input
                    id="newProductInline"
                    type="text"
                    placeholder="הוסף מוצר / מופע חדש…"
                    value={newProductTitle}
                    onChange={(e) => setNewProductTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleAddInlineProduct();
                      }
                    }}
                  />
                  <button
                    type="button"
                    id="addProductInlineBtn"
                    className="ghost"
                    disabled={addingProduct}
                    onClick={() => void handleAddInlineProduct()}
                  >
                    <span className="icon-slot">
                      <Icon name="plus" size={15} />
                    </span>
                    <span>הוסף</span>
                  </button>
                </div>
              </div>

              <label>
                ארגון / גוף
                <input
                  name="organization"
                  list="orgList"
                  value={form.organization}
                  onChange={(e) => updateField("organization", e.target.value)}
                />
              </label>

              <label>
                אזור
                <input
                  name="region"
                  value={form.region}
                  onChange={(e) => updateField("region", e.target.value)}
                />
              </label>

              <label className="wide">
                תגיות (מופרדות בפסיק)
                <input
                  name="tags"
                  value={form.tags}
                  onChange={(e) => updateField("tags", e.target.value)}
                />
              </label>

              {isEditing && (
                <label className="wide" id="followupDueWrap">
                  מועד שליחת מייל מעקב
                  <input
                    name="followup_due_at"
                    type="datetime-local"
                    value={form.followup_due_at}
                    onChange={(e) => updateField("followup_due_at", e.target.value)}
                  />
                </label>
              )}

              <label className="wide">
                הערות
                <textarea
                  name="notes"
                  rows={3}
                  value={form.notes}
                  onChange={(e) => updateField("notes", e.target.value)}
                />
              </label>
            </div>

            {isEditing && (
              <details id="logBox">
                <summary>היסטוריית הודעות</summary>
                <div id="logList">
                  {logState.status === "loading" && <div>טוען…</div>}
                  {logState.status === "error" && <div>לא ניתן לטעון היסטוריית הודעות</div>}
                  {logState.status === "loaded" && logState.entries.length === 0 && (
                    <div>עדיין לא נשלחו הודעות</div>
                  )}
                  {logState.status === "loaded" &&
                    logState.entries.map((m) => (
                      <div key={m.id}>
                        <b>{CHANNEL_LABELS[m.channel]}</b> · {MODE_LABELS[m.mode]} ·{" "}
                        {new Date(m.sent_at).toLocaleString("he-IL")}
                        {m.error && (
                          <>
                            <br />
                            <small>{m.error}</small>
                          </>
                        )}
                      </div>
                    ))}
                </div>
              </details>
            )}
          </div>

          <div className="dlg-actions">
            {isEditing && (
              <button
                type="button"
                id="delBtn"
                className="danger"
                disabled={deleting || saving}
                onClick={() => void handleDelete()}
              >
                מחק
              </button>
            )}
            <div className="spacer" />
            <button type="button" id="cancelBtn" className="ghost" onClick={onClose}>
              ביטול
            </button>
            <button type="submit" className="primary" disabled={saving}>
              שמור
            </button>
          </div>
        </form>
      </ModalDialog>
    </>
  );
}
