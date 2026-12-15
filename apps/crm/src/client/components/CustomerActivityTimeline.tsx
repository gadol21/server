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
  type MessageMode,
} from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import { fmtCurrencyIls, fmtDateFull, fmtDateTime } from "../dateUtils.js";
import { applyDatePreset } from "../filters.js";
import type { IconName } from "../icons.js";
import { Icon } from "./Icon.js";
import { useToast } from "./Toast.js";

export type TimelineFilter = "all" | "notes_calls" | "messages" | "quotes" | "changes";

export interface CustomerActivityTimelineProps {
  customerId: number;
  items: readonly CustomerTimelineItem[];
  loading: boolean;
  error: boolean;
  /** External trigger (e.g. clicking "Call" in the drawer header) to preselect a kind and focus the composer. */
  focusRequest?: { kind: ManualActivityKind; nonce: number } | null;
  onRefresh: () => Promise<void>;
  onCustomerUpdated: (customer: Customer) => void;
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

const COMPOSER_DATE_PRESETS: ReadonlyArray<{ offset: string; label: string }> = [
  { offset: "3d", label: "+3 ימים" },
  { offset: "7d", label: "+שבוע" },
  { offset: "1m", label: "+חודש" },
  { offset: "3m", label: "+3 חודשים" },
];

const FILTER_OPTIONS: ReadonlyArray<{ key: TimelineFilter; label: string }> = [
  { key: "all", label: "הכל" },
  { key: "notes_calls", label: "שיחות והערות" },
  { key: "messages", label: "הודעות" },
  { key: "quotes", label: "הצעות מחיר" },
  { key: "changes", label: "שינויים" },
];

function matchesFilter(item: CustomerTimelineItem, filter: TimelineFilter): boolean {
  if (filter === "all") return true;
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

export function CustomerActivityTimeline({
  customerId,
  items,
  loading,
  error,
  focusRequest,
  onRefresh,
  onCustomerUpdated,
}: CustomerActivityTimelineProps) {
  const toast = useToast();
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const [kind, setKind] = useState<ManualActivityKind>("note");
  const [content, setContent] = useState("");
  const [amountIls, setAmountIls] = useState("");
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [nextContactDate, setNextContactDate] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const [filter, setFilter] = useState<TimelineFilter>("all");
  const [expandedMessages, setExpandedMessages] = useState<Set<number>>(() => new Set());

  const [editingActivityId, setEditingActivityId] = useState<number | null>(null);
  const [editKind, setEditKind] = useState<ManualActivityKind>("note");
  const [editContent, setEditContent] = useState("");
  const [editAmount, setEditAmount] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  // Reset composer and local UI state when switching to a different customer
  useEffect(() => {
    setKind("note");
    setContent("");
    setAmountIls("");
    setShowDatePicker(false);
    setNextContactDate("");
    setFilter("all");
    setExpandedMessages(new Set());
    setEditingActivityId(null);
  }, [customerId]);

  // Honor external focus requests (e.g. clicking "Call" in the drawer header)
  useEffect(() => {
    if (!focusRequest) return;
    setKind(focusRequest.kind);
    queueMicrotask(() => textareaRef.current?.focus());
  }, [focusRequest]);

  const filterCounts = useMemo(() => {
    const counts: Record<TimelineFilter, number> = {
      all: items.length,
      notes_calls: 0,
      messages: 0,
      quotes: 0,
      changes: 0,
    };
    for (const item of items) {
      if (item.item_type === "message") {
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

  const handleSubmit = async (e?: FormEvent) => {
    e?.preventDefault();
    const trimmed = content.trim();
    if (!trimmed || submitting) return;

    const payload: Record<string, unknown> = {
      kind,
      content: trimmed,
    };
    if (kind === "quote" && amountIls.trim() !== "") {
      payload.amount_ils = Number(amountIls);
    }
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
      setNextContactDate("");
      setShowDatePicker(false);
      onCustomerUpdated(res.customer);
      toast(
        nextContactDate
          ? `${MANUAL_KIND_META[kind].label} נוספה ותאריך הקשר עודכן`
          : `${MANUAL_KIND_META[kind].label} נוספה לציר הזמן`,
        "success",
      );
      await onRefresh();
    } catch (err) {
      toast(getErrorMessage(err));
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
  };

  const cancelEditActivity = () => {
    setEditingActivityId(null);
    setSavingEdit(false);
  };

  const handleSaveEdit = async (activityId: number) => {
    const trimmed = editContent.trim();
    if (!trimmed || savingEdit) return;
    setSavingEdit(true);
    try {
      await api<CustomerActivity>("PUT", `/api/customers/${customerId}/activities/${activityId}`, {
        kind: editKind,
        content: trimmed,
        amount_ils: editKind === "quote" ? (editAmount.trim() === "" ? null : Number(editAmount)) : null,
      });
      setEditingActivityId(null);
      toast("הפעילות עודכנה", "success");
      await onRefresh();
    } catch (err) {
      toast(getErrorMessage(err));
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteActivity = async (activityId: number) => {
    if (deletingId !== null) return;
    if (!window.confirm("למחוק את הפעילות לצמיתות?")) return;
    setDeletingId(activityId);
    try {
      await api("DELETE", `/api/customers/${customerId}/activities/${activityId}`);
      if (editingActivityId === activityId) setEditingActivityId(null);
      toast("הפעילות נמחקה", "success");
      await onRefresh();
    } catch (err) {
      toast(getErrorMessage(err));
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
      <form className="activity-composer" onSubmit={(e) => void handleSubmit(e)}>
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
                  textareaRef.current?.focus();
                }}
              >
                <Icon name={meta.icon} size={14} />
                <span>{meta.label}</span>
              </button>
            );
          })}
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
                value={amountIls}
                onChange={(e) => setAmountIls(e.target.value)}
              />
            </label>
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

          <button
            type="submit"
            className="primary composer-submit"
            disabled={!content.trim() || submitting}
          >
            <Icon name="send" size={14} />
            <span>הוסף לציר הזמן</span>
          </button>
        </div>

        {showDatePicker && (
          <div className="composer-date-drawer">
            <input
              type="date"
              aria-label="תאריך קשר הבא לעדכון"
              value={nextContactDate}
              onChange={(e) => setNextContactDate(e.target.value)}
            />
            <div className="date-presets" aria-label="קיצורי תאריך מהירים">
              {COMPOSER_DATE_PRESETS.map((p) => (
                <button
                  key={p.offset}
                  type="button"
                  className="chip-btn"
                  onClick={() => setNextContactDate(applyDatePreset(p.offset))}
                >
                  {p.label}
                </button>
              ))}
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

      <div className="timeline-feed" aria-live="polite">
        {loading && items.length === 0 ? (
          <div className="tl-empty">טוען ציר זמן…</div>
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
              if (item.item_type === "message") {
                const m = item.message;
                const ch = CHANNEL_META[m.channel];
                const expanded = expandedMessages.has(m.id);
                const hasBody = Boolean(m.body?.trim());
                return (
                  <li key={`msg-${m.id}`} className={`tl-item tl-message tl-ch-${m.channel}`}>
                    <div className="tl-dot">
                      <Icon name={ch.icon} size={14} />
                    </div>
                    <div className="tl-card">
                      <div className="tl-card-head">
                        <span className="tl-kind-label">{ch.label}</span>
                        <span className={`tl-mode-pill mode-${m.mode}`}>{MODE_LABELS[m.mode]}</span>
                        <time className="tl-time">{fmtDateTime(m.sent_at)}</time>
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

              if (!isManual) {
                return (
                  <li key={`act-${a.id}`} className="tl-item tl-system">
                    <div className="tl-dot tl-dot-system">
                      <Icon name="history" size={13} />
                    </div>
                    <div className="tl-system-row">
                      <span className="tl-system-text">{a.content}</span>
                      <time className="tl-time">{fmtDateTime(a.created_at)}</time>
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
                      <div className="tl-edit-box">
                        <div className="tl-edit-row">
                          <select
                            aria-label="סוג פעילות לעריכה"
                            value={editKind}
                            onChange={(e) => setEditKind(e.target.value as ManualActivityKind)}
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
                              value={editAmount}
                              onChange={(e) => setEditAmount(e.target.value)}
                            />
                          )}
                        </div>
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
                            שמור
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="tl-card-head">
                          <span className="tl-kind-label">{ACTIVITY_KIND_LABELS[a.kind]}</span>
                          {a.amount_ils !== null && (
                            <span className="tl-amount-pill">{fmtCurrencyIls(a.amount_ils)}</span>
                          )}
                          <time className="tl-time">
                            {fmtDateTime(a.created_at)}
                            {a.updated_at ? " · נערך" : ""}
                          </time>
                          <div className="tl-item-actions">
                            <button
                              type="button"
                              className="tl-icon-btn"
                              title="ערוך פעילות"
                              aria-label="ערוך פעילות"
                              onClick={() => startEditActivity(a)}
                            >
                              <Icon name="pencil" size={13} />
                            </button>
                            <button
                              type="button"
                              className="tl-icon-btn danger-hover"
                              title="מחק פעילות"
                              aria-label="מחק פעילות"
                              disabled={deletingId === a.id}
                              onClick={() => void handleDeleteActivity(a.id)}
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
