import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { getTopOpenModal, subscribeOpenModals } from "../modalStack.js";
import { Icon } from "./Icon.js";

export type ToastVariant = "default" | "success" | "error";

export interface ToastAction {
  label: string;
  onClick: () => void | Promise<void>;
}

interface ToastState {
  text: string;
  variant: ToastVariant;
  action: ToastAction | null;
  visible: boolean;
  nonce: number;
}

type ShowToastFn = (msg: string, variant?: ToastVariant, action?: ToastAction) => void;

const ToastContext = createContext<ShowToastFn | null>(null);

function durationForVariant(variant: ToastVariant, hasAction: boolean): number {
  if (variant === "error") return 7000;
  return hasAction ? 6500 : 3500;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toastState, setToastState] = useState<ToastState>({
    text: "",
    variant: "default",
    action: null,
    visible: false,
    nonce: 0,
  });
  const toastRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const priorFocusRef = useRef<HTMLElement | null>(null);
  const activeModalDialog = useSyncExternalStore(
    subscribeOpenModals,
    getTopOpenModal,
    () => null,
  );
  const portalTarget =
    activeModalDialog && activeModalDialog.isConnected ? activeModalDialog : null;

  const scheduleHide = useCallback((variant: ToastVariant, hasAction: boolean) => {
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setToastState((prev) => ({ ...prev, visible: false, action: null }));
    }, durationForVariant(variant, hasAction));
  }, []);

  const dismiss = useCallback(() => {
    window.clearTimeout(timerRef.current);
    const el = toastRef.current;
    const focusedInside = Boolean(el && document.activeElement && el.contains(document.activeElement));
    setToastState((prev) => ({ ...prev, visible: false, action: null }));
    if (focusedInside && priorFocusRef.current?.isConnected) {
      priorFocusRef.current.focus();
    }
    priorFocusRef.current = null;
  }, []);

  const showToast = useCallback(
    (msg: string, variant?: ToastVariant, action?: ToastAction) => {
      const resolvedVariant: ToastVariant =
        variant ?? (msg.includes("✓") ? "success" : "default");
      const cleanMsg =
        resolvedVariant === "success"
          ? msg.replace(/\s*✓\s*/g, " ").replace(/\s{2,}/g, " ").trim()
          : msg;

      setToastState((prev) => ({
        text: cleanMsg,
        variant: resolvedVariant,
        action: action ?? null,
        visible: true,
        nonce: prev.nonce + 1,
      }));
      scheduleHide(resolvedVariant, Boolean(action));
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
  }, [toastState.visible, toastState.nonce, portalTarget]);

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
    scheduleHide(toastState.variant, Boolean(toastState.action));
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
      scheduleHide(toastState.variant, Boolean(toastState.action));
    }
  };

  const handleActionClick = () => {
    const action = toastState.action;
    if (!action) return;
    dismiss();
    void action.onClick();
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

  const isVisibleError = toastState.visible && toastState.variant === "error";

  const toastElement = (
    <div
      ref={toastRef}
      id="toast"
      popover={supportsPopover ? "manual" : undefined}
      role={isVisibleError ? "alert" : "status"}
      aria-live={isVisibleError ? "assertive" : "polite"}
      aria-atomic="true"
      className={className || undefined}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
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
      {toastState.visible && toastState.action && (
        <button
          type="button"
          className="toast-action"
          onClick={handleActionClick}
        >
          {toastState.action.label}
        </button>
      )}
      {toastState.visible && (
        <button
          type="button"
          className="toast-close"
          aria-label="סגור הודעה"
          popoverTarget={supportsPopover ? "toast" : undefined}
          popoverTargetAction={supportsPopover ? "hide" : undefined}
          onClick={dismiss}
        >
          <Icon name="x" size={14} />
        </button>
      )}
    </div>
  );

  return (
    <ToastContext.Provider value={showToast}>
      {children}
      {portalTarget ? createPortal(toastElement, portalTarget) : toastElement}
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
