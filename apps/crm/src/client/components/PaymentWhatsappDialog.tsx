import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from "react";
import type {
  AppConfigProductSummary,
  PaymentLinkPreviewResponse,
  PaymentReminderItem,
} from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import {
  buildBalanceRequestMessage,
  buildBalanceWhatsappUrl,
  type CustomerMonthlyBalance,
} from "../customerBalances.js";
import { fmtCurrencyIls, fmtDayMonth } from "../dateUtils.js";
import { performanceTitle } from "../performanceLabels.js";
import type { BalanceRequestInitialScope } from "./CustomerBalancesView.js";
import { Icon } from "./Icon.js";
import { ModalDialog } from "./ModalDialog.js";
import { useToast } from "./Toast.js";

export type PaymentWhatsappTarget =
  | {
      mode: "payment_link";
      performanceId: number;
    }
  | {
      mode: "payment_reminder";
      reminder: PaymentReminderItem;
    }
  | {
      mode: "balance_request";
      balance: CustomerMonthlyBalance;
      initialScope: BalanceRequestInitialScope;
      products: Record<string, AppConfigProductSummary>;
      businessName: string;
    };

export interface PaymentWhatsappDialogProps {
  target: PaymentWhatsappTarget | null;
  onClose: () => void;
  onSent: (customerId: number) => Promise<void>;
}

interface ResolvedPaymentPreview {
  customerId: number;
  customerName: string;
  phone: string;
  waBaseUrl: string | null;
  paymentLink: string;
  initialText: string;
  contextLine: string | null;
}

type BalanceScopeChoice = "occurred" | "both" | "custom";

function extractWaBaseUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const idx = url.indexOf("?");
  return idx >= 0 ? url.slice(0, idx) : url;
}

