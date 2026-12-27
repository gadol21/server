import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  isManualActivityKind,
  MANUAL_ACTIVITY_KINDS,
  type ActivityKind,
  type Customer,
  type CustomerActivity,
  type CustomerTimelineItem,
  type ManualActivityKind,
  type MessageChannel,
  type MessageDirection,
  type MessageMode,
  type Performance,
  type WhatsappDeliveryStatus,
} from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import { fmtCurrencyIls, fmtDateFull, fmtDateTime, fmtDateWithWeekday } from "../dateUtils.js";
import { applyDatePreset } from "../filters.js";
import type { IconName } from "../icons.js";
import { PERFORMANCE_STATUS_META, performanceTitle } from "../performanceLabels.js";
import { clearTimelineDraft, loadTimelineDraft, saveTimelineDraft } from "../timelineDraft.js";
import { useConfirm } from "./ConfirmDialog.js";
import { Icon } from "./Icon.js";
import { useToast } from "./Toast.js";

export type TimelineFilter = "all" | "performances" | "notes_calls" | "messages" | "quotes" | "changes";

export interface CustomerActivityTimelineProps {
  customerId: number;
  items: readonly CustomerTimelineItem[];
  products?: Record<string, { title: string }>;
  loading: boolean;
  error: boolean;
  /** External trigger (e.g. clicking "Call" in the drawer header) to preselect a kind and focus the composer. */
  focusRequest?: { kind: ManualActivityKind; nonce: number } | null;
  onDraftChange?: (hasDraft: boolean) => void;
  onRefresh: () => Promise<void>;
  onCustomerUpdated: (customer: Customer) => void;
  onEditPerformance?: (performance: Performance) => void;
}

const MANUAL_KIND_META: Record<
  ManualActivityKind,
  { label: string; icon: IconName; placeholder: string }
> = {
  note: { label: "הערה", icon: "sticky-note", placeholder: "כתוב הערה חדשה על הלקוח…" },
  call: { label: "שיחת טלפון", icon: "phone", placeholder: "מה סוכם בשיחת הטלפון?" },
  meeting: { label: "פגישה", icon: "calendar", placeholder: "סיכום פגישה או תיאום…" },
  quote: { label: "הצעת מחיר", icon: "receipt", placeholder: "פרטי הצעת המחיר (מופע, תאריך, תנאים)…" },
};

const ACTIVITY_KIND_LABELS: Record<ActivityKind, string> = {
  note: "הערה",
  call: "שיחת טלפון",
  meeting: "פגישה",
  quote: "הצעת מחיר",
  status_change: "שינוי סטטוס",
  next_contact_change: "עדכון תאריך קשר",
};

const CHANNEL_META: Record<MessageChannel, { label: string; icon: IconName }> = {
  whatsapp: { label: "וואטסאפ", icon: "whatsapp" },
  email: { label: "מייל הצעה", icon: "mail" },
  followup: { label: "מייל מעקב", icon: "timer" },
};

const MODE_LABELS: Record<MessageMode, string> = {
  sent: "נשלח",
  simulated: "הדגמה",
  failed: "נכשל",
  opened: "נפתח",
};

const DIRECTION_LABELS: Record<MessageDirection, string> = {
  outbound: "",
  inbound: "התקבל מ-WhatsApp",
  outbound_app: "נשלח מהטלפון",
};

const DELIVERY_STATUS_LABELS: Record<WhatsappDeliveryStatus, string> = {
  accepted: "התקבל ב-WhatsApp",
  sent: "נשלח",
  delivered: "נמסר",
  read: "נקרא",
  failed: "נכשל",
};

const COMPOSER_DATE_PRESETS: ReadonlyArray<{ offset: string; label: string }> = [
  { offset: "3d", label: "+3 ימים" },
  { offset: "7d", label: "+שבוע" },
  { offset: "1m", label: "+חודש" },
  { offset: "3m", label: "+3 חודשים" },
];

