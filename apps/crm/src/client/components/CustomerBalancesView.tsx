import { useId, useState } from "react";
import type {
  AppConfigProductSummary,
  Performance,
  SumitIssueDocumentType,
} from "../../shared/types.js";
import {
  DEFAULT_BALANCES_DATE_MODE,
  type BalancesDateMode,
  type BalancesTotals,
  type CustomerMonthlyBalance,
} from "../customerBalances.js";
import { fmtCurrencyIls, fmtDateFull, fmtDayMonth, fmtMonthYearHebrew, shiftMonthIso } from "../dateUtils.js";
import {
  formatPaymentTermsBadge,
  isDeferredPaymentTerms,
  performanceTitle,
} from "../performanceLabels.js";
import { Icon } from "./Icon.js";

export type BalanceRequestInitialScope = "occurred" | "both";

export interface CustomerBalancesViewProps {
  monthIso: string;
  dateMode?: BalancesDateMode;
  rows: readonly CustomerMonthlyBalance[];
  totals: BalancesTotals;
  totalInMonth: number;
  products: Record<string, AppConfigProductSummary>;
  hasFilters?: boolean;
  loading?: boolean;
  loadError?: string | null;
  markingPaidId?: number | null;
  onRetryLoad?: () => void;
  onChangeMonth: (monthIso: string) => void;
  onClearFilters: () => void;
  onOpenCustomer: (customerId: number) => void;
  onEditPerformance?: (performance: Performance) => void;
  onMarkPaid?: (performance: Performance) => void;
  onRequestPayment: (row: CustomerMonthlyBalance, initialScope: BalanceRequestInitialScope) => void;
  onIssueSumitDocument?: (
    row: CustomerMonthlyBalance,
    docType: SumitIssueDocumentType,
    initialScope: BalanceRequestInitialScope,
  ) => void;
}

