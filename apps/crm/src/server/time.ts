/**
 * Timezone-aware date/time formatting matching Israel local time (Asia/Jerusalem by default).
 * Formats timestamps as YYYY-MM-DDTHH:MM:SS so lexical comparisons in MySQL work identically
 * to the original Python server.
 */

function partsInTz(date: Date, timeZone: string): Record<string, string> {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const out: Record<string, string> = {};
  for (const part of fmt.formatToParts(date)) {
    if (part.type !== "literal") out[part.type] = part.value;
  }
  return out;
}

export function formatLocalIso(date: Date, timeZone = process.env.TZ || "Asia/Jerusalem"): string {
  const p = partsInTz(date, timeZone);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
}

export function nowIso(timeZone?: string): string {
  return formatLocalIso(new Date(), timeZone);
}

export function todayIso(timeZone = process.env.TZ || "Asia/Jerusalem"): string {
  const p = partsInTz(new Date(), timeZone);
  return `${p.year}-${p.month}-${p.day}`;
}

export function todayStamp(timeZone = process.env.TZ || "Asia/Jerusalem"): string {
  const p = partsInTz(new Date(), timeZone);
  return `${p.day}/${p.month}/${p.year}`;
}

export interface LocalTimeParts {
  isoDate: string;
  /** 0 = Sunday .. 6 = Saturday */
  weekday: number;
  hour: number;
  minute: number;
  minutesOfDay: number;
}

export function localTimeParts(
  date = new Date(),
  timeZone = process.env.TZ || "Asia/Jerusalem",
): LocalTimeParts {
  const p = partsInTz(date, timeZone);
  const isoDate = `${p.year}-${p.month}-${p.day}`;
  const hour = Number.parseInt(p.hour ?? "0", 10);
  const minute = Number.parseInt(p.minute ?? "0", 10);
  return {
    isoDate,
    weekday: isoWeekday(isoDate),
    hour,
    minute,
    minutesOfDay: hour * 60 + minute,
  };
}

export function addDaysIso(days: number, from = new Date(), timeZone?: string): string {
  return formatLocalIso(new Date(from.getTime() + days * 86_400_000), timeZone);
}

export function addHoursIso(hours: number, from = new Date(), timeZone?: string): string {
  return formatLocalIso(new Date(from.getTime() + hours * 3_600_000), timeZone);
}

/** Shifts a YYYY-MM-DD calendar date by `days` using UTC date math (DST-safe). */
export function shiftIsoDate(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + days));
  const yy = String(dt.getUTCFullYear()).padStart(4, "0");
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

/** Returns day of week 0 (Sunday) .. 6 (Saturday) for a YYYY-MM-DD date. */
export function isoWeekday(isoDate: string): number {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
}

/** Whole calendar days from `a` to `b` (`b - a`). */
export function daysBetweenIso(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  const ta = Date.UTC(ay!, am! - 1, ad!);
  const tb = Date.UTC(by!, bm! - 1, bd!);
  return Math.round((tb - ta) / 86_400_000);
}

/** Formats YYYY-MM-DD as D.M.YY matching the Income Google Sheet format (e.g. 2026-12-08 -> 8.12.26). */
export function formatSheetDate(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  if (!m) return isoDate;
  const yy = m[1]!.slice(-2);
  const month = Number.parseInt(m[2]!, 10);
  const day = Number.parseInt(m[3]!, 10);
  return `${day}.${month}.${yy}`;
}

/** Formats YYYY-MM-DD as DD/MM/YYYY for Hebrew display messages. */
export function formatHebrewDate(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  if (!m) return isoDate;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

/**
 * Extracts a 4-digit calendar year string (e.g. "2026") from an ISO date/timestamp
 * (`YYYY-MM-DD...`) or sheet date (`D.M.YY` / `D.M.YYYY`).
 */
export function extractSheetYear(dateStr: string | null | undefined): string | null {
  if (!dateStr) return null;
  const trimmed = dateStr.trim();
  const isoMatch = /^(\d{4})-\d{2}-\d{2}/.exec(trimmed);
  if (isoMatch) return isoMatch[1]!;
  const dotMatch = /^\d{1,2}\.\d{1,2}\.(\d{2}|\d{4})$/.exec(trimmed);
  if (dotMatch) {
    const yr = dotMatch[1]!;
    return yr.length === 2 ? `20${yr}` : yr;
  }
  return null;
}
