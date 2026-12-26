import { useId } from "react";
import type { InstallGuideMode } from "../pwa.js";
import { Icon } from "./Icon.js";
import { ModalDialog } from "./ModalDialog.js";

export interface InstallPwaDialogProps {
  open: boolean;
  mode: InstallGuideMode;
  canPromptInstall: boolean;
  onPromptInstall: () => void;
  onClose: () => void;
}

export function InstallPwaDialog({
  open,
  mode,
  canPromptInstall,
  onPromptInstall,
  onClose,
}: InstallPwaDialogProps) {
  const titleId = useId();
  const isIos = mode === "ios";

  return (
    <ModalDialog id="installPwaDlg" open={open} onClose={onClose} labelledBy={titleId}>
      <div className="dlg-form">
        <div className="dlg-head">
          <h2 id={titleId} className="email-preview-title">
            <Icon name={isIos ? "smartphone" : "download"} size={18} />
            <span>התקנה כאפליקציה</span>
          </h2>
          <button
            type="button"
            className="icon-close"
            aria-label="סגור הוראות התקנה"
            onClick={onClose}
          >
            <Icon name="x" size={18} />
          </button>
        </div>

        <div className="dlg-scroll help-body">
          <div className="install-hero">
            <img
              src="/icon-192.png"
              alt=""
              width={48}
              height={48}
              className="install-hero-icon"
            />
            <div>
              <p className="install-hero-title">CRM הופעות וסדנאות</p>
              <p className="muted install-hero-sub">
                גישה מהירה מהמסך הראשי בחלון מלא ונקי, בלי שורת כתובת של הדפדפן.
              </p>
            </div>
          </div>

          {canPromptInstall ? (
            <section className="help-card">
              <h3>התקנה בלחיצה אחת</h3>
              <p>
                הדפדפן שלך תומך בהתקנה ישירה. לחצי על הכפתור למטה כדי להוסיף את המערכת למסך
                הראשי או לשולחן העבודה.
              </p>
            </section>
          ) : isIos ? (
            <section className="help-card">
              <h3>התקנה באייפון או באייפד (Safari)</h3>
              <ol className="install-steps">
                <li>
                  פתחי את המערכת בדפדפן <strong>Safari</strong>.
                </li>
                <li>
                  לחצי על כפתור השיתוף{" "}
                  <span className="install-inline-badge">
                    <Icon name="share" size={14} />
                    <span>שתף</span>
                  </span>{" "}
                  בסרגל התחתון של הדפדפן.
                </li>
                <li>
                  גללי ובחרי <strong>הוסף למסך הבית</strong> (Add to Home Screen), ולאחר מכן לחצי{" "}
                  <strong>הוסף</strong>.
                </li>
              </ol>
            </section>
          ) : (
            <section className="help-card">
              <h3>איך להתקין מהדפדפן</h3>
              <ol className="install-steps">
                <li>
                  ב-<strong>Chrome</strong> או <strong>Edge</strong> במחשב: לחצי על סמל ההתקנה
                  בשורת הכתובת למעלה, או פתחי את תפריט הדפדפן ובחרי{" "}
                  <strong>התקן את CRM הופעות וסדנאות</strong>.
                </li>
                <li>
                  ב-<strong>Android (Chrome)</strong>: פתחי את תפריט שלוש הנקודות ובחרי{" "}
                  <strong>התקן אפליקציה</strong> או <strong>הוסף למסך הבית</strong>.
                </li>
                <li>
                  ב-<strong>Safari במאק</strong>: בחרי בתפריט העליון <strong>קובץ</strong> ←{" "}
                  <strong>הוסף ל-Dock</strong>.
                </li>
              </ol>
            </section>
          )}
        </div>

        <div className="dlg-actions">
          <div className="spacer" />
          {canPromptInstall ? (
            <>
              <button type="button" className="ghost" onClick={onClose}>
                אולי אחר כך
              </button>
              <button type="button" className="primary" onClick={onPromptInstall}>
                <Icon name="download" size={15} />
                <span>התקן עכשיו</span>
              </button>
            </>
          ) : (
            <button type="button" className="primary" onClick={onClose}>
              הבנתי
            </button>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
