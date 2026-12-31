import { resolveCustomerContact } from "../../shared/contact.js";
import { getRemainingBalanceIls } from "../../shared/paymentBalance.js";
import {
  computeReminderSnoozeDate,
  PAYMENT_REMINDER_SNOOZE_LABELS,
  PAYMENT_REMINDER_SNOOZE_PRESETS,
  type PaymentReminderSnoozePreset,
} from "../../shared/paymentTerms.js";
import type {
  AppConfigProductSummary,
  Customer,
  PaymentReminderItem,
  Performance,
  StatusConfig,
  SumitReceiptRecord,
} from "../../shared/types.js";
import { fmtCurrencyIls, fmtDateFull, fmtDayMonth, nextContactUrgency } from "../dateUtils.js";
import {
  computePerformanceDueDate,
  getEventUnpaidAmountIls,
  getInstallmentSummary,
  isDeferredPaymentTerms,
  PAYMENT_TERMS_LABELS,
} from "../performanceLabels.js";
import { statusToneClass } from "../statusTone.js";
import type { WorkspaceTab } from "../urlState.js";
import { ActionMenu, type ActionMenuItem } from "./ActionMenu.js";
import { Icon } from "./Icon.js";

export interface CustomerTableProps {
  customers: readonly Customer[];
  performances?: readonly Performance[];
  unpaidLessonsByCustomerId?: ReadonlyMap<number, readonly Performance[]>;
  afterPaymentReminderByPerfId?: ReadonlyMap<number, PaymentReminderItem>;
  pendingReceiptsByCustomerId?: ReadonlyMap<number, readonly SumitReceiptRecord[]>;
  totalCount: number;
  activeCount: number;
  workspaceTab: WorkspaceTab;
  isGlobalSearchActive?: boolean;
  hasFilters?: boolean;
  statuses: readonly StatusConfig[];
  products: Record<string, AppConfigProductSummary>;
  todayIso: string;
  loading?: boolean;
  loadError?: string | null;
  updatingStatusId?: number | null;
  snoozingId?: number | null;
  snoozingUnpaidCustomerId?: number | null;
  markingPaidId?: number | null;
  onRetryLoad?: () => void;
  onOpenCustomer: (id: number) => void;
  onStatusChange: (id: number, status: string) => void;
  onSnoozeCustomer: (id: number, days: number) => void;
  onSnoozeUnpaidEvents?: (
    customerId: number,
    events: readonly Performance[],
    preset: PaymentReminderSnoozePreset,
    untilIso: string,
  ) => void;
  onMarkLessonPaid?: (lesson: Performance) => void;
  onOpenPaymentLink?: (performanceId: number) => void;
  onEditPerformance?: (performance: Performance) => void;
  onOpenWhatsappPreview: (id: number) => void;
  onOpenEmailPreview: (id: number) => void;
  onScheduleLesson?: (customerId: number) => void;
  onCreateCustomer: () => void;
  onOpenImport: () => void;
  onClearFilters: () => void;
  onSelectWorkspaceTab: (tab: WorkspaceTab) => void;
}

function formatCompactContext(
  c: Customer,
  products: Record<string, AppConfigProductSummary>,
): string {
  const parts: string[] = [];
  const firstProductKey = c.products.find((k) => k !== "general" && Boolean(products[k]?.title));
  const firstProductTitle = firstProductKey ? products[firstProductKey]!.title.trim() : "";
  const primary = c.organization.trim() || c.role.trim() || firstProductTitle;
  if (primary) parts.push(primary);
  if (c.city.trim() && c.city.trim() !== primary) parts.push(c.city.trim());
  if (c.payer_name?.trim()) parts.push(`משלם: ${c.payer_name.trim()}`);
  return parts.join(" · ");
}

