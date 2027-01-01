import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  getPaidAmountIls,
  getRemainingBalanceIls,
  isOpenForPayment,
  roundIls,
} from "../../shared/paymentBalance.js";
import {
  assessReceiptEventsAmountMismatch,
  formatReceiptNumberLabel,
  formatReceiptPaymentMethodLabel,
  isManualReceipt,
  isPaymentRequestDoc,
  sliceReceiptEventsForDisplay,
  sortEventsForReceiptMatching,
} from "../../shared/pendingReceipts.js";
import type {
  Customer,
  ManualReceiptSuggestionResponse,
  Performance,
  SumitAiAction,
  SumitReceiptRecord,
} from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import { fmtCurrencyIls, fmtDateFull } from "../dateUtils.js";
import {
  formatPaymentTermsBadge,
  isDeferredPaymentTerms,
} from "../performanceLabels.js";
import { useConfirm } from "./ConfirmDialog.js";
import { CustomerCombobox } from "./CustomerCombobox.js";
import { Icon } from "./Icon.js";
import {
  ManualReceiptForm,
  type ManualReceiptPrefill,
  type ManualReceiptSubmitPayload,
  type ManualReceiptSuggestPayload,
} from "./ManualReceiptForm.js";
import { ModalDialog } from "./ModalDialog.js";
import { useToast } from "./Toast.js";

export interface SumitReceiptsDialogProps {
  open: boolean;
  customers: readonly Customer[];
  performances: readonly Performance[];
  initialReceipts?: readonly SumitReceiptRecord[];
  initialManualPrefill?: ManualReceiptPrefill | null;
  onClearInitialManualPrefill?: () => void;
  sumitSyncConfigured: boolean;
  incomeSheetConfigured: boolean;
  geminiConfigured?: boolean;
  onClose: () => void;
  onChanged: () => Promise<void>;
}

interface ReceiptDraft {
  action: SumitAiAction;
  customerId: number | null;
  performanceIds: number[];
  installmentId: number | null;
  partialPayment: boolean;
  bundleCount: string;
  sheetTitle: string;
}

interface ReceiptMutationResponse extends SumitReceiptRecord {
  sheet_warning?: string;
  calendar_warning?: string;
  credit_warning?: string;
}

const HISTORY_PAGE_SIZE = 25;

function fallbackSheetTitle(receipt: SumitReceiptRecord): string {
  return (
    receipt.items.map((i) => i.name).filter(Boolean).join(" + ") ||
    receipt.description ||
    receipt.customer_name ||
    (isManualReceipt(receipt) ? "הכנסה מקבלה ידנית" : "הכנסה מ-Sumit")
  );
}

function defaultDraft(receipt: SumitReceiptRecord): ReceiptDraft {
  const ai = receipt.ai_suggestion;
  const paymentRequest = isPaymentRequestDoc(receipt);
  const initialAction: SumitAiAction = paymentRequest
    ? "match_events"
    : ai?.action && ai.action !== "ignore"
      ? ai.action
      : "match_events";
  return {
    action: initialAction,
    customerId: ai?.customer_id ?? receipt.matched_customer_id ?? null,
    performanceIds: ai?.performance_ids ?? receipt.matched_performance_ids ?? [],
    installmentId: ai?.installment_id ?? null,
    partialPayment: false,
    bundleCount: ai?.bundle_lesson_count ? String(ai.bundle_lesson_count) : "3",
    sheetTitle: ai?.sheet_title ?? fallbackSheetTitle(receipt),
  };
}

function defaultReassignDraft(
  receipt: SumitReceiptRecord,
  performances: readonly Performance[],
): ReceiptDraft {
  const paymentRequest = isPaymentRequestDoc(receipt);
  const wasPartial = !paymentRequest && receipt.resolution_action === "partial_payment";
  const inferredAction: SumitAiAction = paymentRequest
    ? "match_events"
    : receipt.resolution_action === "partial_payment"
      ? "match_events"
      : receipt.resolution_action && receipt.resolution_action !== "ignore"
        ? receipt.resolution_action
        : receipt.status === "appended_to_sheet"
          ? "append_sheet"
          : /כרטיסייה/.test(receipt.resolution_note)
            ? "prepaid_bundle"
            : "match_events";

  const isLinkedToReceipt = (p: Performance): boolean =>
    paymentRequest
      ? p.payment_request_doc_id === receipt.doc_id
      : p.sumit_doc_id === receipt.doc_id ||
        Boolean(p.partial_payments?.some((pp) => pp.doc_id === receipt.doc_id)) ||
        Boolean(p.payment_installments?.some((inst) => inst.sumit_doc_id === receipt.doc_id));

  const linkedPerfs = performances.filter((p) => p.status !== "canceled" && isLinkedToReceipt(p));
  const perfIds =
    linkedPerfs.length > 0
      ? linkedPerfs.map((p) => p.id)
      : receipt.matched_performance_ids.filter((id) =>
          performances.some(
            (p) =>
              p.id === id &&
              p.status !== "canceled" &&
              (paymentRequest
                ? !p.payment_request_doc_id || p.payment_request_doc_id === receipt.doc_id
                : isOpenForPayment(p) || isLinkedToReceipt(p)),
          ),
        );

  const matchedInstallment =
    !paymentRequest &&
    linkedPerfs.length === 1 &&
    linkedPerfs[0]!.payment_terms === "installments"
      ? linkedPerfs[0]!.payment_installments?.find(
          (inst) => inst.sumit_doc_id === receipt.doc_id,
        ) ?? null
      : null;

  const noteBundleMatch = receipt.resolution_note.match(/כרטיסייה\s*\((\d+)\s*(?:שיעורים|מפגשים|אירועים)\)/);
  const parsedBundleCount =
    receipt.bundle_lesson_count ??
    (noteBundleMatch?.[1] ? Number.parseInt(noteBundleMatch[1], 10) : null) ??
    receipt.ai_suggestion?.bundle_lesson_count ??
    3;

  return {
    action: inferredAction,
    customerId: receipt.matched_customer_id ?? receipt.ai_suggestion?.customer_id ?? null,
    performanceIds: perfIds,
    installmentId: matchedInstallment?.id ?? null,
    partialPayment: wasPartial && !matchedInstallment,
    bundleCount: String(Math.max(1, parsedBundleCount)),
    sheetTitle: receipt.sheet_row_title || receipt.ai_suggestion?.sheet_title || fallbackSheetTitle(receipt),
  };
}

