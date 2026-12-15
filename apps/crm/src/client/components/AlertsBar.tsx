import type { NotificationItem } from "../../shared/types.js";
import type { IconName } from "../icons.js";
import { Icon } from "./Icon.js";

export interface AlertsBarProps {
  notifications: readonly NotificationItem[];
  onDismiss: (id: number) => void;
}

export function AlertsBar({ notifications, onDismiss }: AlertsBarProps) {
  if (notifications.length === 0) return null;

  return (
    <section id="alerts" aria-label="התראות">
      {notifications.map((n) => {
        const iconName: IconName =
          n.kind === "error"
            ? "alert-triangle"
            : n.kind === "followup_manual"
              ? "phone"
              : "bell";
        const kindClass =
          n.kind === "followup_manual" ? "manual" : n.kind === "error" ? "error" : "";

        return (
          <div key={n.id} className={kindClass ? `alert ${kindClass}` : "alert"}>
            <span className="alert-icon">
              <Icon name={iconName} size={17} />
            </span>
            <span>{n.text}</span>
            <button type="button" onClick={() => onDismiss(n.id)}>
              הבנתי
            </button>
          </div>
        );
      })}
    </section>
  );
}
