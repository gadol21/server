import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import type { WhatsappPreviewResponse } from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import { Icon } from "./Icon.js";
import { ModalDialog } from "./ModalDialog.js";
import { useToast } from "./Toast.js";

export interface WhatsappPreviewDialogProps {
  customerId: number | null;
  onClose: () => void;
  onOpened: (customerId: number) => Promise<void>;
}

export function WhatsappPreviewDialog({
  customerId,
  onClose,
  onOpened,
}: WhatsappPreviewDialogProps) {
  const titleId = useId();
  const bodyId = useId();
  const toast = useToast();

  const [preview, setPreview] = useState<WhatsappPreviewResponse | null>(null);
  const [selectedProduct, setSelectedProduct] = useState("");
  const [messageText, setMessageText] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadPreview = useCallback(async (id: number, productKey?: string) => {
    setLoading(true);
    setLoadError(null);
    try {
      const qs = productKey ? `?product_key=${encodeURIComponent(productKey)}` : "";
      const data = await api<WhatsappPreviewResponse>(
        "GET",
        `/api/customers/${id}/whatsapp-preview${qs}`,
      );
      setPreview(data);
      setSelectedProduct(data.product_key);
      setMessageText(data.text);
    } catch (err) {
      setLoadError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (customerId === null) {
      setPreview(null);
      setSelectedProduct("");
      setMessageText("");
      setLoadError(null);
      setLoading(false);
      return;
    }
    void loadPreview(customerId);
  }, [customerId, loadPreview]);

  const handleSelectProduct = (productKey: string) => {
    if (customerId === null || productKey === selectedProduct) return;
    setSelectedProduct(productKey);
    void loadPreview(customerId, productKey);
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (customerId === null || !preview) return;
    const trimmed = messageText.trim();
    if (!trimmed) return;

    const url = preview.phone_digits
      ? `https://wa.me/${preview.phone_digits}?text=${encodeURIComponent(trimmed)}`
      : preview.url;

    window.open(url, "_blank", "noopener,noreferrer");
    toast(`נפתחה הודעת WhatsApp ל${preview.customer_name}`, "success");
    onClose();
    await onOpened(customerId);
  };

  return (
    <ModalDialog
      id="whatsappPreviewDlg"
      className="email-preview-dialog"
      open={customerId !== null}
      onClose={onClose}
      labelledBy={titleId}
    >
      <div className="dlg-form">
        <div className="dlg-head">
          <h2 id={titleId} className="email-preview-title">
            <span className="wa-title-badge">
              <Icon name="whatsapp" size={18} />
            </span>
            <span>תצוגה מקדימה ל-WhatsApp</span>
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
            <form
              id="whatsappPreviewForm"
              className="email-preview-form"
              onSubmit={(e) => void handleSubmit(e)}
            >
              <div className="email-recipient-box">
                <div className="email-recipient-row">
                  <span className="muted">נמען:</span>
                  <strong>{preview.customer_name}</strong>
                  <span className="email-recipient-addr tabular-nums" dir="ltr">
                    {preview.phone}
                  </span>
                </div>
                <small className="field-hint">
                  שום הודעה לא נשלחת אוטומטית — הכפתור פותח את WhatsApp עם הטקסט המוכן לאישורך הסופי.
                </small>
              </div>

              {preview.product_options.length > 1 && (
                <div className="wa-show-picker">
                  <span className="field-label-text">באיזה מופע מדובר בהודעה הזו?</span>
                  <div className="wa-show-chips" role="group" aria-label="בחירת מופע להודעה">
                    {preview.product_options.map((opt) => (
                      <button
                        key={opt.key}
                        type="button"
                        className={selectedProduct === opt.key ? "chip-btn on" : "chip-btn"}
                        aria-pressed={selectedProduct === opt.key}
                        disabled={loading}
                        onClick={() => handleSelectProduct(opt.key)}
                      >
                        {opt.title}
                      </button>
                    ))}
                  </div>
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
          <button type="button" className="ghost" onClick={onClose}>
            ביטול
          </button>
          {preview && (
            <button
              type="submit"
              form="whatsappPreviewForm"
              className="wa-primary-btn"
              disabled={!messageText.trim() || loading}
            >
              <Icon name="whatsapp" size={16} />
              <span>פתח ב-WhatsApp</span>
            </button>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
