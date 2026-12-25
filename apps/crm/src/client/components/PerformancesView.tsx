import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  PERFORMANCE_STATUSES,
  type AppConfigProductSummary,
  type Performance,
  type PerformanceStatus,
} from "../../shared/types.js";
import {
  buildMonthCalendarCells,
  currentMonthIso,
  fmtCurrencyIls,
  fmtDateFull,
  fmtDateWithWeekday,
  fmtMonthYearHebrew,
  HEBREW_WEEKDAYS_SHORT,
  shiftMonthIso,
} from "../dateUtils.js";
import {
  PAYMENT_STATUS_META,
  PERFORMANCE_STATUS_META,
  performanceTitle,
} from "../performanceLabels.js";
import type { PerformanceViewMode } from "../urlState.js";
import { Icon } from "./Icon.js";

export interface PerformancesViewProps {
  performances: readonly Performance[];
  products: Record<string, AppConfigProductSummary>;
  todayIso: string;
  monthIso: string;
  viewMode: PerformanceViewMode;
  selectedDayIso?: string | null;
  onSelectDayIso?: (dayIso: string | null) => void;
  loading?: boolean;
  loadError?: string | null;
  onRetryLoad?: () => void;
  onChangeMonth: (monthIso: string) => void;
  onChangeViewMode: (mode: PerformanceViewMode) => void;
  onCreatePerformance: (defaultDate?: string) => void;
  onCreateLesson?: (defaultDate?: string) => void;
  onEditPerformance: (performance: Performance) => void;
  onOpenCustomer: (customerId: number) => void;
}

type PerfStatusFilter = "all" | PerformanceStatus;
type PerfKindFilter = "all" | "performance" | "lesson" | "unpaid";

function comparePerformanceTime(a: Performance, b: Performance): number {
  if (a.event_date !== b.event_date) {
    return a.event_date.localeCompare(b.event_date);
  }
  const ta = a.event_time ?? "99:99";
  const tb = b.event_time ?? "99:99";
  if (ta !== tb) return ta.localeCompare(tb);
  return a.id - b.id;
}

function matchesKindFilter(p: Performance, kindFilter: PerfKindFilter): boolean {
  if (kindFilter === "all") return true;
  if (kindFilter === "lesson") return p.event_kind === "lesson";
  if (kindFilter === "performance") return p.event_kind !== "lesson";
  return p.status !== "canceled" && (p.payment_status ?? "unpaid") === "unpaid";
}

