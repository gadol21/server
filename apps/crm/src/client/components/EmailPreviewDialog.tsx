import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import type { Customer, EmailPreviewResponse, MessageMode } from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import { Icon } from "./Icon.js";
import { ModalDialog } from "./ModalDialog.js";
import { useToast } from "./Toast.js";

export interface EmailPreviewDialogProps {
  customerId: number | null;
  onClose: () => void;
  onSent: (customerId: number) => Promise<void>;
}

export function EmailPreviewDialog({
  customerId,
  onClose,
  onSent,
}: EmailPreviewDialogProps) {
  const titleId = useId();
  const subjectId = useId();
  const bodyId = useId();
  const toast = useToast();

  const [preview, setPreview] = useState<EmailPreviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);

  const loadPreview = useCallback(async (id: number) => {
    setLoading(true);
    setLoadError(null);
    setPreview(null);
    try {
      const data = await api<EmailPreviewResponse>("GET", `/api/customers/${id}/email-preview`);
      setPreview(data);
      setSubject(data.subject);
      setBody(data.body);
    } catch (err) {
      setLoadError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (customerId === null) {
      setPreview(null);
      setLoadError(null);
      setLoading(false);
      setSending(false);
      return;
    }
    void loadPreview(customerId);
  }, [customerId, loadPreview]);

  const handleClose = () => {
    if (sending) return;
    onClose();
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (customerId === null || sending) return;
    const trimmedSubject = subject.trim();
    const trimmedBody = body.trim();
    if (!trimmedSubject || !trimmedBody) return;

    setSending(true);
    try {
      const { mode, customer } = await api<{ mode: MessageMode; customer: Customer }>(
        "POST",
        `/api/customers/${customerId}/email`,
        { subject: trimmedSubject, body: trimmedBody },
      );
      const days = preview?.followup_days ?? 4;
      const recipientName =
        preview?.customer_name || customer.payer_name?.trim() || customer.full_name;
      if (mode === "simulated") {
        toast(`מצב הדגמה: המייל ל${recipientName} נרשם בהיסטוריה (לא נשלח בפועל)`);
      } else {
        toast(`המייל נשלח ל${recipientName} · מעקב אוטומטי בעוד ${days} ימים`, "success");
      }
      onClose();
      await onSent(customerId);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSending(false);
    }
  };

  const isReal = preview?.email_mode === "real";

  return (
    <ModalDialog
      id="emailPreviewDlg"
      className="email-preview-dialog"
      open={customerId !== null}
      onClose={handleClose}
      labelledBy={titleId}
    >
      <div className="dlg-form">
        <div className="dlg-head">
          <h2 id={titleId} className="email-preview-title">
            <Icon name="mail" size={18} />
            <span>תצוגה מקדימה לפני שליחת מייל</span>
          </h2>
          <button
            type="button"
            className="icon-close"
            aria-label="סגור תצוגה מקדימה"
            disabled={sending}
            onClick={handleClose}
          >
            <Icon name="x" size={18} />
          </button>
        </div>

        <div className="dlg-scroll">
          {loading ? (
            <div className="email-preview-loading" aria-busy="true">
              <div className="skeleton-block sk-line-lg" />
              <div className="skeleton-block sk-line-md" />
              <div className="skeleton-block sk-box-lg" />
            </div>
          ) : loadError ? (
            <div className="load-error-card">
              <Icon name="alert-triangle" size={22} />
              <p>{loadError}</p>
              {customerId !== null && (
                <button
                  type="button"
                  className="ghost"
                  onClick={() => void loadPreview(customerId)}
                >
                  נסה שוב
                </button>
              )}
            </div>
          ) : preview ? (
            <form id="emailPreviewForm" className="email-preview-form" onSubmit={(e) => void handleSubmit(e)}>
              <div className={isReal ? "pill real email-mode-pill" : "pill email-mode-pill"}>
                {isReal
                  ? "מייל פעיל – יישלח בפועל ללקוח"
                  : "מצב הדגמה – יירשם בהיסטוריה ולא יישלח בפועל"}
              </div>

              <div className="email-recipient-box">
                <div className="email-recipient-row">
                  <span className="muted">נמען:</span>
                  <strong>{preview.customer_name}</strong>
                  <span className="email-recipient-addr" dir="ltr">
                    {preview.to}
                  </span>
                </div>
                {preview.product_titles.length > 0 && (
                  <div className="email-recipient-prods">
                    <span className="muted">מוצרים / מופעים:</span>
                    <div className="prod-tags">
                      {preview.product_titles.map((title) => (
                        <span key={title} className="badge">
                          {title}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                <small className="field-hint">
                  לאחר השליחה ייקבע מעקב אוטומטי בעוד {preview.followup_days} ימים.
                </small>
              </div>

              <div className="email-fields">
                <label htmlFor={subjectId}>
                  <span>נושא המייל</span>
                  <input
                    id={subjectId}
                    name="subject"
                    required
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                  />
                </label>

                <label htmlFor={bodyId}>
                  <span>תוכן המייל</span>
                  <textarea
                    id={bodyId}
                    name="body"
                    rows={8}
                    required
                    className="template-textarea"
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                  />
                </label>
              </div>
            </form>
          ) : null}
        </div>

        <div className="dlg-actions">
          <div className="spacer" />
          <button
            type="button"
            className="ghost"
            disabled={sending}
            onClick={handleClose}
          >
            ביטול
          </button>
          {preview && (
            <button
              type="submit"
              form="emailPreviewForm"
              className="primary"
              disabled={sending || !subject.trim() || !body.trim()}
            >
              <Icon name="send" size={15} />
              <span>
                {sending
                  ? "שולח…"
                  : isReal
                    ? "שלח מייל"
                    : "שלח (מצב הדגמה)"}
              </span>
            </button>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
