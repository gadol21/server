import type { EmailMode } from "../../shared/types.js";
import { Icon } from "./Icon.js";

export interface HeaderProps {
  businessName: string;
  emailMode: EmailMode;
  onNewCustomer: () => void;
  onOpenImport: () => void;
  onRunFollowups: () => void;
  onOpenSettings: () => void;
  runningFollowups?: boolean;
}

export function Header({
  businessName,
  emailMode,
  onNewCustomer,
  onOpenImport,
  onRunFollowups,
  onOpenSettings,
  runningFollowups = false,
}: HeaderProps) {
  const isReal = emailMode === "real";

  return (
    <>
      <header className="top">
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
          <span id="mailMode" className={isReal ? "pill real" : "pill"}>
            {isReal ? "מייל: פעיל" : "מייל: מצב הדגמה (לא נשלח בפועל)"}
          </span>
        </div>
        <div className="spacer" />
        <div className="top-actions">
          <button id="newCustomerBtn" className="primary" type="button" onClick={onNewCustomer}>
            <span className="icon-slot">
              <Icon name="user-plus" size={16} />
            </span>
            <span className="btn-label-full">יצירת לקוח/ה</span>
            <span className="btn-label-short">חדש</span>
          </button>
          <button
            id="importBtn"
            className="ghost"
            type="button"
            aria-label="ייבוא לקוחות"
            title="ייבוא לקוחות מ-Excel / CSV / Word / Google"
            onClick={onOpenImport}
          >
            <span className="icon-slot">
              <Icon name="file-up" size={16} />
            </span>
            <span className="btn-label">ייבוא לקוחות</span>
          </button>
          <button
            id="runNow"
            className="ghost"
            type="button"
            aria-label="בדוק מעקבים"
            title="בדוק עכשיו אם יש מיילי מעקב שהגיע זמנם"
            disabled={runningFollowups}
            onClick={onRunFollowups}
          >
            <span className="icon-slot">
              <Icon name="timer" size={16} />
            </span>
            <span className="btn-label">בדוק מעקבים</span>
          </button>
          <button
            id="settingsBtn"
            className="ghost"
            type="button"
            aria-label="הגדרות"
            title="עריכת פרטי עסק, סטטוסים, מוצרים ותבניות הודעה"
            onClick={onOpenSettings}
          >
            <span className="icon-slot">
              <Icon name="settings" size={16} />
            </span>
            <span className="btn-label">הגדרות</span>
          </button>
        </div>
      </header>
      {!isReal && (
        <div id="mobileMailBanner" className="mobile-mail-banner mobile-only" role="note">
          <Icon name="alert-triangle" size={15} />
          <span>מצב הדגמה – מיילים לא נשלחים בפועל</span>
        </div>
      )}
    </>
  );
}
