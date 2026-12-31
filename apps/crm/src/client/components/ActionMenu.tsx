import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type { IconName } from "../icons.js";
import { Icon } from "./Icon.js";

export interface ActionMenuItem {
  id: string;
  label: string;
  icon?: IconName;
  meta?: string;
  disabled?: boolean;
  tone?: "default" | "danger";
  href?: string;
  separatorBefore?: boolean;
  onSelect?: () => void;
}

export interface ActionMenuProps {
  menuLabel: string;
  items: readonly ActionMenuItem[];
  triggerLabel?: string;
  triggerAriaLabel?: string;
  triggerClassName?: string;
  disabled?: boolean;
  minWidth?: number;
}

const VIEWPORT_MARGIN = 8;

export function ActionMenu({
  menuLabel,
  items,
  triggerLabel,
  triggerAriaLabel,
  triggerClassName,
  disabled = false,
  minWidth = 196,
}: ActionMenuProps) {
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<CSSProperties | undefined>(undefined);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLElement | null>>([]);
  const pendingFocusIndexRef = useRef<number | null>(null);
  const menuId = useId();

  const estimatedHeight = Math.min(320, items.length * 42 + 16);

  const computeMenuPosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0 && rect.top === 0 && rect.left === 0) {
      setMenuStyle(undefined);
      return;
    }
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const width = Math.max(minWidth, Math.round(rect.width));
    const spaceBelow = vh - rect.bottom;
    const openUpward = spaceBelow < estimatedHeight && rect.top > estimatedHeight;

    let left = rect.left;
    if (left + width > vw - VIEWPORT_MARGIN) {
      left = rect.right - width;
    }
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
  }, [estimatedHeight, minWidth]);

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
    const onScrollOrResize = () => computeMenuPosition();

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
    if (e.key === "ArrowDown") {
      e.preventDefault();
      pendingFocusIndexRef.current = 0;
      setOpen(true);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      pendingFocusIndexRef.current = Math.max(0, items.length - 1);
      setOpen(true);
    }
  };

  const handleMenuKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const focusable = itemRefs.current.filter(
      (el): el is HTMLElement =>
        el !== null && !(el instanceof HTMLButtonElement && el.disabled),
    );
    if (focusable.length === 0) return;
    const currentIndex = focusable.findIndex((el) => el === document.activeElement);

    if (e.key === "ArrowDown") {
      e.preventDefault();
      focusable[currentIndex < 0 ? 0 : (currentIndex + 1) % focusable.length]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focusable[currentIndex <= 0 ? focusable.length - 1 : currentIndex - 1]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      focusable[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      focusable[focusable.length - 1]?.focus();
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

  if (items.length === 0) return null;

  return (
    <div
      ref={wrapRef}
      className="action-menu-wrap"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        className={
          triggerClassName ??
          (triggerLabel ? "action-menu-trigger has-label" : "action-menu-trigger icon-only")
        }
        aria-label={triggerAriaLabel ?? (triggerLabel ? undefined : menuLabel)}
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
        {triggerLabel ? (
          <>
            <span>{triggerLabel}</span>
            <Icon name="chevron-down" size={14} className={open ? "icon-rotated-180" : ""} />
          </>
        ) : (
          <Icon name="more-horizontal" size={17} />
        )}
      </button>

      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={menuLabel}
          className="action-menu-popover"
          style={menuStyle}
          onKeyDown={handleMenuKeyDown}
        >
          {items.map((item, idx) => (
            <div key={item.id}>
              {item.separatorBefore && <hr className="action-menu-sep" aria-hidden="true" />}
              {item.href ? (
                <a
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
                  role="menuitem"
                  href={item.href}
                  className="action-menu-item"
                  onClick={() => {
                    setOpen(false);
                    item.onSelect?.();
                  }}
                >
                  {item.icon && <Icon name={item.icon} size={15} />}
                  <span className="action-menu-item-label">{item.label}</span>
                  {item.meta && (
                    <span className="action-menu-item-meta tabular-nums">{item.meta}</span>
                  )}
                </a>
              ) : (
                <button
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
                  type="button"
                  role="menuitem"
                  disabled={item.disabled}
                  className={
                    item.tone === "danger"
                      ? "action-menu-item is-danger"
                      : "action-menu-item"
                  }
                  onClick={() => {
                    setOpen(false);
                    item.onSelect?.();
                  }}
                >
                  {item.icon && <Icon name={item.icon} size={15} />}
                  <span className="action-menu-item-label">{item.label}</span>
                  {item.meta && (
                    <span className="action-menu-item-meta tabular-nums">{item.meta}</span>
                  )}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
