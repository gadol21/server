import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import type {
  PaymentLinkPreviewResponse,
  PaymentReminderItem,
  WhatsappApiSendResult,
  WhatsappMode,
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

type SendChannelMode = "ycloud" | "manual";

interface ResolvedPaymentPreview {
  customerId: number;
  customerName: string;
  phone: string;
  waBaseUrl: string | null;
  paymentLink: string;
  initialText: string;
  contextLine: string | null;
  whatsappMode: WhatsappMode;
  canSendViaApi: boolean;
  apiMissingFields: string[];
  apiTemplateName: string;
  apiTemplateLanguage: string;
  apiPreviewText: string;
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
  const [channelMode, setChannelMode] = useState<SendChannelMode>("manual");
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
      const canApi = Boolean(data.can_send_via_api);
      setPreview({
        customerId: data.customer_id,
        customerName: data.customer_name,
        phone: data.phone,
        waBaseUrl: extractWaBaseUrl(data.url),
        paymentLink: data.payment_link,
        initialText: data.text,
        contextLine: null,
        whatsappMode: data.whatsapp_mode ?? "simulated",
        canSendViaApi: canApi,
        apiMissingFields: data.api_missing_fields ?? [],
        apiTemplateName: data.api_template_name ?? "",
        apiTemplateLanguage: data.api_template_language ?? "he",
        apiPreviewText: data.api_preview_text ?? data.text,
      });
      setChannelMode(canApi ? "ycloud" : "manual");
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
      setChannelMode("manual");
      setMessageText("");
      setLoadError(null);
      setLoading(false);
      setSubmitting(false);
      return;
    }

    if (target.mode === "payment_reminder") {
      const item = target.reminder;
      const phaseLabel = item.phase === "before" ? "תזכורת לפני שיעור" : "תזכורת לאחר שיעור";
      const contextParts = [
        phaseLabel,
        item.event_title,
        `${fmtDayMonth(item.event_date)}${item.event_time ? ` ${item.event_time}` : ""}`,
        item.price_ils !== null ? fmtCurrencyIls(item.price_ils) : "",
      ].filter(Boolean);
      const canApi = Boolean(item.can_send_via_api);
      setPreview({
        customerId: item.customer_id,
        customerName: item.customer_name,
        phone: item.customer_phone,
        waBaseUrl: extractWaBaseUrl(item.whatsapp_url),
        paymentLink: item.payment_link,
        initialText: item.message_text,
        contextLine: contextParts.join(" · "),
        whatsappMode: item.whatsapp_mode ?? "simulated",
        canSendViaApi: canApi,
        apiMissingFields: item.api_missing_fields ?? [],
        apiTemplateName: item.api_template_name ?? "",
        apiTemplateLanguage: item.api_template_language ?? "he",
        apiPreviewText: item.api_preview_text ?? item.message_text,
      });
      setChannelMode(canApi ? "ycloud" : "manual");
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

    if (channelMode === "ycloud") {
      if (!preview.canSendViaApi) return;
      setSubmitting(true);
      try {
        const res =
          target.mode === "payment_link"
            ? await api<{ send_result: WhatsappApiSendResult }>(
                "POST",
                `/api/performances/${target.performanceId}/payment-link/send`,
              )
            : await api<{ send_result: WhatsappApiSendResult }>(
                "POST",
                `/api/payment-reminders/${target.reminder.performance_id}/send`,
                { phase: target.reminder.phase },
              );
        const simulated = res.send_result?.mode === "simulated";
        if (target.mode === "payment_link") {
          toast(
            simulated
              ? `מצב תרגול: קישור התשלום ל${preview.customerName} נרשם בהיסטוריה (לא נשלח בפועל)`
              : `קישור התשלום נשלח ל${preview.customerName} ב-WhatsApp`,
            simulated ? undefined : "success",
          );
        } else {
          toast(
            simulated
              ? `מצב תרגול: תזכורת התשלום ל${preview.customerName} נרשמה בהיסטוריה (לא נשלחה בפועל)`
              : `תזכורת התשלום נשלחה ל${preview.customerName} ב-WhatsApp`,
            simulated ? undefined : "success",
          );
        }
        const customerId = preview.customerId;
        onClose();
        await onSent(customerId);
      } catch (err) {
        toast(getErrorMessage(err), "error");
      } finally {
        setSubmitting(false);
      }
      return;
    }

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
      ? "שליחת תזכורת תשלום ב-WhatsApp"
      : "שליחת קישור תשלום ב-WhatsApp";

  const hasValidPhone = Boolean(preview?.waBaseUrl);
  const missingPaymentLink = Boolean(preview && !preview.paymentLink.trim());
  const isYCloudMode = channelMode === "ycloud" && Boolean(preview?.canSendViaApi);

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
              {preview.canSendViaApi && (
                <div
                  className="wa-mode-switch"
                  role="tablist"
                  aria-label="אופן שליחת הודעת WhatsApp"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isYCloudMode}
                    className={isYCloudMode ? "wa-mode-tab active" : "wa-mode-tab"}
                    onClick={() => setChannelMode("ycloud")}
                  >
                    <Icon name="send" size={14} />
                    <span>שליחה ישירה (YCloud)</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={!isYCloudMode}
                    className={!isYCloudMode ? "wa-mode-tab active" : "wa-mode-tab"}
                    onClick={() => setChannelMode("manual")}
                  >
                    <Icon name="whatsapp" size={14} />
                    <span>ערוך ופתח ב-WhatsApp ידנית (wa.me)</span>
                  </button>
                </div>
              )}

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
                {isYCloudMode ? (
                  <small className="field-hint">
                    ההודעה תישלח ישירות ממספר ה-WhatsApp Business באמצעות תבנית Meta מאושרת (
                    <code dir="ltr">{preview.apiTemplateName}</code>) ותופיע גם בשיחה בטלפון.
                  </small>
                ) : (
                  <small className="field-hint">
                    שום הודעה לא נשלחת אוטומטית — הכפתור פותח את WhatsApp עם הטקסט המוכן לאישורך הסופי.
                  </small>
                )}
              </div>

              {isYCloudMode && preview.whatsappMode === "simulated" && (
                <div className="payment-wa-alert payment-wa-alert-warn" role="status">
                  <Icon name="alert-triangle" size={16} />
                  <span>
                    מצב תרגול: חיבור YCloud אינו מוגדר בשרת, ולכן הלחיצה תרשום שליחת הדגמה בלבד בלי לשלוח הודעה אמיתית.
                  </span>
                </div>
              )}

              {!preview.canSendViaApi && preview.apiMissingFields.length > 0 && (
                <div className="payment-wa-alert payment-wa-alert-warn" role="status">
                  <Icon name="alert-triangle" size={16} />
                  <span>
                    שליחה ישירה דרך YCloud אינה זמינה כרגע (חסרים: {preview.apiMissingFields.join(", ")}) — ניתן לשלוח ידנית דרך wa.me למטה.
                  </span>
                </div>
              )}

              {!hasValidPhone && (
                <div className="payment-wa-alert payment-wa-alert-error" role="alert">
                  <Icon name="alert-triangle" size={16} />
                  <span>
                    אין מספר טלפון תקין בכרטיס התלמיד/ה. עדכני את מספר הטלפון בכרטיס כדי לשלוח בוואטסאפ.
                  </span>
                </div>
              )}

              {!isYCloudMode && missingPaymentLink && (
                <div className="payment-wa-alert payment-wa-alert-warn" role="status">
                  <Icon name="alert-triangle" size={16} />
                  <span>
                    לא הוגדר קישור תשלום בהגדרות המוצר (הגדרות ← מוצרים). ניתן להוסיף קישור ידנית בטקסט למטה לפני הפתיחה.
                  </span>
                </div>
              )}

              {isYCloudMode ? (
                <div className="wa-api-preview-card">
                  <div className="wa-api-preview-head">
                    <span>תצוגה מקדימה לתבנית Meta</span>
                    <span className="wa-tpl-code-badge" dir="ltr">
                      {preview.apiTemplateName} ({preview.apiTemplateLanguage})
                    </span>
                  </div>
                  <div className="wa-api-preview-bubble" dir="rtl">
                    {preview.apiPreviewText.split(/(https?:\/\/\S+)/g).map((part, idx) =>
                      /^https?:\/\/\S+$/.test(part) ? (
                        <bdi key={idx} dir="ltr" className="wa-url-inline">
                          {part}
                        </bdi>
                      ) : (
                        part
                      ),
                    )}
                  </div>
                </div>
              ) : (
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
              )}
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
              disabled={
                loading ||
                submitting ||
                (isYCloudMode ? !preview.canSendViaApi : !hasValidPhone || !messageText.trim())
              }
            >
              <Icon name={isYCloudMode ? "send" : "whatsapp"} size={16} />
              <span>
                {submitting
                  ? isYCloudMode
                    ? "שולח…"
                    : "פותח…"
                  : isYCloudMode
                    ? "שלח ב-WhatsApp (YCloud)"
                    : "פתח ב-WhatsApp"}
              </span>
            </button>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
