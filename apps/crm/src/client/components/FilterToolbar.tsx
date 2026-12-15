import { useState } from "react";
import type { StatusConfig } from "../../shared/types.js";
import type { NextContactFilter, SortDir, SortKey, TableFilters } from "../filters.js";
import { Icon } from "./Icon.js";

export interface FilterToolbarProps {
  filters: TableFilters;
  onFiltersChange: (next: TableFilters) => void;
  onClearFilters: () => void;
  hasActiveFilters: boolean;
  statuses: readonly StatusConfig[];
  products: Record<string, { title: string }>;
  dueCount: number;
  onShowDue: () => void;
  sortKey: SortKey;
  sortDir: SortDir;
  onSortChange: (key: SortKey, dir: SortDir) => void;
  visibleCount: number;
  totalCount: number;
}

const MOBILE_SORT_VALUES = new Set([
  "next_contact_date:asc",
  "next_contact_date:desc",
  "full_name:asc",
  "status:asc",
]);

const QUICK_DATE_CHIPS: ReadonlyArray<{ value: NextContactFilter; label: string }> = [
  { value: "", label: "הכל" },
  { value: "overdue_today", label: "באיחור והיום" },
  { value: "today", label: "היום" },
  { value: "week", label: "7 ימים" },
  { value: "none", label: "ללא תאריך" },
];

export function FilterToolbar({
  filters,
  onFiltersChange,
  onClearFilters,
  hasActiveFilters,
  statuses,
  products,
  dueCount,
  onShowDue,
  sortKey,
  sortDir,
  onSortChange,
  visibleCount,
  totalCount,
}: FilterToolbarProps) {
  const [extraOpen, setExtraOpen] = useState(false);

  const secondaryCount = [
    filters.phone.trim(),
    filters.email.trim(),
    filters.status,
    filters.product,
  ].filter(Boolean).length;

  const currentSortVal = `${sortKey}:${sortDir}`;
  const mobileSortVal = MOBILE_SORT_VALUES.has(currentSortVal)
    ? currentSortVal
    : "next_contact_date:asc";

  const updateField = <K extends keyof TableFilters>(field: K, value: TableFilters[K]) => {
    onFiltersChange({ ...filters, [field]: value });
  };

  return (
    <section className="toolbar" aria-label="סינון וחיפוש">
      <div className="filters">
        <span className="filter-label">חיפוש:</span>
        <div className="search-main-row">
          <input
            id="filterName"
            type="search"
            placeholder="חיפוש שם, טלפון, מייל, יישוב…"
            value={filters.name}
            onChange={(e) => updateField("name", e.target.value)}
          />
          <button
            id="toggleFiltersBtn"
            type="button"
            className={`ghost mobile-only${secondaryCount > 0 ? " has-active" : ""}`}
            aria-expanded={extraOpen}
            onClick={() => setExtraOpen((prev) => !prev)}
          >
            <Icon name="sliders" size={15} />
            <span>{secondaryCount > 0 ? `סינון (${secondaryCount})` : "סינון"}</span>
          </button>
        </div>

        <div id="extraFilters" className={`extra-filters${extraOpen ? " open" : ""}`}>
          <input
            id="filterPhone"
            type="search"
            placeholder="טלפון…"
            value={filters.phone}
            onChange={(e) => updateField("phone", e.target.value)}
          />
          <input
            id="filterEmail"
            type="search"
            placeholder="כתובת מייל…"
            value={filters.email}
            onChange={(e) => updateField("email", e.target.value)}
          />
          <select
            id="filterNextContact"
            aria-label="התאריך הבא ליצירת קשר"
            value={filters.nextContact}
            onChange={(e) => updateField("nextContact", e.target.value as NextContactFilter)}
          >
            <option value="">התאריך הבא ליצירת קשר: הכל</option>
            <option value="overdue_today">באיחור והיום</option>
            <option value="today">היום</option>
            <option value="week">7 ימים קרובים</option>
            <option value="scheduled">עם תאריך מתוכנן</option>
            <option value="none">ללא תאריך</option>
          </select>
          <select
            id="filterStatus"
            aria-label="סטטוס"
            value={filters.status}
            onChange={(e) => updateField("status", e.target.value)}
          >
            <option value="">סטטוס: הכל</option>
            {statuses.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
          <select
            id="filterProduct"
            aria-label="מוצר / מופע"
            value={filters.product}
            onChange={(e) => updateField("product", e.target.value)}
          >
            <option value="">מוצר / מופע: הכל</option>
            {Object.entries(products).map(([key, prod]) => (
              <option key={key} value={key}>
                {prod.title}
              </option>
            ))}
          </select>
          {hasActiveFilters && (
            <button id="clearFiltersBtn" type="button" className="link" onClick={onClearFilters}>
              נקה סינון
            </button>
          )}
        </div>
      </div>

      <div
        id="mobileQuickDates"
        className="mobile-quick-dates mobile-only"
        role="group"
        aria-label="סינון מהיר לפי תאריך קשר"
      >
        {QUICK_DATE_CHIPS.map((chip) => {
          const active = filters.nextContact === chip.value;
          const label =
            chip.value === "overdue_today" && dueCount > 0
              ? `${chip.label} (${dueCount})`
              : chip.label;
          return (
            <button
              key={chip.value || "all"}
              type="button"
              className={`qchip${active ? " on" : ""}`}
              aria-pressed={active}
              onClick={() => updateField("nextContact", chip.value)}
            >
              {label}
            </button>
          );
        })}
      </div>

      <div className="toolbar-meta">
        {dueCount > 0 && (
          <button id="dueBannerBtn" type="button" className="due-banner" onClick={onShowDue}>
            <Icon name="calendar-clock" size={15} />
            <span>{dueCount} לקוחות ליצירת קשר היום / באיחור</span>
          </button>
        )}
        <select
          id="mobileSort"
          className="mobile-only mobile-sort"
          aria-label="מיון לקוחות"
          value={mobileSortVal}
          onChange={(e) => {
            const [k, d] = e.target.value.split(":");
            if (k && (d === "asc" || d === "desc")) {
              onSortChange(k as SortKey, d);
            }
          }}
        >
          <option value="next_contact_date:asc">מיון: תאריך קשר קרוב</option>
          <option value="next_contact_date:desc">מיון: תאריך קשר רחוק</option>
          <option value="full_name:asc">מיון: שם א–ת</option>
          <option value="status:asc">מיון: סטטוס</option>
        </select>
        <span id="tableCount" className="table-count">
          {hasActiveFilters
            ? `מציג ${visibleCount} מתוך ${totalCount} לקוחות`
            : `${totalCount} לקוחות`}
        </span>
      </div>
    </section>
  );
}
