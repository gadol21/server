import { type KeyboardEvent, type RefObject } from "react";
import type { StatusConfig } from "../../shared/types.js";
import type { SortDir, SortKey, TableFilters } from "../filters.js";
import type { WorkspaceTab } from "../urlState.js";
import { Icon } from "./Icon.js";

export type AudienceFilter = "all" | "performances" | "students" | "missing_next_lesson";

export interface FilterToolbarProps {
  workspaceTab: WorkspaceTab;
  dueCount: number;
  activeCount: number;
  archivedCount: number;
  missingNextLessonCount?: number;
  audienceFilter?: AudienceFilter;
  filters: TableFilters;
  statuses: readonly StatusConfig[];
  products: Record<string, { title: string }>;
  sortKey: SortKey;
  sortDir: SortDir;
  shownCount: number;
  totalInTab: number;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  onSelectWorkspaceTab: (tab: WorkspaceTab) => void;
  onChangeAudienceFilter?: (next: AudienceFilter) => void;
  onChangeFilters: (next: TableFilters) => void;
  onClearFilters: () => void;
  onChangeSort: (key: SortKey, dir: SortDir) => void;
}

const TABS: ReadonlyArray<{ id: WorkspaceTab; label: string; shortLabel: string }> = [
  { id: "today", label: "להיום", shortLabel: "להיום" },
  { id: "all", label: "כל הלקוחות", shortLabel: "פעילים" },
  { id: "archive", label: "ארכיון", shortLabel: "ארכיון" },
];

