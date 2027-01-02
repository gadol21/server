import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { resolveCustomerContact } from "../shared/contact.js";
import { getRemainingBalanceIls } from "../shared/paymentBalance.js";
import {
  PAYMENT_REMINDER_SNOOZE_LABELS,
  type PaymentReminderSnoozePreset,
} from "../shared/paymentTerms.js";
import { findPendingReceiptsForCustomer } from "../shared/pendingReceipts.js";
import type {
  AppConfigSummary,
  AppStateResponse,
  CalendarLessonImportRecord,
  Customer,
  EventKind,
  GoogleCalendarSyncResult,
  NotificationItem,
  PaymentReminderItem,
  Performance,
  ProductConfig,
  RecurringLessonSeries,
  SumitReceiptRecord,
} from "../shared/types.js";
import { AuthRequiredError, api, getErrorMessage } from "./api.js";
import { CalendarLessonImportsDialog } from "./components/CalendarLessonImportsDialog.js";
import { ConfirmProvider, useConfirm } from "./components/ConfirmDialog.js";
import { CustomerBalancesView } from "./components/CustomerBalancesView.js";
import { CustomerDrawer } from "./components/CustomerDrawer.js";
import { CustomerEditDialog } from "./components/CustomerEditDialog.js";
import { CustomerTable } from "./components/CustomerTable.js";
import { EmailPreviewDialog } from "./components/EmailPreviewDialog.js";
import { FilterToolbar, type AudienceFilter } from "./components/FilterToolbar.js";
import { Header } from "./components/Header.js";
import { HelpDialog } from "./components/HelpDialog.js";
import { Icon } from "./components/Icon.js";
import { ImportDialog } from "./components/ImportDialog.js";
import { InboxSheet, countInboxItems } from "./components/InboxSheet.js";
import { InstallPwaDialog } from "./components/InstallPwaDialog.js";
import { PaymentRemindersStrip } from "./components/PaymentRemindersStrip.js";
import {
  PaymentWhatsappDialog,
  type PaymentWhatsappTarget,
} from "./components/PaymentWhatsappDialog.js";
import { PerformanceDialog } from "./components/PerformanceDialog.js";
import { PerformancesView } from "./components/PerformancesView.js";
import { SettingsView } from "./components/SettingsView.js";
import type { ManualReceiptPrefill } from "./components/ManualReceiptForm.js";
import {
  SumitDocumentDialog,
  type SumitDocumentTarget,
} from "./components/SumitDocumentDialog.js";
import { SumitReceiptsDialog } from "./components/SumitReceiptsDialog.js";
import { ToastProvider, useToast } from "./components/Toast.js";
import { WhatsappPreviewDialog } from "./components/WhatsappPreviewDialog.js";
import {
  computeMonthlyCustomerBalances,
  DEFAULT_BALANCES_DATE_MODE,
  filterCustomerBalanceRows,
  summarizeBalanceRows,
  type BalancesAudienceFilter,
  type BalancesDateMode,
} from "./customerBalances.js";
import {
  addLocalDaysIso,
  currentMonthIso,
  fmtDayMonth,
  localTodayIso,
  shiftDaysIso,
  startOfWeekSundayIso,
} from "./dateUtils.js";
import {
  EMPTY_FILTERS,
  filterAndSortCustomers,
  type SortDir,
  type SortKey,
  type TableFilters,
} from "./filters.js";
import {
  computePaymentDueDate,
  getEffectivePerformanceStatus,
  groupUnpaidOverdueEvents,
  isStudentMissingNextLesson,
  isVocalStudent,
} from "./performanceLabels.js";
import {
  parseSameOriginUrl,
  parseStartupParams,
  reauthenticate,
  registerLaunchQueueConsumer,
  registerServiceWorker,
  useOnlineStatus,
  usePwaInstall,
  type NewCustomerDraft,
} from "./pwa.js";
import {
  buildWorkspaceUrlSearch,
  readWorkspaceUrlState,
  type AppSection,
  type PerformanceViewMode,
  type SettingsSection,
  type WorkspaceTab,
} from "./urlState.js";

const DEFAULT_CONFIG: AppConfigSummary = {
  statuses: [],
  products: {},
  followup_days: 4,
  email_mode: "simulated",
  business_name: "CRM לקוחות",
};

