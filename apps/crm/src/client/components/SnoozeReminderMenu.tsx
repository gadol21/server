import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  computeReminderSnoozeDate,
  PAYMENT_REMINDER_SNOOZE_LABELS,
  PAYMENT_REMINDER_SNOOZE_PRESETS,
  type PaymentReminderSnoozePreset,
} from "../../shared/paymentTerms.js";
import { fmtDayMonth } from "../dateUtils.js";
import { Icon } from "./Icon.js";

export interface SnoozeReminderMenuProps {
  todayIso: string;
  disabled?: boolean;
  /** Matches surrounding button rhythm: strip (Reminders banner), compact (Today row), dialog (PerformanceDialog) */
  variant?: "strip" | "compact" | "dialog";
  /** Accessible menu label describing the snooze target */
  menuLabel?: string;
  onSelect: (preset: PaymentReminderSnoozePreset, untilIso: string) => void | Promise<void>;
}

const MENU_MIN_WIDTH = 188;
const MENU_ESTIMATED_HEIGHT = 152;
const VIEWPORT_MARGIN = 8;

export function SnoozeReminderMenu({
  todayIso,
  disabled = false,
  variant = "strip",
  menuLabel = "דחיית תזכורת",
  onSelect,
}: SnoozeReminderMenuProps) {
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<CSSProperties | undefined>(undefined);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const pendingFocusIndexRef = useRef<number | null>(null);
  const menuId = useId();

  const options = useMemo(
    () =>
      PAYMENT_REMINDER_SNOOZE_PRESETS.map((preset) => {
        const untilIso = computeReminderSnoozeDate(todayIso, preset);
        return {
          preset,
          label: PAYMENT_REMINDER_SNOOZE_LABELS[preset],
          untilIso,
          shortDate: fmtDayMonth(untilIso),
        };
      }),
    [todayIso],
  );

  const computeMenuPosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    // In headless/jsdom environments without layout metrics, fall back to static CSS positioning.
    if (rect.width === 0 && rect.height === 0 && rect.top === 0 && rect.left === 0) {
      setMenuStyle(undefined);
      return;
    }
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const width = Math.max(MENU_MIN_WIDTH, Math.round(rect.width));
    const spaceBelow = vh - rect.bottom;
    const openUpward = spaceBelow < MENU_ESTIMATED_HEIGHT && rect.top > MENU_ESTIMATED_HEIGHT;

    // Align to the trigger's right edge in RTL, clamped cleanly inside the viewport.
    let left = rect.right - width;
    if (left < VIEWPORT_MARGIN) left = VIEWPORT_MARGIN;
    if (left + width > vw - VIEWPORT_MARGIN) {
      left = Math.max(VIEWPORT_MARGIN, vw - width - VIEWPORT_MARGIN);
    }

    const style: CSSProperties = {
      position: "fixed",
      left: `${Math.round(left)}px`,
      minWidth: `${width}px`,
    };
    if (openUpward) {
      style.bottom = `${Math.round(vh - rect.top + 6)}px`;
      style.top = "auto";
    } else {
      style.top = `${Math.round(rect.bottom + 6)}px`;
      style.bottom = "auto";
    }
    setMenuStyle(style);
  }, []);

  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) {
      queueMicrotask(() => triggerRef.current?.focus());
    }
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    computeMenuPosition();
  }, [open, computeMenuPosition]);

  useEffect(() => {
    if (!open) return;

    if (pendingFocusIndexRef.current !== null) {
      const idx = pendingFocusIndexRef.current;
      pendingFocusIndexRef.current = null;
      itemRefs.current[idx]?.focus();
    }

    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeMenu(true);
      }
    };
    const onScrollOrResize = () => {
      computeMenuPosition();
    };

    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("scroll", onScrollOrResize, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("scroll", onScrollOrResize, true);
    };
  }, [open, closeMenu, computeMenuPosition]);

  const handleTriggerKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        pendingFocusIndexRef.current = 0;
        setOpen(true);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      pendingFocusIndexRef.current = options.length - 1;
      setOpen(true);
    }
  };

  const handleMenuKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = itemRefs.current.filter((el): el is HTMLButtonElement => el !== null);
    if (items.length === 0) return;
    const currentIndex = items.findIndex((el) => el === document.activeElement);

    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
      items[next]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prev = currentIndex <= 0 ? items.length - 1 : currentIndex - 1;
      items[prev]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      items[items.length - 1]?.focus();
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

  const handleSelectOption = (preset: PaymentReminderSnoozePreset, untilIso: string) => {
    setOpen(false);
    void onSelect(preset, untilIso);
  };

  const triggerClass =
    variant === "compact"
      ? "snooze-btn snooze-menu-trigger"
      : variant === "dialog"
        ? "ghost compact-btn snooze-menu-trigger"
        : "ghost btn-sm snooze-menu-trigger";

  return (
    <div
      ref={wrapRef}
      className={`snooze-menu-wrap snooze-menu-wrap-${variant}`}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        ref={triggerRef}
        type="button"
        className={triggerClass}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => {
          if (open) {
            setOpen(false);
          } else {
            pendingFocusIndexRef.current = null;
            setOpen(true);
          }
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        <Icon name="clock" size={variant === "compact" ? 12 : 14} />
        <span>דחה תזכורת</span>
        <Icon name="chevron-down" size={12} className={open ? "icon-rotated-180" : ""} />
      </button>

      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={menuLabel}
          className="snooze-menu-list"
          style={menuStyle}
          onKeyDown={handleMenuKeyDown}
        >
          {options.map((opt, idx) => (
            <button
              key={opt.preset}
              ref={(el) => {
                itemRefs.current[idx] = el;
              }}
              type="button"
              role="menuitem"
              className="snooze-menu-item"
              onClick={() => handleSelectOption(opt.preset, opt.untilIso)}
            >
              <span className="snooze-menu-item-label">{opt.label}</span>
              <span className="snooze-menu-item-date tabular-nums">{opt.shortDate}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
