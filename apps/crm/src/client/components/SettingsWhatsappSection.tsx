import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import type {
  BusinessSettings,
  WhatsappApiSendResult,
  WhatsappMode,
  WhatsappTemplateSlot,
  WhatsappTemplateVarKey,
  YCloudTemplateRecord,
  YCloudTemplatesListResponse,
} from "../../shared/types.js";
import {
  compileWhatsappTemplateBody,
  DEFAULT_WHATSAPP_FRIDAY_CUTOFF,
  DEFAULT_WHATSAPP_SEND_END,
  DEFAULT_WHATSAPP_SEND_START,
  metaBodyToEditorBody,
  normalizeWhatsappTemplateVars,
  RECOMMENDED_META_TEMPLATES,
  renderMetaTemplatePreview,
  WHATSAPP_TEMPLATE_VAR_BY_KEY,
  WHATSAPP_TEMPLATE_VAR_KEYS,
  WHATSAPP_TEMPLATE_VARIABLES,
} from "../../shared/whatsappTemplates.js";
import { api, getErrorMessage } from "../api.js";
import { Icon } from "./Icon.js";
import { insertTokenAtSelection } from "./settingsTemplates.js";
import { useToast } from "./Toast.js";

export interface SettingsWhatsappSectionProps {
  general: BusinessSettings;
  baseline: BusinessSettings;
  whatsappMode: WhatsappMode;
  whatsappFrom: string;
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

/** Generates explicit 24-hour HH:MM options (Israel format, never browser AM/PM), preserving any custom value. */
function build24hTimeOptions(startHour: number, endHour: number, currentValue: string): string[] {
  const set = new Set<string>();
  for (let h = startHour; h <= endHour; h += 1) {
    const hh = String(h).padStart(2, "0");
    set.add(`${hh}:00`);
    if (h < endHour) set.add(`${hh}:30`);
  }
  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(currentValue)) {
    set.add(currentValue);
  }
  return Array.from(set).sort();
}

/** Renders a Meta template body replacing {{k}} placeholders with readable Hebrew variable badges. */
function renderTemplateBodyWithVars(
  bodyText: string,
  vars: readonly WhatsappTemplateVarKey[],
) {
  return bodyText.split(/(\{\{\d+\}\})/g).map((part, i) => {
    const m = /^\{\{(\d+)\}\}$/.exec(part);
    if (!m) return part;
    const idx = Number.parseInt(m[1]!, 10) - 1;
    const varKey = idx >= 0 && idx < vars.length ? vars[idx] : undefined;
    const label = varKey ? WHATSAPP_TEMPLATE_VAR_BY_KEY[varKey].label : part;
    return (
      <span key={i} className="wa-inline-var" title={part}>
        {label}
      </span>
    );
  });
}

function resizeVarsToCount(
  currentVars: readonly WhatsappTemplateVarKey[],
  count: number,
): WhatsappTemplateVarKey[] {
  const clamped = Math.max(0, Math.min(WHATSAPP_TEMPLATE_VAR_KEYS.length, count));
  if (currentVars.length === clamped) return [...currentVars];
  if (currentVars.length > clamped) return currentVars.slice(0, clamped);
  const missing = WHATSAPP_TEMPLATE_VAR_KEYS.filter((k) => !currentVars.includes(k));
  return [...currentVars, ...missing].slice(0, clamped);
}

function getSlotFields(
  settings: BusinessSettings,
  slot: WhatsappTemplateSlot,
): { name: string; language: string; vars: WhatsappTemplateVarKey[] } {
  if (slot === "payment_link") {
    return {
      name: settings.whatsapp_template_payment_link_name ?? "",
      language: settings.whatsapp_template_payment_link_lang ?? "he",
      vars: normalizeWhatsappTemplateVars(settings.whatsapp_template_payment_link_vars),
    };
  }
  if (slot === "payment_reminder_before") {
    return {
      name: settings.whatsapp_template_before_name ?? "",
      language: settings.whatsapp_template_before_lang ?? "he",
      vars: normalizeWhatsappTemplateVars(settings.whatsapp_template_before_vars),
    };
  }
  return {
    name: settings.whatsapp_template_after_name ?? "",
    language: settings.whatsapp_template_after_lang ?? "he",
    vars: normalizeWhatsappTemplateVars(settings.whatsapp_template_after_vars),
  };
}