const FILTER_OPTIONS: ReadonlyArray<{ key: TimelineFilter; label: string }> = [
  { key: "all", label: "הכל" },
  { key: "performances", label: "הופעות" },
  { key: "notes_calls", label: "שיחות, פגישות והערות" },
  { key: "messages", label: "הודעות" },
  { key: "quotes", label: "הצעות מחיר" },
  { key: "changes", label: "שינויים" },
];

function matchesFilter(item: CustomerTimelineItem, filter: TimelineFilter): boolean {
  if (filter === "all") return true;
  if (filter === "performances") return item.item_type === "performance";
  if (filter === "messages") return item.item_type === "message";
  if (item.item_type !== "activity") return false;
  const kind = item.activity.kind;
  if (filter === "notes_calls") return kind === "note" || kind === "call" || kind === "meeting";
  if (filter === "quotes") return kind === "quote";
  return kind === "status_change" || kind === "next_contact_change";
}

function activityIcon(kind: ActivityKind): IconName {
  if (kind === "call") return "phone";
  if (kind === "meeting") return "calendar";
  if (kind === "quote") return "receipt";
  if (kind === "note") return "sticky-note";
  return "history";
}

function validateAmountInput(raw: string): { valid: boolean; value: number | null; error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) return { valid: true, value: null, error: null };
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0 || n > 10_000_000) {
    return { valid: false, value: null, error: "יש להזין סכום חיובי תקין (עד 10,000,000)" };
  }
  return { valid: true, value: n, error: null };
}

