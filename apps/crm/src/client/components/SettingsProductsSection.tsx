import { useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  PAYMENT_LINK_DURATION_MAX,
  PAYMENT_LINK_DURATION_MIN,
} from "../../shared/paymentLinks.js";
import { PAYMENT_TERMS_LABELS } from "../../shared/paymentTerms.js";
import {
  defaultCapabilitiesForKind,
  productDefaultPaymentTerms,
  productDefaultReminderAfter,
  productDefaultReminderBefore,
  productSupportsRecurrence,
  productTracksMissingNextEvent,
  productUsesPrepaidCredits,
} from "../../shared/productCapabilities.js";
import { PAYMENT_TERMS, type PaymentTerms, type ProductConfig } from "../../shared/types.js";
import { Icon } from "./Icon.js";
import {
  insertTokenAtSelection,
  LEAD_TEMPLATE_VARIABLES,
  renderSampleTemplate,
} from "./settingsTemplates.js";

export interface DurationPaymentLinkRow {
  id: string;
  duration: string;
  url: string;
}

export interface ProductFormState {
  key: string;
  title: string;
  kind: "performance" | "lesson";
  default_duration_minutes: string;
  default_price_ils: string;
  payment_link: string;
  payment_links_by_duration: DurationPaymentLinkRow[];
  supports_recurrence: boolean;
  uses_prepaid_credits: boolean;
  default_payment_terms: PaymentTerms;
  default_reminder_before: boolean;
  default_reminder_after: boolean;
  track_missing_next_event: boolean;
  summary: string;
  videos: string;
  pdf: string;
  email_subject: string;
  email_body: string;
}

export type ProductSubTab = "details" | "media" | "email";

const PRODUCT_SUB_TABS: ReadonlyArray<{ id: ProductSubTab; label: string }> = [
  { id: "details", label: "פרטים ותשלום" },
  { id: "media", label: "מדיה ותקציר" },
  { id: "email", label: "מייל הצעה" },
];

export const DEFAULT_PRODUCT_BODY =
  "היי {first_name},\n\nמצורפים הפרטים על {product_title}:\n{summary}\n\n{links}\n\nבברכה,\n{business_name}";

let nextDurationRowSeq = 0;
export function makeDurationRowId(): string {
  nextDurationRowSeq += 1;
  return `dur-link-${nextDurationRowSeq}`;
}

export function productToForm(p: ProductConfig | null): ProductFormState {
  if (!p) {
    const defaults = defaultCapabilitiesForKind("performance");
    return {
      key: "",
      title: "",
      kind: "performance",
      default_duration_minutes: "",
      default_price_ils: "",
      payment_link: "",
      payment_links_by_duration: [],
      ...defaults,
      summary: "",
      videos: "",
      pdf: "",
      email_subject: "",
      email_body: DEFAULT_PRODUCT_BODY,
    };
  }
  const durationRows: DurationPaymentLinkRow[] = Object.entries(p.payment_links_by_duration ?? {})
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([duration, url]) => ({
      id: makeDurationRowId(),
      duration,
      url,
    }));
  return {
    key: p.key,
    title: p.title,
    kind: p.kind ?? "performance",
    default_duration_minutes:
      p.default_duration_minutes != null ? String(p.default_duration_minutes) : "",
    default_price_ils: p.default_price_ils != null ? String(p.default_price_ils) : "",
    payment_link: p.payment_link ?? "",
    payment_links_by_duration: durationRows,
    supports_recurrence: productSupportsRecurrence(p, p.key),
    uses_prepaid_credits: productUsesPrepaidCredits(p, p.key),
    default_payment_terms: productDefaultPaymentTerms(p),
    default_reminder_before: productDefaultReminderBefore(p, p.key),
    default_reminder_after: productDefaultReminderAfter(p, p.key),
    track_missing_next_event: productTracksMissingNextEvent(p, p.key),
    summary: p.summary,
    videos: p.videos.join("\n"),
    pdf: p.pdf,
    email_subject: p.email_subject,
    email_body: p.email_body,
  };
}