function setSlotFields(
  prev: BusinessSettings,
  slot: WhatsappTemplateSlot,
  name: string,
  language: string,
  vars?: readonly WhatsappTemplateVarKey[],
): BusinessSettings {
  if (slot === "payment_link") {
    return {
      ...prev,
      whatsapp_template_payment_link_name: name,
      whatsapp_template_payment_link_lang: language,
      ...(vars !== undefined ? { whatsapp_template_payment_link_vars: [...vars] } : {}),
    };
  }
  if (slot === "payment_reminder_before") {
    return {
      ...prev,
      whatsapp_template_before_name: name,
      whatsapp_template_before_lang: language,
      ...(vars !== undefined ? { whatsapp_template_before_vars: [...vars] } : {}),
    };
  }
  return {
    ...prev,
    whatsapp_template_after_name: name,
    whatsapp_template_after_lang: language,
    ...(vars !== undefined ? { whatsapp_template_after_vars: [...vars] } : {}),
  };
}

function templateStatusLabel(status: string): { label: string; tone: "ok" | "warn" | "err" } {
  const s = status.toUpperCase();
  if (s === "APPROVED") return { label: "מאושרת", tone: "ok" };
  if (s === "PENDING" || s === "IN_APPEAL") return { label: "ממתינה לאישור Meta", tone: "warn" };
  if (s === "REJECTED") return { label: "נדחתה", tone: "err" };
  if (s === "PAUSED" || s === "DISABLED" || s === "ARCHIVED" || s === "PENDING_DELETION") {
    return { label: `מושהית (${s})`, tone: "err" };
  }
  return { label: s || "לא ידוע", tone: "warn" };
}

function isTemplatePendingReview(status: string | undefined): boolean {
  const s = (status ?? "").toUpperCase();
  return s === "PENDING" || s === "IN_APPEAL";
}

interface SlotEditorState {
  slot: WhatsappTemplateSlot;
  mode: "create" | "edit";
  name: string;
  language: string;
  bodyText: string;
  assignToSlot: boolean;
  existingStatus?: string;
}

