import { useEffect, useRef, useState } from "react";
import type { EmailMode } from "../../shared/types.js";
import { fmtDayMonth } from "../dateUtils.js";
import type { AppSection } from "../urlState.js";
import { Icon } from "./Icon.js";

export interface HeaderProps {
  businessName: string;
  emailMode: EmailMode;
  section: AppSection;
  upcomingPerformancesCount: number;
  pendingSumitCount?: number;
  pendingCalendarLessonsCount?: number;
  googleCalendarConfigured?: boolean;
  selectedPerformanceDate?: string | null;
  onSelectSection: (section: AppSection) => void;
  onGoHome: () => void;
  onNewCustomer: () => void;
  onNewPerformance: () => void;
  onOpenSumitReceipts?: () => void;
  onOpenCalendarLessons?: () => void;
  onOpenImport: () => void;
  onOpenSettings: () => void;
  onOpenNotifications?: () => void;
  onOpenHelp: () => void;
  canInstallPwa?: boolean;
  onInstallPwa?: () => void;
}

export function Header({
  businessName,
  emailMode,
  section,
  upcomingPerformancesCount,
  pendingSumitCount = 0,
  pendingCalendarLessonsCount = 0,
  googleCalendarConfigured = false,
  selectedPerformanceDate = null,
  onSelectSection,
  onGoHome,
  onNewCustomer,
  onNewPerformance,
  onOpenSumitReceipts,
  onOpenCalendarLessons,
  onOpenImport,
  onOpenSettings,
  onOpenNotifications,
  onOpenHelp,
  canInstallPwa = false,
  onInstallPwa,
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

  const handleBrandClick = () => {
    setMenuOpen(false);
    onGoHome();
  };

  const onPerformances = section === "performances";
  const onSettings = section === "settings";

  return (
    <>
      <a href={onSettings ? "#settingsWorkspace" : "#tableWrap"} className="skip-link">
        דלג לתוכן הראשי
      </a>

      <header className="top">
        <div className="top-inner">
          <div className="top-brand">
            <h1>
              <button
                id="brandHomeBtn"
                type="button"
                className="brand-home-btn"
                title="חזרה לדף הראשי"
                onClick={handleBrandClick}
              >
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
              </button>
            </h1>

            <nav className="header-section-nav desktop-only-inline" aria-label="אזורים במערכת">
              <button
                id="navCustomersBtn"
                type="button"
                className={section === "customers" ? "section-nav-btn active" : "section-nav-btn"}
                aria-current={section === "customers" ? "page" : undefined}
                onClick={() => onSelectSection("customers")}
              >
                <span>לקוחות ותלמידים</span>
              </button>
              <button
                id="navPerformancesBtn"
                type="button"
                className={section === "performances" ? "section-nav-btn active" : "section-nav-btn"}
                aria-current={section === "performances" ? "page" : undefined}
                onClick={() => onSelectSection("performances")}
              >
                <Icon name="calendar-days" size={14} />
                <span>הופעות ושיעורים</span>
                {upcomingPerformancesCount > 0 && (
                  <span className="section-nav-count tabular-nums">
                    {upcomingPerformancesCount}
                  </span>
                )}
              </button>
            </nav>

            {!isReal && (
              <button
                id="mailMode"
                type="button"
                className="pill pill-demo desktop-only-inline"
                title="מצב תרגול — מיילים נרשמים בהיסטוריה ולא נשלחים בפועל. לחצי להסבר."
                onClick={onOpenHelp}
              >
                <Icon name="info" size={14} />
                <span>מצב תרגול</span>
              </button>
            )}
          </div>

          <div className="top-actions" ref={menuWrapRef}>
            {onOpenCalendarLessons && pendingCalendarLessonsCount > 0 && (
              <button
                id="headerCalendarLessonsBadgeBtn"
                type="button"
                className="sumit-header-pill"
                title="אירועים חדשים מיומן Google הדורשים השלמה לפני יצירת שיעור"
                onClick={onOpenCalendarLessons}
              >
                <Icon name="alert-triangle" size={14} />
                <span className="sumit-pill-label-full">שיעורים להשלמה</span>
                <span className="sumit-pill-label-short">יומן</span>
                <span className="sumit-pill-count tabular-nums">
                  {pendingCalendarLessonsCount}
                </span>
              </button>
            )}

            {onOpenSumitReceipts && pendingSumitCount > 0 && (
              <button
                id="headerSumitBadgeBtn"
                type="button"
                className="sumit-header-pill"
                title="קבלות Sumit הממתינות לאישור והתאמה"
                onClick={onOpenSumitReceipts}
              >
                <Icon name="receipt" size={14} />
                <span className="sumit-pill-label-full">קבלות לאישור</span>
                <span className="sumit-pill-label-short">קבלות</span>
                <span className="sumit-pill-count tabular-nums">{pendingSumitCount}</span>
              </button>
            )}

            {onPerformances ? (
              <button
                id="newPerformanceBtn"
                className="primary desktop-only-inline"
                type="button"
                onClick={onNewPerformance}
              >
                <span className="icon-slot">
                  <Icon name="plus" size={16} />
                </span>
                <span>הופעה / שיעור חדש</span>
              </button>
            ) : (
              <button
                id="newCustomerBtn"
                className="primary desktop-only-inline"
                type="button"
                onClick={onNewCustomer}
              >
                <span className="icon-slot">
                  <Icon name="plus" size={16} />
                </span>
                <span>לקוח / תלמיד חדש</span>
              </button>
            )}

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
                {onOpenCalendarLessons &&
                  (googleCalendarConfigured || pendingCalendarLessonsCount > 0) && (
                    <button
                      id="calendarLessonImportsMenuBtn"
                      type="button"
                      role="menuitem"
                      className="header-menu-item"
                      onClick={() => handleMenuAction(onOpenCalendarLessons)}
                    >
                      <Icon name="calendar" size={16} />
                      <span>שיעורים מיומן Google</span>
                      {pendingCalendarLessonsCount > 0 && (
                        <span className="menu-count-badge tabular-nums">
                          {pendingCalendarLessonsCount}
                        </span>
                      )}
                    </button>
                  )}
                {onOpenSumitReceipts && (
                  <button
                    id="sumitReceiptsBtn"
                    type="button"
                    role="menuitem"
                    className="header-menu-item"
                    onClick={() => handleMenuAction(onOpenSumitReceipts)}
                  >
                    <Icon name="receipt" size={16} />
                    <span>קבלות Sumit והתאמות</span>
                    {pendingSumitCount > 0 && (
                      <span className="menu-count-badge tabular-nums">{pendingSumitCount}</span>
                    )}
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
                  <span>ייבוא לקוחות ותלמידים מקובץ / גיליון</span>
                </button>
                <button
                  id="settingsBtn"
                  type="button"
                  role="menuitem"
                  className="header-menu-item"
                  onClick={() => handleMenuAction(onOpenSettings)}
                >
                  <Icon name="settings" size={16} />
                  <span>הגדרות עסק, מופעים, שיעורים ותבניות</span>
                </button>
                {onOpenNotifications && (
                  <button
                    id="notificationsMenuBtn"
                    type="button"
                    role="menuitem"
                    className="header-menu-item"
                    onClick={() => handleMenuAction(onOpenNotifications)}
                  >
                    <Icon name="bell" size={16} />
                    <span>התראות לנייד ולמחשב</span>
                  </button>
                )}
                {canInstallPwa && onInstallPwa && (
                  <button
                    id="installPwaMenuBtn"
                    type="button"
                    role="menuitem"
                    className="header-menu-item"
                    onClick={() => handleMenuAction(onInstallPwa)}
                  >
                    <Icon name="download" size={16} />
                    <span>התקן כאפליקציה</span>
                  </button>
                )}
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

        {/* Mobile 2-Section Switcher Bar */}
        <nav className="mobile-section-nav mobile-only-flex" aria-label="אזורים במערכת">
          <button
            type="button"
            className={section === "customers" ? "mobile-sec-btn active" : "mobile-sec-btn"}
            aria-current={section === "customers" ? "page" : undefined}
            onClick={() => onSelectSection("customers")}
          >
            <span>לקוחות ותלמידים</span>
          </button>
          <button
            type="button"
            className={section === "performances" ? "mobile-sec-btn active" : "mobile-sec-btn"}
            aria-current={section === "performances" ? "page" : undefined}
            onClick={() => onSelectSection("performances")}
          >
            <Icon name="calendar-days" size={15} />
            <span>הופעות ושיעורים</span>
            {upcomingPerformancesCount > 0 && (
              <span className="section-nav-count tabular-nums">
                {upcomingPerformancesCount}
              </span>
            )}
          </button>
        </nav>
      </header>

      {/* Mobile Bottom Thumb-Zone Primary Action Bar */}
      {!onSettings && (
        <div className="mobile-fab-bar mobile-only-flex">
          {onPerformances ? (
            <button
              id="mobileNewPerformanceBtn"
              type="button"
              className="primary mobile-fab-btn"
              onClick={onNewPerformance}
            >
              <Icon name="plus" size={18} />
              <span>
                {selectedPerformanceDate
                  ? `קבע אירוע ל-${fmtDayMonth(selectedPerformanceDate)}`
                  : "הופעה / שיעור חדש"}
              </span>
            </button>
          ) : (
            <button
              id="mobileNewCustomerBtn"
              type="button"
              className="primary mobile-fab-btn"
              onClick={onNewCustomer}
            >
              <Icon name="plus" size={18} />
              <span>לקוח / תלמיד חדש</span>
            </button>
          )}
        </div>
      )}
    </>
  );
}
