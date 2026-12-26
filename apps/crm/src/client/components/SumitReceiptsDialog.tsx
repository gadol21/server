import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  Customer,
  Performance,
  SumitAiAction,
  SumitReceiptRecord,
} from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import { fmtCurrencyIls, fmtDateFull } from "../dateUtils.js";
import { useConfirm } from "./ConfirmDialog.js";
import { CustomerCombobox } from "./CustomerCombobox.js";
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

const HISTORY_PAGE_SIZE = 25;

function defaultDraft(receipt: SumitReceiptRecord): ReceiptDraft {
  const ai = receipt.ai_suggestion;
  const fallbackTitle =
    receipt.items.map((i) => i.name).filter(Boolean).join(" + ") ||
    receipt.description ||
    receipt.customer_name ||
    "הכנסה מ-Sumit";
  const initialAction: SumitAiAction =
    ai?.action && ai.action !== "ignore" ? ai.action : "match_events";
  return {
    action: initialAction,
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

const CONFIDENCE_LABELS: Record<"high" | "medium" | "low", string> = {
  high: "ביטחון גבוה",
  medium: "ביטחון בינוני",
  low: "בדיקה ידנית",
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
  const confirm = useConfirm();
  const [receipts, setReceipts] = useState<SumitReceiptRecord[]>(() => [...initialReceipts]);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncErrorNotice, setSyncErrorNotice] = useState<string | null>(null);
  const [resolvingDocId, setResolvingDocId] = useState<number | null>(null);
  const [tab, setTab] = useState<"pending" | "history">("pending");
  const [eventSearchByDoc, setEventSearchByDoc] = useState<Record<number, string>>({});
  const [historySearch, setHistorySearch] = useState("");
  const [historyStatusFilter, setHistoryStatusFilter] = useState<string>("all");
  const [historyVisibleLimit, setHistoryVisibleLimit] = useState(HISTORY_PAGE_SIZE);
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

  const initialReceiptsRef = useRef(initialReceipts);
  initialReceiptsRef.current = initialReceipts;
  const receiptsRef = useRef(receipts);
  receiptsRef.current = receipts;
  const loadSeqRef = useRef(0);

  const loadReceipts = useCallback(
    async (opts?: { showLoading?: boolean }) => {
      const seq = ++loadSeqRef.current;
      if (opts?.showLoading) {
        setLoading(true);
      }
      try {
        const list = await api<SumitReceiptRecord[]>("GET", "/api/sumit/receipts");
        if (seq !== loadSeqRef.current) return;
        setReceipts(list);
        mergeDrafts(list);
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        toast(getErrorMessage(err), "error");
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [mergeDrafts, toast],
  );

  useEffect(() => {
    if (!open) {
      setLoading(false);
      return;
    }
    setSyncErrorNotice(null);
    const initial = initialReceiptsRef.current;
    const hasExisting = receiptsRef.current.length > 0;
    if (initial.length > 0 && !hasExisting) {
      setReceipts([...initial]);
      mergeDrafts(initial);
    }
    void loadReceipts({ showLoading: !hasExisting && initial.length === 0 });
    return () => {
      loadSeqRef.current += 1;
    };
  }, [open, loadReceipts, mergeDrafts]);

  useEffect(() => {
    setHistoryVisibleLimit(HISTORY_PAGE_SIZE);
  }, [historySearch, historyStatusFilter]);

  const pendingReceipts = useMemo(
    () => receipts.filter((r) => r.status === "pending_review" || r.status === "refund_notice"),
    [receipts],
  );
  const historyReceipts = useMemo(
    () => receipts.filter((r) => r.status !== "pending_review" && r.status !== "refund_notice"),
    [receipts],
  );

  const filteredHistoryReceipts = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return historyReceipts.filter((r) => {
      if (historyStatusFilter !== "all" && r.status !== historyStatusFilter) return false;
      if (!q) return true;
      const hay = [
        String(r.doc_number ?? r.doc_id),
        r.customer_name,
        r.description,
        r.resolution_note,
        r.doc_date,
        ...r.items.map((i) => i.name),
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [historyReceipts, historySearch, historyStatusFilter]);

  const openUnpaidEvents = useMemo(
    () =>
      performances.filter(
        (p) => p.status !== "canceled" && (p.payment_status ?? "unpaid") === "unpaid",
      ),
    [performances],
  );

  const customersWithOpenEvents = useMemo(
    () => new Set(openUnpaidEvents.map((e) => e.customer_id)),
    [openUnpaidEvents],
  );

  const handleSync = async (poll: boolean) => {
    setSyncing(true);
    setSyncErrorNotice(null);
    try {
      const res = await api<{
        ingested: number;
        auto_matched: number;
        pending_review: number;
        refunds: number;
        errors?: number;
      }>("POST", "/api/sumit/sync", { poll });
      const errCount = res.errors ?? 0;
      if (errCount > 0) {
        setSyncErrorNotice(
          `סנכרון Sumit הסתיים עם ${errCount} שגיאות. חלק מהקבלות לא עובדו — ניתן לסגור חלון זה ולבדוק את הפירוט בהתראות המערכת, או לנסות שוב.`,
        );
      }
      if (res.ingested === 0 && errCount === 0) {
        toast("אין קבלות חדשות מ-Sumit", "default");
      } else {
        const parts: string[] = [];
        if (res.auto_matched > 0) parts.push(`${res.auto_matched} הותאמו אוטומטית`);
        if (res.pending_review > 0) parts.push(`${res.pending_review} לאישור`);
        if (res.refunds > 0) parts.push(`${res.refunds} זיכויים`);
        if (errCount > 0) parts.push(`${errCount} שגיאות`);
        const detail = parts.length > 0 ? ` (${parts.join(", ")})` : "";
        toast(
          res.ingested > 0
            ? `יובאו ${res.ingested} קבלות${detail}`
            : `סנכרון Sumit הסתיים עם ${errCount} שגיאות`,
          errCount > 0 ? "error" : "success",
        );
      }
      await Promise.all([loadReceipts({ showLoading: false }), onChanged()]);
    } catch (err) {
      const msg = getErrorMessage(err);
      setSyncErrorNotice(msg);
      toast(msg, "error");
    } finally {
      setSyncing(false);
    }
  };

  const updateDraft = (docId: number, patch: Partial<ReceiptDraft>) => {
    setDrafts((prev) => ({
      ...prev,
      [docId]: {
        ...(prev[docId] ?? defaultDraft(receipts.find((r) => r.doc_id === docId)!)),
        ...patch,
      },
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
    if (action === "ignore" && receipt.status !== "refund_notice") {
      const amountIls = Math.abs(receipt.total_agorot) / 100;
      const ok = await confirm({
        title: "להתעלם מהקבלה?",
        message: `להעביר את קבלה #${receipt.doc_number ?? receipt.doc_id} (${receipt.customer_name || "ללא שם"}, ${fmtCurrencyIls(amountIls)}) להיסטוריה ללא שיוך?`,
        details: "הקבלה לא תסמן אף שיעור כשולם ולא תתווסף לאקסל ההכנסות.",
        confirmLabel: "כן, התעלם מקבלה",
        cancelLabel: "חזור",
        tone: "danger",
      });
      if (!ok) return;
    }
    setResolvingDocId(receipt.doc_id);
    try {
      const { sheet_warning: sheetWarning, ...resolvedReceipt } = await api<
        SumitReceiptRecord & { sheet_warning?: string }
      >("POST", `/api/sumit/receipts/${receipt.doc_id}/resolve`, {
        action,
        customer_id: draft.customerId,
        performance_ids:
          action === "match_events" || action === "prepaid_bundle" ? draft.performanceIds : [],
        bundle_lesson_count:
          action === "prepaid_bundle"
            ? Math.max(1, Number.parseInt(draft.bundleCount, 10) || 1)
            : null,
        sheet_title: draft.sheetTitle,
      });
      setReceipts((prev) =>
        prev.map((item) => (item.doc_id === resolvedReceipt.doc_id ? resolvedReceipt : item)),
      );
      if (sheetWarning) {
        toast(`הקבלה טופלה ב-CRM, אך ${sheetWarning}`, "error");
      } else {
        toast(action === "ignore" ? "הקבלה סומנה כהתעלמות" : "הקבלה טופלה בהצלחה", "success");
      }
      await Promise.all([loadReceipts({ showLoading: false }), onChanged()]);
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
              התאמת קבלות שהתקבלו מ-Sumit לשיעורים, כרטיסיות או שורת הכנסה באקסל.
              {!incomeSheetConfigured && " (גיליון ההכנסות טרם חובר)"}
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
                title="בודק קבלות שכבר נשמרו במערכת ללא צריכת קריאות Sumit נוספות"
              >
                <Icon name="history" size={14} />
                <span>{syncing ? "מסנכרן…" : "סנכרון מהיר"}</span>
              </button>
              <button
                type="button"
                className="ghost compact-btn"
                disabled={syncing}
                onClick={() => void handleSync(true)}
                title="בודק קבלות חדשות ישירות מ-Sumit"
              >
                <span>בדוק קבלות חדשות</span>
              </button>
            </div>
          )}
        </div>

        <div className="dlg-scroll sumit-body">
          {syncErrorNotice && (
            <div className="payment-wa-alert payment-wa-alert-error sumit-inline-error" role="alert">
              <Icon name="alert-triangle" size={16} />
              <span>{syncErrorNotice}</span>
            </div>
          )}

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

                  const candidateEvents = draft.customerId
                    ? sortByProximity(
                        openUnpaidEvents.filter((e) => e.customer_id === draft.customerId),
                      )
                    : sortByProximity(openUnpaidEvents);

                  const evSearch = (eventSearchByDoc[r.doc_id] ?? "").trim().toLowerCase();
                  const searchedEvents = evSearch
                    ? candidateEvents.filter((ev) =>
                        `${ev.customer_name} ${ev.event_date} ${ev.event_time ?? ""} ${ev.location} ${ev.price_ils ?? ""}`
                          .toLowerCase()
                          .includes(evSearch),
                      )
                    : candidateEvents;

                  const filteredEvents = evSearch ? searchedEvents : searchedEvents.slice(0, 30);
                  const isTruncatedList = !evSearch && searchedEvents.length > 30;
                  const showEventSearch = candidateEvents.length > 6;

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
                          <span className="sumit-ai-badge">
                            הצעת AI · {CONFIDENCE_LABELS[r.ai_suggestion.confidence]}
                          </span>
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
                              <CustomerCombobox
                                customers={customers}
                                value={draft.customerId}
                                label="לקוח / תלמיד"
                                allOptionLabel="כל הלקוחות עם אירועים פתוחים"
                                priorityCustomerIds={customersWithOpenEvents}
                                disabled={isBusy}
                                onChange={(c) =>
                                  updateDraft(r.doc_id, {
                                    customerId: c ? c.id : null,
                                    performanceIds: [],
                                  })
                                }
                              />

                              {draft.action === "prepaid_bundle" && (
                                <label className="sumit-field-stack">
                                  <span>מספר שיעורים בכרטיסייה</span>
                                  <input
                                    type="number"
                                    min={1}
                                    max={100}
                                    dir="ltr"
                                    value={draft.bundleCount}
                                    onChange={(e) =>
                                      updateDraft(r.doc_id, { bundleCount: e.target.value })
                                    }
                                  />
                                </label>
                              )}

                              {candidateEvents.length > 0 ? (
                                <div className="sumit-event-checklist">
                                  <span className="field-hint">
                                    {draft.action === "prepaid_bundle"
                                      ? "שיעורים שכבר נקבעו ויסומנו כשולמו (היתרה תישמר כקרדיט):"
                                      : "בחר אירוע או שיעורים להתאמה (בחירה של יותר מ-1 תאחד לשורה אחת באקסל):"}
                                  </span>

                                  {showEventSearch && (
                                    <div className="sumit-checklist-search">
                                      <Icon name="search" size={13} />
                                      <input
                                        type="search"
                                        placeholder="סנן שיעורים לפי שם, תאריך או סכום…"
                                        aria-label="סינון רשימת אירועים פתוחים"
                                        value={eventSearchByDoc[r.doc_id] ?? ""}
                                        onChange={(e) =>
                                          setEventSearchByDoc((prev) => ({
                                            ...prev,
                                            [r.doc_id]: e.target.value,
                                          }))
                                        }
                                      />
                                    </div>
                                  )}

                                  {isTruncatedList && (
                                    <span className="field-hint">
                                      מוצגים 30 האירועים הקרובים ביותר לתאריך הקבלה — בחרי לקוח/תלמיד או חפשי למעלה לצמצום
                                    </span>
                                  )}

                                  {filteredEvents.length === 0 ? (
                                    <p className="field-hint">לא נמצאו אירועים תואמים לסינון.</p>
                                  ) : (
                                    filteredEvents.map((ev) => (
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
                                    ))
                                  )}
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
                            <label className="sumit-title-field sumit-field-stack">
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
                              className="ghost btn-sm muted-btn"
                              disabled={isBusy}
                              onClick={() => void handleResolve(r, "ignore")}
                            >
                              התעלם מקבלה
                            </button>
                            <div className="spacer" />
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
            <div className="sumit-history-wrap">
              <div className="sumit-history-filters">
                <div className="search-wrap sumit-history-search">
                  <span className="search-icon" aria-hidden="true">
                    <Icon name="search" size={14} />
                  </span>
                  <input
                    type="search"
                    placeholder="חיפוש בהיסטוריה לפי שם, מספר קבלה או תאריך…"
                    aria-label="חיפוש בהיסטוריית קבלות"
                    value={historySearch}
                    onChange={(e) => setHistorySearch(e.target.value)}
                  />
                  {historySearch.length > 0 && (
                    <button
                      type="button"
                      className="input-clear-btn search-clear-btn"
                      aria-label="נקה חיפוש בהיסטוריה"
                      onClick={() => setHistorySearch("")}
                    >
                      <Icon name="x" size={13} />
                    </button>
                  )}
                </div>
                <select
                  aria-label="סינון היסטוריה לפי סטטוס"
                  value={historyStatusFilter}
                  onChange={(e) => setHistoryStatusFilter(e.target.value)}
                >
                  <option value="all">כל הסטטוסים ({historyReceipts.length})</option>
                  <option value="auto_matched">הותאם אוטומטית</option>
                  <option value="approved">אושר והותאם</option>
                  <option value="appended_to_sheet">נוסף לאקסל</option>
                  <option value="ignored">התעלמות</option>
                </select>
              </div>

              {filteredHistoryReceipts.length === 0 ? (
                <p className="muted-note">לא נמצאו קבלות תואמות לחיפוש.</p>
              ) : (
                <>
                  <div className="sumit-history-list">
                    {filteredHistoryReceipts.slice(0, historyVisibleLimit).map((r) => (
                      <div key={r.doc_id} className="sumit-history-row">
                        <div>
                          <strong>
                            #{r.doc_number ?? r.doc_id} · {r.customer_name || "ללא שם"}
                          </strong>
                          <div className="sumit-receipt-meta tabular-nums">
                            {fmtDateFull(r.doc_date)} ·{" "}
                            {fmtCurrencyIls(Math.abs(r.total_agorot) / 100)}
                            {r.resolution_note ? ` · ${r.resolution_note}` : ""}
                          </div>
                        </div>
                        <span className="pill">{STATUS_LABELS[r.status]}</span>
                      </div>
                    ))}
                  </div>
                  {filteredHistoryReceipts.length > historyVisibleLimit && (
                    <div className="perf-list-more">
                      <button
                        type="button"
                        className="ghost btn-sm"
                        onClick={() => setHistoryVisibleLimit((n) => n + HISTORY_PAGE_SIZE)}
                      >
                        הצג עוד{" "}
                        {Math.min(
                          HISTORY_PAGE_SIZE,
                          filteredHistoryReceipts.length - historyVisibleLimit,
                        )}{" "}
                        (נותרו {filteredHistoryReceipts.length - historyVisibleLimit})
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
