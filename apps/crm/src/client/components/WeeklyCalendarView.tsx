import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import type { AppConfigProductSummary, Performance } from "../../shared/types.js";
import {
  fmtDateFull,
  formatMinutesToHHMM,
  type WeekDayInfo,
} from "../dateUtils.js";
import {
  getEffectivePerformanceStatus,
  PERFORMANCE_STATUS_META,
  performanceTitle,
} from "../performanceLabels.js";
import {
  computeInitialScrollHour,
  DAY_COLUMN_HEIGHT_PX,
  HOUR_ROW_HEIGHT_PX,
  HOURS_IN_DAY,
  layoutDayEvents,
  type DayWeekLayout,
  type PlacedWeekEvent,
} from "../weekCalendarUtils.js";
import { Icon } from "./Icon.js";

export interface WeeklyCalendarViewProps {
  days: readonly WeekDayInfo[];
  eventsByDate: ReadonlyMap<string, readonly Performance[]>;
  products: Record<string, AppConfigProductSummary>;
  todayIso: string;
  nowDate?: Date;
  selectedDayIso: string | null;
  hasActiveFilters?: boolean;
  totalUnfilteredWeekCount?: number;
  onResetFilters?: () => void;
  onSelectDayIso: (dayIso: string) => void;
  onCreateEvent: (dateIso: string, timeHHMM?: string) => void;
  onEditPerformance: (performance: Performance) => void;
}

const HOURS_ARRAY: readonly number[] = Array.from({ length: HOURS_IN_DAY }, (_, i) => i);

function getCurrentLocalMinutes(): number {
  const now = new Date();
  return now.getHours() * 60 + now.getMinutes();
}

