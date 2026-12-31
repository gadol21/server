import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { StatusConfig } from "../../shared/types.js";
import { fmtMonthYearHebrew, shiftMonthIso } from "../dateUtils.js";
import { NO_PRODUCT_FILTER, type SortDir, type SortKey, type TableFilters } from "../filters.js";
import type { WorkspaceTab } from "../urlState.js";
import { Icon } from "./Icon.js";

export type AudienceFilter = "all" | "performances" | "students" | "missing_next_lesson";

export interface FilterToolbarProps {
  workspaceTab: WorkspaceTab;
  dueCount: number;
  unpaidVocalStudentsCount?: number;
  activeCount: number;
  balancesCount?: number;
  balancesMonth?: string;
  currentMonth?: string;
  archivedCount: number;
  missingNextLessonCount?: number;
  noProductsCount?: number;
  audienceFilter?: AudienceFilter;
  filters: TableFilters;
  statuses: readonly StatusConfig[];
  products: Record<string, { title: string }>;
  sortKey: SortKey;
  sortDir: SortDir;
  shownCount: number;
  totalInTab: number;
  isGlobalSearchActive?: boolean;
  archivedSearchMatchesCount?: number;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  onSelectWorkspaceTab: (tab: WorkspaceTab) => void;
  onChangeBalancesMonth?: (monthIso: string) => void;
  onChangeAudienceFilter?: (next: AudienceFilter) => void;
  onChangeFilters: (next: TableFilters) => void;
  onClearFilters: () => void;
  onChangeSort: (key: SortKey, dir: SortDir) => void;
  onJumpToArchiveSearch?: () => void;
}

const TABS: ReadonlyArray<{ id: WorkspaceTab; label: string; shortLabel: string }> = [
  { id: "today", label: "להיום", shortLabel: "להיום" },
  { id: "all", label: "כל הלקוחות", shortLabel: "פעילים" },
  { id: "balances", label: "יתרות", shortLabel: "יתרות" },
  { id: "archive", label: "ארכיון", shortLabel: "ארכיון" },
];

