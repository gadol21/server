import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import {
  PERFORMANCE_STATUSES,
  type AppConfigProductSummary,
  type Performance,
  type PerformanceStatus,
} from "../../shared/types.js";
import {
  addLocalDaysIso,
  buildMonthCalendarCells,
  buildWeekDays,
  currentMonthIso,
  fmtCurrencyIls,
  fmtDateFull,
  fmtDateWithWeekday,
  fmtMonthYearHebrew,
  fmtWeekRangeHebrew,
  formatDurationHebrew,
  HEBREW_WEEKDAYS_SHORT,
  shiftDaysIso,
  shiftMonthIso,
  startOfWeekSundayIso,
} from "../dateUtils.js";
import {
  computePaymentDueDate,
  getEffectivePerformanceStatus,
  isDeferredPaymentTerms,
  PAYMENT_STATUS_META,
  PAYMENT_TERMS_LABELS,
  PERFORMANCE_STATUS_META,
  performanceTitle,
} from "../performanceLabels.js";
import type { PerformanceViewMode } from "../urlState.js";
import { resolveEventDurationMinutes } from "../weekCalendarUtils.js";
import { Icon } from "./Icon.js";
import { WeeklyCalendarView } from "./WeeklyCalendarView.js";

export interface PerformancesViewProps {
  performances: readonly Performance[];
  products: Record<string, AppConfigProductSummary>;
  todayIso: string;
  nowDate?: Date;
  monthIso: string;
  weekStartIso?: string;
  viewMode: PerformanceViewMode;
  selectedDayIso?: string | null;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  onSelectDayIso?: (dayIso: string | null) => void;
  loading?: boolean;
  loadError?: string | null;
  onRetryLoad?: () => void;
  onChangeMonth: (monthIso: string) => void;
  onChangeWeekStart?: (weekStartIso: string) => void;
  onChangeViewMode: (mode: PerformanceViewMode) => void;
  onCreatePerformance: (defaultDate?: string, defaultTime?: string) => void;
  onCreateLesson?: (defaultDate?: string, defaultTime?: string) => void;
  onEditPerformance: (performance: Performance) => void;
  onOpenCustomer: (customerId: number) => void;
  googleCalendarConfigured?: boolean;
  googleCalendarTarget?: string;
  syncingGoogleCalendar?: boolean;
  onSyncGoogleCalendar?: (options?: { force?: boolean }) => void | Promise<void>;
  pendingCalendarLessonsCount?: number;
  onOpenCalendarLessons?: () => void;
}

type PerfStatusFilter = "all" | PerformanceStatus;
type PerfKindFilter = "all" | "performance" | "lesson";
type ListTimeWindow = "all" | "month" | "week";

const LIST_PAGE_SIZE = 25;

function isPerformanceCalendarSynced(p: Performance): boolean {
  return Boolean(
    p.google_event_id &&
      p.google_synced_at &&
      (!p.updated_at || p.updated_at <= p.google_synced_at),
  );
}

function comparePerformanceTime(a: Performance, b: Performance): number {
  if (a.event_date !== b.event_date) {
    return a.event_date.localeCompare(b.event_date);
  }
  const ta = a.event_time ?? "99:99";
  const tb = b.event_time ?? "99:99";
  if (ta !== tb) return ta.localeCompare(tb);
  return a.id - b.id;
}

function matchesFilters(
  p: Performance,
  effectiveStatus: PerformanceStatus,
  kindFilter: PerfKindFilter,
  unpaidOnly: boolean,
  statusFilter: PerfStatusFilter,
  queryLower: string,
  products: Record<string, AppConfigProductSummary>,
  hideCanceledByDefault = false,
): boolean {
  if (hideCanceledByDefault && statusFilter !== "canceled" && effectiveStatus === "canceled") {
    return false;
  }
  if (statusFilter !== "all" && effectiveStatus !== statusFilter) return false;
  if (kindFilter === "lesson" && p.event_kind !== "lesson") return false;
  if (kindFilter === "performance" && p.event_kind === "lesson") return false;
  if (unpaidOnly && (effectiveStatus === "canceled" || (p.payment_status ?? "unpaid") !== "unpaid")) {
    return false;
  }
  if (queryLower) {
    const title = performanceTitle(p, products).toLowerCase();
    const hay = [
      p.customer_name,
      p.customer_payer_name ?? "",
      p.customer_payer_phone ?? "",
      p.customer_payer_email ?? "",
      p.customer_organization,
      p.location,
      p.notes,
      title,
    ]
      .join(" ")
      .toLowerCase();
    if (!hay.includes(queryLower)) return false;
  }
  return true;
}

