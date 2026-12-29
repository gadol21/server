import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  type FormEvent,
} from "react";
import type {
  PushConfigResponse,
  PushNotificationPreferences,
  PushSubscriptionSummary,
  PushTestResponse,
} from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import {
  getExistingPushSubscription,
  getNotificationPermission,
  isIosDevice,
  isPushSupported,
  isStandaloneMode,
  subscribeBrowserPush,
  unsubscribeBrowserPush,
} from "../pwa.js";
import { useConfirm } from "./ConfirmDialog.js";
import { Icon } from "./Icon.js";
import { useToast } from "./Toast.js";

export interface SettingsNotificationsSectionProps {
  onOpenInstallPwa?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}

const DEFAULT_PREFS: PushNotificationPreferences = {
  morning_digest_enabled: true,
  morning_digest_time: "08:30",
  upcoming_event_enabled: true,
  upcoming_event_lead_minutes: 60,
  payment_reminders_enabled: true,
  payment_reminders_time: "18:00",
  sumit_receipts_enabled: true,
  calendar_and_followups_enabled: true,
};

const MORNING_TIME_OPTIONS = [
  "06:30",
  "07:00",
  "07:30",
  "08:00",
  "08:30",
  "09:00",
  "09:30",
  "10:00",
  "10:30",
  "11:00",
  "12:00",
];

const PAYMENT_TIME_OPTIONS = [
  "12:00",
  "14:00",
  "16:00",
  "17:00",
  "18:00",
  "18:30",
  "19:00",
  "19:30",
  "20:00",
  "20:30",
  "21:00",
];

const LEAD_TIME_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 15, label: "15 דקות לפני" },
  { value: 30, label: "30 דקות לפני" },
  { value: 60, label: "שעה לפני" },
  { value: 90, label: "שעה וחצי לפני" },
  { value: 120, label: "שעתיים לפני" },
];

function formatShortTimestamp(iso: string | null): string {
  if (!iso) return "טרם נשלחה התראה";
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
  if (!m) return iso;
  return `${m[3]}/${m[2]}/${m[1]} · ${m[4]}:${m[5]}`;
}

function summarizeEnabledPrefs(p: PushNotificationPreferences): string {
  const count = [
    p.morning_digest_enabled,
    p.upcoming_event_enabled,
    p.payment_reminders_enabled,
    p.sumit_receipts_enabled,
    p.calendar_and_followups_enabled,
  ].filter(Boolean).length;
  if (count === 5) return "כל 5 סוגי ההתראות פעילים";
  if (count === 0) return "כל ההתראות מושתקות";
  if (count === 1) return "סוג התראה 1 פעיל";
  return `${count} מתוך 5 סוגי התראות פעילים`;
}

function deviceIconForLabel(label: string): "smartphone" | "monitor" {
  return /^(Mac|Windows|Linux)\b/i.test(label) ? "monitor" : "smartphone";
}

function arePrefsEqual(
  a: PushNotificationPreferences,
  b: PushNotificationPreferences,
): boolean {
  return (
    a.morning_digest_enabled === b.morning_digest_enabled &&
    a.morning_digest_time === b.morning_digest_time &&
    a.upcoming_event_enabled === b.upcoming_event_enabled &&
    a.upcoming_event_lead_minutes === b.upcoming_event_lead_minutes &&
    a.payment_reminders_enabled === b.payment_reminders_enabled &&
    a.payment_reminders_time === b.payment_reminders_time &&
    a.sumit_receipts_enabled === b.sumit_receipts_enabled &&
    a.calendar_and_followups_enabled === b.calendar_and_followups_enabled
  );
}

/**
 * Accessible native HTML `<input type="checkbox" switch>` toggle.
 * Loads `input-switch-polyfill` lazily only on browsers without native switch support.
 */
function SwitchInput({
  id,
  checked,
  disabled,
  ariaLabel,
  onChange,
}: {
  id: string;
  checked: boolean;
  disabled?: boolean;
  ariaLabel: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <input
      id={id}
      type="checkbox"
      className="push-switch-input"
      checked={checked}
      disabled={disabled}
      aria-label={ariaLabel}
      onChange={(e) => onChange(e.target.checked)}
      {...({ switch: "" } as Record<string, string>)}
    />
  );
}

