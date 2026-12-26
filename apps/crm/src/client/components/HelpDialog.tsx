import { useId } from "react";
import type { EmailMode } from "../../shared/types.js";
import { Icon } from "./Icon.js";
import { ModalDialog } from "./ModalDialog.js";

export interface HelpDialogProps {
  open: boolean;
  emailMode: EmailMode;
  canInstallPwa?: boolean;
  onInstallPwa?: () => void;
  onClose: () => void;
  onOpenSettings: () => void;
}

export function HelpDialog({
  open,
  emailMode,
  canInstallPwa = false,
  onInstallPwa,
  onClose,
  onOpenSettings,
}: HelpDialogProps) {
  const titleId = useId();
  const isReal = emailMode === "real";

  return (
    <ModalDialog id="helpDlg" open={open} onClose={onClose} labelledBy={titleId}>
      <div className="dlg-form">
        <div className="dlg-head">
          <h2 id={titleId} className="email-preview-title">
            <Icon name="help-circle" size={18} />
            <span>עזרה מהירה ומצב המערכת</span>
          </h2>
          <button type="button" className="icon-close" aria-label="סגור עזרה" onClick={onClose}>
            <Icon name="x" size={18} />
          </button>
        </div>

        <div className="dlg-scroll help-body">
          <section className="help-card">
            <h3>{isReal ? "שליחת מיילים פעילה" : "מה זה \"מצב תרגול\"?"}</h3>
            {isReal ? (
              <p>
                תיבת המייל העסקית מחוברת ופעילה. כל מייל שתאשרי בחלון התצוגה המקדימה יישלח בפועל
                ללקוח, וייקבע עבורו מייל מעקב אוטומטי לפי ההגדרות.
              </p>
            ) : (
              <>
                <p>
                  כרגע המערכת במצב תרגול בטוח: אפשר ללחוץ על <strong>שליחת מייל</strong>, לבדוק
                  תבניות ולראות את כל התהליך — אבל שום מייל אמיתי לא יוצא ללקוחות.
                </p>
                <p className="muted">
                  כדי להפעיל שליחת מיילים אמיתית, בקשי ממנהל המערכת לחבר את פרטי תיבת המייל
                  בהגדרות השרת. ברגע שזה מחובר, תג מצב התרגול ייעלם אוטומטית.
                </p>
              </>
            )}
          </section>

          <section className="help-card">
            <h3>ההבדל בין תזכורת שיחה למייל מעקב אוטומטי</h3>
            <ul className="help-list">
              <li>
                <strong>תזכורת לשיחה הבאה:</strong> תאריך אישי שקבעת לעצמך כדי לחזור ללקוח.
                לקוחות שתאריכם הגיע מופיעים מיד בלשונית <strong>להיום</strong> עם כפתורי דחייה מהירה.
              </li>
              <li>
                <strong>מייל מעקב אוטומטי:</strong> נקבע אוטומטית אחרי שליחת מייל הצעה, ומוצג
                בפס <strong>הצעד הבא</strong> בכרטיס הלקוח (ניתן לבטל או לשנות בכל רגע).
              </li>
            </ul>
          </section>

          <section className="help-card">
            <h3>שליחה בטוחה ב-WhatsApp ובמייל</h3>
            <p>
              גם לחיצה על <strong>וואטסאפ</strong> וגם לחיצה על <strong>מייל</strong> פותחות קודם
              תצוגה מקדימה שבה אפשר לבחור את המופע המתאים ולערוך את הניסוח לפני השליחה.
            </p>
          </section>

          <section className="help-card">
            <h3>קיצורי מקלדת מהירים (בדסקטופ)</h3>
            <ul className="help-shortcuts">
              <li>
                <kbd>/</kbd>
                <span>מעבר מיידי לחיפוש לקוח</span>
              </li>
              <li>
                <kbd>n</kbd>
                <span>פתיחת טופס לקוח חדש</span>
              </li>
              <li>
                <kbd>Ctrl</kbd> + <kbd>Enter</kbd>
                <span>שמירת תיעוד מהיר בציר הזמן</span>
              </li>
              <li>
                <kbd>Esc</kbd>
                <span>סגירת חלון או מגירה פתוחה</span>
              </li>
            </ul>
          </section>
          {canInstallPwa && onInstallPwa && (
            <section className="help-card">
              <h3>התקנה כאפליקציה בטלפון או במחשב</h3>
              <p>
                אפשר להוסיף את המערכת למסך הבית או לשולחן העבודה לפתיחה מהירה בלחיצה אחת, בחלון
                מלא ונוח.
              </p>
              <button
                type="button"
                className="ghost help-install-btn"
                onClick={() => {
                  onClose();
                  onInstallPwa();
                }}
              >
                <Icon name="download" size={15} />
                <span>התקן כאפליקציה</span>
              </button>
            </section>
          )}
        </div>

        <div className="dlg-actions">
          <button
            type="button"
            className="ghost"
            onClick={() => {
              onClose();
              onOpenSettings();
            }}
          >
            <Icon name="settings" size={15} />
            <span>פתח הגדרות</span>
          </button>
          <div className="spacer" />
          <button type="button" className="primary" onClick={onClose}>
            הבנתי
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}