export function WeeklyCalendarView({
  days,
  eventsByDate,
  products,
  todayIso,
  nowDate,
  selectedDayIso,
  hasActiveFilters = false,
  totalUnfilteredWeekCount = 0,
  onResetFilters,
  onSelectDayIso,
  onCreateEvent,
  onEditPerformance,
}: WeeklyCalendarViewProps) {
  const refNow = nowDate ?? new Date();
  const desktopScrollRef = useRef<HTMLDivElement>(null);
  const mobileScrollRef = useRef<HTMLDivElement>(null);
  const [nowMinutes, setNowMinutes] = useState<number>(() => getCurrentLocalMinutes());

  // Keep the current-time indicator line accurate every minute
  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMinutes(getCurrentLocalMinutes());
    }, 60_000);
    return () => window.clearInterval(id);
  }, []);

  const layoutsByDate = useMemo(() => {
    const map = new Map<string, DayWeekLayout>();
    for (const day of days) {
      map.set(day.iso, layoutDayEvents(eventsByDate.get(day.iso) ?? []));
    }
    return map;
  }, [days, eventsByDate]);

  const weekFilteredEvents = useMemo(() => {
    const all: Performance[] = [];
    for (const day of days) {
      const list = eventsByDate.get(day.iso);
      if (list) all.push(...list);
    }
    return all;
  }, [days, eventsByDate]);

  const hasAnyUntimed = useMemo(
    () => days.some((day) => (layoutsByDate.get(day.iso)?.untimed.length ?? 0) > 0),
    [days, layoutsByDate],
  );

  const weekStartKey = days[0]?.iso ?? "";
  const initialScrollHour = useMemo(
    () => computeInitialScrollHour(weekFilteredEvents),
    // Recalculate scroll target when switching weeks (avoid jumping while filtering inside the same week)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [weekStartKey],
  );

  useEffect(() => {
    const targetTop = Math.max(0, initialScrollHour * HOUR_ROW_HEIGHT_PX - 12);
    if (desktopScrollRef.current) {
      desktopScrollRef.current.scrollTop = targetTop;
    }
    if (mobileScrollRef.current) {
      mobileScrollRef.current.scrollTop = targetTop;
    }
  }, [weekStartKey, initialScrollHour]);

  const activeMobileDay = useMemo(() => {
    if (selectedDayIso) {
      const match = days.find((d) => d.iso === selectedDayIso);
      if (match) return match;
    }
    const todayMatch = days.find((d) => d.iso === todayIso);
    if (todayMatch) return todayMatch;
    return days[0] ?? null;
  }, [days, selectedDayIso, todayIso]);

  const handleHourSlotClick = (
    dateIso: string,
    hour: number,
    e: MouseEvent<HTMLButtonElement>,
  ) => {
    const rect = e.currentTarget.getBoundingClientRect();
    let minutes = hour * 60;
    if (rect.height > 0 && e.clientY > 0) {
      const relY = e.clientY - rect.top;
      if (relY >= rect.height / 2) {
        minutes += 30;
      }
    }
    onCreateEvent(dateIso, formatMinutesToHHMM(minutes));
  };

  const renderUntimedChip = (p: Performance) => {
    const meta = PERFORMANCE_STATUS_META[getEffectivePerformanceStatus(p, refNow, todayIso)];
    const isLesson = p.event_kind === "lesson";
    const isPaid = p.payment_status === "paid";
    const show = performanceTitle(p, products);
    return (
      <button
        key={p.id}
        type="button"
        data-performance-id={p.id}
        className={`perf-event-chip perf-week-allday-chip ${meta.toneClass}${
          isLesson ? " is-lesson" : ""
        }`}
        title={`ללא שעה · ${show} – ${p.customer_name}${isPaid ? " (שולם)" : ""}`}
        onClick={() => onEditPerformance(p)}
      >
        <span className="perf-ev-label">
          {p.series_id ? "↻ " : ""}
          {p.customer_name || show}
        </span>
        {isPaid && (
          <span className="perf-ev-paid-mark" aria-label="שולם" title="שולם">
            ✓
          </span>
        )}
      </button>
    );
  };

  const renderTimedEventBlock = (ev: PlacedWeekEvent, day: WeekDayInfo) => {
    const p = ev.performance;
    const meta = PERFORMANCE_STATUS_META[getEffectivePerformanceStatus(p, refNow, todayIso)];
    const isLesson = p.event_kind === "lesson";
    const isPaid = p.payment_status === "paid";
    const show = performanceTitle(p, products);
    const visualSpanMin = ev.visualEndMinutes - ev.startMinutes;
    const topPx = (ev.startMinutes / 60) * HOUR_ROW_HEIGHT_PX;
    const heightPx = Math.max(22, (visualSpanMin / 60) * HOUR_ROW_HEIGHT_PX - 2);
    const widthPct = 100 / ev.totalColumns;
    const startPct = (ev.column / ev.totalColumns) * 100;

    const isCompact = visualSpanMin < 38;
    const isTall = visualSpanMin >= 65;
    const primaryLabel = `${p.series_id ? "↻ " : ""}${p.customer_name || show}`;
    const secondaryParts = [
      p.customer_name && show && show !== p.customer_name ? show : "",
      p.location.trim(),
    ].filter(Boolean);
    const fullAriaLabel = `${day.weekdayLong}, ${fmtDateFull(day.iso)}, ${ev.timeRangeLabel} (${ev.durationLabel}) – ${show} – ${p.customer_name}${
      p.location ? ` · ${p.location}` : ""
    }${isPaid ? " (שולם)" : ""}`;

    return (
      <button
        key={p.id}
        type="button"
        data-performance-id={p.id}
        data-start-time={p.event_time ?? ""}
        data-duration={ev.durationMinutes}
        className={`perf-week-event ${meta.toneClass}${isLesson ? " is-lesson" : ""}${
          isCompact ? " is-compact" : ""
        }${ev.totalColumns > 1 ? " is-overlapping" : ""}`}
        style={{
          top: `${topPx}px`,
          height: `${heightPx}px`,
          insetInlineStart: `calc(${startPct}% + 2px)`,
          inlineSize: `calc(${widthPct}% - 4px)`,
        }}
        title={fullAriaLabel}
        aria-label={fullAriaLabel}
        onClick={(e) => {
          e.stopPropagation();
          onEditPerformance(p);
        }}
      >
        {isCompact ? (
          <div className="perf-week-ev-compact-row">
            <span className="perf-week-ev-title">{primaryLabel}</span>
            <span className="perf-week-ev-time tabular-nums" dir="ltr">
              {ev.timeRangeLabel}
            </span>
            {isPaid && (
              <span className="perf-ev-paid-mark" aria-hidden="true">
                ✓
              </span>
            )}
          </div>
        ) : (
          <>
            <div className="perf-week-ev-meta">
              <span className="perf-week-ev-time tabular-nums" dir="ltr">
                {ev.timeRangeLabel}
              </span>
              <span className="perf-week-ev-dur tabular-nums">{ev.durationLabel}</span>
              {isPaid && (
                <span className="perf-ev-paid-mark" aria-hidden="true">
                  ✓
                </span>
              )}
            </div>
            <div className="perf-week-ev-title">{primaryLabel}</div>
            {isTall && secondaryParts.length > 0 && (
              <div className="perf-week-ev-sub">{secondaryParts.join(" · ")}</div>
            )}
          </>
        )}
      </button>
    );
  };

  const renderDayColumn = (day: WeekDayInfo, layout: DayWeekLayout) => {
    const isToday = day.iso === todayIso;
    const nowTopPx = (nowMinutes / 60) * HOUR_ROW_HEIGHT_PX;
    return (
      <div
        key={day.iso}
        data-date={day.iso}
        className={`perf-week-day-col${isToday ? " is-today" : ""}`}
        style={{ blockSize: `${DAY_COLUMN_HEIGHT_PX}px` }}
      >
        {HOURS_ARRAY.map((hour) => {
          const hhStr = `${String(hour).padStart(2, "0")}:00`;
          return (
            <button
              key={hour}
              type="button"
              tabIndex={-1}
              data-date={day.iso}
              data-hour={hour}
              className="perf-week-hour-slot"
              style={{ blockSize: `${HOUR_ROW_HEIGHT_PX}px` }}
              aria-label={`קבע אירוע ליום ${day.weekdayLong} ${fmtDateFull(day.iso)} בשעה ${hhStr}`}
              onClick={(e) => handleHourSlotClick(day.iso, hour, e)}
            >
              <span className="perf-week-slot-hint tabular-nums" dir="ltr" aria-hidden="true">
                + {hhStr}
              </span>
            </button>
          );
        })}

        {isToday && (
          <div
            className="perf-week-now-line"
            style={{ top: `${nowTopPx}px` }}
            aria-hidden="true"
          >
            <span className="perf-week-now-dot" />
          </div>
        )}

        <div className="perf-week-events-layer">
          {layout.timed.map((ev) => renderTimedEventBlock(ev, day))}
        </div>
      </div>
    );
  };

  const showFilteredEmptyNotice =
    hasActiveFilters && weekFilteredEvents.length === 0 && totalUnfilteredWeekCount > 0;

  return (
    <div className="perf-week-root">
      {showFilteredEmptyNotice && (
        <div className="perf-week-filter-notice" role="status">
          <span>אין אירועים תואמים לסינון בשבוע זה ({totalUnfilteredWeekCount} מוסתרים).</span>
          {onResetFilters && (
            <button type="button" className="link-inline" onClick={onResetFilters}>
              נקה סינון
            </button>
          )}
        </div>
      )}

      {/* Desktop 7-Day Hourly Google Calendar View (> 840px) */}
      <div className="perf-week-desktop">
        <div
          ref={desktopScrollRef}
          className="perf-week-scroll"
          role="region"
          aria-label="לוח שבועי לפי שעות"
        >
          <div className="perf-week-sticky-top">
            <div className="perf-week-header-grid">
              <div className="perf-week-gutter-head" aria-hidden="true">
                <span>שעה</span>
              </div>
              {days.map((day) => {
                const isToday = day.iso === todayIso;
                const dayLabel =
                  day.dayOfMonth === 1 ? `${day.dayOfMonth}/${day.monthNumber}` : String(day.dayOfMonth);
                return (
                  <div
                    key={day.iso}
                    data-week-header-date={day.iso}
                    className={`perf-week-day-head${isToday ? " is-today" : ""}`}
                  >
                    <div className="perf-week-day-head-main">
                      <span className="perf-week-weekday">{day.weekdayShort}</span>
                      <span
                        className={
                          isToday
                            ? "perf-day-num perf-week-day-num is-today"
                            : "perf-day-num perf-week-day-num"
                        }
                      >
                        {dayLabel}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="perf-week-day-add"
                      aria-label={`קבע אירוע ליום ${day.weekdayLong} ${fmtDateFull(day.iso)}`}
                      title={`קבע אירוע ל-${fmtDateFull(day.iso)}`}
                      onClick={() => onCreateEvent(day.iso)}
                    >
                      <Icon name="plus" size={13} />
                    </button>
                  </div>
                );
              })}
            </div>

            {hasAnyUntimed && (
              <div className="perf-week-allday-grid" role="region" aria-label="אירועים ללא שעה מוגדרת">
                <div className="perf-week-allday-label">ללא שעה</div>
                {days.map((day) => {
                  const untimed = layoutsByDate.get(day.iso)?.untimed ?? [];
                  return (
                    <div
                      key={day.iso}
                      className={`perf-week-allday-cell${day.iso === todayIso ? " is-today" : ""}`}
                    >
                      {untimed.map(renderUntimedChip)}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div
            className="perf-week-body-grid"
            style={{ blockSize: `${DAY_COLUMN_HEIGHT_PX}px` }}
          >
            <div className="perf-week-time-gutter" aria-hidden="true">
              {HOURS_ARRAY.map((hour) => (
                <div
                  key={hour}
                  className="perf-week-time-label tabular-nums"
                  style={{ blockSize: `${HOUR_ROW_HEIGHT_PX}px` }}
                >
                  <span dir="ltr">{`${String(hour).padStart(2, "0")}:00`}</span>
                </div>
              ))}
            </div>

            {days.map((day) =>
              renderDayColumn(day, layoutsByDate.get(day.iso) ?? { untimed: [], timed: [] }),
            )}
          </div>
        </div>
      </div>

      {/* Mobile 7-Day Selector Strip + Single-Day 24-Hour Time Grid (<= 840px) */}
      {activeMobileDay && (
        <div className="perf-week-mobile">
          <div className="perf-week-mobile-strip" role="tablist" aria-label="בחירת יום בשבוע">
            {days.map((day) => {
              const dayEvents = eventsByDate.get(day.iso) ?? [];
              const isToday = day.iso === todayIso;
              const isSelected = day.iso === activeMobileDay.iso;
              return (
                <button
                  key={day.iso}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  className={`perf-week-mobile-daybtn${isToday ? " is-today" : ""}${
                    isSelected ? " is-selected" : ""
                  }`}
                  aria-label={`${day.weekdayLong} ${fmtDateFull(day.iso)}${
                    dayEvents.length === 1
                      ? " (אירוע 1)"
                      : dayEvents.length > 1
                        ? ` (${dayEvents.length} אירועים)`
                        : ""
                  }`}
                  onClick={() => onSelectDayIso(day.iso)}
                >
                  <span className="perf-week-mobile-wd">{day.weekdayShort}</span>
                  <span className="perf-week-mobile-dn tabular-nums">{day.dayOfMonth}</span>
                  {dayEvents.length > 0 && (
                    <span className="perf-mobile-dots" aria-hidden="true">
                      {dayEvents.slice(0, 3).map((p) => (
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

          <div className="perf-week-mobile-card">
            <div className="perf-week-mobile-daybar">
              <div className="perf-week-mobile-daytitle">
                <strong>
                  {activeMobileDay.weekdayLong}, {fmtDateFull(activeMobileDay.iso)}
                </strong>
                <span className="muted-inline tabular-nums">
                  ({(eventsByDate.get(activeMobileDay.iso) ?? []).length})
                </span>
              </div>
              <button
                type="button"
                className="ghost compact-btn"
                onClick={() => onCreateEvent(activeMobileDay.iso)}
              >
                <Icon name="plus" size={14} />
                <span>קבע</span>
              </button>
            </div>

            {(() => {
              const mobileLayout = layoutsByDate.get(activeMobileDay.iso) ?? {
                untimed: [],
                timed: [],
              };
              return (
                <div
                  ref={mobileScrollRef}
                  className="perf-week-scroll perf-week-mobile-scroll"
                  role="region"
                  aria-label={`לוח שעות ליום ${activeMobileDay.weekdayLong} ${fmtDateFull(activeMobileDay.iso)}`}
                >
                  {mobileLayout.untimed.length > 0 && (
                    <div className="perf-week-sticky-top">
                      <div className="perf-week-allday-grid is-mobile-single">
                        <div className="perf-week-allday-label">ללא שעה</div>
                        <div className="perf-week-allday-cell">
                          {mobileLayout.untimed.map(renderUntimedChip)}
                        </div>
                      </div>
                    </div>
                  )}

                  <div
                    className="perf-week-body-grid is-mobile-single"
                    style={{ blockSize: `${DAY_COLUMN_HEIGHT_PX}px` }}
                  >
                    <div className="perf-week-time-gutter" aria-hidden="true">
                      {HOURS_ARRAY.map((hour) => (
                        <div
                          key={hour}
                          className="perf-week-time-label tabular-nums"
                          style={{ blockSize: `${HOUR_ROW_HEIGHT_PX}px` }}
                        >
                          <span dir="ltr">{`${String(hour).padStart(2, "0")}:00`}</span>
                        </div>
                      ))}
                    </div>
                    {renderDayColumn(activeMobileDay, mobileLayout)}
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
}
