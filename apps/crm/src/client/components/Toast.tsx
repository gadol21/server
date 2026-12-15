import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode,
} from "react";
import { Icon } from "./Icon.js";

export type ToastVariant = "default" | "success" | "error";

interface ToastState {
  text: string;
  variant: ToastVariant;
  visible: boolean;
  nonce: number;
}

type ShowToastFn = (msg: string, variant?: ToastVariant) => void;

const ToastContext = createContext<ShowToastFn | null>(null);

function durationForVariant(variant: ToastVariant): number {
  return variant === "error" ? 7000 : 3500;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toastState, setToastState] = useState<ToastState>({
    text: "",
    variant: "default",
    visible: false,
    nonce: 0,
  });
  const toastRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const priorFocusRef = useRef<HTMLElement | null>(null);

  const scheduleHide = useCallback((variant: ToastVariant) => {
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setToastState((prev) => ({ ...prev, visible: false }));
    }, durationForVariant(variant));
  }, []);

  const dismiss = useCallback(() => {
    window.clearTimeout(timerRef.current);
    const el = toastRef.current;
    const focusedInside = Boolean(el && document.activeElement && el.contains(document.activeElement));
    setToastState((prev) => ({ ...prev, visible: false }));
    if (focusedInside && priorFocusRef.current?.isConnected) {
      priorFocusRef.current.focus();
    }
    priorFocusRef.current = null;
  }, []);

  const showToast = useCallback(
    (msg: string, variant?: ToastVariant) => {
      const resolvedVariant: ToastVariant =
        variant ?? (msg.includes("✓") ? "success" : "default");
      const cleanMsg =
        resolvedVariant === "success"
          ? msg.replace(/\s*✓\s*/g, " ").replace(/\s{2,}/g, " ").trim()
          : msg;

      setToastState((prev) => ({
        text: cleanMsg,
        variant: resolvedVariant,
        visible: true,
        nonce: prev.nonce + 1,
      }));
      scheduleHide(resolvedVariant);
    },
    [scheduleHide],
  );

  useEffect(() => {
    const el = toastRef.current as (HTMLDivElement & {
      showPopover?: () => void;
      hidePopover?: () => void;
    }) | null;
    if (!el) return;

    if (toastState.visible) {
      if (typeof el.showPopover === "function") {
        try {
          if (el.matches(":popover-open")) el.hidePopover?.();
          el.showPopover();
        } catch {
          // Ignore if popover top-layer API is unavailable
        }
      }
    } else if (typeof el.hidePopover === "function") {
      try {
        if (el.matches(":popover-open")) el.hidePopover();
      } catch {
        // Ignore
      }
    }
  }, [toastState.visible, toastState.nonce]);

  useEffect(() => {
    return () => {
      window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleMouseEnter = () => {
    window.clearTimeout(timerRef.current);
  };

  const handleMouseLeave = () => {
    const el = toastRef.current;
    if (!toastState.visible) return;
    if (el && document.activeElement && el.contains(document.activeElement)) return;
    scheduleHide(toastState.variant);
  };

  const handleFocusCapture = (e: FocusEvent<HTMLDivElement>) => {
    if (
      e.relatedTarget instanceof HTMLElement &&
      !toastRef.current?.contains(e.relatedTarget)
    ) {
      priorFocusRef.current = e.relatedTarget;
    }
    window.clearTimeout(timerRef.current);
  };

  const handleBlurCapture = (e: FocusEvent<HTMLDivElement>) => {
    const nextFocused = e.relatedTarget as Node | null;
    if (!toastState.visible) return;
    if (!nextFocused || !toastRef.current?.contains(nextFocused)) {
      scheduleHide(toastState.variant);
    }
  };

  const className = [
    toastState.variant === "success" ? "toast-success" : "",
    toastState.variant === "error" ? "toast-error" : "",
    toastState.visible ? "show" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const supportsPopover =
    typeof HTMLElement !== "undefined" &&
    typeof (HTMLElement.prototype as { showPopover?: unknown }).showPopover === "function";

  return (
    <ToastContext.Provider value={showToast}>
      {children}
      <div
        ref={toastRef}
        id="toast"
        popover={supportsPopover ? "manual" : undefined}
        role={toastState.variant === "error" ? "alert" : "status"}
        aria-live={toastState.variant === "error" ? "assertive" : "polite"}
        aria-atomic="true"
        className={className || undefined}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onFocusCapture={handleFocusCapture}
        onBlurCapture={handleBlurCapture}
      >
        {toastState.variant === "success" && (
          <Icon name="check-circle" size={16} className="toast-icon" />
        )}
        {toastState.variant === "error" && (
          <Icon name="alert-triangle" size={16} className="toast-icon toast-icon-error" />
        )}
        {toastState.text && <span className="toast-text">{toastState.text}</span>}
        {toastState.visible && (
          <button
            type="button"
            className="toast-close"
            aria-label="סגור הודעה"
            onClick={dismiss}
          >
            <Icon name="x" size={14} />
          </button>
        )}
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