export function SettingsWhatsappSection({
  general,
  whatsappMode,
  whatsappFrom,
  saving,
  isDirty,
  onChange,
  onReset,
  onSubmit,
  onTemplatesAssigned,
}: SettingsWhatsappSectionProps) {
  const baseId = useId();
  const toast = useToast();
  const editorCardRef = useRef<HTMLFormElement>(null);
  const editorBodyRef = useRef<HTMLTextAreaElement>(null);

  const [templates, setTemplates] = useState<YCloudTemplateRecord[]>([]);
  const [loadingTemplates, setLoadingTemplates] = useState(false);
  const [templatesError, setTemplatesError] = useState<string | null>(null);
  const [templatesLoadedOnce, setTemplatesLoadedOnce] = useState(false);

  const [editor, setEditor] = useState<SlotEditorState | null>(null);
  const [submittingTemplate, setSubmittingTemplate] = useState(false);

  const [runningSweep, setRunningSweep] = useState(false);
  const [testTo, setTestTo] = useState("");
  const [testSlot, setTestSlot] = useState<WhatsappTemplateSlot>("payment_reminder_before");
  const [sendingTest, setSendingTest] = useState(false);

  const fetchTemplates = useCallback(
    async (silent = false) => {
      setLoadingTemplates(true);
      setTemplatesError(null);
      try {
        const res = await api<YCloudTemplatesListResponse>("GET", "/api/settings/whatsapp/templates");
        setTemplates(res.templates ?? []);
        setTemplatesLoadedOnce(true);
        if (!silent) {
          toast(`נטענו ${res.templates.length} תבניות WhatsApp`, "success");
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

  useEffect(() => {
    if (editor) {
      queueMicrotask(() => {
        editorCardRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
      });
    }
  }, [editor?.slot, editor !== null]);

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
    const canEditMatched = Boolean(matched && !isTemplatePendingReview(matched.status));
    const effectiveVars = matched
      ? resizeVarsToCount(current.vars, matched.placeholder_count)
      : current.vars;
    const initialBody = matched?.body_text
      ? metaBodyToEditorBody(matched.body_text, effectiveVars)
      : recommended.recommendedEditorBody;

    setEditor({
      slot,
      mode: canEditMatched ? "edit" : "create",
      name: current.name || recommended.defaultName,
      language: current.language || recommended.defaultLanguage,
      bodyText: initialBody,
      assignToSlot: true,
      existingStatus: matched?.status,
    });
  };

  const compiledEditor = useMemo(() => {
    if (!editor) return null;
    return compileWhatsappTemplateBody(editor.bodyText);
  }, [editor]);

  const editorValidationError = compiledEditor && !compiledEditor.ok ? compiledEditor.error : null;

  const editorPreview = useMemo(() => {
    if (!editor) return "";
    if (compiledEditor && compiledEditor.ok) {
      return renderMetaTemplatePreview(compiledEditor.metaBody, compiledEditor.samples);
    }
    return editor.bodyText;
  }, [editor, compiledEditor]);

  const editorUsedVars = useMemo(() => {
    if (!compiledEditor || !compiledEditor.ok) return new Set<WhatsappTemplateVarKey>();
    return new Set(compiledEditor.variables);
  }, [compiledEditor]);

  const editorEditBlockedByPending = Boolean(
    editor && editor.mode === "edit" && isTemplatePendingReview(editor.existingStatus),
  );

  const handleSubmitTemplate = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editor || submittingTemplate || editorEditBlockedByPending) return;
    const compiled = compileWhatsappTemplateBody(editor.bodyText);
    if (!compiled.ok) {
      toast(compiled.error, "error");
      return;
    }
    setSubmittingTemplate(true);
    try {
      const res = await api<{
        template: YCloudTemplateRecord;
        assigned_slot: WhatsappTemplateSlot | null;
        variables: WhatsappTemplateVarKey[];
      }>("POST", "/api/settings/whatsapp/templates", {
        mode: editor.mode,
        slot: editor.slot,
        name: editor.name.trim(),
        language: editor.language.trim() || "he",
        body_text: compiled.metaBody,
        variables: compiled.variables,
        sample_values: compiled.samples,
        assign_to_slot: editor.assignToSlot,
      });
      if (res.assigned_slot) {
        onChange((prev) =>
          setSlotFields(
            prev,
            res.assigned_slot!,
            res.template.name,
            res.template.language,
            res.variables ?? compiled.variables,
          ),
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
        ...(slotCfg.name
          ? { template_name: slotCfg.name, template_language: slotCfg.language }
          : {}),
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

  const startOptions = useMemo(() => build24hTimeOptions(6, 22, startTime), [startTime]);
  const endOptions = useMemo(() => build24hTimeOptions(7, 23, endTime), [endTime]);
  const fridayOptions = useMemo(() => build24hTimeOptions(10, 19, fridayCutoff), [fridayCutoff]);

  return (
    <div className="settings-section-stack" id="settingsWhatsapp">
      <div className="settings-section-header">
        <div>
          <h2 id={`${baseId}-heading`}>
            <bdi dir="ltr">WhatsApp</bdi> אוטומטי
          </h2>
          <p className="settings-section-sub">
            שליחת קישורי תשלום ותזכורות תשלום ישירות ממספר ה-
            <bdi dir="ltr">WhatsApp Business</bdi> העסקי, ניהול שעות שליחה, וניהול תבניות הודעה
            ישירות מהמערכת.
          </p>
        </div>
      </div>

      {/* Card 1: Connection Status */}
      <section className="settings-card" aria-labelledby={`${baseId}-status-title`}>
        <div className="smtp-title-row">
          <h3 id={`${baseId}-status-title`} className="settings-card-title">
            חיבור <bdi dir="ltr">WhatsApp Business</bdi>
          </h3>
          <span
            id="settingsWhatsappMode"
            className={whatsappMode === "real" ? "pill real" : "pill"}
          >
            {whatsappMode === "real" ? "מחובר" : "מצב תרגול"}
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
              חיבור השליחה האוטומטית עדיין לא הוגדר בשרת. עד אז המערכת פועלת במצב תרגול בטוח בלי
              לשלוח הודעות אמיתיות.
            </p>
          )}
          <small className="field-hint">
            הודעות ממספרים שאינם שמורים ב-<bdi dir="ltr">CRM</bdi> אינן נשמרות במערכת.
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
            תזמון ושעות שליחה אוטומטית (שעון ישראל, 24 שעות)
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
                <strong>
                  שלח תזכורות תשלום אוטומטית ב-<bdi dir="ltr">WhatsApp</bdi>
                </strong>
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
                <select
                  id={`${baseId}-start-time`}
                  name="whatsapp_send_start_time"
                  dir="ltr"
                  className="tabular-nums"
                  value={startTime}
                  onChange={(e) =>
                    onChange((prev) => ({ ...prev, whatsapp_send_start_time: e.target.value }))
                  }
                >
                  {startOptions.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>

              <div className="wa-time-field">
                <label htmlFor={`${baseId}-end-time`}>שעת סיום מותרת</label>
                <select
                  id={`${baseId}-end-time`}
                  name="whatsapp_send_end_time"
                  dir="ltr"
                  className="tabular-nums"
                  value={endTime}
                  onChange={(e) =>
                    onChange((prev) => ({ ...prev, whatsapp_send_end_time: e.target.value }))
                  }
                >
                  {endOptions.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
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
                <select
                  id={`${baseId}-friday-cutoff`}
                  name="whatsapp_friday_cutoff_time"
                  dir="ltr"
                  className="tabular-nums"
                  value={fridayCutoff}
                  onChange={(e) =>
                    onChange((prev) => ({
                      ...prev,
                      whatsapp_friday_cutoff_time: e.target.value,
                    }))
                  }
                >
                  {fridayOptions.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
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

        {/* Card 3: WhatsApp Templates Per Slot */}
        <div className="settings-card">
          <div className="wa-templates-head">
            <div>
              <h3 className="settings-card-title">
                תבניות <bdi dir="ltr">WhatsApp</bdi> (3 תרחישים)
              </h3>
              <p className="settings-card-desc">
                ניתן לבחור תבנית מאושרת קיימת או ליצור ולערוך תבנית ולשלוח אותה לאישור{" "}
                <bdi dir="ltr">Meta</bdi> ישירות מכאן. ניתן להשתמש בכל המשתנים או רק בחלקם.
              </p>
            </div>
            <button
              type="button"
              className="ghost compact-btn"
              disabled={loadingTemplates}
              onClick={() => void fetchTemplates(false)}
            >
              <Icon name="refresh-cw" size={14} />
              <span>{loadingTemplates ? "טוען…" : "רענן תבניות"}</span>
            </button>
          </div>

          {templatesError && (
            <div className="payment-wa-alert payment-wa-alert-warn" role="status">
              <Icon name="alert-triangle" size={15} />
              <span>לא ניתן לטעון כרגע את רשימת התבניות: {templatesError}</span>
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
              const expectedPlaceholderCount = matched?.placeholder_count;
              const placeholderMismatch =
                expectedPlaceholderCount !== undefined &&
                expectedPlaceholderCount !== current.vars.length;
              const isEditorOpen = editor?.slot === slot;
              const isPending = Boolean(matched && isTemplatePendingReview(matched.status));

              return (
                <div
                  key={slot}
                  className={isEditorOpen ? "wa-slot-card is-editing" : "wa-slot-card"}
                >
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
                          {current.vars.length}/{expectedPlaceholderCount} משתנים מוגדרים
                        </span>
                      )}
                    </div>
                  </div>

                  {templates.length > 0 && (
                    <div className="wa-slot-select-row">
                      <label htmlFor={`${baseId}-${slot}-select`}>בחר תבנית קיימת</label>
                      <select
                        id={`${baseId}-${slot}-select`}
                        dir="ltr"
                        value={matched ? `${matched.name}::${matched.language}` : ""}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (!val) {
                            onChange((prev) => setSlotFields(prev, slot, "", "he"));
                            return;
                          }
                          const [name, lang] = val.split("::");
                          const picked = templates.find(
                            (t) => t.name === name && t.language === (lang || "he"),
                          );
                          const resizedVars = picked
                            ? resizeVarsToCount(current.vars, picked.placeholder_count)
                            : undefined;
                          onChange((prev) =>
                            setSlotFields(prev, slot, name ?? "", lang || "he", resizedVars),
                          );
                        }}
                      >
                        <option value="">— בחרי תבנית קיימת (או הקלידי שם למטה) —</option>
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

                  <div className="wa-slot-controls">
                    <div className="wa-slot-field">
                      <label htmlFor={`${baseId}-${slot}-name`}>שם תבנית</label>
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
                      title={
                        isPending
                          ? "Meta לא מאפשרת עריכת תבנית בזמן שהיא ממתינה לאישור — ניתן ליצור תבנית חדשה בשם אחר"
                          : undefined
                      }
                      onClick={() =>
                        isEditorOpen ? setEditor(null) : openEditorForSlot(slot)
                      }
                    >
                      <Icon name={isEditorOpen ? "x" : "pencil"} size={14} />
                      <span>
                        {isEditorOpen
                          ? "סגור עורך"
                          : matched && !isPending
                            ? "ערוך תבנית"
                            : "צור תבנית חדשה"}
                      </span>
                    </button>
                  </div>

                  {matched && matched.placeholder_count > 0 && !isEditorOpen && (
                    <div className="wa-slot-vars-row">
                      <span className="wa-slot-vars-title">
                        מיפוי משתני התבנית ({matched.placeholder_count}):
                      </span>
                      <div className="wa-slot-vars-grid">
                        {Array.from({ length: matched.placeholder_count }, (_, idx) => {
                          const assignedVar =
                            current.vars[idx] ?? WHATSAPP_TEMPLATE_VAR_KEYS[idx] ?? "first_name";
                          return (
                            <label key={idx} className="wa-slot-var-item">
                              <code dir="ltr">{`{{${idx + 1}}}`}</code>
                              <select
                                aria-label={`משתנה ${idx + 1} עבור ${meta.title}`}
                                value={assignedVar}
                                onChange={(e) => {
                                  const nextKey = e.target.value as WhatsappTemplateVarKey;
                                  const nextVars = resizeVarsToCount(
                                    current.vars,
                                    matched.placeholder_count,
                                  );
                                  nextVars[idx] = nextKey;
                                  onChange((prev) =>
                                    setSlotFields(
                                      prev,
                                      slot,
                                      current.name,
                                      current.language || "he",
                                      nextVars,
                                    ),
                                  );
                                }}
                              >
                                {WHATSAPP_TEMPLATE_VARIABLES.map((v) => (
                                  <option key={v.key} value={v.key}>
                                    {v.label}
                                  </option>
                                ))}
                              </select>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {matched?.body_text && !isEditorOpen && (
                    <div className="wa-slot-preview" dir="rtl">
                      {renderTemplateBodyWithVars(matched.body_text, current.vars)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {!templatesLoadedOnce && loadingTemplates && (
            <small className="field-hint">טוען רשימת תבניות…</small>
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

      {/* Inline Create / Edit Template Card (never nested inside settings form!) */}
      {editor && (
        <form
          ref={editorCardRef}
          id="whatsappTemplateEditorForm"
          className="settings-card wa-tpl-editor"
          aria-labelledby={`${baseId}-editor-title`}
          onSubmit={(e) => void handleSubmitTemplate(e)}
        >
          <div className="wa-templates-head">
            <div>
              <h3 id={`${baseId}-editor-title`} className="settings-card-title">
                {editor.mode === "edit" ? "עריכת תבנית WhatsApp" : "יצירת תבנית WhatsApp חדשה"} —{" "}
                {RECOMMENDED_META_TEMPLATES[editor.slot].title}
              </h3>
              <p className="settings-card-desc">
                {editor.mode === "edit"
                  ? "Meta מאפשרת לערוך תבנית מאושרת פעם ב-24 שעות (ללא שינוי שם או שפה). לעריכה בשם חדש עברו ל״יצירת תבנית חדשה״."
                  : "התבנית נשלחת לאישור Meta עם ערכי דוגמה בעברית אוטומטית. אישור לוקח לרוב דקות ספורות."}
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
                        bodyText: RECOMMENDED_META_TEMPLATES[prev.slot].recommendedEditorBody,
                      }
                    : null,
                )
              }
            >
              טען נוסח מומלץ
            </button>
          </div>

          {editorEditBlockedByPending && (
            <div className="payment-wa-alert payment-wa-alert-warn" role="status">
              <Icon name="alert-triangle" size={16} />
              <span>
                תבנית זו ממתינה כרגע לאישור Meta ולא ניתן לערוך אותה עד לסיום הבדיקה. ניתן להחליף לפעולה ״יצירת תבנית חדשה״ עם שם אחר.
              </span>
            </div>
          )}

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
                readOnly={editor.mode === "edit"}
                pattern="[a-z0-9_]+"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={editor.name}
                onChange={(e) =>
                  setEditor((prev) =>
                    prev
                      ? {
                          ...prev,
                          name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_"),
                        }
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
                readOnly={editor.mode === "edit"}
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
            <span className="muted">משתנים זמינים (אפשר להשתמש בכולם, בחלקם או באף אחד):</span>
            {WHATSAPP_TEMPLATE_VARIABLES.map((v) => {
              const isUsed = editorUsedVars.has(v.key);
              return (
                <button
                  key={v.key}
                  type="button"
                  className={isUsed ? "wa-var-chip is-used" : "wa-var-chip"}
                  title={`דוגמה: ${v.sample}`}
                  onClick={() =>
                    setEditor((prev) =>
                      prev
                        ? {
                            ...prev,
                            bodyText: insertTokenAtSelection(
                              editorBodyRef.current,
                              prev.bodyText,
                              v.namedToken,
                            ),
                          }
                        : null,
                    )
                  }
                >
                  <span>{v.label}</span>
                  <code dir="ltr">{v.namedToken}</code>
                </button>
              );
            })}
          </div>

          <div className="wa-slot-field">
            <label htmlFor={`${baseId}-ed-body`}>נוסח התבנית (גוף ההודעה)</label>
            <textarea
              ref={editorBodyRef}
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
              {compiledEditor && compiledEditor.ok && (
                <span className="muted">
                  {compiledEditor.placeholderCount === 0
                    ? "ללא משתנים"
                    : `${compiledEditor.placeholderCount} משתנים`}
                </span>
              )}
            </div>
            <div className="wa-api-preview-bubble" dir="rtl">
              {editorPreview.split(/(https?:\/\/\S+)/g).map((part, idx) =>
                /^https?:\/\/\S+$/.test(part) ? (
                  <bdi key={idx} dir="ltr" className="wa-url-inline">
                    {part}
                  </bdi>
                ) : (
                  part
                ),
              )}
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
            <span>
              שייך תבנית זו אוטומטית לשדה "{RECOMMENDED_META_TEMPLATES[editor.slot].title}" לאחר
              השליחה
            </span>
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
              disabled={
                submittingTemplate || Boolean(editorValidationError) || editorEditBlockedByPending
              }
            >
              <Icon name="send" size={14} />
              <span>{submittingTemplate ? "שולח לאישור…" : "שלח לאישור Meta"}</span>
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
          שליחת הודעת <bdi dir="ltr">WhatsApp</bdi> לבדיקה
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
          <button
            type="submit"
            className="ghost wa-test-btn"
            disabled={sendingTest || !testTo.trim()}
          >
            <Icon name="send" size={14} />
            <span>{sendingTest ? "שולח…" : "שלח הודעת בדיקה"}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
