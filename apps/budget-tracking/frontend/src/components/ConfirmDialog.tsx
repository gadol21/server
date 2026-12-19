import { openReactDialog } from "./openReactDialog";

export interface ConfirmOptions {
  title: string;
  body: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

/** Styled in-app confirmation modal replacing native window.confirm(). Resolves true only when explicitly confirmed. */
export function confirmDialog({ title, body, confirmLabel = "אישור", cancelLabel = "ביטול", danger = false }: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean, close: () => void) => {
      if (settled) return;
      settled = true;
      close();
      resolve(ok);
    };
    openReactDialog((close) => {
      const dismiss = () => finish(false, close);
      return (
        <div
          className="confirm-dialog"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              dismiss();
            }
          }}
        >
          <h2 className="dialog-title">{title}</h2>
          <p className="confirm-body">{body}</p>
          <div className="actions">
            <button type="button" className="btn" onClick={dismiss}>
              {cancelLabel}
            </button>
            <button type="button" className={danger ? "btn danger" : "btn primary"} onClick={() => finish(true, close)}>
              {confirmLabel}
            </button>
          </div>
        </div>
      );
    }, "confirm");
    const dlg = document.querySelector<HTMLDialogElement>("dialog.confirm:last-of-type");
    dlg?.addEventListener(
      "close",
      () => {
        if (!settled) {
          settled = true;
          resolve(false);
        }
      },
      { once: true },
    );
  });
}
