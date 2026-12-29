import { resolveCustomerContact } from "../../shared/contact.js";
import type { PaymentReminderSnoozePreset } from "../../shared/paymentTerms.js";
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
  computePaymentDueDate,
  isDeferredPaymentTerms,
  isStudentMissingNextLesson,
  isVocalStudent,
  PAYMENT_TERMS_LABELS,
} from "../performanceLabels.js";
import { statusToneClass } from "../statusTone.js";
import type { WorkspaceTab } from "../urlState.js";
import { Icon } from "./Icon.js";
import { SnoozeReminderMenu } from "./SnoozeReminderMenu.js";

export interface CustomerTableProps {
  customers: readonly Customer[];
  performances?: readonly Performance[];
  unpaidLessonsByCustomerId?: ReadonlyMap<number, readonly Performance[]>;
  afterPaymentReminderByPerfId?: ReadonlyMap<number, PaymentReminderItem>;
  pendingReceiptsByCustomerId?: ReadonlyMap<number, readonly SumitReceiptRecord[]>;
  totalCount: number;
  activeCount: number;
  workspaceTab: WorkspaceTab;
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

function formatSubtitle(c: Customer): string {
  const parts = [c.role, c.organization, c.city]
    .map((p) => p.trim())
    .filter(Boolean);
  // Deduplicate identical adjacent tokens (e.g. role & organization both equal "ועד עובדים")
  const unique: string[] = [];
  for (const part of parts) {
    if (!unique.some((existing) => existing === part)) {
      unique.push(part);
    }
  }
  if (c.payer_name?.trim()) {
    unique.push(`משלם: ${c.payer_name.trim()}`);
  }
  return unique.join(" · ");
}

function formatAutoEmailDate(iso: string | null): string {
  if (!iso) return "";
  return fmtDayMonth(iso);
}

export function CustomerTable({
  customers,
  performances = [],
  unpaidLessonsByCustomerId,
  afterPaymentReminderByPerfId,
  pendingReceiptsByCustomerId,
  totalCount,
  activeCount,
  workspaceTab,
  hasFilters = false,
  statuses,
  products,
  todayIso,
  loading = false,
  loadError = null,
  updatingStatusId = null,
  snoozingId = null,
  snoozingUnpaidCustomerId = null,
  markingPaidId = null,
  onRetryLoad,
  onOpenCustomer,
  onStatusChange,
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
        <div className="empty-title">עדיין אין לקוחות או תלמידים במערכת</div>
        <p className="empty-sub">
          הוסיפי לקוח או תלמיד ראשון בלחיצה, או ייבאי רשימה קיימת מאקסל, קובץ CSV או Google Sheets.
        </p>
        <div className="empty-actions">
          <button type="button" className="primary" onClick={onCreateCustomer}>
            <Icon name="plus" size={16} />
            <span>לקוח / תלמיד חדש</span>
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
            אין כרגע שיחות באיחור, תזכורות פתוחות או שיעורים והופעות שמועד תשלומם חלף. אפשר לעבור לכל הלקוחות והתלמידים או להוסיף פנייה חדשה.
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
              <span>לקוח / תלמיד חדש</span>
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
            : "לא נמצאו לקוחות או תלמידים התואמים לסינון"}
        </div>
        <p className="empty-sub">
          {workspaceTab === "archive"
            ? "רשומות שתסמני כ\"לא רלוונטי\" יופיעו כאן כדי לשמור על רשימת העבודה נקייה."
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

  return (
    <div className="agenda-card" role="region" aria-label="רשימת לקוחות">
      <div className="agenda-list">
        {customers.map((c) => {
          const urgency = nextContactUrgency(c.next_contact_date, todayIso);
          const isDue = urgency === "is-overdue" || urgency === "is-today";
          const unpaidLessons =
            workspaceTab !== "archive" ? (unpaidLessonsByCustomerId?.get(c.id) ?? []) : [];
          const hasUnpaidLessons = unpaidLessons.length > 0;
          const oldestUnpaid = unpaidLessons[0] ?? null;
          const singleUnpaid = unpaidLessons.length === 1 ? oldestUnpaid : null;
          const isMarkingPaid = singleUnpaid !== null && markingPaidId === singleUnpaid.id;
          const allUnpaidLessons =
            hasUnpaidLessons && unpaidLessons.every((ev) => ev.event_kind === "lesson");
          const allUnpaidPerformances =
            hasUnpaidLessons && unpaidLessons.every((ev) => ev.event_kind !== "lesson");
          const singleUnpaidDeferred = Boolean(
            singleUnpaid && isDeferredPaymentTerms(singleUnpaid.payment_terms),
          );
          const singleUnpaidDueDate = singleUnpaid
            ? computePaymentDueDate(singleUnpaid.event_date, singleUnpaid.payment_terms)
            : "";
          const unpaidSingleDateLabel = oldestUnpaid
            ? oldestUnpaid.event_date === todayIso
              ? "היום"
              : fmtDayMonth(oldestUnpaid.event_date)
            : "";
          const unpaidTotalIls = unpaidLessons.reduce(
            (sum, lesson) => sum + (lesson.price_ils ?? 0),
            0,
          );
          const hasAnyUnpaidPrice = unpaidLessons.some((lesson) => lesson.price_ils !== null);
          const unpaidDateList = unpaidLessons
            .map((lesson) =>
              lesson.event_date === todayIso ? "היום" : fmtDayMonth(lesson.event_date),
            )
            .join(", ");
          const multiUnpaidSummary = allUnpaidLessons
            ? `${unpaidLessons.length} שיעורים לא שולמו`
            : allUnpaidPerformances
              ? `${unpaidLessons.length} הופעות לא שולמו`
              : `${unpaidLessons.length} אירועים לא שולמו`;
          const multiUnpaidSideLabel = allUnpaidLessons
            ? `לא שולמו ${unpaidLessons.length} שיעורים`
            : allUnpaidPerformances
              ? `לא שולמו ${unpaidLessons.length} הופעות`
              : `לא שולמו ${unpaidLessons.length} אירועים`;

          const subtitle = formatSubtitle(c);
          const statusLabel = statusMap.get(c.status) ?? c.status;
          const toneCls = statusToneClass(c.status, statusLabel);
          const hasOnlyGeneral =
            c.products.length === 1 && c.products[0] === "general";
          const displayShows = c.products
            .filter((k) => k !== "general")
            .map((k) => products[k]?.title ?? k);
          const autoEmailDate = formatAutoEmailDate(c.followup_due_at);
          const isUpdatingStatus = updatingStatusId === c.id;
          const isSnoozing = snoozingId === c.id;
          const studentFlag = isVocalStudent(c, products);
          const missingNextLesson = isStudentMissingNextLesson(c, performances, products, todayIso);
          const credits = c.prepaid_lesson_credits ?? 0;
          const pendingReceipts = pendingReceiptsByCustomerId?.get(c.id) ?? [];
          const contact = resolveCustomerContact(c);

          const dueBadgeText =
            urgency === "is-overdue"
              ? `באיחור · ${fmtDayMonth(c.next_contact_date)}`
              : urgency === "is-today"
                ? `היום · ${fmtDayMonth(c.next_contact_date)}`
                : c.next_contact_date
                  ? fmtDateFull(c.next_contact_date)
                  : "ללא תאריך";

          const rowUrgencyClass = urgency || (hasUnpaidLessons ? "is-overdue" : "");

          return (
            <article
              key={c.id}
              data-customer-id={c.id}
              className={`agenda-row ${rowUrgencyClass}`.trim()}
              onClick={() => onOpenCustomer(c.id)}
            >
              {/* Right column: Identity, status, pre-call note & shows */}
              <div className="agenda-main">
                <div className="agenda-title-line">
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
                  {subtitle && <span className="agenda-subtitle">{subtitle}</span>}
                  {workspaceTab === "today" ? (
                    <span className={`status-pill ${toneCls}`}>{statusLabel}</span>
                  ) : (
                    <select
                      className={`status-inline ${toneCls}`}
                      aria-label={`סטטוס של ${c.full_name}`}
                      value={c.status}
                      disabled={isUpdatingStatus}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => onStatusChange(c.id, e.target.value)}
                    >
                      {statuses.map((s) => (
                        <option key={s.key} value={s.key}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                {c.notes ? (
                  <p className="agenda-note" title={c.notes}>
                    {c.notes}
                  </p>
                ) : (
                  <p className="agenda-note agenda-note-empty">
                    {contact.phone
                      ? `${c.payer_phone?.trim() ? "טלפון משלם" : "טלפון"}: ${contact.phone}`
                      : "אין הערה נעוצה עדיין — לחצי לפתיחת הכרטיס"}
                  </p>
                )}

                <div className="agenda-tags">
                  {hasUnpaidLessons && oldestUnpaid && (
                    <button
                      type="button"
                      className="show-pill show-pill-danger tabular-nums"
                      title={
                        singleUnpaid
                          ? `${singleUnpaid.event_kind === "lesson" ? "שיעור" : "הופעה"} מ-${fmtDateFull(singleUnpaid.event_date)}${singleUnpaid.event_time ? ` בשעה ${singleUnpaid.event_time}` : ""} טרם שולם${singleUnpaidDeferred ? ` (${PAYMENT_TERMS_LABELS[singleUnpaid.payment_terms!]} · מועד תשלום ${fmtDateFull(singleUnpaidDueDate)} חלף)` : ""} — לחצי לפתיחה והסדרת התשלום`
                          : `${multiUnpaidSummary}: ${unpaidDateList} — לחצי לפתיחת הכרטיס והסדרת התשלומים`
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        if (singleUnpaid && onEditPerformance) {
                          onEditPerformance(singleUnpaid);
                        } else {
                          onOpenCustomer(c.id);
                        }
                      }}
                    >
                      <Icon name="receipt" size={12} />
                      <span>
                        {singleUnpaid
                          ? `${singleUnpaid.event_kind === "lesson" ? "שיעור לא שולם" : "הופעה לא שולמה"} · ${unpaidSingleDateLabel}${singleUnpaid.price_ils !== null ? ` · ${fmtCurrencyIls(singleUnpaid.price_ils)}` : ""}`
                          : `${multiUnpaidSummary}${hasAnyUnpaidPrice ? ` · ${fmtCurrencyIls(unpaidTotalIls)}` : ""}`}
                      </span>
                    </button>
                  )}
                  {isDue && singleUnpaid && onMarkLessonPaid && (
                    <button
                      type="button"
                      className="show-pill show-pill-pay-action"
                      disabled={isMarkingPaid}
                      onClick={(e) => {
                        e.stopPropagation();
                        onMarkLessonPaid(singleUnpaid);
                      }}
                    >
                      <Icon name="check-circle" size={12} />
                      <span>סמן כשולם</span>
                    </button>
                  )}
                  {hasOnlyGeneral ? (
                    <span className="show-pill show-pill-warn">דרוש סיווג מופע</span>
                  ) : (
                    displayShows.slice(0, 3).map((title) => (
                      <span key={title} className="show-pill">
                        {title}
                      </span>
                    ))
                  )}
                  {displayShows.length > 3 && (
                    <span className="show-pill tabular-nums">+{displayShows.length - 3}</span>
                  )}
                  {missingNextLesson && (
                    <span className="show-pill show-pill-warn">ללא שיעור הבא</span>
                  )}
                  {credits > 0 && (
                    <span className="show-pill show-pill-credit tabular-nums">
                      כרטיסייה: {credits}
                    </span>
                  )}
                  {pendingReceipts.length > 0 && (
                    <span
                      className="show-pill show-pill-pending-receipt tabular-nums"
                      title={
                        pendingReceipts.length === 1
                          ? `קבלה ממתינה #${pendingReceipts[0]!.doc_number ?? pendingReceipts[0]!.doc_id} (${fmtCurrencyIls(Math.abs(pendingReceipts[0]!.total_agorot) / 100)}) — תשויך אוטומטית בקביעת השיעור הבא`
                          : `${pendingReceipts.length} קבלות ממתינות מ-Sumit — ניתנות לשיוך בקביעת השיעור הבא`
                      }
                    >
                      <Icon name="receipt" size={12} />
                      <span>
                        {pendingReceipts.length === 1
                          ? `קבלה ממתינה · ${fmtCurrencyIls(Math.abs(pendingReceipts[0]!.total_agorot) / 100)}`
                          : `${pendingReceipts.length} קבלות ממתינות`}
                      </span>
                    </span>
                  )}
                  {c.trusted_student && (
                    <span
                      className="show-pill show-pill-trusted"
                      title="תלמיד/ה מהימן/ת — ללא תזכורת תשלום לפני שיעור"
                    >
                      תלמיד/ה מהימן/ת
                    </span>
                  )}
                  {autoEmailDate && (
                    <span className="show-pill show-pill-mail tabular-nums">
                      <Icon name="mail" size={12} />
                      <span>מייל מעקב: {autoEmailDate}</span>
                    </span>
                  )}
                </div>
              </div>

              {/* Left column: Due date / Unpaid settlement + Aligned Action Buttons */}
              <div className="agenda-side" onClick={(e) => e.stopPropagation()}>
                <div className="agenda-due-col">
                  {!isDue && hasUnpaidLessons && oldestUnpaid ? (
                    <>
                      <span className="due-pill due-overdue tabular-nums">
                        <Icon name="receipt" size={13} />
                        <span>
                          {singleUnpaid
                            ? singleUnpaidDeferred
                              ? `חלף מועד תשלום · ${fmtDayMonth(singleUnpaidDueDate)}`
                              : `לא שולם · ${unpaidSingleDateLabel}`
                            : multiUnpaidSideLabel}
                        </span>
                      </span>
                      <div
                        className="snooze-group"
                        role="group"
                        aria-label={`הסדרת תשלום ל${c.full_name}`}
                      >
                        {singleUnpaid ? (
                          <>
                            {onMarkLessonPaid && (
                              <button
                                type="button"
                                className="snooze-btn snooze-btn-pay"
                                disabled={isMarkingPaid}
                                onClick={() => onMarkLessonPaid(singleUnpaid)}
                              >
                                סמן כשולם
                              </button>
                            )}
                            {onOpenPaymentLink && contact.phone && (
                              <button
                                type="button"
                                className="snooze-btn"
                                disabled={isMarkingPaid}
                                onClick={() => onOpenPaymentLink(singleUnpaid.id)}
                              >
                                {afterPaymentReminderByPerfId?.has(singleUnpaid.id)
                                  ? "תזכורת וואטסאפ"
                                  : "קישור תשלום"}
                              </button>
                            )}
                          </>
                        ) : (
                          <button
                            type="button"
                            className="snooze-btn snooze-btn-pay"
                            onClick={() => onOpenCustomer(c.id)}
                          >
                            הסדר תשלומים
                          </button>
                        )}
                        {onSnoozeUnpaidEvents && (
                          <SnoozeReminderMenu
                            todayIso={todayIso}
                            disabled={isMarkingPaid || snoozingUnpaidCustomerId === c.id}
                            variant="compact"
                            menuLabel={`דחיית תזכורת תשלום ל${c.full_name}`}
                            onSelect={(preset, until) =>
                              onSnoozeUnpaidEvents(c.id, unpaidLessons, preset, until)
                            }
                          />
                        )}
                      </div>
                    </>
                  ) : (
                    <>
                      <span
                        className={`due-pill tabular-nums ${
                          urgency === "is-overdue"
                            ? "due-overdue"
                            : urgency === "is-today"
                              ? "due-today"
                              : "due-muted"
                        }`}
                      >
                        <Icon
                          name={urgency === "is-overdue" ? "calendar-clock" : "calendar"}
                          size={13}
                        />
                        <span>{dueBadgeText}</span>
                      </span>
                      {isDue && (
                        <div
                          className="snooze-group"
                          role="group"
                          aria-label={`דחיית תזכורת ל${c.full_name}`}
                        >
                          <button
                            type="button"
                            className="snooze-btn"
                            disabled={isSnoozing}
                            onClick={() => onSnoozeCustomer(c.id, 3)}
                          >
                            +3 ימים
                          </button>
                          <button
                            type="button"
                            className="snooze-btn"
                            disabled={isSnoozing}
                            onClick={() => onSnoozeCustomer(c.id, 7)}
                          >
                            +שבוע
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>

                <div className="agenda-actions-desktop">
                  {studentFlag && onScheduleLesson && (
                    <button
                      type="button"
                      className="btn-lesson-row"
                      title={`קבע שיעור פיתוח קול ל${c.full_name}`}
                      onClick={() => onScheduleLesson(c.id)}
                    >
                      <Icon name="calendar-days" size={14} />
                      <span>קבע שיעור</span>
                    </button>
                  )}

                  <button
                    type="button"
                    className="btn-wa-row"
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

                  <button
                    type="button"
                    className="btn-icon-row"
                    disabled={!contact.email}
                    aria-label={
                      contact.email
                        ? `תצוגה מקדימה ושליחת מייל ל${contact.name}`
                        : `אין כתובת מייל ל${c.full_name}`
                    }
                    title={contact.email ? `תצוגה מקדימה למייל (${contact.email})` : "אין כתובת מייל ללקוח"}
                    onClick={() => onOpenEmailPreview(c.id)}
                  >
                    <Icon name="mail" size={16} />
                  </button>

                  <button
                    type="button"
                    className="btn-card-row"
                    aria-label={`פתח כרטיס לקוח של ${c.full_name}`}
                    onClick={() => onOpenCustomer(c.id)}
                  >
                    כרטיס
                  </button>
                </div>

                {/* Mobile 44px thumb-friendly 3-action grid */}
                <div className="agenda-actions-mobile">
                  {contact.phone ? (
                    <a
                      href={`tel:${contact.phone.replace(/[^\d+]/g, "")}`}
                      className="m-act-btn m-act-ghost"
                      aria-label={`התקשר אל ${contact.name}`}
                    >
                      <Icon name="phone" size={16} />
                      <span>התקשר</span>
                    </a>
                  ) : (
                    <button type="button" className="m-act-btn m-act-ghost" disabled>
                      <Icon name="phone" size={16} />
                      <span>אין טלפון</span>
                    </button>
                  )}

                  <button
                    type="button"
                    className="m-act-btn m-act-wa"
                    disabled={!contact.phone}
                    onClick={() => onOpenWhatsappPreview(c.id)}
                  >
                    <Icon name="whatsapp" size={16} />
                    <span>וואטסאפ</span>
                  </button>

                  {isDue ? (
                    <button
                      type="button"
                      className="m-act-btn m-act-soft"
                      disabled={isSnoozing}
                      onClick={() => onSnoozeCustomer(c.id, 3)}
                    >
                      <span>+3 ימים</span>
                    </button>
                  ) : singleUnpaid && onMarkLessonPaid ? (
                    <button
                      type="button"
                      className="m-act-btn m-act-pay"
                      disabled={isMarkingPaid}
                      onClick={() => onMarkLessonPaid(singleUnpaid)}
                    >
                      <Icon name="check-circle" size={16} />
                      <span>סמן כשולם</span>
                    </button>
                  ) : hasUnpaidLessons ? (
                    <button
                      type="button"
                      className="m-act-btn m-act-soft"
                      onClick={() => onOpenCustomer(c.id)}
                    >
                      <span>תשלומים</span>
                    </button>
                  ) : contact.email ? (
                    <button
                      type="button"
                      className="m-act-btn m-act-ghost"
                      onClick={() => onOpenEmailPreview(c.id)}
                    >
                      <Icon name="mail" size={16} />
                      <span>מייל</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="m-act-btn m-act-soft"
                      onClick={() => onOpenCustomer(c.id)}
                    >
                      <span>כרטיס</span>
                    </button>
                  )}
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
