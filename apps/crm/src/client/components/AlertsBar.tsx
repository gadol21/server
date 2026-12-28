import type { NotificationItem } from "../../shared/types.js";
import type { IconName } from "../icons.js";
import { Icon } from "./Icon.js";

export interface AlertsBarProps {
  notifications: readonly NotificationItem[];
  onDismiss: (id: number) => void;
  onOpenCalendarLessons?: () => void;
}

function humanizeNotificationText(text: string): string {
  // Soften contradictory simulated-mode copy so non-technical users immediately understand nothing was sent.
  if (text.includes("מצב הדגמה") && text.startsWith("נשלח מייל מעקב")) {
    return text.replace(/^נשלח מייל מעקב/, "תזכורת מעקב (מצב תרגול – לא נשלח בפועל):");
  }
  return text;
}

export function AlertsBar({ notifications, onDismiss, onOpenCalendarLessons }: AlertsBarProps) {
  if (notifications.length === 0) return null;

  return (
    <section id="alerts" aria-label="התראות">
      {notifications.map((n) => {
        const iconName: IconName =
          n.kind === "error" || n.kind === "sumit_refund" || n.kind === "calendar_lesson_review"
            ? "alert-triangle"
            : n.kind === "followup_manual"
              ? "phone"
              : n.kind === "calendar_sync" || n.kind === "calendar_warning"
                ? "calendar"
                : "bell";
        const kindClass =
          n.kind === "followup_manual" ||
          n.kind === "sumit_refund" ||
          n.kind === "calendar_warning" ||
          n.kind === "calendar_lesson_review"
            ? "manual"
            : n.kind === "error"
              ? "error"
              : "";

        return (
          <div
            key={n.id}
            className={kindClass ? `alert ${kindClass}` : "alert"}
            role={n.kind === "error" ? "alert" : "status"}
          >
            <span className="alert-icon">
              <Icon name={iconName} size={17} />
            </span>
            <span className="alert-text">{humanizeNotificationText(n.text)}</span>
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
              <button type="button" onClick={() => onDismiss(n.id)}>
                הבנתי
              </button>
            </div>
          </div>
        );
      })}
    </section>
  );
}
