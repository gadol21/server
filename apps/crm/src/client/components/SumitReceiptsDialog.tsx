import { useCallback, useEffect, useId, useMemo, useState } from "react";
import type {
  Customer,
  Performance,
  SumitAiAction,
  SumitReceiptRecord,
} from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import { fmtCurrencyIls, fmtDateFull } from "../dateUtils.js";
import { Icon } from "./Icon.js";
import { ModalDialog } from "./ModalDialog.js";
import { useToast } from "./Toast.js";

export interface SumitReceiptsDialogProps {
  open: boolean;
  customers: readonly Customer[];
  performances: readonly Performance[];
  initialReceipts?: readonly SumitReceiptRecord[];
  sumitSyncConfigured: boolean;
  incomeSheetConfigured: boolean;
  onClose: () => void;
  onChanged: () => Promise<void>;
}

interface ReceiptDraft {
  action: SumitAiAction;
  customerId: number | null;
  performanceIds: number[];
  bundleCount: string;
  sheetTitle: string;
}

function defaultDraft(receipt: SumitReceiptRecord): ReceiptDraft {
  const ai = receipt.ai_suggestion;
  const fallbackTitle =
    receipt.items.map((i) => i.name).filter(Boolean).join(" + ") ||
    receipt.description ||
    receipt.customer_name ||
    "הכנסה מ-Sumit";
  return {
    action: ai?.action ?? "match_events",
    customerId: ai?.customer_id ?? receipt.matched_customer_id ?? null,
    performanceIds: ai?.performance_ids ?? receipt.matched_performance_ids ?? [],
    bundleCount: ai?.bundle_lesson_count ? String(ai.bundle_lesson_count) : "3",
    sheetTitle: ai?.sheet_title ?? fallbackTitle,
  };
}

const STATUS_LABELS: Record<SumitReceiptRecord["status"], string> = {
  pending_review: "ממתין לאישור",
  auto_matched: "הותאם אוטומטית",
  approved: "אושר והותאם",
  appended_to_sheet: "נוסף לאקסל",
  ignored: "התעלמות",
  refund_notice: "זיכוי לטיפול ידני",
};