function isDurationRowsEqual(
  a: readonly DurationPaymentLinkRow[],
  b: readonly DurationPaymentLinkRow[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]!.duration !== b[i]!.duration || a[i]!.url !== b[i]!.url) return false;
  }
  return true;
}

export function isProductFormEqual(a: ProductFormState, b: ProductFormState): boolean {
  return (
    a.key === b.key &&
    a.title === b.title &&
    a.kind === b.kind &&
    a.default_duration_minutes === b.default_duration_minutes &&
    a.default_price_ils === b.default_price_ils &&
    a.payment_link === b.payment_link &&
    isDurationRowsEqual(a.payment_links_by_duration, b.payment_links_by_duration) &&
    a.supports_recurrence === b.supports_recurrence &&
    a.uses_prepaid_credits === b.uses_prepaid_credits &&
    a.default_payment_terms === b.default_payment_terms &&
    a.default_reminder_before === b.default_reminder_before &&
    a.default_reminder_after === b.default_reminder_after &&
    a.track_missing_next_event === b.track_missing_next_event &&
    a.summary === b.summary &&
    a.videos === b.videos &&
    a.pdf === b.pdf &&
    a.email_subject === b.email_subject &&
    a.email_body === b.email_body
  );
}

export interface SettingsProductsSectionProps {
  products: readonly ProductConfig[];
  selectedProdKey: string;
  creatingNewProd: boolean;
  productForm: ProductFormState;
  isProductDirty: boolean;
  canDeleteProduct: boolean;
  savingProduct: boolean;
  deletingProduct: boolean;
  durationLinksError: string | null;
  productUsageCounts: Record<string, number>;
  businessName: string;
  senderName: string;
  activeSubTab: ProductSubTab;
  onChangeSubTab: (next: ProductSubTab) => void;
  onSelectProduct: (key: string) => void;
  onNewProduct: () => void;
  onUpdateForm: (updater: (prev: ProductFormState) => ProductFormState) => void;
  onAddDurationLinkRow: (presetDuration?: string) => void;
  onUpdateDurationLinkRow: (rowId: string, field: "duration" | "url", value: string) => void;
  onRemoveDurationLinkRow: (rowId: string) => void;
  onResetProduct: () => void;
  onDeleteProduct: () => void;
  onSubmitProduct: (e: FormEvent<HTMLFormElement>) => void;
  productTitleRef: React.RefObject<HTMLInputElement | null>;
}