export function CustomerTable({
  customers,
  unpaidLessonsByCustomerId,
  afterPaymentReminderByPerfId,
  pendingReceiptsByCustomerId,
  totalCount,
  activeCount,
  workspaceTab,
  isGlobalSearchActive = false,
  hasFilters = false,
  statuses,
  products,
  todayIso,
  loading = false,
  loadError = null,
  snoozingId = null,
  snoozingUnpaidCustomerId = null,
  markingPaidId = null,
  onRetryLoad,
  onOpenCustomer,
  onSnoozeCustomer,
  onSnoozeUnpaidEvents,
  onMarkLessonPaid,
  onOpenPaymentLink,
  onEditPerformance,
  onOpenWhatsappPreview,
  onOpenEmailPreview,
  onScheduleLesson,
  onCreateCustomer,
  onOpenImport,
  onClearFilters,
  onSelectWorkspaceTab,
}: CustomerTableProps) {
  if (loading) {
    return (
      <div className="agenda-skeleton" aria-busy="true" aria-label="טוען לקוחות">
        {[0, 1, 2, 3].map((i) => (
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
        <div className="empty-title">לא ניתן לטעון את רשימת הלקוחות</div>
        <p className="empty-sub">{loadError}</p>
        {onRetryLoad && (
          <button type="button" className="primary" onClick={onRetryLoad}>
            נסה שוב
          </button>
        )}
      </div>
    );
  }

  if (totalCount === 0) {
    return (
      <div className="empty-state-card">
        <div className="empty-icon">
          <Icon name="user-plus" size={28} />
        </div>
        <div className="empty-title">עדיין אין לקוחות במערכת</div>
        <p className="empty-sub">
          הוסיפי לקוח ראשון בלחיצה, או ייבאי רשימה קיימת מאקסל, קובץ CSV או Google Sheets.
        </p>
        <div className="empty-actions">
          <button type="button" className="primary" onClick={onCreateCustomer}>
            <Icon name="plus" size={16} />
            <span>לקוח חדש</span>
          </button>
          <button type="button" className="ghost" onClick={onOpenImport}>
            <Icon name="file-up" size={16} />
            <span>ייבוא לקוחות</span>
          </button>
        </div>
      </div>
    );
  }

  if (customers.length === 0) {
    if (workspaceTab === "today" && !hasFilters) {
      return (
        <div className="empty-state-card celebrated" role="status" aria-live="polite">
          <div className="empty-icon empty-icon-ok">
            <Icon name="check-circle" size={28} />
          </div>
          <div className="empty-title">היום טופל במלואו!</div>
          <p className="empty-sub">
            אין כרגע שיחות באיחור, תזכורות פתוחות או אירועים שמועד תשלומם חלף. אפשר לעבור לכל הלקוחות או להוסיף פנייה חדשה.
          </p>
          <div className="empty-actions">
            <button
              type="button"
              className="ghost"
              onClick={() => onSelectWorkspaceTab("all")}
            >
              לכל הלקוחות ({activeCount})
            </button>
            <button type="button" className="primary" onClick={onCreateCustomer}>
              <Icon name="plus" size={16} />
              <span>לקוח חדש</span>
            </button>
          </div>
        </div>
      );
    }

    return (
      <div className="no-results-box" role="status" aria-live="polite">
        <div className="empty-title">
          {workspaceTab === "archive"
            ? "הארכיון ריק"
            : "לא נמצאו לקוחות התואמים לסינון"}
        </div>
        <p className="empty-sub">
          {workspaceTab === "archive"
            ? 'רשומות שתסמני כ"לא רלוונטי" יופיעו כאן כדי לשמור על רשימת העבודה נקייה.'
            : "נסי לנקות את החיפוש או לעבור לכל הלקוחות."}
        </p>
        <div className="empty-actions">
          <button type="button" className="ghost" onClick={onClearFilters}>
            הצג את כל הלקוחות
          </button>
        </div>
      </div>
    );
  }

  const statusMap = new Map(statuses.map((s) => [s.key, s.label]));
  const isFocusQueue = workspaceTab === "today" && !isGlobalSearchActive;

  // Quiet Directory view for All Customers, Archive, and global search results
  if (!isFocusQueue) {
    return (
      <div className="directory-card" role="region" aria-label="רשימת לקוחות">
        <div className="directory-list">
          {customers.map((c) => {
            const statusLabel = statusMap.get(c.status) ?? c.status;
            const toneCls = statusToneClass(c.status, statusLabel);
            const context = formatCompactContext(c, products);
            const urgency = nextContactUrgency(c.next_contact_date, todayIso);
            const unpaidList =
              workspaceTab !== "archive" ? (unpaidLessonsByCustomerId?.get(c.id) ?? []) : [];
            const pendingReceipts = pendingReceiptsByCustomerId?.get(c.id) ?? [];

            return (
              <article
                key={c.id}
                data-customer-id={c.id}
                className="directory-row"
                onClick={() => onOpenCustomer(c.id)}
              >
                <div className="directory-main">
                  <div className="directory-title-line">
                    <button
                      type="button"
                      className="name-link"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenCustomer(c.id);
                      }}
                    >
                      {c.full_name}
                    </button>
                    <span className={`status-pill ${toneCls}`}>{statusLabel}</span>
                    {unpaidList.length > 0 && (
                      <span className="directory-flag is-danger tabular-nums">
                        תשלום פתוח
                      </span>
                    )}
                    {pendingReceipts.length > 0 && (
                      <span className="directory-flag is-receipt tabular-nums">
                        {pendingReceipts.length === 1
                          ? `קבלה ממתינה · ${fmtCurrencyIls(Math.abs(pendingReceipts[0]!.total_agorot) / 100)}`
                          : `${pendingReceipts.length} קבלות ממתינות`}
                      </span>
                    )}
                  </div>
                  {context && <span className="directory-sub">{context}</span>}
                </div>

                <div className="directory-side tabular-nums">
                  {c.next_contact_date ? (
                    <span
                      className={
                        urgency === "is-overdue"
                          ? "directory-date is-overdue"
                          : urgency === "is-today"
                            ? "directory-date is-today"
                            : "directory-date"
                      }
                    >
                      {urgency === "is-overdue"
                        ? `באיחור · ${fmtDayMonth(c.next_contact_date)}`
                        : urgency === "is-today"
                          ? "היום"
                          : fmtDateFull(c.next_contact_date)}
                    </span>
                  ) : (
                    <span className="directory-date is-empty">—</span>
                  )}
                  <Icon name="chevron-left" size={16} className="directory-chevron" />
                </div>
              </article>
            );
          })}
        </div>
      </div>
    );
  }

  // Action-First Today Focus Queue: 1 clear reason + 2 tailored actions per card
  return (
    <div className="focus-queue" role="region" aria-label="רשימת לקוחות">
      {customers.map((c) => {
        const contact = resolveCustomerContact(c);
        const urgency = nextContactUrgency(c.next_contact_date, todayIso);
        const unpaidLessons = unpaidLessonsByCustomerId?.get(c.id) ?? [];
        const hasUnpaid = unpaidLessons.length > 0;
        const oldestUnpaid = unpaidLessons[0] ?? null;
        const singleUnpaid = unpaidLessons.length === 1 ? oldestUnpaid : null;
        const isMarkingPaid = singleUnpaid !== null && markingPaidId === singleUnpaid.id;
        const isSnoozing = snoozingId === c.id;
        const isSnoozingUnpaid = snoozingUnpaidCustomerId === c.id;
        const pendingReceipts = pendingReceiptsByCustomerId?.get(c.id) ?? [];
        const context = formatCompactContext(c, products);
        const phoneHref = contact.phone ? `tel:${contact.phone.replace(/[^\d+]/g, "")}` : undefined;

        const unpaidTotalIls = unpaidLessons.reduce(
          (sum, ev) => sum + (getRemainingBalanceIls(ev) ?? 0),
          0,
        );
        const hasAnyUnpaidPrice = unpaidLessons.some(
          (ev) => ev.price_ils !== null || (ev.payment_installments?.length ?? 0) > 0,
        );
        const singleUnpaidRemaining = singleUnpaid ? getRemainingBalanceIls(singleUnpaid) : null;
        const singleUnpaidIsPartial = singleUnpaid?.payment_status === "partially_paid";
        const singleUnpaidDeferred = Boolean(
          singleUnpaid && isDeferredPaymentTerms(singleUnpaid.payment_terms),
        );
        const singleUnpaidDueDate = singleUnpaid ? computePerformanceDueDate(singleUnpaid) : "";
        const singleUnpaidInstSummary = singleUnpaid
          ? getInstallmentSummary(singleUnpaid, todayIso)
          : null;
        const singleUnpaidDisplayAmount = singleUnpaid
          ? singleUnpaidInstSummary?.hasInstallments
            ? singleUnpaidInstSummary.overdueAmountIls > 0
              ? singleUnpaidInstSummary.overdueAmountIls
              : singleUnpaidInstSummary.unpaidAmountIls
            : singleUnpaidRemaining
          : null;
        const unpaidSingleDateLabel = oldestUnpaid
          ? oldestUnpaid.event_date === todayIso
            ? "היום"
            : fmtDayMonth(oldestUnpaid.event_date)
          : "";

        const reason = hasUnpaid
          ? {
              tone: "is-payment",
              icon: "receipt" as const,
              text: singleUnpaid
                ? `${singleUnpaidIsPartial ? "יתרה פתוחה" : "תשלום פתוח"}${singleUnpaidDisplayAmount !== null ? ` · ${fmtCurrencyIls(singleUnpaidDisplayAmount)}` : ""} (${singleUnpaidDeferred ? `מועד ${fmtDayMonth(singleUnpaidDueDate)}` : unpaidSingleDateLabel})`
                : `${unpaidLessons.length} תשלומים פתוחים${hasAnyUnpaidPrice ? ` · ${fmtCurrencyIls(unpaidTotalIls)}` : ""}`,
              title: singleUnpaid
                ? `אירוע מ-${fmtDateFull(singleUnpaid.event_date)}${singleUnpaidDeferred ? ` (${PAYMENT_TERMS_LABELS[singleUnpaid.payment_terms!]})` : ""}`
                : `${unpaidLessons.length} אירועים שמועד תשלומם חלף`,
            }
          : urgency === "is-overdue"
            ? {
                tone: "is-overdue",
                icon: "calendar-clock" as const,
                text: `שיחה באיחור · ${fmtDayMonth(c.next_contact_date)}`,
                title: `תזכורת שיחה מ-${fmtDateFull(c.next_contact_date)}`,
              }
            : {
                tone: "is-today",
                icon: "phone" as const,
                text: "שיחה מתוכננת להיום",
                title: "תזכורת שיחה להיום",
              };

        // Build contextual menu items
        const unpaidOverflowItems: ActionMenuItem[] = hasUnpaid
          ? [
              ...(onSnoozeUnpaidEvents
                ? PAYMENT_REMINDER_SNOOZE_PRESETS.map((preset) => {
                    const untilIso = computeReminderSnoozeDate(todayIso, preset);
                    return {
                      id: `snooze-unpaid-${preset}`,
                      label: `דחה תזכורת: ${PAYMENT_REMINDER_SNOOZE_LABELS[preset]}`,
                      meta: fmtDayMonth(untilIso),
                      icon: "clock" as const,
                      disabled: isMarkingPaid || isSnoozingUnpaid,
                      onSelect: () => onSnoozeUnpaidEvents(c.id, unpaidLessons, preset, untilIso),
                    };
                  })
                : []),
              ...(phoneHref
                ? [
                    {
                      id: "call",
                      label: `התקשר (${contact.phone})`,
                      icon: "phone" as const,
                      href: phoneHref,
                      separatorBefore: true,
                    },
                  ]
                : []),
              ...(contact.phone
                ? [
                    {
                      id: "wa",
                      label: "שלח וואטסאפ רגיל",
                      icon: "whatsapp" as const,
                      onSelect: () => onOpenWhatsappPreview(c.id),
                    },
                  ]
                : []),
              ...(contact.email
                ? [
                    {
                      id: "mail",
                      label: "שלח מייל",
                      icon: "mail" as const,
                      onSelect: () => onOpenEmailPreview(c.id),
                    },
                  ]
                : []),
              ...(onScheduleLesson
                ? [
                    {
                      id: "schedule-lesson",
                      label: "קבע מפגש הבא",
                      icon: "calendar-days" as const,
                      onSelect: () => onScheduleLesson(c.id),
                    },
                  ]
                : []),
              ...(singleUnpaid && onEditPerformance
                ? [
                    {
                      id: "edit-event",
                      label: "פתח פרטי אירוע",
                      icon: "pencil" as const,
                      onSelect: () => onEditPerformance(singleUnpaid),
                    },
                  ]
                : []),
            ]
          : [];

        const callSnoozeAndMoreItems: ActionMenuItem[] = !hasUnpaid
          ? [
              {
                id: "snooze-3",
                label: "דחה ב-3 ימים",
                icon: "clock",
                disabled: isSnoozing,
                onSelect: () => onSnoozeCustomer(c.id, 3),
              },
              {
                id: "snooze-7",
                label: "דחה בשבוע",
                icon: "calendar",
                disabled: isSnoozing,
                onSelect: () => onSnoozeCustomer(c.id, 7),
              },
              ...(phoneHref
                ? [
                    {
                      id: "call",
                      label: `התקשר (${contact.phone})`,
                      icon: "phone" as const,
                      href: phoneHref,
                      separatorBefore: true,
                    },
                  ]
                : []),
              ...(contact.email
                ? [
                    {
                      id: "mail",
                      label: "שלח מייל",
                      icon: "mail" as const,
                      onSelect: () => onOpenEmailPreview(c.id),
                    },
                  ]
                : []),
              ...(onScheduleLesson
                ? [
                    {
                      id: "schedule-lesson",
                      label: "קבע אירוע",
                      icon: "calendar-days" as const,
                      onSelect: () => onScheduleLesson(c.id),
                    },
                  ]
                : []),
            ]
          : [];

        const hasAfterReminder = Boolean(
          singleUnpaid && afterPaymentReminderByPerfId?.has(singleUnpaid.id),
        );

        return (
          <article
            key={c.id}
            data-customer-id={c.id}
            className={`focus-card ${hasUnpaid || urgency === "is-overdue" ? "is-urgent" : ""}`.trim()}
            onClick={() => onOpenCustomer(c.id)}
          >
            <div className="focus-card-content">
              <div className="focus-card-head">
                <div className="focus-card-identity">
                  <button
                    type="button"
                    className="name-link focus-card-name"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenCustomer(c.id);
                    }}
                  >
                    {c.full_name}
                  </button>
                  {context && <span className="focus-card-meta">{context}</span>}
                </div>

                <div className="focus-card-badges">
                  {hasUnpaid && singleUnpaid && onEditPerformance ? (
                    <button
                      type="button"
                      className={`focus-reason-pill ${reason.tone} tabular-nums`}
                      title={reason.title}
                      onClick={(e) => {
                        e.stopPropagation();
                        onEditPerformance(singleUnpaid);
                      }}
                    >
                      <Icon name={reason.icon} size={13} />
                      <span>{reason.text}</span>
                    </button>
                  ) : (
                    <span
                      className={`focus-reason-pill ${reason.tone} tabular-nums`}
                      title={reason.title}
                    >
                      <Icon name={reason.icon} size={13} />
                      <span>{reason.text}</span>
                    </span>
                  )}

                  {pendingReceipts.length > 0 && (
                    <span
                      className="focus-receipt-tag tabular-nums"
                      title={`קבלה ממתינה מ-Sumit (${fmtCurrencyIls(Math.abs(pendingReceipts[0]!.total_agorot) / 100)})`}
                    >
                      <Icon name="receipt" size={12} />
                      <span>
                        {pendingReceipts.length === 1
                          ? `קבלה ממתינה · ${fmtCurrencyIls(Math.abs(pendingReceipts[0]!.total_agorot) / 100)}`
                          : `${pendingReceipts.length} קבלות ממתינות`}
                      </span>
                    </span>
                  )}
                </div>
              </div>

              {c.notes && (
                <p className="focus-card-note" title={c.notes}>
                  {c.notes}
                </p>
              )}
            </div>

            <div className="focus-card-actions" onClick={(e) => e.stopPropagation()}>
              {hasUnpaid ? (
                <>
                  {singleUnpaid && onMarkLessonPaid ? (
                    <button
                      type="button"
                      className="focus-act-btn is-pay"
                      disabled={isMarkingPaid}
                      onClick={() => onMarkLessonPaid(singleUnpaid)}
                    >
                      <Icon name="check-circle" size={15} />
                      <span>סמן כשולם</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="focus-act-btn is-pay"
                      onClick={() => onOpenCustomer(c.id)}
                    >
                      <span>הסדר תשלומים</span>
                    </button>
                  )}

                  {singleUnpaid && onOpenPaymentLink && contact.phone ? (
                    <button
                      type="button"
                      className="focus-act-btn is-ghost"
                      disabled={isMarkingPaid}
                      title={hasAfterReminder ? "שליחת תזכורת תשלום בוואטסאפ" : "שליחת קישור תשלום בוואטסאפ"}
                      onClick={() => onOpenPaymentLink(singleUnpaid.id)}
                    >
                      <Icon name="whatsapp" size={14} />
                      <span>{hasAfterReminder ? "תזכורת" : "קישור תשלום"}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="focus-act-btn is-ghost"
                      disabled={!contact.phone}
                      onClick={() => onOpenWhatsappPreview(c.id)}
                    >
                      <Icon name="whatsapp" size={14} />
                      <span>וואטסאפ</span>
                    </button>
                  )}

                  <ActionMenu
                    menuLabel={`פעולות נוספות ודחייה ל${c.full_name}`}
                    items={unpaidOverflowItems}
                  />
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="focus-act-btn is-wa"
                    disabled={!contact.phone}
                    title={
                      contact.phone
                        ? `תצוגה מקדימה ושליחת וואטסאפ ל${contact.name}`
                        : "אין מספר טלפון ללקוח"
                    }
                    onClick={() => onOpenWhatsappPreview(c.id)}
                  >
                    <Icon name="whatsapp" size={15} />
                    <span>וואטסאפ</span>
                  </button>

                  <ActionMenu
                    triggerLabel="דחה"
                    menuLabel={`דחיית שיחה ופעולות נוספות ל${c.full_name}`}
                    disabled={isSnoozing}
                    items={callSnoozeAndMoreItems}
                  />
                </>
              )}
            </div>
          </article>
        );
      })}
    </div>
  );
}