function combineMutationWarnings(res: {
  sheet_warning?: string;
  calendar_warning?: string;
  credit_warning?: string;
}): string | null {
  const parts = [res.sheet_warning, res.credit_warning, res.calendar_warning].filter(
    (w): w is string => Boolean(w && w.trim()),
  );
  return parts.length > 0 ? parts.join(" · ") : null;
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

interface ReceiptAssignmentFormProps {
  receipt: SumitReceiptRecord;
  mode: "resolve" | "reassign";
  draft: ReceiptDraft;
  customers: readonly Customer[];
  selectableEvents: readonly Performance[];
  currentlyAssignedIds?: ReadonlySet<number>;
  eventSearch: string;
  onEventSearchChange: (val: string) => void;
  isBusy: boolean;
  onUpdateDraft: (patch: Partial<ReceiptDraft>) => void;
  onTogglePerformance: (perfId: number) => void;
  onSubmit: (overrideAction?: SumitAiAction) => void;
  onCancelReassign?: () => void;
  onUnassign?: () => void;
  onDeleteManual?: () => void;
  panelId?: string;
}

function ReceiptAssignmentForm({
  receipt,
  mode,
  draft,
  customers,
  selectableEvents,
  currentlyAssignedIds,
  eventSearch,
  onEventSearchChange,
  isBusy,
  onUpdateDraft,
  onTogglePerformance,
  onSubmit,
  onCancelReassign,
  onUnassign,
  onDeleteManual,
  panelId,
}: ReceiptAssignmentFormProps) {
  const fieldPrefix = useId();
  const [showAllEvents, setShowAllEvents] = useState(false);
  const paymentRequest = isPaymentRequestDoc(receipt);
  const receiptAmountIls = Math.abs(receipt.total_agorot) / 100;

  const priorityCustomerIds = useMemo(
    () => new Set(selectableEvents.map((e) => e.customer_id)),
    [selectableEvents],
  );

  const candidateEvents = useMemo(() => {
    const base = draft.customerId
      ? selectableEvents.filter((e) => e.customer_id === draft.customerId)
      : selectableEvents;
    return sortEventsForReceiptMatching(base, { pinnedIds: currentlyAssignedIds });
  }, [currentlyAssignedIds, draft.customerId, selectableEvents]);

  const evSearch = eventSearch.trim().toLowerCase();
  const searchedEvents = useMemo(
    () =>
      evSearch
        ? candidateEvents.filter((ev) =>
            `${ev.customer_name} ${ev.event_date} ${ev.event_time ?? ""} ${ev.location} ${ev.price_ils ?? ""}`
              .toLowerCase()
              .includes(evSearch),
          )
        : candidateEvents,
    [candidateEvents, evSearch],
  );

  const { visible: filteredEvents, hiddenCount: hiddenFutureCount } = useMemo(
    () =>
      sliceReceiptEventsForDisplay(searchedEvents, {
        referenceDateIso: receipt.doc_date,
        showAll: showAllEvents || Boolean(evSearch),
        minVisible: 30,
        minFutureBuffer: 5,
      }),
    [evSearch, receipt.doc_date, searchedEvents, showAllEvents],
  );
  const showEventSearch = candidateEvents.length > 6;
  const selectedEvents = useMemo(() => {
    const idSet = new Set(draft.performanceIds);
    return candidateEvents.filter((ev) => idSet.has(ev.id));
  }, [candidateEvents, draft.performanceIds]);
  const effectiveRemainingForEvent = (ev: Performance): number | null => {
    if (mode === "reassign" && currentlyAssignedIds?.has(ev.id)) {
      if (
        ev.payment_terms === "installments" &&
        ev.payment_installments &&
        ev.payment_installments.length > 0
      ) {
        const unpaidOrMine = ev.payment_installments
          .filter((inst) => inst.payment_status === "unpaid" || inst.sumit_doc_id === receipt.doc_id)
          .reduce((sum, inst) => sum + inst.amount_ils, 0);
        return roundIls(unpaidOrMine);
      }
      if (ev.price_ils === null || ev.price_ils === undefined) return null;
      const otherPaid = (ev.partial_payments ?? [])
        .filter((pp) => pp.doc_id !== receipt.doc_id)
        .reduce((sum, pp) => sum + pp.amount_ils, 0);
      return roundIls(Math.max(0, ev.price_ils - otherPaid));
    }
    return getRemainingBalanceIls(ev);
  };
  const selectedTotalIls = useMemo(
    () => selectedEvents.reduce((sum, ev) => sum + (effectiveRemainingForEvent(ev) ?? 0), 0),
    [selectedEvents, mode, currentlyAssignedIds, receipt.doc_id],
  );
  const selectedHasPrices = useMemo(
    () => selectedEvents.some((ev) => ev.price_ils !== null && ev.price_ils > 0),
    [selectedEvents],
  );
  const selectedMatchesReceipt =
    selectedEvents.length > 0 &&
    selectedHasPrices &&
    Math.abs(selectedTotalIls - receiptAmountIls) <= 0.5;
  const singleSelectedEvent =
    !paymentRequest && draft.action === "match_events" && selectedEvents.length === 1
      ? selectedEvents[0]!
      : null;
  const singleSelectedRemaining = singleSelectedEvent
    ? effectiveRemainingForEvent(singleSelectedEvent)
    : null;
  const selectableInstallments = useMemo(() => {
    if (
      !singleSelectedEvent ||
      singleSelectedEvent.payment_terms !== "installments" ||
      !singleSelectedEvent.payment_installments ||
      singleSelectedEvent.payment_installments.length === 0
    ) {
      return [];
    }
    return singleSelectedEvent.payment_installments.filter(
      (inst) =>
        inst.payment_status === "unpaid" ||
        (mode === "reassign" && inst.sumit_doc_id === receipt.doc_id),
    );
  }, [mode, receipt.doc_id, singleSelectedEvent]);
  const isInstallmentsEvent =
    singleSelectedEvent?.payment_terms === "installments" &&
    Boolean(singleSelectedEvent.payment_installments?.length);
  const canChooseInstallment = !paymentRequest && isInstallmentsEvent && selectableInstallments.length > 1;
  const activeInstallment = useMemo(
    () =>
      canChooseInstallment && draft.installmentId !== null
        ? selectableInstallments.find((inst) => inst.id === draft.installmentId) ?? null
        : null,
    [canChooseInstallment, draft.installmentId, selectableInstallments],
  );
  const canChoosePartialPayment =
    !paymentRequest &&
    singleSelectedEvent !== null &&
    !isInstallmentsEvent &&
    receiptAmountIls > 0 &&
    (singleSelectedRemaining === null || receiptAmountIls < singleSelectedRemaining - 0.5);
  const projectedRemainingAfterPartial =
    singleSelectedRemaining !== null
      ? roundIls(Math.max(0, singleSelectedRemaining - receiptAmountIls))
      : null;
  const bundleInputId = `${fieldPrefix}-bundle`;
  const titleInputId = `${fieldPrefix}-title`;

  return (
    <div id={panelId} className="sumit-resolve-form">
      {mode === "reassign" && (
        <div className="sumit-reassign-hint">
          <Icon name="info" size={14} />
          <span>
            {paymentRequest
              ? "שמירת שיוך חדש תנקה את הסימון הקודם ותעדכן 'כן' בעמודת 'הנפקתי דרישת תשלום?' באקסל."
              : "שמירת שיוך חדש תבטל את השיוך הקודם ותעדכן את האירועים וגיליון ההכנסות בהתאם."}
          </span>
        </div>
      )}

      {!paymentRequest && (
        <div className="sumit-action-radios" role="radiogroup" aria-label="פעולה לקבלה">
          {(
            [
              ["match_events", "התאם לאירועים"],
              ["prepaid_bundle", "כרטיסייה (מראש)"],
              ["append_sheet", "שורה חדשה באקסל"],
            ] as const
          ).map(([val, label]) => (
            <label key={val} className="radio-pill">
              <input
                type="radio"
                name={`action-${mode}-${receipt.doc_id}`}
                checked={draft.action === val}
                disabled={isBusy}
                onChange={() =>
                  onUpdateDraft({
                    action: val,
                    ...(val !== "match_events" ? { partialPayment: false, installmentId: null } : {}),
                  })
                }
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
      )}

      {(paymentRequest || draft.action === "match_events" || draft.action === "prepaid_bundle") && (
        <div className="sumit-resolve-fields">
          <CustomerCombobox
            customers={customers}
            value={draft.customerId}
            label="לקוח"
            allOptionLabel="כל הלקוחות עם אירועים פתוחים"
            priorityCustomerIds={priorityCustomerIds}
            disabled={isBusy}
            onChange={(c) =>
              onUpdateDraft({
                customerId: c ? c.id : null,
                performanceIds: [],
                installmentId: null,
                partialPayment: false,
              })
            }
          />

          {!paymentRequest && draft.action === "prepaid_bundle" && (
            <div className="sumit-field-stack">
              <label htmlFor={bundleInputId}>מספר אירועים בכרטיסייה</label>
              <input
                id={bundleInputId}
                type="number"
                min={1}
                max={100}
                dir="ltr"
                disabled={isBusy}
                value={draft.bundleCount}
                onChange={(e) => onUpdateDraft({ bundleCount: e.target.value })}
              />
            </div>
          )}

          {candidateEvents.length > 0 ? (
            <div className="sumit-event-checklist">
              <div className="sumit-checklist-header">
                <span className="field-hint">
                  {paymentRequest
                    ? "בחר אירוע או מספר אירועים להתאמה — באישור יסומן 'כן' בעמודת 'הנפקתי דרישת תשלום?' באקסל (התשלום יישאר 'טרם' עד קבלת הקבלה):"
                    : draft.action === "prepaid_bundle"
                      ? "אירועים שכבר נקבעו ויסומנו כשולמו (היתרה תישמר כקרדיט):"
                      : "בחר אירוע או מספר אירועים להתאמה (בחירה של יותר מ-1 תסגור את כולם ותאחד לשורה אחת באקסל):"}
                </span>
                {(paymentRequest || draft.action === "match_events") && draft.performanceIds.length > 0 && (
                  <div className="sumit-checklist-quick-actions">
                    <button
                      type="button"
                      className="ghost compact-btn muted-btn"
                      disabled={isBusy}
                      onClick={() =>
                        onUpdateDraft({
                          performanceIds: [],
                          installmentId: null,
                          partialPayment: false,
                        })
                      }
                    >
                      נקה בחירה
                    </button>
                  </div>
                )}
              </div>

              {(paymentRequest || draft.action === "match_events") && selectedEvents.length > 0 && (
                <div
                  className={`sumit-selected-summary tabular-nums${selectedMatchesReceipt ? " is-exact" : ""}`}
                  role="status"
                >
                  <span>
                    {selectedEvents.length === 1
                      ? "נבחר אירוע 1"
                      : `נבחרו ${selectedEvents.length} אירועים`}
                    {selectedHasPrices
                      ? ` · ${selectedEvents.some((ev) => ev.payment_status === "partially_paid") ? "יתרה פתוחה" : "סה״כ"} ${fmtCurrencyIls(selectedTotalIls)}`
                      : ""}
                  </span>
                  {selectedMatchesReceipt && (
                    <span className="sumit-match-ok">
                      {paymentRequest ? "תואם לסכום דרישת התשלום ✓" : "תואם לסכום הקבלה ✓"}
                    </span>
                  )}
                </div>
              )}

              {showEventSearch && (
                <div className="sumit-checklist-search">
                  <Icon name="search" size={13} />
                  <input
                    type="search"
                    placeholder="סנן אירועים לפי שם, תאריך או סכום…"
                    aria-label="סינון רשימת אירועים פתוחים"
                    value={eventSearch}
                    onChange={(e) => onEventSearchChange(e.target.value)}
                  />
                </div>
              )}

              {filteredEvents.length === 0 ? (
                <p className="field-hint">לא נמצאו אירועים תואמים לסינון.</p>
              ) : (
                <div className="sumit-event-checklist-rows">
                  {filteredEvents.map((ev) => {
                    const isCurrent = Boolean(currentlyAssignedIds?.has(ev.id));
                    const isFuture = ev.event_date > receipt.doc_date;
                    const isPartial = ev.payment_status === "partially_paid";
                    const remaining = effectiveRemainingForEvent(ev);
                    const paid =
                      mode === "reassign" &&
                      currentlyAssignedIds?.has(ev.id) &&
                      ev.price_ils !== null &&
                      remaining !== null
                        ? roundIls(Math.max(0, ev.price_ils - remaining))
                        : getPaidAmountIls(ev);
                    return (
                      <label key={ev.id} className="check-row">
                        <input
                          type="checkbox"
                          disabled={isBusy}
                          checked={draft.performanceIds.includes(ev.id)}
                          onChange={() => onTogglePerformance(ev.id)}
                        />
                        <span className="tabular-nums">
                          {ev.customer_name} · {fmtDateFull(ev.event_date)}
                          {ev.event_time ? ` ${ev.event_time}` : ""}
                          {isPartial
                            ? remaining !== null
                              ? ` · יתרה ${fmtCurrencyIls(remaining)} (שולם ${fmtCurrencyIls(paid)} מתוך ${fmtCurrencyIls(ev.price_ils ?? 0)})`
                              : ` · שולם ${fmtCurrencyIls(paid)}`
                            : ev.price_ils !== null
                              ? ` · ${fmtCurrencyIls(ev.price_ils)}`
                              : ""}
                          {isPartial && (
                            <span className="perf-pay-pill pay-tone-partial sumit-partial-tag">
                              שולם חלקית
                            </span>
                          )}
                          {isDeferredPaymentTerms(ev.payment_terms) && (
                            <span className="perf-terms-pill sumit-terms-tag">
                              {formatPaymentTermsBadge(ev)}
                            </span>
                          )}
                          {isFuture && <span className="sumit-future-tag">עתידי</span>}
                          {isCurrent && (
                            <span className="sumit-current-tag">משויך כרגע</span>
                          )}
                        </span>
                      </label>
                    );
                  })}
                  {hiddenFutureCount > 0 && (
                    <button
                      type="button"
                      className="ghost compact-btn sumit-checklist-expand-btn"
                      disabled={isBusy}
                      onClick={() => setShowAllEvents(true)}
                    >
                      הצג עוד {hiddenFutureCount} אירועים עתידיים
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <p className="field-hint">
              {paymentRequest
                ? "אין אירועים פתוחים ללא דרישת תשלום עבור הבחירה הנוכחית. בחר לקוח אחר או התעלם מדרישת התשלום."
                : draft.action === "prepaid_bundle"
                  ? `אין אירועים פתוחים כרגע — כל ${Math.max(1, Number.parseInt(draft.bundleCount, 10) || 1)} הזיכויים יישמרו כיתרת כרטיסייה לאירועים הבאים.`
                  : "אין אירועים פתוחים שטרם שולמו עבור הבחירה הנוכחית. בחרי לקוח אחר או 'שורה חדשה באקסל'."}
            </p>
          )}
        </div>
      )}

      {canChooseInstallment && singleSelectedEvent && (
        <fieldset className="sumit-partial-choice tabular-nums">
          <legend>האירוע פוצל לתשלומים מראש — לאיזה תשלום לשייך את הקבלה?</legend>
          <div className="sumit-partial-choice-options">
            {selectableInstallments.map((inst) => {
              const allInsts = singleSelectedEvent.payment_installments ?? selectableInstallments;
              const totalCount = allInsts.length;
              const instOrdinal = Math.max(1, allInsts.findIndex((x) => x.id === inst.id) + 1);
              const isSelected = activeInstallment?.id === inst.id;
              const remainingAfter =
                singleSelectedRemaining !== null
                  ? roundIls(Math.max(0, singleSelectedRemaining - inst.amount_ils))
                  : null;
              return (
                <label
                  key={inst.id}
                  className={`sumit-partial-option${isSelected ? " is-selected" : ""}`}
                >
                  <input
                    type="radio"
                    name={`installment-mode-${mode}-${receipt.doc_id}`}
                    checked={isSelected}
                    disabled={isBusy}
                    onChange={() =>
                      onUpdateDraft({ installmentId: inst.id, partialPayment: false })
                    }
                  />
                  <span className="sumit-partial-option-body">
                    <strong>
                      תשלום {instOrdinal}/{totalCount}
                      {inst.label ? ` — ${inst.label}` : ""} · {fmtCurrencyIls(inst.amount_ils)}{" "}
                      (יעד {fmtDateFull(inst.due_date)})
                    </strong>
                    <span className="field-hint">
                      {remainingAfter !== null && remainingAfter > 0.01
                        ? `יסמן תשלום זה כשולם (תישאר יתרה ${fmtCurrencyIls(remainingAfter)}) ויעדכן את שורת התשלום באקסל.`
                        : "יסמן תשלום זה כשולם ויסגור את האירוע במלואו."}
                    </span>
                  </span>
                </label>
              );
            })}
            <label
              className={`sumit-partial-option${activeInstallment === null ? " is-selected" : ""}`}
            >
              <input
                type="radio"
                name={`installment-mode-${mode}-${receipt.doc_id}`}
                checked={activeInstallment === null}
                disabled={isBusy}
                onChange={() =>
                  onUpdateDraft({ installmentId: null, partialPayment: false })
                }
              />
              <span className="sumit-partial-option-body">
                <strong>
                  סגור את כל היתרה הפתוחה ({selectableInstallments.length} תשלומים
                  {singleSelectedRemaining !== null
                    ? ` · ${fmtCurrencyIls(singleSelectedRemaining)}`
                    : ""}
                  )
                </strong>
                <span className="field-hint">
                  יסמן את כל התשלומים הפתוחים כשולמו במלואם בסכום הקבלה ({fmtCurrencyIls(receiptAmountIls)}).
                </span>
              </span>
            </label>
          </div>
        </fieldset>
      )}

      {canChoosePartialPayment && (
        <fieldset className="sumit-partial-choice tabular-nums">
          <legend>
            {singleSelectedRemaining !== null
              ? `סכום הקבלה (${fmtCurrencyIls(receiptAmountIls)}) נמוך מהיתרה הפתוחה (${fmtCurrencyIls(singleSelectedRemaining)}) — כיצד לשייך?`
              : "אופן שיוך הקבלה לאירוע"}
          </legend>
          <div className="sumit-partial-choice-options">
            <label className={`sumit-partial-option${draft.partialPayment ? " is-selected" : ""}`}>
              <input
                type="radio"
                name={`partial-mode-${mode}-${receipt.doc_id}`}
                checked={draft.partialPayment}
                disabled={isBusy}
                onChange={() => onUpdateDraft({ partialPayment: true, installmentId: null })}
              />
              <span className="sumit-partial-option-body">
                <strong>תשלום חלקי (מקדמה / תשלום ראשון)</strong>
                <span className="field-hint">
                  {projectedRemainingAfterPartial !== null
                    ? `יסמן כשולם חלקית, יפחית ${fmtCurrencyIls(receiptAmountIls)} (תישאר יתרה ${fmtCurrencyIls(projectedRemainingAfterPartial)}), ויפצל את שורת ה״טרם״ באקסל לשתיים.`
                    : `יסמן כשולם חלקית ויוסיף שורה משולמת של ${fmtCurrencyIls(receiptAmountIls)} באקסל לצד שורת ה״טרם״.`}
                </span>
              </span>
            </label>
            <label className={`sumit-partial-option${!draft.partialPayment ? " is-selected" : ""}`}>
              <input
                type="radio"
                name={`partial-mode-${mode}-${receipt.doc_id}`}
                checked={!draft.partialPayment}
                disabled={isBusy}
                onChange={() => onUpdateDraft({ partialPayment: false, installmentId: null })}
              />
              <span className="sumit-partial-option-body">
                <strong>תשלום מלא (סגור יתרה)</strong>
                <span className="field-hint">
                  יסמן את האירוע כשולם במלואו בסכום הקבלה ({fmtCurrencyIls(receiptAmountIls)}).
                </span>
              </span>
            </label>
          </div>
        </fieldset>
      )}

      {!paymentRequest &&
        (draft.action === "append_sheet" ||
          draft.action === "prepaid_bundle" ||
          (draft.action === "match_events" && draft.performanceIds.length > 1)) && (
          <div className="sumit-title-field sumit-field-stack">
            <label htmlFor={titleInputId}>תיאור השורה באקסל (עמודת שם המופע)</label>
            <input
              id={titleInputId}
              type="text"
              disabled={isBusy}
              value={draft.sheetTitle}
              onChange={(e) => onUpdateDraft({ sheetTitle: e.target.value })}
            />
          </div>
        )}

      {(paymentRequest || draft.action === "match_events") &&
        !(canChoosePartialPayment && draft.partialPayment) &&
        (() => {
          if (activeInstallment) {
            if (Math.abs(receiptAmountIls - activeInstallment.amount_ils) <= 0.5) return null;
            return (
              <div className="perf-pending-receipt-warn tabular-nums" role="status">
                <div className="perf-pending-receipt-warn-row">
                  <Icon name="alert-triangle" size={14} />
                  <span>
                    שים לב: סכום הקבלה ({fmtCurrencyIls(receiptAmountIls)}) שונה מסכום התשלום
                    שנבחר ({fmtCurrencyIls(activeInstallment.amount_ils)}). עדיין ניתן לשמור.
                  </span>
                </div>
              </div>
            );
          }
          const selectedSet = new Set(draft.performanceIds);
          const selected = selectableEvents.filter((ev) => selectedSet.has(ev.id));
          const mismatch = assessReceiptEventsAmountMismatch(
            Math.abs(receipt.total_agorot) / 100,
            selected.map((ev) => {
              if (
                mode === "reassign" &&
                currentlyAssignedIds?.has(ev.id) &&
                ev.price_ils !== null &&
                ev.payment_terms !== "installments"
              ) {
                const effRem = effectiveRemainingForEvent(ev) ?? ev.price_ils;
                const effPaid = roundIls(Math.max(0, ev.price_ils - effRem));
                return {
                  ...ev,
                  payment_status: effPaid > 0 ? ("partially_paid" as const) : ("unpaid" as const),
                  paid_amount_ils: effPaid,
                };
              }
              return ev;
            }),
          );
          if (!mismatch) return null;
          return (
            <div className="perf-pending-receipt-warn tabular-nums" role="status">
              <div className="perf-pending-receipt-warn-row">
                <Icon name="alert-triangle" size={14} />
                <span>
                  שים לב: {paymentRequest ? "סכום דרישת התשלום" : "סכום הקבלה"} (
                  {fmtCurrencyIls(mismatch.receiptAmountIls)}) שונה{" "}
                  {mismatch.selectedCount === 1
                    ? `מהיתרה הפתוחה של האירוע שנבחר (${fmtCurrencyIls(mismatch.selectedSumIls)})`
                    : `מסכום ${mismatch.selectedCount} האירועים שנבחרו (${fmtCurrencyIls(mismatch.selectedSumIls)})`}
                  . עדיין ניתן לשמור.
                </span>
              </div>
            </div>
          );
        })()}

      <div className="sumit-card-footer">
        {mode === "resolve" ? (
          <>
            {onDeleteManual ? (
              <button
                type="button"
                className="ghost btn-sm danger-text-btn"
                disabled={isBusy}
                onClick={onDeleteManual}
              >
                <Icon name="trash" size={14} />
                <span>מחק קבלה</span>
              </button>
            ) : (
              <button
                type="button"
                className="ghost btn-sm muted-btn"
                disabled={isBusy}
                onClick={() => onSubmit("ignore")}
              >
                {paymentRequest ? "התעלם מדרישת תשלום" : "התעלם מקבלה"}
              </button>
            )}
            <div className="spacer" />
            <button
              type="button"
              className="primary btn-sm"
              disabled={isBusy}
              onClick={() => onSubmit()}
            >
              {isBusy ? "מבצע…" : paymentRequest ? "קשר וסמן 'כן' באקסל" : "אשר ובצע"}
            </button>
          </>
        ) : (
          <>
            {onUnassign && (
              <button
                type="button"
                className="ghost btn-sm muted-btn"
                disabled={isBusy}
                onClick={onUnassign}
              >
                <Icon name="rotate-ccw" size={14} />
                <span>החזר להמתנה</span>
              </button>
            )}
            {receipt.status !== "ignored" && (
              <button
                type="button"
                className="ghost btn-sm muted-btn"
                disabled={isBusy}
                onClick={() => onSubmit("ignore")}
              >
                {paymentRequest ? "התעלם מדרישת תשלום" : "התעלם מקבלה"}
              </button>
            )}
            <div className="spacer" />
            {onCancelReassign && (
              <button
                type="button"
                className="ghost btn-sm"
                disabled={isBusy}
                onClick={onCancelReassign}
              >
                ביטול
              </button>
            )}
            <button
              type="button"
              className="primary btn-sm"
              disabled={isBusy}
              onClick={() => onSubmit()}
            >
              {isBusy ? "מעדכן…" : "שמור שיוך חדש"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export function SumitReceiptsDialog({
  open,
  customers,
  performances,
  initialReceipts = [],
  initialManualPrefill = null,
  onClearInitialManualPrefill,
  sumitSyncConfigured,
  incomeSheetConfigured,
  geminiConfigured = false,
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
  const [editingHistoryDocId, setEditingHistoryDocId] = useState<number | null>(null);
  const [tab, setTab] = useState<"pending" | "history">("pending");
  const [showManualForm, setShowManualForm] = useState(false);
  const [creatingManual, setCreatingManual] = useState(false);
  const [eventSearchByDoc, setEventSearchByDoc] = useState<Record<number, string>>({});
  const [historySearch, setHistorySearch] = useState("");
  const [historyStatusFilter, setHistoryStatusFilter] = useState<string>("all");
  const [historySourceFilter, setHistorySourceFilter] = useState<"all" | "sumit" | "manual">("all");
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
      setEditingHistoryDocId(null);
      setShowManualForm(false);
      return;
    }
    setSyncErrorNotice(null);
    if (initialManualPrefill) {
      setShowManualForm(true);
    }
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
  }, [open, initialManualPrefill, loadReceipts, mergeDrafts]);

  useEffect(() => {
    setHistoryVisibleLimit(HISTORY_PAGE_SIZE);
  }, [historySearch, historyStatusFilter, historySourceFilter]);

  const performancesById = useMemo(() => {
    const map = new Map<number, Performance>();
    for (const p of performances) map.set(p.id, p);
    return map;
  }, [performances]);

  const linkedPerformancesByDocId = useMemo(() => {
    const map = new Map<number, Performance[]>();
    const addLink = (docId: number, p: Performance) => {
      const list = map.get(docId) ?? [];
      if (!list.some((item) => item.id === p.id)) {
        list.push(p);
        map.set(docId, list);
      }
    };
    for (const p of performances) {
      if (p.status === "canceled") continue;
      if (p.sumit_doc_id) {
        addLink(p.sumit_doc_id, p);
      }
      if (p.partial_payments) {
        for (const entry of p.partial_payments) {
          addLink(entry.doc_id, p);
        }
      }
      if (p.payment_installments) {
        for (const inst of p.payment_installments) {
          if (inst.sumit_doc_id) {
            addLink(inst.sumit_doc_id, p);
          }
        }
      }
      if (p.payment_request_doc_id) {
        addLink(p.payment_request_doc_id, p);
      }
    }
    return map;
  }, [performances]);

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
      if (historySourceFilter === "manual" && !isManualReceipt(r)) return false;
      if (historySourceFilter === "sumit" && isManualReceipt(r)) return false;
      if (!q) return true;
      const linked = linkedPerformancesByDocId.get(r.doc_id) ?? [];
      const matchedFromIds = r.matched_performance_ids
        .map((id) => performancesById.get(id))
        .filter((p): p is Performance => Boolean(p));
      const matchedNames = [...linked, ...matchedFromIds].map(
        (p) => `${p.customer_name} ${p.event_date}`,
      );
      const hay = [
        formatReceiptNumberLabel(r),
        isManualReceipt(r) ? `ידנית ${formatReceiptPaymentMethodLabel(r.payment_method)}` : "sumit",
        isPaymentRequestDoc(r) ? "דרישת תשלום" : "קבלה",
        r.customer_name,
        r.description,
        r.resolution_note,
        r.doc_date,
        ...r.items.map((i) => i.name),
        ...matchedNames,
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [
    historyReceipts,
    historySearch,
    historyStatusFilter,
    historySourceFilter,
    linkedPerformancesByDocId,
    performancesById,
  ]);

  const openUnpaidEvents = useMemo(
    () => performances.filter(isOpenForPayment),
    [performances],
  );

  const openPaymentRequestEvents = useMemo(
    () => openUnpaidEvents.filter((p) => !p.payment_request_doc_id),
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
    setDrafts((prev) => {
      const existing = prev[docId] ?? defaultDraft(receipts.find((r) => r.doc_id === docId)!);
      return {
        ...prev,
        [docId]: {
          ...existing,
          ...patch,
        },
      };
    });
  };

  const togglePerformance = (docId: number, perfId: number) => {
    const current = drafts[docId];
    if (!current) return;
    const exists = current.performanceIds.includes(perfId);
    const nextIds = exists
      ? current.performanceIds.filter((id) => id !== perfId)
      : [...current.performanceIds, perfId];
    if (nextIds.length !== 1) {
      updateDraft(docId, {
        performanceIds: nextIds,
        installmentId: null,
        partialPayment: false,
      });
      return;
    }
    const onlyPerf = performancesById.get(nextIds[0]!);
    const receipt = receipts.find((r) => r.doc_id === docId);
    let inferredInstallmentId: number | null = null;
    if (
      onlyPerf &&
      onlyPerf.payment_terms === "installments" &&
      onlyPerf.payment_installments &&
      receipt &&
      !isPaymentRequestDoc(receipt)
    ) {
      const receiptAmount = Math.abs(receipt.total_agorot) / 100;
      const selectable = onlyPerf.payment_installments.filter(
        (inst) => inst.payment_status === "unpaid" || inst.sumit_doc_id === docId,
      );
      if (selectable.length > 1) {
        const matched = selectable.filter(
          (inst) => Math.abs(inst.amount_ils - receiptAmount) <= 0.5,
        );
        if (matched.length >= 1) {
          inferredInstallmentId = matched[0]!.id;
        }
      }
    }
    updateDraft(docId, {
      performanceIds: nextIds,
      installmentId: inferredInstallmentId,
      ...(onlyPerf?.payment_terms === "installments" ? { partialPayment: false } : {}),
    });
  };

  const toggleHistoryEdit = (receipt: SumitReceiptRecord) => {
    if (editingHistoryDocId === receipt.doc_id) {
      setEditingHistoryDocId(null);
      return;
    }
    setDrafts((prev) => ({
      ...prev,
      [receipt.doc_id]: defaultReassignDraft(receipt, performances),
    }));
    setEventSearchByDoc((prev) => ({ ...prev, [receipt.doc_id]: "" }));
    setEditingHistoryDocId(receipt.doc_id);
  };

  const handleResolveOrReassign = async (
    receipt: SumitReceiptRecord,
    mode: "resolve" | "reassign",
    overrideAction?: SumitAiAction,
  ) => {
    const paymentRequest = isPaymentRequestDoc(receipt);
    const draft =
      drafts[receipt.doc_id] ??
      (mode === "reassign" ? defaultReassignDraft(receipt, performances) : defaultDraft(receipt));
    const action = overrideAction ?? (paymentRequest ? "match_events" : draft.action);
    if (action === "match_events" && draft.performanceIds.length === 0) {
      toast("יש לבחור לפחות אירוע אחד להתאמה", "error");
      return;
    }
    if (action === "prepaid_bundle" && !draft.customerId) {
      toast("יש לבחור לקוח עבור כרטיסייה", "error");
      return;
    }
    if (action === "ignore" && receipt.status !== "refund_notice") {
      const amountIls = Math.abs(receipt.total_agorot) / 100;
      const docLabel = formatReceiptNumberLabel(receipt);
      const ok = await confirm({
        title: paymentRequest ? "להתעלם מדרישת התשלום?" : "להתעלם מהקבלה?",
        message: paymentRequest
          ? mode === "reassign"
            ? `לבטל את השיוך של דרישת תשלום ${docLabel} (${receipt.customer_name || "ללא שם"}, ${fmtCurrencyIls(amountIls)}) ולסמן אותה כהתעלמות?`
            : `להעביר את דרישת תשלום ${docLabel} (${receipt.customer_name || "ללא שם"}, ${fmtCurrencyIls(amountIls)}) להיסטוריה ללא שיוך?`
          : mode === "reassign"
            ? `לבטל את השיוך של קבלה ${docLabel} (${receipt.customer_name || "ללא שם"}, ${fmtCurrencyIls(amountIls)}) ולסמן אותה כהתעלמות?`
            : `להעביר את קבלה ${docLabel} (${receipt.customer_name || "ללא שם"}, ${fmtCurrencyIls(amountIls)}) להיסטוריה ללא שיוך?`,
        details: paymentRequest
          ? mode === "reassign"
            ? "הסימון 'כן' בעמודת 'הנפקתי דרישת תשלום?' באקסל ינוקה עבור האירועים המשויכים."
            : "דרישת התשלום לא תסמן אף שורה באקסל ההכנסות."
          : mode === "reassign"
            ? "האירועים ששויכו לקבלה זו יוחזרו לסטטוס המתאים וגיליון ההכנסות יעודכן בהתאם."
            : "הקבלה לא תסמן אף אירוע כשולם ולא תתווסף לאקסל ההכנסות.",
        confirmLabel: paymentRequest ? "כן, התעלם מדרישת תשלום" : "כן, התעלם מקבלה",
        cancelLabel: "חזור",
        tone: "danger",
      });
      if (!ok) return;
    }
    const singlePerf =
      !paymentRequest && action === "match_events" && draft.performanceIds.length === 1
        ? performancesById.get(draft.performanceIds[0]!) ?? null
        : null;
    const isSingleInstallments =
      singlePerf?.payment_terms === "installments" &&
      Boolean(singlePerf.payment_installments?.length);
    const selectableInsts =
      isSingleInstallments && singlePerf?.payment_installments
        ? singlePerf.payment_installments.filter(
            (inst) =>
              inst.payment_status === "unpaid" ||
              (mode === "reassign" && inst.sumit_doc_id === receipt.doc_id),
          )
        : [];
    const selectedInstallmentId =
      !paymentRequest &&
      action === "match_events" &&
      selectableInsts.length > 1 &&
      draft.installmentId !== null &&
      selectableInsts.some((inst) => inst.id === draft.installmentId)
        ? draft.installmentId
        : null;
    const receiptAmountIls = Math.abs(receipt.total_agorot) / 100;
    const effectiveSingleRemaining = (() => {
      if (!singlePerf) return null;
      if (
        mode === "reassign" &&
        singlePerf.price_ils !== null &&
        singlePerf.payment_terms !== "installments"
      ) {
        const linked = (singlePerf.partial_payments ?? []).some(
          (pp) => pp.doc_id === receipt.doc_id,
        );
        if (linked || singlePerf.sumit_doc_id === receipt.doc_id) {
          const otherPaid = (singlePerf.partial_payments ?? [])
            .filter((pp) => pp.doc_id !== receipt.doc_id)
            .reduce((sum, pp) => sum + pp.amount_ils, 0);
          return roundIls(Math.max(0, singlePerf.price_ils - otherPaid));
        }
      }
      return getRemainingBalanceIls(singlePerf);
    })();
    const isPartialPayment =
      !paymentRequest &&
      action === "match_events" &&
      draft.performanceIds.length === 1 &&
      !isSingleInstallments &&
      receiptAmountIls > 0 &&
      (effectiveSingleRemaining === null || receiptAmountIls < effectiveSingleRemaining - 0.5) &&
      Boolean(draft.partialPayment);
    setResolvingDocId(receipt.doc_id);
    try {
      const endpoint =
        mode === "reassign"
          ? `/api/sumit/receipts/${receipt.doc_id}/reassign`
          : `/api/sumit/receipts/${receipt.doc_id}/resolve`;
      const response = await api<ReceiptMutationResponse>("POST", endpoint, {
        action,
        customer_id: draft.customerId,
        performance_ids:
          action === "match_events" || action === "prepaid_bundle" ? draft.performanceIds : [],
        installment_id: selectedInstallmentId,
        partial_payment: isPartialPayment,
        bundle_lesson_count:
          action === "prepaid_bundle"
            ? Math.max(1, Number.parseInt(draft.bundleCount, 10) || 1)
            : null,
        sheet_title: draft.sheetTitle,
      });
      const {
        sheet_warning: sheetWarning,
        calendar_warning: calendarWarning,
        credit_warning: creditWarning,
        ...updatedReceipt
      } = response;
      setReceipts((prev) =>
        prev.map((item) => (item.doc_id === updatedReceipt.doc_id ? updatedReceipt : item)),
      );
      if (mode === "reassign") {
        setEditingHistoryDocId(null);
      }
      const warningText = combineMutationWarnings({
        sheet_warning: sheetWarning,
        calendar_warning: calendarWarning,
        credit_warning: creditWarning,
      });
      if (warningText) {
        toast(
          paymentRequest
            ? `דרישת התשלום עודכנה ב-CRM, אך ${warningText}`
            : `הקבלה עודכנה ב-CRM, אך ${warningText}`,
          "error",
        );
      } else if (mode === "reassign") {
        toast(
          paymentRequest
            ? action === "ignore"
              ? "דרישת התשלום סומנה כהתעלמות"
              : "שיוך דרישת התשלום עודכן בהצלחה"
            : action === "ignore"
              ? "הקבלה סומנה כהתעלמות"
              : "שיוך הקבלה עודכן בהצלחה",
          "success",
        );
      } else {
        toast(
          paymentRequest
            ? action === "ignore"
              ? "דרישת התשלום סומנה כהתעלמות"
              : "דרישת התשלום קושרה וסומנה 'כן' באקסל"
            : action === "ignore"
              ? "הקבלה סומנה כהתעלמות"
              : updatedReceipt.resolution_action === "partial_payment"
                ? "הקבלה שויכה כתשלום חלקי והיתרה עודכנה"
                : "הקבלה טופלה בהצלחה",
          "success",
        );
      }
      await Promise.all([loadReceipts({ showLoading: false }), onChanged()]);
    } catch (err) {
      toast(getErrorMessage(err), "error");
      if (mode === "reassign") {
        // Reassign may have reverted the old assignment before failing on the new one; refresh so UI reflects actual state.
        setEditingHistoryDocId(null);
        await Promise.all([loadReceipts({ showLoading: false }), onChanged()]);
      }
    } finally {
      setResolvingDocId(null);
    }
  };

  const handleUnassign = async (receipt: SumitReceiptRecord) => {
    const paymentRequest = isPaymentRequestDoc(receipt);
    const amountIls = Math.abs(receipt.total_agorot) / 100;
    const docLabel = formatReceiptNumberLabel(receipt);
    const isBundle =
      !paymentRequest &&
      (receipt.resolution_action === "prepaid_bundle" || /כרטיסייה/.test(receipt.resolution_note));
    const isPartial = !paymentRequest && receipt.resolution_action === "partial_payment";

    let details: string;
    if (paymentRequest) {
      details =
        receipt.status === "ignored"
          ? "דרישת התשלום תחזור ללשונית 'ממתינות לאישור' כדי שתוכל לשייך אותה מחדש."
          : "הקישור יוסר והסימון 'כן' בעמודת 'הנפקתי דרישת תשלום?' באקסל ינוקה.";
    } else if (receipt.status === "ignored") {
      details = receipt.is_credit
        ? "הזיכוי יחזור ללשונית 'ממתינות לאישור' לטיפול ידני."
        : "הקבלה תחזור ללשונית 'ממתינות לאישור' כדי שתוכל/י לשייך אותה מחדש.";
    } else if (receipt.status === "appended_to_sheet") {
      details =
        "השורה שנוספה לאקסל ההכנסות תוסר אוטומטית (במידה ונמצאה), והקבלה תחזור לממתינות לאישור.";
    } else if (isBundle) {
      details =
        "האירועים שסומנו כשולמו דרך כרטיסייה זו יוחזרו לסטטוס 'לא שולם', יתרת הכרטיסייה תעודכן בהתאם וגיליון ההכנסות יעודכן.";
    } else if (isPartial) {
      details =
        "התשלום החלקי יופחת מהאירוע, יתרת התשלום תוגדל בהתאם וגיליון ההכנסות יעודכן.";
    } else {
      details =
        "האירועים המשויכים יוחזרו לסטטוס המתאים וגיליון ההכנסות יעודכן בהתאם.";
    }

    const ok = await confirm({
      title: paymentRequest ? "להחזיר דרישת תשלום ללא שיוך?" : "להחזיר קבלה ללא שיוך?",
      message: `להסיר את השיוך של ${paymentRequest ? "דרישת תשלום" : receipt.is_credit ? "זיכוי" : "קבלה"} ${docLabel} (${receipt.customer_name || "ללא שם"}, ${fmtCurrencyIls(amountIls)}) ולהחזיר ללשונית 'ממתינות לאישור'?`,
      details,
      confirmLabel: "כן, החזר להמתנה",
      cancelLabel: "ביטול",
      tone: "danger",
    });
    if (!ok) return;

    setResolvingDocId(receipt.doc_id);
    try {
      const response = await api<ReceiptMutationResponse>(
        "POST",
        `/api/sumit/receipts/${receipt.doc_id}/unassign`,
        {},
      );
      const {
        sheet_warning: sheetWarning,
        calendar_warning: calendarWarning,
        credit_warning: creditWarning,
        ...updatedReceipt
      } = response;
      setReceipts((prev) =>
        prev.map((item) => (item.doc_id === updatedReceipt.doc_id ? updatedReceipt : item)),
      );
      setDrafts((prev) => ({
        ...prev,
        [updatedReceipt.doc_id]: defaultDraft(updatedReceipt),
      }));
      if (editingHistoryDocId === receipt.doc_id) {
        setEditingHistoryDocId(null);
      }
      const warningText = combineMutationWarnings({
        sheet_warning: sheetWarning,
        calendar_warning: calendarWarning,
        credit_warning: creditWarning,
      });
      if (warningText) {
        toast(
          paymentRequest
            ? `דרישת התשלום הוחזרה לממתינות ב-CRM, אך ${warningText}`
            : `הקבלה הוחזרה לממתינות ב-CRM, אך ${warningText}`,
          "error",
        );
      } else {
        toast(
          paymentRequest ? "דרישת התשלום הוחזרה לממתינות לאישור" : "הקבלה הוחזרה לממתינות לאישור",
          "success",
        );
      }
      await Promise.all([loadReceipts({ showLoading: false }), onChanged()]);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setResolvingDocId(null);
    }
  };

  const handleCreateManualReceipt = async (payload: ManualReceiptSubmitPayload) => {
    setCreatingManual(true);
    try {
      const response = await api<ReceiptMutationResponse>("POST", "/api/sumit/receipts/manual", payload);
      const {
        sheet_warning: sheetWarning,
        calendar_warning: calendarWarning,
        credit_warning: creditWarning,
        ...createdReceipt
      } = response;
      setReceipts((prev) => [createdReceipt, ...prev.filter((r) => r.doc_id !== createdReceipt.doc_id)]);
      setDrafts((prev) => ({
        ...prev,
        [createdReceipt.doc_id]: defaultDraft(createdReceipt),
      }));
      setShowManualForm(false);
      onClearInitialManualPrefill?.();
      setTab(createdReceipt.status === "pending_review" ? "pending" : "history");

      const warningText = combineMutationWarnings({
        sheet_warning: sheetWarning,
        calendar_warning: calendarWarning,
        credit_warning: creditWarning,
      });
      if (warningText) {
        toast(`הקבלה הידנית נשמרה ב-CRM, אך ${warningText}`, "error");
      } else if (createdReceipt.status === "pending_review") {
        toast("הקבלה הידנית נשמרה בממתינות לאישור", "success");
      } else {
        toast("הקבלה הידנית תועדה ושויכה בהצלחה", "success");
      }
      await Promise.all([loadReceipts({ showLoading: false }), onChanged()]);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setCreatingManual(false);
    }
  };

  const handleSuggestManualReceipt = async (
    payload: ManualReceiptSuggestPayload,
  ): Promise<ManualReceiptSuggestionResponse> => {
    return api<ManualReceiptSuggestionResponse>("POST", "/api/sumit/receipts/manual/suggest", payload);
  };

  const handleDeleteManualReceipt = async (receipt: SumitReceiptRecord) => {
    const amountIls = Math.abs(receipt.total_agorot) / 100;
    const label = formatReceiptNumberLabel(receipt);
    const isResolved = receipt.status !== "pending_review" && receipt.status !== "ignored";
    const ok = await confirm({
      title: "למחוק את הקבלה הידנית?",
      message: `למחוק לצמיתות את הקבלה הידנית ${label} (${receipt.customer_name || "ללא שם"}, ${fmtCurrencyIls(amountIls)})?`,
      details: isResolved
        ? "האירועים ששויכו לקבלה זו יוחזרו לסטטוס 'לא שולם', יתרת כרטיסייה (אם קיימת) תעודכן והשורה באקסל ההכנסות תעודכן בהתאם."
        : "הקבלה תוסר מרשימת הקבלות. פעולה זו אינה הפיכה.",
      confirmLabel: "כן, מחק קבלה",
      cancelLabel: "ביטול",
      tone: "danger",
    });
    if (!ok) return;

    setResolvingDocId(receipt.doc_id);
    try {
      const res = await api<{
        deleted: boolean;
        doc_id: number;
        sheet_warning?: string;
        calendar_warning?: string;
        credit_warning?: string;
      }>("DELETE", `/api/sumit/receipts/${receipt.doc_id}`);
      setReceipts((prev) => prev.filter((item) => item.doc_id !== receipt.doc_id));
      if (editingHistoryDocId === receipt.doc_id) {
        setEditingHistoryDocId(null);
      }
      const warningText = combineMutationWarnings(res);
      if (warningText) {
        toast(`הקבלה הידנית נמחקה ב-CRM, אך ${warningText}`, "error");
      } else {
        toast("הקבלה הידנית נמחקה", "success");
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
              <span>קבלות והתאמה לאקסל הכנסות</span>
            </h2>
            <p className="modal-sub">
              ניהול קבלות מ-Sumit ותיעוד קבלות ידניות/פיזיות (מזומן), כולל התאמה לאירועים,
              כרטיסיות ואקסל הכנסות.
              {!incomeSheetConfigured && " (גיליון ההכנסות טרם חובר)"}
            </p>
          </div>
          <button type="button" className="icon-close" aria-label="סגור" onClick={onClose}>
            <Icon name="x" size={18} />
          </button>
        </div>

        <div className="sumit-toolbar">
          <div className="seg-tabs" role="tablist" aria-label="תצוגת קבלות">
            <button
              type="button"
              role="tab"
              aria-selected={!showManualForm && tab === "pending"}
              className={!showManualForm && tab === "pending" ? "seg-tab active" : "seg-tab"}
              onClick={() => {
                setShowManualForm(false);
                onClearInitialManualPrefill?.();
                setTab("pending");
              }}
            >
              ממתינות לאישור ({pendingReceipts.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={!showManualForm && tab === "history"}
              className={!showManualForm && tab === "history" ? "seg-tab active" : "seg-tab"}
              onClick={() => {
                setShowManualForm(false);
                onClearInitialManualPrefill?.();
                setTab("history");
              }}
            >
              היסטוריה ({historyReceipts.length})
            </button>
          </div>

          <div className="sumit-toolbar-actions">
            <button
              id="addManualReceiptBtn"
              type="button"
              className={showManualForm ? "ghost compact-btn" : "primary compact-btn"}
              disabled={creatingManual}
              onClick={() => {
                if (showManualForm) {
                  setShowManualForm(false);
                  onClearInitialManualPrefill?.();
                } else {
                  setShowManualForm(true);
                }
              }}
            >
              <Icon name={showManualForm ? "x" : "plus"} size={14} />
              <span>{showManualForm ? "חזרה לרשימה" : "הוסף קבלה ידנית"}</span>
            </button>

            {sumitSyncConfigured && !showManualForm && (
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
        </div>

        <div className="dlg-scroll sumit-body">
          {syncErrorNotice && !showManualForm && (
            <div className="payment-wa-alert payment-wa-alert-error sumit-inline-error" role="alert">
              <Icon name="alert-triangle" size={16} />
              <span>{syncErrorNotice}</span>
            </div>
          )}

          {showManualForm ? (
            <ManualReceiptForm
              customers={customers}
              openUnpaidEvents={openUnpaidEvents}
              incomeSheetConfigured={incomeSheetConfigured}
              geminiConfigured={geminiConfigured}
              prefill={initialManualPrefill}
              submitting={creatingManual}
              onCancel={() => {
                setShowManualForm(false);
                onClearInitialManualPrefill?.();
              }}
              onSubmit={handleCreateManualReceipt}
              onSuggest={handleSuggestManualReceipt}
            />
          ) : loading ? (
            <p className="muted-note">טוען קבלות…</p>
          ) : tab === "pending" ? (
            pendingReceipts.length === 0 ? (
              <div className="empty-state-compact">
                <Icon name="check-circle" size={24} />
                <p>אין קבלות שממתינות לאישור כרגע.</p>
                <button
                  type="button"
                  className="ghost btn-sm"
                  onClick={() => setShowManualForm(true)}
                >
                  <Icon name="plus" size={14} />
                  <span>תעד קבלה ידנית / מזומן</span>
                </button>
              </div>
            ) : (
              <div className="sumit-receipt-list">
                {pendingReceipts.map((r) => {
                  const draft = drafts[r.doc_id] ?? defaultDraft(r);
                  const amountIls = Math.abs(r.total_agorot) / 100;
                  const isBusy = resolvingDocId === r.doc_id;
                  const manual = isManualReceipt(r);
                  const paymentRequest = isPaymentRequestDoc(r);
                  const methodLabel = formatReceiptPaymentMethodLabel(r.payment_method);
                  const docLabel = formatReceiptNumberLabel(r);

                  return (
                    <article key={r.doc_id} className="sumit-receipt-card">
                      <div className="sumit-receipt-top">
                        <div>
                          <div className="sumit-receipt-title-row">
                            <strong>
                              {paymentRequest ? "דרישת תשלום" : r.is_credit ? "זיכוי" : "קבלה"}{" "}
                              {docLabel} · {r.customer_name || "ללא שם לקוח"}
                            </strong>
                            {paymentRequest && (
                              <span className="receipt-source-badge is-payment-request">
                                דרישת תשלום
                              </span>
                            )}
                            {manual && (
                              <span className="receipt-source-badge is-manual">
                                ידנית{methodLabel ? ` · ${methodLabel}` : ""}
                              </span>
                            )}
                          </div>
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
                            <span className="sumit-ai-badge">
                              {manual ? "קבלה ידנית" : "הערת מערכת"}
                            </span>
                            <span>{r.resolution_note}</span>
                          </div>
                        )
                      )}

                      {r.status === "refund_notice" ? (
                        <div className="sumit-refund-actions">
                          <p className="muted-note">זיכוי דורש טיפול ידני באקסל ובלקוח.</p>
                          <button
                            type="button"
                            className="ghost btn-sm"
                            disabled={isBusy}
                            onClick={() => void handleResolveOrReassign(r, "resolve", "ignore")}
                          >
                            סמן כטופל
                          </button>
                        </div>
                      ) : (
                        <ReceiptAssignmentForm
                          receipt={r}
                          mode="resolve"
                          draft={draft}
                          customers={customers}
                          selectableEvents={
                            paymentRequest ? openPaymentRequestEvents : openUnpaidEvents
                          }
                          eventSearch={eventSearchByDoc[r.doc_id] ?? ""}
                          onEventSearchChange={(val) =>
                            setEventSearchByDoc((prev) => ({ ...prev, [r.doc_id]: val }))
                          }
                          isBusy={isBusy}
                          onUpdateDraft={(patch) => updateDraft(r.doc_id, patch)}
                          onTogglePerformance={(perfId) => togglePerformance(r.doc_id, perfId)}
                          onSubmit={(override) => void handleResolveOrReassign(r, "resolve", override)}
                          onDeleteManual={manual ? () => void handleDeleteManualReceipt(r) : undefined}
                        />
                      )}
                    </article>
                  );
                })}
              </div>
            )
          ) : historyReceipts.length === 0 ? (
            <div className="empty-state-compact">
              <p className="muted-note">אין עדיין היסטוריית קבלות.</p>
              <button
                type="button"
                className="ghost btn-sm"
                onClick={() => setShowManualForm(true)}
              >
                <Icon name="plus" size={14} />
                <span>תעד קבלה ידנית / מזומן</span>
              </button>
            </div>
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
                  aria-label="סינון היסטוריה לפי מקור"
                  value={historySourceFilter}
                  onChange={(e) => setHistorySourceFilter(e.target.value as "all" | "sumit" | "manual")}
                >
                  <option value="all">כל המקורות</option>
                  <option value="manual">קבלות ידניות</option>
                  <option value="sumit">Sumit</option>
                </select>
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
                    {filteredHistoryReceipts.slice(0, historyVisibleLimit).map((r) => {
                      const docLabel = formatReceiptNumberLabel(r);
                      const manual = isManualReceipt(r);
                      const paymentRequest = isPaymentRequestDoc(r);
                      const methodLabel = formatReceiptPaymentMethodLabel(r.payment_method);
                      const isBusy = resolvingDocId === r.doc_id;
                      const isEditing = editingHistoryDocId === r.doc_id;
                      const panelId = `sumit-reassign-panel-${r.doc_id}`;

                      const linkedPerfs = linkedPerformancesByDocId.get(r.doc_id) ?? [];
                      const displayPerfs =
                        linkedPerfs.length > 0
                          ? linkedPerfs
                          : r.matched_performance_ids
                              .map((id) => performancesById.get(id))
                              .filter((p): p is Performance => Boolean(p));

                      const currentlyAssignedIds = new Set(linkedPerfs.map((p) => p.id));
                      const basePool = paymentRequest
                        ? openPaymentRequestEvents
                        : openUnpaidEvents;
                      const selectableEventsForReassign = isEditing
                        ? [
                            ...linkedPerfs,
                            ...basePool.filter((e) => !currentlyAssignedIds.has(e.id)),
                          ]
                        : basePool;
                      const draft = drafts[r.doc_id] ?? defaultReassignDraft(r, performances);

                      return (
                        <article
                          key={r.doc_id}
                          className={
                            isEditing ? "sumit-history-row is-editing" : "sumit-history-row"
                          }
                        >
                          <div className="sumit-history-row-head">
                            <div className="sumit-history-row-info">
                              <div className="sumit-receipt-title-row">
                                <strong>
                                  {paymentRequest
                                    ? "דרישת תשלום "
                                    : r.is_credit
                                      ? "זיכוי "
                                      : ""}
                                  {docLabel} · {r.customer_name || "ללא שם"}
                                </strong>
                                {paymentRequest && (
                                  <span className="receipt-source-badge is-payment-request">
                                    דרישת תשלום
                                  </span>
                                )}
                                {manual && (
                                  <span className="receipt-source-badge is-manual">
                                    ידנית{methodLabel ? ` · ${methodLabel}` : ""}
                                  </span>
                                )}
                                {r.resolution_action === "partial_payment" && (
                                  <span className="perf-pay-pill pay-tone-partial">תשלום חלקי</span>
                                )}
                              </div>
                              <div className="sumit-receipt-meta tabular-nums">
                                {fmtDateFull(r.doc_date)} ·{" "}
                                {fmtCurrencyIls(Math.abs(r.total_agorot) / 100)}
                                {r.resolution_note ? ` · ${r.resolution_note}` : ""}
                              </div>
                              {displayPerfs.length > 0 && (
                                <div className="sumit-history-linked tabular-nums">
                                  <Icon name="calendar" size={12} />
                                  <span>
                                    {displayPerfs.length === 1
                                      ? `משויך ל: ${displayPerfs[0]!.customer_name} · ${fmtDateFull(displayPerfs[0]!.event_date)}${displayPerfs[0]!.event_time ? ` ${displayPerfs[0]!.event_time}` : ""}`
                                      : `משויך ל-${displayPerfs.length} אירועים: ${displayPerfs
                                          .slice(0, 3)
                                          .map(
                                            (p) =>
                                              `${p.customer_name} (${fmtDateFull(p.event_date)})`,
                                          )
                                          .join(", ")}${displayPerfs.length > 3 ? ` +${displayPerfs.length - 3}` : ""}`}
                                  </span>
                                </div>
                              )}
                            </div>

                            <div className="sumit-history-row-side">
                              <span className="pill">{STATUS_LABELS[r.status]}</span>
                              <div className="sumit-history-actions">
                                {!r.is_credit && (
                                  <button
                                    type="button"
                                    className={isEditing ? "soft btn-sm" : "ghost btn-sm"}
                                    disabled={isBusy}
                                    aria-expanded={isEditing}
                                    aria-controls={panelId}
                                    aria-label={
                                      isEditing
                                        ? `סגור עריכת שיוך לקבלה ${docLabel}`
                                        : `שנה שיוך לקבלה ${docLabel}`
                                    }
                                    onClick={() => toggleHistoryEdit(r)}
                                  >
                                    <Icon name={isEditing ? "x" : "pencil"} size={13} />
                                    <span>{isEditing ? "סגור" : "שנה שיוך"}</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="ghost btn-sm muted-btn"
                                  disabled={isBusy}
                                  aria-label={`החזר להמתנה קבלה ${docLabel}`}
                                  onClick={() => void handleUnassign(r)}
                                >
                                  <Icon name="rotate-ccw" size={13} />
                                  <span>{isBusy && !isEditing ? "מחזיר…" : "החזר להמתנה"}</span>
                                </button>
                                {manual && (
                                  <button
                                    type="button"
                                    className="ghost btn-sm danger-text-btn"
                                    disabled={isBusy}
                                    aria-label={`מחק קבלה ידנית ${docLabel}`}
                                    onClick={() => void handleDeleteManualReceipt(r)}
                                  >
                                    <Icon name="trash" size={13} />
                                    <span>מחק</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>

                          {isEditing && !r.is_credit && (
                            <ReceiptAssignmentForm
                              receipt={r}
                              mode="reassign"
                              draft={draft}
                              customers={customers}
                              selectableEvents={selectableEventsForReassign}
                              currentlyAssignedIds={currentlyAssignedIds}
                              eventSearch={eventSearchByDoc[r.doc_id] ?? ""}
                              onEventSearchChange={(val) =>
                                setEventSearchByDoc((prev) => ({ ...prev, [r.doc_id]: val }))
                              }
                              isBusy={isBusy}
                              onUpdateDraft={(patch) => updateDraft(r.doc_id, patch)}
                              onTogglePerformance={(perfId) => togglePerformance(r.doc_id, perfId)}
                              onSubmit={(override) =>
                                void handleResolveOrReassign(r, "reassign", override)
                              }
                              onCancelReassign={() => setEditingHistoryDocId(null)}
                              onUnassign={() => void handleUnassign(r)}
                              panelId={panelId}
                            />
                          )}
                        </article>
                      );
                    })}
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
