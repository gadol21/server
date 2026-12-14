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

export function addDaysIso(days: number, from = new Date(), timeZone?: string): string {
  return formatLocalIso(new Date(from.getTime() + days * 86_400_000), timeZone);
}

export function addHoursIso(hours: number, from = new Date(), timeZone?: string): string {
  return formatLocalIso(new Date(from.getTime() + hours * 3_600_000), timeZone);
}