export function PerformancesView({
  performances,
  products,
  todayIso,
  monthIso,
  viewMode,
  selectedDayIso: controlledSelectedDay,
  onSelectDayIso,
  loading = false,
  loadError = null,
  onRetryLoad,
  onChangeMonth,
  onChangeViewMode,
  onCreatePerformance,
  onCreateLesson,
  onEditPerformance,
  onOpenCustomer,
}: PerformancesViewProps) {
  const [statusFilter, setStatusFilter] = useState<PerfStatusFilter>("all");
  const [kindFilter, setKindFilter] = useState<PerfKindFilter>("all");
  const [uncontrolledSelectedDay, setUncontrolledSelectedDay] = useState<string | null>(null);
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
  const gridRef = useRef<HTMLDivElement>(null);

  const cells = useMemo(() => buildMonthCalendarCells(monthIso), [monthIso]);

  const monthPerformancesAll = useMemo(
    () =>
      performances
        .filter((p) => p.event_date.startsWith(monthIso))
        .sort(comparePerformanceTime),
    [monthIso, performances],
  );

  const filteredMonthPerformances = useMemo(() => {
    return monthPerformancesAll.filter(
      (p) =>
        (statusFilter === "all" || p.status === statusFilter) &&
        matchesKindFilter(p, kindFilter),
    );
  }, [kindFilter, monthPerformancesAll, statusFilter]);

  const byDate = useMemo(() => {
    const map = new Map<string, Performance[]>();
    for (const p of filteredMonthPerformances) {
      const list = map.get(p.event_date) ?? [];
      list.push(p);
      map.set(p.event_date, list);
    }
    return map;
  }, [filteredMonthPerformances]);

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

  // List view shows all filtered performances & lessons grouped into Upcoming vs Past/Canceled
  const { upcomingList, pastOrCanceledList } = useMemo(() => {
    const allFiltered = performances
      .filter(
        (p) =>
          (statusFilter === "all" || p.status === statusFilter) &&
          matchesKindFilter(p, kindFilter),
      )
      .sort(comparePerformanceTime);
    const upcoming: Performance[] = [];
    const past: Performance[] = [];
    for (const p of allFiltered) {
      if (p.status === "scheduled" && p.event_date >= todayIso) {
        upcoming.push(p);
      } else {
        past.push(p);
      }
    }
    return {
      upcomingList: upcoming,
      pastOrCanceledList: past.reverse(),
    };
  }, [kindFilter, performances, statusFilter, todayIso]);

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
    const statusMeta = PERFORMANCE_STATUS_META[p.status];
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

  return (
    <section className="perf-workspace" aria-label="לוח הופעות ושיעורים">
      <div className="workspace-head">
        <div className="workspace-greeting">
          <h2 id="perfHeading">לוח הופעות ושיעורים</h2>
          <p className="workspace-sub perf-kpi-line tabular-nums">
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
          </p>
        </div>

        <div className="perf-head-controls">
          {onCreateLesson && (
            <button
              id="newLessonQuickBtn"
              type="button"
              className="ghost compact-btn desktop-only-inline"
              onClick={() => onCreateLesson(selectedDayIso ?? todayIso)}
            >
              <Icon name="plus" size={14} />
              <span>שיעור חדש</span>
            </button>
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

      {/* Month Navigator, Kind Filter & Status Filter Chips */}
      <div className="perf-toolbar">
        {viewMode === "calendar" && (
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
        )}

        <div className="status-chips-row" role="group" aria-label="סינון לפי סוג אירוע ותשלום">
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
          <button
            type="button"
            className={kindFilter === "unpaid" ? "filter-chip active filter-chip-warn" : "filter-chip filter-chip-warn"}
            aria-pressed={kindFilter === "unpaid"}
            onClick={() => setKindFilter(kindFilter === "unpaid" ? "all" : "unpaid")}
          >
            טרם שולם
          </button>
        </div>

        <div className="status-chips-row" role="group" aria-label="סינון לפי סטטוס אירוע">
          <button
            type="button"
            className={statusFilter === "all" ? "filter-chip active" : "filter-chip"}
            aria-pressed={statusFilter === "all"}
            onClick={() => setStatusFilter("all")}
          >
            כל הסטטוסים
          </button>
          {PERFORMANCE_STATUSES.map((st) => (
            <button
              key={st}
              type="button"
              className={statusFilter === st ? "filter-chip active" : "filter-chip"}
              aria-pressed={statusFilter === st}
              onClick={() => setStatusFilter(statusFilter === st ? "all" : st)}
            >
              {PERFORMANCE_STATUS_META[st].label}
            </button>
          ))}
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
                const shown = dayPerfs.slice(0, 3);
                const overflow = dayPerfs.length - shown.length;
                return (
                  <div
                    key={cell.iso}
                    role="gridcell"
                    data-date={cell.iso}
                    className={`perf-cal-cell-wrap${cell.inMonth ? "" : " is-outside"}${
                      isToday ? " is-today" : ""
                    }`}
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
                        const meta = PERFORMANCE_STATUS_META[p.status];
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
                              <span className="perf-ev-paid-dot" aria-label="שולם" title="שולם" />
                            )}
                          </button>
                        );
                      })}
                      {overflow > 0 && (
                        <button
                          type="button"
                          className="perf-event-more tabular-nums"
                          onClick={() => onChangeViewMode("list")}
                        >
                          +{overflow} נוספים
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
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
                              className={`perf-mobile-dot ${PERFORMANCE_STATUS_META[p.status].toneClass}${
                                p.event_kind === "lesson" ? " is-lesson" : ""
                              }`}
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
            <button
              type="button"
              className="ghost"
              onClick={() => {
                setStatusFilter("all");
                setKindFilter("all");
              }}
            >
              הצג את כל האירועים
            </button>
          </div>
        </div>
      ) : (
        <div className="perf-list-sections">
          {upcomingList.length > 0 && (
            <div className="perf-list-group">
              <h3>קרובים ({upcomingList.length})</h3>
              <div className="perf-list-cards">{upcomingList.map(renderPerformanceCard)}</div>
            </div>
          )}
          {pastOrCanceledList.length > 0 && (
            <div className="perf-list-group">
              <h3>התקיימו / בוטלו ({pastOrCanceledList.length})</h3>
              <div className="perf-list-cards">{pastOrCanceledList.map(renderPerformanceCard)}</div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
