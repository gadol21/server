import type { Performance } from "../../shared/types.js";
import { fmtCurrencyIls, fmtDayMonth } from "../dateUtils.js";
import { performanceTitle } from "../performanceLabels.js";
import { Icon } from "./Icon.js";

export interface UpcomingPerformancesStripProps {
  performances: readonly Performance[];
  products: Record<string, { title: string }>;
  todayIso: string;
  onEditPerformance: (perf: Performance) => void;
  onOpenCalendar: () => void;
}

export function UpcomingPerformancesStrip({
  performances,
  products,
  todayIso,
  onEditPerformance,
  onOpenCalendar,
}: UpcomingPerformancesStripProps) {
  if (performances.length === 0) return null;

  const visible = performances.slice(0, 3);
  const extraCount = performances.length - visible.length;

  return (
    <section
      className="upcoming-perf-strip"
      aria-label="הופעות קרובות ב-14 הימים הקרובים"
    >
      <div className="upcoming-perf-head">
        <div className="upcoming-perf-title">
          <Icon name="music" size={16} />
          <span>הופעות קרובות ({performances.length})</span>
        </div>
        <button type="button" className="link-inline" onClick={onOpenCalendar}>
          <Icon name="calendar-days" size={14} />
          <span>ללוח ההופעות</span>
        </button>
      </div>

      <div className="upcoming-perf-grid">
        {visible.map((p) => {
          const isToday = p.event_date === todayIso;
          const dateLabel = isToday ? "היום" : fmtDayMonth(p.event_date);
          const showName = performanceTitle(p, products);
          return (
            <button
              key={p.id}
              type="button"
              className={isToday ? "upcoming-perf-card is-today" : "upcoming-perf-card"}
              onClick={() => onEditPerformance(p)}
            >
              <div className="upcoming-perf-when tabular-nums">
                <span className={isToday ? "upcoming-date-badge is-today" : "upcoming-date-badge"}>
                  {dateLabel}
                </span>
                {p.event_time && <span className="upcoming-time">{p.event_time}</span>}
                {p.price_ils !== null && (
                  <span className="upcoming-price">{fmtCurrencyIls(p.price_ils)}</span>
                )}
              </div>
              <div className="upcoming-perf-who">
                <strong>{showName}</strong>
                <span> · {p.customer_name}</span>
              </div>
              {p.location && (
                <div className="upcoming-perf-loc">
                  <Icon name="map-pin" size={12} />
                  <span>{p.location}</span>
                </div>
              )}
            </button>
          );
        })}
        {extraCount > 0 && (
          <button type="button" className="upcoming-more-card" onClick={onOpenCalendar}>
            <span className="tabular-nums">+{extraCount} הופעות נוספות</span>
            <span className="upcoming-more-sub">צפה בלוח החודשי</span>
          </button>
        )}
      </div>
    </section>
  );
}
