import { useEffect, useId, useRef, useState } from "react";
import { isPaymentRequestDoc } from "../../shared/pendingReceipts.js";
import type {
  CalendarLessonImportRecord,
  NotificationItem,
  NotificationKind,
  SumitReceiptRecord,
} from "../../shared/types.js";
import type { IconName } from "../icons.js";
import { registerOpenModal, unregisterOpenModal } from "../modalStack.js";
import { Icon } from "./Icon.js";

export interface InboxSheetProps {
  open: boolean;
  notifications: readonly NotificationItem[];
  pendingSumitReceipts: readonly SumitReceiptRecord[];
  pendingCalendarLessons: readonly CalendarLessonImportRecord[];
  googleCalendarConfigured?: boolean;
  onClose: () => void;
  onDismissNotification: (id: number) => void;
  onDismissAllNotifications: () => void | Promise<void>;
  onOpenSumitReceipts: () => void;
  onOpenCalendarLessons: () => void;
}

type AlertTone = "error" | "warn" | "info";

function humanizeNotificationText(text: string): string {
  if (text.includes("מצב הדגמה") && text.startsWith("נשלח מייל מעקב")) {
    return text.replace(/^נשלח מייל מעקב/, "תזכורת מעקב (מצב תרגול – לא נשלח בפועל):");
  }
  return text;
}

function toneForKind(kind: NotificationKind): AlertTone {
  if (kind === "error") return "error";
  if (
    kind === "followup_manual" ||
    kind === "sumit_refund" ||
    kind === "sumit_review" ||
    kind === "calendar_warning" ||
    kind === "calendar_lesson_review"
  ) {
    return "warn";
  }
  return "info";
}

function priorityForKind(kind: NotificationKind): number {
  const tone = toneForKind(kind);
  if (tone === "error") return 0;
  if (tone === "warn") return 1;
  return 2;
}

function iconForKind(kind: NotificationKind): IconName {
  switch (kind) {
    case "error":
    case "sumit_refund":
    case "calendar_lesson_review":
      return "alert-triangle";
    case "sumit_review":
    case "sumit_matched":
      return "receipt";
    case "followup_manual":
      return "phone";
    case "calendar_sync":
    case "calendar_warning":
      return "calendar";
    default:
      return "bell";
  }
}

export function countInboxItems(
  pendingSumitCount: number,
  pendingCalendarLessonsCount: number,
  notifications: readonly NotificationItem[],
): number {
  // Avoid double-counting notifications that mirror already-counted pending receipts or calendar imports.
  const standaloneNotifications = notifications.filter((n) => {
    if (pendingSumitCount > 0 && n.kind === "sumit_review") return false;
    if (pendingCalendarLessonsCount > 0 && n.kind === "calendar_lesson_review") return false;
    return true;
  }).length;
  return pendingSumitCount + pendingCalendarLessonsCount + standaloneNotifications;
}