export function CustomerActivityTimeline({
  customerId,
  items,
  products = {},
  loading,
  error,
  focusRequest,
  onDraftChange,
  onRefresh,
  onCustomerUpdated,
  onEditPerformance,
}: CustomerActivityTimelineProps) {
  const toast = useToast();
  const confirm = useConfirm();
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const [kind, setKind] = useState<ManualActivityKind>("note");
  const [content, setContent] = useState("");
  const [amountIls, setAmountIls] = useState("");
  const [amountError, setAmountError] = useState<string | null>(null);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [nextContactDate, setNextContactDate] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [mobileComposerOpen, setMobileComposerOpen] = useState(false);
  const [restoredDraft, setRestoredDraft] = useState(false);
  const hydratedCustomerIdRef = useRef<number | null>(null);

  const [filter, setFilter] = useState<TimelineFilter>("all");
  const [expandedMessages, setExpandedMessages] = useState<Set<number>>(() => new Set());

  const [editingActivityId, setEditingActivityId] = useState<number | null>(null);
  const [editKind, setEditKind] = useState<ManualActivityKind>("note");
  const [editContent, setEditContent] = useState("");
  const [editAmount, setEditAmount] = useState("");
  const [editAmountError, setEditAmountError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  // Reset or restore saved composer draft when switching to a different customer
  useEffect(() => {
    const saved = loadTimelineDraft(customerId);
    if (saved) {
      setKind(saved.kind);
      setContent(saved.content);
      setAmountIls(saved.amountIls);
      setNextContactDate(saved.nextContactDate);
      setShowDatePicker(Boolean(saved.nextContactDate));
      setRestoredDraft(Boolean(saved.content.trim()));
    } else {
      setKind("note");
      setContent("");
      setAmountIls("");
      setNextContactDate("");
      setShowDatePicker(false);
      setRestoredDraft(false);
    }
    setAmountError(null);
    setMobileComposerOpen(false);
    setFilter("all");
    setExpandedMessages(new Set());
    setEditingActivityId(null);
    setEditAmountError(null);
    hydratedCustomerIdRef.current = customerId;
  }, [customerId]);

  useEffect(() => {
    if (hydratedCustomerIdRef.current !== customerId) return;
    saveTimelineDraft(customerId, { kind, content, amountIls, nextContactDate });
  }, [customerId, kind, content, amountIls, nextContactDate]);

  useEffect(() => {
    onDraftChange?.(Boolean(content.trim() || editingActivityId !== null));
  }, [content, editingActivityId, onDraftChange]);

  // Honor external focus requests (e.g. clicking "Call" in the drawer header)
  useEffect(() => {
    if (!focusRequest) return;
    setKind(focusRequest.kind);
    setMobileComposerOpen(true);
    queueMicrotask(() => textareaRef.current?.focus());
  }, [focusRequest]);

  const filterCounts = useMemo(() => {
    const counts: Record<TimelineFilter, number> = {
      all: items.length,
      performances: 0,
      notes_calls: 0,
      messages: 0,
      quotes: 0,
      changes: 0,
    };
    for (const item of items) {
      if (item.item_type === "performance") {
        counts.performances += 1;
      } else if (item.item_type === "message") {
        counts.messages += 1;
      } else if (item.activity.kind === "quote") {
        counts.quotes += 1;
      } else if (
        item.activity.kind === "note" ||
        item.activity.kind === "call" ||
        item.activity.kind === "meeting"
      ) {
        counts.notes_calls += 1;
      } else {
        counts.changes += 1;
      }
    }
    return counts;
  }, [items]);

  const filteredItems = useMemo(
    () => items.filter((item) => matchesFilter(item, filter)),
    [items, filter],
  );

  const handleClearDraft = () => {
    setContent("");
    setAmountIls("");
    setAmountError(null);
    setNextContactDate("");
    setShowDatePicker(false);
    setRestoredDraft(false);
    clearTimelineDraft(customerId);
  };

  const handleSubmit = async (e?: FormEvent) => {
    e?.preventDefault();
    const trimmed = content.trim();
    if (!trimmed || submitting) return;

    const payload: Record<string, unknown> = {
      kind,
      content: trimmed,
    };
    if (kind === "quote") {
      const check = validateAmountInput(amountIls);
      if (!check.valid) {
        setAmountError(check.error);
        return;
      }
      if (check.value !== null) {
        payload.amount_ils = check.value;
      }
    }
    setAmountError(null);
    if (nextContactDate) {
      payload.next_contact_date = nextContactDate;
    }

    setSubmitting(true);
    try {
      const res = await api<{ activity: CustomerActivity; customer: Customer }>(
        "POST",
        `/api/customers/${customerId}/activities`,
        payload,
      );
      setContent("");
      setAmountIls("");
      setAmountError(null);
      setNextContactDate("");
      setShowDatePicker(false);
      setMobileComposerOpen(false);
      setRestoredDraft(false);
      clearTimelineDraft(customerId);
      onCustomerUpdated(res.customer);
      toast(
        nextContactDate
          ? `${MANUAL_KIND_META[kind].label} נוספה ותאריך הקשר עודכן`
          : `${MANUAL_KIND_META[kind].label} נוספה לציר הזמן`,
        "success",
      );
      await onRefresh();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSubmitting(false);
    }
  };

  const startEditActivity = (activity: CustomerActivity) => {
    if (!isManualActivityKind(activity.kind)) return;
    setEditingActivityId(activity.id);
    setEditKind(activity.kind);
    setEditContent(activity.content);
    setEditAmount(activity.amount_ils !== null ? String(activity.amount_ils) : "");
    setEditAmountError(null);
  };

  const cancelEditActivity = () => {
    setEditingActivityId(null);
    setEditAmountError(null);
    setSavingEdit(false);
  };

  const handleSaveEdit = async (activityId: number) => {
    const trimmed = editContent.trim();
    if (!trimmed || savingEdit) return;

    let amountValue: number | null = null;
    if (editKind === "quote") {
      const check = validateAmountInput(editAmount);
      if (!check.valid) {
        setEditAmountError(check.error);
        return;
      }
      amountValue = check.value;
    }
    setEditAmountError(null);

    setSavingEdit(true);
    try {
      await api<CustomerActivity>("PUT", `/api/customers/${customerId}/activities/${activityId}`, {
        kind: editKind,
        content: trimmed,
        amount_ils: editKind === "quote" ? amountValue : null,
      });
      setEditingActivityId(null);
      toast("הפעילות עודכנה", "success");
      await onRefresh();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteActivity = async (activity: CustomerActivity) => {
    if (deletingId !== null) return;
    const label = ACTIVITY_KIND_LABELS[activity.kind];
    const snippet =
      activity.content.length > 70 ? `${activity.content.slice(0, 70)}…` : activity.content;
    const ok = await confirm({
      title: `מחיקת ${label}`,
      message: `למחוק את הפעילות ("${label}") לצמיתות?`,
      details: snippet || undefined,
      confirmLabel: "מחק פעילות",
      tone: "danger",
    });
    if (!ok) return;
    setDeletingId(activity.id);
    try {
      await api("DELETE", `/api/customers/${customerId}/activities/${activity.id}`);
      if (editingActivityId === activity.id) setEditingActivityId(null);
      toast("הפעילות נמחקה", "success");
      await onRefresh();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setDeletingId(null);
    }
  };

  const toggleMessageExpanded = (messageId: number) => {
    setExpandedMessages((prev) => {
      const next = new Set(prev);
      if (next.has(messageId)) next.delete(messageId);
      else next.add(messageId);
      return next;
    });
  };

  return (
    <div className="timeline-pane">
      {!mobileComposerOpen && (
        <button
          type="button"
          className="primary mobile-composer-trigger"
          onClick={() => {
            setMobileComposerOpen(true);
            queueMicrotask(() => textareaRef.current?.focus());
          }}
        >
          <Icon name="plus" size={16} />
          <span>{content.trim() ? "המשך טיוטה שמורה" : "הוסף הערה / שיחה / הצעה"}</span>
        </button>
      )}

      <form
        className={`activity-composer${mobileComposerOpen ? " mobile-open" : ""}`}
        onSubmit={(e) => void handleSubmit(e)}
      >
        {restoredDraft && content.trim() && (
          <div className="composer-draft-banner">
            <span>שוחזרה טיוטה שמורה</span>
            <button type="button" className="link-inline" onClick={handleClearDraft}>
              נקה טיוטה
            </button>
          </div>
        )}

        <div className="composer-kinds" role="group" aria-label="סוג פעילות">
          {MANUAL_ACTIVITY_KINDS.map((k) => {
            const meta = MANUAL_KIND_META[k];
            const active = kind === k;
            return (
              <button
                key={k}
                type="button"
                className={`kind-chip${active ? " on" : ""}`}
                aria-pressed={active}
                onClick={() => {
                  setKind(k);
                  setAmountError(null);
                  textareaRef.current?.focus();
                }}
              >
                <Icon name={meta.icon} size={14} />
                <span>{meta.label}</span>
              </button>
            );
          })}
          {mobileComposerOpen && (
            <button
              type="button"
              className="link-inline mobile-composer-close"
              onClick={() => setMobileComposerOpen(false)}
            >
              סגור
            </button>
          )}
        </div>

        <textarea
          ref={textareaRef}
          className="composer-input"
          rows={2}
          aria-label="תוכן הפעילות"
          placeholder={MANUAL_KIND_META[kind].placeholder}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void handleSubmit();
            }
          }}
        />

        {kind === "quote" && (
          <div className="composer-quote-row">
            <label className="composer-amount-label">
              <span>סכום הצעה (₪, אופציונלי)</span>
              <input
                type="number"
                min={0}
                step="any"
                dir="ltr"
                inputMode="decimal"
                placeholder="למשל 3500"
                aria-invalid={amountError ? "true" : undefined}
                value={amountIls}
                onChange={(e) => {
                  setAmountIls(e.target.value);
                  if (amountError) setAmountError(null);
                }}
              />
            </label>
            {amountError && <span className="field-error">{amountError}</span>}
          </div>
        )}

        <div className="composer-footer">
          <div className="composer-date-tools">
            <button
              type="button"
              className={`composer-date-toggle${showDatePicker || nextContactDate ? " active" : ""}`}
              aria-expanded={showDatePicker}
              onClick={() => setShowDatePicker((prev) => !prev)}
            >
              <Icon name="calendar-clock" size={14} />
              <span>
                {nextContactDate
                  ? `קשר הבא: ${fmtDateFull(nextContactDate)}`
                  : "עדכן תאריך קשר הבא"}
              </span>
            </button>
            {nextContactDate && (
              <button
                type="button"
                className="link-inline"
                onClick={() => setNextContactDate("")}
              >
                בטל
              </button>
            )}
          </div>

          <div className="composer-submit-group">
            <span className="composer-shortcut-hint" dir="ltr" aria-hidden="true">
              <kbd>Ctrl</kbd>+<kbd>Enter</kbd>
            </span>
            <button
              type="submit"
              className="primary composer-submit"
              disabled={!content.trim() || submitting}
            >
              <Icon name="send" size={14} />
              <span>{submitting ? "שומר…" : "הוסף לציר הזמן"}</span>
            </button>
          </div>
        </div>

        {showDatePicker && (
          <div className="composer-date-drawer">
            <input
              type="date"
              aria-label="תאריך קשר הבא לעדכון"
              value={nextContactDate}
              onChange={(e) => setNextContactDate(e.target.value)}
            />
            {nextContactDate && (
              <small className="date-readout">{fmtDateWithWeekday(nextContactDate)}</small>
            )}
            <div className="date-presets" aria-label="קיצורי תאריך מהירים">
              {COMPOSER_DATE_PRESETS.map((p) => {
                const active = nextContactDate === applyDatePreset(p.offset);
                return (
                  <button
                    key={p.offset}
                    type="button"
                    className={`chip-btn${active ? " on" : ""}`}
                    aria-pressed={active}
                    onClick={() => setNextContactDate(applyDatePreset(p.offset))}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </form>

      <div className="timeline-filters" role="group" aria-label="סינון ציר זמן">
        {FILTER_OPTIONS.map((opt) => (
          <button
            key={opt.key}
            type="button"
            className={`tl-filter-chip${filter === opt.key ? " on" : ""}`}
            aria-pressed={filter === opt.key}
            onClick={() => setFilter(opt.key)}
          >
            <span>{opt.label}</span>
            {filterCounts[opt.key] > 0 && (
              <span className="tl-filter-count">{filterCounts[opt.key]}</span>
            )}
          </button>
        ))}
      </div>

      <div className="timeline-feed">
        {loading && items.length === 0 ? (
          <div className="tl-skeleton-list" aria-busy="true" aria-label="טוען ציר זמן">
            {[1, 2, 3].map((idx) => (
              <div key={idx} className="tl-skeleton">
                <span className="skeleton-block sk-dot" />
                <div className="tl-skeleton-card">
                  <div className="skeleton-block sk-line-sm" />
                  <div className="skeleton-block sk-line-lg" />
                </div>
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="tl-empty tl-error">
            <span>לא ניתן לטעון את ציר הזמן</span>
            <button type="button" className="ghost" onClick={() => void onRefresh()}>
              נסה שוב
            </button>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="tl-empty">
            {items.length === 0
              ? "עדיין אין פעילות ללקוח זה. הוסף הערה, שיחת טלפון או הצעת מחיר למעלה."
              : "אין פריטים התואמים לסינון הנבחר."}
          </div>
        ) : (
          <ol className="tl-list">
            {filteredItems.map((item) => {
              if (item.item_type === "performance") {
                const p = item.performance;
                const statusMeta = PERFORMANCE_STATUS_META[p.status];
                const title = performanceTitle(p, products);
                return (
                  <li
                    key={`perf-${p.id}`}
                    className={`tl-item tl-performance ${statusMeta.toneClass}`}
                  >
                    <div className="tl-dot">
                      <Icon name="music" size={14} />
                    </div>
                    <div className="tl-card">
                      <div className="tl-card-head">
                        <span className="tl-kind-label">{title}</span>
                        <span className={`perf-status-pill ${statusMeta.toneClass}`}>
                          {statusMeta.label}
                        </span>
                        {p.price_ils !== null && (
                          <span className="tl-amount-pill tabular-nums">
                            {fmtCurrencyIls(p.price_ils)}
                          </span>
                        )}
                        {onEditPerformance && (
                          <div className="tl-item-actions">
                            <button
                              type="button"
                              className="tl-icon-btn"
                              title="ערוך הופעה"
                              aria-label={`ערוך הופעה (${title})`}
                              onClick={() => onEditPerformance(p)}
                            >
                              <Icon name="pencil" size={13} />
                            </button>
                          </div>
                        )}
                      </div>
                      <div className="tl-perf-meta tabular-nums">
                        <span>
                          <Icon name="calendar" size={13} />
                          <span>{fmtDateWithWeekday(p.event_date)}</span>
                          {p.event_time && <span> · {p.event_time}</span>}
                        </span>
                        {p.location && (
                          <span>
                            <Icon name="map-pin" size={13} />
                            <span>{p.location}</span>
                          </span>
                        )}
                      </div>
                      {p.notes && <div className="tl-body">{p.notes}</div>}
                    </div>
                  </li>
                );
              }

              if (item.item_type === "message") {
                const m = item.message;
                const ch = CHANNEL_META[m.channel];
                const expanded = expandedMessages.has(m.id);
                const hasBody = Boolean(m.body?.trim());
                const dirLabel =
                  m.channel === "whatsapp" && m.direction ? DIRECTION_LABELS[m.direction] : "";
                const deliveryLabel =
                  m.channel === "whatsapp" && m.delivery_status
                    ? DELIVERY_STATUS_LABELS[m.delivery_status]
                    : "";
                const showDeliveryPill =
                  Boolean(deliveryLabel) &&
                  m.mode !== "simulated" &&
                  m.direction !== "inbound";
                const pillLabel = showDeliveryPill ? deliveryLabel : MODE_LABELS[m.mode];
                const pillTone = showDeliveryPill
                  ? m.delivery_status === "failed"
                    ? "mode-failed"
                    : m.delivery_status === "read" || m.delivery_status === "delivered"
                      ? "mode-sent"
                      : "mode-opened"
                  : `mode-${m.mode}`;
                return (
                  <li key={`msg-${m.id}`} className={`tl-item tl-message tl-ch-${m.channel}`}>
                    <div className="tl-dot">
                      <Icon name={ch.icon} size={14} />
                    </div>
                    <div className="tl-card">
                      <div className="tl-card-head">
                        <span className="tl-kind-label">{ch.label}</span>
                        {dirLabel && (
                          <span className={`tl-dir-pill dir-${m.direction}`}>{dirLabel}</span>
                        )}
                        {m.direction !== "inbound" && (
                          <span className={`tl-mode-pill ${pillTone}`}>{pillLabel}</span>
                        )}
                        <time className="tl-time" dir="ltr">
                          {fmtDateTime(m.sent_at)}
                        </time>
                      </div>
                      {m.subject && <div className="tl-msg-subject">{m.subject}</div>}
                      {m.error && <div className="tl-msg-error">{m.error}</div>}
                      {hasBody && (
                        <>
                          {expanded ? (
                            <div className="tl-msg-body">{m.body}</div>
                          ) : (
                            <div className="tl-msg-preview">{m.body}</div>
                          )}
                          <button
                            type="button"
                            className="tl-expand-btn"
                            aria-expanded={expanded}
                            onClick={() => toggleMessageExpanded(m.id)}
                          >
                            <span>{expanded ? "הסתר תוכן" : "הצג תוכן מלא"}</span>
                            <Icon
                              name="chevron-down"
                              size={13}
                              className={expanded ? "rotated" : ""}
                            />
                          </button>
                        </>
                      )}
                    </div>
                  </li>
                );
              }

              const a = item.activity;
              const isManual = isManualActivityKind(a.kind);
              const isEditingThis = editingActivityId === a.id;
              const kindLabel = ACTIVITY_KIND_LABELS[a.kind];

              if (!isManual) {
                return (
                  <li key={`act-${a.id}`} className="tl-item tl-system">
                    <div className="tl-dot tl-dot-system">
                      <Icon name="history" size={13} />
                    </div>
                    <div className="tl-system-row">
                      <span className="tl-system-text">{a.content}</span>
                      <time className="tl-time" dir="ltr">
                        {fmtDateTime(a.created_at)}
                      </time>
                    </div>
                  </li>
                );
              }

              return (
                <li key={`act-${a.id}`} className={`tl-item tl-manual tl-kind-${a.kind}`}>
                  <div className="tl-dot">
                    <Icon name={activityIcon(a.kind)} size={14} />
                  </div>
                  <div className="tl-card">
                    {isEditingThis ? (
                      <div
                        className="tl-edit-box"
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            e.preventDefault();
                            e.stopPropagation();
                            cancelEditActivity();
                          }
                        }}
                      >
                        <div className="tl-edit-row">
                          <select
                            aria-label="סוג פעילות לעריכה"
                            value={editKind}
                            onChange={(e) => {
                              setEditKind(e.target.value as ManualActivityKind);
                              setEditAmountError(null);
                            }}
                          >
                            {MANUAL_ACTIVITY_KINDS.map((k) => (
                              <option key={k} value={k}>
                                {MANUAL_KIND_META[k].label}
                              </option>
                            ))}
                          </select>
                          {editKind === "quote" && (
                            <input
                              type="number"
                              min={0}
                              step="any"
                              dir="ltr"
                              placeholder="סכום (₪)"
                              aria-label="סכום הצעה לעריכה"
                              aria-invalid={editAmountError ? "true" : undefined}
                              value={editAmount}
                              onChange={(e) => {
                                setEditAmount(e.target.value);
                                if (editAmountError) setEditAmountError(null);
                              }}
                            />
                          )}
                        </div>
                        {editAmountError && <span className="field-error">{editAmountError}</span>}
                        <textarea
                          rows={3}
                          aria-label="עריכת תוכן פעילות"
                          value={editContent}
                          onChange={(e) => setEditContent(e.target.value)}
                        />
                        <div className="tl-edit-actions">
                          <button
                            type="button"
                            className="ghost"
                            disabled={savingEdit}
                            onClick={cancelEditActivity}
                          >
                            ביטול
                          </button>
                          <button
                            type="button"
                            className="primary"
                            disabled={!editContent.trim() || savingEdit}
                            onClick={() => void handleSaveEdit(a.id)}
                          >
                            {savingEdit ? "שומר…" : "שמור"}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="tl-card-head">
                          <span className="tl-kind-label">{kindLabel}</span>
                          {a.amount_ils !== null && (
                            <span className="tl-amount-pill">{fmtCurrencyIls(a.amount_ils)}</span>
                          )}
                          <span className="tl-time-wrap">
                            <time className="tl-time" dir="ltr">
                              {fmtDateTime(a.created_at)}
                            </time>
                            {a.updated_at && <span className="tl-edited">נערך</span>}
                          </span>
                          <div className="tl-item-actions">
                            <button
                              type="button"
                              className="tl-icon-btn"
                              title="ערוך פעילות"
                              aria-label={`ערוך פעילות (${kindLabel})`}
                              onClick={() => startEditActivity(a)}
                            >
                              <Icon name="pencil" size={13} />
                            </button>
                            <button
                              type="button"
                              className="tl-icon-btn danger-hover"
                              title="מחק פעילות"
                              aria-label={`מחק פעילות (${kindLabel})`}
                              disabled={deletingId === a.id}
                              onClick={() => void handleDeleteActivity(a)}
                            >
                              <Icon name="trash" size={13} />
                            </button>
                          </div>
                        </div>
                        <div className="tl-body">{a.content}</div>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </div>
  );
}
