import type { EventKind, Performance, PerformanceStatus } from "./types.js";

/**
 * Returns true once a non-canceled lesson or performance has already ended:
 * - Any prior calendar date (`event_date < todayIso`)
 * - Today (`event_date === todayIso`) when explicitly marked `completed`, or when `event_time`
 *   is set and `event_time + duration_minutes <= nowMinutes`
 * Today's scheduled events without an `event_time` qualify starting the next calendar day.
 */
export function hasEventEnded(
  p: Pick<Performance, "event_date" | "event_time" | "duration_minutes" | "status" | "event_kind">,
  todayIso: string,
  nowMinutes: number,
): boolean {
  if (p.status === "canceled") return false;
  if (p.event_date < todayIso) return true;
  if (p.event_date > todayIso) return false;
  if (p.status === "completed") return true;

  const timeStr = p.event_time?.trim() ?? "";
  const match = /^(\d{1,2}):(\d{2})$/.exec(timeStr);
  if (!match) return false;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return false;

  const fallbackDuration = p.event_kind === "performance" ? 60 : 45;
  const duration =
    typeof p.duration_minutes === "number" &&
    Number.isFinite(p.duration_minutes) &&
    p.duration_minutes > 0
      ? p.duration_minutes
      : fallbackDuration;
  const endMinutes = hours * 60 + minutes + duration;
  return nowMinutes >= endMinutes;
}

/**
 * Returns the effective lifecycle status of an event at `(todayIso, nowMinutes)`:
 * a `scheduled` event whose scheduled end time has already passed is effectively `completed`.
 */
export function resolveEffectiveEventStatus(
  p: Pick<Performance, "event_date" | "event_time" | "duration_minutes" | "status" | "event_kind">,
  todayIso: string,
  nowMinutes: number,
): PerformanceStatus {
  if (p.status === "scheduled" && hasEventEnded(p, todayIso, nowMinutes)) {
    return "completed";
  }
  return p.status;
}

/**
 * Computes the automatic active lifecycle status (`scheduled` or `completed`) for a given
 * event schedule at `(todayIso, nowMinutes)`.
 */
export function computeAutoEventStatus(
  event: {
    event_date: string;
    event_time: string | null | undefined;
    duration_minutes: number | null | undefined;
    event_kind?: EventKind;
  },
  todayIso: string,
  nowMinutes: number,
): "scheduled" | "completed" {
  return hasEventEnded(
    {
      event_date: event.event_date,
      event_time: event.event_time ?? null,
      duration_minutes: event.duration_minutes ?? (event.event_kind === "performance" ? 60 : 45),
      event_kind: event.event_kind,
      status: "scheduled",
    },
    todayIso,
    nowMinutes,
  )
    ? "completed"
    : "scheduled";
}
