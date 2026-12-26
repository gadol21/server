export function localTodayIso(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function localNowIso(now: Date = new Date()): string {
  const datePart = localTodayIso(now);
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  return `${datePart}T${hh}:${mm}:${ss}`;
}

export function addLocalDaysIso(days: number, now: Date = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  return localTodayIso(d);
}

export function fmtDateFull(iso: string | null): string {
  if (!iso) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  return new Date(iso).toLocaleDateString("he-IL");
}

export function fmtDayMonth(iso: string | null): string {
  if (!iso) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (m) return `${m[3]}/${m[2]}`;
  return fmtDateFull(iso);
}

export function fmtDateWithWeekday(iso: string | null): string {
  if (!iso) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(iso);
  if (!m) return fmtDateFull(iso);
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(d.getTime())) return fmtDateFull(iso);
  const weekday = new Intl.DateTimeFormat("he-IL", { weekday: "long" }).format(d);
  const dateStr = `${m[3]}/${m[2]}/${m[1]}`;
  if (m[4] && m[5]) {
    return `${weekday}, ${dateStr} בשעה ${m[4]}:${m[5]}`;
  }
  return `${weekday}, ${dateStr}`;
}

export type ContactUrgency = "" | "is-overdue" | "is-today";

export function nextContactUrgency(
  iso: string | null,
  todayIso: string = localTodayIso(),
): ContactUrgency {
  if (!iso) return "";
  if (iso < todayIso) return "is-overdue";
  if (iso === todayIso) return "is-today";
  return "";
}

