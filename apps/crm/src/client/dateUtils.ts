export function localTodayIso(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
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