export function FilterToolbar({
  workspaceTab,
  dueCount,
  activeCount,
  archivedCount,
  missingNextLessonCount = 0,
  audienceFilter = "all",
  filters,
  statuses,
  products,
  sortKey,
  sortDir,
  shownCount,
  totalInTab,
  searchInputRef,
  onSelectWorkspaceTab,
  onChangeAudienceFilter,
  onChangeFilters,
  onClearFilters,
  onChangeSort,
}: FilterToolbarProps) {
  const hasFilters = Boolean(
    filters.name ||
      filters.nextContact ||
      filters.status ||
      filters.product ||
      audienceFilter !== "all",
  );
  const sortValue = `${sortKey}:${sortDir}`;

  const activeStatuses = statuses.filter((s) => s.key !== "irrelevant");
  const productEntries = Object.entries(products);

  const countForTab = (tab: WorkspaceTab) => {
    if (tab === "today") return dueCount;
    if (tab === "all") return activeCount;
    return archivedCount;
  };

  const handleTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const idx = TABS.findIndex((t) => t.id === workspaceTab);
    if (idx < 0) return;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      onSelectWorkspaceTab(TABS[(idx + 1) % TABS.length]!.id);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      onSelectWorkspaceTab(TABS[(idx - 1 + TABS.length) % TABS.length]!.id);
    } else if (e.key === "Home") {
      e.preventDefault();
      onSelectWorkspaceTab(TABS[0]!.id);
    } else if (e.key === "End") {
      e.preventDefault();
      onSelectWorkspaceTab(TABS[TABS.length - 1]!.id);
    }
  };

  const headingTitle =
    workspaceTab === "today"
      ? dueCount > 0
        ? `${dueCount} פניות לטיפול היום`
        : "כל הכבוד! סיימת את כל הפניות להיום"
      : workspaceTab === "all"
        ? `כל הלקוחות והתלמידים הפעילים (${activeCount})`
        : `ארכיון / לא רלוונטי (${archivedCount})`;

  const headingSubtitle =
    workspaceTab === "today"
      ? "מרוכז לפי דחיפות — עם תקציר השיחה האחרונה ודחייה בקליק אחד."
      : workspaceTab === "all"
        ? "לקוחות הופעות ותלמידי פיתוח קול פעילים. רשומות לא רלוונטיות שמורות בנפרד בארכיון."
        : "רשומות שהושתקו כדי לשמור על שולחן עבודה נקי. תמיד אפשר להחזיר לטיפול.";

  return (
    <section className="workspace-bar" aria-label="תצוגת עבודה וסינון">
      <div className="workspace-head">
        <div className="workspace-greeting">
          <h2 id="workspaceHeading">{headingTitle}</h2>
          <p className="workspace-sub">{headingSubtitle}</p>
        </div>

        <div
          className="seg-tabs"
          role="tablist"
          aria-label="תצוגת לקוחות"
          onKeyDown={handleTabKeyDown}
        >
          {TABS.map((t) => {
            const active = workspaceTab === t.id;
            const count = countForTab(t.id);
            return (
              <button
                key={t.id}
                id={`tab-${t.id}`}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                className={active ? "seg-tab active" : "seg-tab"}
                onClick={() => onSelectWorkspaceTab(t.id)}
              >
                <span className="seg-tab-label-full">{t.label}</span>
                <span className="seg-tab-label-short">{t.shortLabel}</span>
                <span
                  className={
                    t.id === "today" && count > 0
                      ? "seg-count seg-count-due tabular-nums"
                      : "seg-count tabular-nums"
                  }
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="workspace-controls">
        <div className="search-wrap">
          <label htmlFor="filterName" className="visually-hidden">
            חיפוש לקוח או תלמיד לפי שם, שם משלם, ארגון, טלפון או הערה
          </label>
          <span className="search-icon" aria-hidden="true">
            <Icon name="search" size={16} />
          </span>
          <input
            ref={searchInputRef}
            id="filterName"
            type="search"
            placeholder="חיפוש לפי שם, הורה/משלם, ארגון, טלפון או הערה…"
            autoComplete="off"
            value={filters.name}
            onChange={(e) => onChangeFilters({ ...filters, name: e.target.value })}
          />
        </div>

        {workspaceTab === "all" && onChangeAudienceFilter && (
          <div className="status-chips-row audience-chips-row" role="group" aria-label="סינון לפי סוג איש קשר">
            <button
              type="button"
              className={audienceFilter === "all" ? "filter-chip active" : "filter-chip"}
              aria-pressed={audienceFilter === "all"}
              onClick={() => onChangeAudienceFilter("all")}
            >
              כולם
            </button>
            <button
              type="button"
              className={audienceFilter === "performances" ? "filter-chip active" : "filter-chip"}
              aria-pressed={audienceFilter === "performances"}
              onClick={() =>
                onChangeAudienceFilter(audienceFilter === "performances" ? "all" : "performances")
              }
            >
              לקוחות הופעות
            </button>
            <button
              type="button"
              className={audienceFilter === "students" ? "filter-chip active" : "filter-chip"}
              aria-pressed={audienceFilter === "students"}
              onClick={() =>
                onChangeAudienceFilter(audienceFilter === "students" ? "all" : "students")
              }
            >
              תלמידי פיתוח קול
            </button>
            <button
              type="button"
              className={
                audienceFilter === "missing_next_lesson"
                  ? "filter-chip active filter-chip-warn"
                  : "filter-chip filter-chip-warn"
              }
              aria-pressed={audienceFilter === "missing_next_lesson"}
              onClick={() =>
                onChangeAudienceFilter(
                  audienceFilter === "missing_next_lesson" ? "all" : "missing_next_lesson",
                )
              }
            >
              <span>ללא שיעור הבא</span>
              {missingNextLessonCount > 0 && (
                <span className="chip-count tabular-nums">{missingNextLessonCount}</span>
              )}
            </button>
          </div>
        )}

        {workspaceTab === "all" && (
          <div className="status-chips-row" role="group" aria-label="סינון לפי סטטוס">
            <button
              type="button"
              className={filters.status === "" ? "filter-chip active" : "filter-chip"}
              aria-pressed={filters.status === ""}
              onClick={() => onChangeFilters({ ...filters, status: "" })}
            >
              כל הסטטוסים
            </button>
            {activeStatuses.map((s) => (
              <button
                key={s.key}
                type="button"
                className={filters.status === s.key ? "filter-chip active" : "filter-chip"}
                aria-pressed={filters.status === s.key}
                onClick={() =>
                  onChangeFilters({
                    ...filters,
                    status: filters.status === s.key ? "" : s.key,
                  })
                }
              >
                {s.label}
              </button>
            ))}
          </div>
        )}

        <div className="workspace-meta-controls">
          {workspaceTab === "all" && productEntries.length > 0 && (
            <label className="compact-select-wrap" htmlFor="filterProduct">
              <span className="visually-hidden">סינון לפי מופע או שיעור</span>
              <select
                id="filterProduct"
                aria-label="סינון לפי מופע"
                value={filters.product}
                onChange={(e) => onChangeFilters({ ...filters, product: e.target.value })}
              >
                <option value="">כל המופעים והשיעורים</option>
                {productEntries.map(([key, prod]) => (
                  <option key={key} value={key}>
                    {prod.title}
                  </option>
                ))}
              </select>
            </label>
          )}

          <label className="compact-select-wrap" htmlFor="sortSelect">
            <span className="visually-hidden">מיון רשימה</span>
            <select
              id="sortSelect"
              aria-label="מיון רשימה"
              value={sortValue}
              onChange={(e) => {
                const [k, d] = e.target.value.split(":") as [SortKey, SortDir];
                onChangeSort(k, d);
              }}
            >
              <option value="next_contact_date:asc">מיון: דחוף ביותר קודם</option>
              <option value="next_contact_date:desc">מיון: תאריך קשר (רחוק קודם)</option>
              <option value="full_name:asc">מיון: שם א–ת</option>
              <option value="created_at:desc">מיון: נוספו לאחרונה</option>
            </select>
          </label>

          {hasFilters && (
            <button
              id="clearFiltersBtn"
              type="button"
              className="ghost clear-filters-btn"
              onClick={onClearFilters}
            >
              נקה סינון
            </button>
          )}

          <span id="tableCount" className="count tabular-nums" aria-live="polite" role="status">
            {shownCount === totalInTab
              ? `${shownCount} לקוחות`
              : `מציג ${shownCount} מתוך ${totalInTab}`}
          </span>
        </div>
      </div>
    </section>
  );
}
