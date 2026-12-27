import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from "react";
import type {
  BusinessSettings,
  WhatsappApiSendResult,
  WhatsappMode,
  WhatsappTemplateSlot,
  YCloudTemplateRecord,
  YCloudTemplatesListResponse,
} from "../../shared/types.js";
import {
  DEFAULT_WHATSAPP_FRIDAY_CUTOFF,
  DEFAULT_WHATSAPP_SEND_END,
  DEFAULT_WHATSAPP_SEND_START,
  defaultMetaTemplateSamples,
  RECOMMENDED_META_TEMPLATES,
  renderMetaTemplatePreview,
  validateMetaTemplateBody,
  WHATSAPP_TEMPLATE_VARIABLES,
} from "../../shared/whatsappTemplates.js";
import { api, getErrorMessage } from "../api.js";
import { Icon } from "./Icon.js";
import { useToast } from "./Toast.js";

export interface SettingsWhatsappSectionProps {
  general: BusinessSettings;
  baseline: BusinessSettings;
  whatsappMode: WhatsappMode;
  whatsappFrom: string;
  whatsappWebhookConfigured: boolean;
  saving: boolean;
  isDirty: boolean;
  onChange: (updater: (prev: BusinessSettings) => BusinessSettings) => void;
  onReset: () => void;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  onTemplatesAssigned: () => Promise<void>;
}

const SLOTS: readonly WhatsappTemplateSlot[] = [
  "payment_link",
  "payment_reminder_before",
  "payment_reminder_after",
];

function getSlotFields(
  settings: BusinessSettings,
  slot: WhatsappTemplateSlot,
): { name: string; language: string } {
  if (slot === "payment_link") {
    return {
      name: settings.whatsapp_template_payment_link_name ?? "",
      language: settings.whatsapp_template_payment_link_lang ?? "he",
    };
  }
  if (slot === "payment_reminder_before") {
    return {
      name: settings.whatsapp_template_before_name ?? "",
      language: settings.whatsapp_template_before_lang ?? "he",
    };
  }
  return {
    name: settings.whatsapp_template_after_name ?? "",
    language: settings.whatsapp_template_after_lang ?? "he",
  };
}

function setSlotFields(
  prev: BusinessSettings,
  slot: WhatsappTemplateSlot,
  name: string,
  language: string,
): BusinessSettings {
  if (slot === "payment_link") {
    return {
      ...prev,
      whatsapp_template_payment_link_name: name,
      whatsapp_template_payment_link_lang: language,
    };
  }
  if (slot === "payment_reminder_before") {
    return {
      ...prev,
      whatsapp_template_before_name: name,
      whatsapp_template_before_lang: language,
    };
  }
  return {
    ...prev,
    whatsapp_template_after_name: name,
    whatsapp_template_after_lang: language,
  };
}

function templateStatusLabel(status: string): { label: string; tone: "ok" | "warn" | "err" } {
  const s = status.toUpperCase();
  if (s === "APPROVED") return { label: "מאושרת (Meta)", tone: "ok" };
  if (s === "PENDING" || s === "IN_APPEAL") return { label: "ממתינה לאישור Meta", tone: "warn" };
  if (s === "REJECTED") return { label: "נדחתה", tone: "err" };
  if (s === "PAUSED" || s === "DISABLED") return { label: `מושהית (${s})`, tone: "err" };
  return { label: s || "לא ידוע", tone: "warn" };
}

interface SlotEditorState {
  slot: WhatsappTemplateSlot;
  mode: "create" | "edit";
  name: string;
  language: string;
  bodyText: string;
  assignToSlot: boolean;
}