export function InboxSheet({
  open,
  notifications,
  pendingSumitReceipts,
  pendingCalendarLessons,
  googleCalendarConfigured = false,
  onClose,
  onDismissNotification,
  onDismissAllNotifications,
  onOpenSumitReceipts,
  onOpenCalendarLessons,
}: InboxSheetProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [clearingAll, setClearingAll] = useState(false);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open) {
      if (!dlg.open) {
        if (typeof dlg.showModal === "function") {
          dlg.showModal();
        } else {
          dlg.setAttribute("open", "");
        }
      }
      registerOpenModal(dlg);
      return () => {
        unregisterOpenModal(dlg);
      };
    } else if (dlg.open) {
      if (typeof dlg.close === "function") {
        dlg.close();
      } else {
        dlg.removeAttribute("open");
      }
    }
    unregisterOpenModal(dlg);
  }, [open]);

  if (!open) return null;

  const sortedNotifications = [...notifications].sort(
    (a, b) => priorityForKind(a.kind) - priorityForKind(b.kind),
  );
  const totalCount = countInboxItems(
    pendingSumitReceipts.length,
    pendingCalendarLessons.length,
    notifications,
  );

  const handleClearAll = async () => {
    if (clearingAll) return;
    setClearingAll(true);
    try {
      await onDismissAllNotifications();
    } finally {
      setClearingAll(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      id="inboxSheetDialog"
      className="inbox-sheet-dialog"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClose={() => {
        if (dialogRef.current) unregisterOpenModal(dialogRef.current);
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      <div className="inbox-sheet-shell">
        <div className="inbox-sheet-handle" aria-hidden="true" />
        <header className="inbox-sheet-head">
          <div className="inbox-sheet-title-wrap">
            <Icon name="inbox" size={18} />
            <h2 id={titleId}>
              {totalCount > 0 ? `דרוש טיפול (${totalCount})` : "תיבת טיפול והתראות"}
            </h2>
          </div>
          <button
            type="button"
            className="icon-close"
            aria-label="סגור תיבת טיפול"
            onClick={onClose}
          >
            <Icon name="x" size={18} />
          </button>
        </header>

        <div className="inbox-sheet-body">
          {pendingSumitReceipts.length > 0 && (() => {
            const prCount = pendingSumitReceipts.filter((r) => isPaymentRequestDoc(r)).length;
            const receiptCount = pendingSumitReceipts.length - prCount;
            const headline =
              prCount > 0 && receiptCount === 0
                ? prCount === 1
                  ? "דרישת תשלום אחת ממתינה לאישור"
                  : `${prCount} דרישות תשלום ממתינות לאישור`
                : prCount > 0
                  ? `${pendingSumitReceipts.length} קבלות ודרישות תשלום ממתינות לאישור`
                  : pendingSumitReceipts.length === 1
                    ? "קבלה אחת ממתינה לאישור"
                    : `${pendingSumitReceipts.length} קבלות ממתינות לאישור`;
            return (
              <div className="inbox-action-card is-warn">
                <div className="inbox-action-icon is-warn">
                  <Icon name="receipt" size={17} />
                </div>
                <div className="inbox-action-main">
                  <strong>{headline}</strong>
                  <span>התאמה ושיוך לשיעורים והופעות</span>
                </div>
                <button
                  type="button"
                  className="primary btn-sm"
                  onClick={() => {
                    onClose();
                    onOpenSumitReceipts();
                  }}
                >
                  בדוק קבלות
                </button>
              </div>
            );
          })()}

          {pendingCalendarLessons.length > 0 && (
            <div className="inbox-action-card is-warn">
              <div className="inbox-action-icon is-warn">
                <Icon name="calendar" size={17} />
              </div>
              <div className="inbox-action-main">
                <strong>
                  {pendingCalendarLessons.length === 1
                    ? "שיעור אחד מיומן Google להשלמה"
                    : `${pendingCalendarLessons.length} שיעורים מיומן Google להשלמה`}
                </strong>
                <span>{pendingCalendarLessons[0]?.event_summary}</span>
              </div>
              <button
                type="button"
                className="primary btn-sm"
                onClick={() => {
                  onClose();
                  onOpenCalendarLessons();
                }}
              >
                השלם וצור שיעור
              </button>
            </div>
          )}

          {sortedNotifications.length > 0 && (
            <div className="inbox-notif-section">
              <div className="inbox-section-head">
                <span className="inbox-section-label">התראות מערכת ({sortedNotifications.length})</span>
                {sortedNotifications.length > 1 && (
                  <button
                    type="button"
                    className="link-inline"
                    disabled={clearingAll}
                    onClick={() => void handleClearAll()}
                  >
                    {clearingAll ? "מנקה…" : "נקה הכל"}
                  </button>
                )}
              </div>

              <div className="inbox-notif-list">
                {sortedNotifications.map((n) => {
                  const tone = toneForKind(n.kind);
                  return (
                    <div
                      key={n.id}
                      className={`inbox-notif-row is-${tone}`}
                      role={n.kind === "error" ? "alert" : "status"}
                    >
                      <span className={`alert-icon alert-icon-${tone}`}>
                        <Icon name={iconForKind(n.kind)} size={15} />
                      </span>
                      <span className="inbox-notif-text">{humanizeNotificationText(n.text)}</span>
                      <div className="inbox-notif-actions">
                        {n.kind === "calendar_lesson_review" && (
                          <button
                            type="button"
                            className="ghost btn-sm"
                            onClick={() => {
                              onClose();
                              onOpenCalendarLessons();
                            }}
                          >
                            תקן וצור שיעור
                          </button>
                        )}
                        {(n.kind === "sumit_review" || n.kind === "sumit_refund") && (
                          <button
                            type="button"
                            className="ghost btn-sm"
                            onClick={() => {
                              onClose();
                              onOpenSumitReceipts();
                            }}
                          >
                            בדוק קבלות
                          </button>
                        )}
                        <button
                          type="button"
                          className="ghost btn-sm"
                          onClick={() => onDismissNotification(n.id)}
                        >
                          הבנתי
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {totalCount === 0 && (
            <div className="inbox-empty-state">
              <span className="inbox-empty-icon">
                <Icon name="check-circle" size={24} />
              </span>
              <strong>הכל מטופל</strong>
              <span>אין כרגע קבלות ממתינות, שיעורים להשלמה או התראות פתוחות.</span>
            </div>
          )}

          {/* Always-available direct shortcuts so receipts & calendar imports remain 1 tap away even at 0 */}
          <div className="inbox-quick-links">
            <button
              type="button"
              className="inbox-quick-link"
              onClick={() => {
                onClose();
                onOpenSumitReceipts();
              }}
            >
              <Icon name="receipt" size={16} />
              <span>קבלות והתאמות / הוספת קבלה ידנית</span>
              <Icon name="chevron-left" size={15} />
            </button>
            {(googleCalendarConfigured || pendingCalendarLessons.length > 0) && (
              <button
                type="button"
                className="inbox-quick-link"
                onClick={() => {
                  onClose();
                  onOpenCalendarLessons();
                }}
              >
                <Icon name="calendar" size={16} />
                <span>שיעורים מיומן Google</span>
                <Icon name="chevron-left" size={15} />
              </button>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}
