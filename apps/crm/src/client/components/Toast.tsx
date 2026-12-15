import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "./Icon.js";

export type ToastVariant = "default" | "success";

interface ToastState {
  text: string;
  isSuccess: boolean;
  visible: boolean;
}

type ShowToastFn = (msg: string, variant?: ToastVariant) => void;

const ToastContext = createContext<ShowToastFn | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toastState, setToastState] = useState<ToastState>({
    text: "",
    isSuccess: false,
    visible: false,
  });
  const timerRef = useRef<number | undefined>(undefined);

  const showToast = useCallback((msg: string, variant?: ToastVariant) => {
    const isSuccess = variant === "success" || (variant === undefined && msg.includes("✓"));
    const cleanMsg = isSuccess
      ? msg.replace(/\s*✓\s*/g, " ").replace(/\s{2,}/g, " ").trim()
      : msg;

    setToastState({ text: cleanMsg, isSuccess, visible: true });
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setToastState((prev) => ({ ...prev, visible: false }));
    }, 3200);
  }, []);

  useEffect(() => {
    return () => {
      window.clearTimeout(timerRef.current);
    };
  }, []);

  const className = [
    toastState.isSuccess ? "toast-success" : "",
    toastState.visible ? "show" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <ToastContext.Provider value={showToast}>
      {children}
      <div id="toast" role="status" aria-live="polite" className={className || undefined}>
        {toastState.isSuccess && <Icon name="check-circle" size={16} className="toast-icon" />}
        {toastState.text && <span>{toastState.text}</span>}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ShowToastFn {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error("useToast must be used within a ToastProvider");
  }
  return ctx;
}