export function SettingsWhatsappSection({
  general,
  whatsappMode,
  whatsappFrom,
  whatsappWebhookConfigured,
  saving,
  isDirty,
  onChange,
  onReset,
  onSubmit,
  onTemplatesAssigned,
}: SettingsWhatsappSectionProps) {
  const baseId = useId();
  const toast = useToast();

  const [templates, setTemplates] = useState<YCloudTemplateRecord[]>([]);
  const [wabaId, setWabaId] = useState("");
  const [loadingTemplates, setLoadingTemplates] = useState(false);
  const [templatesError, setTemplatesError] = useState<string | null>(null);
  const [templatesLoadedOnce, setTemplatesLoadedOnce] = useState(false);

  const [editor, setEditor] = useState<SlotEditorState | null>(null);
  const [submittingTemplate, setSubmittingTemplate] = useState(false);

  const [runningSweep, setRunningSweep] = useState(false);
  const [testTo, setTestTo] = useState("");
  const [testSlot, setTestSlot] = useState<WhatsappTemplateSlot>("payment_reminder_before");
  const [sendingTest, setSendingTest] = useState(false);

  const webhookUrl = useMemo(() => {
    if (typeof window === "undefined") return "/api/webhooks/ycloud";
    return `${window.location.origin}/api/webhooks/ycloud`;
  }, []);

  const fetchTemplates = useCallback(
    async (silent = false) => {
      setLoadingTemplates(true);
      setTemplatesError(null);
      try {
        const res = await api<YCloudTemplatesListResponse>("GET", "/api/settings/whatsapp/templates");
        setTemplates(res.templates ?? []);
        setWabaId(res.waba_id ?? "");
        setTemplatesLoadedOnce(true);
        if (!silent) {
          toast(`נטענו ${res.templates.length} תבניות מ-YCloud`, "success");
        }
      } catch (err) {
        const msg = getErrorMessage(err);
        setTemplatesError(msg);
        if (!silent) toast(msg, "error");
      } finally {
        setLoadingTemplates(false);
      }
    },
    [toast],
  );

  useEffect(() => {
    void fetchTemplates(true);
  }, [fetchTemplates]);

  const handleCopyWebhook = async () => {
    try {
      await navigator.clipboard.writeText(webhookUrl);
      toast("כתובת ה-Webhook הועתקה ללוח", "success");
    } catch {
      toast("לא ניתן להעתיק אוטומטית — סמן והעתק את הכתובת ידנית");
    }
  };

  const handleRunRemindersNow = async () => {
    if (runningSweep) return;
    setRunningSweep(true);
    try {
      const res = await api<{
        checked: number;
        sent: number;
        skipped_disabled: boolean;
        skipped_window: boolean;
        window_reason?: "outside_hours" | "shabbat";
        skipped_missing: number;
        retry_scheduled: number;
        failed: number;
      }>("POST", "/api/whatsapp/run-reminders");

      if (res.skipped_disabled) {
        toast("שליחה אוטומטית כבויה כרגע — יש להפעיל ולשמור לפני הרצה");
      } else if (res.skipped_window) {
        toast(
          res.window_reason === "shabbat"
            ? "עכשיו שבת / ערב שבת — שליחה אוטומטית מושהית עד צאת השבת"
            : "מחוץ לשעות השליחה המותרות כרגע — לא נשלחו הודעות",
        );
      } else {
        const parts = [`נבדקו ${res.checked}`, `נשלחו ${res.sent}`];
        if (res.skipped_missing > 0) parts.push(`דולגו (שדות חסרים): ${res.skipped_missing}`);
        if (res.retry_scheduled > 0) parts.push(`ניסיון חוזר מתוזמן: ${res.retry_scheduled}`);
        if (res.failed > 0) parts.push(`נכשלו: ${res.failed}`);
        toast(parts.join(" · "), res.failed > 0 ? "error" : "success");
        await onTemplatesAssigned();
      }
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setRunningSweep(false);
    }
  };

  const openEditorForSlot = (slot: WhatsappTemplateSlot) => {
    const current = getSlotFields(general, slot);
    const matched = templates.find(
      (t) => t.name === current.name && t.language === (current.language || "he"),
    );
    const recommended = RECOMMENDED_META_TEMPLATES[slot];
    setEditor({
      slot,
      mode: matched ? "edit" : "create",
      name: current.name || recommended.defaultName,
      language: current.language || recommended.defaultLanguage,
      bodyText: matched?.body_text || recommended.recommendedBody,
      assignToSlot: true,
    });
  };

  const editorValidationError = useMemo(() => {
    if (!editor) return null;
    const res = validateMetaTemplateBody(editor.bodyText, 5);
    return res.ok ? null : res.error;
  }, [editor]);

  const editorPreview = useMemo(() => {
    if (!editor) return "";
    return renderMetaTemplatePreview(editor.bodyText, defaultMetaTemplateSamples());
  }, [editor]);

  const handleSubmitTemplate = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editor || submittingTemplate) return;
    if (editorValidationError) {
      toast(editorValidationError, "error");
      return;
    }
    setSubmittingTemplate(true);
    try {
      const res = await api<{ template: YCloudTemplateRecord; assigned_slot: WhatsappTemplateSlot | null }>(
        "POST",
        "/api/settings/whatsapp/templates",
        {
          mode: editor.mode,
          slot: editor.slot,
          name: editor.name.trim(),
          language: editor.language.trim() || "he",
          body_text: editor.bodyText.trim(),
          sample_values: defaultMetaTemplateSamples(),
          assign_to_slot: editor.assignToSlot,
        },
      );
      if (res.assigned_slot) {
        onChange((prev) =>
          setSlotFields(prev, res.assigned_slot!, res.template.name, res.template.language),
        );
      }
      toast(
        editor.mode === "edit"
          ? `תבנית "${res.template.name}" עודכנה ונשלחה לאישור Meta`
          : `תבנית "${res.template.name}" נוצרה ונשלחה לאישור Meta`,
        "success",
      );
      setEditor(null);
      await fetchTemplates(true);
      await onTemplatesAssigned();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSubmittingTemplate(false);
    }
  };

  const handleSendTest = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (sendingTest || !testTo.trim()) return;
    setSendingTest(true);
    try {
      const slotCfg = getSlotFields(general, testSlot);
      const res = await api<WhatsappApiSendResult>("POST", "/api/settings/whatsapp/test", {
        to: testTo.trim(),
        slot: testSlot,
        ...(slotCfg.name ? { template_name: slotCfg.name, template_language: slotCfg.language } : {}),
      });
      if (res.mode === "simulated") {
        toast(`מצב תרגול: הודעת בדיקה עם התבנית ${res.template_name} נרשמה כהדגמה בלבד`);
      } else {
        toast(`הודעת בדיקה נשלחה בהצלחה ב-WhatsApp (${res.template_name})`, "success");
      }
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSendingTest(false);
    }
  };

  const autoEnabled = Boolean(general.whatsapp_auto_reminders_enabled);
  const skipShabbat = general.whatsapp_skip_shabbat !== false;
  const startTime = general.whatsapp_send_start_time || DEFAULT_WHATSAPP_SEND_START;
  const endTime = general.whatsapp_send_end_time || DEFAULT_WHATSAPP_SEND_END;
  const fridayCutoff = general.whatsapp_friday_cutoff_time || DEFAULT_WHATSAPP_FRIDAY_CUTOFF;
  const enabledAtDate = general.whatsapp_auto_reminders_enabled_at
    ? general.whatsapp_auto_reminders_enabled_at.slice(0, 10)
    : null;

  return (
    <div className="settings-section-stack" id="settingsWhatsapp">
      <div className="settings-section-header">
        <div>
          <h2 id={`${baseId}-heading`}>WhatsApp אוטומטי (YCloud)</h2>
          <p className="settings-section-sub">
            שליחת קישורי תשלום ותזכורות תשלום ישירות ממספר ה-WhatsApp Business העסקי, ניהול שעות שליחה, וניהול תבניות Meta ישירות מהמערכת.
          </p>
        </div>
      </div>

      {/* Card 1: Connection Status & Webhook */}
      <section className="settings-card" aria-labelledby={`${baseId}-status-title`}>
        <div className="smtp-title-row">
          <h3 id={`${baseId}-status-title`} className="settings-card-title">
            חיבור YCloud ו-WhatsApp Business
          </h3>
          <span
            id="settingsWhatsappMode"
            className={whatsappMode === "real" ? "pill real" : "pill"}
          >
            {whatsappMode === "real"
              ? "YCloud: מחובר"
              : "מצב תרגול (לא הוגדר מפתח YCloud)"}
          </span>
        </div>

        <div className="wa-status-meta">
          {whatsappFrom ? (
            <div className="wa-meta-row">
              <span className="muted">מספר שולח מחובר:</span>
              <strong dir="ltr" className="tabular-nums">
                {whatsappFrom}
              </strong>
            </div>
          ) : (
            <p className="settings-card-desc">
              כדי לשלוח הודעות אמיתיות יש להגדיר בשרת את <code>YCLOUD_API_KEY</code> ו-
              <code>YCLOUD_WHATSAPP_FROM</code>. עד אז המערכת פועלת במצב תרגול בטוח.
            </p>
          )}
          {wabaId && (
            <div className="wa-meta-row">
              <span className="muted">מזהה חשבון WhatsApp (WABA):</span>
              <code dir="ltr">{wabaId}</code>
            </div>
          )}
        </div>

        <div className="wa-webhook-box">
          <div className="wa-webhook-head">
            <label htmlFor={`${baseId}-webhook-url`}>כתובת Webhook להגדרת YCloud</label>
            <span
              className={
                whatsappWebhookConfigured ? "wa-status-pill tone-ok" : "wa-status-pill tone-warn"
              }
            >
              {whatsappWebhookConfigured
                ? "חתימת Webhook מוגדרת"
                : "חסר YCLOUD_WEBHOOK_SECRET"}
            </span>
          </div>
          <div className="urlrow">
            <input
              id={`${baseId}-webhook-url`}
              type="text"
              readOnly
              dir="ltr"
              value={webhookUrl}
              onFocus={(e) => e.currentTarget.select()}
            />
            <button type="button" className="ghost" onClick={() => void handleCopyWebhook()}>
              <Icon name="copy" size={14} />
              <span>העתק כתובת</span>
            </button>
          </div>
          <small className="field-hint">
            ב-Cloudflare Zero Trust יש לוודא כלל Bypass עבור הנתיב{" "}
            <code dir="ltr">/api/webhooks/ycloud</code> בלבד (האימות מתבצע באמצעות חתימת{" "}
            <code dir="ltr">YCloud-Signature</code>). הודעות ממספרים שאינם שמורים ב-CRM נזרקות מיד ואינן נשמרות.
          </small>
        </div>
      </section>

      {/* Card 2: Auto Reminders Schedule & Template Slot Assignment */}
      <form
        id="whatsappSettingsForm"
        className="settings-section-stack"
        aria-labelledby={`${baseId}-schedule-title`}
        onSubmit={onSubmit}
      >
        <div className="settings-card">
          <h3 id={`${baseId}-schedule-title`} className="settings-card-title">
            תזמון ושעות שליחה אוטומטית (שעון ישראל)
          </h3>

          <fieldset className="wa-fieldset">
            <legend className="visually-hidden">הפעלת תזכורות תשלום אוטומטיות ושעות שליחה</legend>

            <label className="wa-switch-row" htmlFor={`${baseId}-auto-enabled`}>
              <input
                id={`${baseId}-auto-enabled`}
                name="whatsapp_auto_reminders_enabled"
                type="checkbox"
                {...({ switch: "" } as Record<string, string>)}
                className="wa-switch-input"
                checked={autoEnabled}
                onChange={(e) =>
                  onChange((prev) => ({
                    ...prev,
                    whatsapp_auto_reminders_enabled: e.target.checked,
                  }))
                }
              />
              <span className="wa-switch-copy">
                <strong>שלח תזכורות תשלום אוטומטית דרך WhatsApp (YCloud)</strong>
                <small className="field-hint">
                  {enabledAtDate
                    ? `תזכורות אוטומטיות פעילות לשיעורים החל מ-${enabledAtDate}. שיעורים ותיקים שלא שולמו נשארים לטיפול ידני.`
                    : "הפעלה לא תשלח הודעות על חובות עבר — רק על שיעורים עתידיים וחדשים מרגע ההפעלה."}
                </small>
              </span>
            </label>

            <div className="wa-time-grid">
              <div className="wa-time-field">
                <label htmlFor={`${baseId}-start-time`}>שעת התחלה מותרת</label>
                <input
                  id={`${baseId}-start-time`}
                  name="whatsapp_send_start_time"
                  type="time"
                  dir="ltr"
                  required
                  value={startTime}
                  onChange={(e) =>
                    onChange((prev) => ({ ...prev, whatsapp_send_start_time: e.target.value }))
                  }
                />
              </div>

              <div className="wa-time-field">
                <label htmlFor={`${baseId}-end-time`}>שעת סיום מותרת</label>
                <input
                  id={`${baseId}-end-time`}
                  name="whatsapp_send_end_time"
                  type="time"
                  dir="ltr"
                  required
                  value={endTime}
                  onChange={(e) =>
                    onChange((prev) => ({ ...prev, whatsapp_send_end_time: e.target.value }))
                  }
                />
              </div>
            </div>

            <label className="wa-switch-row" htmlFor={`${baseId}-skip-shabbat`}>
              <input
                id={`${baseId}-skip-shabbat`}
                name="whatsapp_skip_shabbat"
                type="checkbox"
                {...({ switch: "" } as Record<string, string>)}
                className="wa-switch-input"
                checked={skipShabbat}
                onChange={(e) =>
                  onChange((prev) => ({ ...prev, whatsapp_skip_shabbat: e.target.checked }))
                }
              />
              <span className="wa-switch-copy">
                <strong>דלג על שבת וערב שבת</strong>
                <small className="field-hint">
                  תזכורות לשיעורים של יום ראשון נשלחות בשישי בבוקר; תזכורות שלאחר שיעור מיום שישי/שבת נדחות ליום ראשון בבוקר.
                </small>
              </span>
            </label>

            {skipShabbat && (
              <div className="wa-time-field wa-friday-field">
                <label htmlFor={`${baseId}-friday-cutoff`}>עצירה ביום שישי החל מהשעה</label>
                <input
                  id={`${baseId}-friday-cutoff`}
                  name="whatsapp_friday_cutoff_time"
                  type="time"
                  dir="ltr"
                  required
                  value={fridayCutoff}
                  onChange={(e) =>
                    onChange((prev) => ({
                      ...prev,
                      whatsapp_friday_cutoff_time: e.target.value,
                    }))
                  }
                />
              </div>
            )}
          </fieldset>

          <div className="followup-runner-row">
            <small className="muted">
              המערכת בודקת תזכורות אוטומטיות כל דקה בתוך חלון השעות. ניתן להריץ בדיקה יזומה עכשיו:
            </small>
            <button
              type="button"
              className="ghost compact-btn"
              disabled={runningSweep || saving}
              onClick={() => void handleRunRemindersNow()}
            >
              <Icon name="clock" size={14} />
              <span>{runningSweep ? "בודק…" : "הרץ בדיקת תזכורות עכשיו"}</span>
            </button>
          </div>
        </div>

        {/* Card 3: Meta Templates Per Slot */}
        <div className="settings-card">
          <div className="wa-templates-head">
            <div>
              <h3 className="settings-card-title">תבניות Meta ב-YCloud (3 תרחישים)</h3>
              <p className="settings-card-desc">
                ניתן לבחור תבנית קיימת מ-YCloud או ליצור/לערוך תבנית ולשלוח אותה לאישור Meta ישירות מכאן — בלי צורך להיכנס לפאנל של YCloud.
              </p>
            </div>
            <button
              type="button"
              className="ghost compact-btn"
              disabled={loadingTemplates}
              onClick={() => void fetchTemplates(false)}
            >
              <Icon name="refresh-cw" size={14} />
              <span>{loadingTemplates ? "טוען…" : "רענן תבניות מ-YCloud"}</span>
            </button>
          </div>

          {templatesError && (
            <div className="payment-wa-alert payment-wa-alert-warn" role="status">
              <Icon name="alert-triangle" size={15} />
              <span>לא ניתן לטעון כרגע את רשימת התבניות מ-YCloud: {templatesError}</span>
            </div>
          )}

          <div className="wa-slots-list">
            {SLOTS.map((slot) => {
              const meta = RECOMMENDED_META_TEMPLATES[slot];
              const current = getSlotFields(general, slot);
              const matched = templates.find(
                (t) => t.name === current.name && t.language === (current.language || "he"),
              );
              const statusInfo = matched ? templateStatusLabel(matched.status) : null;
              const recategorizedWarning =
                matched && matched.category && matched.category !== "UTILITY";
              const placeholderMismatch =
                matched && matched.placeholder_count !== 5;
              const isEditorOpen = editor?.slot === slot;

              return (
                <div key={slot} className="wa-slot-card">
                  <div className="wa-slot-head">
                    <div>
                      <strong>{meta.title}</strong>
                      <small className="field-hint">{meta.description}</small>
                    </div>
                    <div className="wa-slot-badges">
                      {statusInfo && (
                        <span className={`wa-status-pill tone-${statusInfo.tone}`}>
                          {statusInfo.label}
                        </span>
                      )}
                      {recategorizedWarning && (
                        <span
                          className="wa-status-pill tone-warn"
                          title="Meta סיווגה את התבנית מחוץ ל-UTILITY — עלולה להיות עלות גבוהה יותר"
                        >
                          <Icon name="alert-triangle" size={12} />
                          <span>קטגוריה: {matched.category}</span>
                        </span>
                      )}
                      {placeholderMismatch && (
                        <span className="wa-status-pill tone-err">
                          {matched.placeholder_count}/5 משתנים
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="wa-slot-controls">
                    {templates.length > 0 && (
                      <div className="wa-slot-field">
                        <label htmlFor={`${baseId}-${slot}-select`}>בחר תבנית מ-YCloud</label>
                        <select
                          id={`${baseId}-${slot}-select`}
                          value={
                            matched ? `${matched.name}::${matched.language}` : ""
                          }
                          onChange={(e) => {
                            const val = e.target.value;
                            if (!val) {
                              onChange((prev) => setSlotFields(prev, slot, "", "he"));
                              return;
                            }
                            const [name, lang] = val.split("::");
                            onChange((prev) =>
                              setSlotFields(prev, slot, name ?? "", lang || "he"),
                            );
                          }}
                        >
                          <option value="">— בחר תבנית (או הזן שם ידנית) —</option>
                          {templates.map((t) => (
                            <option
                              key={`${t.name}::${t.language}`}
                              value={`${t.name}::${t.language}`}
                            >
                              {t.name} ({t.language}) — {t.status} [{t.category}]
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <div className="wa-slot-field">
                      <label htmlFor={`${baseId}-${slot}-name`}>שם תבנית ב-YCloud</label>
                      <input
                        id={`${baseId}-${slot}-name`}
                        name={`whatsapp_template_${slot}_name`}
                        type="text"
                        dir="ltr"
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        placeholder={meta.defaultName}
                        value={current.name}
                        onChange={(e) =>
                          onChange((prev) =>
                            setSlotFields(prev, slot, e.target.value, current.language || "he"),
                          )
                        }
                      />
                    </div>

                    <div className="wa-slot-field wa-slot-lang">
                      <label htmlFor={`${baseId}-${slot}-lang`}>שפה</label>
                      <input
                        id={`${baseId}-${slot}-lang`}
                        name={`whatsapp_template_${slot}_lang`}
                        type="text"
                        dir="ltr"
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        placeholder="he"
                        value={current.language}
                        onChange={(e) =>
                          onChange((prev) =>
                            setSlotFields(prev, slot, current.name, e.target.value),
                          )
                        }
                      />
                    </div>

                    <button
                      type="button"
                      className="ghost compact-btn wa-slot-edit-btn"
                      aria-expanded={isEditorOpen}
                      onClick={() =>
                        isEditorOpen ? setEditor(null) : openEditorForSlot(slot)
                      }
                    >
                      <Icon name={isEditorOpen ? "x" : "pencil"} size={14} />
                      <span>
                        {isEditorOpen
                          ? "סגור עורך"
                          : matched
                            ? "ערוך ושלח לאישור Meta"
                            : "צור ושלח לאישור Meta"}
                      </span>
                    </button>
                  </div>

                  {matched?.body_text && !isEditorOpen && (
                    <div className="wa-slot-preview" dir="rtl">
                      {matched.body_text}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {!templatesLoadedOnce && loadingTemplates && (
            <small className="field-hint">טוען רשימת תבניות מ-YCloud…</small>
          )}
        </div>

        <div className="settings-save-bar">
          <span className="settings-save-status" role="status" aria-live="polite">
            {isDirty
              ? "יש שינויים בהגדרות WhatsApp שטרם נשמרו"
              : "הגדרות WhatsApp שמורות ומעודכנות"}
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
            <button
              type="submit"
              className="primary"
              disabled={saving || !isDirty}
            >
              {saving ? "שומר…" : "שמור הגדרות WhatsApp"}
            </button>
          </div>
        </div>
      </form>

      {/* Inline Create / Edit Meta Template Modal-less Form Card (never nested inside settings form!) */}
      {editor && (
        <form
          id="ycloudTemplateEditorForm"
          className="settings-card wa-tpl-editor"
          aria-labelledby={`${baseId}-editor-title`}
          onSubmit={(e) => void handleSubmitTemplate(e)}
        >
          <div className="wa-templates-head">
            <div>
              <h3 id={`${baseId}-editor-title`} className="settings-card-title">
                {editor.mode === "edit" ? "עריכת תבנית Meta" : "יצירת תבנית Meta חדשה"} —{" "}
                {RECOMMENDED_META_TEMPLATES[editor.slot].title}
              </h3>
              <p className="settings-card-desc">
                התבנית נשלחת ל-Meta בקטגוריית <code>UTILITY</code> עם ערכי דוגמה בעברית אוטומטית. אישור Meta לוקח לרוב דקות ספורות.
              </p>
            </div>
            <button
              type="button"
              className="ghost compact-btn"
              onClick={() =>
                setEditor((prev) =>
                  prev
                    ? {
                        ...prev,
                        bodyText: RECOMMENDED_META_TEMPLATES[prev.slot].recommendedBody,
                      }
                    : null,
                )
              }
            >
              טען נוסח מומלץ
            </button>
          </div>

          <div className="wa-editor-meta-grid">
            <div className="wa-slot-field">
              <label htmlFor={`${baseId}-ed-mode`}>פעולה</label>
              <select
                id={`${baseId}-ed-mode`}
                value={editor.mode}
                onChange={(e) =>
                  setEditor((prev) =>
                    prev ? { ...prev, mode: e.target.value as "create" | "edit" } : null,
                  )
                }
              >
                <option value="create">יצירת תבנית חדשה</option>
                <option value="edit">עדכון תבנית קיימת</option>
              </select>
            </div>

            <div className="wa-slot-field">
              <label htmlFor={`${baseId}-ed-name`}>שם תבנית (אנגלית קטנה, מספרים ו-_)</label>
              <input
                id={`${baseId}-ed-name`}
                type="text"
                dir="ltr"
                required
                pattern="[a-z0-9_]+"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={editor.name}
                onChange={(e) =>
                  setEditor((prev) =>
                    prev
                      ? { ...prev, name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") }
                      : null,
                  )
                }
              />
            </div>

            <div className="wa-slot-field wa-slot-lang">
              <label htmlFor={`${baseId}-ed-lang`}>שפה</label>
              <input
                id={`${baseId}-ed-lang`}
                type="text"
                dir="ltr"
                required
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={editor.language}
                onChange={(e) =>
                  setEditor((prev) => (prev ? { ...prev, language: e.target.value } : null))
                }
              />
            </div>
          </div>

          <div className="wa-var-chips" role="group" aria-label="הוסף משתנה לתבנית">
            <span className="muted">משתנים נדרשים (1–5):</span>
            {WHATSAPP_TEMPLATE_VARIABLES.map((v) => (
              <button
                key={v.index}
                type="button"
                className="wa-var-chip"
                title={`דוגמה: ${v.sample}`}
                onClick={() =>
                  setEditor((prev) =>
                    prev ? { ...prev, bodyText: `${prev.bodyText} ${v.token}` } : null,
                  )
                }
              >
                <code dir="ltr">{v.token}</code>
                <span>{v.label}</span>
              </button>
            ))}
          </div>

          <div className="wa-slot-field">
            <label htmlFor={`${baseId}-ed-body`}>נוסח התבנית (גוף ההודעה)</label>
            <textarea
              id={`${baseId}-ed-body`}
              rows={5}
              dir="rtl"
              required
              className="template-textarea"
              aria-invalid={editorValidationError ? "true" : undefined}
              value={editor.bodyText}
              onChange={(e) =>
                setEditor((prev) => (prev ? { ...prev, bodyText: e.target.value } : null))
              }
            />
          </div>

          {editorValidationError && (
            <div className="payment-wa-alert payment-wa-alert-error" role="alert">
              <Icon name="alert-triangle" size={16} />
              <span>{editorValidationError}</span>
            </div>
          )}

          <div className="wa-api-preview-card">
            <div className="wa-api-preview-head">
              <span>תצוגה מקדימה עם נתונים לדוגמה</span>
            </div>
            <div className="wa-api-preview-bubble" dir="rtl">
              {editorPreview}
            </div>
          </div>

          <label className="wa-switch-row" htmlFor={`${baseId}-ed-assign`}>
            <input
              id={`${baseId}-ed-assign`}
              type="checkbox"
              className="wa-switch-input"
              checked={editor.assignToSlot}
              onChange={(e) =>
                setEditor((prev) => (prev ? { ...prev, assignToSlot: e.target.checked } : null))
              }
            />
            <span>שייך תבנית זו אוטומטית לשדה "{RECOMMENDED_META_TEMPLATES[editor.slot].title}" לאחר השליחה</span>
          </label>

          <div className="settings-save-actions">
            <button
              type="button"
              className="ghost"
              disabled={submittingTemplate}
              onClick={() => setEditor(null)}
            >
              ביטול
            </button>
            <button
              type="submit"
              className="primary"
              disabled={submittingTemplate || Boolean(editorValidationError)}
            >
              <Icon name="send" size={14} />
              <span>{submittingTemplate ? "שולח ל-Meta…" : "שלח לאישור Meta"}</span>
            </button>
          </div>
        </form>
      )}

      {/* Card 4: Test WhatsApp Send */}
      <form
        id="testWhatsappForm"
        className="settings-card"
        aria-labelledby={`${baseId}-test-title`}
        onSubmit={(e) => void handleSendTest(e)}
      >
        <h3 id={`${baseId}-test-title`} className="settings-card-title">
          שליחת הודעת WhatsApp לבדיקה
        </h3>
        <p className="settings-card-desc">
          שולח תבנית עם ערכי דוגמה למספר טלפון שתזין, כדי לוודא שהחיבור והתבנית תקינים.
        </p>
        <div className="wa-test-row">
          <div className="wa-slot-field">
            <label htmlFor={`${baseId}-test-phone`}>מספר טלפון לבדיקה</label>
            <input
              id={`${baseId}-test-phone`}
              type="tel"
              dir="ltr"
              autoComplete="tel"
              placeholder="050-1234567"
              required
              value={testTo}
              onChange={(e) => setTestTo(e.target.value)}
            />
          </div>
          <div className="wa-slot-field">
            <label htmlFor={`${baseId}-test-slot`}>תבנית לשליחה</label>
            <select
              id={`${baseId}-test-slot`}
              value={testSlot}
              onChange={(e) => setTestSlot(e.target.value as WhatsappTemplateSlot)}
            >
              {SLOTS.map((slot) => (
                <option key={slot} value={slot}>
                  {RECOMMENDED_META_TEMPLATES[slot].title}
                </option>
              ))}
            </select>
          </div>
          <button type="submit" className="ghost wa-test-btn" disabled={sendingTest || !testTo.trim()}>
            <Icon name="send" size={14} />
            <span>{sendingTest ? "שולח…" : "שלח הודעת בדיקה"}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
