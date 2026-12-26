import type { Performance } from "../shared/types.js";
import {
  formatDurationHebrew,
  formatTimeRange,
  parseTimeToMinutes,
} from "./dateUtils.js";

export const HOURS_IN_DAY = 24;
export const MINUTES_IN_DAY = 24 * 60;
/** 1px per minute gives crisp proportional heights (45 min = 45px, 60 min = 60px, 24h = 1440px). */
export const HOUR_ROW_HEIGHT_PX = 60;
export const DAY_COLUMN_HEIGHT_PX = HOURS_IN_DAY * HOUR_ROW_HEIGHT_PX;
/** Minimum visual span so short 15-minute slots remain legible and clickable. */
export const MIN_EVENT_VISUAL_MINUTES = 24;
/** Default scroll-to hour when opening weekly view (08:00), unless an earlier timed event exists. */
export const DEFAULT_WEEK_SCROLL_HOUR = 8;

export interface PlacedWeekEvent {
  performance: Performance;
  startMinutes: number;
  endMinutes: number;
  /** Clamped to [startMinutes + MIN_EVENT_VISUAL_MINUTES, MINUTES_IN_DAY] for grid geometry. */
  visualEndMinutes: number;
  durationMinutes: number;
  /** 0-based lane within its overlap cluster. */
  column: number;
  /** Total concurrent lanes in this overlap cluster (>= 1). */
  totalColumns: number;
  timeRangeLabel: string;
  durationLabel: string;
}

export interface DayWeekLayout {
  untimed: Performance[];
  timed: PlacedWeekEvent[];
}

export function resolveEventDurationMinutes(p: Pick<Performance, "duration_minutes" | "event_kind">): number {
  if (Number.isFinite(p.duration_minutes) && p.duration_minutes > 0) {
    return Math.round(p.duration_minutes);
  }
  return p.event_kind === "lesson" ? 45 : 60;
}

interface TimedItemDraft {
  performance: Performance;
  startMinutes: number;
  endMinutes: number;
  visualEndMinutes: number;
  durationMinutes: number;
  timeRangeLabel: string;
  durationLabel: string;
}

/**
 * Partition a single day's performances into untimed ("all-day") items and
 * proportionally placed timed blocks using Google Calendar's overlap-cluster
 * column-packing layout so simultaneous events appear cleanly side by side.
 */
export function layoutDayEvents(events: readonly Performance[]): DayWeekLayout {
  const untimed: Performance[] = [];
  const drafts: TimedItemDraft[] = [];

  for (const p of events) {
    const startMinutes = parseTimeToMinutes(p.event_time);
    if (startMinutes === null) {
      untimed.push(p);
      continue;
    }
    const durationMinutes = resolveEventDurationMinutes(p);
    const endMinutes = startMinutes + durationMinutes;
    const visualEndMinutes = Math.min(
      MINUTES_IN_DAY,
      Math.max(startMinutes + MIN_EVENT_VISUAL_MINUTES, endMinutes),
    );
    drafts.push({
      performance: p,
      startMinutes,
      endMinutes,
      visualEndMinutes,
      durationMinutes,
      timeRangeLabel: formatTimeRange(p.event_time!, durationMinutes),
      durationLabel: formatDurationHebrew(durationMinutes),
    });
  }

  // Sort by start time ascending, then longer duration first (gives wider anchor columns), then stable id
  drafts.sort((a, b) => {
    if (a.startMinutes !== b.startMinutes) return a.startMinutes - b.startMinutes;
    if (a.visualEndMinutes !== b.visualEndMinutes) return b.visualEndMinutes - a.visualEndMinutes;
    return a.performance.id - b.performance.id;
  });

  const timed: PlacedWeekEvent[] = [];

  // Group into connected overlap clusters
  let cluster: TimedItemDraft[] = [];
  let clusterMaxEnd = -1;

  const flushCluster = () => {
    if (cluster.length === 0) return;
    // Greedy interval coloring: place each event into the first column whose last event ended <= start
    const columnEndTimes: number[] = [];
    const assignedColumns: number[] = [];

    for (const item of cluster) {
      let placedCol = -1;
      for (let col = 0; col < columnEndTimes.length; col++) {
        if (columnEndTimes[col]! <= item.startMinutes) {
          placedCol = col;
          columnEndTimes[col] = item.visualEndMinutes;
          break;
        }
      }
      if (placedCol === -1) {
        placedCol = columnEndTimes.length;
        columnEndTimes.push(item.visualEndMinutes);
      }
      assignedColumns.push(placedCol);
    }

    const totalColumns = Math.max(1, columnEndTimes.length);
    for (let i = 0; i < cluster.length; i++) {
      const item = cluster[i]!;
      timed.push({
        ...item,
        column: assignedColumns[i]!,
        totalColumns,
      });
    }
    cluster = [];
    clusterMaxEnd = -1;
  };

  for (const item of drafts) {
    if (cluster.length === 0) {
      cluster.push(item);
      clusterMaxEnd = item.visualEndMinutes;
    } else if (item.startMinutes < clusterMaxEnd) {
      cluster.push(item);
      if (item.visualEndMinutes > clusterMaxEnd) {
        clusterMaxEnd = item.visualEndMinutes;
      }
    } else {
      flushCluster();
      cluster.push(item);
      clusterMaxEnd = item.visualEndMinutes;
    }
  }
  flushCluster();

  return { untimed, timed };
}

/**
 * Pick a sensible initial scroll hour (0..23) for the 24-hour weekly timeline:
 * defaults to 08:00, or scrolls up by 1 hour before the week's earliest timed event if earlier.
 */
export function computeInitialScrollHour(events: readonly Performance[]): number {
  let earliestMinute: number | null = null;
  for (const p of events) {
    const start = parseTimeToMinutes(p.event_time);
    if (start === null) continue;
    if (earliestMinute === null || start < earliestMinute) {
      earliestMinute = start;
    }
  }
  if (earliestMinute === null) return DEFAULT_WEEK_SCROLL_HOUR;
  const earliestHour = Math.floor(earliestMinute / 60);
  if (earliestHour < DEFAULT_WEEK_SCROLL_HOUR) {
    return Math.max(0, earliestHour - 1);
  }
  return DEFAULT_WEEK_SCROLL_HOUR;
}

/**
 * Convert a vertical pixel offset inside a 24-hour day column into a snapped "HH:MM" slot (30-min steps).
 */
export function offsetPxToSnappedTime(offsetY: number, hourHeightPx = HOUR_ROW_HEIGHT_PX): string {
  const clampedPx = Math.max(0, Math.min(offsetY, HOURS_IN_DAY * hourHeightPx - 1));
  const rawMinutes = (clampedPx / hourHeightPx) * 60;
  const snapped = Math.floor(rawMinutes / 30) * 30;
  const safeMinutes = Math.max(0, Math.min(MINUTES_IN_DAY - 30, snapped));
  const hh = Math.floor(safeMinutes / 60);
  const mm = safeMinutes % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}
