import { useState } from "react";
import {
  PAYMENT_REMINDER_SNOOZE_LABELS,
  type PaymentReminderSnoozePreset,
} from "../../shared/paymentTerms.js";
import type { PaymentReminderItem } from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import { fmtCurrencyIls, fmtDayMonth, localTodayIso } from "../dateUtils.js";
import { Icon } from "./Icon.js";
import { SnoozeReminderMenu } from "./SnoozeReminderMenu.js";
import { useToast } from "./Toast.js";

export interface PaymentRemindersStripProps {
  reminders: readonly PaymentReminderItem[];
  todayIso?: string;
  incomeSheetConfigured?: boolean;
  /** When true (e.g., on All Customers or Archive tabs), starts collapsed to keep the workspace calm */
  compactDefault?: boolean;
  /** When true, renders directly inside an expandable summary chip panel without outer banner chrome */
  embedded?: boolean;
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
  todayIso,
  incomeSheetConfigured = false,
  compactDefault = false,
  embedded = false,
  onUpdated,
  onOpenCustomer,
  onOpenPaymentWhatsapp,
}: PaymentRemindersStripProps) {
  const toast = useToast();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [userCollapsePref, setUserCollapsePref] = useState<boolean | null>(() =>
    typeof window !== "undefined" ? readInitialCollapsePreference() : null,
  );
  const [showAllRows, setShowAllRows] = useState(false);

  if (reminders.length === 0) return null;

  const itemKey = (item: PaymentReminderItem) =>
    `${item.performance_id}-${item.installment_id ?? "all"}-${item.phase}`;

  const effectiveTodayIso = todayIso || localTodayIso();
  const isCollapsed = embedded
    ? false
    : userCollapsePref !== null
      ? userCollapsePref
      : compactDefault;
  const visibleReminders =
    embedded || showAllRows ? reminders : reminders.slice(0, INITIAL_VISIBLE_ROWS);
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
    const key = itemKey(item);
    setBusyKey(key);
    try {
      await api("POST", `/api/payment-reminders/${item.performance_id}/sent`, {
        phase: item.phase,
        ...(item.installment_id ? { installment_id: item.installment_id } : {}),
      });
      toast(`תזכורת התשלום ל${item.customer_name} נפתחה בוואטסאפ`);
      await onUpdated();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setBusyKey(null);
    }
  };

  const handleMarkPaid = async (item: PaymentReminderItem) => {
    const key = itemKey(item);
    setBusyKey(key);
    const endpoint = item.installment_id
      ? `/api/performances/${item.performance_id}/installments/${item.installment_id}/payment`
      : `/api/performances/${item.performance_id}/payment`;
    try {
      const updated = await api<{ sheet_warning?: string; calendar_warning?: string }>(
        "PUT",
        endpoint,
        {
          payment_status: "paid",
          payment_source: "manual",
        },
      );
      const syncWarning = [updated.sheet_warning, updated.calendar_warning]
        .filter(Boolean)
        .join(" | ");
      const instSuffix = item.installment_id
        ? ` (תשלום ${item.installment_index}/${item.installment_count})`
        : "";
      if (syncWarning) {
        toast(`${item.customer_name}${instSuffix} סומן/ה כשולם ב-CRM, אך ${syncWarning}`, "error");
      } else {
        toast(
          incomeSheetConfigured && !item.installment_id
            ? `${item.customer_name} סומן/ה כשולם (עודכן גם באקסל הכנסות)`
            : `${item.customer_name}${instSuffix} סומן/ה כשולם`,
          "success",
          {
            label: "בטל",
            onClick: async () => {
              try {
                await api("PUT", endpoint, {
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
      setBusyKey(null);
    }
  };

  const handleSnooze = async (
    item: PaymentReminderItem,
    preset: PaymentReminderSnoozePreset,
    untilIso: string,
  ) => {
    const key = itemKey(item);
    setBusyKey(key);
    try {
      await api("POST", `/api/payment-reminders/${item.performance_id}/snooze`, {
        until: untilIso,
        ...(item.installment_id ? { installment_id: item.installment_id } : {}),
      });
      await onUpdated();
      toast(
        `תזכורת התשלום ל${item.customer_name} נדחתה ${PAYMENT_REMINDER_SNOOZE_LABELS[preset]} (${fmtDayMonth(untilIso)})`,
        "success",
        {
          label: "בטל",
          onClick: async () => {
            try {
              await api("POST", `/api/payment-reminders/${item.performance_id}/snooze`, {
                until: null,
                ...(item.installment_id ? { installment_id: item.installment_id } : {}),
              });
              await onUpdated();
              toast(`דחיית התזכורת ל${item.customer_name} בוטלה`);
            } catch (err) {
              toast(getErrorMessage(err), "error");
            }
          },
        },
      );
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setBusyKey(null);
    }
  };

  const handleDismiss = async (item: PaymentReminderItem) => {
    const key = itemKey(item);
    setBusyKey(key);
    try {
      await api("POST", `/api/payment-reminders/${item.performance_id}/dismiss`, {
        ...(item.installment_id ? { installment_id: item.installment_id } : {}),
      });
      toast("התזכורת נדחתה");
      await onUpdated();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <section
      className={
        embedded
          ? "payment-reminders-strip is-embedded"
          : isCollapsed
            ? "payment-reminders-strip is-collapsed"
            : "payment-reminders-strip"
      }
      aria-label="תזכורות תשלום ממתינות"
    >
      {!embedded && (
        <div className="payment-reminders-head">
          <div className="payment-reminders-head-main">
            <div className="payment-reminders-title">
              <Icon name="bell" size={16} />
              <span>תזכורות תשלום ({reminders.length})</span>
            </div>
            {!isCollapsed && (
              <span className="payment-reminders-sub">
                {reminders.every((r) => r.phase === "before")
                  ? "שיעורים למחר שטרם שולמו — תצוגה מקדימה לפני שליחה בוואטסאפ"
                  : "לפני או אחרי שיעור שטרם שולם — תצוגה מקדימה לפני שליחה בוואטסאפ"}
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
      )}

      {!isCollapsed && (
        <>
          <div className="payment-reminders-list">
            {visibleReminders.map((item) => {
              const key = itemKey(item);
              const isBusy = busyKey === key;
              const hasDeferredDueDate =
                Boolean(item.payment_due_date) &&
                (item.payment_due_date !== item.event_date ||
                  item.payment_terms === "specific_date" ||
                  item.payment_terms === "installments");
              const phaseLabel =
                item.phase === "before"
                  ? "מחר"
                  : hasDeferredDueDate
                    ? "חלף מועד תשלום"
                    : "לאחר האירוע";
              const installmentMeta = item.installment_id
                ? ` · תשלום ${item.installment_index}/${item.installment_count}${item.installment_label ? ` (${item.installment_label})` : ""}`
                : "";
              return (
                <div key={key} className="payment-reminder-row">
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
                      {installmentMeta}
                      {hasDeferredDueDate ? ` · מועד תשלום: ${fmtDayMonth(item.payment_due_date!)}` : ""}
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
                    <SnoozeReminderMenu
                      todayIso={effectiveTodayIso}
                      disabled={isBusy}
                      variant="strip"
                      menuLabel={`דחיית תזכורת תשלום ל${item.customer_name}`}
                      onSelect={(preset, until) => handleSnooze(item, preset, until)}
                    />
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
