import { useId, type RefObject } from "react";
import type { Customer, StatusConfig } from "../../shared/types.js";
import { fmtDateWithWeekday } from "../dateUtils.js";
import { applyDatePreset } from "../filters.js";
import type { NewCustomerDraft } from "../pwa.js";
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
  payer_name: string;
  payer_phone: string;
  payer_email: string;
  lesson_default_duration: string;
  lesson_default_price_ils: string;
  lesson_default_location: string;
  prepaid_lesson_credits: string;
  trusted_student: boolean;
}

export function isValidOptionalEmail(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length === 0 || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

export function isPayerPhoneMissing(
  form: Pick<CustomerFormState, "payer_name" | "payer_phone">,
): boolean {
  return form.payer_name.trim().length > 0 && form.payer_phone.trim().length === 0;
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
  "תלמיד פיתוח קול",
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
  "הורה לתלמיד",
] as const;

export function defaultStatusKey(statuses: readonly StatusConfig[]): string {
  const hasNew = statuses.find((s) => s.key === "new");
  return hasNew ? hasNew.key : (statuses[0]?.key ?? "");
}

export function initialFormState(
  customer: Customer | null,
  statuses: readonly StatusConfig[],
  draft?: NewCustomerDraft | null,
): CustomerFormState {
  if (!customer) {
    return {
      full_name: draft?.full_name ?? "",
      role: draft?.role ?? "",
      id_number: "",
      phone: draft?.phone ?? "",
      email: draft?.email ?? "",
      address: draft?.address ?? "",
      city: draft?.city ?? "",
      region: "",
      organization: draft?.organization ?? "",
      status: defaultStatusKey(statuses),
      next_contact_date: "",
      followup_due_at: "",
      tags: draft?.tags ?? "",
      notes: draft?.notes ?? "",
      products: draft?.products ? [...draft.products] : [],
      payer_name: "",
      payer_phone: "",
      payer_email: "",
      lesson_default_duration: "",
      lesson_default_price_ils: "",
      lesson_default_location: "",
      prepaid_lesson_credits: "0",
      trusted_student: false,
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
    payer_name: customer.payer_name ?? "",
    payer_phone: customer.payer_phone ?? "",
    payer_email: customer.payer_email ?? "",
    lesson_default_duration:
      customer.lesson_default_duration != null ? String(customer.lesson_default_duration) : "",
    lesson_default_price_ils:
      customer.lesson_default_price_ils != null ? String(customer.lesson_default_price_ils) : "",
    lesson_default_location: customer.lesson_default_location ?? "",
    prepaid_lesson_credits: String(customer.prepaid_lesson_credits ?? 0),
    trusted_student: Boolean(customer.trusted_student),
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
    a.payer_name === b.payer_name &&
    a.payer_phone === b.payer_phone &&
    a.payer_email === b.payer_email &&
    a.lesson_default_duration === b.lesson_default_duration &&
    a.lesson_default_price_ils === b.lesson_default_price_ils &&
    a.lesson_default_location === b.lesson_default_location &&
    a.prepaid_lesson_credits === b.prepaid_lesson_credits &&
    a.trusted_student === b.trusted_student &&
    a.products.length === b.products.length &&
    a.products.every((p, idx) => p === b.products[idx])
  );
}

export function buildCustomerLessonPayload(form: CustomerFormState): Record<string, unknown> {
  const dur = Number.parseInt(form.lesson_default_duration.trim(), 10);
  const price = Number(form.lesson_default_price_ils.trim());
  const credits = Number.parseInt(form.prepaid_lesson_credits.trim(), 10);
  return {
    payer_name: form.payer_name.trim(),
    payer_phone: form.payer_phone.trim(),
    payer_email: form.payer_email.trim(),
    lesson_default_duration:
      form.lesson_default_duration.trim() && Number.isInteger(dur) && dur >= 15 && dur <= 720
        ? dur
        : null,
    lesson_default_price_ils:
      form.lesson_default_price_ils.trim() && Number.isFinite(price) && price >= 0
        ? price
        : null,
    lesson_default_location: form.lesson_default_location.trim(),
    prepaid_lesson_credits:
      Number.isInteger(credits) && credits >= 0 ? credits : 0,
    trusted_student: form.trusted_student,
  };
}

export interface CustomerFormFieldsProps {
  form: CustomerFormState;
  statuses: readonly StatusConfig[];
  products: Record<string, { title: string }>;
  isEditing: boolean;
  quickCapture?: boolean;
  /** Hide status select when the host (e.g. drawer header) renders an immediate-save status picker. */
  hideStatusField?: boolean;
  notesLabel?: string;
  notesPlaceholder?: string;
  fullNameRef?: RefObject<HTMLInputElement | null>;
  notesRef?: RefObject<HTMLTextAreaElement | null>;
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
  quickCapture = false,
  hideStatusField = false,
  notesLabel = "הערות",
  notesPlaceholder,
  fullNameRef,
  notesRef,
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
  const emailErrorId = useId();
  const payerPhoneErrorId = useId();
  const payerEmailErrorId = useId();
  const trustedStudentId = useId();
  const trustedStudentHintId = useId();
  // Exclude internal import-fallback bucket from regular show selection
  const productEntries = Object.entries(products).filter(([key]) => key !== "general");
  const hasUnknownStatus =
    Boolean(form.status) && !statuses.some((s) => s.key === form.status);

  const filledExtraCount = [
    quickCapture ? form.email : "",
    quickCapture ? form.city : "",
    quickCapture ? form.payer_name : "",
    quickCapture ? form.payer_phone : "",
    quickCapture ? form.payer_email : "",
    form.id_number,
    form.address,
    form.region,
    form.tags,
    form.lesson_default_duration,
    form.lesson_default_price_ils,
    form.lesson_default_location,
    form.prepaid_lesson_credits && form.prepaid_lesson_credits.trim() !== "0"
      ? form.prepaid_lesson_credits
      : "",
    form.trusted_student ? "1" : "",
    isEditing ? form.followup_due_at : "",
  ].filter((v) => v.trim() !== "").length;

  const emailInvalid = !isValidOptionalEmail(form.email);
  const hasPayerName = form.payer_name.trim().length > 0;
  const payerPhoneMissing = isPayerPhoneMissing(form);
  const payerEmailInvalid = !isValidOptionalEmail(form.payer_email);

  const payerInputs = (
    <>
      <label>
        <span>שם משלם</span>
        <input
          name="payer_name"
          placeholder="שם מלא של המשלם (למשל בחשבונית ובהודעות)"
          value={form.payer_name}
          onChange={(e) => onUpdateField("payer_name", e.target.value)}
        />
      </label>

      <label>
        <span>{hasPayerName ? "טלפון משלם *" : "טלפון משלם"}</span>
        <input
          name="payer_phone"
          dir="ltr"
          inputMode="tel"
          placeholder="052-0000000"
          aria-required={hasPayerName ? "true" : undefined}
          aria-invalid={payerPhoneMissing ? "true" : "false"}
          aria-describedby={payerPhoneMissing ? payerPhoneErrorId : undefined}
          value={form.payer_phone}
          onChange={(e) => onUpdateField("payer_phone", e.target.value)}
        />
        {payerPhoneMissing && (
          <span id={payerPhoneErrorId} className="field-error" role="alert">
            יש להזין טלפון משלם כאשר הוזן שם משלם
          </span>
        )}
      </label>

      <label className="wide">
        <span>כתובת מייל משלם</span>
        <input
          name="payer_email"
          type="email"
          dir="ltr"
          placeholder="payer@example.com"
          aria-invalid={payerEmailInvalid ? "true" : "false"}
          aria-describedby={payerEmailInvalid ? payerEmailErrorId : undefined}
          value={form.payer_email}
          onChange={(e) => onUpdateField("payer_email", e.target.value)}
        />
        {payerEmailInvalid && (
          <span id={payerEmailErrorId} className="field-error">
            הזן כתובת מייל תקינה למשלם, למשל name@example.com
          </span>
        )}
      </label>

      <p className="wide field-hint form-payer-hint">
        אם מולאו פרטי משלם, כל ההודעות (וואטסאפ, מייל ותזכורות תשלום) יישלחו אל המשלם.
      </p>
    </>
  );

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
                placeholder="למשל: יעל לוי"
                value={form.full_name}
                onChange={(e) => onUpdateField("full_name", e.target.value)}
              />
            </label>

            <label>
              <span>טלפון</span>
              <input
                name="phone"
                dir="ltr"
                inputMode="tel"
                placeholder="052-0000000"
                value={form.phone}
                onChange={(e) => onUpdateField("phone", e.target.value)}
              />
            </label>

            <label>
              <span>תפקיד</span>
              <input
                name="role"
                list={roleListId}
                placeholder="למשל: רכזת תרבות, גננת…"
                value={form.role}
                onChange={(e) => onUpdateField("role", e.target.value)}
              />
            </label>

            <label>
              <span>ארגון / גוף</span>
              <input
                name="organization"
                list={orgListId}
                placeholder="למשל: מתנ״ס, ועד עובדים…"
                value={form.organization}
                onChange={(e) => onUpdateField("organization", e.target.value)}
              />
            </label>

            {!quickCapture && (
              <>
                <label>
                  <span>יישוב</span>
                  <input
                    name="city"
                    value={form.city}
                    onChange={(e) => onUpdateField("city", e.target.value)}
                  />
                </label>

                <label>
                  <span>כתובת מייל</span>
                  <input
                    name="email"
                    type="email"
                    dir="ltr"
                    aria-invalid={emailInvalid ? "true" : "false"}
                    aria-describedby={emailInvalid ? emailErrorId : undefined}
                    value={form.email}
                    onChange={(e) => onUpdateField("email", e.target.value)}
                  />
                  {emailInvalid && (
                    <span id={emailErrorId} className="field-error">
                      הזן כתובת מייל תקינה, למשל name@example.com
                    </span>
                  )}
                </label>
              </>
            )}
          </div>
        </fieldset>

        {!quickCapture && (
          <fieldset className="form-section">
            <legend>משלם (אם שונה מהלקוח)</legend>
            <div className="grid">{payerInputs}</div>
          </fieldset>
        )}

        <fieldset className="form-section">
          <legend>מופעים ותזכורת שיחה</legend>
          <div className="grid">
            <div className="wide product-picker-box">
              <span className="field-title">מופעים וסדנאות (בחירה מרובה)</span>
              <div className="product-chips">
                {productEntries.length === 0 ? (
                  <span className="muted">אין מופעים עדיין – הוסיפי למטה</span>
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
                  aria-label="הוסף מופע או סדנה חדשה"
                  placeholder="הוסף מופע / סדנה חדשה…"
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

            <div className="wide field-group">
              <div className="date-label-head">
                <span>תזכורת לשיחה הבאה</span>
                {form.next_contact_date && (
                  <span className="date-readout tabular-nums">
                    {fmtDateWithWeekday(form.next_contact_date)}
                  </span>
                )}
              </div>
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
              <input
                name="next_contact_date"
                aria-label="תאריך תזכורת לשיחה הבאה"
                type="date"
                value={form.next_contact_date}
                onChange={(e) => onUpdateField("next_contact_date", e.target.value)}
              />
            </div>

            <label className="wide">
              <span>{notesLabel}</span>
              <textarea
                ref={notesRef}
                name="notes"
                rows={3}
                placeholder={notesPlaceholder}
                value={form.notes}
                onChange={(e) => onUpdateField("notes", e.target.value)}
              />
            </label>

            {!hideStatusField && !quickCapture && (
              <div className="wide field-group">
                <label htmlFor={statusSelectId}>סטטוס</label>
                <div className="status-field-inline">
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
                  <button
                    type="button"
                    id="manageStatusesShortcut"
                    className="link-inline"
                    title="עריכת רשימת הסטטוסים"
                    onClick={onManageStatuses}
                  >
                    <Icon name="settings" size={13} />
                    <span>ערוך סטטוסים</span>
                  </button>
                </div>
              </div>
            )}

            <details className="wide form-extra-details">
              <summary>
                <span>
                  {quickCapture
                    ? "פרטים נוספים (מייל, יישוב, משלם, שיעורי פיתוח קול…)"
                    : "פרטים נוספים (שיעורי פיתוח קול, כתובת, תגיות)"}
                </span>
                {filledExtraCount > 0 && (
                  <span className="extra-count-pill tabular-nums">{filledExtraCount} מלאים</span>
                )}
              </summary>
              <div className="grid form-extra-grid">
                {quickCapture && (
                  <>
                    <label>
                      <span>כתובת מייל</span>
                      <input
                        name="email"
                        type="email"
                        dir="ltr"
                        aria-invalid={emailInvalid ? "true" : "false"}
                        aria-describedby={emailInvalid ? emailErrorId : undefined}
                        value={form.email}
                        onChange={(e) => onUpdateField("email", e.target.value)}
                      />
                      {emailInvalid && (
                        <span id={emailErrorId} className="field-error">
                          הזן כתובת מייל תקינה, למשל name@example.com
                        </span>
                      )}
                    </label>

                    <label>
                      <span>יישוב</span>
                      <input
                        name="city"
                        value={form.city}
                        onChange={(e) => onUpdateField("city", e.target.value)}
                      />
                    </label>

                    {!hideStatusField && (
                      <div className="wide field-group">
                        <label htmlFor={statusSelectId}>סטטוס התחלתי</label>
                        <div className="status-field-inline">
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
                          <button
                            type="button"
                            id="manageStatusesShortcut"
                            className="link-inline"
                            title="עריכת רשימת הסטטוסים"
                            onClick={onManageStatuses}
                          >
                            <Icon name="settings" size={13} />
                            <span>ערוך סטטוסים</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {payerInputs}
                  </>
                )}

                <label>
                  <span>מחיר ברירת מחדל לשיעור (₪)</span>
                  <input
                    name="lesson_default_price_ils"
                    type="number"
                    min={0}
                    step="1"
                    dir="ltr"
                    inputMode="numeric"
                    placeholder="למשל: 200"
                    value={form.lesson_default_price_ils}
                    onChange={(e) => onUpdateField("lesson_default_price_ils", e.target.value)}
                  />
                </label>

                <label>
                  <span>משך שיעור ברירת מחדל (דקות)</span>
                  <input
                    name="lesson_default_duration"
                    type="number"
                    min={15}
                    max={720}
                    step="5"
                    dir="ltr"
                    inputMode="numeric"
                    placeholder="למשל: 45"
                    value={form.lesson_default_duration}
                    onChange={(e) => onUpdateField("lesson_default_duration", e.target.value)}
                  />
                </label>

                <label>
                  <span>מיקום שיעור קבוע</span>
                  <input
                    name="lesson_default_location"
                    placeholder="סטודיו / זום / כתובת…"
                    value={form.lesson_default_location}
                    onChange={(e) => onUpdateField("lesson_default_location", e.target.value)}
                  />
                </label>

                <label>
                  <span>יתרת שיעורים בכרטיסייה</span>
                  <input
                    name="prepaid_lesson_credits"
                    type="number"
                    min={0}
                    max={500}
                    step="1"
                    dir="ltr"
                    inputMode="numeric"
                    value={form.prepaid_lesson_credits}
                    onChange={(e) => onUpdateField("prepaid_lesson_credits", e.target.value)}
                  />
                </label>

                <div className="wide trusted-student-field">
                  <label htmlFor={trustedStudentId} className="perf-optin-check">
                    <input
                      id={trustedStudentId}
                      name="trusted_student"
                      type="checkbox"
                      checked={form.trusted_student}
                      aria-describedby={trustedStudentHintId}
                      onChange={(e) => onUpdateField("trusted_student", e.target.checked)}
                    />
                    <span>תלמיד/ה מהימן/ת — ללא תזכורת תשלום לפני השיעור</span>
                  </label>
                  <small id={trustedStudentHintId} className="field-hint">
                    מתאים לתלמידים קבועים או כאלה שמשלמים במזומן. בקביעת שיעור חדש תזכורת &quot;לפני
                    השיעור&quot; תסומן ככבויה כברירת מחדל, ותזכורת &quot;אחרי השיעור&quot; תישאר פעילה אם טרם
                    שולם.
                  </small>
                </div>

                <label>
                  <span>ת&quot;ז / ח&quot;פ</span>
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
                    <div className="date-label-head">
                      <span>מועד שליחת מייל מעקב אוטומטי</span>
                      {form.followup_due_at && (
                        <span className="date-readout tabular-nums">
                          {fmtDateWithWeekday(form.followup_due_at)}
                        </span>
                      )}
                    </div>
                    <input
                      name="followup_due_at"
                      aria-label="מועד שליחת מייל מעקב אוטומטי"
                      type="datetime-local"
                      value={form.followup_due_at}
                      onChange={(e) => onUpdateField("followup_due_at", e.target.value)}
                    />
                    <small className="field-hint">
                      נקבע אוטומטית לאחר שליחת מייל הצעה — אפשר לשנות מועד או להשאיר ריק לביטול.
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
