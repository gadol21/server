import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Icon } from "./Icon.js";
import { ModalDialog } from "./ModalDialog.js";

export interface ConfirmOptions {
  title: string;
  message: string;
  details?: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: "danger" | "primary";
}

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn | null>(null);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const titleId = useId();
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const resolverRef = useRef<((confirmed: boolean) => void) | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);
  const confirmBtnRef = useRef<HTMLButtonElement>(null);

  const settle = useCallback((confirmed: boolean) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setOptions(null);
    resolve?.(confirmed);
  }, []);

  const confirm = useCallback((nextOptions: ConfirmOptions): Promise<boolean> => {
    if (resolverRef.current) {
      resolverRef.current(false);
      resolverRef.current = null;
    }
    return new Promise<boolean>((resolve) => {
      resolverRef.current = resolve;
      setOptions(nextOptions);
    });
  }, []);

  useEffect(() => {
    if (!options) return;
    const isDanger = (options.tone ?? "danger") === "danger";
    queueMicrotask(() => {
      if (isDanger) cancelBtnRef.current?.focus();
      else confirmBtnRef.current?.focus();
    });
  }, [options]);

  useEffect(() => {
    return () => {
      resolverRef.current?.(false);
      resolverRef.current = null;
    };
  }, []);

  const tone = options?.tone ?? "danger";

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <ModalDialog
        id="confirmDlg"
        className="confirm-dialog"
        open={options !== null}
        onClose={() => settle(false)}
        labelledBy={titleId}
      >
        {options && (
          <div className="dlg-form">
            <div className="dlg-head">
              <h2 id={titleId} className="confirm-heading">
                {tone === "danger" && (
                  <span className="confirm-warn-icon">
                    <Icon name="alert-triangle" size={18} />
                  </span>
                )}
                <span>{options.title}</span>
              </h2>
              <button
                type="button"
                className="icon-close"
                aria-label="סגור"
                onClick={() => settle(false)}
              >
                <Icon name="x" size={18} />
              </button>
            </div>
            <div className="confirm-body">
              <p className="confirm-message">{options.message}</p>
              {options.details && <p className="confirm-details">{options.details}</p>}
            </div>
            <div className="dlg-actions">
              <div className="spacer" />
              <button
                ref={cancelBtnRef}
                type="button"
                className="ghost"
                onClick={() => settle(false)}
              >
                {options.cancelLabel ?? "ביטול"}
              </button>
              <button
                ref={confirmBtnRef}
                type="button"
                className={tone === "danger" ? "danger-solid" : "primary"}
                onClick={() => settle(true)}
              >
                {options.confirmLabel}
              </button>
            </div>
          </div>
        )}
      </ModalDialog>
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): ConfirmFn {
  const ctx = useContext(ConfirmContext);
  if (!ctx) {
    throw new Error("useConfirm must be used within a ConfirmProvider");
  }
  return ctx;
}
