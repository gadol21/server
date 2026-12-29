import type { Customer } from "./types.js";

export type SortKey = "full_name" | "next_contact_date" | "status" | "created_at";
export type SortDir = "asc" | "desc";
export type NextContactFilter = "" | "overdue_today" | "today" | "week" | "scheduled" | "none";

/**
 * Sentinel product filter value matching customers with no associated products (`products.length === 0`).
 * Prefixed with `__` so it can never collide with real product keys (which must start with `[a-z0-9]`).
 */
export const NO_PRODUCT_FILTER = "__none__";

export interface TableFilters {
  name: string;
  phone: string;
  email: string;
  nextContact: NextContactFilter;
  status: string;
  product: string;
}

export const EMPTY_FILTERS: TableFilters = {
  name: "",
  phone: "",
  email: "",
  nextContact: "",
  status: "",
  product: "",
};

export function hasAnyFilter(f: TableFilters): boolean {
  return Boolean(
    f.name.trim() || f.phone.trim() || f.email.trim() || f.nextContact || f.status || f.product,
  );
}

export function matchesPhoneQuery(phone: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (phone.toLowerCase().includes(q)) return true;
  const qDigits = q.replace(/\D/g, "");
  if (qDigits && phone.replace(/\D/g, "").includes(qDigits)) return true;
  return false;
}

export function filterAndSortCustomers(
  customers: readonly Customer[],
  filters: TableFilters,
  sort: { key: SortKey; dir: SortDir },
  statusLabels: Record<string, string>,
  todayIso: string,
  weekEndIso: string,
  effectiveUrgencyDateByCustomerId?: ReadonlyMap<number, string>,
): Customer[] {
  const nameQ = filters.name.trim().toLowerCase();
  const phoneQ = filters.phone.trim();
  const emailQ = filters.email.trim().toLowerCase();

  const filtered = customers.filter((c) => {
    if (nameQ) {
      const textHit = [
        c.full_name,
        c.payer_name ?? "",
        c.payer_email ?? "",
        c.role,
        c.organization,
        c.id_number,
        c.city,
        c.address,
        c.email,
        c.notes,
        c.tags,
      ]
        .join(" ")
        .toLowerCase()
        .includes(nameQ);
      const phoneHit =
        matchesPhoneQuery(c.phone, nameQ) || matchesPhoneQuery(c.payer_phone ?? "", nameQ);
      if (!textHit && !phoneHit) return false;
    }
    if (
      phoneQ &&
      !matchesPhoneQuery(c.phone, phoneQ) &&
      !matchesPhoneQuery(c.payer_phone ?? "", phoneQ)
    ) {
      return false;
    }
    if (
      emailQ &&
      !c.email.toLowerCase().includes(emailQ) &&
      !(c.payer_email ?? "").toLowerCase().includes(emailQ)
    ) {
      return false;
    }
    if (filters.status && c.status !== filters.status) return false;
    if (filters.product) {
      if (filters.product === NO_PRODUCT_FILTER) {
        if (c.products.length > 0) return false;
      } else if (!c.products.includes(filters.product)) {
        return false;
      }
    }

    if (filters.nextContact === "overdue_today") {
      if (!c.next_contact_date || c.next_contact_date > todayIso) return false;
    } else if (filters.nextContact === "today") {
      if (c.next_contact_date !== todayIso) return false;
    } else if (filters.nextContact === "week") {
      if (!c.next_contact_date || c.next_contact_date < todayIso || c.next_contact_date > weekEndIso) {
        return false;
      }
    } else if (filters.nextContact === "scheduled") {
      if (!c.next_contact_date) return false;
    } else if (filters.nextContact === "none") {
      if (c.next_contact_date) return false;
    }
    return true;
  });

  const dir = sort.dir === "asc" ? 1 : -1;
  return filtered.sort((a, b) => {
    if (sort.key === "full_name") {
      return a.full_name.localeCompare(b.full_name, "he") * dir;
    }
    if (sort.key === "status") {
      const sa = statusLabels[a.status] ?? a.status;
      const sb = statusLabels[b.status] ?? b.status;
      return sa.localeCompare(sb, "he") * dir;
    }
    if (sort.key === "next_contact_date") {
      const da = effectiveUrgencyDateByCustomerId?.get(a.id) ?? a.next_contact_date;
      const db = effectiveUrgencyDateByCustomerId?.get(b.id) ?? b.next_contact_date;
      if (!da && !db) return b.id - a.id;
      if (!da) return 1;
      if (!db) return -1;
      if (da !== db) return da.localeCompare(db) * dir;
      return a.full_name.localeCompare(b.full_name, "he");
    }
    return a.created_at.localeCompare(b.created_at) * dir;
  });
}

function formatLocalDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function applyDatePreset(preset: string, from: Date = new Date()): string {
  if (preset === "clear") return "";
  const match = /^(\d+)([dmy])$/.exec(preset);
  if (!match) {
    const days = Number(preset);
    if (!Number.isFinite(days)) return "";
    const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + days);
    return formatLocalDate(d);
  }
  const amount = Number(match[1]);
  const unit = match[2];
  if (unit === "d") {
    return formatLocalDate(new Date(from.getFullYear(), from.getMonth(), from.getDate() + amount));
  }
  const totalMonths = from.getMonth() + (unit === "y" ? amount * 12 : amount);
  const targetYear = from.getFullYear() + Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const maxDay = new Date(targetYear, targetMonth + 1, 0).getDate();
  const clampedDay = Math.min(from.getDate(), maxDay);
  return formatLocalDate(new Date(targetYear, targetMonth, clampedDay));
}