export function CustomerBalancesView({
  monthIso,
  dateMode = DEFAULT_BALANCES_DATE_MODE,
  rows,
  totals,
  totalInMonth,
  products,
  hasFilters = false,
  loading = false,
  loadError = null,
  markingPaidId = null,
  onRetryLoad,
  onChangeMonth,
  onClearFilters,
  onOpenCustomer,
  onEditPerformance,
  onMarkPaid,
  onRequestPayment,
  onIssueSumitDocument,
}: CustomerBalancesViewProps) {
  const baseId = useId();
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<number>>(() => new Set());

  const toggleExpanded = (customerId: number) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(customerId)) {
        next.delete(customerId);
      } else {
        next.add(customerId);
      }
      return next;
    });
  };

  if (loading) {
    return (
      <div className="agenda-skeleton" aria-busy="true" aria-label="טוען יתרות לתשלום">
        {[0, 1, 2].map((i) => (
          <div key={i} className="agenda-skeleton-row">
            <div className="skeleton-block sk-line-lg" />
            <div className="skeleton-block sk-line-md" />
          </div>
        ))}
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="load-error-card" role="alert">
        <Icon name="alert-triangle" size={24} />
        <div className="empty-title">לא ניתן לטעון את יתרות הלקוחות</div>
        <p className="empty-sub">{loadError}</p>
        {onRetryLoad && (
          <button type="button" className="primary" onClick={onRetryLoad}>
            נסה שוב
          </button>
        )}
      </div>
    );
  }

  const monthLabel = fmtMonthYearHebrew(monthIso);
  const occurredSubParts: string[] = [];
  if (totals.occurredCount === 0) {
    occurredSubParts.push("אין סכומים פתוחים על אירועים שהתקיימו");
  } else {
    if (totals.overdueAmount > 0 && totals.withinTermsAmount > 0) {
      occurredSubParts.push(
        `מתוכם ${fmtCurrencyIls(totals.overdueAmount)} חלף מועד · ${fmtCurrencyIls(totals.withinTermsAmount)} בתנאי תשלום`,
      );
    } else if (totals.overdueAmount > 0) {
      occurredSubParts.push("מועד התשלום חלף");
    } else {
      occurredSubParts.push("במסגרת תנאי התשלום (טרם באיחור)");
    }
    if (totals.priorMonthCount > 0) {
      occurredSubParts.push(
        totals.priorMonthAmount > 0
          ? `כולל ${fmtCurrencyIls(totals.priorMonthAmount)} מחודשים קודמים`
          : `כולל ${totals.priorMonthCount} מחודשים קודמים`,
      );
    }
  }
  const occurredSubtext = occurredSubParts.join(" · ");

  const mobileFootnoteParts: string[] = [];
  if (totals.overdueAmount > 0) {
    mobileFootnoteParts.push(`${fmtCurrencyIls(totals.overdueAmount)} חלף מועד`);
  }
  if (totals.priorMonthCount > 0) {
    mobileFootnoteParts.push(
      totals.priorMonthAmount > 0
        ? `כולל ${fmtCurrencyIls(totals.priorMonthAmount)} מחודשים קודמים`
        : `כולל ${totals.priorMonthCount} מחודשים קודמים`,
    );
  }
  if (totals.missingPriceCount > 0) {
    mobileFootnoteParts.push(`${totals.missingPriceCount} ללא מחיר`);
  }

  return (
    <section className="balances-workspace" aria-label={`יתרות לתשלום – ${monthLabel}`}>
      {/* 3-Card Business-Wide Monthly Summary Strip */}
      <div className="balances-kpi-wrap">
        <div className="balances-kpi-grid" aria-label="סיכום יתרות חודשי">
          <div className="balances-kpi-card">
            <div className="balances-kpi-head">
              <span className="balances-kpi-label">
                <span className="balances-kpi-label-full">התקיים (טרם שולם)</span>
                <span className="balances-kpi-label-short">התקיים</span>
              </span>
              <span
                className={`balances-pill tabular-nums ${
                  totals.overdueCount > 0
                    ? "balances-pill-overdue"
                    : totals.occurredCount > 0
                      ? "balances-pill-occurred"
                      : "balances-pill-neutral"
                }`}
              >
                {totals.occurredCount} {totals.occurredCount === 1 ? "אירוע" : "אירועים"}
              </span>
            </div>
            <div
              className={`balances-kpi-value tabular-nums ${
                totals.overdueAmount > 0
                  ? "tone-overdue"
                  : totals.occurredAmount > 0
                    ? "tone-occurred"
                    : "tone-muted"
              }`}
            >
              {fmtCurrencyIls(totals.occurredAmount)}
            </div>
            <div className="balances-kpi-sub tabular-nums">{occurredSubtext}</div>
          </div>

          <div className="balances-kpi-card">
            <div className="balances-kpi-head">
              <span className="balances-kpi-label">
                <span className="balances-kpi-label-full">צפוי (מתוכנן)</span>
                <span className="balances-kpi-label-short">צפוי</span>
              </span>
              <span
                className={`balances-pill tabular-nums ${
                  totals.expectedCount > 0 ? "balances-pill-expected" : "balances-pill-neutral"
                }`}
              >
                {totals.expectedCount} מתוכננים
              </span>
            </div>
            <div
              className={`balances-kpi-value tabular-nums ${
                totals.expectedAmount > 0 ? "tone-expected" : "tone-muted"
              }`}
            >
              {fmtCurrencyIls(totals.expectedAmount)}
            </div>
            <div className="balances-kpi-sub">
              {dateMode === "due_date"
                ? `אירועים שמועד תשלומם עד סוף ${monthLabel} וטרם התקיימו`
                : `אירועים מתוכננים עד סוף ${monthLabel} שטרם שולמו מראש`}
            </div>
          </div>

          <div className="balances-kpi-card">
            <div className="balances-kpi-head">
              <span className="balances-kpi-label">
                <span className="balances-kpi-label-full">סה״כ צפי גבייה</span>
                <span className="balances-kpi-label-short">סה״כ</span>
              </span>
              <span className="balances-pill balances-pill-neutral tabular-nums">
                {totals.customerCount} {totals.customerCount === 1 ? "לקוח" : "לקוחות"}
              </span>
            </div>
            <div className="balances-kpi-value tabular-nums">
              {fmtCurrencyIls(totals.totalAmount)}
            </div>
            <div className="balances-kpi-sub tabular-nums">
              {dateMode === "due_date" ? `לתשלום עד סוף ${monthLabel}` : `עד סוף ${monthLabel}`}
              {totals.priorMonthCount > 0 ? " (כולל יתרות קודמות)" : ""}
              {totals.missingPriceCount > 0
                ? ` · ${totals.missingPriceCount} ללא מחיר`
                : ""}
            </div>
          </div>
        </div>

        {mobileFootnoteParts.length > 0 && (
          <div className="balances-kpi-mobile-note tabular-nums">
            {mobileFootnoteParts.join(" · ")}
          </div>
        )}
      </div>

      {rows.length === 0 ? (
        hasFilters && totalInMonth > 0 ? (
          <div className="no-results-box" role="status" aria-live="polite">
            <div className="empty-title">לא נמצאו לקוחות עם יתרה התואמים לסינון</div>
            <p className="empty-sub">נסי לנקות את החיפוש או לשנות את סוג איש הקשר.</p>
            <div className="empty-actions">
              <button type="button" className="ghost" onClick={onClearFilters}>
                נקה סינון
              </button>
            </div>
          </div>
        ) : (
          <div className="empty-state-card celebrated" role="status" aria-live="polite">
            <div className="empty-icon empty-icon-ok">
              <Icon name="check-circle" size={28} />
            </div>
            <div className="empty-title">
              {dateMode === "due_date"
                ? `אין יתרות לתשלום עד סוף ${monthLabel}`
                : `אין יתרות פתוחות עד סוף ${monthLabel}`}
            </div>
            <p className="empty-sub">
              {dateMode === "due_date"
                ? "כל האירועים שמועד תשלומם עד סוף חודש זה כבר שולמו, או שטרם נקבעו תשלומים לחודש זה."
                : "כל האירועים עד סוף חודש זה כבר שולמו, או שטרם נקבעו אירועים פתוחים."}
            </p>
            <div className="empty-actions">
              <button
                type="button"
                className="ghost"
                onClick={() => onChangeMonth(shiftMonthIso(monthIso, -1))}
              >
                <Icon name="chevron-right" size={15} />
                <span>{fmtMonthYearHebrew(shiftMonthIso(monthIso, -1))}</span>
              </button>
              <button
                type="button"
                className="ghost"
                onClick={() => onChangeMonth(shiftMonthIso(monthIso, 1))}
              >
                <span>{fmtMonthYearHebrew(shiftMonthIso(monthIso, 1))}</span>
                <Icon name="chevron-left" size={15} />
              </button>
            </div>
          </div>
        )
      ) : (
        <div className="balances-ledger-card" role="region" aria-label="פירוט יתרות לפי לקוח">
          <div className="balances-ledger-head" aria-hidden="true">
            <div className="balances-col-customer">לקוח</div>
            <div className="balances-col-metric">התקיים</div>
            <div className="balances-col-metric">צפוי</div>
            <div className="balances-col-metric">סה״כ פתוח</div>
            <div className="balances-col-actions">פעולות</div>
          </div>

          <div className="balances-ledger-list">
            {rows.map((row) => {
              const isOpen = expandedIds.has(row.customerId);
              const detailId = `${baseId}-balance-detail-${row.customerId}`;
              const defaultScope: BalanceRequestInitialScope =
                row.occurredCount > 0 ? "occurred" : "both";
              const distinctTitles = Array.from(
                new Set(row.events.map((ev) => performanceTitle(ev.performance, products)).filter(Boolean)),
              );
              const typeBadge =
                distinctTitles.length === 1
                  ? distinctTitles[0]!
                  : distinctTitles.length > 1
                    ? `${distinctTitles[0]!} +${distinctTitles.length - 1}`
                    : null;
              const occurredMeta =
                row.occurredCount === 0
                  ? "—"
                  : row.overdueCount > 0
                    ? `${row.occurredCount} · כולל איחור`
                    : `${row.occurredCount} בתנאי תשלום`;
              const expectedMeta =
                row.expectedCount === 0 ? "—" : `${row.expectedCount} מתוכננים`;

              return (
                <article
                  key={row.customerId}
                  data-balance-customer-id={row.customerId}
                  className={`balances-row${isOpen ? " is-expanded" : ""}`}
                >
                  <div className="balances-row-main">
                    <button
                      type="button"
                      className="balances-row-toggle"
                      aria-expanded={isOpen}
                      aria-controls={detailId}
                      onClick={() => toggleExpanded(row.customerId)}
                    >
                      <div className="balances-col-customer">
                        <span
                          className={`balances-chevron${isOpen ? " is-open" : ""}`}
                          aria-hidden="true"
                        >
                          <Icon name="chevron-left" size={16} />
                        </span>
                        <div className="balances-customer-info">
                          <div className="balances-customer-title-line">
                            <span className="balances-customer-name">{row.customerName}</span>
                            {typeBadge && <span className="show-pill">{typeBadge}</span>}
                            {row.priorMonthCount > 0 && (
                              <span
                                className="show-pill show-pill-warn tabular-nums"
                                title={
                                  row.priorMonthAmount > 0
                                    ? `כולל ${fmtCurrencyIls(row.priorMonthAmount)} מחודשים קודמים`
                                    : `כולל ${row.priorMonthCount} אירועים מחודשים קודמים`
                                }
                              >
                                כולל מחודש קודם
                              </span>
                            )}
                            {row.prepaidCredits > 0 && (
                              <span className="show-pill show-pill-credit tabular-nums">
                                כרטיסייה: {row.prepaidCredits}
                              </span>
                            )}
                            {row.missingPriceCount > 0 && (
                              <span className="show-pill show-pill-warn tabular-nums">
                                {row.missingPriceCount} ללא מחיר
                              </span>
                            )}
                          </div>
                          {row.subtitle && (
                            <div className="balances-customer-sub">{row.subtitle}</div>
                          )}
                        </div>
                      </div>

                      <div className="balances-metrics-wrap">
                        <div className="balances-col-metric">
                          <span className="balances-mobile-label">התקיים</span>
                          <span
                            className={`balances-amount tabular-nums ${
                              row.overdueAmount > 0
                                ? "tone-overdue"
                                : row.occurredAmount > 0
                                  ? "tone-occurred"
                                  : "tone-muted"
                            }`}
                          >
                            {fmtCurrencyIls(row.occurredAmount)}
                          </span>
                          <span className="balances-amount-meta tabular-nums">{occurredMeta}</span>
                        </div>

                        <div className="balances-col-metric">
                          <span className="balances-mobile-label">צפוי</span>
                          <span
                            className={`balances-amount tabular-nums ${
                              row.expectedAmount > 0 ? "tone-expected" : "tone-muted"
                            }`}
                          >
                            {fmtCurrencyIls(row.expectedAmount)}
                          </span>
                          <span className="balances-amount-meta tabular-nums">{expectedMeta}</span>
                        </div>

                        <div className="balances-col-metric">
                          <span className="balances-mobile-label">סה״כ פתוח</span>
                          <span className="balances-amount balances-amount-total tabular-nums">
                            {fmtCurrencyIls(row.totalAmount)}
                          </span>
                          <span className="balances-amount-meta tabular-nums">
                            {row.events.length} {row.events.length === 1 ? "אירוע" : "אירועים"}
                          </span>
                        </div>
                      </div>
                    </button>

                    <div className="balances-col-actions">
                      <button
                        type="button"
                        className="btn-wa-row balances-req-btn"
                        disabled={!row.contactPhone}
                        title={
                          row.contactPhone
                            ? `תצוגה מקדימה לבקשת תשלום ב-WhatsApp ל${row.contactName}`
                            : "אין מספר טלפון בכרטיס הלקוח"
                        }
                        onClick={() => onRequestPayment(row, defaultScope)}
                      >
                        <Icon name="whatsapp" size={14} />
                        <span>בקש תשלום</span>
                      </button>
                      {onIssueSumitDocument && (
                        <button
                          type="button"
                          className="btn-sumit-row"
                          title={`הפקת דרישת תשלום או קבלה ב-Sumit עבור ${row.customerName}`}
                          onClick={() =>
                            onIssueSumitDocument(row, "payment_request", defaultScope)
                          }
                        >
                          <Icon name="receipt" size={14} />
                          <span>מסמך Sumit</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-card-row"
                        aria-label={`פתח כרטיס לקוח של ${row.customerName}`}
                        onClick={() => onOpenCustomer(row.customerId)}
                      >
                        כרטיס
                      </button>
                    </div>
                  </div>

                  {isOpen && (
                    <div id={detailId} className="balances-row-detail">
                      <div className="balances-detail-head">
                        <span className="balances-detail-title">
                          {dateMode === "due_date"
                            ? `פירוט אירועים פתוחים לתשלום עד סוף ${monthLabel} (${row.events.length})`
                            : `פירוט אירועים פתוחים עד סוף ${monthLabel} (${row.events.length})`}
                        </span>
                      </div>

                      <div className="balances-events-list">
                        {row.events.map((item) => {
                          const p = item.performance;
                          const title = performanceTitle(p, products);
                          const isMarking = markingPaidId === p.id;
                          const deferred = isDeferredPaymentTerms(p.payment_terms);
                          const bucketPillClass =
                            item.bucket === "occurred"
                              ? item.isOverdue
                                ? "balances-pill-overdue"
                                : "balances-pill-occurred"
                              : "balances-pill-expected";
                          const bucketLabel =
                            item.bucket === "occurred"
                              ? item.isOverdue
                                ? "התקיים · חלף מועד"
                                : "התקיים"
                              : "צפוי";

                          const isPartial = p.payment_status === "partially_paid";
                          const remaining = item.remainingAmount;
                          const showDueDateHint =
                            deferred &&
                            item.dueDate !== p.event_date &&
                            p.payment_terms !== "specific_date";

                          return (
                            <div key={p.id} className="balances-event-item">
                              <div className="balances-event-info">
                                <span className={`balances-pill ${bucketPillClass}`}>
                                  {bucketLabel}
                                </span>
                                {isPartial && (
                                  <span className="balances-pill pay-tone-partial">
                                    שולם חלקית
                                  </span>
                                )}
                                {p.payment_request_doc_id && (
                                  <span className="show-pill show-pill-credit tabular-nums">
                                    דרישה{p.payment_request_doc_number ? ` #${p.payment_request_doc_number}` : ""}
                                  </span>
                                )}
                                {item.isPriorMonth && (
                                  <span className="balances-pill balances-pill-neutral">
                                    מחודש קודם
                                  </span>
                                )}
                                <button
                                  type="button"
                                  className="link-inline balances-event-title"
                                  onClick={() => onEditPerformance?.(p)}
                                >
                                  {p.series_id ? "↻ " : ""}
                                  {title}
                                </button>
                                <span className="balances-event-meta tabular-nums">
                                  {fmtDayMonth(p.event_date)}
                                  {p.event_time ? ` · ${p.event_time}` : ""}
                                </span>
                                {deferred && p.payment_terms && (
                                  <span
                                    className="perf-terms-pill tabular-nums"
                                    title={`מועד תשלום: ${fmtDateFull(item.dueDate)}`}
                                  >
                                    {formatPaymentTermsBadge(p)}
                                    {showDueDateHint ? ` · לתשלום ${fmtDayMonth(item.dueDate)}` : ""}
                                  </span>
                                )}
                              </div>

                              <div className="balances-event-side">
                                <div className="balances-event-price-stack tabular-nums">
                                  <span className="balances-event-price">
                                    {remaining !== null
                                      ? isPartial || item.paidAmount > 0
                                        ? `יתרה ${fmtCurrencyIls(remaining)}`
                                        : fmtCurrencyIls(remaining)
                                      : "ללא מחיר"}
                                  </span>
                                  {(isPartial || item.paidAmount > 0) && item.paidAmount > 0 && (
                                    <span className="balances-event-partial-sub">
                                      שולם {fmtCurrencyIls(item.paidAmount)}
                                      {p.price_ils !== null ? ` מתוך ${fmtCurrencyIls(p.price_ils)}` : ""}
                                    </span>
                                  )}
                                </div>
                                {onMarkPaid && (
                                  <button
                                    type="button"
                                    className="ghost btn-sm"
                                    disabled={isMarking}
                                    onClick={() => onMarkPaid(p)}
                                  >
                                    <Icon name="check-circle" size={13} />
                                    <span>
                                      {isMarking
                                        ? "מסמן…"
                                        : isPartial
                                          ? "סמן יתרה כשולמה"
                                          : "סמן כשולם"}
                                    </span>
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <div className="balances-detail-footer">
                        <button
                          type="button"
                          className="ghost btn-sm"
                          onClick={() => onOpenCustomer(row.customerId)}
                        >
                          פתח כרטיס לקוח
                        </button>
                        <div className="balances-detail-pay-btns">
                          {onIssueSumitDocument && (
                            <>
                              <button
                                type="button"
                                className="btn-sumit-sm"
                                onClick={() =>
                                  onIssueSumitDocument(row, "payment_request", defaultScope)
                                }
                              >
                                <Icon name="clipboard-list" size={14} />
                                <span>הפק דרישת תשלום</span>
                              </button>
                              <button
                                type="button"
                                className="ghost btn-sm"
                                onClick={() =>
                                  onIssueSumitDocument(row, "receipt", defaultScope)
                                }
                              >
                                <Icon name="receipt" size={14} />
                                <span>הפק קבלה</span>
                              </button>
                            </>
                          )}
                          {row.occurredCount > 0 && (
                            <button
                              type="button"
                              className="btn-wa-sm tabular-nums"
                              disabled={!row.contactPhone}
                              onClick={() => onRequestPayment(row, "occurred")}
                            >
                              <Icon name="whatsapp" size={14} />
                              <span>
                                בקש רק התקיים ({fmtCurrencyIls(row.occurredAmount)})
                              </span>
                            </button>
                          )}
                          {row.expectedCount > 0 && (
                            <button
                              type="button"
                              className={
                                row.occurredCount > 0
                                  ? "ghost btn-sm tabular-nums"
                                  : "btn-wa-sm tabular-nums"
                              }
                              disabled={!row.contactPhone}
                              onClick={() => onRequestPayment(row, "both")}
                            >
                              <Icon name="whatsapp" size={14} />
                              <span>
                                {row.occurredCount > 0
                                  ? `בקש סה״כ (${fmtCurrencyIls(row.totalAmount)})`
                                  : `בקש תשלום מראש (${fmtCurrencyIls(row.expectedAmount)})`}
                              </span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