export function PaymentWhatsappDialog({
  target,
  onClose,
  onSent,
}: PaymentWhatsappDialogProps) {
  const titleId = useId();
  const bodyId = useId();
  const toast = useToast();

  const [preview, setPreview] = useState<ResolvedPaymentPreview | null>(null);
  const [messageText, setMessageText] = useState("");
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [balanceScope, setBalanceScope] = useState<BalanceScopeChoice>("occurred");
  const [selectedEventIds, setSelectedEventIds] = useState<ReadonlySet<number>>(() => new Set());

  const loadPaymentLinkPreview = useCallback(async (performanceId: number) => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await api<PaymentLinkPreviewResponse>(
        "GET",
        `/api/performances/${performanceId}/payment-link`,
      );
      setPreview({
        customerId: data.customer_id,
        customerName: data.customer_name,
        phone: data.phone,
        waBaseUrl: extractWaBaseUrl(data.url),
        paymentLink: data.payment_link,
        initialText: data.text,
        contextLine: null,
      });
      setMessageText(data.text);
    } catch (err) {
      setLoadError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const syncBalancePreview = useCallback(
    (
      balanceTarget: Extract<PaymentWhatsappTarget, { mode: "balance_request" }>,
      nextSelectedIds: ReadonlySet<number>,
    ) => {
      const selectedEvents = balanceTarget.balance.events.filter((e) =>
        nextSelectedIds.has(e.performance.id),
      );
      const built = buildBalanceRequestMessage({
        recipientName: balanceTarget.balance.contactName,
        selectedEvents,
        products: balanceTarget.products,
        businessName: balanceTarget.businessName,
      });
      const waUrl = buildBalanceWhatsappUrl(balanceTarget.balance.contactPhone, built.text);
      const contextParts = [
        balanceTarget.balance.payerName ? `עבור ${balanceTarget.balance.customerName}` : "",
        `${selectedEvents.length} ${selectedEvents.length === 1 ? "אירוע נבחר" : "אירועים נבחרו"}`,
        built.totalAmount > 0 ? `סה״כ ${fmtCurrencyIls(built.totalAmount)}` : "",
      ].filter(Boolean);

      setPreview({
        customerId: balanceTarget.balance.customerId,
        customerName: balanceTarget.balance.contactName,
        phone: balanceTarget.balance.contactPhone,
        waBaseUrl: extractWaBaseUrl(waUrl),
        paymentLink: built.paymentLink,
        initialText: built.text,
        contextLine: contextParts.join(" · "),
      });
      setMessageText(built.text);
    },
    [],
  );

  useEffect(() => {
    if (!target) {
      setPreview(null);
      setMessageText("");
      setLoadError(null);
      setLoading(false);
      setSubmitting(false);
      setSelectedEventIds(new Set());
      return;
    }

    if (target.mode === "balance_request") {
      const initialIds =
        target.initialScope === "occurred" && target.balance.occurredEvents.length > 0
          ? new Set(target.balance.occurredEvents.map((e) => e.performance.id))
          : new Set(target.balance.events.map((e) => e.performance.id));
      const initialScope: BalanceScopeChoice =
        target.initialScope === "occurred" && target.balance.occurredEvents.length > 0
          ? "occurred"
          : "both";
      setBalanceScope(initialScope);
      setSelectedEventIds(initialIds);
      setLoadError(null);
      setLoading(false);
      syncBalancePreview(target, initialIds);
      return;
    }

    if (target.mode === "payment_reminder") {
      const item = target.reminder;
      const hasDeferredDueDate =
        Boolean(item.payment_due_date) && item.payment_due_date !== item.event_date;
      const phaseLabel =
        item.phase === "before"
          ? "תזכורת לפני אירוע"
          : hasDeferredDueDate
            ? "תזכורת — חלף מועד תשלום"
            : "תזכורת לאחר אירוע";
      const contextParts = [
        phaseLabel,
        item.event_title,
        `${fmtDayMonth(item.event_date)}${item.event_time ? ` ${item.event_time}` : ""}`,
        item.installment_id
          ? `תשלום ${item.installment_index}/${item.installment_count}${item.installment_label ? ` (${item.installment_label})` : ""}`
          : "",
        item.price_ils !== null ? fmtCurrencyIls(item.price_ils) : "",
      ].filter(Boolean);
      setPreview({
        customerId: item.customer_id,
        customerName: item.customer_name,
        phone: item.customer_phone,
        waBaseUrl: extractWaBaseUrl(item.whatsapp_url),
        paymentLink: item.payment_link,
        initialText: item.message_text,
        contextLine: contextParts.join(" · "),
      });
      setMessageText(item.message_text);
      setLoadError(null);
      setLoading(false);
      return;
    }

    void loadPaymentLinkPreview(target.performanceId);
  }, [target, loadPaymentLinkPreview, syncBalancePreview]);

  const handleSelectBalanceScope = (scope: "occurred" | "both") => {
    if (target?.mode !== "balance_request") return;
    const nextIds =
      scope === "occurred"
        ? new Set(target.balance.occurredEvents.map((e) => e.performance.id))
        : new Set(target.balance.events.map((e) => e.performance.id));
    setBalanceScope(scope);
    setSelectedEventIds(nextIds);
    syncBalancePreview(target, nextIds);
  };

  const handleToggleBalanceEvent = (eventId: number) => {
    if (target?.mode !== "balance_request") return;
    const nextIds = new Set(selectedEventIds);
    if (nextIds.has(eventId)) {
      nextIds.delete(eventId);
    } else {
      nextIds.add(eventId);
    }
    setBalanceScope("custom");
    setSelectedEventIds(nextIds);
    syncBalancePreview(target, nextIds);
  };

  const selectedBalanceTotal = useMemo(() => {
    if (target?.mode !== "balance_request") return 0;
    return target.balance.events.reduce(
      (sum, ev) => (selectedEventIds.has(ev.performance.id) ? sum + ev.unpaidAmount : sum),
      0,
    );
  }, [selectedEventIds, target]);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!target || !preview || submitting) return;
    const trimmed = messageText.trim();
    if (!trimmed) return;
    if (target.mode === "balance_request" && selectedEventIds.size === 0) {
      toast("בחרי לפחות אירוע אחד לכלול בבקשת התשלום", "error");
      return;
    }
    if (!preview.waBaseUrl) {
      toast("אין מספר טלפון תקין לפתיחה בוואטסאפ", "error");
      return;
    }

    const url = `${preview.waBaseUrl}?text=${encodeURIComponent(trimmed)}`;
    window.open(url, "_blank", "noopener,noreferrer");

    setSubmitting(true);
    try {
      if (target.mode === "payment_link") {
        await api("POST", `/api/performances/${target.performanceId}/payment-link/sent`);
        toast(`הודעת קישור התשלום ל${preview.customerName} נפתחה בוואטסאפ`, "success");
      } else if (target.mode === "payment_reminder") {
        await api("POST", `/api/payment-reminders/${target.reminder.performance_id}/sent`, {
          phase: target.reminder.phase,
          ...(target.reminder.installment_id
            ? { installment_id: target.reminder.installment_id }
            : {}),
        });
        toast(`תזכורת התשלום ל${preview.customerName} נפתחה בוואטסאפ`, "success");
      } else {
        const ids = Array.from(selectedEventIds);
        await Promise.allSettled(
          ids.map((perfId) => api("POST", `/api/performances/${perfId}/payment-link/sent`)),
        );
        toast(`בקשת התשלום ל${preview.customerName} נפתחה בוואטסאפ`, "success");
      }
      const customerId = preview.customerId;
      onClose();
      await onSent(customerId);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSubmitting(false);
    }
  };

  const heading =
    target?.mode === "payment_reminder"
      ? "תצוגה מקדימה לתזכורת תשלום ב-WhatsApp"
      : target?.mode === "balance_request"
        ? "בקשת תשלום מרוכזת ב-WhatsApp"
        : "תצוגה מקדימה לקישור תשלום ב-WhatsApp";

  const hasValidPhone = Boolean(preview?.waBaseUrl);
  const missingPaymentLink = Boolean(preview && !preview.paymentLink.trim());
  const isBalanceRequest = target?.mode === "balance_request";
  const balanceSelectionEmpty = isBalanceRequest && selectedEventIds.size === 0;

  return (
    <ModalDialog
      id="paymentWhatsappDlg"
      className="email-preview-dialog"
      open={target !== null}
      onClose={onClose}
      labelledBy={titleId}
    >
      <div className="dlg-form">
        <div className="dlg-head">
          <h2 id={titleId} className="email-preview-title">
            <span className="wa-title-badge">
              <Icon name="whatsapp" size={18} />
            </span>
            <span>{heading}</span>
          </h2>
          <button
            type="button"
            className="icon-close"
            aria-label="סגור תצוגה מקדימה"
            onClick={onClose}
          >
            <Icon name="x" size={18} />
          </button>
        </div>

        <div className="dlg-scroll">
          {loading && !preview ? (
            <div className="email-preview-loading" aria-busy="true">
              <div className="skeleton-block sk-line-lg" />
              <div className="skeleton-block sk-line-md" />
              <div className="skeleton-block sk-box-lg" />
            </div>
          ) : loadError ? (
            <div className="load-error-card">
              <Icon name="alert-triangle" size={22} />
              <p>{loadError}</p>
              {target?.mode === "payment_link" && (
                <button
                  type="button"
                  className="ghost"
                  onClick={() => void loadPaymentLinkPreview(target.performanceId)}
                >
                  נסה שוב
                </button>
              )}
            </div>
          ) : preview ? (
            <form
              id="paymentWhatsappForm"
              className="email-preview-form"
              onSubmit={(e) => void handleSubmit(e)}
            >
              <div className="email-recipient-box">
                <div className="email-recipient-row">
                  <span className="muted">נמען:</span>
                  <strong>{preview.customerName}</strong>
                  {preview.phone && (
                    <span className="email-recipient-addr tabular-nums" dir="ltr">
                      {preview.phone}
                    </span>
                  )}
                </div>
                {preview.contextLine && (
                  <small className="field-hint tabular-nums">{preview.contextLine}</small>
                )}
                <small className="field-hint">
                  שום הודעה לא נשלחת אוטומטית — הכפתור פותח את WhatsApp עם הטקסט המוכן לאישורך הסופי.
                </small>
              </div>

              {isBalanceRequest && (
                <div className="balance-wa-picker">
                  <div className="balance-wa-scope-row" role="group" aria-label="בחירת היקף בקשת התשלום">
                    <button
                      type="button"
                      className={`filter-chip tabular-nums${balanceScope === "occurred" ? " active" : ""}`}
                      disabled={target.balance.occurredCount === 0}
                      onClick={() => handleSelectBalanceScope("occurred")}
                    >
                      התקיים בלבד ({fmtCurrencyIls(target.balance.occurredAmount)})
                    </button>
                    <button
                      type="button"
                      className={`filter-chip tabular-nums${balanceScope === "both" ? " active" : ""}`}
                      onClick={() => handleSelectBalanceScope("both")}
                    >
                      התקיים + צפוי ({fmtCurrencyIls(target.balance.totalAmount)})
                    </button>
                  </div>

                  <div className="balance-wa-events" role="group" aria-label="בחירת אירועים">
                    {target.balance.events.map((ev) => {
                      const p = ev.performance;
                      const checked = selectedEventIds.has(p.id);
                      const title = performanceTitle(p, target.products);
                      return (
                        <label key={p.id} className="balance-wa-event-row">
                          <span className="balance-wa-event-main">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => handleToggleBalanceEvent(p.id)}
                            />
                            <span className="balance-wa-event-title">
                              {title} · <span className="tabular-nums">{fmtDayMonth(p.event_date)}</span>
                            </span>
                            <span
                              className={`balances-pill ${
                                ev.bucket === "occurred"
                                  ? ev.isOverdue
                                    ? "balances-pill-overdue"
                                    : "balances-pill-occurred"
                                  : "balances-pill-expected"
                              }`}
                            >
                              {ev.bucket === "occurred" ? "התקיים" : "צפוי"}
                            </span>
                            {ev.isPriorMonth && (
                              <span className="balances-pill balances-pill-neutral">
                                מחודש קודם
                              </span>
                            )}
                          </span>
                          <span className="balance-wa-event-price tabular-nums">
                            {ev.totalInstallmentsCount > 0 || ev.remainingAmount !== null
                              ? fmtCurrencyIls(ev.unpaidAmount)
                              : "ללא מחיר"}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {!hasValidPhone && (
                <div className="payment-wa-alert payment-wa-alert-error" role="alert">
                  <Icon name="alert-triangle" size={16} />
                  <span>
                    אין מספר טלפון תקין בכרטיס הלקוח. עדכני את מספר הטלפון בכרטיס כדי לפתוח בוואטסאפ.
                  </span>
                </div>
              )}

              {missingPaymentLink && (
                <div className="payment-wa-alert payment-wa-alert-warn" role="status">
                  <Icon name="alert-triangle" size={16} />
                  <span>
                    לא הוגדר קישור תשלום בהגדרות המוצר (הגדרות ← מוצרים). ניתן להוסיף קישור ידנית בטקסט למטה לפני הפתיחה.
                  </span>
                </div>
              )}

              <div className="email-fields">
                <label htmlFor={bodyId}>
                  <span>נוסח ההודעה (ניתן לעריכה לפני הפתיחה ב-WhatsApp)</span>
                  <textarea
                    id={bodyId}
                    name="body"
                    rows={7}
                    dir="rtl"
                    required
                    className="template-textarea"
                    value={messageText}
                    onChange={(e) => setMessageText(e.target.value)}
                  />
                </label>
              </div>
            </form>
          ) : null}
        </div>

        <div className="dlg-actions">
          <div className="spacer" />
          <button type="button" className="ghost" onClick={onClose} disabled={submitting}>
            ביטול
          </button>
          {preview && (
            <button
              type="submit"
              form="paymentWhatsappForm"
              className="wa-primary-btn tabular-nums"
              disabled={
                !hasValidPhone ||
                !messageText.trim() ||
                balanceSelectionEmpty ||
                loading ||
                submitting
              }
            >
              <Icon name="whatsapp" size={16} />
              <span>
                {submitting
                  ? "פותח…"
                  : isBalanceRequest && selectedBalanceTotal > 0
                    ? `פתח ב-WhatsApp (${fmtCurrencyIls(selectedBalanceTotal)})`
                    : "פתח ב-WhatsApp"}
              </span>
            </button>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
