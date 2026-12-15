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