export function SettingsProductsSection({
  products,
  selectedProdKey,
  creatingNewProd,
  productForm,
  isProductDirty,
  canDeleteProduct,
  savingProduct,
  deletingProduct,
  durationLinksError,
  productUsageCounts,
  businessName,
  senderName,
  activeSubTab,
  onChangeSubTab,
  onSelectProduct,
  onNewProduct,
  onUpdateForm,
  onAddDurationLinkRow,
  onUpdateDurationLinkRow,
  onRemoveDurationLinkRow,
  onResetProduct,
  onDeleteProduct,
  onSubmitProduct,
  productTitleRef,
}: SettingsProductsSectionProps) {
  const baseId = useId();
  const durationLinksHintId = useId();
  const durationLinksErrorId = useId();
  const productBodyTextareaRef = useRef<HTMLTextAreaElement>(null);
  const subTabRefs = useRef<Record<ProductSubTab, HTMLButtonElement | null>>({
    details: null,
    media: null,
    email: null,
  });
  const [kindFilter, setKindFilter] = useState<"all" | "performance" | "lesson">("all");

  const hasLessons = products.some((p) => p.kind === "lesson");
  const filteredProducts =
    kindFilter === "all"
      ? products
      : products.filter((p) => (p.kind ?? "performance") === kindFilter);

  const handleSubTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, currentIdx: number) => {
    let nextIdx: number | null = null;
    if (e.key === "ArrowLeft") nextIdx = (currentIdx + 1) % PRODUCT_SUB_TABS.length;
    else if (e.key === "ArrowRight")
      nextIdx = (currentIdx - 1 + PRODUCT_SUB_TABS.length) % PRODUCT_SUB_TABS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = PRODUCT_SUB_TABS.length - 1;

    if (nextIdx !== null) {
      e.preventDefault();
      const target = PRODUCT_SUB_TABS[nextIdx];
      if (target) {
        onChangeSubTab(target.id);
        queueMicrotask(() => subTabRefs.current[target.id]?.focus());
      }
    }
  };

  const insertProductEmailToken = (token: string) => {
    const next = insertTokenAtSelection(
      productBodyTextareaRef.current,
      productForm.email_body,
      token,
    );
    onUpdateForm((prev) => ({ ...prev, email_body: next }));
  };

  const prodVideoLines = productForm.videos
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((v) => `סרטון: ${v}`);
  if (productForm.pdf.trim()) {
    prodVideoLines.push(`קובץ PDF: ${productForm.pdf.trim()}`);
  }
  const productSampleVars: Record<string, string> = {
    first_name: "דנה",
    full_name: "דנה כהן",
    product_title: productForm.title.trim() || "שם המופע או השיעור",
    summary: productForm.summary.trim() || "תקציר המופע או השיעור יופיע כאן",
    links:
      prodVideoLines.length > 0
        ? prodVideoLines.join("\n")
        : "סרטון: https://youtube.com/watch?v=demo",
    business_name: businessName.trim() || "שם העסק שלך",
    sender_name: senderName.trim() || "שם השולח",
  };
  const productEmailPreviewSubject = renderSampleTemplate(
    productForm.email_subject || `${productSampleVars.product_title} – פרטים והצעה`,
    productSampleVars,
  );
  const productEmailPreviewBody = renderSampleTemplate(productForm.email_body, productSampleVars);

  const selectedUsageCount = !creatingNewProd && selectedProdKey
    ? (productUsageCounts[selectedProdKey] ?? 0)
    : 0;

  const primaryVars = LEAD_TEMPLATE_VARIABLES.slice(0, 4);
  const extraVars = LEAD_TEMPLATE_VARIABLES.slice(4);

  return (
    <div className="settings-section-stack">
      <div className="settings-section-header">
        <div>
          <h2 id={`${baseId}-heading`}>מופעים ושיעורים</h2>
          <p className="settings-section-sub">
            ניהול הופעות, סדנאות ושיעורי פיתוח קול — תמחור, קישורי תשלום Sumit, מדיה ומייל הצעה.
          </p>
        </div>
        <button
          type="button"
          id="newProdBtn"
          className="primary compact-btn"
          onClick={onNewProduct}
        >
          <span className="icon-slot">
            <Icon name="plus" size={15} />
          </span>
          <span>מופע / שיעור חדש</span>
        </button>
      </div>

      <div className="settings-products-layout">
        {/* Catalog List Rail */}
        <aside className="settings-products-rail" aria-label="רשימת מופעים ושיעורים">
          {hasLessons && (
            <div className="settings-rail-filters" role="group" aria-label="סינון לפי סוג שירות">
              <button
                type="button"
                className={kindFilter === "all" ? "rail-filter-btn active" : "rail-filter-btn"}
                aria-pressed={kindFilter === "all"}
                onClick={() => setKindFilter("all")}
              >
                הכול ({products.length})
              </button>
              <button
                type="button"
                className={
                  kindFilter === "performance" ? "rail-filter-btn active" : "rail-filter-btn"
                }
                aria-pressed={kindFilter === "performance"}
                onClick={() => setKindFilter("performance")}
              >
                הופעות
              </button>
              <button
                type="button"
                className={kindFilter === "lesson" ? "rail-filter-btn active" : "rail-filter-btn"}
                aria-pressed={kindFilter === "lesson"}
                onClick={() => setKindFilter("lesson")}
              >
                שיעורים
              </button>
            </div>
          )}

          <ul className="settings-products-list">
            {creatingNewProd && (
              <li>
                <div className="settings-product-item active creating">
                  <div className="settings-product-item-top">
                    <span className="settings-product-item-title">
                      {productForm.title.trim() || "מופע / שיעור חדש"}
                    </span>
                    <span className="settings-kind-badge new">חדש</span>
                  </div>
                  <span className="settings-product-item-meta">טרם נשמר</span>
                </div>
              </li>
            )}

            {filteredProducts.map((p) => {
              const isSelected = !creatingNewProd && p.key === selectedProdKey;
              const isLesson = p.kind === "lesson";
              const metaParts: string[] = [];
              if (p.default_price_ils != null) metaParts.push(`₪${p.default_price_ils}`);
              if (p.default_duration_minutes != null)
                metaParts.push(`${p.default_duration_minutes} דק׳`);
              if (productSupportsRecurrence(p, p.key)) metaParts.push("שבועי");
              const defTerms = productDefaultPaymentTerms(p);
              if (defTerms !== "same_day") metaParts.push(PAYMENT_TERMS_LABELS[defTerms]);
              const count = productUsageCounts[p.key] ?? 0;
              if (count > 0) metaParts.push(`${count} לקוחות`);

              return (
                <li key={p.key}>
                  <button
                    type="button"
                    aria-current={isSelected ? "true" : undefined}
                    className={
                      isSelected ? "settings-product-item active" : "settings-product-item"
                    }
                    onClick={() => onSelectProduct(p.key)}
                  >
                    <div className="settings-product-item-top">
                      <span className="settings-product-item-title">{p.title}</span>
                      <span
                        className={isLesson ? "settings-kind-badge lesson" : "settings-kind-badge"}
                      >
                        {isLesson ? "שיעור" : "הופעה"}
                      </span>
                    </div>
                    <span className="settings-product-item-meta tabular-nums">
                      {metaParts.length > 0 ? metaParts.join(" · ") : "ללא מחיר/משך ברירת מחדל"}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </aside>

        {/* Main Item Editor */}
        <form
          id="productForm"
          className="settings-product-editor"
          aria-labelledby={`${baseId}-item-heading`}
          noValidate
          onSubmit={onSubmitProduct}
        >
          <div className="settings-card settings-product-card">
            <div className="settings-product-card-head">
              <div className="settings-product-title-row">
                <h3 id={`${baseId}-item-heading`}>
                  {creatingNewProd
                    ? productForm.title.trim() || "מופע / שיעור חדש"
                    : productForm.title.trim() || "עריכת שירות"}
                </h3>
                <span
                  className={
                    productForm.kind === "lesson"
                      ? "settings-kind-badge lesson"
                      : "settings-kind-badge"
                  }
                >
                  {productForm.kind === "lesson" ? "שיעור פיתוח קול" : "הופעה / סדנה"}
                </span>
                {selectedUsageCount > 0 && (
                  <span className="settings-usage-pill tabular-nums">
                    משויך ל-{selectedUsageCount} לקוחות
                  </span>
                )}
              </div>

              <div
                className="settings-sub-tablist"
                role="tablist"
                aria-label="אזורי עריכת מופע או שיעור"
              >
                {PRODUCT_SUB_TABS.map((tab, idx) => {
                  const selected = activeSubTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      ref={(el) => {
                        subTabRefs.current[tab.id] = el;
                      }}
                      id={`${baseId}-subtab-${tab.id}`}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      tabIndex={selected ? 0 : -1}
                      className={selected ? "settings-sub-tab active" : "settings-sub-tab"}
                      onClick={() => onChangeSubTab(tab.id)}
                      onKeyDown={(e) => handleSubTabKeyDown(e, idx)}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Sub-Tab 1: Details & Payment */}
            {activeSubTab === "details" && (
              <div
                className="settings-subpanel"
                role="tabpanel"
                aria-labelledby={`${baseId}-subtab-details`}
              >
                <div className="grid">
                  <label className="wide">
                    <span>שם המופע / הסדנה / השיעור לתצוגה</span>
                    <input
                      ref={productTitleRef}
                      name="title"
                      required
                      placeholder="למשל: שיעור פיתוח קול 45 דק׳ / סדנת קצב"
                      value={productForm.title}
                      onChange={(e) =>
                        onUpdateForm((prev) => ({ ...prev, title: e.target.value }))
                      }
                    />
                  </label>

                  <div className="wide settings-product-meta-grid">
                    <label>
                      <span>סוג השירות</span>
                      <select
                        name="kind"
                        value={productForm.kind}
                        onChange={(e) =>
                          onUpdateForm((prev) => ({
                            ...prev,
                            kind: e.target.value === "lesson" ? "lesson" : "performance",
                          }))
                        }
                      >
                        <option value="performance">הופעה / סדנה</option>
                        <option value="lesson">שיעור פיתוח קול</option>
                      </select>
                    </label>

                    <label>
                      <span>מחיר ברירת מחדל (₪)</span>
                      <input
                        name="default_price_ils"
                        type="number"
                        min={0}
                        step="1"
                        dir="ltr"
                        inputMode="numeric"
                        placeholder="אופציונלי"
                        value={productForm.default_price_ils}
                        onChange={(e) =>
                          onUpdateForm((prev) => ({
                            ...prev,
                            default_price_ils: e.target.value,
                          }))
                        }
                      />
                    </label>

                    <label>
                      <span>משך ברירת מחדל (דקות)</span>
                      <input
                        name="default_duration_minutes"
                        type="number"
                        min={15}
                        max={720}
                        step="5"
                        dir="ltr"
                        inputMode="numeric"
                        placeholder={productForm.kind === "lesson" ? "45" : "60"}
                        value={productForm.default_duration_minutes}
                        onChange={(e) =>
                          onUpdateForm((prev) => ({
                            ...prev,
                            default_duration_minutes: e.target.value,
                          }))
                        }
                      />
                    </label>
                  </div>

                  <fieldset className="wide duration-links-fieldset">
                    <legend>התנהגות וברירות מחדל</legend>
                    <p className="field-hint duration-links-hint">
                      הגדרות אלה קובעות איך טופס קביעת האירוע והתראות התשלום יתנהגו כשבוחרים שירות זה (למשל גני ילדים עם חזרה שבועית ותשלום בסוף חודש).
                    </p>

                    <div className="settings-product-grid-2">
                      <label htmlFor={`${baseId}-default-payment-terms`}>
                        <span>תנאי תשלום ברירת מחדל</span>
                        <select
                          id={`${baseId}-default-payment-terms`}
                          name="default_payment_terms"
                          value={productForm.default_payment_terms}
                          onChange={(e) =>
                            onUpdateForm((prev) => ({
                              ...prev,
                              default_payment_terms: e.target.value as PaymentTerms,
                            }))
                          }
                        >
                          {PAYMENT_TERMS.map((term) => (
                            <option key={term} value={term}>
                              {PAYMENT_TERMS_LABELS[term]}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <div className="perf-create-options" style={{ marginTop: 10 }}>
                      <label className="perf-optin-check">
                        <input
                          type="checkbox"
                          name="supports_recurrence"
                          checked={productForm.supports_recurrence}
                          onChange={(e) =>
                            onUpdateForm((prev) => ({
                              ...prev,
                              supports_recurrence: e.target.checked,
                            }))
                          }
                        />
                        <span>אפשר חזרה שבועית (סדרה קבועה)</span>
                      </label>

                      <label className="perf-optin-check">
                        <input
                          type="checkbox"
                          name="track_missing_next_event"
                          checked={productForm.track_missing_next_event}
                          onChange={(e) =>
                            onUpdateForm((prev) => ({
                              ...prev,
                              track_missing_next_event: e.target.checked,
                            }))
                          }
                        />
                        <span>התראה בלוח הלקוחות כשאין מפגש הבא מתוכנן</span>
                      </label>

                      <label className="perf-optin-check">
                        <input
                          type="checkbox"
                          name="uses_prepaid_credits"
                          checked={productForm.uses_prepaid_credits}
                          onChange={(e) =>
                            onUpdateForm((prev) => ({
                              ...prev,
                              uses_prepaid_credits: e.target.checked,
                            }))
                          }
                        />
                        <span>תשלום בכרטיסייה מראש (קיזוז יתרת שיעורים)</span>
                      </label>

                      <label className="perf-optin-check">
                        <input
                          type="checkbox"
                          name="default_reminder_before"
                          checked={productForm.default_reminder_before}
                          onChange={(e) =>
                            onUpdateForm((prev) => ({
                              ...prev,
                              default_reminder_before: e.target.checked,
                            }))
                          }
                        />
                        <span>תזכורת תשלום לפני המפגש (ברירת מחדל)</span>
                      </label>

                      <label className="perf-optin-check">
                        <input
                          type="checkbox"
                          name="default_reminder_after"
                          checked={productForm.default_reminder_after}
                          onChange={(e) =>
                            onUpdateForm((prev) => ({
                              ...prev,
                              default_reminder_after: e.target.checked,
                            }))
                          }
                        />
                        <span>תזכורת תשלום אחרי מועד התשלום (ברירת מחדל)</span>
                      </label>
                    </div>
                  </fieldset>

                  <label className="wide">
                    <span>
                      {productForm.kind === "lesson"
                        ? "קישור תשלום Sumit ברירת מחדל (יישלח אם אין קישור ייעודי למשך השיעור)"
                        : "קישור תשלום Sumit (יישלח בהודעת וואטסאפ ללקוח/תלמיד)"}
                    </span>
                    <input
                      name="payment_link"
                      type="url"
                      dir="ltr"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder="https://app.sumit.co.il/..."
                      value={productForm.payment_link}
                      onChange={(e) =>
                        onUpdateForm((prev) => ({
                          ...prev,
                          payment_link: e.target.value,
                        }))
                      }
                    />
                  </label>

                  <fieldset
                    className="wide duration-links-fieldset"
                    aria-describedby={
                      durationLinksError
                        ? `${durationLinksHintId} ${durationLinksErrorId}`
                        : durationLinksHintId
                    }
                  >
                    <legend>קישורי תשלום לפי משך (אופציונלי)</legend>
                    <p id={durationLinksHintId} className="field-hint duration-links-hint">
                      כאשר משך השיעור או האירוע תואם לאחת השורות (למשל 45 או 60 דקות), הקישור שלה יישלח אוטומטית במקום קישור ברירת המחדל.
                    </p>

                    {productForm.payment_links_by_duration.length > 0 && (
                      <div className="duration-links-list">
                        {productForm.payment_links_by_duration.map((row) => (
                          <div key={row.id} className="duration-link-row">
                            <div className="duration-link-dur-field">
                              <label htmlFor={`${row.id}-dur`}>משך (דק׳)</label>
                              <input
                                id={`${row.id}-dur`}
                                name={`payment_link_duration_${row.id}`}
                                type="number"
                                min={PAYMENT_LINK_DURATION_MIN}
                                max={PAYMENT_LINK_DURATION_MAX}
                                step="5"
                                dir="ltr"
                                inputMode="numeric"
                                placeholder="45"
                                value={row.duration}
                                onChange={(e) =>
                                  onUpdateDurationLinkRow(row.id, "duration", e.target.value)
                                }
                              />
                            </div>
                            <div className="duration-link-url-field">
                              <label htmlFor={`${row.id}-url`}>קישור תשלום Sumit</label>
                              <input
                                id={`${row.id}-url`}
                                name={`payment_link_url_${row.id}`}
                                type="url"
                                dir="ltr"
                                autoCorrect="off"
                                autoCapitalize="none"
                                spellCheck={false}
                                placeholder="https://app.sumit.co.il/..."
                                value={row.url}
                                onChange={(e) =>
                                  onUpdateDurationLinkRow(row.id, "url", e.target.value)
                                }
                              />
                            </div>
                            <button
                              type="button"
                              className="ghost danger duration-link-remove-btn"
                              aria-label={
                                row.duration.trim()
                                  ? `הסר קישור למשך ${row.duration.trim()} דקות`
                                  : "הסר שורת קישור תשלום"
                              }
                              onClick={() => onRemoveDurationLinkRow(row.id)}
                            >
                              <Icon name="trash" size={15} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {durationLinksError && (
                      <p id={durationLinksErrorId} className="field-error" role="alert">
                        {durationLinksError}
                      </p>
                    )}

                    <div className="duration-links-actions">
                      {productForm.kind === "lesson" &&
                        !productForm.payment_links_by_duration.some(
                          (r) => r.duration.trim() === "45",
                        ) && (
                          <button
                            type="button"
                            className="ghost small"
                            onClick={() => onAddDurationLinkRow("45")}
                          >
                            <span className="icon-slot">
                              <Icon name="plus" size={14} />
                            </span>
                            <span>הוסף 45 דק׳</span>
                          </button>
                        )}
                      {productForm.kind === "lesson" &&
                        !productForm.payment_links_by_duration.some(
                          (r) => r.duration.trim() === "60",
                        ) && (
                          <button
                            type="button"
                            className="ghost small"
                            onClick={() => onAddDurationLinkRow("60")}
                          >
                            <span className="icon-slot">
                              <Icon name="plus" size={14} />
                            </span>
                            <span>הוסף 60 דק׳</span>
                          </button>
                        )}
                      <button
                        type="button"
                        className="ghost small"
                        onClick={() => onAddDurationLinkRow("")}
                      >
                        <span className="icon-slot">
                          <Icon name="plus" size={14} />
                        </span>
                        <span>
                          {productForm.kind === "lesson" ? "הוסף משך אחר" : "הוסף קישור לפי משך"}
                        </span>
                      </button>
                    </div>
                  </fieldset>

                  <details className="wide form-extra-details">
                    <summary>הגדרה מתקדמת (מזהה במערכת)</summary>
                    <div className="grid form-extra-grid">
                      <label className="wide">
                        <span>
                          מזהה באנגלית (אופציונלי – ייווצר אוטומטית אם יישאר ריק, למשל{" "}
                          <bdi dir="ltr">
                            <code>workshop_kids</code>
                          </bdi>
                          )
                        </span>
                        <input
                          name="key"
                          dir="ltr"
                          autoCorrect="off"
                          autoCapitalize="none"
                          spellCheck={false}
                          pattern="[a-z0-9][a-z0-9_-]{0,63}"
                          readOnly={!creatingNewProd}
                          placeholder="ייווצר אוטומטית"
                          value={productForm.key}
                          onChange={(e) =>
                            onUpdateForm((prev) => ({ ...prev, key: e.target.value }))
                          }
                        />
                      </label>
                    </div>
                  </details>
                </div>
              </div>
            )}

            {/* Sub-Tab 2: Summary & Media */}
            {activeSubTab === "media" && (
              <div
                className="settings-subpanel"
                role="tabpanel"
                aria-labelledby={`${baseId}-subtab-media`}
              >
                <div className="grid">
                  <label className="wide">
                    <span>תקציר קצר</span>
                    <textarea
                      name="summary"
                      rows={3}
                      className="template-textarea"
                      placeholder="משפט או שניים שמתארים את המופע, הסדנה או השיעור (משולב אוטומטית בתבניות ההודעה)."
                      value={productForm.summary}
                      onChange={(e) =>
                        onUpdateForm((prev) => ({ ...prev, summary: e.target.value }))
                      }
                    />
                  </label>

                  <label className="wide">
                    <span>קישורי סרטונים (YouTube / Drive – קישור אחד בכל שורה)</span>
                    <textarea
                      name="videos"
                      dir="ltr"
                      rows={4}
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder="https://youtube.com/..."
                      value={productForm.videos}
                      onChange={(e) =>
                        onUpdateForm((prev) => ({ ...prev, videos: e.target.value }))
                      }
                    />
                  </label>

                  <label className="wide">
                    <span>קישור לקובץ PDF</span>
                    <input
                      name="pdf"
                      type="url"
                      dir="ltr"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder="https://drive.google.com/..."
                      value={productForm.pdf}
                      onChange={(e) =>
                        onUpdateForm((prev) => ({ ...prev, pdf: e.target.value }))
                      }
                    />
                  </label>
                </div>
              </div>
            )}

            {/* Sub-Tab 3: Offer Email Studio (Side-by-Side) */}
            {activeSubTab === "email" && (
              <div
                className="settings-subpanel settings-subpanel-studio"
                role="tabpanel"
                aria-labelledby={`${baseId}-subtab-email`}
              >
                <div className="settings-studio-card embedded">
                  <div className="settings-studio-editor">
                    <label className="field-group">
                      <span>נושא מייל הצעה</span>
                      <input
                        name="email_subject"
                        required
                        placeholder="למשל: מופע שירה בציבור – פרטים והצעה"
                        value={productForm.email_subject}
                        onChange={(e) =>
                          onUpdateForm((prev) => ({ ...prev, email_subject: e.target.value }))
                        }
                      />
                    </label>

                    <div className="field-group settings-studio-body-group">
                      <label htmlFor={`${baseId}-email-body`}>
                        <span>תוכן מייל הצעה</span>
                      </label>
                      <div
                        className="field-var-bar"
                        role="group"
                        aria-label="הוספת שדות למייל הצעה"
                      >
                        <span className="field-var-label">הוסף שדה:</span>
                        {primaryVars.map((v) => (
                          <button
                            key={v.token}
                            type="button"
                            className="chip-btn var-chip"
                            title={`הוסף ${v.token}`}
                            onClick={() => insertProductEmailToken(v.token)}
                          >
                            + {v.label}
                          </button>
                        ))}
                        {extraVars.length > 0 && (
                          <details className="var-more-details">
                            <summary className="chip-btn var-chip">עוד…</summary>
                            <div className="var-more-list">
                              {extraVars.map((v) => (
                                <button
                                  key={v.token}
                                  type="button"
                                  className="chip-btn var-chip"
                                  title={`הוסף ${v.token}`}
                                  onClick={() => insertProductEmailToken(v.token)}
                                >
                                  + {v.label}
                                </button>
                              ))}
                            </div>
                          </details>
                        )}
                      </div>
                      <textarea
                        ref={productBodyTextareaRef}
                        id={`${baseId}-email-body`}
                        name="email_body"
                        aria-label="תוכן מייל הצעה"
                        dir="rtl"
                        rows={8}
                        required
                        className="template-textarea studio-textarea"
                        value={productForm.email_body}
                        onChange={(e) =>
                          onUpdateForm((prev) => ({ ...prev, email_body: e.target.value }))
                        }
                      />
                    </div>
                  </div>

                  <aside
                    className="settings-studio-preview"
                    aria-label="תצוגה מקדימה למייל הצעה"
                  >
                    <div className="settings-preview-top">
                      <span className="settings-preview-title">תצוגה מקדימה למייל הצעה</span>
                      <span className="settings-preview-badge">דנה כהן</span>
                    </div>
                    <div className="settings-preview-card mail">
                      {productEmailPreviewSubject && (
                        <div className="settings-preview-subject">
                          <strong>נושא:</strong> {productEmailPreviewSubject}
                        </div>
                      )}
                      <div className="settings-preview-body">{productEmailPreviewBody}</div>
                    </div>
                  </aside>
                </div>
              </div>
            )}
          </div>

          {/* Save & Delete Bar */}
          <div className="settings-save-bar">
            <button
              type="button"
              id="delProdBtn"
              className="danger-subtle"
              disabled={!canDeleteProduct || deletingProduct || savingProduct}
              onClick={onDeleteProduct}
            >
              <Icon name="trash" size={14} />
              <span>{deletingProduct ? "מוחק…" : "מחק מופע / שיעור"}</span>
            </button>

            <div className="settings-save-actions">
              {isProductDirty && (
                <button
                  type="button"
                  className="ghost"
                  disabled={savingProduct}
                  onClick={onResetProduct}
                >
                  בטל שינויים
                </button>
              )}
              <button
                type="submit"
                className="primary"
                disabled={savingProduct || (!isProductDirty && !creatingNewProd)}
              >
                {savingProduct
                  ? "שומר…"
                  : creatingNewProd
                    ? "צור מופע / שיעור"
                    : "שמור מופע / שיעור"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