const POLL_INTERVAL_MS = 30_000;

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function CrmWorkspace() {
  const toast = useToast();
  const confirm = useConfirm();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const perfSearchInputRef = useRef<HTMLInputElement>(null);

  const initialHrefRef = useRef<string | null>(null);
  if (initialHrefRef.current === null) {
    initialHrefRef.current = typeof window !== "undefined" ? window.location.href : "";
  }

  const initialStartupRef = useRef<ReturnType<typeof parseStartupParams> | null>(null);
  if (initialStartupRef.current === null) {
    initialStartupRef.current =
      typeof window !== "undefined"
        ? parseStartupParams(window.location.search)
        : parseStartupParams("");
  }
  const initialStartup = initialStartupRef.current;

  const initialUrlRef = useRef<ReturnType<typeof readWorkspaceUrlState> | null>(null);
  if (initialUrlRef.current === null) {
    initialUrlRef.current =
      typeof window !== "undefined"
        ? readWorkspaceUrlState(initialStartup.cleanedSearch)
        : readWorkspaceUrlState("");
  }
  const initialUrl = initialUrlRef.current;
  const hasExplicitInitialTabOrFilter = Boolean(
    initialUrl.tab ||
      initialUrl.filters.name ||
      initialUrl.filters.status ||
      initialUrl.filters.product ||
      initialUrl.filters.nextContact,
  );

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [performances, setPerformances] = useState<Performance[]>([]);
  const [recurringSeries, setRecurringSeries] = useState<RecurringLessonSeries[]>([]);
  const [paymentReminders, setPaymentReminders] = useState<PaymentReminderItem[]>([]);
  const [pendingSumitReceipts, setPendingSumitReceipts] = useState<SumitReceiptRecord[]>([]);
  const [pendingCalendarLessons, setPendingCalendarLessons] = useState<
    CalendarLessonImportRecord[]
  >([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [config, setConfig] = useState<AppConfigSummary>(DEFAULT_CONFIG);
  const [initialLoading, setInitialLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [installDialogOpen, setInstallDialogOpen] = useState(false);
  const [nowDate, setNowDate] = useState<Date>(() => new Date());
  const todayIso = useMemo(() => localTodayIso(nowDate), [nowDate]);

  const handlePwaInstalled = useCallback(() => {
    setInstallDialogOpen(false);
    toast("האפליקציה הותקנה בהצלחה ✓", "success");
  }, [toast]);
  const pwa = usePwaInstall(handlePwaInstalled);
  const isOnline = useOnlineStatus();
  const prevOnlineRef = useRef(isOnline);

  const [section, setSection] = useState<AppSection>(() => initialUrl.section ?? "customers");
  const [calendarMonth, setCalendarMonth] = useState<string>(
    () => initialUrl.month ?? currentMonthIso(localTodayIso()),
  );
  const [balancesMonth, setBalancesMonth] = useState<string>(
    () =>
      initialUrl.tab === "balances" && initialUrl.month
        ? initialUrl.month
        : currentMonthIso(localTodayIso()),
  );
  const [balancesDateMode, setBalancesDateMode] = useState<BalancesDateMode>(
    () => initialUrl.balancesMode ?? DEFAULT_BALANCES_DATE_MODE,
  );
  const [calendarWeekStart, setCalendarWeekStart] = useState<string>(() =>
    startOfWeekSundayIso(initialUrl.week ?? localTodayIso()),
  );
  const [perfView, setPerfView] = useState<PerformanceViewMode>(
    () => initialUrl.perfView ?? "calendar",
  );
  const [selectedCalendarDay, setSelectedCalendarDay] = useState<string | null>(null);

  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>(
    () => initialUrl.tab ?? (hasExplicitInitialTabOrFilter ? "all" : "today"),
  );
  const [audienceFilter, setAudienceFilter] = useState<AudienceFilter>("all");
  const [filters, setFilters] = useState<TableFilters>(() => initialUrl.filters);
  const [sortKey, setSortKey] = useState<SortKey>(() => initialUrl.sortKey);
  const [sortDir, setSortDir] = useState<SortDir>(() => initialUrl.sortDir);

  const [drawerCustomerId, setDrawerCustomerId] = useState<number | null>(
    () => initialUrl.drawerCustomerId,
  );
  const [timelineRefreshKey, setTimelineRefreshKey] = useState(0);
  const [createDialogOpen, setCreateDialogOpen] = useState(
    () => initialStartup.action === "new-customer",
  );
  const [createInitialDraft, setCreateInitialDraft] = useState<NewCustomerDraft | null>(() =>
    initialStartup.action === "new-customer" ? (initialStartup.customerDraft ?? null) : null,
  );
  const [performanceDialog, setPerformanceDialog] = useState<{
    open: boolean;
    performance: Performance | null;
    initialDate?: string | null;
    initialTime?: string | null;
    initialCustomerId?: number | null;
    initialEventKind?: EventKind;
  }>(() =>
    initialStartup.action === "new-performance"
      ? { open: true, performance: null, initialDate: localTodayIso() }
      : { open: false, performance: null },
  );
  const [sumitDialogOpen, setSumitDialogOpen] = useState(() => {
    if (typeof window === "undefined") return false;
    return new URLSearchParams(window.location.search).has("sumitReview");
  });
  const [manualReceiptPrefill, setManualReceiptPrefill] = useState<ManualReceiptPrefill | null>(
    null,
  );
  const [calendarLessonsDialogOpen, setCalendarLessonsDialogOpen] = useState(() => {
    if (typeof window === "undefined") return false;
    return new URLSearchParams(window.location.search).has("calendarReview");
  });
  const [emailPreviewCustomerId, setEmailPreviewCustomerId] = useState<number | null>(null);
  const [whatsappPreviewCustomerId, setWhatsappPreviewCustomerId] = useState<number | null>(null);
  const [paymentWhatsappTarget, setPaymentWhatsappTarget] =
    useState<PaymentWhatsappTarget | null>(null);
  const [sumitDocumentTarget, setSumitDocumentTarget] =
    useState<SumitDocumentTarget | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [inboxOpen, setInboxOpen] = useState(false);
  const [remindersOpen, setRemindersOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsSection>(
    () => initialUrl.settingsTab ?? "general",
  );
  const [returnSection, setReturnSection] = useState<"customers" | "performances">("customers");
  const settingsDirtyRef = useRef(false);
  const [runningFollowups, setRunningFollowups] = useState(false);
  const [syncingGoogleCalendar, setSyncingGoogleCalendar] = useState(false);
  const [updatingStatusId, setUpdatingStatusId] = useState<number | null>(null);
  const [snoozingId, setSnoozingId] = useState<number | null>(null);
  const [snoozingUnpaidCustomerId, setSnoozingUnpaidCustomerId] = useState<number | null>(null);
  const [markingPaidId, setMarkingPaidId] = useState<number | null>(null);

  const load = useCallback(async (isInitial = false) => {
    try {
      const data = await api<AppStateResponse>("GET", "/api/state");
      setCustomers(data.customers);
      setPerformances(data.performances ?? []);
      setRecurringSeries(data.recurring_series ?? []);
      setPaymentReminders(data.payment_reminders ?? []);
      setPendingSumitReceipts(data.pending_sumit_receipts ?? []);
      setPendingCalendarLessons(data.pending_calendar_lessons ?? []);
      setNotifications(data.notifications);
      setConfig(data.config);
      setNowDate(new Date());
      setLoadError(null);
      setAuthRequired(false);
    } catch (err) {
      if (err instanceof AuthRequiredError) {
        setAuthRequired(true);
      }
      if (isInitial) {
        const msg = getErrorMessage(err);
        setLoadError(msg);
        toast(msg, "error");
      } else {
        throw err;
      }
    } finally {
      if (isInitial) {
        setInitialLoading(false);
      }
    }
  }, [toast]);

  useEffect(() => {
    void load(true);
  }, [load]);

  const handlePushNavigate = useCallback(
    (rawUrl: string) => {
      try {
        const parsed = new URL(rawUrl, window.location.origin);
        const params = new URLSearchParams(parsed.search);
        const urlState = readWorkspaceUrlState(parsed.search);

        if (urlState.section === "settings") {
          setSection("settings");
          setSettingsTab(urlState.settingsTab ?? "notifications");
          setDrawerCustomerId(null);
          setSumitDialogOpen(false);
          setCalendarLessonsDialogOpen(false);
        } else if (urlState.section === "performances") {
          setSection("performances");
          if (urlState.perfView) setPerfView(urlState.perfView);
          if (urlState.month) setCalendarMonth(urlState.month);
          if (urlState.week) setCalendarWeekStart(startOfWeekSundayIso(urlState.week));
          setDrawerCustomerId(urlState.drawerCustomerId);
          setSumitDialogOpen(false);
          setCalendarLessonsDialogOpen(params.has("calendarReview"));
        } else {
          setSection("customers");
          if (urlState.tab) setWorkspaceTab(urlState.tab);
          if (urlState.tab === "balances" && urlState.month) {
            setBalancesMonth(urlState.month);
          }
          setDrawerCustomerId(urlState.drawerCustomerId);
          setSumitDialogOpen(params.has("sumitReview"));
          setCalendarLessonsDialogOpen(params.has("calendarReview"));
        }
        void load().catch(() => {});
      } catch {
        // Ignore malformed navigation URL
      }
    },
    [load],
  );

  const handleLaunchUrl = useCallback(
    (rawUrl: string) => {
      const parsed = parseSameOriginUrl(rawUrl);
      if (!parsed || !parsed.search) return;

      const startup = parseStartupParams(parsed.search);
      if (startup.action === "new-customer") {
        setSection("customers");
        setDrawerCustomerId(null);
        setSumitDialogOpen(false);
        setCalendarLessonsDialogOpen(false);
        setCreateInitialDraft(startup.customerDraft ? { ...startup.customerDraft } : null);
        setCreateDialogOpen(true);
        void load().catch(() => {});
        return;
      }
      if (startup.action === "new-performance") {
        setPerformanceDialog({ open: true, performance: null, initialDate: localTodayIso() });
        void load().catch(() => {});
        return;
      }
      if (startup.cleanedSearch) {
        handlePushNavigate(`${parsed.pathname}${startup.cleanedSearch}${parsed.hash}`);
      }
    },
    [handlePushNavigate, load],
  );

  // Register PWA service worker for app-shell caching, push navigation, and update/reauth notifications
  useEffect(() => {
    return registerServiceWorker({
      onUpdateAvailable: () => setUpdateAvailable(true),
      onAuthRequired: () => setAuthRequired(true),
      onPushNavigate: handlePushNavigate,
    });
  }, [handlePushNavigate]);

  // Handle link capturing & shortcuts in an existing PWA window (Launch Handler API)
  useEffect(() => {
    return registerLaunchQueueConsumer(handleLaunchUrl, initialHrefRef.current ?? undefined);
  }, [handleLaunchUrl]);

  // Automatically refresh data once connectivity returns after being offline
  useEffect(() => {
    if (!prevOnlineRef.current && isOnline) {
      void load().catch(() => {});
    }
    prevOnlineRef.current = isOnline;
  }, [isOnline, load]);

  const handleInstallPwa = useCallback(async () => {
    if (pwa.canPromptInstall) {
      const outcome = await pwa.promptInstall();
      if (outcome === "unavailable") {
        setInstallDialogOpen(true);
      }
      return;
    }
    setInstallDialogOpen(true);
  }, [pwa]);

  // Dynamic browser tab title anchored to business name & active section
  useEffect(() => {
    if (typeof document === "undefined") return;
    const biz = config.business_name.trim();
    if (section === "performances") {
      document.title = biz && biz !== "CRM לקוחות" ? `${biz} – לוח הופעות` : "לוח הופעות";
    } else if (section === "settings") {
      document.title = biz && biz !== "CRM לקוחות" ? `${biz} – הגדרות` : "הגדרות";
    } else {
      document.title = biz && biz !== "CRM לקוחות" ? `${biz} – יומן לקוחות ומופעים` : "CRM לקוחות";
    }
  }, [config.business_name, section]);

  // Keep workspace section, tab, calendar state, filters, sort, and open drawer ID synced to URL query string
  useEffect(() => {
    if (typeof window === "undefined") return;
    const currentWeekStart = startOfWeekSundayIso(todayIso);
    const activeMonth = section === "performances" ? calendarMonth : balancesMonth;
    const nextSearch = buildWorkspaceUrlSearch({
      section,
      settingsTab: section === "settings" ? settingsTab : undefined,
      month: activeMonth !== currentMonthIso(todayIso) ? activeMonth : undefined,
      week: calendarWeekStart !== currentWeekStart ? calendarWeekStart : undefined,
      perfView,
      balancesMode: balancesDateMode,
      tab: workspaceTab,
      filters,
      sortKey,
      sortDir,
      drawerCustomerId,
    });
    if (window.location.search !== nextSearch) {
      const nextUrl = `${window.location.pathname}${nextSearch}${window.location.hash}`;
      window.history.replaceState(null, "", nextUrl);
    }
  }, [
    section,
    settingsTab,
    calendarMonth,
    balancesMonth,
    balancesDateMode,
    calendarWeekStart,
    todayIso,
    perfView,
    workspaceTab,
    filters,
    sortKey,
    sortDir,
    drawerCustomerId,
  ]);

  // Clear stale deep-linked customer ID if it does not exist after initial load
  useEffect(() => {
    if (initialLoading || loadError || drawerCustomerId === null) return;
    if (!customers.some((c) => c.id === drawerCustomerId)) {
      setDrawerCustomerId(null);
    }
  }, [customers, drawerCustomerId, initialLoading, loadError]);

  const anyModalOpen =
    drawerCustomerId !== null ||
    createDialogOpen ||
    performanceDialog.open ||
    sumitDialogOpen ||
    calendarLessonsDialogOpen ||
    emailPreviewCustomerId !== null ||
    whatsappPreviewCustomerId !== null ||
    paymentWhatsappTarget !== null ||
    importOpen ||
    helpOpen ||
    inboxOpen ||
    installDialogOpen ||
    section === "settings";

  // Background polling & clock refresh every 30s (advances nowDate so newly ended unpaid lessons appear automatically)
  useEffect(() => {
    const id = window.setInterval(() => {
      setNowDate(new Date());
      if (anyModalOpen) return;
      void load().catch(() => {});
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [anyModalOpen, load]);

  // Quiet global keyboard shortcuts: `/` search, `n` new customer/performance
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (anyModalOpen) return;
      if (isEditableElement(e.target)) return;

      if (e.key === "/") {
        e.preventDefault();
        if (section === "performances") {
          perfSearchInputRef.current?.focus();
        } else {
          searchInputRef.current?.focus();
        }
      } else if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        if (section === "performances") {
          setPerformanceDialog({ open: true, performance: null, initialDate: todayIso });
        } else {
          setCreateDialogOpen(true);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [anyModalOpen, section, todayIso]);

  const upcomingEndIso = useMemo(() => addLocalDaysIso(14), [todayIso]);

  const upcomingPerformances = useMemo(
    () =>
      performances
        .filter(
          (p) =>
            getEffectivePerformanceStatus(p, nowDate, todayIso) === "scheduled" &&
            p.event_date >= todayIso &&
            p.event_date <= upcomingEndIso,
        )
        .sort((a, b) => a.event_date.localeCompare(b.event_date)),
    [nowDate, performances, todayIso, upcomingEndIso],
  );

  const drawerPerformances = useMemo(
    () =>
      drawerCustomerId !== null
        ? performances.filter((p) => p.customer_id === drawerCustomerId)
        : [],
    [drawerCustomerId, performances],
  );

  const drawerRecurringSeries = useMemo(
    () =>
      drawerCustomerId !== null
        ? recurringSeries.filter((s) => s.customer_id === drawerCustomerId)
        : [],
    [drawerCustomerId, recurringSeries],
  );

  const pendingReceiptsByCustomerId = useMemo(() => {
    const map = new Map<number, SumitReceiptRecord[]>();
    if (pendingSumitReceipts.length === 0) return map;
    for (const c of customers) {
      const matches = findPendingReceiptsForCustomer(pendingSumitReceipts, c);
      if (matches.length > 0) {
        map.set(c.id, matches);
      }
    }
    return map;
  }, [customers, pendingSumitReceipts]);

  const unpaidLessonsByCustomerId = useMemo(
    () => groupUnpaidOverdueEvents(performances, nowDate, todayIso),
    [performances, nowDate, todayIso],
  );

  // Partition customers into Today (due/overdue calls + overdue unpaid lessons/performances), Active, and Archive
  const { dueCustomers, activeCustomers, archivedCustomers, unpaidVocalStudentsCount } = useMemo(() => {
    const active: Customer[] = [];
    const archived: Customer[] = [];
    const due: Customer[] = [];
    let unpaidCount = 0;
    for (const c of customers) {
      if (c.status === "irrelevant") {
        archived.push(c);
      } else {
        active.push(c);
        const hasDueCall = Boolean(c.next_contact_date) && c.next_contact_date! <= todayIso;
        const hasUnpaidLesson = unpaidLessonsByCustomerId.has(c.id);
        if (hasUnpaidLesson) {
          unpaidCount += 1;
        }
        if (hasDueCall || hasUnpaidLesson) {
          due.push(c);
        }
      }
    }
    return {
      dueCustomers: due,
      activeCustomers: active,
      archivedCustomers: archived,
      unpaidVocalStudentsCount: unpaidCount,
    };
  }, [customers, todayIso, unpaidLessonsByCustomerId]);

  const missingNextLessonCount = useMemo(
    () =>
      activeCustomers.filter((c) =>
        isStudentMissingNextLesson(c, performances, config.products, todayIso),
      ).length,
    [activeCustomers, config.products, performances, todayIso],
  );

  const noProductsCount = useMemo(
    () => activeCustomers.filter((c) => c.products.length === 0).length,
    [activeCustomers],
  );

  const isGlobalSearchActive = workspaceTab === "today" && Boolean(filters.name.trim());

  const tabCohort = useMemo(() => {
    if (workspaceTab === "today") {
      return isGlobalSearchActive ? activeCustomers : dueCustomers;
    }
    if (workspaceTab === "archive") return archivedCustomers;
    return activeCustomers;
  }, [workspaceTab, isGlobalSearchActive, dueCustomers, activeCustomers, archivedCustomers]);

  const statusLabels = useMemo(() => {
    const map: Record<string, string> = {};
    for (const s of config.statuses) {
      map[s.key] = s.label;
    }
    return map;
  }, [config.statuses]);

  const weekEndIso = useMemo(() => addLocalDaysIso(6, nowDate), [nowDate]);

  const todayUrgencyDateByCustomerId = useMemo(() => {
    const map = new Map<number, string>();
    for (const c of dueCustomers) {
      const dueContact =
        c.next_contact_date && c.next_contact_date <= todayIso ? c.next_contact_date : null;
      const oldestUnpaidEvent = unpaidLessonsByCustomerId.get(c.id)?.[0] ?? null;
      const oldestUnpaid = oldestUnpaidEvent
        ? computePaymentDueDate(oldestUnpaidEvent.event_date, oldestUnpaidEvent.payment_terms)
        : null;
      if (dueContact && oldestUnpaid) {
        map.set(c.id, dueContact <= oldestUnpaid ? dueContact : oldestUnpaid);
      } else if (dueContact) {
        map.set(c.id, dueContact);
      } else if (oldestUnpaid) {
        map.set(c.id, oldestUnpaid);
      }
    }
    return map;
  }, [dueCustomers, todayIso, unpaidLessonsByCustomerId]);

  // Day-before ("מחר") reminders have no overdue row in Today yet, so they appear in the top strip.
  // Post-due ("after") reminders are consolidated directly into each customer's overdue row in Today.
  const beforePaymentReminders = useMemo(
    () => paymentReminders.filter((r) => r.phase === "before"),
    [paymentReminders],
  );

  const afterPaymentReminderByPerfId = useMemo(() => {
    const map = new Map<number, PaymentReminderItem>();
    for (const r of paymentReminders) {
      if (r.phase === "after") {
        map.set(r.performance_id, r);
      }
    }
    return map;
  }, [paymentReminders]);

  const archivedSearchMatchesCount = useMemo(() => {
    if (workspaceTab === "archive" || !filters.name.trim()) return 0;
    return filterAndSortCustomers(
      archivedCustomers,
      { ...EMPTY_FILTERS, name: filters.name },
      { key: sortKey, dir: sortDir },
      statusLabels,
      todayIso,
      weekEndIso,
    ).length;
  }, [
    workspaceTab,
    filters.name,
    archivedCustomers,
    sortKey,
    sortDir,
    statusLabels,
    todayIso,
    weekEndIso,
  ]);

  const visibleCustomers = useMemo(() => {
    const audienceFiltered =
      workspaceTab !== "all" || audienceFilter === "all"
        ? tabCohort
        : tabCohort.filter((c) => {
            if (audienceFilter === "students") {
              return isVocalStudent(c, config.products);
            }
            if (audienceFilter === "performances") {
              return !isVocalStudent(c, config.products);
            }
            return isStudentMissingNextLesson(c, performances, config.products, todayIso);
          });

    // Inside Today/Archive tabs, status/nextContact sub-filters don't hide items unexpectedly
    const effectiveFilters: TableFilters =
      workspaceTab === "all"
        ? filters
        : { ...EMPTY_FILTERS, name: filters.name };
    return filterAndSortCustomers(
      audienceFiltered,
      effectiveFilters,
      { key: sortKey, dir: sortDir },
      statusLabels,
      todayIso,
      weekEndIso,
      workspaceTab === "today" && !isGlobalSearchActive
        ? todayUrgencyDateByCustomerId
        : undefined,
    );
  }, [
    tabCohort,
    workspaceTab,
    isGlobalSearchActive,
    audienceFilter,
    config.products,
    performances,
    filters,
    sortKey,
    sortDir,
    statusLabels,
    todayIso,
    weekEndIso,
    todayUrgencyDateByCustomerId,
  ]);

  const monthlyBalancesSummary = useMemo(
    () =>
      computeMonthlyCustomerBalances(
        customers,
        performances,
        config.products,
        balancesMonth,
        nowDate,
        todayIso,
        balancesDateMode,
      ),
    [customers, performances, config.products, balancesMonth, nowDate, todayIso, balancesDateMode],
  );

  const balancesAudience: BalancesAudienceFilter =
    audienceFilter === "students" || audienceFilter === "performances" ? audienceFilter : "all";

  const visibleBalanceRows = useMemo(
    () =>
      filterCustomerBalanceRows(
        monthlyBalancesSummary.rows,
        filters.name,
        balancesAudience,
        config.products,
      ),
    [monthlyBalancesSummary.rows, filters.name, balancesAudience, config.products],
  );

  const visibleBalanceTotals = useMemo(
    () => summarizeBalanceRows(visibleBalanceRows),
    [visibleBalanceRows],
  );

  const drawerCustomer = useMemo(
    () =>
      drawerCustomerId !== null
        ? customers.find((c) => c.id === drawerCustomerId) ?? null
        : null,
    [customers, drawerCustomerId],
  );

  const drawerNavCustomerIds = useMemo(
    () =>
      workspaceTab === "balances"
        ? visibleBalanceRows.map((row) => row.customerId)
        : visibleCustomers.map((c) => c.id),
    [visibleBalanceRows, visibleCustomers, workspaceTab],
  );

  const drawerIndex = useMemo(
    () => (drawerCustomerId !== null ? drawerNavCustomerIds.indexOf(drawerCustomerId) : -1),
    [drawerCustomerId, drawerNavCustomerIds],
  );

  const drawerPosition = useMemo(
    () =>
      drawerIndex >= 0 && drawerNavCustomerIds.length > 1
        ? { index: drawerIndex, total: drawerNavCustomerIds.length }
        : null,
    [drawerIndex, drawerNavCustomerIds.length],
  );

  const handleNavigatePrev = useCallback(() => {
    if (drawerIndex > 0) {
      const prevId = drawerNavCustomerIds[drawerIndex - 1];
      if (prevId !== undefined) setDrawerCustomerId(prevId);
    }
  }, [drawerIndex, drawerNavCustomerIds]);

  const handleNavigateNext = useCallback(() => {
    if (drawerIndex >= 0 && drawerIndex < drawerNavCustomerIds.length - 1) {
      const nextId = drawerNavCustomerIds[drawerIndex + 1];
      if (nextId !== undefined) setDrawerCustomerId(nextId);
    }
  }, [drawerIndex, drawerNavCustomerIds]);

  const statusUsageCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const c of customers) {
      counts[c.status] = (counts[c.status] ?? 0) + 1;
    }
    return counts;
  }, [customers]);

  const productUsageCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const c of customers) {
      for (const p of c.products) {
        counts[p] = (counts[p] ?? 0) + 1;
      }
    }
    return counts;
  }, [customers]);

  const handleSelectWorkspaceTab = (nextTab: WorkspaceTab) => {
    setWorkspaceTab(nextTab);
    if (nextTab === "balances") {
      setAudienceFilter((prev) =>
        prev === "students" || prev === "performances" ? prev : "all",
      );
      setFilters((prev) => ({ ...prev, status: "", product: "", nextContact: "" }));
    } else if (nextTab !== "all") {
      setAudienceFilter("all");
      setFilters((prev) => ({ ...prev, status: "", product: "", nextContact: "" }));
    }
  };

  const handleClearFilters = () => {
    setAudienceFilter("all");
    setFilters(EMPTY_FILTERS);
    if (workspaceTab !== "all" && workspaceTab !== "balances") {
      setWorkspaceTab("all");
    }
  };

  const handleDismissNotification = async (id: number) => {
    try {
      await api("POST", "/api/notifications/read", { id });
      setNotifications((prev) => prev.filter((n) => n.id !== id));
    } catch (err) {
      toast(getErrorMessage(err), "error");
    }
  };

  const handleDismissAllNotifications = async () => {
    try {
      await api("POST", "/api/notifications/read", {});
      setNotifications([]);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    }
  };

  const handleRunFollowups = async () => {
    if (runningFollowups) return;
    const nowIso = new Date().toISOString();
    const dueEmailCount = customers.filter(
      (c) => Boolean(c.followup_due_at) && c.followup_due_at! <= nowIso,
    ).length;
    const isReal = config.email_mode === "real";
    const ok = await confirm({
      title: "בדיקת מיילי מעקב אוטומטיים",
      message:
        dueEmailCount > 0
          ? isReal
            ? `לשלוח עכשיו מיילי מעקב ל-${dueEmailCount} לקוחות שהגיע מועדם?`
            : `להריץ בדיקת מעקבים עבור ${dueEmailCount} לקוחות (מצב תרגול)?`
          : "להריץ בדיקה עכשיו אם יש מיילי מעקב שהגיע זמנם?",
      details: isReal
        ? "מיילים אמיתיים יישלחו ללקוחות שהגיע מועד המעקב שלהם."
        : "מצב תרגול פעיל – מיילים יירשמו בהיסטוריה ולא יישלחו בפועל.",
      confirmLabel: isReal ? "בדוק ושלח מעקבים" : "הרץ בדיקה (תרגול)",
    });
    if (!ok) return;

    setRunningFollowups(true);
    try {
      await api<{ ok: boolean }>("POST", "/api/run-followups");
      toast(
        isReal
          ? "בדיקת מיילי המעקב הושלמה"
          : "בדיקת מיילי המעקב הושלמה (מצב תרגול)",
        "success",
      );
      await load();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setRunningFollowups(false);
    }
  };

  const handleSyncGoogleCalendar = async (options?: { force?: boolean }) => {
    if (syncingGoogleCalendar) return;
    setSyncingGoogleCalendar(true);
    try {
      const res = await api<GoogleCalendarSyncResult>("POST", "/api/calendar/sync", {
        force: Boolean(options?.force),
      });
      await load();
      if (res.warning) {
        toast(res.warning, "error");
      } else {
        const parts: string[] = [];
        if ((res.pulled_created ?? 0) > 0) parts.push(`נוצרו ${res.pulled_created} אירועים מהיומן`);
        if ((res.pulled_pending_review ?? 0) > 0) {
          parts.push(`${res.pulled_pending_review} אירועים ממתינים להשלמה`);
        }
        if ((res.pulled_updated ?? 0) > 0) parts.push(`התקבלו ${res.pulled_updated} עדכונים מהיומן`);
        if ((res.pulled_canceled ?? 0) > 0) parts.push(`בוטלו ${res.pulled_canceled} מהיומן`);
        if ((res.pulled_blocked ?? 0) > 0) parts.push(`שוחזרו ${res.pulled_blocked} מוגנים`);
        if (res.created > 0) parts.push(`נוספו ${res.created}`);
        if (res.updated > 0) parts.push(`עודכנו ${res.updated}`);
        if (res.deleted > 0) parts.push(`הוסרו ${res.deleted}`);
        if (parts.length === 0) {
          toast("הכול מסונכרן עם יומן Google", "success");
        } else {
          toast(`יומן Google סונכרן: ${parts.join(" · ")}`, "success");
        }
      }
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSyncingGoogleCalendar(false);
    }
  };

  const handleOpenWhatsappPreview = async (id: number) => {
    const target = customers.find((c) => c.id === id);
    if (!target || !resolveCustomerContact(target).phone) {
      toast("ללקוח הזה אין מספר טלפון – הוסיפי בעריכה", "error");
      return;
    }
    setWhatsappPreviewCustomerId(id);
  };

  const handleWhatsappOpened = async (customerId: number) => {
    try {
      await load();
      if (drawerCustomerId === customerId) {
        setTimelineRefreshKey((k) => k + 1);
      }
    } catch (err) {
      toast(getErrorMessage(err), "error");
    }
  };

  const handleOpenEmailPreview = async (id: number) => {
    const target = customers.find((c) => c.id === id);
    if (!target || !resolveCustomerContact(target).email) {
      toast("ללקוח הזה אין כתובת מייל – הוסיפי בעריכה", "error");
      return;
    }
    setEmailPreviewCustomerId(id);
  };

  const handleEmailSent = async (customerId: number) => {
    await load();
    if (drawerCustomerId === customerId) {
      setTimelineRefreshKey((k) => k + 1);
    }
  };

  const handleStatusChange = async (id: number, nextStatus: string) => {
    const target = customers.find((c) => c.id === id);
    const prevStatus = target?.status;
    setUpdatingStatusId(id);
    try {
      await api("PUT", `/api/customers/${id}`, { status: nextStatus });
      await load();
      if (drawerCustomerId === id) {
        setTimelineRefreshKey((k) => k + 1);
      }
      const nextLabel = config.statuses.find((s) => s.key === nextStatus)?.label ?? nextStatus;
      toast(
        target
          ? `הסטטוס של ${target.full_name} עודכן ל"${nextLabel}"`
          : "הסטטוס עודכן",
        "success",
        prevStatus && prevStatus !== nextStatus
          ? {
              label: "בטל",
              onClick: async () => {
                await api("PUT", `/api/customers/${id}`, { status: prevStatus });
                await load();
                if (drawerCustomerId === id) {
                  setTimelineRefreshKey((k) => k + 1);
                }
                toast("השינוי בסטטוס בוטל");
              },
            }
          : undefined,
      );
    } catch (err) {
      toast(getErrorMessage(err), "error");
      await load().catch(() => {});
    } finally {
      setUpdatingStatusId(null);
    }
  };

  const handleSnoozeCustomer = async (id: number, days: number) => {
    const target = customers.find((c) => c.id === id);
    if (!target) return;
    const prevDate = target.next_contact_date;
    const nextDate = addLocalDaysIso(days);
    setSnoozingId(id);
    try {
      await api("PUT", `/api/customers/${id}`, { next_contact_date: nextDate });
      await load();
      if (drawerCustomerId === id) {
        setTimelineRefreshKey((k) => k + 1);
      }
      const label = days === 7 ? "שבוע" : `${days} ימים`;
      toast(`התזכורת ל${target.full_name} נדחתה ב-${label}`, "success", {
        label: "בטל",
        onClick: async () => {
          await api("PUT", `/api/customers/${id}`, { next_contact_date: prevDate });
          await load();
          if (drawerCustomerId === id) {
            setTimelineRefreshKey((k) => k + 1);
          }
          toast("התזכורת שוחזרה לתאריך הקודם");
        },
      });
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSnoozingId(null);
    }
  };

  const handleMarkLessonPaid = async (lesson: Performance) => {
    setMarkingPaidId(lesson.id);
    try {
      const updated = await api<{ sheet_warning?: string }>(
        "PUT",
        `/api/performances/${lesson.id}/payment`,
        {
          payment_status: "paid",
          payment_source: "manual",
        },
      );
      await load();
      if (drawerCustomerId === lesson.customer_id) {
        setTimelineRefreshKey((k) => k + 1);
      }
      const wasPartial = lesson.payment_status === "partially_paid";
      if (updated.sheet_warning) {
        toast(`${lesson.customer_name} סומן/ה כשולם ב-CRM, אך ${updated.sheet_warning}`, "error");
      } else {
        toast(
          config.income_sheet_configured
            ? `${lesson.customer_name} סומן/ה כשולם (עודכן גם באקסל הכנסות)`
            : `${lesson.customer_name} סומן/ה כשולם`,
          "success",
          wasPartial
            ? undefined
            : {
                label: "בטל",
                onClick: async () => {
                  try {
                    await api("PUT", `/api/performances/${lesson.id}/payment`, {
                      payment_status: "unpaid",
                      payment_source: "none",
                    });
                    await load();
                    if (drawerCustomerId === lesson.customer_id) {
                      setTimelineRefreshKey((k) => k + 1);
                    }
                    toast(`סימון התשלום של ${lesson.customer_name} בוטל`);
                  } catch (err) {
                    toast(getErrorMessage(err), "error");
                  }
                },
              },
        );
      }
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setMarkingPaidId(null);
    }
  };

  const handleSnoozeUnpaidEvents = async (
    customerId: number,
    events: readonly Performance[],
    preset: PaymentReminderSnoozePreset,
    untilIso: string,
  ) => {
    if (events.length === 0) return;
    const target = customers.find((c) => c.id === customerId);
    const displayName = target?.full_name ?? events[0]?.customer_name ?? "";
    const previousStates = events.map((ev) => ({
      id: ev.id,
      prevUntil: ev.payment_reminder_snoozed_until ?? null,
    }));
    setSnoozingUnpaidCustomerId(customerId);
    try {
      await Promise.all(
        events.map((ev) =>
          api("POST", `/api/payment-reminders/${ev.id}/snooze`, { until: untilIso }),
        ),
      );
      await load();
      if (drawerCustomerId === customerId) {
        setTimelineRefreshKey((k) => k + 1);
      }
      const presetLabel = PAYMENT_REMINDER_SNOOZE_LABELS[preset];
      toast(
        events.length === 1
          ? `תזכורת התשלום ל${displayName} נדחתה ${presetLabel} (${fmtDayMonth(untilIso)})`
          : `תזכורות התשלום ל${displayName} (${events.length}) נדחו ${presetLabel} (${fmtDayMonth(untilIso)})`,
        "success",
        {
          label: "בטל",
          onClick: async () => {
            try {
              await Promise.all(
                previousStates.map(({ id, prevUntil }) =>
                  api("POST", `/api/payment-reminders/${id}/snooze`, { until: prevUntil }),
                ),
              );
              await load();
              if (drawerCustomerId === customerId) {
                setTimelineRefreshKey((k) => k + 1);
              }
              toast(`דחיית תזכורת התשלום ל${displayName} בוטלה`);
            } catch (err) {
              toast(getErrorMessage(err), "error");
            }
          },
        },
      );
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSnoozingUnpaidCustomerId(null);
    }
  };

  const handleProductAdded = (product: ProductConfig) => {
    setConfig((prev) => ({
      ...prev,
      products: {
        ...prev.products,
        [product.key]: {
          title: product.title,
          kind: product.kind ?? "performance",
          default_duration_minutes: product.default_duration_minutes ?? null,
          default_price_ils: product.default_price_ils ?? null,
          payment_link: product.payment_link ?? "",
        },
      },
    }));
  };

  const handleFilterNeedsReview = () => {
    setImportOpen(false);
    setWorkspaceTab("all");
    setAudienceFilter("all");
    setFilters({ ...EMPTY_FILTERS, name: "דרוש סיווג ידני" });
  };

  const handlePerformanceSaved = async (affectedCustomerId: number) => {
    await load();
    if (drawerCustomerId === affectedCustomerId) {
      setTimelineRefreshKey((k) => k + 1);
    }
  };

  const handleOpenLessonForCustomer = (customerId: number, defaultDate?: string) => {
    setPerformanceDialog({
      open: true,
      performance: null,
      initialDate: defaultDate ?? todayIso,
      initialCustomerId: customerId,
      initialEventKind: "lesson",
    });
  };

  const confirmLeaveSettingsIfDirty = useCallback(async (): Promise<boolean> => {
    if (section !== "settings" || !settingsDirtyRef.current) return true;
    return confirm({
      title: "שינויים שלא נשמרו בהגדרות",
      message: "יש שינויים בהגדרות שטרם נשמרו.",
      details: "יציאה עכשיו תמחק את השינויים שביצעת.",
      confirmLabel: "צא בלי לשמור",
      cancelLabel: "חזור להגדרות",
      tone: "danger",
    });
  }, [confirm, section]);

  const openSettings = useCallback(
    (targetTab: SettingsSection = "general") => {
      if (section !== "settings") {
        setReturnSection(section);
      }
      setDrawerCustomerId(null);
      setCreateDialogOpen(false);
      setHelpOpen(false);
      setSettingsTab(targetTab);
      setSection("settings");
    },
    [section],
  );

  const handleSelectSection = useCallback(
    async (nextSection: AppSection) => {
      if (nextSection === section) return;
      const ok = await confirmLeaveSettingsIfDirty();
      if (!ok) return;
      setSection(nextSection);
    },
    [confirmLeaveSettingsIfDirty, section],
  );

  const handleReturnHome = async () => {
    const ok = await confirmLeaveSettingsIfDirty();
    if (!ok) return;
    setSection("customers");
    setDrawerCustomerId(null);
    setAudienceFilter("all");
    setFilters(EMPTY_FILTERS);
    setWorkspaceTab("today");
  };

  const handleChangeWeekStart = useCallback((nextWeekStart: string) => {
    const normalized = startOfWeekSundayIso(nextWeekStart);
    setCalendarWeekStart(normalized);
    // Keep monthly view aligned with the middle day (Wednesday) of the navigated week
    setCalendarMonth(shiftDaysIso(normalized, 3).slice(0, 7));
  }, []);

  const handleChangePerfView = useCallback(
    (nextMode: PerformanceViewMode) => {
      if (nextMode === "week" && perfView !== "week") {
        if (selectedCalendarDay && selectedCalendarDay.startsWith(calendarMonth)) {
          setCalendarWeekStart(startOfWeekSundayIso(selectedCalendarDay));
        } else if (calendarMonth === currentMonthIso(todayIso)) {
          setCalendarWeekStart(startOfWeekSundayIso(todayIso));
        } else {
          const weekMidMonth = shiftDaysIso(calendarWeekStart, 3).slice(0, 7);
          if (weekMidMonth !== calendarMonth) {
            setCalendarWeekStart(startOfWeekSundayIso(`${calendarMonth}-01`));
          }
        }
      }
      setPerfView(nextMode);
    },
    [calendarMonth, calendarWeekStart, perfView, selectedCalendarDay, todayIso],
  );

  const isCalendarLikeView = perfView === "calendar" || perfView === "week";
  const inboxCount = useMemo(
    () =>
      countInboxItems(
        pendingSumitReceipts.length,
        pendingCalendarLessons.length,
        notifications,
      ),
    [pendingSumitReceipts.length, pendingCalendarLessons.length, notifications],
  );

  return (
    <>
      <Header
        businessName={config.business_name}
        emailMode={config.email_mode}
        section={section}
        upcomingPerformancesCount={upcomingPerformances.length}
        inboxCount={inboxCount}
        pendingSumitCount={pendingSumitReceipts.length}
        pendingCalendarLessonsCount={pendingCalendarLessons.length}
        googleCalendarConfigured={Boolean(config.google_calendar_configured)}
        selectedPerformanceDate={
          section === "performances" && isCalendarLikeView ? selectedCalendarDay : null
        }
        onSelectSection={(next) => void handleSelectSection(next)}
        onGoHome={() => void handleReturnHome()}
        onNewCustomer={() => setCreateDialogOpen(true)}
        onNewPerformance={() =>
          setPerformanceDialog({
            open: true,
            performance: null,
            initialDate:
              (section === "performances" && isCalendarLikeView
                ? selectedCalendarDay
                : null) ?? todayIso,
          })
        }
        onOpenInbox={() => setInboxOpen(true)}
        onOpenSumitReceipts={() => setSumitDialogOpen(true)}
        onOpenCalendarLessons={() => setCalendarLessonsDialogOpen(true)}
        onOpenImport={() => setImportOpen(true)}
        onOpenSettings={() => openSettings("general")}
        onOpenNotifications={() => openSettings("notifications")}
        onOpenHelp={() => setHelpOpen(true)}
        canInstallPwa={!pwa.isInstalled}
        onInstallPwa={() => void handleInstallPwa()}
      />

      <div className="workspace-container">
        {!isOnline && (
          <div className="pwa-strip pwa-strip-offline" role="status" aria-live="polite">
            <span className="pwa-strip-icon">
              <Icon name="wifi-off" size={16} />
            </span>
            <span className="pwa-strip-text">
              אין חיבור לאינטרנט כרגע — המערכת תתעדכן אוטומטית כשהחיבור יחזור.
            </span>
          </div>
        )}

        {authRequired && (
          <div className="pwa-strip pwa-strip-auth" role="alert">
            <span className="pwa-strip-icon">
              <Icon name="alert-triangle" size={16} />
            </span>
            <span className="pwa-strip-text">
              פג תוקף ההתחברות. יש להתחבר מחדש כדי להמשיך לטעון ולשמור נתונים.
            </span>
            <button type="button" className="primary pwa-strip-btn" onClick={reauthenticate}>
              התחבר מחדש
            </button>
          </div>
        )}

        {updateAvailable && (
          <div className="pwa-strip pwa-strip-update" role="status" aria-live="polite">
            <span className="pwa-strip-icon">
              <Icon name="refresh-cw" size={16} />
            </span>
            <span className="pwa-strip-text">גרסה חדשה של המערכת זמינה.</span>
            <button
              type="button"
              className="primary pwa-strip-btn"
              onClick={() => window.location.reload()}
            >
              רענן עכשיו
            </button>
            <button
              type="button"
              className="icon-close pwa-strip-close"
              aria-label="סגור הודעת עדכון"
              onClick={() => setUpdateAvailable(false)}
            >
              <Icon name="x" size={15} />
            </button>
          </div>
        )}

        {pwa.bannerVisible && (
          <div
            id="pwaInstallBanner"
            className="pwa-strip pwa-strip-install"
            role="region"
            aria-label="התקנת האפליקציה"
          >
            <span className="pwa-strip-icon">
              <Icon name="download" size={16} />
            </span>
            <span className="pwa-strip-text">
              התקיני את המערכת כאפליקציה לגישה מהירה מהמסך הראשי.
            </span>
            <button
              id="pwaInstallBannerBtn"
              type="button"
              className="primary pwa-strip-btn"
              onClick={() => void handleInstallPwa()}
            >
              התקן
            </button>
            <button
              type="button"
              className="icon-close pwa-strip-close"
              aria-label="סגור הצעת התקנה"
              onClick={pwa.dismissBanner}
            >
              <Icon name="x" size={15} />
            </button>
          </div>
        )}

        {section === "settings" ? (
          <SettingsView
            activeSection={settingsTab}
            returnLabel={returnSection === "performances" ? "חזרה לאירועים" : "חזרה ללקוחות"}
            statusUsageCounts={statusUsageCounts}
            productUsageCounts={productUsageCounts}
            runningFollowups={runningFollowups}
            onSelectSection={setSettingsTab}
            onRunFollowups={() => void handleRunFollowups()}
            onOpenInstallPwa={() => void handleInstallPwa()}
            onDirtyChange={(dirty) => {
              settingsDirtyRef.current = dirty;
            }}
            onBack={() => setSection(returnSection)}
            onChanged={load}
          />
        ) : (
          <>
            {section === "performances" ? (
              <main id="tableWrap">
                <PerformancesView
                  performances={performances}
                  recurringSeries={recurringSeries}
                  products={config.products}
                  todayIso={todayIso}
                  nowDate={nowDate}
                  monthIso={calendarMonth}
                  weekStartIso={calendarWeekStart}
                  viewMode={perfView}
                  selectedDayIso={selectedCalendarDay}
                  searchInputRef={perfSearchInputRef}
                  onSelectDayIso={setSelectedCalendarDay}
                  loading={initialLoading}
                  loadError={loadError}
                  onRetryLoad={() => {
                    setInitialLoading(true);
                    setLoadError(null);
                    void load(true);
                  }}
                  onChangeMonth={setCalendarMonth}
                  onChangeWeekStart={handleChangeWeekStart}
                  onChangeViewMode={handleChangePerfView}
                  onCreatePerformance={(defaultDate, defaultTime) =>
                    setPerformanceDialog({
                      open: true,
                      performance: null,
                      initialDate: defaultDate ?? todayIso,
                      initialTime: defaultTime ?? null,
                    })
                  }
                  onCreateLesson={(defaultDate, defaultTime) =>
                    setPerformanceDialog({
                      open: true,
                      performance: null,
                      initialDate: defaultDate ?? todayIso,
                      initialTime: defaultTime ?? null,
                      initialEventKind: "lesson",
                    })
                  }
                  onEditPerformance={(perf) =>
                    setPerformanceDialog({ open: true, performance: perf })
                  }
                  onOpenCustomer={(id) => setDrawerCustomerId(id)}
                  googleCalendarConfigured={Boolean(config.google_calendar_configured)}
                  googleCalendarTarget={config.google_calendar_target ?? ""}
                  syncingGoogleCalendar={syncingGoogleCalendar}
                  onSyncGoogleCalendar={handleSyncGoogleCalendar}
                  pendingCalendarLessonsCount={pendingCalendarLessons.length}
                  onOpenCalendarLessons={() => setCalendarLessonsDialogOpen(true)}
                />
              </main>
            ) : (
              <>
                <FilterToolbar
                  workspaceTab={workspaceTab}
                  dueCount={dueCustomers.length}
                  unpaidVocalStudentsCount={unpaidVocalStudentsCount}
                  activeCount={activeCustomers.length}
                  balancesCount={monthlyBalancesSummary.rows.length}
                  balancesMonth={balancesMonth}
                  balancesDateMode={balancesDateMode}
                  currentMonth={currentMonthIso(todayIso)}
                  archivedCount={archivedCustomers.length}
                  missingNextLessonCount={missingNextLessonCount}
                  noProductsCount={noProductsCount}
                  inboxCount={inboxCount}
                  pendingSumitCount={pendingSumitReceipts.length}
                  pendingCalendarLessonsCount={pendingCalendarLessons.length}
                  beforePaymentRemindersCount={beforePaymentReminders.length}
                  remindersOpen={remindersOpen}
                  remindersPanel={
                    beforePaymentReminders.length > 0 ? (
                      <PaymentRemindersStrip
                        embedded
                        reminders={beforePaymentReminders}
                        todayIso={todayIso}
                        incomeSheetConfigured={Boolean(config.income_sheet_configured)}
                        onUpdated={load}
                        onOpenCustomer={(id) => setDrawerCustomerId(id)}
                        onOpenPaymentWhatsapp={(item) =>
                          setPaymentWhatsappTarget({ mode: "payment_reminder", reminder: item })
                        }
                      />
                    ) : null
                  }
                  audienceFilter={audienceFilter}
                  filters={filters}
                  statuses={config.statuses}
                  products={config.products}
                  sortKey={sortKey}
                  sortDir={sortDir}
                  shownCount={
                    workspaceTab === "balances"
                      ? visibleBalanceRows.length
                      : visibleCustomers.length
                  }
                  totalInTab={
                    workspaceTab === "balances"
                      ? monthlyBalancesSummary.rows.length
                      : tabCohort.length
                  }
                  isGlobalSearchActive={isGlobalSearchActive}
                  archivedSearchMatchesCount={archivedSearchMatchesCount}
                  searchInputRef={searchInputRef}
                  onSelectWorkspaceTab={handleSelectWorkspaceTab}
                  onChangeBalancesMonth={setBalancesMonth}
                  onChangeBalancesDateMode={setBalancesDateMode}
                  onChangeAudienceFilter={setAudienceFilter}
                  onChangeFilters={setFilters}
                  onClearFilters={handleClearFilters}
                  onChangeSort={(key, dir) => {
                    setSortKey(key);
                    setSortDir(dir);
                  }}
                  onJumpToArchiveSearch={() => {
                    setWorkspaceTab("archive");
                    setAudienceFilter("all");
                    setFilters((prev) => ({
                      ...EMPTY_FILTERS,
                      name: prev.name,
                    }));
                  }}
                  onOpenInbox={() => setInboxOpen(true)}
                  onToggleReminders={() => setRemindersOpen((v) => !v)}
                  onOpenSumitReceipts={() => setSumitDialogOpen(true)}
                />

                <main id="tableWrap">
                  {workspaceTab === "balances" ? (
                    <CustomerBalancesView
                      monthIso={balancesMonth}
                      dateMode={balancesDateMode}
                      rows={visibleBalanceRows}
                      totals={visibleBalanceTotals}
                      totalInMonth={monthlyBalancesSummary.rows.length}
                      products={config.products}
                      hasFilters={Boolean(filters.name.trim() || balancesAudience !== "all")}
                      loading={initialLoading}
                      loadError={loadError}
                      markingPaidId={markingPaidId}
                      onRetryLoad={() => {
                        setInitialLoading(true);
                        setLoadError(null);
                        void load(true);
                      }}
                      onChangeMonth={setBalancesMonth}
                      onClearFilters={handleClearFilters}
                      onOpenCustomer={(id) => setDrawerCustomerId(id)}
                      onEditPerformance={(perf) =>
                        setPerformanceDialog({ open: true, performance: perf })
                      }
                      onMarkPaid={(perf) => void handleMarkLessonPaid(perf)}
                      onRequestPayment={(balance, initialScope) =>
                        setPaymentWhatsappTarget({
                          mode: "balance_request",
                          balance,
                          initialScope,
                          products: config.products,
                          businessName: config.business_name,
                        })
                      }
                      onIssueSumitDocument={(balance, docType, initialScope) => {
                        const initialEvents =
                          initialScope === "occurred" && balance.occurredEvents.length > 0
                            ? balance.occurredEvents
                            : balance.events;
                        setSumitDocumentTarget({
                          customerId: balance.customerId,
                          initialDocumentType: docType,
                          initialPerformanceIds: initialEvents.map((e) => e.performance.id),
                          candidatePerformances: balance.events.map((e) => e.performance),
                          month: balancesMonth,
                        });
                      }}
                    />
                  ) : (
                    <CustomerTable
                      customers={visibleCustomers}
                      performances={performances}
                      unpaidLessonsByCustomerId={unpaidLessonsByCustomerId}
                      afterPaymentReminderByPerfId={afterPaymentReminderByPerfId}
                      pendingReceiptsByCustomerId={pendingReceiptsByCustomerId}
                      totalCount={customers.length}
                      activeCount={activeCustomers.length}
                      workspaceTab={workspaceTab}
                      isGlobalSearchActive={isGlobalSearchActive}
                      hasFilters={Boolean(
                        filters.name.trim() ||
                          audienceFilter !== "all" ||
                          (workspaceTab === "all" &&
                            (filters.nextContact || filters.status || filters.product)),
                      )}
                      statuses={config.statuses}
                      products={config.products}
                      todayIso={todayIso}
                      loading={initialLoading}
                      loadError={loadError}
                      updatingStatusId={updatingStatusId}
                      snoozingId={snoozingId}
                      snoozingUnpaidCustomerId={snoozingUnpaidCustomerId}
                      markingPaidId={markingPaidId}
                      onRetryLoad={() => {
                        setInitialLoading(true);
                        setLoadError(null);
                        void load(true);
                      }}
                      onOpenCustomer={(id) => setDrawerCustomerId(id)}
                      onStatusChange={(id, status) => void handleStatusChange(id, status)}
                      onSnoozeCustomer={(id, days) => void handleSnoozeCustomer(id, days)}
                      onSnoozeUnpaidEvents={(customerId, events, preset, until) =>
                        void handleSnoozeUnpaidEvents(customerId, events, preset, until)
                      }
                      onMarkLessonPaid={(lesson) => void handleMarkLessonPaid(lesson)}
                      onOpenPaymentLink={(performanceId) => {
                        const pendingAfterReminder = afterPaymentReminderByPerfId.get(performanceId);
                        if (pendingAfterReminder) {
                          setPaymentWhatsappTarget({
                            mode: "payment_reminder",
                            reminder: pendingAfterReminder,
                          });
                        } else {
                          setPaymentWhatsappTarget({ mode: "payment_link", performanceId });
                        }
                      }}
                      onEditPerformance={(perf) =>
                        setPerformanceDialog({ open: true, performance: perf })
                      }
                      onOpenWhatsappPreview={(id) => void handleOpenWhatsappPreview(id)}
                      onOpenEmailPreview={(id) => void handleOpenEmailPreview(id)}
                      onScheduleLesson={(customerId) => handleOpenLessonForCustomer(customerId)}
                      onCreateCustomer={() => setCreateDialogOpen(true)}
                      onOpenImport={() => setImportOpen(true)}
                      onClearFilters={handleClearFilters}
                      onSelectWorkspaceTab={handleSelectWorkspaceTab}
                    />
                  )}
                </main>
              </>
            )}
          </>
        )}
      </div>

      <CustomerDrawer
        customer={drawerCustomer}
        performances={drawerPerformances}
        recurringSeries={drawerRecurringSeries}
        pendingReceipts={
          drawerCustomer ? pendingReceiptsByCustomerId.get(drawerCustomer.id) ?? [] : []
        }
        statuses={config.statuses}
        products={config.products}
        todayIso={todayIso}
        nowDate={nowDate}
        timelineRefreshKey={timelineRefreshKey}
        snoozing={drawerCustomer !== null && snoozingId === drawerCustomer.id}
        drawerPosition={drawerPosition}
        onClose={() => setDrawerCustomerId(null)}
        onNavigatePrev={handleNavigatePrev}
        onNavigateNext={handleNavigateNext}
        onSaved={load}
        onProductAdded={handleProductAdded}
        onManageStatuses={() => openSettings("statuses")}
        onStatusChange={handleStatusChange}
        onSnoozeCustomer={handleSnoozeCustomer}
        onSendWhatsapp={handleOpenWhatsappPreview}
        onSendEmail={handleOpenEmailPreview}
        onSchedulePerformance={(customerId) =>
          setPerformanceDialog({
            open: true,
            performance: null,
            initialDate: todayIso,
            initialCustomerId: customerId,
            initialEventKind: "performance",
          })
        }
        onScheduleLesson={(customerId) => handleOpenLessonForCustomer(customerId)}
        onEditPerformance={(perf) =>
          setPerformanceDialog({ open: true, performance: perf })
        }
        onIssueSumitDocument={(customerId, docType) => {
          const custPerfs = performances.filter(
            (p) => p.customer_id === customerId && p.status !== "canceled",
          );
          const unpaidOccurred = custPerfs.filter(
            (p) => p.payment_status !== "paid" && p.event_date <= todayIso,
          );
          const unpaidAll = custPerfs.filter((p) => p.payment_status !== "paid");
          const initialPerfs =
            unpaidOccurred.length > 0
              ? unpaidOccurred
              : unpaidAll.length > 0
                ? unpaidAll
                : custPerfs.slice(-1);
          setSumitDocumentTarget({
            customerId,
            initialDocumentType: docType,
            initialPerformanceIds: initialPerfs.map((p) => p.id),
            candidatePerformances: custPerfs,
          });
        }}
      />

      <PerformanceDialog
        open={performanceDialog.open}
        performance={
          performanceDialog.performance
            ? performances.find((p) => p.id === performanceDialog.performance!.id) ??
              performanceDialog.performance
            : null
        }
        initialDate={performanceDialog.initialDate}
        initialTime={performanceDialog.initialTime}
        initialCustomerId={performanceDialog.initialCustomerId}
        initialEventKind={performanceDialog.initialEventKind}
        customers={customers}
        products={config.products}
        recurringSeries={recurringSeries}
        pendingSumitReceipts={pendingSumitReceipts}
        incomeSheetConfigured={Boolean(config.income_sheet_configured)}
        onClose={() => setPerformanceDialog({ open: false, performance: null })}
        onSaved={handlePerformanceSaved}
        onCustomerQuickCreated={load}
        onOpenCustomerDrawer={(id) => setDrawerCustomerId(id)}
        onScheduleNextLesson={(customerId) =>
          handleOpenLessonForCustomer(customerId, addLocalDaysIso(7))
        }
        onOpenPaymentLinkPreview={(performanceId) =>
          setPaymentWhatsappTarget({ mode: "payment_link", performanceId })
        }
        onOpenSumitReceipts={() => {
          setPerformanceDialog({ open: false, performance: null });
          setManualReceiptPrefill(null);
          setSumitDialogOpen(true);
        }}
        onOpenManualReceipt={(perf) => {
          setPerformanceDialog({ open: false, performance: null });
          setManualReceiptPrefill({
            customerId: perf.customer_id,
            customerName: (perf.customer_payer_name || "").trim() || perf.customer_name,
            performanceIds: [perf.id],
            amountIls: getRemainingBalanceIls(perf) ?? perf.price_ils,
            docDate: localTodayIso(),
            paymentMethod: "cash",
            action: "match_events",
          });
          setSumitDialogOpen(true);
        }}
        onIssueSumitDocument={(perf, docType) => {
          setPerformanceDialog({ open: false, performance: null });
          const otherUnpaid = performances.filter(
            (p) =>
              p.customer_id === perf.customer_id &&
              p.status !== "canceled" &&
              (p.id === perf.id || p.payment_status !== "paid"),
          );
          setSumitDocumentTarget({
            customerId: perf.customer_id,
            initialDocumentType: docType,
            initialPerformanceIds: [perf.id],
            candidatePerformances: otherUnpaid.some((p) => p.id === perf.id)
              ? otherUnpaid
              : [perf, ...otherUnpaid],
          });
        }}
      />

      <SumitDocumentDialog
        target={sumitDocumentTarget}
        customers={customers}
        performances={performances}
        products={config.products}
        onClose={() => setSumitDocumentTarget(null)}
        onIssued={async (res) => {
          await handlePerformanceSaved(res.customer_id);
        }}
      />

      <SumitReceiptsDialog
        open={sumitDialogOpen}
        customers={customers}
        performances={performances}
        initialReceipts={pendingSumitReceipts}
        initialManualPrefill={manualReceiptPrefill}
        onClearInitialManualPrefill={() => setManualReceiptPrefill(null)}
        sumitSyncConfigured={Boolean(config.sumit_sync_configured)}
        incomeSheetConfigured={Boolean(config.income_sheet_configured)}
        geminiConfigured={Boolean(config.gemini_configured)}
        onClose={() => {
          setSumitDialogOpen(false);
          setManualReceiptPrefill(null);
        }}
        onChanged={load}
      />

      <CalendarLessonImportsDialog
        open={calendarLessonsDialogOpen}
        customers={customers}
        products={config.products}
        initialItems={pendingCalendarLessons}
        googleCalendarConfigured={Boolean(config.google_calendar_configured)}
        geminiConfigured={Boolean(config.gemini_configured)}
        onClose={() => setCalendarLessonsDialogOpen(false)}
        onChanged={load}
      />

      <CustomerEditDialog
        open={createDialogOpen}
        customer={null}
        initialDraft={createInitialDraft}
        existingCustomers={customers}
        statuses={config.statuses}
        products={config.products}
        onClose={() => {
          setCreateDialogOpen(false);
          setCreateInitialDraft(null);
        }}
        onSaved={load}
        onProductAdded={handleProductAdded}
        onManageStatuses={() => openSettings("statuses")}
        onOpenExistingCustomer={(id) => setDrawerCustomerId(id)}
      />

      <WhatsappPreviewDialog
        customerId={whatsappPreviewCustomerId}
        onClose={() => setWhatsappPreviewCustomerId(null)}
        onOpened={handleWhatsappOpened}
      />

      <PaymentWhatsappDialog
        target={paymentWhatsappTarget}
        onClose={() => setPaymentWhatsappTarget(null)}
        onSent={handlePerformanceSaved}
      />

      <EmailPreviewDialog
        customerId={emailPreviewCustomerId}
        onClose={() => setEmailPreviewCustomerId(null)}
        onSent={handleEmailSent}
      />

      <ImportDialog
        open={importOpen}
        products={config.products}
        onClose={() => setImportOpen(false)}
        onCommitted={load}
        onFilterNeedsReview={handleFilterNeedsReview}
      />

      <HelpDialog
        open={helpOpen}
        emailMode={config.email_mode}
        canInstallPwa={!pwa.isInstalled}
        onInstallPwa={() => void handleInstallPwa()}
        onClose={() => setHelpOpen(false)}
        onOpenSettings={() => openSettings("email")}
      />

      <InstallPwaDialog
        open={installDialogOpen}
        mode={pwa.installGuideMode}
        canPromptInstall={pwa.canPromptInstall}
        onPromptInstall={() => void handleInstallPwa()}
        onClose={() => setInstallDialogOpen(false)}
      />

      <InboxSheet
        open={inboxOpen}
        notifications={notifications}
        pendingSumitReceipts={pendingSumitReceipts}
        pendingCalendarLessons={pendingCalendarLessons}
        googleCalendarConfigured={Boolean(config.google_calendar_configured)}
        onClose={() => setInboxOpen(false)}
        onDismissNotification={handleDismissNotification}
        onDismissAllNotifications={handleDismissAllNotifications}
        onOpenSumitReceipts={() => setSumitDialogOpen(true)}
        onOpenCalendarLessons={() => setCalendarLessonsDialogOpen(true)}
      />
    </>
  );
}

export function App() {
  return (
    <ToastProvider>
      <ConfirmProvider>
        <CrmWorkspace />
      </ConfirmProvider>
    </ToastProvider>
  );
}
