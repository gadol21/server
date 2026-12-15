import type { NextContactFilter, SortDir, SortKey, TableFilters } from "./filters.js";

export type WorkspaceTab = "today" | "all" | "archive";

export interface WorkspaceUrlState {
  filters: TableFilters;
  sortKey: SortKey;
  sortDir: SortDir;
  drawerCustomerId: number | null;
  tab?: WorkspaceTab;
}

const VALID_TABS = new Set<WorkspaceTab>(["today", "all", "archive"]);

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
  };
}

export function buildWorkspaceUrlSearch(state: WorkspaceUrlState): string {
  const params = new URLSearchParams();
  if (state.tab && state.tab !== "all") params.set("view", state.tab);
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