export function fmtDateTime(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const datePart = fmtDateFull(iso);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${datePart} · ${hh}:${mm}`;
}

export function fmtRelativeDays(iso: string | null, now: Date = new Date()): string {
  if (!iso) return "טרם נוצר קשר";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  const target = m
    ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    : new Date(iso);
  if (Number.isNaN(target.getTime())) return fmtDateFull(iso);
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startTarget = new Date(target.getFullYear(), target.getMonth(), target.getDate());
  const diffDays = Math.round((startToday.getTime() - startTarget.getTime()) / 86_400_000);
  if (diffDays <= 0) return "היום";
  if (diffDays === 1) return "אתמול";
  if (diffDays < 7) return `לפני ${diffDays} ימים`;
  if (diffDays < 14) return "לפני שבוע";
  if (diffDays < 30) return `לפני ${Math.floor(diffDays / 7)} שבועות`;
  return fmtDateFull(iso);
}

export function fmtCurrencyIls(amount: number): string {
  return `₪${amount.toLocaleString("he-IL", { maximumFractionDigits: 2 })}`;
}

export const HEBREW_WEEKDAYS_SHORT: readonly string[] = [
  "א׳",
  "ב׳",
  "ג׳",
  "ד׳",
  "ה׳",
  "ו׳",
  "ש׳",
];

export const MONTH_ISO_RE = /^\d{4}-\d{2}$/;

export function currentMonthIso(todayIso: string = localTodayIso()): string {
  return todayIso.slice(0, 7);
}

export function shiftMonthIso(monthIso: string, delta: number): string {
  const [yStr, mStr] = monthIso.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function fmtMonthYearHebrew(monthIso: string): string {
  const [yStr, mStr] = monthIso.split("-");
  const d = new Date(Number(yStr), Number(mStr) - 1, 1);
  if (Number.isNaN(d.getTime())) return monthIso;
  return new Intl.DateTimeFormat("he-IL", { month: "long", year: "numeric" }).format(d);
}

export interface CalendarDayCell {
  iso: string;
  dayOfMonth: number;
  inMonth: boolean;
}

/** Build an Israeli Sunday-Saturday month calendar grid (5 or 6 weeks cleanly bounded). */
export function buildMonthCalendarCells(monthIso: string): CalendarDayCell[] {
  const [yStr, mStr] = monthIso.split("-");
  const year = Number(yStr);
  const monthIdx = Number(mStr) - 1;
  const firstDay = new Date(year, monthIdx, 1);
  const startDow = firstDay.getDay(); // 0 = Sunday (יום א׳)
  const daysInMonth = new Date(year, monthIdx + 1, 0).getDate();
  const totalCells = startDow + daysInMonth > 35 ? 42 : 35;

  const cells: CalendarDayCell[] = [];
  for (let i = 0; i < totalCells; i++) {
    const dt = new Date(year, monthIdx, 1 - startDow + i);
    cells.push({
      iso: localTodayIso(dt),
      dayOfMonth: dt.getDate(),
      inMonth: dt.getFullYear() === year && dt.getMonth() === monthIdx,
    });
  }
  return cells;
}

export const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseIsoDateUtc(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== mo - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return dt;
}

function formatUtcDateIso(dt: Date): string {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function isValidIsoDate(iso: string): boolean {
  return parseIsoDateUtc(iso) !== null;
}

/** Shift an ISO YYYY-MM-DD calendar date by deltaDays without DST/timezone drift. */
export function shiftDaysIso(iso: string, deltaDays: number): string {
  const dt = parseIsoDateUtc(iso);
  if (!dt) return iso;
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return formatUtcDateIso(dt);
}

/** Return the Israeli week start (Sunday, YYYY-MM-DD) containing the given ISO date. */
export function startOfWeekSundayIso(iso: string): string {
  const dt = parseIsoDateUtc(iso);
  if (!dt) return iso;
  const dow = dt.getUTCDay(); // 0 = Sunday
  dt.setUTCDate(dt.getUTCDate() - dow);
  return formatUtcDateIso(dt);
}

export interface WeekDayInfo {
  iso: string;
  dayOfMonth: number;
  monthNumber: number;
  weekdayIndex: number; // 0 = Sunday .. 6 = Saturday
  weekdayShort: string;
  weekdayLong: string;
}

/** Build the 7 consecutive Israeli days (Sunday–Saturday) starting from weekStartIso. */
export function buildWeekDays(weekStartIso: string): WeekDayInfo[] {
  const sundayIso = startOfWeekSundayIso(weekStartIso);
  const startDt = parseIsoDateUtc(sundayIso);
  if (!startDt) return [];
  const longWeekdayFmt = new Intl.DateTimeFormat("he-IL", {
    weekday: "long",
    timeZone: "UTC",
  });
  const days: WeekDayInfo[] = [];
  for (let i = 0; i < 7; i++) {
    const dt = new Date(startDt.getTime());
    dt.setUTCDate(startDt.getUTCDate() + i);
    days.push({
      iso: formatUtcDateIso(dt),
      dayOfMonth: dt.getUTCDate(),
      monthNumber: dt.getUTCMonth() + 1,
      weekdayIndex: i,
      weekdayShort: HEBREW_WEEKDAYS_SHORT[i] ?? "",
      weekdayLong: longWeekdayFmt.format(dt),
    });
  }
  return days;
}

/** Format a 7-day Sunday–Saturday Hebrew date range (e.g. "20–26 בדצמבר 2026"). */
export function fmtWeekRangeHebrew(weekStartIso: string): string {
  const sundayIso = startOfWeekSundayIso(weekStartIso);
  const startDt = parseIsoDateUtc(sundayIso);
  if (!startDt) return weekStartIso;
  const endDt = new Date(startDt.getTime());
  endDt.setUTCDate(startDt.getUTCDate() + 6);
  const fmt = new Intl.DateTimeFormat("he-IL", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  if (typeof fmt.formatRange === "function") {
    return fmt.formatRange(startDt, endDt);
  }
  return `${fmt.format(startDt)} – ${fmt.format(endDt)}`;
}

/** Parse "HH:MM" (24-hour) into minutes since midnight [0, 1439], or null if invalid/absent. */
export function parseTimeToMinutes(time: string | null | undefined): number | null {
  if (!time) return null;
  const m = /^(\d{2}):(\d{2})$/.exec(time.trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

/** Format minutes since midnight (wrapping modulo 24h) as 24-hour "HH:MM". */
export function formatMinutesToHHMM(totalMinutes: number): string {
  const normalized = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const hh = Math.floor(normalized / 60);
  const mm = normalized % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

/** Format an event's start–end time range as "HH:MM–HH:MM". */
export function formatTimeRange(eventTime: string, durationMinutes: number): string {
  const start = parseTimeToMinutes(eventTime);
  if (start === null) return eventTime;
  const safeDuration = Number.isFinite(durationMinutes) && durationMinutes > 0 ? durationMinutes : 60;
  return `${formatMinutesToHHMM(start)}–${formatMinutesToHHMM(start + safeDuration)}`;
}

/** Format a duration in minutes into concise natural Hebrew (e.g. "45 דק׳", "שעה", "שעה ו-30 דק׳"). */
export function formatDurationHebrew(durationMinutes: number): string {
  if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) return "";
  const total = Math.round(durationMinutes);
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  if (hours === 0) return `${mins} דק׳`;
  const hoursLabel = hours === 1 ? "שעה" : hours === 2 ? "שעתיים" : `${hours} שעות`;
  if (mins === 0) return hoursLabel;
  return `${hoursLabel} ו-${mins} דק׳`;
}

