import { useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { BusinessSettings, ProductConfig } from "../../shared/types.js";
import { Icon } from "./Icon.js";
import {
  insertTokenAtSelection,
  LEAD_TEMPLATE_VARIABLES,
  PAYMENT_TEMPLATE_VARIABLES,
  renderSampleTemplate,
  type TemplateVariable,
} from "./settingsTemplates.js";

export type TemplateStudioId =
  | "whatsapp_offer"
  | "followup_email"
  | "payment_link"
  | "payment_before"
  | "payment_after";

interface TemplateDescriptor {
  id: TemplateStudioId;
  shortLabel: string;
  title: string;
  description: string;
  channel: "whatsapp" | "email";
  sampleContext: string;
  variables: ReadonlyArray<TemplateVariable>;
}

const TEMPLATE_ITEMS: ReadonlyArray<TemplateDescriptor> = [
  {
    id: "whatsapp_offer",
    shortLabel: "הצעה בוואטסאפ",
    title: "תבנית הודעת וואטסאפ",
    description: "הודעת הפתיחה שנפתחת בעת שליחת וואטסאפ ללקוח מתעניין.",
    channel: "whatsapp",
    sampleContext: "דנה כהן · מופע לדוגמה",
    variables: LEAD_TEMPLATE_VARIABLES,
  },
  {
    id: "followup_email",
    shortLabel: "מייל מעקב",
    title: "מייל מעקב אוטומטי",
    description: "נשלח אוטומטית אחרי מספר הימים שהוגדר לאחר שליחת מייל הצעה.",
    channel: "email",
    sampleContext: "דנה כהן · מעקב אוטומטי",
    variables: LEAD_TEMPLATE_VARIABLES,
  },
  {
    id: "payment_link",
    shortLabel: "קישור תשלום",
    title: "תבנית וואטסאפ לשליחת קישור תשלום",
    description: "נפתחת בעת שליחת קישור תשלום Sumit לאחר קביעת שיעור או הופעה.",
    channel: "whatsapp",
    sampleContext: "דנה כהן · שיעור פיתוח קול",
    variables: PAYMENT_TEMPLATE_VARIABLES,
  },
  {
    id: "payment_before",
    shortLabel: "תזכורת יום לפני",
    title: "תבנית תזכורת תשלום – יום לפני",
    description: "הודעת תזכורת ידידותית יום לפני שיעור או הופעה שטרם שולמו.",
    channel: "whatsapp",
    sampleContext: "דנה כהן · מחר ב-17:00",
    variables: PAYMENT_TEMPLATE_VARIABLES,
  },
  {
    id: "payment_after",
    shortLabel: "תזכורת יום אחרי",
    title: "תבנית תזכורת תשלום – יום אחרי",
    description: "תזכורת עדינה להסדרת תשלום יום אחרי שיעור או הופעה.",
    channel: "whatsapp",
    sampleContext: "דנה כהן · יום אחרי",
    variables: PAYMENT_TEMPLATE_VARIABLES,
  },
];

export interface SettingsTemplatesSectionProps {
  general: BusinessSettings;
  baseline: BusinessSettings;
  products: readonly ProductConfig[];
  saving: boolean;
  isDirty: boolean;
  onChange: (updater: (prev: BusinessSettings) => BusinessSettings) => void;
  onReset: () => void;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
}

export function SettingsTemplatesSection({
  general,
  baseline,
  products,
  saving,
  isDirty,
  onChange,
  onReset,
  onSubmit,
}: SettingsTemplatesSectionProps) {
  const baseId = useId();
  const [selectedId, setSelectedId] = useState<TemplateStudioId>("whatsapp_offer");
  const tabRefs = useRef<Record<TemplateStudioId, HTMLButtonElement | null>>({
    whatsapp_offer: null,
    followup_email: null,
    payment_link: null,
    payment_before: null,
    payment_after: null,
  });

  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const subjectRef = useRef<HTMLInputElement>(null);

  const active = TEMPLATE_ITEMS.find((t) => t.id === selectedId) ?? TEMPLATE_ITEMS[0]!;

  const isTemplateModified = (id: TemplateStudioId): boolean => {
    switch (id) {
      case "whatsapp_offer":
        return general.whatsapp_template !== baseline.whatsapp_template;
      case "followup_email":
        return (
          general.followup_subject !== baseline.followup_subject ||
          general.followup_body !== baseline.followup_body
        );
      case "payment_link":
        return (
          (general.payment_link_whatsapp_template ?? "") !==
          (baseline.payment_link_whatsapp_template ?? "")
        );
      case "payment_before":
        return (
          (general.payment_reminder_before_template ?? "") !==
          (baseline.payment_reminder_before_template ?? "")
        );
      case "payment_after":
        return (
          (general.payment_reminder_after_template ?? "") !==
          (baseline.payment_reminder_after_template ?? "")
        );
    }
  };

  const selectTemplate = (nextId: TemplateStudioId, focusTab = false) => {
    setSelectedId(nextId);
    queueMicrotask(() => {
      const btn = tabRefs.current[nextId];
      btn?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      if (focusTab) btn?.focus();
    });
  };

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, currentIdx: number) => {
    let nextIdx: number | null = null;
    if (e.key === "ArrowLeft") nextIdx = (currentIdx + 1) % TEMPLATE_ITEMS.length;
    else if (e.key === "ArrowRight")
      nextIdx = (currentIdx - 1 + TEMPLATE_ITEMS.length) % TEMPLATE_ITEMS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = TEMPLATE_ITEMS.length - 1;

    if (nextIdx !== null) {
      e.preventDefault();
      const target = TEMPLATE_ITEMS[nextIdx];
      if (target) selectTemplate(target.id, true);
    }
  };

  const sampleProduct = products.find((p) => p.key !== "general") ?? products[0] ?? null;
  const sampleLesson = products.find((p) => p.kind === "lesson") ?? sampleProduct;

  const sampleLinksList = (sampleProduct?.videos ?? [])
    .filter(Boolean)
    .map((v) => `סרטון: ${v}`);
  if (sampleProduct?.pdf) {
    sampleLinksList.push(`קובץ PDF: ${sampleProduct.pdf}`);
  }

  const leadSampleVars: Record<string, string> = {
    first_name: "דנה",
    full_name: "דנה כהן",
    product_title: sampleProduct?.title || "מופע שירה בציבור",
    summary: sampleProduct?.summary || "ערב שירה משותפת בליווי חי ואווירה חמה.",
    links:
      sampleLinksList.length > 0
        ? sampleLinksList.join("\n")
        : "סרטון: https://youtube.com/watch?v=demo",
    business_name: general.business_name.trim() || "שם העסק שלך",
    sender_name: general.sender_name.trim() || "שם השולח",
  };

  const samplePrice = sampleLesson?.default_price_ils ?? 180;
  const samplePaymentUrl =
    sampleLesson?.payment_link?.trim() || "https://app.sumit.co.il/pay/example";
  const paymentSampleVars: Record<string, string> = {
    first_name: "דנה",
    event_title: sampleLesson?.title || "שיעור פיתוח קול",
    event_date: "12/05/2026",
    event_time_part: " בשעה 17:00",
    price_part: `סכום לתשלום: ₪${samplePrice}\n`,
    price_part_short: ` (₪${samplePrice})`,
    payment_link_part: `לתשלום מהיר: ${samplePaymentUrl}\n`,
  };

  const currentBodyValue = (): string => {
    switch (selectedId) {
      case "whatsapp_offer":
        return general.whatsapp_template;
      case "followup_email":
        return general.followup_body;
      case "payment_link":
        return general.payment_link_whatsapp_template ?? "";
      case "payment_before":
        return general.payment_reminder_before_template ?? "";
      case "payment_after":
        return general.payment_reminder_after_template ?? "";
    }
  };

  const updateBodyValue = (nextValue: string) => {
    onChange((prev) => {
      switch (selectedId) {
        case "whatsapp_offer":
          return { ...prev, whatsapp_template: nextValue };
        case "followup_email":
          return { ...prev, followup_body: nextValue };
        case "payment_link":
          return { ...prev, payment_link_whatsapp_template: nextValue };
        case "payment_before":
          return { ...prev, payment_reminder_before_template: nextValue };
        case "payment_after":
          return { ...prev, payment_reminder_after_template: nextValue };
      }
    });
  };

  const insertBodyToken = (token: string) => {
    const next = insertTokenAtSelection(bodyRef.current, currentBodyValue(), token);
    updateBodyValue(next);
  };

  const insertSubjectToken = (token: string) => {
    const next = insertTokenAtSelection(subjectRef.current, general.followup_subject, token);
    onChange((prev) => ({ ...prev, followup_subject: next }));
  };

  const renderVarChips = (
    variables: ReadonlyArray<TemplateVariable>,
    ariaLabel: string,
    onInsert: (token: string) => void,
    maxPrimary = 4,
  ) => {
    const primaryVars = variables.slice(0, maxPrimary);
    const extraVars = variables.slice(maxPrimary);
    return (
      <div className="field-var-bar" role="group" aria-label={ariaLabel}>
        <span className="field-var-label">הוסף שדה:</span>
        {primaryVars.map((v) => (
          <button
            key={v.token}
            type="button"
            className="chip-btn var-chip"
            title={`הוסף ${v.token}`}
            onClick={() => onInsert(v.token)}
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
                  onClick={() => onInsert(v.token)}
                >
                  + {v.label}
                </button>
              ))}
            </div>
          </details>
        )}
      </div>
    );
  };

  const sampleVars =
    selectedId === "whatsapp_offer" || selectedId === "followup_email"
      ? leadSampleVars
      : paymentSampleVars;
  const previewBody = renderSampleTemplate(currentBodyValue(), sampleVars);
  const previewSubject =
    selectedId === "followup_email"
      ? renderSampleTemplate(general.followup_subject, leadSampleVars)
      : "";

  const textareaAriaLabel =
    selectedId === "whatsapp_offer"
      ? "תבנית הודעת וואטסאפ"
      : selectedId === "followup_email"
        ? "תוכן מייל מעקב"
        : active.title;

  const previewAriaLabel =
    selectedId === "whatsapp_offer"
      ? "תצוגה מקדימה להודעת וואטסאפ"
      : selectedId === "followup_email"
        ? "תצוגה מקדימה למייל מעקב"
        : `תצוגה מקדימה: ${active.title}`;

  const varGroupAriaLabel =
    selectedId === "whatsapp_offer"
      ? "הוספת שדות לתבנית וואטסאפ"
      : selectedId === "followup_email"
        ? "הוספת שדות לתוכן מייל מעקב"
        : `הוספת שדות ל${active.shortLabel}`;

  const bodyFieldId = `${baseId}-body-${selectedId}`;
  const subjectFieldId = `${baseId}-subject`;

  return (
    <form
      id="templatesForm"
      className="settings-section-stack"
      aria-labelledby={`${baseId}-heading`}
      onSubmit={onSubmit}
    >
      <div className="settings-section-header">
        <div>
          <h2 id={`${baseId}-heading`}>תבניות הודעות</h2>
          <p className="settings-section-sub">
            ערכי תבנית אחת בכל פעם עם תצוגה מקדימה חיה לצד התיבה — בלי לגלול בין תיבות ארוכות.
          </p>
        </div>
      </div>

      {/* Single-row scrollable template selector tablist */}
      <div
        className="settings-pill-tablist"
        role="tablist"
        aria-label="בחירת תבנית הודעה לעריכה"
      >
        {TEMPLATE_ITEMS.map((item, idx) => {
          const isSelected = item.id === selectedId;
          const modified = isTemplateModified(item.id);
          return (
            <button
              key={item.id}
              ref={(el) => {
                tabRefs.current[item.id] = el;
              }}
              id={`${baseId}-tpl-tab-${item.id}`}
              type="button"
              role="tab"
              aria-selected={isSelected}
              tabIndex={isSelected ? 0 : -1}
              className={isSelected ? "settings-pill-tab active" : "settings-pill-tab"}
              onClick={() => selectTemplate(item.id)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
            >
              <Icon name={item.channel === "whatsapp" ? "whatsapp" : "mail"} size={14} />
              <span>{item.shortLabel}</span>
              {modified && (
                <span
                  className="settings-dirty-dot"
                  aria-label="יש שינויים שלא נשמרו"
                  title="יש שינויים שלא נשמרו"
                />
              )}
            </button>
          );
        })}
      </div>

      {/* Side-by-side Studio Card */}
      <div
        className="settings-studio-card"
        role="tabpanel"
        aria-labelledby={`${baseId}-tpl-tab-${active.id}`}
      >
        <div className="settings-studio-editor">
          <div className="settings-studio-head">
            <div>
              <h3>{active.title}</h3>
              <p className="settings-studio-desc">{active.description}</p>
            </div>
            <span
              className={
                active.channel === "whatsapp"
                  ? "settings-channel-pill wa"
                  : "settings-channel-pill mail"
              }
            >
              <Icon name={active.channel === "whatsapp" ? "whatsapp" : "mail"} size={13} />
              <span>{active.channel === "whatsapp" ? "וואטסאפ" : "מייל"}</span>
            </span>
          </div>

          {selectedId === "followup_email" && (
            <div className="field-group">
              <label htmlFor={subjectFieldId}>
                <span>נושא מייל מעקב</span>
              </label>
              {renderVarChips(
                LEAD_TEMPLATE_VARIABLES,
                "הוספת שדות לנושא מייל מעקב",
                insertSubjectToken,
                3,
              )}
              <input
                ref={subjectRef}
                id={subjectFieldId}
                name="followup_subject"
                dir="rtl"
                required
                value={general.followup_subject}
                onChange={(e) =>
                  onChange((prev) => ({ ...prev, followup_subject: e.target.value }))
                }
              />
            </div>
          )}

          <div className="field-group settings-studio-body-group">
            <label htmlFor={bodyFieldId}>
              <span>{selectedId === "followup_email" ? "תוכן מייל מעקב" : "תוכן ההודעה"}</span>
            </label>
            {renderVarChips(
              active.variables,
              varGroupAriaLabel,
              insertBodyToken,
              active.channel === "whatsapp" ? 4 : 4,
            )}
            <textarea
              ref={bodyRef}
              id={bodyFieldId}
              name={selectedId}
              aria-label={textareaAriaLabel}
              dir="rtl"
              rows={8}
              required={selectedId === "whatsapp_offer" || selectedId === "followup_email"}
              className="template-textarea studio-textarea"
              value={currentBodyValue()}
              onChange={(e) => updateBodyValue(e.target.value)}
            />
          </div>
        </div>

        <aside className="settings-studio-preview" aria-label={previewAriaLabel}>
          <div className="settings-preview-top">
            <span className="settings-preview-title">תצוגה מקדימה חיה</span>
            <span className="settings-preview-badge">{active.sampleContext}</span>
          </div>

          <div
            className={
              active.channel === "whatsapp"
                ? "settings-preview-card wa"
                : "settings-preview-card mail"
            }
          >
            {active.channel === "email" && previewSubject && (
              <div className="settings-preview-subject">
                <strong>נושא:</strong> {previewSubject}
              </div>
            )}
            <div className="settings-preview-body">
              {previewBody.trim() ? previewBody : "ההודעה ריקה — הקלידי נוסח מימין כדי לראות תצוגה מקדימה."}
            </div>
          </div>

          <p className="settings-preview-footnote">
            השדות האוטומטיים מוחלפים כאן בפרטים לדוגמה כדי שתוכלי לבדוק ניסוח ופיסוק לפני השמירה.
          </p>
        </aside>
      </div>

      {/* Save Bar */}
      <div className="settings-save-bar">
        <span className="settings-save-status" role="status" aria-live="polite">
          {isDirty ? "יש שינויים בתבניות שטרם נשמרו" : "כל התבניות מעודכנות ושמורות"}
        </span>
        <div className="settings-save-actions">
          {isDirty && (
            <button
              type="button"
              className="ghost"
              disabled={saving}
              onClick={onReset}
            >
              בטל שינויים
            </button>
          )}
          <button type="submit" className="primary" disabled={saving || !isDirty}>
            {saving ? "שומר…" : "שמור תבניות"}
          </button>
        </div>
      </div>
    </form>
  );
}