export function PerformancesView({
  performances,
  products,
  todayIso,
  nowDate,
  monthIso,
  weekStartIso: controlledWeekStart,
  viewMode,
  selectedDayIso: controlledSelectedDay,
  searchInputRef,
  onSelectDayIso,
  loading = false,
  loadError = null,
  onRetryLoad,
  onChangeMonth,
  onChangeWeekStart,
  onChangeViewMode,
  onCreatePerformance,
  onEditPerformance,
  onOpenCustomer,
  googleCalendarConfigured = false,
  googleCalendarTarget = "",
  syncingGoogleCalendar = false,
  onSyncGoogleCalendar,
  pendingCalendarLessonsCount = 0,
  onOpenCalendarLessons,
}: PerformancesViewProps) {
  const refNow = nowDate ?? new Date();
  const [statusFilter, setStatusFilter] = useState<PerfStatusFilter>("all");
  const [kindFilter, setKindFilter] = useState<PerfKindFilter>("all");
  const [unpaidOnly, setUnpaidOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [listWindow, setListWindow] = useState<ListTimeWindow>("all");
  const [upcomingVisibleLimit, setUpcomingVisibleLimit] = useState(LIST_PAGE_SIZE);
  const [pastVisibleLimit, setPastVisibleLimit] = useState(LIST_PAGE_SIZE);
  const [expandedDayIso, setExpandedDayIso] = useState<string | null>(null);
  const [uncontrolledSelectedDay, setUncontrolledSelectedDay] = useState<string | null>(null);
  const [uncontrolledWeekStart, setUncontrolledWeekStart] = useState<string>(() =>
    startOfWeekSundayIso(todayIso),
  );

  const calendarSyncStats = useMemo(() => {
    let activeCount = 0;
    let syncedCount = 0;
    let pendingDeletes = 0;
    for (const p of performances) {
      if (p.status === "canceled") {
        if (p.google_event_id) pendingDeletes += 1;
        continue;
      }
      activeCount += 1;
      if (isPerformanceCalendarSynced(p)) {
        syncedCount += 1;
      }
    }
    return {
      activeCount,
      syncedCount,
      pendingCount: activeCount - syncedCount + pendingDeletes,
    };
  }, [performances]);

  const selectedDayIso =
    controlledSelectedDay !== undefined ? controlledSelectedDay : uncontrolledSelectedDay;
  const setSelectedDayIso = (
    next: string | null | ((prev: string | null) => string | null),
  ) => {
    const resolved = typeof next === "function" ? next(selectedDayIso) : next;
    if (onSelectDayIso) {
      onSelectDayIso(resolved);
    } else {
      setUncontrolledSelectedDay(resolved);
    }
  };

  const effectiveWeekStartIso = useMemo(
    () => startOfWeekSundayIso(controlledWeekStart ?? uncontrolledWeekStart),
    [controlledWeekStart, uncontrolledWeekStart],
  );
  const setWeekStartIso = (nextWeekStart: string) => {
    const normalized = startOfWeekSundayIso(nextWeekStart);
    if (onChangeWeekStart) {
      onChangeWeekStart(normalized);
    } else {
      setUncontrolledWeekStart(normalized);
    }
  };

  const gridRef = useRef<HTMLDivElement>(null);
  const dayPanelRef = useRef<HTMLDivElement>(null);
  const localSearchRef = useRef<HTMLInputElement>(null);
  const resolvedSearchRef = searchInputRef ?? localSearchRef;

  // Close anchored day panel when switching months or view mode
  useEffect(() => {
    setExpandedDayIso(null);
  }, [monthIso, viewMode]);

  // Reset pagination when filters change
  useEffect(() => {
    setUpcomingVisibleLimit(LIST_PAGE_SIZE);
    setPastVisibleLimit(LIST_PAGE_SIZE);
  }, [statusFilter, kindFilter, unpaidOnly, searchQuery, listWindow]);

  const queryLower = searchQuery.trim().toLowerCase();
  const hasActiveFilters = Boolean(
    statusFilter !== "all" || kindFilter !== "all" || unpaidOnly || queryLower,
  );

  const cells = useMemo(() => buildMonthCalendarCells(monthIso), [monthIso]);

  const monthPerformancesAll = useMemo(
    () =>
      performances
        .filter((p) => p.event_date.startsWith(monthIso))
        .sort(comparePerformanceTime),
    [monthIso, performances],
  );

  const filteredMonthPerformances = useMemo(
    () =>
      monthPerformancesAll.filter((p) =>
        matchesFilters(
          p,
          getEffectivePerformanceStatus(p, refNow, todayIso),
          kindFilter,
          unpaidOnly,
          statusFilter,
          queryLower,
          products,
          true,
        ),
      ),
    [kindFilter, monthPerformancesAll, products, queryLower, refNow, statusFilter, todayIso, unpaidOnly],
  );

  const byDate = useMemo(() => {
    const map = new Map<string, Performance[]>();
    for (const p of filteredMonthPerformances) {
      const list = map.get(p.event_date) ?? [];
      list.push(p);
      map.set(p.event_date, list);
    }
    return map;
  }, [filteredMonthPerformances]);

  const weekDays = useMemo(() => buildWeekDays(effectiveWeekStartIso), [effectiveWeekStartIso]);
  const weekFirstIso = weekDays[0]?.iso ?? effectiveWeekStartIso;
  const weekLastIso = weekDays[6]?.iso ?? shiftDaysIso(effectiveWeekStartIso, 6);

  const weekPerformancesAll = useMemo(
    () =>
      performances
        .filter((p) => p.event_date >= weekFirstIso && p.event_date <= weekLastIso)
        .sort(comparePerformanceTime),
    [performances, weekFirstIso, weekLastIso],
  );

  const filteredWeekPerformances = useMemo(
    () =>
      weekPerformancesAll.filter((p) =>
        matchesFilters(
          p,
          getEffectivePerformanceStatus(p, refNow, todayIso),
          kindFilter,
          unpaidOnly,
          statusFilter,
          queryLower,
          products,
          true,
        ),
      ),
    [kindFilter, products, queryLower, refNow, statusFilter, todayIso, unpaidOnly, weekPerformancesAll],
  );

  const weekByDate = useMemo(() => {
    const map = new Map<string, Performance[]>();
    for (const p of filteredWeekPerformances) {
      const list = map.get(p.event_date) ?? [];
      list.push(p);
      map.set(p.event_date, list);
    }
    return map;
  }, [filteredWeekPerformances]);

  const expandedDayEvents = useMemo(
    () => (expandedDayIso ? byDate.get(expandedDayIso) ?? [] : []),
    [byDate, expandedDayIso],
  );

  // Subtle monthly KPI excludes canceled events
  const monthStats = useMemo(() => {
    let perfCount = 0;
    let lessonCount = 0;
    let totalIls = 0;
    for (const p of monthPerformancesAll) {
      if (p.status === "canceled") continue;
      if (p.event_kind === "lesson") lessonCount += 1;
      else perfCount += 1;
      if (p.price_ils !== null) totalIls += p.price_ils;
    }
    return { count: perfCount + lessonCount, perfCount, lessonCount, totalIls };
  }, [monthPerformancesAll]);

  // Subtle weekly KPI excludes canceled events and summarizes total scheduled duration
  const weekStats = useMemo(() => {
    let perfCount = 0;
    let lessonCount = 0;
    let totalMinutes = 0;
    let totalIls = 0;
    for (const p of weekPerformancesAll) {
      if (p.status === "canceled") continue;
      if (p.event_kind === "lesson") lessonCount += 1;
      else perfCount += 1;
      totalMinutes += resolveEventDurationMinutes(p);
      if (p.price_ils !== null) totalIls += p.price_ils;
    }
    return {
      count: perfCount + lessonCount,
      perfCount,
      lessonCount,
      totalMinutes,
      totalIls,
    };
  }, [weekPerformancesAll]);

  const mobileShownPerformances = useMemo(() => {
    if (selectedDayIso && selectedDayIso.startsWith(monthIso)) {
      return byDate.get(selectedDayIso) ?? [];
    }
    return filteredMonthPerformances;
  }, [byDate, filteredMonthPerformances, monthIso, selectedDayIso]);

  // Edge-based 2D spatial arrow navigation inside the month grid (preserves scroll at borders)
  const handleGridKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    const container = gridRef.current;
    const active = document.activeElement as HTMLElement | null;
    if (!container || !active || !container.contains(active)) return;
    if (!active.classList.contains("perf-cal-cell")) return;

    const candidates = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button.perf-cal-cell"),
    ).filter((el) => el !== active);
    if (candidates.length === 0) return;

    const cur = active.getBoundingClientRect();
    const curCx = cur.left + cur.width / 2;
    const curCy = cur.top + cur.height / 2;
    const tolerance = 4;

    let best: HTMLButtonElement | null = null;
    let bestScore = Infinity;

    for (const cand of candidates) {
      const r = cand.getBoundingClientRect();
      const candCx = r.left + r.width / 2;
      const candCy = r.top + r.height / 2;

      let primaryGap = -1;
      let perpOffset = 0;
      let overlaps = false;

      if (e.key === "ArrowLeft") {
        if (r.right > cur.left + tolerance) continue;
        primaryGap = cur.left - r.right;
        overlaps = Math.min(cur.bottom, r.bottom) - Math.max(cur.top, r.top) > 0;
        perpOffset = Math.abs(curCy - candCy);
      } else if (e.key === "ArrowRight") {
        if (r.left < cur.right - tolerance) continue;
        primaryGap = r.left - cur.right;
        overlaps = Math.min(cur.bottom, r.bottom) - Math.max(cur.top, r.top) > 0;
        perpOffset = Math.abs(curCy - candCy);
      } else if (e.key === "ArrowUp") {
        if (r.bottom > cur.top + tolerance) continue;
        primaryGap = cur.top - r.bottom;
        overlaps = Math.min(cur.right, r.right) - Math.max(cur.left, r.left) > 0;
        perpOffset = Math.abs(curCx - candCx);
      } else {
        if (r.top < cur.bottom - tolerance) continue;
        primaryGap = r.top - cur.bottom;
        overlaps = Math.min(cur.right, r.right) - Math.max(cur.left, r.left) > 0;
        perpOffset = Math.abs(curCx - candCx);
      }

      const score = (overlaps ? 0 : 10_000) + primaryGap + 2.5 * perpOffset;
      if (score < bestScore) {
        bestScore = score;
        best = cand;
      }
    }

    if (!best) return;
    e.preventDefault();
    active.tabIndex = -1;
    best.tabIndex = 0;
    best.focus();
    best.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  const weekEndIso = useMemo(() => addLocalDaysIso(6), [todayIso]);
  const activeMonthPrefix = currentMonthIso(todayIso);

  // List view shows all filtered performances & lessons grouped into Upcoming vs Past/Canceled
  const { upcomingList, pastOrCanceledList } = useMemo(() => {
    const allFiltered = performances
      .filter((p) => {
        const effStatus = getEffectivePerformanceStatus(p, refNow, todayIso);
        if (!matchesFilters(p, effStatus, kindFilter, unpaidOnly, statusFilter, queryLower, products)) {
          return false;
        }
        if (listWindow === "week") {
          return p.event_date >= todayIso && p.event_date <= weekEndIso;
        }
        if (listWindow === "month") {
          return p.event_date.startsWith(activeMonthPrefix);
        }
        return true;
      })
      .sort(comparePerformanceTime);
    const upcoming: Performance[] = [];
    const past: Performance[] = [];
    for (const p of allFiltered) {
      const effStatus = getEffectivePerformanceStatus(p, refNow, todayIso);
      if (effStatus === "scheduled" && p.event_date >= todayIso) {
        upcoming.push(p);
      } else {
        past.push(p);
      }
    }
    return {
      upcomingList: upcoming,
      pastOrCanceledList: past.reverse(),
    };
  }, [
    activeMonthPrefix,
    kindFilter,
    listWindow,
    performances,
    products,
    queryLower,
    refNow,
    statusFilter,
    todayIso,
    unpaidOnly,
    weekEndIso,
  ]);

  const handleOpenExpandedDay = (iso: string) => {
    setExpandedDayIso((prev) => (prev === iso ? null : iso));
    queueMicrotask(() => {
      dayPanelRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    });
  };

  if (loading) {
    return (
      <section className="perf-workspace" aria-label="יומן הופעות ושיעורים">
        <div className="agenda-skeleton" aria-busy="true" aria-label="טוען יומן">
          {[0, 1, 2].map((i) => (
            <div key={i} className="agenda-skeleton-row">
              <div className="skeleton-block sk-line-lg" />
              <div className="skeleton-block sk-line-md" />
            </div>
          ))}
        </div>
      </section>
    );
  }

  if (loadError) {
    return (
      <section className="perf-workspace" aria-label="יומן הופעות ושיעורים">
        <div className="load-error-card" role="alert">
          <Icon name="alert-triangle" size={24} />
          <div className="empty-title">לא ניתן לטעון את יומן ההופעות והשיעורים</div>
          <p className="empty-sub">{loadError}</p>
          {onRetryLoad && (
            <button type="button" className="primary" onClick={onRetryLoad}>
              נסה שוב
            </button>
          )}
        </div>
      </section>
    );
  }

  const renderPerformanceCard = (p: Performance) => {
    const effStatus = getEffectivePerformanceStatus(p, refNow, todayIso);
    const statusMeta = PERFORMANCE_STATUS_META[effStatus];
    const payStatus = p.payment_status ?? "unpaid";
    const payMeta = PAYMENT_STATUS_META[payStatus];
    const isLesson = p.event_kind === "lesson";
    const title = performanceTitle(p, products);
    return (
      <article
        key={p.id}
        data-performance-id={p.id}
        className={`perf-list-card ${statusMeta.toneClass}${isLesson ? " is-lesson" : ""}`}
      >
        <div className="perf-card-main">
          <div className="perf-card-top">
            <span className="perf-card-date tabular-nums">
              <Icon name="calendar" size={14} />
              <span>{fmtDateWithWeekday(p.event_date)}</span>
              {p.event_time && <span className="perf-card-time">{p.event_time}</span>}
            </span>
            <div className="perf-card-pills">
              {isLesson && <span className="perf-kind-pill">פיתוח קול</span>}
              {p.series_id && (
                <span className="perf-recurring-pill" title="שיעור שבועי קבוע">
                  שבועי
                </span>
              )}
              <span className={`perf-status-pill ${statusMeta.toneClass}`}>{statusMeta.label}</span>
              {p.status !== "canceled" && (
                <span className={`perf-pay-pill ${payMeta.toneClass}`}>{payMeta.label}</span>
              )}
              {p.status !== "canceled" && isDeferredPaymentTerms(p.payment_terms) && (
                <span
                  className="perf-terms-pill tabular-nums"
                  title={`מועד תשלום: ${fmtDateFull(computePaymentDueDate(p.event_date, p.payment_terms))}`}
                >
                  {PAYMENT_TERMS_LABELS[p.payment_terms!]}
                </span>
              )}
              {googleCalendarConfigured && p.status !== "canceled" && (
                <span
                  className={
                    isPerformanceCalendarSynced(p)
                      ? "perf-gcal-pill is-synced"
                      : "perf-gcal-pill is-pending"
                  }
                  title={
                    isPerformanceCalendarSynced(p)
                      ? "מסונכרן ליומן Google"
                      : "ממתין לסנכרון ליומן Google"
                  }
                >
                  <Icon
                    name={isPerformanceCalendarSynced(p) ? "check-circle" : "clock"}
                    size={12}
                  />
                  <span>{isPerformanceCalendarSynced(p) ? "ביומן Google" : "ממתין ליומן"}</span>
                </span>
              )}
            </div>
          </div>

          <div className="perf-card-title-row">
            <strong className="perf-card-show">{title}</strong>
            <button
              type="button"
              className="link-inline perf-customer-link"
              onClick={() => onOpenCustomer(p.customer_id)}
            >
              {p.customer_name}
            </button>
            {p.customer_organization && (
              <span className="muted-inline">({p.customer_organization})</span>
            )}
          </div>

          <div className="perf-card-details">
            {p.location && (
              <span className="perf-meta-chip">
                <Icon name="map-pin" size={13} />
                <span>{p.location}</span>
              </span>
            )}
            {p.price_ils !== null && (
              <span className="perf-price-pill tabular-nums">{fmtCurrencyIls(p.price_ils)}</span>
            )}
          </div>

          {p.notes && <p className="perf-card-notes">{p.notes}</p>}
        </div>

        <div className="perf-card-actions">
          <button
            type="button"
            className="ghost compact-btn"
            onClick={() => onEditPerformance(p)}
          >
            <Icon name="pencil" size={14} />
            <span>ערוך</span>
          </button>
        </div>
      </article>
    );
  };

  const resetAllFilters = () => {
    setStatusFilter("all");
    setKindFilter("all");
    setUnpaidOnly(false);
    setSearchQuery("");
    setListWindow("all");
  };

  const syncStatusTone = syncingGoogleCalendar
    ? "is-syncing"
    : calendarSyncStats.pendingCount > 0
      ? "is-pending"
      : "is-ok";

  const syncStatusLabel = syncingGoogleCalendar
    ? "מסנכרן ליומן Google…"
    : calendarSyncStats.pendingCount > 0
      ? `${calendarSyncStats.pendingCount} ממתינים לסנכרון ליומן`
      : calendarSyncStats.activeCount > 0
        ? `מסונכרן ליומן Google (${calendarSyncStats.syncedCount})`
        : "יומן Google מחובר";

  return (
    <section className="perf-workspace" aria-label="לוח הופעות ושיעורים">
      {pendingCalendarLessonsCount > 0 && onOpenCalendarLessons && (
        <div className="cal-import-banner" role="status">
          <span className="cal-import-banner-icon">
            <Icon name="alert-triangle" size={16} />
          </span>
          <span className="cal-import-banner-text">
            {pendingCalendarLessonsCount === 1
              ? "אירוע חדש אחד מיומן Google ממתין להשלמת פרטים לפני יצירת שיעור."
              : `${pendingCalendarLessonsCount} אירועים חדשים מיומן Google ממתינים להשלמת פרטים לפני יצירת שיעור.`}
          </span>
          <button
            type="button"
            className="primary btn-sm"
            onClick={onOpenCalendarLessons}
          >
            השלם וצור שיעור
          </button>
        </div>
      )}
      <div className="workspace-head">
        <div className="workspace-greeting">
          <h2 id="perfHeading">לוח הופעות ושיעורים</h2>
          <p className="workspace-sub perf-kpi-line tabular-nums">
            {viewMode === "week" ? (
              <>
                {fmtWeekRangeHebrew(effectiveWeekStartIso)}:{" "}
                {weekStats.lessonCount > 0 ? (
                  <>
                    <strong>{weekStats.perfCount} הופעות</strong>
                    {" · "}
                    <strong>{weekStats.lessonCount} שיעורים</strong>
                  </>
                ) : (
                  <strong>{weekStats.perfCount} הופעות</strong>
                )}
                {weekStats.totalMinutes > 0 && (
                  <>
                    {" · "}
                    <strong>{formatDurationHebrew(weekStats.totalMinutes)}</strong>
                  </>
                )}
                {weekStats.totalIls > 0 && (
                  <>
                    {" · "}
                    <strong>{fmtCurrencyIls(weekStats.totalIls)}</strong>
                  </>
                )}
              </>
            ) : (
              <>
                {fmtMonthYearHebrew(monthIso)}:{" "}
                {monthStats.lessonCount > 0 ? (
                  <>
                    <strong>{monthStats.perfCount} הופעות</strong>
                    {" · "}
                    <strong>{monthStats.lessonCount} שיעורים</strong>
                  </>
                ) : (
                  <strong>{monthStats.perfCount} הופעות</strong>
                )}
                {monthStats.totalIls > 0 && (
                  <>
                    {" · "}
                    <strong>{fmtCurrencyIls(monthStats.totalIls)}</strong>
                  </>
                )}
              </>
            )}
          </p>
        </div>

        <div className="perf-head-controls">
          {googleCalendarConfigured && (
            <div className="gcal-sync-group" role="group" aria-label="סנכרון יומן Google">
              <span
                id="googleCalendarSyncStatus"
                role="status"
                aria-live="polite"
                className={`gcal-status-pill ${syncStatusTone} tabular-nums`}
                title={googleCalendarTarget ? `יומן יעד: ${googleCalendarTarget}` : undefined}
              >
                <Icon
                  name={
                    syncingGoogleCalendar
                      ? "refresh-cw"
                      : calendarSyncStats.pendingCount > 0
                        ? "clock"
                        : "check-circle"
                  }
                  size={13}
                  className={syncingGoogleCalendar ? "spin-icon" : undefined}
                />
                <span>{syncStatusLabel}</span>
              </span>
              {onSyncGoogleCalendar && (
                <button
                  id="syncGoogleCalendarBtn"
                  type="button"
                  className="ghost compact-btn gcal-sync-btn"
                  disabled={syncingGoogleCalendar}
                  aria-busy={syncingGoogleCalendar}
                  aria-describedby="googleCalendarSyncStatus"
                  onClick={() => void onSyncGoogleCalendar()}
                >
                  <Icon
                    name="refresh-cw"
                    size={14}
                    className={syncingGoogleCalendar ? "spin-icon" : undefined}
                  />
                  <span>{syncingGoogleCalendar ? "מסנכרן…" : "סנכרן עכשיו"}</span>
                </button>
              )}
            </div>
          )}

          <div className="seg-tabs perf-view-toggle" role="tablist" aria-label="תצוגת יומן">
            <button
              id="perfViewCalendarBtn"
              type="button"
              role="tab"
              aria-selected={viewMode === "calendar"}
              className={viewMode === "calendar" ? "seg-tab active" : "seg-tab"}
              onClick={() => onChangeViewMode("calendar")}
            >
              <Icon name="calendar-days" size={15} />
              <span>לוח חודשי</span>
            </button>
            <button
              id="perfViewWeekBtn"
              type="button"
              role="tab"
              aria-selected={viewMode === "week"}
              className={viewMode === "week" ? "seg-tab active" : "seg-tab"}
              onClick={() => onChangeViewMode("week")}
            >
              <Icon name="calendar-clock" size={15} />
              <span>לוח שבועי</span>
            </button>
            <button
              id="perfViewListBtn"
              type="button"
              role="tab"
              aria-selected={viewMode === "list"}
              className={viewMode === "list" ? "seg-tab active" : "seg-tab"}
              onClick={() => onChangeViewMode("list")}
            >
              <Icon name="list" size={15} />
              <span>רשימה</span>
            </button>
          </div>
        </div>
      </div>

      {/* Month/Week Navigator, Search, Orthogonal Kind + Unpaid Toggle, and Compact Status Select */}
      <div className="perf-toolbar">
        {viewMode === "calendar" ? (
          <div className="perf-month-nav" role="group" aria-label="ניווט בין חודשים">
            <button
              type="button"
              id="prevMonthBtn"
              className="ghost compact-btn"
              aria-label="חודש קודם"
              onClick={() => {
                setSelectedDayIso(null);
                onChangeMonth(shiftMonthIso(monthIso, -1));
              }}
            >
              <Icon name="chevron-right" size={16} />
              <span className="desktop-only-inline">הקודם</span>
            </button>
            <button
              type="button"
              id="todayMonthBtn"
              className="ghost compact-btn"
              onClick={() => {
                setSelectedDayIso(todayIso);
                onChangeMonth(currentMonthIso(todayIso));
              }}
            >
              היום
            </button>
            <span className="perf-month-title">{fmtMonthYearHebrew(monthIso)}</span>
            <button
              type="button"
              id="nextMonthBtn"
              className="ghost compact-btn"
              aria-label="חודש הבא"
              onClick={() => {
                setSelectedDayIso(null);
                onChangeMonth(shiftMonthIso(monthIso, 1));
              }}
            >
              <span className="desktop-only-inline">הבא</span>
              <Icon name="chevron-left" size={16} />
            </button>
          </div>
        ) : viewMode === "week" ? (
          <div className="perf-month-nav perf-week-nav" role="group" aria-label="ניווט בין שבועות">
            <button
              type="button"
              id="prevWeekBtn"
              className="ghost compact-btn"
              aria-label="שבוע קודם"
              onClick={() => {
                const prevWeek = shiftDaysIso(effectiveWeekStartIso, -7);
                setSelectedDayIso(null);
                setWeekStartIso(prevWeek);
              }}
            >
              <Icon name="chevron-right" size={16} />
              <span className="desktop-only-inline">הקודם</span>
            </button>
            <button
              type="button"
              id="todayWeekBtn"
              className="ghost compact-btn"
              onClick={() => {
                setSelectedDayIso(todayIso);
                setWeekStartIso(startOfWeekSundayIso(todayIso));
              }}
            >
              היום
            </button>
            <span className="perf-month-title perf-week-title tabular-nums">
              {fmtWeekRangeHebrew(effectiveWeekStartIso)}
            </span>
            <button
              type="button"
              id="nextWeekBtn"
              className="ghost compact-btn"
              aria-label="שבוע הבא"
              onClick={() => {
                const nextWeek = shiftDaysIso(effectiveWeekStartIso, 7);
                setSelectedDayIso(null);
                setWeekStartIso(nextWeek);
              }}
            >
              <span className="desktop-only-inline">הבא</span>
              <Icon name="chevron-left" size={16} />
            </button>
          </div>
        ) : (
          <div className="status-chips-row" role="group" aria-label="טווח תאריכים ברשימה">
            <button
              type="button"
              className={listWindow === "week" ? "filter-chip active" : "filter-chip"}
              aria-pressed={listWindow === "week"}
              onClick={() => setListWindow("week")}
            >
              השבוע
            </button>
            <button
              type="button"
              className={listWindow === "month" ? "filter-chip active" : "filter-chip"}
              aria-pressed={listWindow === "month"}
              onClick={() => setListWindow("month")}
            >
              החודש
            </button>
            <button
              type="button"
              className={listWindow === "all" ? "filter-chip active" : "filter-chip"}
              aria-pressed={listWindow === "all"}
              onClick={() => setListWindow("all")}
            >
              הכל
            </button>
          </div>
        )}

        <div className="search-wrap perf-search-wrap">
          <label htmlFor="perfSearchInput" className="visually-hidden">
            חיפוש הופעות ושיעורים לפי תלמיד, לקוח, מופע או מיקום
          </label>
          <span className="search-icon" aria-hidden="true">
            <Icon name="search" size={15} />
          </span>
          <input
            ref={resolvedSearchRef}
            id="perfSearchInput"
            type="search"
            placeholder="חיפוש לפי תלמיד/ה, לקוח, מופע או מיקום…"
            autoComplete="off"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchQuery.length > 0 && (
            <button
              type="button"
              className="input-clear-btn search-clear-btn"
              aria-label="נקה חיפוש בלוח"
              onClick={() => {
                setSearchQuery("");
                resolvedSearchRef.current?.focus();
              }}
            >
              <Icon name="x" size={13} />
            </button>
          )}
        </div>

        <div className="perf-filter-group">
          <div className="status-chips-row" role="group" aria-label="סינון לפי סוג אירוע">
            <button
              type="button"
              className={kindFilter === "all" ? "filter-chip active" : "filter-chip"}
              aria-pressed={kindFilter === "all"}
              onClick={() => setKindFilter("all")}
            >
              הכל
            </button>
            <button
              type="button"
              className={kindFilter === "performance" ? "filter-chip active" : "filter-chip"}
              aria-pressed={kindFilter === "performance"}
              onClick={() => setKindFilter(kindFilter === "performance" ? "all" : "performance")}
            >
              הופעות
            </button>
            <button
              type="button"
              className={kindFilter === "lesson" ? "filter-chip active" : "filter-chip"}
              aria-pressed={kindFilter === "lesson"}
              onClick={() => setKindFilter(kindFilter === "lesson" ? "all" : "lesson")}
            >
              שיעורי פיתוח קול
            </button>
          </div>

          <button
            id="perfUnpaidToggle"
            type="button"
            className={unpaidOnly ? "filter-chip active filter-chip-warn" : "filter-chip filter-chip-warn"}
            aria-pressed={unpaidOnly}
            onClick={() => setUnpaidOnly((v) => !v)}
          >
            טרם שולם
          </button>

          <label className="compact-select-wrap" htmlFor="perfStatusFilter">
            <span className="visually-hidden">סינון לפי סטטוס אירוע</span>
            <select
              id="perfStatusFilter"
              aria-label="סינון לפי סטטוס אירוע"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as PerfStatusFilter)}
            >
              <option value="all">כל הסטטוסים</option>
              {PERFORMANCE_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {PERFORMANCE_STATUS_META[st].label}
                </option>
              ))}
            </select>
          </label>

          {hasActiveFilters && (
            <button
              type="button"
              className="ghost compact-btn"
              onClick={resetAllFilters}
            >
              נקה
            </button>
          )}
        </div>
      </div>

      {viewMode === "calendar" ? (
        <>
          {/* Desktop Monthly Grid (> 840px) */}
          <div className="perf-calendar-desktop">
            <div className="perf-cal-weekdays" aria-hidden="true">
              {HEBREW_WEEKDAYS_SHORT.map((dayName) => (
                <div key={dayName} className="perf-cal-weekday">
                  {dayName}
                </div>
              ))}
            </div>
            <div
              ref={gridRef}
              className="perf-cal-grid"
              role="grid"
              aria-label={`לוח הופעות ושיעורים לחודש ${fmtMonthYearHebrew(monthIso)}`}
              onKeyDown={handleGridKeyDown}
            >
              {cells.map((cell, idx) => {
                const dayPerfs = byDate.get(cell.iso) ?? [];
                const isToday = cell.iso === todayIso;
                const isExpanded = expandedDayIso === cell.iso;
                const shown = dayPerfs.slice(0, 3);
                const overflow = dayPerfs.length - shown.length;
                return (
                  <div
                    key={cell.iso}
                    role="gridcell"
                    data-date={cell.iso}
                    className={`perf-cal-cell-wrap${cell.inMonth ? "" : " is-outside"}${
                      isToday ? " is-today" : ""
                    }${isExpanded ? " is-expanded" : ""}`}
                  >
                    <div className="perf-cal-cell-head">
                      <button
                        type="button"
                        className="perf-cal-cell"
                        tabIndex={isToday || (idx === 0 && !monthIso.startsWith(todayIso.slice(0, 7))) ? 0 : -1}
                        aria-label={`קבע אירוע לתאריך ${fmtDateFull(cell.iso)}`}
                        onClick={() => onCreatePerformance(cell.iso)}
                      >
                        <span className={isToday ? "perf-day-num is-today" : "perf-day-num"}>
                          {cell.dayOfMonth}
                        </span>
                        <span className="perf-cell-add" aria-hidden="true">
                          <Icon name="plus" size={12} />
                        </span>
                      </button>
                    </div>

                    <div className="perf-cal-events">
                      {shown.map((p) => {
                        const meta =
                          PERFORMANCE_STATUS_META[getEffectivePerformanceStatus(p, refNow, todayIso)];
                        const isLesson = p.event_kind === "lesson";
                        const isPaid = p.payment_status === "paid";
                        const show = performanceTitle(p, products);
                        return (
                          <button
                            key={p.id}
                            type="button"
                            className={`perf-event-chip ${meta.toneClass}${isLesson ? " is-lesson" : ""}`}
                            title={`${p.event_time ? `${p.event_time} · ` : ""}${show} – ${p.customer_name}${
                              isPaid ? " (שולם)" : ""
                            }`}
                            onClick={() => onEditPerformance(p)}
                          >
                            {p.event_time && (
                              <span className="perf-ev-time tabular-nums">{p.event_time}</span>
                            )}
                            <span className="perf-ev-label">
                              {p.series_id ? "↻ " : ""}
                              {p.customer_name || show}
                            </span>
                            {isPaid && (
                              <span
                                className="perf-ev-paid-mark"
                                aria-label="שולם"
                                title="שולם"
                              >
                                ✓
                              </span>
                            )}
                          </button>
                        );
                      })}
                      {overflow > 0 && (
                        <button
                          type="button"
                          className={
                            isExpanded
                              ? "perf-event-more is-expanded tabular-nums"
                              : "perf-event-more tabular-nums"
                          }
                          aria-expanded={isExpanded}
                          onClick={() => handleOpenExpandedDay(cell.iso)}
                        >
                          +{overflow} נוספים
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {expandedDayIso && (
              <div
                ref={dayPanelRef}
                className="perf-day-panel"
                role="region"
                aria-label={`כל האירועים ב-${fmtDateFull(expandedDayIso)}`}
              >
                <div className="perf-day-panel-head">
                  <div className="perf-day-panel-title">
                    <Icon name="calendar-days" size={16} />
                    <strong>
                      אירועים ב-{fmtDateWithWeekday(expandedDayIso)} ({expandedDayEvents.length})
                    </strong>
                  </div>
                  <div className="perf-day-panel-actions">
                    <button
                      type="button"
                      className="ghost compact-btn"
                      onClick={() => onCreatePerformance(expandedDayIso)}
                    >
                      <Icon name="plus" size={14} />
                      <span>קבע אירוע ליום זה</span>
                    </button>
                    <button
                      type="button"
                      className="icon-close"
                      aria-label="סגור פירוט יום"
                      onClick={() => setExpandedDayIso(null)}
                    >
                      <Icon name="x" size={16} />
                    </button>
                  </div>
                </div>
                {expandedDayEvents.length === 0 ? (
                  <p className="muted-note">אין אירועים תואמים לסינון ביום זה.</p>
                ) : (
                  <div className="perf-list-cards">
                    {expandedDayEvents.map(renderPerformanceCard)}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Mobile Compact Dot Calendar + Cards Underneath (<= 840px) */}
          <div className="perf-calendar-mobile">
            <div className="perf-mobile-cal-card">
              <div className="perf-mobile-weekdays" aria-hidden="true">
                {HEBREW_WEEKDAYS_SHORT.map((d) => (
                  <span key={d}>{d}</span>
                ))}
              </div>
              <div className="perf-mobile-days-grid">
                {cells.map((cell) => {
                  const dayPerfs = byDate.get(cell.iso) ?? [];
                  const isToday = cell.iso === todayIso;
                  const isSelected = selectedDayIso === cell.iso;
                  return (
                    <button
                      key={cell.iso}
                      type="button"
                      aria-pressed={isSelected}
                      className={`perf-mobile-day${cell.inMonth ? "" : " is-outside"}${
                        isToday ? " is-today" : ""
                      }${isSelected ? " is-selected" : ""}`}
                      aria-label={`${fmtDateFull(cell.iso)}${
                        dayPerfs.length > 0 ? ` (${dayPerfs.length} אירועים)` : ""
                      }`}
                      onClick={() =>
                        setSelectedDayIso((prev) => (prev === cell.iso ? null : cell.iso))
                      }
                    >
                      <span className="tabular-nums">{cell.dayOfMonth}</span>
                      {dayPerfs.length > 0 && (
                        <span className="perf-mobile-dots" aria-hidden="true">
                          {dayPerfs.slice(0, 3).map((p) => (
                            <span
                              key={p.id}
                              className={`perf-mobile-dot ${
                                PERFORMANCE_STATUS_META[getEffectivePerformanceStatus(p, refNow, todayIso)]
                                  .toneClass
                              }${p.event_kind === "lesson" ? " is-lesson" : ""}`}
                            />
                          ))}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="perf-mobile-agenda">
              <div className="perf-mobile-agenda-head">
                <strong>
                  {selectedDayIso && selectedDayIso.startsWith(monthIso)
                    ? `אירועים ב-${fmtDateFull(selectedDayIso)}`
                    : `אירועים ב-${fmtMonthYearHebrew(monthIso)} (${mobileShownPerformances.length})`}
                </strong>
                {selectedDayIso && (
                  <button
                    type="button"
                    className="link-inline"
                    onClick={() => setSelectedDayIso(null)}
                  >
                    כל החודש
                  </button>
                )}
              </div>

              {mobileShownPerformances.length === 0 ? (
                <div className="empty-state-card">
                  <div className="empty-title">
                    {selectedDayIso ? "אין הופעות או שיעורים בתאריך זה" : "אין הופעות או שיעורים בחודש זה"}
                  </div>
                  <p className="empty-sub">אפשר לקבוע הופעה או שיעור ישירות ללוח ולשייך ללקוח או תלמיד.</p>
                </div>
              ) : (
                <div className="perf-list-cards">
                  {mobileShownPerformances.map(renderPerformanceCard)}
                </div>
              )}
            </div>
          </div>
        </>
      ) : viewMode === "week" ? (
        <WeeklyCalendarView
          days={weekDays}
          eventsByDate={weekByDate}
          products={products}
          todayIso={todayIso}
          nowDate={refNow}
          selectedDayIso={selectedDayIso}
          hasActiveFilters={hasActiveFilters}
          totalUnfilteredWeekCount={
            statusFilter === "canceled" ? weekPerformancesAll.length : weekStats.count
          }
          onResetFilters={resetAllFilters}
          onSelectDayIso={(dayIso) => setSelectedDayIso(dayIso)}
          onCreateEvent={(dateIso, timeHHMM) => onCreatePerformance(dateIso, timeHHMM)}
          onEditPerformance={onEditPerformance}
        />
      ) : performances.length === 0 ? (
        <div className="empty-state-card">
          <div className="empty-icon">
            <Icon name="music" size={28} />
          </div>
          <div className="empty-title">עדיין לא נקבעו הופעות או שיעורים</div>
          <p className="empty-sub">
            הוסיפי הופעה או שיעור פיתוח קול (חד-פעמי או שבועי קבוע) — והם יופיעו בלוח, בכרטיס איש הקשר ובאקסל ההכנסות.
          </p>
          <div className="empty-actions">
            <button type="button" className="primary" onClick={() => onCreatePerformance()}>
              <Icon name="plus" size={16} />
              <span>הופעה / שיעור חדש</span>
            </button>
          </div>
        </div>
      ) : upcomingList.length === 0 && pastOrCanceledList.length === 0 ? (
        <div className="no-results-box">
          <div className="empty-title">אין אירועים התואמים לסינון הנבחר</div>
          <div className="empty-actions">
            <button type="button" className="ghost" onClick={resetAllFilters}>
              הצג את כל האירועים
            </button>
          </div>
        </div>
      ) : (
        <div className="perf-list-sections">
          {upcomingList.length > 0 && (
            <div className="perf-list-group">
              <h3>קרובים ({upcomingList.length})</h3>
              <div className="perf-list-cards">
                {upcomingList.slice(0, upcomingVisibleLimit).map(renderPerformanceCard)}
              </div>
              {upcomingList.length > upcomingVisibleLimit && (
                <div className="perf-list-more">
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => setUpcomingVisibleLimit((n) => n + LIST_PAGE_SIZE)}
                  >
                    הצג עוד {Math.min(LIST_PAGE_SIZE, upcomingList.length - upcomingVisibleLimit)} (נותרו{" "}
                    {upcomingList.length - upcomingVisibleLimit})
                  </button>
                </div>
              )}
            </div>
          )}
          {pastOrCanceledList.length > 0 && (
            <div className="perf-list-group">
              <h3>התקיימו / בוטלו ({pastOrCanceledList.length})</h3>
              <div className="perf-list-cards">
                {pastOrCanceledList.slice(0, pastVisibleLimit).map(renderPerformanceCard)}
              </div>
              {pastOrCanceledList.length > pastVisibleLimit && (
                <div className="perf-list-more">
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => setPastVisibleLimit((n) => n + LIST_PAGE_SIZE)}
                  >
                    הצג עוד {Math.min(LIST_PAGE_SIZE, pastOrCanceledList.length - pastVisibleLimit)} (נותרו{" "}
                    {pastOrCanceledList.length - pastVisibleLimit})
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
