import { useEffect, useRef, useState } from "react";
import type { EmailMode } from "../../shared/types.js";
import { Icon } from "./Icon.js";

export interface HeaderProps {
  businessName: string;
  emailMode: EmailMode;
  onNewCustomer: () => void;
  onOpenImport: () => void;
  onOpenSettings: () => void;
  onOpenHelp: () => void;
}

export function Header({
  businessName,
  emailMode,
  onNewCustomer,
  onOpenImport,
  onOpenSettings,
  onOpenHelp,
}: HeaderProps) {
  const isReal = emailMode === "real";
  const [menuOpen, setMenuOpen] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  const handleMenuAction = (fn: () => void) => {
    setMenuOpen(false);
    fn();
  };

  return (
    <>
      <a href="#tableWrap" className="skip-link">
        דלג לתוכן הראשי
      </a>

      <header className="top">
        <div className="top-inner">
          <div className="top-brand">
            <h1>
              <span className="icon-slot brand-icon">
                <img
                  src="/icon-192.png"
                  alt=""
                  width={32}
                  height={32}
                  decoding="async"
                  className="brand-logo"
                />
              </span>
              <span id="bizName">{businessName}</span>
            </h1>
            {!isReal && (
              <button
                id="mailMode"
                type="button"
                className="pill pill-demo desktop-only-inline"
                title="לחץ להסבר על מצב התרגול וחיבור מייל פעיל"
                onClick={onOpenHelp}
              >
                <Icon name="info" size={14} />
                <span>מצב תרגול (מייל לא נשלח)</span>
              </button>
            )}
          </div>

          <div className="top-actions" ref={menuWrapRef}>
            <button
              id="newCustomerBtn"
              className="primary desktop-only-inline"
              type="button"
              onClick={onNewCustomer}
            >
              <span className="icon-slot">
                <Icon name="plus" size={16} />
              </span>
              <span>לקוח חדש</span>
            </button>

            <button
              id="manageMenuBtn"
              className="ghost"
              type="button"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
            >
              <span className="icon-slot desktop-only-inline">
                <Icon name="settings" size={16} />
              </span>
              <span className="icon-slot mobile-only-inline">
                <Icon name="menu" size={18} />
              </span>
              <span className="btn-label-full">ניהול והגדרות</span>
              <span className="btn-label-short">תפריט</span>
            </button>

            {menuOpen && (
              <div className="header-menu" role="menu" aria-label="תפריט ניהול והגדרות">
                {!isReal && (
                  <button
                    type="button"
                    role="menuitem"
                    className="header-menu-item header-menu-demo mobile-only-flex"
                    onClick={() => handleMenuAction(onOpenHelp)}
                  >
                    <Icon name="info" size={16} />
                    <span>מצב תרגול (מייל לא נשלח)</span>
                  </button>
                )}
                <button
                  id="importBtn"
                  type="button"
                  role="menuitem"
                  className="header-menu-item"
                  onClick={() => handleMenuAction(onOpenImport)}
                >
                  <Icon name="file-up" size={16} />
                  <span>ייבוא לקוחות מקובץ / גיליון</span>
                </button>
                <button
                  id="settingsBtn"
                  type="button"
                  role="menuitem"
                  className="header-menu-item"
                  onClick={() => handleMenuAction(onOpenSettings)}
                >
                  <Icon name="settings" size={16} />
                  <span>הגדרות עסק, מופעים ותבניות</span>
                </button>
                <div className="header-menu-sep" role="separator" />
                <button
                  id="helpBtn"
                  type="button"
                  role="menuitem"
                  className="header-menu-item muted-item"
                  onClick={() => handleMenuAction(onOpenHelp)}
                >
                  <Icon name="help-circle" size={16} />
                  <span>עזרה מהירה ומצב שליחת מייל</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Mobile Bottom Thumb-Zone Primary Action Bar */}
      <div className="mobile-fab-bar mobile-only-flex">
        <button
          id="mobileNewCustomerBtn"
          type="button"
          className="primary mobile-fab-btn"
          onClick={onNewCustomer}
        >
          <Icon name="plus" size={18} />
          <span>לקוח חדש</span>
        </button>
      </div>
    </>
  );
}