export function FilterToolbar({
  workspaceTab,
  dueCount,
  unpaidVocalStudentsCount = 0,
  activeCount,
  balancesCount = 0,
  balancesMonth = "",
  currentMonth = "",
  archivedCount,
  missingNextLessonCount = 0,
  noProductsCount = 0,
  audienceFilter = "all",
  filters,
  statuses,
  products,
  sortKey,
  sortDir,
  shownCount,
  totalInTab,
  isGlobalSearchActive = false,
  archivedSearchMatchesCount = 0,
  searchInputRef,
  onSelectWorkspaceTab,
  onChangeBalancesMonth,
  onChangeAudienceFilter,
  onChangeFilters,
  onClearFilters,
  onChangeSort,
  onJumpToArchiveSearch,
}: FilterToolbarProps) {
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);
  const moreFiltersRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!moreFiltersOpen) return;
    const onPointerDown = (e: globalThis.PointerEvent) => {
      const target = e.target as Node | null;
      if (target && moreFiltersRef.current?.contains(target)) return;
      setMoreFiltersOpen(false);
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        setMoreFiltersOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [moreFiltersOpen]);

  useEffect(() => {
    if (workspaceTab !== "all") {
      setMoreFiltersOpen(false);
    }
  }, [workspaceTab]);

  const hasFilters = Boolean(
    filters.name ||
      filters.nextContact ||
      filters.status ||
      filters.product ||
      audienceFilter !== "all",
  );
  const extraFiltersCount = (filters.status ? 1 : 0) + (filters.product ? 1 : 0);
  const sortValue = `${sortKey}:${sortDir}`;

  const activeStatuses = statuses.filter((s) => s.key !== "irrelevant");
  const productEntries = Object.entries(products);

  const isNoProductFilter = filters.product === NO_PRODUCT_FILTER;
  const activeStatusLabel = filters.status
    ? statuses.find((s) => s.key === filters.status)?.label ?? filters.status
    : null;
  const activeProductLabel = filters.product
    ? isNoProductFilter
      ? "ללא מוצר משויך"
      : products[filters.product]?.title ?? filters.product
    : null;

  const isBalancesTab = workspaceTab === "balances";
  const balancesMonthLabel = balancesMonth ? fmtMonthYearHebrew(balancesMonth) : "";

  const countForTab = (tab: WorkspaceTab) => {
    if (tab === "today") return dueCount;
    if (tab === "all") return activeCount;
    if (tab === "balances") return balancesCount;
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
        : workspaceTab === "balances"
          ? balancesMonthLabel
            ? `יתרות לתשלום – ${balancesMonthLabel}`
            : "יתרות לתשלום"
          : `ארכיון / לא רלוונטי (${archivedCount})`;

  const headingSubtitle =
    workspaceTab === "today"
      ? unpaidVocalStudentsCount > 0
        ? unpaidVocalStudentsCount === 1
          ? "כולל לקוח/תלמיד אחד עם שיעור או הופעה שמועד תשלומם חלף — יוסר אוטומטית עם הסדרת התשלום."
          : `כולל ${unpaidVocalStudentsCount} לקוחות ותלמידים עם שיעור או הופעה שמועד תשלומם חלף — יוסרו אוטומטית עם הסדרת התשלום.`
        : "מרוכז לפי דחיפות — עם תקציר השיחה האחרונה ודחייה בקליק אחד."
      : workspaceTab === "all"
        ? "לקוחות הופעות ותלמידי פיתוח קול פעילים. רשומות לא רלוונטיות שמורות בנפרד בארכיון."
        : workspaceTab === "balances"
          ? "סכומים פתוחים לפי לקוח — מה שכבר התקיים ומה שצפוי החודש (לא כולל אירועים ששולמו)."
          : "רשומות שהושתקו כדי לשמור על שולחן עבודה נקי. תמיד אפשר להחזיר לטיפול.";

  const showArchiveMatchesHint =
    Boolean(filters.name.trim()) &&
    workspaceTab !== "archive" &&
    workspaceTab !== "balances" &&
    archivedSearchMatchesCount > 0;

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
            placeholder="חיפוש לפי שם, משלם, ארגון, טלפון או הערה…"
            autoComplete="off"
            value={filters.name}
            onChange={(e) => onChangeFilters({ ...filters, name: e.target.value })}
          />
          {filters.name.length > 0 && (
            <button
              type="button"
              className="input-clear-btn search-clear-btn"
              aria-label="נקה חיפוש"
              onClick={() => {
                onChangeFilters({ ...filters, name: "" });
                searchInputRef?.current?.focus();
              }}
            >
              <Icon name="x" size={14} />
            </button>
          )}
        </div>

        {(workspaceTab === "all" || isBalancesTab) && onChangeAudienceFilter && (
          <div
            className="audience-seg-group"
            role="group"
            aria-label="סינון לפי סוג איש קשר"
          >
            <button
              type="button"
              className={
                audienceFilter === "all" && !isNoProductFilter
                  ? "filter-chip active"
                  : "filter-chip"
              }
              aria-pressed={audienceFilter === "all" && !isNoProductFilter}
              onClick={() => {
                onChangeAudienceFilter("all");
                if (isNoProductFilter) {
                  onChangeFilters({ ...filters, product: "" });
                }
              }}
            >
              כולם
            </button>
            <button
              type="button"
              className={
                audienceFilter === "performances" && !isNoProductFilter
                  ? "filter-chip active"
                  : "filter-chip"
              }
              aria-pressed={audienceFilter === "performances" && !isNoProductFilter}
              onClick={() => {
                const next =
                  audienceFilter === "performances" && !isNoProductFilter
                    ? "all"
                    : "performances";
                onChangeAudienceFilter(next);
                if (isNoProductFilter) {
                  onChangeFilters({ ...filters, product: "" });
                }
              }}
            >
              לקוחות הופעות
            </button>
            <button
              type="button"
              className={
                audienceFilter === "students" && !isNoProductFilter
                  ? "filter-chip active"
                  : "filter-chip"
              }
              aria-pressed={audienceFilter === "students" && !isNoProductFilter}
              onClick={() => {
                const next =
                  audienceFilter === "students" && !isNoProductFilter ? "all" : "students";
                onChangeAudienceFilter(next);
                if (isNoProductFilter) {
                  onChangeFilters({ ...filters, product: "" });
                }
              }}
            >
              תלמידי פיתוח קול
            </button>
            {workspaceTab === "all" && (
              <>
                <button
                  type="button"
                  className={
                    audienceFilter === "missing_next_lesson" && !isNoProductFilter
                      ? "filter-chip active filter-chip-warn"
                      : "filter-chip filter-chip-warn"
                  }
                  aria-pressed={audienceFilter === "missing_next_lesson" && !isNoProductFilter}
                  onClick={() => {
                    const next =
                      audienceFilter === "missing_next_lesson" && !isNoProductFilter
                        ? "all"
                        : "missing_next_lesson";
                    onChangeAudienceFilter(next);
                    if (isNoProductFilter) {
                      onChangeFilters({ ...filters, product: "" });
                    }
                  }}
                >
                  <span>ללא שיעור הבא</span>
                  {missingNextLessonCount > 0 && (
                    <span className="chip-count tabular-nums">{missingNextLessonCount}</span>
                  )}
                </button>
                {(noProductsCount > 0 || isNoProductFilter) && (
                  <button
                    type="button"
                    className={
                      isNoProductFilter
                        ? "filter-chip active filter-chip-warn"
                        : "filter-chip filter-chip-warn"
                    }
                    aria-pressed={isNoProductFilter}
                    onClick={() => {
                      if (isNoProductFilter) {
                        onChangeFilters({ ...filters, product: "" });
                      } else {
                        onChangeAudienceFilter("all");
                        onChangeFilters({ ...filters, product: NO_PRODUCT_FILTER });
                      }
                    }}
                  >
                    <span>ללא מוצר</span>
                    {noProductsCount > 0 && (
                      <span className="chip-count tabular-nums">{noProductsCount}</span>
                    )}
                  </button>
                )}
              </>
            )}
          </div>
        )}

        <div className="workspace-meta-controls">
          {isBalancesTab && balancesMonth && onChangeBalancesMonth && (
            <div className="balances-month-nav" role="group" aria-label="בחירת חודש ליתרות">
              <button
                type="button"
                className="ghost icon-btn balances-month-btn"
                aria-label="חודש קודם"
                title="חודש קודם"
                onClick={() => onChangeBalancesMonth(shiftMonthIso(balancesMonth, -1))}
              >
                <Icon name="chevron-right" size={16} />
              </button>
              <span className="balances-month-label tabular-nums">{balancesMonthLabel}</span>
              <button
                type="button"
                className="ghost icon-btn balances-month-btn"
                aria-label="חודש הבא"
                title="חודש הבא"
                onClick={() => onChangeBalancesMonth(shiftMonthIso(balancesMonth, 1))}
              >
                <Icon name="chevron-left" size={16} />
              </button>
              {currentMonth && balancesMonth !== currentMonth && (
                <button
                  type="button"
                  className="ghost btn-sm balances-month-today-btn"
                  onClick={() => onChangeBalancesMonth(currentMonth)}
                >
                  החודש
                </button>
              )}
            </div>
          )}

          {workspaceTab === "all" && (
            <div className="more-filters-wrap" ref={moreFiltersRef}>
              <button
                id="moreFiltersBtn"
                type="button"
                className={
                  moreFiltersOpen || extraFiltersCount > 0
                    ? "ghost more-filters-btn has-active"
                    : "ghost more-filters-btn"
                }
                aria-expanded={moreFiltersOpen}
                aria-controls="moreFiltersPopover"
                onClick={() => setMoreFiltersOpen((v) => !v)}
              >
                <Icon name="sliders" size={14} />
                <span>סינון נוסף</span>
                {extraFiltersCount > 0 && (
                  <span className="filter-badge-count tabular-nums">{extraFiltersCount}</span>
                )}
              </button>

              {moreFiltersOpen && (
                <div
                  id="moreFiltersPopover"
                  className="more-filters-popover"
                  role="dialog"
                  aria-label="אפשרויות סינון נוספות"
                >
                  <div className="more-filters-section">
                    <span className="more-filters-label">סטטוס</span>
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
                  </div>

                  <div className="more-filters-section">
                    <label className="more-filters-label" htmlFor="filterProduct">
                      מופע או שיעור
                    </label>
                    <select
                      id="filterProduct"
                      value={filters.product}
                      onChange={(e) => {
                        const nextProduct = e.target.value;
                        if (
                          nextProduct === NO_PRODUCT_FILTER &&
                          onChangeAudienceFilter &&
                          audienceFilter !== "all"
                        ) {
                          onChangeAudienceFilter("all");
                        }
                        onChangeFilters({ ...filters, product: nextProduct });
                      }}
                    >
                      <option value="">כל המופעים והשיעורים</option>
                      <option value={NO_PRODUCT_FILTER}>ללא מוצר משויך</option>
                      {productEntries.map(([key, prod]) => (
                        <option key={key} value={key}>
                          {prod.title}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="more-filters-footer">
                    {extraFiltersCount > 0 && (
                      <button
                        type="button"
                        className="ghost btn-sm"
                        onClick={() => onChangeFilters({ ...filters, status: "", product: "" })}
                      >
                        נקה סטטוס ומופע
                      </button>
                    )}
                    <button
                      type="button"
                      className="primary btn-sm"
                      onClick={() => setMoreFiltersOpen(false)}
                    >
                      סיום
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {!isBalancesTab && (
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
          )}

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

      {(isGlobalSearchActive || showArchiveMatchesHint || activeStatusLabel || activeProductLabel) && (
        <div className="workspace-active-bar" role="status" aria-live="polite">
          {isGlobalSearchActive && (
            <span className="search-scope-pill">
              <Icon name="search" size={12} />
              <span>מחפש בכל הלקוחות והתלמידים הפעילים</span>
            </span>
          )}
          {showArchiveMatchesHint && onJumpToArchiveSearch && (
            <button
              type="button"
              className="link-inline archive-search-hint-btn"
              onClick={onJumpToArchiveSearch}
            >
              נמצאו גם {archivedSearchMatchesCount} בארכיון — הצג
            </button>
          )}
          {activeStatusLabel && (
            <span className="active-filter-tag">
              <span>סטטוס: {activeStatusLabel}</span>
              <button
                type="button"
                aria-label="הסר סינון סטטוס"
                onClick={() => onChangeFilters({ ...filters, status: "" })}
              >
                <Icon name="x" size={12} />
              </button>
            </span>
          )}
          {activeProductLabel && (
            <span className="active-filter-tag">
              <span>
                {isNoProductFilter ? activeProductLabel : `מופע: ${activeProductLabel}`}
              </span>
              <button
                type="button"
                aria-label="הסר סינון מופע"
                onClick={() => onChangeFilters({ ...filters, product: "" })}
              >
                <Icon name="x" size={12} />
              </button>
            </span>
          )}
        </div>
      )}
    </section>
  );
}
