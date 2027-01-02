import type { BalancesDateMode } from "./customerBalances.js";
import { isValidIsoDate } from "./dateUtils.js";
import type { NextContactFilter, SortDir, SortKey, TableFilters } from "./filters.js";

export type WorkspaceTab = "today" | "all" | "balances" | "archive";
export type AppSection = "customers" | "performances" | "settings";
export type PerformanceViewMode = "calendar" | "week" | "list";
export type SettingsSection =
  | "general"
  | "templates"
  | "email"
  | "notifications"
  | "products"
  | "statuses";

export interface WorkspaceUrlState {
  filters: TableFilters;
  sortKey: SortKey;
  sortDir: SortDir;
  drawerCustomerId: number | null;
  tab?: WorkspaceTab;
  section?: AppSection;
  settingsTab?: SettingsSection;
  month?: string;
  week?: string;
  perfView?: PerformanceViewMode;
  balancesMode?: BalancesDateMode;
}

const VALID_TABS = new Set<WorkspaceTab>(["today", "all", "balances", "archive"]);
const VALID_SECTIONS = new Set<AppSection>(["customers", "performances", "settings"]);
const VALID_SETTINGS_TABS = new Set<SettingsSection>([
  "general",
  "templates",
  "email",
  "notifications",
  "products",
  "statuses",
]);
const VALID_PERF_VIEWS = new Set<PerformanceViewMode>(["calendar", "week", "list"]);
const VALID_BALANCES_MODES = new Set<BalancesDateMode>(["due_date", "event_date"]);
const MONTH_PARAM_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

const VALID_NEXT_CONTACT = new Set<NextContactFilter>([
  "",
  "overdue_today",
  "today",
  "week",
  "scheduled",
  "none",
]);

const VALID_SORT_KEYS = new Set<SortKey>([
  "full_name",
  "next_contact_date",
  "status",
  "created_at",
]);

export const DEFAULT_SORT_KEY: SortKey = "next_contact_date";
export const DEFAULT_SORT_DIR: SortDir = "asc";

export function readWorkspaceUrlState(search: string): WorkspaceUrlState {
  const params = new URLSearchParams(search);

  const rawWhen = params.get("when") ?? "";
  const nextContact: NextContactFilter = VALID_NEXT_CONTACT.has(rawWhen as NextContactFilter)
    ? (rawWhen as NextContactFilter)
    : "";

  const rawSort = params.get("sort") ?? "";
  const sortKey: SortKey = VALID_SORT_KEYS.has(rawSort as SortKey)
    ? (rawSort as SortKey)
    : DEFAULT_SORT_KEY;

  const rawDir = params.get("dir");
  const sortDir: SortDir = rawDir === "desc" || rawDir === "asc" ? rawDir : DEFAULT_SORT_DIR;

  const rawCustomer = params.get("customer");
  let drawerCustomerId: number | null = null;
  if (rawCustomer && /^\d+$/.test(rawCustomer)) {
    const parsed = Number(rawCustomer);
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      drawerCustomerId = parsed;
    }
  }

  const rawTab = params.get("view") ?? "";
  const tab: WorkspaceTab | undefined = VALID_TABS.has(rawTab as WorkspaceTab)
    ? (rawTab as WorkspaceTab)
    : undefined;

  const rawSection = params.get("section") ?? "";
  const section: AppSection | undefined = VALID_SECTIONS.has(rawSection as AppSection)
    ? (rawSection as AppSection)
    : undefined;

  const rawSettingsTab = params.get("stab") ?? "";
  const settingsTab: SettingsSection | undefined = VALID_SETTINGS_TABS.has(
    rawSettingsTab as SettingsSection,
  )
    ? (rawSettingsTab as SettingsSection)
    : undefined;

  const rawMonth = params.get("month") ?? "";
  const month: string | undefined = MONTH_PARAM_RE.test(rawMonth) ? rawMonth : undefined;

  const rawWeek = params.get("week") ?? "";
  const week: string | undefined = isValidIsoDate(rawWeek) ? rawWeek : undefined;

  const rawPerfView = params.get("pview") ?? "";
  const perfView: PerformanceViewMode | undefined = VALID_PERF_VIEWS.has(
    rawPerfView as PerformanceViewMode,
  )
    ? (rawPerfView as PerformanceViewMode)
    : undefined;

  const rawBalancesMode = params.get("bmode") ?? "";
  const balancesMode: BalancesDateMode | undefined = VALID_BALANCES_MODES.has(
    rawBalancesMode as BalancesDateMode,
  )
    ? (rawBalancesMode as BalancesDateMode)
    : undefined;

  return {
    filters: {
      name: params.get("q") ?? "",
      phone: "",
      email: "",
      nextContact,
      status: params.get("status") ?? "",
      product: params.get("product") ?? "",
    },
    sortKey,
    sortDir,
    drawerCustomerId,
    ...(tab ? { tab } : {}),
    ...(section ? { section } : {}),
    ...(settingsTab ? { settingsTab } : {}),
    ...(month ? { month } : {}),
    ...(week ? { week } : {}),
    ...(perfView ? { perfView } : {}),
    ...(balancesMode ? { balancesMode } : {}),
  };
}

export function buildWorkspaceUrlSearch(state: WorkspaceUrlState): string {
  const params = new URLSearchParams();
  if (state.section === "performances") {
    params.set("section", "performances");
    if (state.perfView === "week") {
      if (state.week) params.set("week", state.week);
      params.set("pview", "week");
    } else {
      if (state.month) params.set("month", state.month);
      if (state.perfView && state.perfView !== "calendar") params.set("pview", state.perfView);
    }
  } else if (state.section === "settings") {
    params.set("section", "settings");
    if (state.settingsTab && state.settingsTab !== "general") {
      params.set("stab", state.settingsTab);
    }
  }
  if (state.tab && state.tab !== "all") params.set("view", state.tab);
  if (
    state.section !== "performances" &&
    state.section !== "settings" &&
    state.tab === "balances"
  ) {
    if (state.month) params.set("month", state.month);
    if (state.balancesMode && state.balancesMode !== "due_date") {
      params.set("bmode", state.balancesMode);
    }
  }
  if (state.filters.name) params.set("q", state.filters.name);
  if (state.filters.nextContact) params.set("when", state.filters.nextContact);
  if (state.filters.status) params.set("status", state.filters.status);
  if (state.filters.product) params.set("product", state.filters.product);
  if (state.sortKey !== DEFAULT_SORT_KEY) params.set("sort", state.sortKey);
  if (state.sortDir !== DEFAULT_SORT_DIR) params.set("dir", state.sortDir);
  if (state.drawerCustomerId !== null) params.set("customer", String(state.drawerCustomerId));

  const qs = params.toString();
  return qs ? `?${qs}` : "";
}
