import { type ReactElement, useState } from "react";
import { api, formatMinor, formatRate, type Transaction } from "../api";
import { productName, productOf } from "../business";
import { splitSumitNote } from "../sumitNote";
import { confirmDialog } from "../components/ConfirmDialog";
import { Icon } from "../components/Icon";
import { Money } from "../components/Money";
import { openReactDialog } from "../components/openReactDialog";
import { openTransactionDialog } from "../dialogs/transaction";
import { formatShekels } from "../format";
import { goBack } from "../nav";
import { dequeue } from "../offline";
import { render } from "../render";
import { catName, catPath, dayTitle, fxOf, inFilter, inPeriod } from "../selectors";
import { state } from "../state";
import { isIncomeTx } from "../categories";
import { IN_FLIGHT, load, retryQueuedItem } from "../sync";
import { scheduleTransactionDelete } from "../toast";
import { fmtDate } from "../ui";
import { ConnectedMonthBar } from "./month";

function SyncStatusDialog({ t, close }: { t: Transaction; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const runAction = (work: () => Promise<void>) => async () => {
    setBusy(true);
    setErr("");
    try {
      await work();
      close();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  let title = "מצב סנכרון";
  let body = "";
  let primary: { label: string; onClick: () => void } | null = null;
  let secondary: { label: string; danger?: boolean; onClick: () => void } | null = null;

  if (t.sync_state === "queue_error") {
    const reason = state.queueErrors.get(t.id) ?? "שגיאה לא ידועה";
    title = "השליחה מהתור נכשלה";
    body = `השרת דחה את התנועה הזו, אבל היא עדיין שמורה במכשיר שלך כדי שלא תאבד.\nסיבה: ${reason}`;
    primary = {
      label: "ניסיון שליחה מחדש",
      onClick: runAction(async () => {
        await retryQueuedItem(-t.id);
      }),
    };
    secondary = {
      label: "מחיקה מהתור",
      danger: true,
      onClick: async () => {
        const ok = await confirmDialog({
          title: "מחיקה מהתור",
          body: `למחוק לצמיתות את "${catPath(t.category_id)}" מהתור המקומי?`,
          confirmLabel: "מחיקה",
          danger: true,
        });
        if (!ok) return;
        await runAction(async () => {
          await dequeue(-t.id);
          await load();
        })();
      },
    };
  } else if (t.sync_state === "queued") {
    title = "ממתינה לחיבור לשרת";
    body = "התנועה שמורה במכשיר ותישלח אוטומטית ברגע שהחיבור לשרת יחזור.";
    primary = {
      label: "ניסיון שליחה עכשיו",
      onClick: runAction(async () => {
        await load();
      }),
    };
  } else if (t.sync_state === "error") {
    title = "התנועה לא נשמרה בפעמונים";
    body = "אירעה שגיאה בעת השיקוף לפעמונים. לאחר בדיקה שהשורה לא מופיעה כבר בפעמונים, אפשר לשלוח אותה שוב.";
    primary = {
      label: "ניסיון שליחה מחדש",
      onClick: runAction(async () => {
        await api.retryMirror(t.id);
        await api.mirrorPaamonim().catch(() => {});
        await load();
      }),
    };
  } else if (t.sync_state === "skipped") {
    title = "לא נשלחת לפעמונים";
    body = "תנועה בקטגוריה ראשית שנוצרה כאן ללא קישור לפעמונים, בסכום אפס, או זיכוי בסעיף הוצאה — אינה משוקפת לפעמונים. אפשר לערוך את התנועה כדי לשייך אותה לקטגוריה מקושרת.";
    primary = {
      label: "עריכת תנועה",
      onClick: () => {
        close();
        openTransactionDialog(t);
      },
    };
  } else if (IN_FLIGHT.has(t.sync_state)) {
    title = "בדרך לפעמונים";
    body = "התנועה נמצאת בתור השיקוף לפעמונים והסטטוס מתעדכן אוטומטית. אם הסמן מסתובב זמן רב, אפשר לרענן עכשיו.";
    primary = {
      label: "רענון מצב",
      onClick: runAction(async () => {
        await load();
      }),
    };
  }

  return (
    <div className="confirm-dialog">
      <h2 className="dialog-title">{title}</h2>
      <p className="confirm-body">{body}</p>
      {err && <div className="error">{err}</div>}
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={close}>
          סגירה
        </button>
        {secondary && (
          <button type="button" className={secondary.danger ? "btn danger" : "btn"} disabled={busy} onClick={secondary.onClick}>
            {secondary.label}
          </button>
        )}
        {primary && (
          <button type="button" className="btn primary" disabled={busy} onClick={primary.onClick}>
            {primary.label}
          </button>
        )}
      </div>
    </div>
  );
}

function openSyncStatusDialog(t: Transaction) {
  openReactDialog((close) => <SyncStatusDialog t={t} close={close} />, "confirm");
}

/** Saving / saved / failed marker of a line in Paamonim or offline queue; interactive so touch users can inspect and retry. */
function SyncMark({ t }: { t: Transaction }) {
  if (t.sync_state === "queue_error") {
    return (
      <button type="button" className="sync-btn sync-error" title="השליחה מהתור נכשלה — לחצו לפרטים וניסיון חוזר" aria-label="השליחה מהתור נכשלה — פרטים וניסיון חוזר" onClick={() => openSyncStatusDialog(t)}>
        ⚠️
      </button>
    );
  }
  if (t.sync_state === "queued") {
    return (
      <button type="button" className="sync-btn" title="ממתין לחיבור כדי להישלח" aria-label="ממתין לחיבור לשרת — פרטים" onClick={() => openSyncStatusDialog(t)}>
        📴
      </button>
    );
  }
  if (!state.mirror || t.upcoming) return null;
  if (IN_FLIGHT.has(t.sync_state)) {
    return (
      <button type="button" className="sync-btn" title="שומר בפעמונים…" aria-label="שומר בפעמונים — מצב ורענון" onClick={() => openSyncStatusDialog(t)}>
        <span className="sync-ring" role="status" aria-hidden="true" />
      </button>
    );
  }
  if (t.sync_state === "error") {
    return (
      <button type="button" className="sync-btn sync-error" title="לא נשמר בפעמונים — לחצו לניסיון חוזר" aria-label="לא נשמר בפעמונים — פרטים וניסיון חוזר" onClick={() => openSyncStatusDialog(t)}>
        ⚠️
      </button>
    );
  }
  // Can't go to Paamonim as it is (a top-level category made here, a zero amount, a refund on an expense item).
  if (t.sync_state === "skipped") {
    return (
      <button type="button" className="sync-btn" title="לא נשלח לפעמונים — לחצו להסבר" aria-label="לא נשלח לפעמונים — הסבר" onClick={() => openSyncStatusDialog(t)}>
        ⚠️
      </button>
    );
  }
  // The time decides whether the ✅ moment is over; trackSync renders again when it ends.
  // eslint-disable-next-line react-hooks/purity
  if ((state.justSynced.get(t.id) ?? 0) > Date.now()) return <span className="sync" title="נשמר בפעמונים">✅</span>;
  return null;
}

/** Under the category: what the line was entered as, and the rate that gave its shekel amount. */
function FxLine({ t }: { t: Transaction }) {
  const f = fxOf(t);
  if (!f) return null;
  const orig = formatMinor(Math.abs(f.orig_minor), f.currency);
  if (f.rate === 0) return <div className="fxline" title="השער ייקבע כשהתנועה תישלח">{`${orig} · ממתין לשער`}</div>;
  const stub = f.estimated;
  return (
    <div className={stub ? "fxline estimated" : "fxline"} title={stub ? "שער זמני: יתעדכן לשער של היום שבו התנועה בוצעה" : `שער ליום ${fmtDate(f.rate_date)}`}>
      {`${orig} · שער ${formatRate(f.rate)}${stub ? " (זמני)" : ""}`}
    </div>
  );
}

export function TransactionRow({ t }: { t: Transaction }) {
  const product = productOf(state.products, state.cats, t);
  const own = t.id > 0 && state.products.tx.has(t.id);
  const fx = fxOf(t);
  const note = splitSumitNote(t.note);
  const isLocalQueued = t.sync_state === "queued" || t.sync_state === "queue_error";
  const amountLabel = fx?.rate === 0 ? formatMinor(Math.abs(fx.orig_minor), fx.currency) : `${formatShekels(Math.abs(t.amount_agorot))} ₪`;
  return (
    <div className={t.upcoming ? "row upcoming" : "row"}>
      <div className="grow">
        <div className="name">
          {t.upcoming ? <span className="upcoming-mark" title="טרם בוצע: ניתן לשנות מכאן והלאה">{"⏳ "}</span> : t.recurring_series_id != null ? <span title="הוצאה חוזרת">{"🔁 "}</span> : null}
          {catPath(t.category_id)}
        </div>
        {product != null && (
          <span className={own ? "productchip" : "productchip auto"} title={own ? "סומנה במוצר" : "במוצר לפי הקטגוריה"}>
            {productName(state.products, product)}
          </span>
        )}
        {t.id > 0 && state.emailTx.has(t.id) && (
          <span className="mailchip" title="נקלט מאימייל">
            נקלט מאימייל
          </span>
        )}
        {note.products.map((p) => (
          <span className="productchip sumitprod" key={p} title="מוצר בקבלה מ-Sumit">
            {p}
          </span>
        ))}
        <FxLine t={t} />
        {note.text ? <div className="muted">{note.text}</div> : null}
        {t.sync_state === "queue_error" && <div className="error small">{`שליחה נכשלה: ${state.queueErrors.get(t.id) ?? "שגיאת שרת"}`}</div>}
      </div>
      <SyncMark t={t} />
      {fx?.rate === 0 ? (
        <span className={`num ${fx.orig_minor < 0 ? "expense" : "income"}`}>{formatMinor(Math.abs(fx.orig_minor), fx.currency)}</span>
      ) : (
        <Money agorot={t.amount_agorot} cls={isIncomeTx(state.cats, t) ? "income" : "expense"} />
      )}
      {isLocalQueued ? null : (
        <button className="del txact" title="עריכה" onClick={() => openTransactionDialog(t)}>
          <Icon name="hoverPen" size={20} />
        </button>
      )}
      {/* An upcoming line has no row of its own to delete; stopping it is in its edit dialog. */}
      {t.upcoming ? null : (
        <button
          className="del txact"
          title="מחיקה"
          onClick={async () => {
            const label = note.text ? `${catPath(t.category_id)} — ${note.text}` : catPath(t.category_id);
            const ok = await confirmDialog({
              title: "מחיקת תנועה",
              body: `למחוק את "${label}" בסך ${amountLabel} מתאריך ${fmtDate(t.date)}?`,
              confirmLabel: "מחיקה",
              danger: true,
            });
            if (!ok) return;
            scheduleTransactionDelete(t.id, `התנועה "${label}" נמחקה`, async () => {
              if (isLocalQueued) await dequeue(-t.id);
              else await api.deleteTransaction(t.id);
              await load();
            });
          }}
        >
          <Icon name="hoverTrash" size={20} />
        </button>
      )}
    </div>
  );
}

const PRODUCT_FILTERS = [
  ["all", "הכול"],
  ["product", "רק מוצר"],
  ["none", "ללא מוצר"],
] as const;

/** Today's date (YYYY-MM-DD) in the app's timezone, not UTC. */
export function todayInJerusalem(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" });
}

export function listView(): ReactElement {
  return <ListScreen />;
}

function ListScreen() {
  const txs = inPeriod()
    .filter(inFilter)
    .filter((t) => state.productFilter === "all" || (productOf(state.products, state.cats, t) != null) === (state.productFilter === "product"));
  const days = [...new Set(txs.map((t) => t.date))].sort().reverse();
  // The first day (newest first) that is today or earlier: the list opens here, with days after today (upcoming) above it.
  const today = todayInJerusalem();
  const nowDay = days.find((d) => d <= today);
  const total = txs.reduce((s, t) => s + t.amount_agorot, 0);
  return (
    <div>
      {state.filter && (
        <div className="card filterbar">
          <button className="btn" title="חזרה לסיכום" onClick={() => goBack("month")}>
            → סיכום
          </button>
          <div className="grow">
            <div className="name">{catName(state.filter.id)}</div>
            <div className="muted">{`${txs.length} תנועות`}</div>
          </div>
          <Money agorot={total} cls={total < 0 ? "expense" : "income"} />
        </div>
      )}
      <ConnectedMonthBar />
      {state.products.products.length > 0 && (
        <div className="seg3b">
          {PRODUCT_FILTERS.map(([k, label]) => (
            <button key={k} type="button" aria-pressed={state.productFilter === k} onClick={() => ((state.productFilter = k), render())}>
              {label}
            </button>
          ))}
        </div>
      )}
      {days.length ? (
        days.map((d) => (
          <div key={d} id={d === nowDay ? "now-anchor" : undefined} className={d === nowDay ? "now-anchor" : undefined}>
            {d === nowDay && days[0] !== d ? <div className="upcoming-divider">▲ למעלה: תנועות עתידיות</div> : null}
            <div className="daylabel">{dayTitle(d)}</div>
            <div className="card rows">
              {txs
                .filter((t) => t.date === d)
                .map((t, i) => (
                  <TransactionRow key={i} t={t} />
                ))}
            </div>
          </div>
        ))
      ) : (
        <div className="empty">אין תנועות בתקופה זו</div>
      )}
    </div>
  );
}
