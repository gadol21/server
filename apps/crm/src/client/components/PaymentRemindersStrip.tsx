import { useState } from "react";
import type { PaymentReminderItem } from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import { fmtCurrencyIls, fmtDayMonth } from "../dateUtils.js";
import { Icon } from "./Icon.js";
import { useToast } from "./Toast.js";

export interface PaymentRemindersStripProps {
  reminders: readonly PaymentReminderItem[];
  incomeSheetConfigured?: boolean;
  onUpdated: () => Promise<void>;
  onOpenCustomer?: (customerId: number) => void;
}

export function PaymentRemindersStrip({
  reminders,
  incomeSheetConfigured = false,
  onUpdated,
  onOpenCustomer,
}: PaymentRemindersStripProps) {
  const toast = useToast();
  const [busyId, setBusyId] = useState<number | null>(null);

  if (reminders.length === 0) return null;

  const handleSendWhatsapp = async (item: PaymentReminderItem) => {
    if (!item.whatsapp_url) {
      toast("לתלמיד/ה אין מספר טלפון תקין לוואטסאפ", "error");
      return;
    }
    window.open(item.whatsapp_url, "_blank", "noopener,noreferrer");
    setBusyId(item.performance_id);
    try {
      await api("POST", `/api/payment-reminders/${item.performance_id}/sent`, {
        phase: item.phase,
      });
      toast(
        item.payment_link.trim()
          ? `תזכורת התשלום ל${item.customer_name} נפתחה בוואטסאפ`
          : `תזכורת התשלום ל${item.customer_name} נפתחה בוואטסאפ (שימי לב: לא הוגדר קישור תשלום בהגדרות המוצר)`,
      );
      await onUpdated();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkPaid = async (item: PaymentReminderItem) => {
    setBusyId(item.performance_id);
    try {
      const updated = await api<{ sheet_warning?: string }>(
        "PUT",
        `/api/performances/${item.performance_id}/payment`,
        {
          payment_status: "paid",
          payment_source: "manual",
        },
      );
      if (updated.sheet_warning) {
        toast(`${item.customer_name} סומן/ה כשולם ב-CRM, אך ${updated.sheet_warning}`, "error");
      } else {
        toast(
          incomeSheetConfigured
            ? `${item.customer_name} סומן/ה כשולם (עודכן גם באקסל הכנסות)`
            : `${item.customer_name} סומן/ה כשולם`,
          "success",
        );
      }
      await onUpdated();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setBusyId(null);
    }
  };

  const handleDismiss = async (item: PaymentReminderItem) => {
    setBusyId(item.performance_id);
    try {
      await api("POST", `/api/payment-reminders/${item.performance_id}/dismiss`);
      toast("התזכורת נדחתה");
      await onUpdated();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section
      className="payment-reminders-strip"
      aria-label="תזכורות תשלום ממתינות"
    >
      <div className="payment-reminders-head">
        <div className="payment-reminders-title">
          <Icon name="bell" size={16} />
          <span>תזכורות תשלום ({reminders.length})</span>
        </div>
        <span className="payment-reminders-sub">
          לפני או אחרי שיעור שטרם שולם — שליחה בלחיצה אחת בוואטסאפ
        </span>
      </div>

      <div className="payment-reminders-list">
        {reminders.map((item) => {
          const isBusy = busyId === item.performance_id;
          const phaseLabel = item.phase === "before" ? "מחר" : "לאחר שיעור";
          return (
            <div key={`${item.performance_id}-${item.phase}`} className="payment-reminder-row">
              <div className="payment-reminder-info">
                <span
                  className={
                    item.phase === "after"
                      ? "reminder-phase-pill phase-after"
                      : "reminder-phase-pill phase-before"
                  }
                >
                  {phaseLabel}
                </span>
                {onOpenCustomer ? (
                  <button
                    type="button"
                    className="link-inline reminder-customer-link"
                    onClick={() => onOpenCustomer(item.customer_id)}
                  >
                    <strong>{item.customer_name}</strong>
                  </button>
                ) : (
                  <strong>{item.customer_name}</strong>
                )}
                <span className="reminder-meta tabular-nums">
                  {item.event_title} · {fmtDayMonth(item.event_date)}
                  {item.event_time ? ` ${item.event_time}` : ""}
                  {item.price_ils !== null ? ` · ${fmtCurrencyIls(item.price_ils)}` : ""}
                </span>
              </div>

              <div className="payment-reminder-actions">
                <button
                  type="button"
                  className="btn-wa-sm"
                  disabled={isBusy}
                  onClick={() => void handleSendWhatsapp(item)}
                >
                  <Icon name="whatsapp" size={14} />
                  <span>תזכורת וואטסאפ</span>
                </button>
                <button
                  type="button"
                  className="ghost btn-sm"
                  disabled={isBusy}
                  onClick={() => void handleMarkPaid(item)}
                >
                  <Icon name="check-circle" size={14} />
                  <span>סמן כשולם</span>
                </button>
                <button
                  type="button"
                  className="ghost btn-sm muted-btn"
                  disabled={isBusy}
                  onClick={() => void handleDismiss(item)}
                >
                  <span>דלג</span>
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
