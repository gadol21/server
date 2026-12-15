import { useId, type RefObject } from "react";
import type { Customer, StatusConfig } from "../../shared/types.js";
import { fmtDateWithWeekday } from "../dateUtils.js";
import { applyDatePreset } from "../filters.js";
import { Icon } from "./Icon.js";

export interface CustomerFormState {
  full_name: string;
  role: string;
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

export const DATE_PRESETS: ReadonlyArray<{ offset: string; label: string }> = [
  { offset: "0d", label: "היום" },
  { offset: "3d", label: "+3 ימים" },
  { offset: "7d", label: "+שבוע" },
  { offset: "1m", label: "+חודש" },
  { offset: "clear", label: "נקה" },
];

export const ORG_SUGGESTIONS = [
  "לקוח פרטי",
  "מתנ״ס",
  "ועד עובדים",
  "גן / בית ספר",
  "עירייה / מועצה",
  "חברה עסקית",
] as const;

export const ROLE_SUGGESTIONS = [
  "מנהל/ת תרבות",
  "רכז/ת גיל שלישי",
  "מנהל/ת אירועים",
  "גננ/ת",
  "ועד עובדים",
  "מפיק/ה",
] as const;

export function defaultStatusKey(statuses: readonly StatusConfig[]): string {
  const hasNew = statuses.find((s) => s.key === "new");
  return hasNew ? hasNew.key : (statuses[0]?.key ?? "");
}

export function initialFormState(
  customer: Customer | null,
  statuses: readonly StatusConfig[],
): CustomerFormState {
  if (!customer) {
    return {
      full_name: "",
      role: "",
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
    role: customer.role ?? "",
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

export function isFormStateEqual(a: CustomerFormState, b: CustomerFormState): boolean {
  return (
    a.full_name === b.full_name &&
    a.role === b.role &&
    a.id_number === b.id_number &&
    a.phone === b.phone &&
    a.email === b.email &&
    a.address === b.address &&
    a.city === b.city &&
    a.region === b.region &&
    a.organization === b.organization &&
    a.status === b.status &&
    a.next_contact_date === b.next_contact_date &&
    a.followup_due_at === b.followup_due_at &&
    a.tags === b.tags &&
    a.notes === b.notes &&
    a.products.length === b.products.length &&
    a.products.every((p, idx) => p === b.products[idx])
  );
}

export interface CustomerFormFieldsProps {
  form: CustomerFormState;
  statuses: readonly StatusConfig[];
  products: Record<string, { title: string }>;
  isEditing: boolean;
  /** Hide status select when the host (e.g. drawer header) renders an immediate-save status picker. */
  hideStatusField?: boolean;
  notesLabel?: string;
  notesPlaceholder?: string;
  fullNameRef?: RefObject<HTMLInputElement | null>;
  newProductTitle: string;
  addingProduct: boolean;
  onUpdateField: <K extends keyof CustomerFormState>(key: K, value: CustomerFormState[K]) => void;
  onToggleProduct: (key: string) => void;
  onNewProductTitleChange: (value: string) => void;
  onAddInlineProduct: () => void;
  onManageStatuses: () => void;
  orgListId: string;
  roleListId: string;
}

export function CustomerFormFields({
  form,
  statuses,
  products,
  isEditing,
  hideStatusField = false,
  notesLabel = "הערות",
  notesPlaceholder,
  fullNameRef,
  newProductTitle,
  addingProduct,
  onUpdateField,
  onToggleProduct,
  onNewProductTitleChange,
  onAddInlineProduct,
  onManageStatuses,
  orgListId,
  roleListId,
}: CustomerFormFieldsProps) {
  const statusSelectId = useId();
  const productEntries = Object.entries(products);
  const hasUnknownStatus =
    Boolean(form.status) && !statuses.some((s) => s.key === form.status);

  const filledExtraCount = [
    form.id_number,
    form.address,
    form.region,
    form.tags,
    isEditing ? form.followup_due_at : "",
  ].filter((v) => v.trim() !== "").length;

  return (
    <>
      <datalist id={orgListId}>
        {ORG_SUGGESTIONS.map((org) => (
          <option key={org} value={org} />
        ))}
      </datalist>
      <datalist id={roleListId}>
        {ROLE_SUGGESTIONS.map((role) => (
          <option key={role} value={role} />
        ))}
      </datalist>

      <div className="form-sections">
        <fieldset className="form-section">
          <legend>פרטי קשר</legend>
          <div className="grid">
            <label>
              <span>שם מלא *</span>
              <input
                ref={fullNameRef}
                name="full_name"
                required
                value={form.full_name}
                onChange={(e) => onUpdateField("full_name", e.target.value)}
              />
            </label>

            <label>
              <span>תפקיד</span>
              <input
                name="role"
                list={roleListId}
                placeholder="למשל: מנהלת תרבות, גננת…"
                value={form.role}
                onChange={(e) => onUpdateField("role", e.target.value)}
              />
            </label>

            <label>
              <span>ארגון / גוף</span>
              <input
                name="organization"
                list={orgListId}
                value={form.organization}
                onChange={(e) => onUpdateField("organization", e.target.value)}
              />
            </label>

            <label>
              <span>יישוב</span>
              <input
                name="city"
                value={form.city}
                onChange={(e) => onUpdateField("city", e.target.value)}
              />
            </label>

            <label>
              <span>טלפון</span>
              <input
                name="phone"
                dir="ltr"
                inputMode="tel"
                value={form.phone}
                onChange={(e) => onUpdateField("phone", e.target.value)}
              />
            </label>

            <label>
              <span>כתובת מייל</span>
              <input
                name="email"
                type="email"
                dir="ltr"
                value={form.email}
                onChange={(e) => onUpdateField("email", e.target.value)}
              />
            </label>
          </div>
        </fieldset>

        <fieldset className="form-section">
          <legend>מופעים ומעקב</legend>
          <div className="grid">
            {!hideStatusField && (
              <div className="wide field-group">
                <div className="label-row">
                  <label htmlFor={statusSelectId}>סטטוס</label>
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
                </div>
                <select
                  id={statusSelectId}
                  className="status-select-field"
                  name="status"
                  value={form.status}
                  onChange={(e) => onUpdateField("status", e.target.value)}
                >
                  {hasUnknownStatus && <option value={form.status}>{form.status}</option>}
                  {statuses.map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="wide field-group">
              <label>
                <span>התאריך הבא ליצירת קשר</span>
                <input
                  name="next_contact_date"
                  type="date"
                  value={form.next_contact_date}
                  onChange={(e) => onUpdateField("next_contact_date", e.target.value)}
                />
              </label>
              {form.next_contact_date && (
                <small className="date-readout">
                  {fmtDateWithWeekday(form.next_contact_date)}
                </small>
              )}
              <div className="date-presets" role="group" aria-label="קיצורי תאריך">
                {DATE_PRESETS.map((preset) => {
                  const isClear = preset.offset === "clear";
                  const active =
                    !isClear && form.next_contact_date === applyDatePreset(preset.offset);
                  return (
                    <button
                      key={preset.offset}
                      type="button"
                      className={`chip-btn${active ? " on" : ""}`}
                      aria-pressed={!isClear ? active : undefined}
                      onClick={() =>
                        onUpdateField("next_contact_date", applyDatePreset(preset.offset))
                      }
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="wide product-picker-box">
              <span className="field-title">מוצרים / מופעים (בחירה מרובה)</span>
              <div className="product-chips">
                {productEntries.length === 0 ? (
                  <span className="muted">אין מוצרים עדיין – הוסף למטה</span>
                ) : (
                  productEntries.map(([key, prod]) => {
                    const checked = form.products.includes(key);
                    return (
                      <label key={key} className={`prod-chip${checked ? " checked" : ""}`}>
                        <input
                          type="checkbox"
                          name="products"
                          value={key}
                          checked={checked}
                          onChange={() => onToggleProduct(key)}
                        />
                        <span>{prod.title}</span>
                      </label>
                    );
                  })
                )}
              </div>
              <div className="inline-add">
                <input
                  type="text"
                  aria-label="הוסף מוצר או מופע חדש"
                  placeholder="הוסף מוצר / מופע חדש…"
                  value={newProductTitle}
                  onChange={(e) => onNewProductTitleChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      onAddInlineProduct();
                    }
                  }}
                />
                <button
                  type="button"
                  className="ghost"
                  disabled={addingProduct}
                  onClick={onAddInlineProduct}
                >
                  <span className="icon-slot">
                    <Icon name="plus" size={15} />
                  </span>
                  <span>הוסף</span>
                </button>
              </div>
            </div>
          </div>
        </fieldset>

        <fieldset className="form-section">
          <legend>הערות</legend>
          <div className="grid">
            <label className="wide">
              <span>{notesLabel}</span>
              <textarea
                name="notes"
                rows={3}
                placeholder={notesPlaceholder}
                value={form.notes}
                onChange={(e) => onUpdateField("notes", e.target.value)}
              />
            </label>

            <details className="wide form-extra-details">
              <summary>
                <span>פרטים נוספים</span>
                {filledExtraCount > 0 && (
                  <span className="extra-count-pill">{filledExtraCount} מלאים</span>
                )}
              </summary>
              <div className="grid form-extra-grid">
                <label>
                  <span>ת&quot;ז/ח&quot;פ</span>
                  <input
                    name="id_number"
                    dir="ltr"
                    inputMode="numeric"
                    value={form.id_number}
                    onChange={(e) => onUpdateField("id_number", e.target.value)}
                  />
                </label>

                <label>
                  <span>אזור</span>
                  <input
                    name="region"
                    value={form.region}
                    onChange={(e) => onUpdateField("region", e.target.value)}
                  />
                </label>

                <label>
                  <span>פרטי כתובת</span>
                  <input
                    name="address"
                    placeholder="רחוב ומספר בית"
                    value={form.address}
                    onChange={(e) => onUpdateField("address", e.target.value)}
                  />
                </label>

                <label>
                  <span>תגיות (מופרדות בפסיק)</span>
                  <input
                    name="tags"
                    value={form.tags}
                    onChange={(e) => onUpdateField("tags", e.target.value)}
                  />
                </label>

                {isEditing && (
                  <div className="wide field-group">
                    <label>
                      <span>מועד שליחת מייל מעקב</span>
                      <input
                        name="followup_due_at"
                        type="datetime-local"
                        value={form.followup_due_at}
                        onChange={(e) => onUpdateField("followup_due_at", e.target.value)}
                      />
                    </label>
                    {form.followup_due_at ? (
                      <small className="date-readout">
                        {fmtDateWithWeekday(form.followup_due_at)}
                      </small>
                    ) : null}
                    <small className="field-hint">
                      נקבע אוטומטית לאחר שליחת מייל הצעה — אפשר לשנות מועד או להשאיר ריק לביטול המעקב.
                    </small>
                  </div>
                )}
              </div>
            </details>
          </div>
        </fieldset>
      </div>
    </>
  );
}
