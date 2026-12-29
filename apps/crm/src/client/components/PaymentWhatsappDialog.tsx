import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import type {
  PaymentLinkPreviewResponse,
  PaymentReminderItem,
} from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import { fmtCurrencyIls, fmtDayMonth } from "../dateUtils.js";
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

  useEffect(() => {
    if (!target) {
      setPreview(null);
      setMessageText("");
      setLoadError(null);
      setLoading(false);
      setSubmitting(false);
      return;
    }

    if (target.mode === "payment_reminder") {
      const item = target.reminder;
      const hasDeferredDueDate =
        Boolean(item.payment_due_date) && item.payment_due_date !== item.event_date;
      const phaseLabel =
        item.phase === "before"
          ? "תזכורת לפני שיעור"
          : hasDeferredDueDate
            ? "תזכורת — חלף מועד תשלום"
            : item.event_kind === "performance"
              ? "תזכורת לאחר הופעה"
              : "תזכורת לאחר שיעור";
      const contextParts = [
        phaseLabel,
        item.event_title,
        `${fmtDayMonth(item.event_date)}${item.event_time ? ` ${item.event_time}` : ""}`,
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
  }, [target, loadPaymentLinkPreview]);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!target || !preview || submitting) return;
    const trimmed = messageText.trim();
    if (!trimmed) return;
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
      } else {
        await api("POST", `/api/payment-reminders/${target.reminder.performance_id}/sent`, {
          phase: target.reminder.phase,
        });
        toast(`תזכורת התשלום ל${preview.customerName} נפתחה בוואטסאפ`, "success");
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
      : "תצוגה מקדימה לקישור תשלום ב-WhatsApp";

  const hasValidPhone = Boolean(preview?.waBaseUrl);
  const missingPaymentLink = Boolean(preview && !preview.paymentLink.trim());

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

              {!hasValidPhone && (
                <div className="payment-wa-alert payment-wa-alert-error" role="alert">
                  <Icon name="alert-triangle" size={16} />
                  <span>
                    אין מספר טלפון תקין בכרטיס התלמיד/ה. עדכני את מספר הטלפון בכרטיס כדי לפתוח בוואטסאפ.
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
              className="wa-primary-btn"
              disabled={!hasValidPhone || !messageText.trim() || loading || submitting}
            >
              <Icon name="whatsapp" size={16} />
              <span>{submitting ? "פותח…" : "פתח ב-WhatsApp"}</span>
            </button>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