export function SettingsNotificationsSection({
  onOpenInstallPwa,
  onDirtyChange,
}: SettingsNotificationsSectionProps) {
  const baseId = useId();
  const toast = useToast();
  const confirm = useConfirm();

  const [loading, setLoading] = useState(true);
  const [serverEnabled, setServerEnabled] = useState(false);
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<PushNotificationPreferences>(DEFAULT_PREFS);
  const [baseline, setBaseline] = useState<PushNotificationPreferences>(DEFAULT_PREFS);
  const [subscriptions, setSubscriptions] = useState<PushSubscriptionSummary[]>([]);

  const [currentSubId, setCurrentSubId] = useState<string | null>(null);
  const [currentEndpoint, setCurrentEndpoint] = useState<string | null>(null);
  const [selectedSubId, setSelectedSubId] = useState<string | null>(null);
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">(() =>
    getNotificationPermission(),
  );

  const [togglingDevice, setTogglingDevice] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [removingDeviceId, setRemovingDeviceId] = useState<string | null>(null);

  const pushSupported = isPushSupported();
  const iosNeedsInstall = isIosDevice() && !isStandaloneMode();

  // Feature-detect native HTML `<input type="checkbox" switch>` and polyfill only when unsupported.
  useEffect(() => {
    if (
      typeof window !== "undefined" &&
      typeof HTMLInputElement !== "undefined" &&
      !("switch" in HTMLInputElement.prototype)
    ) {
      void import("input-switch-polyfill").catch(() => {});
    }
  }, []);

  const syncSelectedDevice = useCallback(
    (subs: readonly PushSubscriptionSummary[], preferredId: string | null) => {
      const target =
        (preferredId ? subs.find((s) => s.id === preferredId) : undefined) ?? subs[0] ?? null;
      setSelectedSubId(target?.id ?? null);
      const nextPrefs = target?.preferences ?? DEFAULT_PREFS;
      setPrefs(nextPrefs);
      setBaseline(nextPrefs);
    },
    [],
  );

  const refreshPushState = useCallback(async () => {
    try {
      const cfg = await api<PushConfigResponse>("GET", "/api/push/config");
      setServerEnabled(cfg.enabled);
      setPublicKey(cfg.public_key);
      setSubscriptions(cfg.subscriptions);
      setPermission(getNotificationPermission());

      let matchedSubId: string | null = null;
      if (cfg.enabled && pushSupported) {
        const localSub = await getExistingPushSubscription();
        if (localSub) {
          const status = await api<{ subscribed: boolean; id: string | null }>(
            "POST",
            "/api/push/status",
            { endpoint: localSub.endpoint },
          ).catch(() => ({ subscribed: false, id: null }));
          setCurrentEndpoint(status.subscribed ? localSub.endpoint : null);
          matchedSubId = status.subscribed ? status.id : null;
          setCurrentSubId(matchedSubId);
        } else {
          setCurrentEndpoint(null);
          setCurrentSubId(null);
        }
      } else {
        setCurrentEndpoint(null);
        setCurrentSubId(null);
      }

      syncSelectedDevice(cfg.subscriptions, matchedSubId);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setLoading(false);
    }
  }, [pushSupported, syncSelectedDevice, toast]);

  useEffect(() => {
    void refreshPushState();
  }, [refreshPushState]);

  const selectedSub = useMemo(
    () => subscriptions.find((s) => s.id === selectedSubId) ?? null,
    [selectedSubId, subscriptions],
  );

  const isDirty = useMemo(
    () => Boolean(selectedSub) && !arePrefsEqual(prefs, baseline),
    [baseline, prefs, selectedSub],
  );

  useEffect(() => {
    onDirtyChange?.(isDirty);
    return () => onDirtyChange?.(false);
  }, [isDirty, onDirtyChange]);

  const isDeviceSubscribed = Boolean(currentSubId);
  const editingCurrentDevice = Boolean(selectedSub && selectedSub.id === currentSubId);

  const handleEnableDevice = async () => {
    if (!publicKey || togglingDevice) return;
    setTogglingDevice(true);
    try {
      const subPayload = await subscribeBrowserPush(publicKey);
      const res = await api<{
        ok: boolean;
        id: string;
        subscriber_count: number;
        preferences?: PushNotificationPreferences;
      }>("POST", "/api/push/subscribe", subPayload);
      setCurrentEndpoint(subPayload.endpoint);
      setCurrentSubId(res.id);
      setPermission(getNotificationPermission());
      toast("ההתראות הופעלו במכשיר זה ✓", "success");
      const cfg = await api<PushConfigResponse>("GET", "/api/push/config");
      setSubscriptions(cfg.subscriptions);
      syncSelectedDevice(cfg.subscriptions, res.id);
    } catch (err) {
      setPermission(getNotificationPermission());
      toast(getErrorMessage(err), "error");
    } finally {
      setTogglingDevice(false);
    }
  };

  const handleDisableDevice = async () => {
    if (togglingDevice) return;
    setTogglingDevice(true);
    try {
      const prevSubId = currentSubId;
      const endpoint = (await unsubscribeBrowserPush()) ?? currentEndpoint;
      if (endpoint) {
        await api("POST", "/api/push/unsubscribe", { endpoint });
      } else if (prevSubId) {
        await api("POST", "/api/push/unsubscribe", { id: prevSubId });
      }
      setCurrentEndpoint(null);
      setCurrentSubId(null);
      toast("ההתראות כובו במכשיר זה");
      const cfg = await api<PushConfigResponse>("GET", "/api/push/config");
      setSubscriptions(cfg.subscriptions);
      if (selectedSubId === prevSubId) {
        syncSelectedDevice(cfg.subscriptions, null);
      }
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setTogglingDevice(false);
    }
  };

  const handleRemoveDevice = async (id: string) => {
    if (removingDeviceId) return;
    setRemovingDeviceId(id);
    try {
      const removingCurrent = id === currentSubId;
      if (removingCurrent) {
        await unsubscribeBrowserPush();
        setCurrentEndpoint(null);
        setCurrentSubId(null);
      }
      await api("POST", "/api/push/unsubscribe", { id });
      const remaining = subscriptions.filter((s) => s.id !== id);
      setSubscriptions(remaining);
      if (selectedSubId === id) {
        const nextPreferred = removingCurrent ? null : currentSubId;
        syncSelectedDevice(remaining, nextPreferred);
      }
      toast("המכשיר הוסר מרשימת ההתראות");
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setRemovingDeviceId(null);
    }
  };

  const handleSelectDevice = async (id: string) => {
    if (id === selectedSubId) return;
    if (isDirty) {
      const ok = await confirm({
        title: "יש שינויים שלא נשמרו",
        message: "לעבור לעריכת מכשיר אחר ולבטל את השינויים שטרם נשמרו?",
        confirmLabel: "עבור ללא שמירה",
        cancelLabel: "חזור לעריכה",
        tone: "danger",
      });
      if (!ok) return;
    }
    const target = subscriptions.find((s) => s.id === id);
    if (!target) return;
    setSelectedSubId(target.id);
    setPrefs(target.preferences);
    setBaseline(target.preferences);
  };

  const handleSendTest = async () => {
    if (sendingTest) return;
    setSendingTest(true);
    try {
      const res = await api<PushTestResponse>(
        "POST",
        "/api/push/test",
        currentEndpoint ? { endpoint: currentEndpoint } : {},
      );
      if (res.sent > 0) {
        toast("נשלחה התראת בדיקה למכשיר ✓", "success");
      } else {
        toast("התראת הבדיקה לא הגיעה למכשיר. בדקי שהתראות מאופשרות בהגדרות המערכת.", "error");
      }
      const cfg = await api<PushConfigResponse>("GET", "/api/push/config");
      setSubscriptions(cfg.subscriptions);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSendingTest(false);
    }
  };

  const handleSavePrefs = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (savingPrefs || !isDirty || !selectedSub) return;
    setSavingPrefs(true);
    try {
      const saved = await api<PushNotificationPreferences>(
        "PUT",
        `/api/push/subscriptions/${selectedSub.id}/preferences`,
        prefs,
      );
      setPrefs(saved);
      setBaseline(saved);
      setSubscriptions((prev) =>
        prev.map((s) => (s.id === selectedSub.id ? { ...s, preferences: saved } : s)),
      );
      toast(
        editingCurrentDevice
          ? "העדפות ההתראות למכשיר זה נשמרו ✓"
          : `העדפות ההתראות נשמרו עבור ${selectedSub.device_label} ✓`,
        "success",
      );
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSavingPrefs(false);
    }
  };

  if (loading) {
    return (
      <div className="settings-card settings-skeleton" aria-busy="true" aria-label="טוען הגדרות התראות">
        <div className="skeleton-block sk-line-lg" />
        <div className="skeleton-block sk-line-md" />
        <div className="skeleton-block sk-box-lg" />
      </div>
    );
  }

  return (
    <div className="settings-section-stack">
      <div className="settings-section-header">
        <div>
          <h2 id={`${baseId}-heading`}>התראות לנייד ולמחשב</h2>
          <p className="settings-section-sub">
            קבלי התראות ממוקדות בזמן אמת ולפני הופעות ושיעורים — עם הגדרות נפרדות לכל מכשיר.
          </p>
        </div>
      </div>

      {/* Card 1: Current Device Subscription */}
      <div className="settings-card">
        <div className="push-device-header">
          <div>
            <h3 className="settings-card-title">המכשיר הנוכחי</h3>
            <p className="settings-card-desc">
              {isDeviceSubscribed
                ? "מכשיר זה מקבל התראות מהמערכת לפי ההעדפות שהוגדרו עבורו למטה."
                : "הפעילי התראות במכשיר זה כדי לא לפספס שיחות מעקב, הופעות, שיעורים וקבלות."}
            </p>
          </div>
          <span
            className={
              isDeviceSubscribed
                ? "push-status-pill active"
                : permission === "denied"
                  ? "push-status-pill blocked"
                  : "push-status-pill idle"
            }
          >
            <Icon name={isDeviceSubscribed ? "check-circle" : "bell"} size={14} />
            <span>
              {isDeviceSubscribed
                ? "פעיל במכשיר זה"
                : permission === "denied"
                  ? "חסום בדפדפן"
                  : "כבוי במכשיר זה"}
            </span>
          </span>
        </div>

        {!serverEnabled ? (
          <div className="push-callout warn" role="status">
            <Icon name="alert-triangle" size={16} />
            <span>שירות ההתראות אינו פעיל כרגע בשרת.</span>
          </div>
        ) : iosNeedsInstall ? (
          <div className="push-callout info" role="status">
            <Icon name="smartphone" size={16} />
            <div className="push-callout-body">
              <strong>באייפון ובאייפד יש להתקין קודם למסך הבית</strong>
              <p>
                כדי לקבל התראות באייפון, הוסיפי את המערכת למסך הבית דרך כפתור השיתוף ב-Safari,
                ופתחי אותה מהאייקון שעל מסך הבית.
              </p>
              {onOpenInstallPwa && (
                <button
                  type="button"
                  className="ghost push-inline-btn"
                  onClick={onOpenInstallPwa}
                >
                  <Icon name="download" size={14} />
                  <span>הוראות התקנה למסך הבית</span>
                </button>
              )}
            </div>
          </div>
        ) : !pushSupported ? (
          <div className="push-callout warn" role="status">
            <Icon name="info" size={16} />
            <span>הדפדפן הנוכחי אינו תומך בהתראות Push. מומלץ להשתמש ב-Chrome, Edge או Safari מותקן.</span>
          </div>
        ) : permission === "denied" ? (
          <div className="push-callout danger" role="alert">
            <Icon name="alert-triangle" size={16} />
            <div className="push-callout-body">
              <strong>הרשאת ההתראות חסומה בדפדפן זה</strong>
              <p>
                כדי להפעיל התראות, לחצי על אייקון המנעול / הגדרות האתר בשורת הכתובת ושני את
                &quot;התראות&quot; ל-&quot;אפשר&quot;, ולאחר מכן רענני את הדף.
              </p>
            </div>
          </div>
        ) : (
          <div className="push-device-actions">
            {isDeviceSubscribed ? (
              <>
                <button
                  id="pushTestBtn"
                  type="button"
                  className="primary"
                  disabled={sendingTest || togglingDevice}
                  onClick={() => void handleSendTest()}
                >
                  <Icon name="bell" size={15} />
                  <span>{sendingTest ? "שולח…" : "שלח התראת בדיקה"}</span>
                </button>
                <button
                  id="pushDisableBtn"
                  type="button"
                  className="ghost"
                  disabled={togglingDevice || sendingTest}
                  onClick={() => void handleDisableDevice()}
                >
                  <span>{togglingDevice ? "מכבה…" : "כבה התראות במכשיר זה"}</span>
                </button>
              </>
            ) : (
              <button
                id="pushEnableBtn"
                type="button"
                className="primary"
                disabled={togglingDevice}
                onClick={() => void handleEnableDevice()}
              >
                <Icon name="bell" size={15} />
                <span>{togglingDevice ? "מפעיל…" : "הפעל התראות במכשיר זה"}</span>
              </button>
            )}
          </div>
        )}

        {subscriptions.length > 0 && (
          <div className="push-devices-list">
            <div className="push-devices-list-title">
              מכשירים מחוברים ({subscriptions.length})
            </div>
            {subscriptions.map((sub) => {
              const isCurrent = sub.id === currentSubId;
              const isSelected = sub.id === selectedSubId;
              return (
                <div
                  key={sub.id}
                  className={isSelected ? "push-device-row selected" : "push-device-row"}
                >
                  <div className="push-device-meta">
                    <span className="push-device-name">
                      <Icon name={deviceIconForLabel(sub.device_label)} size={15} />
                      <span>{sub.device_label}</span>
                      {isCurrent && <span className="push-this-device-badge">המכשיר הזה</span>}
                    </span>
                    <span className="push-device-sub tabular-nums">
                      {summarizeEnabledPrefs(sub.preferences)} · התראה אחרונה:{" "}
                      {formatShortTimestamp(sub.last_sent_at)}
                    </span>
                  </div>
                  <div className="push-device-row-actions">
                    {subscriptions.length > 1 && (
                      <button
                        type="button"
                        className={
                          isSelected ? "push-device-select active" : "ghost push-device-select"
                        }
                        aria-pressed={isSelected}
                        aria-label={`הגדרות התראות עבור ${sub.device_label}`}
                        onClick={() => void handleSelectDevice(sub.id)}
                      >
                        <Icon name={isSelected ? "check-circle" : "sliders"} size={14} />
                        <span>{isSelected ? "נבחר לעריכה" : "הגדרות"}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="ghost push-device-remove"
                      aria-label={`הסר את ${sub.device_label}`}
                      disabled={removingDeviceId === sub.id}
                      onClick={() => void handleRemoveDevice(sub.id)}
                    >
                      <Icon name="trash" size={14} />
                      <span>הסר</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Card 2: Per-device notification preferences */}
      {selectedSub ? (
        <form
          id="pushPreferencesForm"
          className="settings-section-stack"
          aria-labelledby={`${baseId}-triggers-heading`}
          onSubmit={(e) => void handleSavePrefs(e)}
        >
          <div className="settings-card">
            <div className="push-prefs-header">
              <div>
                <h3 id={`${baseId}-triggers-heading`} className="settings-card-title">
                  {editingCurrentDevice
                    ? "אילו התראות לשלוח למכשיר זה?"
                    : "אילו התראות לשלוח למכשיר הנבחר?"}
                </h3>
                <p className="settings-card-desc">
                  {editingCurrentDevice
                    ? "הגדרות אלו חלות רק על מכשיר זה ואינן משפיעות על מכשירים אחרים. המערכת שולחת התראות ממוקדות בלבד ואינה מציקה כשאין משימות פתוחות."
                    : `הגדרות אלו חלות רק על ${selectedSub.device_label} ואינן משפיעות על מכשירים אחרים.`}
                </p>
              </div>
              <div className="push-prefs-scope">
                <span className="push-target-pill">
                  <Icon name={deviceIconForLabel(selectedSub.device_label)} size={13} />
                  <span>{selectedSub.device_label}</span>
                  {editingCurrentDevice && <span className="push-target-pill-note">· המכשיר הזה</span>}
                </span>
                {!editingCurrentDevice && isDeviceSubscribed && currentSubId && (
                  <button
                    type="button"
                    className="ghost push-back-to-current-btn"
                    onClick={() => void handleSelectDevice(currentSubId)}
                  >
                    חזור למכשיר זה
                  </button>
                )}
              </div>
            </div>

            <div className="push-rules-list">
              {/* 1. Morning Digest */}
              <div className="push-rule-row">
                <div className="push-rule-main">
                  <label htmlFor={`${baseId}-morning`} className="push-rule-label">
                    תדריך בוקר יומי
                  </label>
                  <p className="push-rule-desc">
                    סיכום אחד בבוקר של הופעות ושיעורים להיום, שיחות מעקב להיום ובאיחור ופריטים
                    שממתינים לאישור (נשלח רק כשיש משימות).
                  </p>
                  {prefs.morning_digest_enabled && (
                    <div className="push-rule-extra">
                      <label htmlFor={`${baseId}-morning-time`}>שעת שליחה:</label>
                      <select
                        id={`${baseId}-morning-time`}
                        className="push-time-select tabular-nums"
                        value={
                          MORNING_TIME_OPTIONS.includes(prefs.morning_digest_time)
                            ? prefs.morning_digest_time
                            : "08:30"
                        }
                        onChange={(e) =>
                          setPrefs((prev) => ({
                            ...prev,
                            morning_digest_time: e.target.value,
                          }))
                        }
                      >
                        {MORNING_TIME_OPTIONS.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
                <SwitchInput
                  id={`${baseId}-morning`}
                  checked={prefs.morning_digest_enabled}
                  ariaLabel="תדריך בוקר יומי"
                  onChange={(checked) =>
                    setPrefs((prev) => ({ ...prev, morning_digest_enabled: checked }))
                  }
                />
              </div>

              {/* 2. Upcoming Performance / Lesson Reminder */}
              <div className="push-rule-row">
                <div className="push-rule-main">
                  <label htmlFor={`${baseId}-upcoming`} className="push-rule-label">
                    תזכורת לפני הופעה או שיעור
                  </label>
                  <p className="push-rule-desc">
                    התראה לפני תחילת הופעה או שיעור מתוכנן — כולל שעה, שם לקוח, מיקום והאם כבר
                    שולם.
                  </p>
                  {prefs.upcoming_event_enabled && (
                    <div className="push-rule-extra">
                      <label htmlFor={`${baseId}-upcoming-lead`}>תזמון:</label>
                      <select
                        id={`${baseId}-upcoming-lead`}
                        className="push-time-select"
                        value={prefs.upcoming_event_lead_minutes}
                        onChange={(e) =>
                          setPrefs((prev) => ({
                            ...prev,
                            upcoming_event_lead_minutes: Number(e.target.value),
                          }))
                        }
                      >
                        {LEAD_TIME_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
                <SwitchInput
                  id={`${baseId}-upcoming`}
                  checked={prefs.upcoming_event_enabled}
                  ariaLabel="תזכורת לפני הופעה או שיעור"
                  onChange={(checked) =>
                    setPrefs((prev) => ({ ...prev, upcoming_event_enabled: checked }))
                  }
                />
              </div>

              {/* 3. Daily Payment Reminders Summary */}
              <div className="push-rule-row">
                <div className="push-rule-main">
                  <label htmlFor={`${baseId}-payments`} className="push-rule-label">
                    תזכורות תשלום פתוחות
                  </label>
                  <p className="push-rule-desc">
                    התראה מרוכזת פעם ביום כשיש תזכורות תשלום לשליחה בוואטסאפ (לפני אירוע מחר או
                    אחרי אירוע שטרם שולם).
                  </p>
                  {prefs.payment_reminders_enabled && (
                    <div className="push-rule-extra">
                      <label htmlFor={`${baseId}-payments-time`}>שעת שליחה:</label>
                      <select
                        id={`${baseId}-payments-time`}
                        className="push-time-select tabular-nums"
                        value={
                          PAYMENT_TIME_OPTIONS.includes(prefs.payment_reminders_time)
                            ? prefs.payment_reminders_time
                            : "18:00"
                        }
                        onChange={(e) =>
                          setPrefs((prev) => ({
                            ...prev,
                            payment_reminders_time: e.target.value,
                          }))
                        }
                      >
                        {PAYMENT_TIME_OPTIONS.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
                <SwitchInput
                  id={`${baseId}-payments`}
                  checked={prefs.payment_reminders_enabled}
                  ariaLabel="תזכורות תשלום פתוחות"
                  onChange={(checked) =>
                    setPrefs((prev) => ({ ...prev, payment_reminders_enabled: checked }))
                  }
                />
              </div>

              {/* 4. Real-time Sumit Receipts */}
              <div className="push-rule-row">
                <div className="push-rule-main">
                  <label htmlFor={`${baseId}-sumit`} className="push-rule-label">
                    קבלות ותשלומים מ-Sumit
                  </label>
                  <p className="push-rule-desc">
                    התראה מיידית כשמתקבל תשלום שהותאם אוטומטית, קבלה שממתינה לאישור התאמה, או
                    זיכוי לטיפול ידני.
                  </p>
                </div>
                <SwitchInput
                  id={`${baseId}-sumit`}
                  checked={prefs.sumit_receipts_enabled}
                  ariaLabel="קבלות ותשלומים מ-Sumit"
                  onChange={(checked) =>
                    setPrefs((prev) => ({ ...prev, sumit_receipts_enabled: checked }))
                  }
                />
              </div>

              {/* 5. Real-time Google Calendar, Manual Followups & Errors */}
              <div className="push-rule-row">
                <div className="push-rule-main">
                  <label htmlFor={`${baseId}-cal`} className="push-rule-label">
                    יומן Google, מעקבים ידניים ושגיאות
                  </label>
                  <p className="push-rule-desc">
                    התראה מיידית כששיעור חדש מיומן Google דורש השלמה, כששינוי לאירוע מוגן נחסם,
                    כשמגיע זמן מעקב ידני (ללקוח ללא מייל) או במקרה של שגיאת מייל/סנכרון.
                  </p>
                </div>
                <SwitchInput
                  id={`${baseId}-cal`}
                  checked={prefs.calendar_and_followups_enabled}
                  ariaLabel="יומן Google, מעקבים ידניים ושגיאות"
                  onChange={(checked) =>
                    setPrefs((prev) => ({ ...prev, calendar_and_followups_enabled: checked }))
                  }
                />
              </div>
            </div>
          </div>

          <div className="settings-save-bar">
            <span className="settings-save-status" role="status" aria-live="polite">
              {isDirty
                ? editingCurrentDevice
                  ? "יש שינויים בהעדפות מכשיר זה שטרם נשמרו"
                  : `יש שינויים בהעדפות של ${selectedSub.device_label} שטרם נשמרו`
                : editingCurrentDevice
                  ? "העדפות ההתראות למכשיר זה שמורות"
                  : `העדפות ההתראות של ${selectedSub.device_label} שמורות`}
            </span>
            <div className="settings-save-actions">
              {isDirty && (
                <button
                  type="button"
                  className="ghost"
                  disabled={savingPrefs}
                  onClick={() => setPrefs(baseline)}
                >
                  בטל שינויים
                </button>
              )}
              <button
                id="savePushPrefsBtn"
                type="submit"
                className="primary"
                disabled={savingPrefs || !isDirty || !serverEnabled}
              >
                {savingPrefs ? "שומר…" : "שמור העדפות התראות"}
              </button>
            </div>
          </div>
        </form>
      ) : (
        <div className="settings-card">
          <h3 id={`${baseId}-triggers-heading`} className="settings-card-title">
            אילו התראות לשלוח?
          </h3>
          <p className="settings-card-desc">
            העדפות התוכן והתזמון נשמרות בנפרד לכל מכשיר מחובר.
          </p>
          <div className="push-callout info" role="status">
            <Icon name="bell" size={16} />
            <span>
              הפעילי התראות במכשיר זה כדי לבחור אילו סוגי התראות (תדריך בוקר, תזכורות לפני
              הופעות ושיעורים, תזכורות תשלום, קבלות Sumit ויומן) יישלחו אליו.
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
