import { useState } from "react";
import type { PaymentReminderItem } from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import { fmtCurrencyIls, fmtDayMonth } from "../dateUtils.js";
import { Icon } from "./Icon.js";
import { useToast } from "./Toast.js";

export interface PaymentRemindersStripProps {
  reminders: readonly PaymentReminderItem[];
  incomeSheetConfigured?: boolean;
  /** When true (e.g., on All Customers or Archive tabs), starts collapsed to keep the workspace calm */
  compactDefault?: boolean;
  onUpdated: () => Promise<void>;
  onOpenCustomer?: (customerId: number) => void;
  onOpenPaymentWhatsapp?: (item: PaymentReminderItem) => void;
}

const SESSION_COLLAPSE_KEY = "crm_payment_reminders_collapsed";
const INITIAL_VISIBLE_ROWS = 2;

function readInitialCollapsePreference(): boolean | null {
  try {
    const raw = window.sessionStorage.getItem(SESSION_COLLAPSE_KEY);
    if (raw === "1") return true;
    if (raw === "0") return false;
  } catch {
    // Ignore storage unavailability
  }
  return null;
}

export function PaymentRemindersStrip({
  reminders,
  incomeSheetConfigured = false,
  compactDefault = false,
  onUpdated,
  onOpenCustomer,
  onOpenPaymentWhatsapp,
}: PaymentRemindersStripProps) {
  const toast = useToast();
  const [busyId, setBusyId] = useState<number | null>(null);
  const [userCollapsePref, setUserCollapsePref] = useState<boolean | null>(() =>
    typeof window !== "undefined" ? readInitialCollapsePreference() : null,
  );
  const [showAllRows, setShowAllRows] = useState(false);

  if (reminders.length === 0) return null;

  const isCollapsed = userCollapsePref !== null ? userCollapsePref : compactDefault;
  const visibleReminders = showAllRows ? reminders : reminders.slice(0, INITIAL_VISIBLE_ROWS);
  const hiddenCount = reminders.length - visibleReminders.length;

  const toggleCollapsed = () => {
    const next = !isCollapsed;
    setUserCollapsePref(next);
    try {
      window.sessionStorage.setItem(SESSION_COLLAPSE_KEY, next ? "1" : "0");
    } catch {
      // Ignore storage unavailability
    }
  };

  const handleSendWhatsapp = async (item: PaymentReminderItem) => {
    if (onOpenPaymentWhatsapp) {
      onOpenPaymentWhatsapp(item);
      return;
    }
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
      toast(`תזכורת התשלום ל${item.customer_name} נפתחה בוואטסאפ`);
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
      const updated = await api<{ sheet_warning?: string; calendar_warning?: string }>(
        "PUT",
        `/api/performances/${item.performance_id}/payment`,
        {
          payment_status: "paid",
          payment_source: "manual",
        },
      );
      const syncWarning = [updated.sheet_warning, updated.calendar_warning]
        .filter(Boolean)
        .join(" | ");
      if (syncWarning) {
        toast(`${item.customer_name} סומן/ה כשולם ב-CRM, אך ${syncWarning}`, "error");
      } else {
        toast(
          incomeSheetConfigured
            ? `${item.customer_name} סומן/ה כשולם (עודכן גם באקסל הכנסות)`
            : `${item.customer_name} סומן/ה כשולם`,
          "success",
          {
            label: "בטל",
            onClick: async () => {
              try {
                await api("PUT", `/api/performances/${item.performance_id}/payment`, {
                  payment_status: "unpaid",
                  payment_source: "none",
                });
                await onUpdated();
                toast(`סימון התשלום של ${item.customer_name} בוטל`);
              } catch (err) {
                toast(getErrorMessage(err), "error");
              }
            },
          },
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
      className={isCollapsed ? "payment-reminders-strip is-collapsed" : "payment-reminders-strip"}
      aria-label="תזכורות תשלום ממתינות"
    >
      <div className="payment-reminders-head">
        <div className="payment-reminders-head-main">
          <div className="payment-reminders-title">
            <Icon name="bell" size={16} />
            <span>תזכורות תשלום ({reminders.length})</span>
          </div>
          {!isCollapsed && (
            <span className="payment-reminders-sub">
              לפני או אחרי שיעור שטרם שולם — תצוגה מקדימה לפני שליחה בוואטסאפ
            </span>
          )}
        </div>
        <button
          type="button"
          className="ghost btn-sm payment-reminders-toggle"
          aria-expanded={!isCollapsed}
          onClick={toggleCollapsed}
        >
          <span>{isCollapsed ? "הצג תזכורות" : "כווץ"}</span>
          <Icon
            name="chevron-down"
            size={14}
            className={isCollapsed ? "" : "icon-rotated-180"}
          />
        </button>
      </div>

      {!isCollapsed && (
        <>
          <div className="payment-reminders-list">
            {visibleReminders.map((item) => {
              const isBusy = busyId === item.performance_id;
              const tomorrowStr = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
              const phaseLabel =
                item.phase === "after"
                  ? "לאחר שיעור"
                  : item.event_date === tomorrowStr
                    ? "מחר"
                    : "לפני שיעור";
              const isFailed = item.last_delivery_status === "failed";
              return (
                <div
                  key={`${item.performance_id}-${item.phase}`}
                  className={isFailed ? "payment-reminder-row is-failed" : "payment-reminder-row"}
                >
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
                    {isFailed && (
                      <span
                        className="reminder-failed-pill"
                        title={item.last_delivery_error || "השליחה האוטומטית נכשלה"}
                      >
                        <Icon name="alert-triangle" size={12} />
                        <span>שליחה נכשלה</span>
                      </span>
                    )}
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
                      <span>{isFailed ? "נסה שוב / וואטסאפ" : "תזכורת וואטסאפ"}</span>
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

          {reminders.length > INITIAL_VISIBLE_ROWS && (
            <div className="payment-reminders-more">
              <button
                type="button"
                className="link-inline"
                onClick={() => setShowAllRows((v) => !v)}
              >
                {showAllRows
                  ? "הצג פחות"
                  : `הצג עוד ${hiddenCount} תזכורות`}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