export function SumitReceiptsDialog({
  open,
  customers,
  performances,
  initialReceipts = [],
  sumitSyncConfigured,
  incomeSheetConfigured,
  onClose,
  onChanged,
}: SumitReceiptsDialogProps) {
  const titleId = useId();
  const toast = useToast();
  const [receipts, setReceipts] = useState<SumitReceiptRecord[]>(() => [...initialReceipts]);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [resolvingDocId, setResolvingDocId] = useState<number | null>(null);
  const [tab, setTab] = useState<"pending" | "history">("pending");
  const [drafts, setDrafts] = useState<Record<number, ReceiptDraft>>(() => {
    const init: Record<number, ReceiptDraft> = {};
    for (const r of initialReceipts) init[r.doc_id] = defaultDraft(r);
    return init;
  });

  const mergeDrafts = useCallback((list: readonly SumitReceiptRecord[]) => {
    setDrafts((prev) => {
      const next = { ...prev };
      for (const r of list) {
        if (!next[r.doc_id]) next[r.doc_id] = defaultDraft(r);
      }
      return next;
    });
  }, []);

  const loadReceipts = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api<SumitReceiptRecord[]>("GET", "/api/sumit/receipts");
      setReceipts(list);
      mergeDrafts(list);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setLoading(false);
    }
  }, [mergeDrafts, toast]);

  useEffect(() => {
    if (!open) return;
    if (initialReceipts.length > 0) {
      setReceipts((prev) => (prev.length > 0 ? prev : [...initialReceipts]));
      mergeDrafts(initialReceipts);
    }
    void loadReceipts();
  }, [open, initialReceipts, loadReceipts, mergeDrafts]);

  const pendingReceipts = useMemo(
    () => receipts.filter((r) => r.status === "pending_review" || r.status === "refund_notice"),
    [receipts],
  );
  const historyReceipts = useMemo(
    () => receipts.filter((r) => r.status !== "pending_review" && r.status !== "refund_notice"),
    [receipts],
  );

  const openUnpaidEvents = useMemo(
    () =>
      performances.filter(
        (p) => p.status !== "canceled" && (p.payment_status ?? "unpaid") === "unpaid",
      ),
    [performances],
  );

  const handleSync = async (poll: boolean) => {
    setSyncing(true);
    try {
      const res = await api<{
        ingested: number;
        auto_matched: number;
        pending_review: number;
        refunds: number;
        errors?: number;
      }>("POST", "/api/sumit/sync", { poll });
      const errCount = res.errors ?? 0;
      if (res.ingested === 0 && errCount === 0) {
        toast("אין קבלות חדשות מ-Sumit", "default");
      } else {
        const parts: string[] = [];
        if (res.auto_matched > 0) parts.push(`${res.auto_matched} הותאמו אוטומטית`);
        if (res.pending_review > 0) parts.push(`${res.pending_review} לאישור`);
        if (res.refunds > 0) parts.push(`${res.refunds} זיכויים`);
        if (errCount > 0) parts.push(`${errCount} שגיאות – ראי התראות למעלה`);
        const detail = parts.length > 0 ? ` (${parts.join(", ")})` : "";
        toast(
          res.ingested > 0 ? `יובאו ${res.ingested} קבלות${detail}` : `סנכרון Sumit הסתיים עם ${errCount} שגיאות – ראי התראות למעלה`,
          errCount > 0 ? "error" : "success",
        );
      }
      await loadReceipts();
      await onChanged();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSyncing(false);
    }
  };

  const updateDraft = (docId: number, patch: Partial<ReceiptDraft>) => {
    setDrafts((prev) => ({
      ...prev,
      [docId]: { ...(prev[docId] ?? defaultDraft(receipts.find((r) => r.doc_id === docId)!)), ...patch },
    }));
  };

  const togglePerformance = (docId: number, perfId: number) => {
    const current = drafts[docId];
    if (!current) return;
    const exists = current.performanceIds.includes(perfId);
    const nextIds = exists
      ? current.performanceIds.filter((id) => id !== perfId)
      : [...current.performanceIds, perfId];
    updateDraft(docId, { performanceIds: nextIds });
  };

  const handleResolve = async (receipt: SumitReceiptRecord, overrideAction?: SumitAiAction) => {
    const draft = drafts[receipt.doc_id] ?? defaultDraft(receipt);
    const action = overrideAction ?? draft.action;
    if (action === "match_events" && draft.performanceIds.length === 0) {
      toast("יש לבחור לפחות אירוע או שיעור אחד להתאמה", "error");
      return;
    }
    if (action === "prepaid_bundle" && !draft.customerId) {
      toast("יש לבחור תלמיד/ה עבור כרטיסייה", "error");
      return;
    }
    setResolvingDocId(receipt.doc_id);
    try {
      const res = await api<SumitReceiptRecord & { sheet_warning?: string }>(
        "POST",
        `/api/sumit/receipts/${receipt.doc_id}/resolve`,
        {
          action,
          customer_id: draft.customerId,
          performance_ids: action === "match_events" || action === "prepaid_bundle" ? draft.performanceIds : [],
          bundle_lesson_count:
            action === "prepaid_bundle" ? Math.max(1, Number.parseInt(draft.bundleCount, 10) || 1) : null,
          sheet_title: draft.sheetTitle,
        },
      );
      if (res.sheet_warning) {
        toast(`הקבלה טופלה ב-CRM, אך ${res.sheet_warning}`, "error");
      } else {
        toast("הקבלה טופלה בהצלחה", "success");
      }
      await loadReceipts();
      await onChanged();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setResolvingDocId(null);
    }
  };

  if (!open) return null;

  return (
    <ModalDialog
      id="sumitReceiptsDlg"
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      className="wide sumit-modal-card"
    >
      <div className="dlg-form">
        <div className="dlg-head">
          <div>
            <h2 id={titleId} className="email-preview-title">
              <Icon name="receipt" size={18} />
              <span>קבלות Sumit והתאמה לאקסל הכנסות</span>
            </h2>
            <p className="modal-sub">
              משתמש בשירות המשותף של אפליקציית התקציב (ללא קריאות Sumit כפולות).
              {!incomeSheetConfigured && " (סנכרון Google Sheet לא מוגדר בשרת כרגע)"}
            </p>
          </div>
          <button type="button" className="icon-close" aria-label="סגור" onClick={onClose}>
            <Icon name="x" size={18} />
          </button>
        </div>

        <div className="sumit-toolbar">
          <div className="seg-tabs" role="tablist" aria-label="תצוגת קבלות Sumit">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "pending"}
              className={tab === "pending" ? "seg-tab active" : "seg-tab"}
              onClick={() => setTab("pending")}
            >
              ממתינות לאישור ({pendingReceipts.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "history"}
              className={tab === "history" ? "seg-tab active" : "seg-tab"}
              onClick={() => setTab("history")}
            >
              היסטוריה ({historyReceipts.length})
            </button>
          </div>

          {sumitSyncConfigured && (
            <div className="sumit-sync-btns">
              <button
                type="button"
                className="ghost compact-btn"
                disabled={syncing}
                onClick={() => void handleSync(false)}
                title="מושך קבלות שכבר נשמרו באפליקציית התקציב ללא צריכת מכסת Sumit"
              >
                <Icon name="history" size={14} />
                <span>{syncing ? "מסנכרן…" : "משוך מהמטמון (0 קריאות)"}</span>
              </button>
              <button
                type="button"
                className="ghost compact-btn"
                disabled={syncing}
                onClick={() => void handleSync(true)}
                title="מפעיל משיכה חדשה מ-Sumit דרך השירות המשותף"
              >
                <span>רענן מ-Sumit</span>
              </button>
            </div>
          )}
        </div>

        <div className="dlg-scroll sumit-body">
        {loading ? (
          <p className="muted-note">טוען קבלות…</p>
        ) : tab === "pending" ? (
          pendingReceipts.length === 0 ? (
            <div className="empty-state-compact">
              <Icon name="check-circle" size={24} />
              <p>אין קבלות שממתינות לאישור כרגע.</p>
            </div>
          ) : (
            <div className="sumit-receipt-list">
              {pendingReceipts.map((r) => {
                const draft = drafts[r.doc_id] ?? defaultDraft(r);
                const amountIls = Math.abs(r.total_agorot) / 100;
                const isBusy = resolvingDocId === r.doc_id;
                const docDateMs = Date.parse(`${r.doc_date}T00:00:00Z`) || 0;
                const sortByProximity = (list: readonly Performance[]) =>
                  [...list].sort((a, b) => {
                    const da = Math.abs((Date.parse(`${a.event_date}T00:00:00Z`) || 0) - docDateMs);
                    const db = Math.abs((Date.parse(`${b.event_date}T00:00:00Z`) || 0) - docDateMs);
                    return da - db || a.event_date.localeCompare(b.event_date);
                  });
                const filteredEvents = draft.customerId
                  ? openUnpaidEvents.filter((e) => e.customer_id === draft.customerId)
                  : sortByProximity(openUnpaidEvents).slice(0, 30);
                const isTruncatedList = !draft.customerId && openUnpaidEvents.length > 30;

                return (
                  <article key={r.doc_id} className="sumit-receipt-card">
                    <div className="sumit-receipt-top">
                      <div>
                        <strong>
                          {r.is_credit ? "זיכוי" : "קבלה"} #{r.doc_number ?? r.doc_id} ·{" "}
                          {r.customer_name || "ללא שם לקוח"}
                        </strong>
                        <div className="sumit-receipt-meta tabular-nums">
                          {fmtDateFull(r.doc_date)} · {fmtCurrencyIls(amountIls)}
                          {r.items.length > 0 && ` · ${r.items.map((i) => i.name).join(", ")}`}
                        </div>
                      </div>
                      <span className="pill">{STATUS_LABELS[r.status]}</span>
                    </div>

                    {r.ai_suggestion ? (
                      <div className="sumit-ai-box">
                        <span className="sumit-ai-badge">הצעת AI ({r.ai_suggestion.confidence})</span>
                        <span>{r.ai_suggestion.reason}</span>
                      </div>
                    ) : (
                      r.status === "pending_review" &&
                      r.resolution_note && (
                        <div className="sumit-ai-box">
                          <span className="sumit-ai-badge">הערת מערכת</span>
                          <span>{r.resolution_note}</span>
                        </div>
                      )
                    )}

                    {r.status === "refund_notice" ? (
                      <div className="sumit-refund-actions">
                        <p className="muted-note">זיכוי דורש טיפול ידני באקסל ובתלמיד.</p>
                        <button
                          type="button"
                          className="ghost btn-sm"
                          disabled={isBusy}
                          onClick={() => void handleResolve(r, "ignore")}
                        >
                          סמן כטופל
                        </button>
                      </div>
                    ) : (
                      <div className="sumit-resolve-form">
                        <div className="sumit-action-radios" role="radiogroup" aria-label="פעולה לקבלה">
                          {(
                            [
                              ["match_events", "התאם לאירוע/שיעורים"],
                              ["prepaid_bundle", "כרטיסייה (מראש)"],
                              ["append_sheet", "שורה חדשה באקסל"],
                              ["ignore", "התעלם"],
                            ] as const
                          ).map(([val, label]) => (
                            <label key={val} className="radio-pill">
                              <input
                                type="radio"
                                name={`action-${r.doc_id}`}
                                checked={draft.action === val}
                                onChange={() => updateDraft(r.doc_id, { action: val })}
                              />
                              <span>{label}</span>
                            </label>
                          ))}
                        </div>

                        {(draft.action === "match_events" || draft.action === "prepaid_bundle") && (
                          <div className="sumit-resolve-fields">
                            <label>
                              <span>לקוח / תלמיד</span>
                              <select
                                value={draft.customerId ?? ""}
                                onChange={(e) =>
                                  updateDraft(r.doc_id, {
                                    customerId: e.target.value ? Number(e.target.value) : null,
                                    performanceIds: [],
                                  })
                                }
                              >
                                <option value="">כל הלקוחות עם אירועים פתוחים</option>
                                {customers.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {c.full_name}
                                    {c.payer_name ? ` (משלם: ${c.payer_name})` : ""}
                                  </option>
                                ))}
                              </select>
                            </label>

                            {draft.action === "prepaid_bundle" && (
                              <label>
                                <span>מספר שיעורים בכרטיסייה</span>
                                <input
                                  type="number"
                                  min={1}
                                  max={100}
                                  value={draft.bundleCount}
                                  onChange={(e) =>
                                    updateDraft(r.doc_id, { bundleCount: e.target.value })
                                  }
                                />
                              </label>
                            )}

                            {filteredEvents.length > 0 ? (
                              <div className="sumit-event-checklist">
                                <span className="field-hint">
                                  {draft.action === "prepaid_bundle"
                                    ? "שיעורים שכבר נקבעו ויסומנו כשולמו (היתרה תישמר כקרדיט):"
                                    : "בחר אירוע או שיעורים להתאמה (בחירה של יותר מ-1 תאחד לשורה אחת באקסל):"}
                                </span>
                                {isTruncatedList && (
                                  <span className="field-hint">
                                    מוצגים 30 האירועים הקרובים ביותר לתאריך הקבלה – בחרי לקוח/תלמיד לסינון מלא
                                  </span>
                                )}
                                {filteredEvents.map((ev) => (
                                  <label key={ev.id} className="check-row">
                                    <input
                                      type="checkbox"
                                      checked={draft.performanceIds.includes(ev.id)}
                                      onChange={() => togglePerformance(r.doc_id, ev.id)}
                                    />
                                    <span className="tabular-nums">
                                      {ev.customer_name} · {fmtDateFull(ev.event_date)}
                                      {ev.event_time ? ` ${ev.event_time}` : ""}
                                      {ev.price_ils !== null ? ` · ${fmtCurrencyIls(ev.price_ils)}` : ""}
                                    </span>
                                  </label>
                                ))}
                              </div>
                            ) : (
                              <p className="field-hint">
                                {draft.action === "prepaid_bundle"
                                  ? `אין שיעורים פתוחים כרגע — כל ${Math.max(1, Number.parseInt(draft.bundleCount, 10) || 1)} השיעורים יישמרו כיתרת כרטיסייה לשיעורים הבאים.`
                                  : "אין אירועים או שיעורים פתוחים שטרם שולמו עבור הבחירה הנוכחית. בחרי לקוח אחר או 'שורה חדשה באקסל'."}
                              </p>
                            )}
                          </div>
                        )}

                        {(draft.action === "append_sheet" ||
                          draft.action === "prepaid_bundle" ||
                          (draft.action === "match_events" && draft.performanceIds.length > 1)) && (
                          <label className="sumit-title-field">
                            <span>תיאור השורה באקסל (עמודת שם המופע)</span>
                            <input
                              type="text"
                              value={draft.sheetTitle}
                              onChange={(e) => updateDraft(r.doc_id, { sheetTitle: e.target.value })}
                            />
                          </label>
                        )}

                        <div className="sumit-card-footer">
                          <button
                            type="button"
                            className="primary btn-sm"
                            disabled={isBusy}
                            onClick={() => void handleResolve(r)}
                          >
                            {isBusy ? "מבצע…" : "אשר ובצע"}
                          </button>
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )
        ) : historyReceipts.length === 0 ? (
          <p className="muted-note">אין עדיין היסטוריית קבלות.</p>
        ) : (
          <div className="sumit-history-list">
            {historyReceipts.map((r) => (
              <div key={r.doc_id} className="sumit-history-row">
                <div>
                  <strong>
                    #{r.doc_number ?? r.doc_id} · {r.customer_name || "ללא שם"}
                  </strong>
                  <div className="sumit-receipt-meta tabular-nums">
                    {fmtDateFull(r.doc_date)} · {fmtCurrencyIls(Math.abs(r.total_agorot) / 100)}
                    {r.resolution_note ? ` · ${r.resolution_note}` : ""}
                  </div>
                </div>
                <span className="pill">{STATUS_LABELS[r.status]}</span>
              </div>
            ))}
          </div>
        )}
        </div>
      </div>
    </ModalDialog>
  );
}
