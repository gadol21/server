import type { NotificationItem } from "../../shared/types.js";
import type { IconName } from "../icons.js";
import { Icon } from "./Icon.js";

export interface AlertsBarProps {
  notifications: readonly NotificationItem[];
  onDismiss: (id: number) => void;
}

function humanizeNotificationText(text: string): string {
  // Soften contradictory simulated-mode copy so non-technical users immediately understand nothing was sent.
  if (text.includes("מצב הדגמה") && text.startsWith("נשלח מייל מעקב")) {
    return text.replace(/^נשלח מייל מעקב/, "תזכורת מעקב (מצב תרגול – לא נשלח בפועל):");
  }
  return text;
}

/** Isolates LTR identifiers/quoted template names/language codes inside RTL Hebrew alert text. */
function renderBidiSafeAlertText(text: string) {
  const parts = text.split(/("[^"]+"|\([a-zA-Z0-9_-]{2,16}\)|[A-Za-z][A-Za-z0-9_.-]{2,})/g);
  return parts.map((part, i) => {
    if (!part) return null;
    if (/^("[^"]+"|\([a-zA-Z0-9_-]{2,16}\)|[A-Za-z][A-Za-z0-9_.-]{2,})$/.test(part)) {
      return (
        <bdi key={i} dir="ltr">
          {part}
        </bdi>
      );
    }
    return part;
  });
}

export function AlertsBar({ notifications, onDismiss }: AlertsBarProps) {
  if (notifications.length === 0) return null;

  return (
    <section id="alerts" aria-label="התראות">
      {notifications.map((n) => {
        const iconName: IconName =
          n.kind === "error" || n.kind === "sumit_refund" || n.kind === "whatsapp_warning"
            ? "alert-triangle"
            : n.kind === "followup_manual"
              ? "phone"
              : n.kind === "calendar_sync" || n.kind === "calendar_warning"
                ? "calendar"
                : n.kind === "whatsapp_sent"
                  ? "whatsapp"
                  : "bell";
        const kindClass =
          n.kind === "followup_manual" ||
          n.kind === "sumit_refund" ||
          n.kind === "calendar_warning" ||
          n.kind === "whatsapp_warning"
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
            <span className="alert-text">
              {renderBidiSafeAlertText(humanizeNotificationText(n.text))}
            </span>
            <button type="button" onClick={() => onDismiss(n.id)}>
              הבנתי
            </button>
          </div>
        );
      })}
    </section>
  );
}
