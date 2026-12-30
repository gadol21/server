import { useState } from "react";
import type { NotificationItem, NotificationKind } from "../../shared/types.js";
import type { IconName } from "../icons.js";
import { Icon } from "./Icon.js";

export interface AlertsBarProps {
  notifications: readonly NotificationItem[];
  onDismiss: (id: number) => void;
  onDismissAll?: () => void | Promise<void>;
  onOpenCalendarLessons?: () => void;
  onOpenSumitReceipts?: () => void;
}

type AlertTone = "error" | "warn" | "info";

function humanizeNotificationText(text: string): string {
  // Soften contradictory simulated-mode copy so non-technical users immediately understand nothing was sent.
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

export function AlertsBar({
  notifications,
  onDismiss,
  onDismissAll,
  onOpenCalendarLessons,
  onOpenSumitReceipts,
}: AlertsBarProps) {
  const [expanded, setExpanded] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);

  if (notifications.length === 0) return null;

  // Surface errors and action-required alerts ahead of informational notices while keeping newest-first within each tier.
  const sorted = [...notifications].sort(
    (a, b) => priorityForKind(a.kind) - priorityForKind(b.kind),
  );
  const isMultiple = sorted.length > 1;
  const panelTone: AlertTone = sorted.some((n) => toneForKind(n.kind) === "error")
    ? "error"
    : sorted.some((n) => toneForKind(n.kind) === "warn")
      ? "warn"
      : "info";

  const visible = isMultiple && !expanded ? sorted.slice(0, 1) : sorted;
  const hiddenCount = sorted.length - visible.length;

  const handleDismissAll = async () => {
    if (!onDismissAll || clearingAll) return;
    setClearingAll(true);
    try {
      await onDismissAll();
    } finally {
      setClearingAll(false);
    }
  };

  return (
    <section
      id="alerts"
      aria-label="התראות"
      className={`alerts-panel alerts-tone-${panelTone}${isMultiple ? " is-multiple" : " is-single"}`}
    >
      {isMultiple && (
        <div className="alerts-panel-head">
          <div className="alerts-panel-title">
            <Icon name={panelTone === "error" ? "alert-triangle" : "bell"} size={15} />
            <span>התראות</span>
            <span className="alerts-count-badge tabular-nums">{sorted.length}</span>
          </div>
          <div className="alerts-panel-controls">
            <button
              type="button"
              className="alerts-toggle-btn"
              aria-expanded={expanded}
              aria-controls="alertsList"
              onClick={() => setExpanded((prev) => !prev)}
            >
              <span>{expanded ? "כווץ" : `הצג עוד ${hiddenCount}`}</span>
              <Icon
                name="chevron-down"
                size={14}
                className={expanded ? "icon-rotated-180" : ""}
              />
            </button>
            {onDismissAll && (
              <button
                type="button"
                className="alerts-clear-all-btn"
                disabled={clearingAll}
                onClick={() => void handleDismissAll()}
              >
                {clearingAll ? "מנקה…" : "נקה הכל"}
              </button>
            )}
          </div>
        </div>
      )}

      <div
        id="alertsList"
        className={isMultiple && expanded ? "alerts-list is-expanded" : "alerts-list"}
      >
        {visible.map((n) => {
          const tone = toneForKind(n.kind);
          const kindClass = tone === "warn" ? "manual" : tone === "error" ? "error" : "";

          return (
            <div
              key={n.id}
              className={kindClass ? `alert ${kindClass}` : "alert"}
              role={n.kind === "error" ? "alert" : "status"}
            >
              <div className="alert-body">
                <span className={`alert-icon alert-icon-${tone}`}>
                  <Icon name={iconForKind(n.kind)} size={16} />
                </span>
                <span className="alert-text">{humanizeNotificationText(n.text)}</span>
              </div>
              <div className="alert-actions">
                {n.kind === "calendar_lesson_review" && onOpenCalendarLessons && (
                  <button
                    type="button"
                    className="alert-action-primary"
                    onClick={onOpenCalendarLessons}
                  >
                    תקן וצור שיעור
                  </button>
                )}
                {(n.kind === "sumit_review" || n.kind === "sumit_refund") &&
                  onOpenSumitReceipts && (
                    <button
                      type="button"
                      className="alert-action-primary"
                      onClick={onOpenSumitReceipts}
                    >
                      בדוק קבלות
                    </button>
                  )}
                <button
                  type="button"
                  className="alert-dismiss-btn"
                  onClick={() => onDismiss(n.id)}
                >
                  הבנתי
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
