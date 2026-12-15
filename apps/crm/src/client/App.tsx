import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  AppStateResponse,
  Customer,
  ProductConfig,
} from "../shared/types.js";
import { api, getErrorMessage } from "./api.js";
import { AlertsBar } from "./components/AlertsBar.js";
import { ConfirmProvider, useConfirm } from "./components/ConfirmDialog.js";
import { CustomerDrawer } from "./components/CustomerDrawer.js";
import { CustomerEditDialog } from "./components/CustomerEditDialog.js";
import { CustomerTable } from "./components/CustomerTable.js";
import { EmailPreviewDialog } from "./components/EmailPreviewDialog.js";
import { FilterToolbar } from "./components/FilterToolbar.js";
import { Header } from "./components/Header.js";
import { Icon } from "./components/Icon.js";
import { ImportDialog } from "./components/ImportDialog.js";
import { SettingsDialog, type SettingsTab } from "./components/SettingsDialog.js";
import { ToastProvider, useToast } from "./components/Toast.js";
import { addLocalDaysIso, localNowIso, localTodayIso } from "./dateUtils.js";
import {
  filterAndSortCustomers,
  hasAnyFilter,
  type SortDir,
  type SortKey,
  type TableFilters,
} from "./filters.js";
import { buildWorkspaceUrlSearch, readWorkspaceUrlState } from "./urlState.js";

const EMPTY_FILTERS: TableFilters = {
  name: "",
  phone: "",
  email: "",
  nextContact: "",
  status: "",
  product: "",
};

function LoadingSkeleton() {
  return (
    <main id="tableWrap" aria-busy="true" aria-label="טוען לקוחות">
      <div className="table-card skeleton-table" aria-hidden="true">
        {[1, 2, 3, 4, 5].map((idx) => (
          <div key={idx} className="skeleton-row">
            <span className="skeleton-block sk-w-name" />
            <span className="skeleton-block sk-w-sm" />
            <span className="skeleton-block sk-w-md" />
            <span className="skeleton-block sk-w-lg" />
            <span className="skeleton-block sk-w-pill" />
            <span className="skeleton-block sk-w-pill" />
          </div>
        ))}
      </div>
      <div className="mobile-cards" aria-hidden="true">
        {[1, 2, 3].map((idx) => (
          <div key={idx} className="m-card skeleton-card">
            <div className="skeleton-block sk-line-lg" />
            <div className="skeleton-block sk-line-md" />
            <div className="skeleton-block sk-line-sm" />
          </div>
        ))}
      </div>
    </main>
  );
}

function CrmWorkspace() {
  const toast = useToast();
  const confirm = useConfirm();

  const [initialUrl] = useState(() =>
    readWorkspaceUrlState(typeof window !== "undefined" ? window.location.search : ""),
  );

  const [appState, setAppState] = useState<AppStateResponse | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filters, setFilters] = useState<TableFilters>(initialUrl.filters);
  const [sortKey, setSortKey] = useState<SortKey>(initialUrl.sortKey);
  const [sortDir, setSortDir] = useState<SortDir>(initialUrl.sortDir);
  const [runningFollowups, setRunningFollowups] = useState(false);
  const [sendingWhatsappId, setSendingWhatsappId] = useState<number | null>(null);

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [drawerCustomerId, setDrawerCustomerId] = useState<number | null>(
    initialUrl.drawerCustomerId,
  );
  const [emailPreviewCustomerId, setEmailPreviewCustomerId] = useState<number | null>(null);
  const [timelineRefreshKey, setTimelineRefreshKey] = useState(0);
  const [importOpen, setImportOpen] = useState(false);
  const [settingsModal, setSettingsModal] = useState<{ open: boolean; tab: SettingsTab }>({
    open: false,
    tab: "general",
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const nextSearch = buildWorkspaceUrlSearch({
      filters,
      sortKey,
      sortDir,
      drawerCustomerId,
    });
    if (window.location.search !== nextSearch) {
      const nextUrl = `${window.location.pathname}${nextSearch}${window.location.hash}`;
      window.history.replaceState(null, "", nextUrl);
    }
  }, [filters, sortKey, sortDir, drawerCustomerId]);

  const load = useCallback(async () => {
    try {
      const data = await api<AppStateResponse>("GET", "/api/state");
      setAppState(data);
      setLoadError(null);
      setFilters((prev) => {
        const nextStatus =
          prev.status && data.config.statuses.some((s) => s.key === prev.status)
            ? prev.status
            : "";
        const nextProduct =
          prev.product && prev.product in data.config.products ? prev.product : "";
        if (nextStatus === prev.status && nextProduct === prev.product) return prev;
        return { ...prev, status: nextStatus, product: nextProduct };
      });
      setDrawerCustomerId((prev) =>
        prev !== null && !data.customers.some((c) => c.id === prev) ? null : prev,
      );
    } catch (err) {
      const msg = getErrorMessage(err);
      setLoadError(msg);
      toast(msg, "error");
    } finally {
      setInitialLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
    const intervalId = window.setInterval(() => {
      void load();
    }, 60_000);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [load]);

  const customers = appState?.customers ?? [];
  const notifications = appState?.notifications ?? [];
  const statuses = appState?.config.statuses ?? [];
  const products = appState?.config.products ?? {};
  const businessName = appState?.config.business_name ?? "CRM";
  const emailMode = appState?.config.email_mode ?? "simulated";

  const todayIso = localTodayIso();
  const weekEndIso = addLocalDaysIso(7);

  const statusLabelMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const s of statuses) {
      map[s.key] = s.label;
    }
    return map;
  }, [statuses]);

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
      for (const key of c.products) {
        counts[key] = (counts[key] ?? 0) + 1;
      }
    }
    return counts;
  }, [customers]);

  const dueCount = useMemo(
    () =>
      customers.filter((c) => c.next_contact_date && c.next_contact_date <= todayIso).length,
    [customers, todayIso],
  );

  const visibleCustomers = useMemo(
    () =>
      filterAndSortCustomers(
        customers,
        filters,
        { key: sortKey, dir: sortDir },
        statusLabelMap,
        todayIso,
        weekEndIso,
      ),
    [customers, filters, sortKey, sortDir, statusLabelMap, todayIso, weekEndIso],
  );

  const activeFilters = hasAnyFilter(filters);

  const drawerCustomer = useMemo(() => {
    if (drawerCustomerId === null) return null;
    return customers.find((c) => c.id === drawerCustomerId) ?? null;
  }, [customers, drawerCustomerId]);

  const drawerIndex = useMemo(() => {
    if (drawerCustomerId === null) return -1;
    return visibleCustomers.findIndex((c) => c.id === drawerCustomerId);
  }, [visibleCustomers, drawerCustomerId]);

  const drawerPosition =
    drawerIndex >= 0 && visibleCustomers.length > 1
      ? { index: drawerIndex, total: visibleCustomers.length }
      : null;

  const handleDrawerPrev = useCallback(() => {
    if (drawerIndex <= 0) return;
    const prevCustomer = visibleCustomers[drawerIndex - 1];
    if (prevCustomer) setDrawerCustomerId(prevCustomer.id);
  }, [drawerIndex, visibleCustomers]);

  const handleDrawerNext = useCallback(() => {
    if (drawerIndex < 0 || drawerIndex >= visibleCustomers.length - 1) return;
    const nextCustomer = visibleCustomers[drawerIndex + 1];
    if (nextCustomer) setDrawerCustomerId(nextCustomer.id);
  }, [drawerIndex, visibleCustomers]);

  const handleFilterNeedsReview = useCallback(() => {
    setFilters({ ...EMPTY_FILTERS, name: "דרוש סיווג ידני" });
    setImportOpen(false);
  }, []);

  const handleToggleSort = useCallback(
    (nextKey: SortKey) => {
      if (sortKey === nextKey) {
        setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
      } else {
        setSortKey(nextKey);
        setSortDir("asc");
      }
    },
    [sortKey],
  );

  const handleSortChange = useCallback((nextKey: SortKey, nextDir: SortDir) => {
    setSortKey(nextKey);
    setSortDir(nextDir);
  }, []);

  const handleShowDue = useCallback(() => {
    setFilters((prev) => ({ ...prev, nextContact: "overdue_today" }));
    setSortKey("next_contact_date");
    setSortDir("asc");
  }, []);

  const handleClearFilters = useCallback(() => {
    setFilters(EMPTY_FILTERS);
  }, []);

  const handleSendWhatsapp = useCallback(
    async (id: number) => {
      if (sendingWhatsappId !== null) return;
      setSendingWhatsappId(id);
      const win = window.open("about:blank", "_blank");
      try {
        const { url } = await api<{ url: string; customer: Customer }>(
          "POST",
          `/api/customers/${id}/whatsapp`,
        );
        if (win) win.location.href = url;
        else window.location.href = url;
        toast("וואטסאפ נפתח עם הודעה מוכנה – לחץ שליחה");
        await load();
        if (drawerCustomerId === id) setTimelineRefreshKey((k) => k + 1);
      } catch (err) {
        win?.close();
        toast(getErrorMessage(err), "error");
      } finally {
        setSendingWhatsappId(null);
      }
    },
    [drawerCustomerId, load, sendingWhatsappId, toast],
  );

  const handleOpenEmailPreview = useCallback(async (id: number) => {
    setEmailPreviewCustomerId(id);
  }, []);

  const handleEmailSent = useCallback(
    async (id: number) => {
      await load();
      if (drawerCustomerId === id) setTimelineRefreshKey((k) => k + 1);
    },
    [drawerCustomerId, load],
  );

  const handleStatusChange = useCallback(
    async (id: number, status: string) => {
      try {
        await api<Customer>("PUT", `/api/customers/${id}`, { status });
        toast("הסטטוס עודכן", "success");
        await load();
        if (drawerCustomerId === id) setTimelineRefreshKey((k) => k + 1);
      } catch (err) {
        toast(getErrorMessage(err), "error");
        await load();
      }
    },
    [drawerCustomerId, load, toast],
  );

  const handleDismissNotification = useCallback(
    async (id: number) => {
      try {
        await api("POST", "/api/notifications/read", { id });
        await load();
      } catch (err) {
        toast(getErrorMessage(err), "error");
      }
    },
    [load, toast],
  );

  const handleRunFollowups = useCallback(async () => {
    if (runningFollowups) return;
    const nowIso = localNowIso();
    const dueFollowups = customers.filter(
      (c) => !c.followup_sent_at && c.followup_due_at && c.followup_due_at <= nowIso,
    ).length;

    const modeNote =
      emailMode === "real"
        ? "מייל פעיל: מיילי המעקב שהגיע זמנם יישלחו ללקוחות בפועל."
        : "מצב הדגמה: הבדיקה תירשם בהיסטוריה בלבד ולא יישלחו מיילים בפועל.";

    const ok = await confirm({
      title: "בדיקת מיילי מעקב",
      message:
        dueFollowups > 0
          ? `זוהו ${dueFollowups} לקוחות שמחכים למייל מעקב כרגע. להריץ את הבדיקה עכשיו?`
          : "כרגע אין לקוחות שעבר מועד המעקב שלהם. להריץ בדיקה בכל זאת?",
      details: modeNote,
      confirmLabel: dueFollowups > 0 ? "הרץ ושלח מעקבים" : "בדוק עכשיו",
      tone: "primary",
    });
    if (!ok) return;

    setRunningFollowups(true);
    try {
      await api("POST", "/api/run-followups");
      toast(
        dueFollowups > 0
          ? `בדיקת המעקבים הושלמה (${dueFollowups} טופלו)`
          : "הבדיקה הושלמה – לא נמצאו מעקבים ממתינים",
        "success",
      );
      await load();
      if (drawerCustomerId !== null) setTimelineRefreshKey((k) => k + 1);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setRunningFollowups(false);
    }
  }, [confirm, customers, drawerCustomerId, emailMode, load, runningFollowups, toast]);

  const handleProductAdded = useCallback((saved: ProductConfig) => {
    setAppState((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        config: {
          ...prev.config,
          products: {
            ...prev.config.products,
            [saved.key]: { title: saved.title },
          },
        },
      };
    });
  }, []);

  const openCreateCustomer = useCallback(() => {
    setCreateModalOpen(true);
  }, []);

  const openCustomerDrawer = useCallback((customer: Customer) => {
    setDrawerCustomerId(customer.id);
  }, []);

  const closeCustomerDrawer = useCallback(() => {
    setDrawerCustomerId(null);
  }, []);

  return (
    <>
      <Header
        businessName={businessName}
        emailMode={emailMode}
        onNewCustomer={openCreateCustomer}
        onOpenImport={() => setImportOpen(true)}
        onRunFollowups={() => void handleRunFollowups()}
        onOpenSettings={() => setSettingsModal({ open: true, tab: "general" })}
        runningFollowups={runningFollowups}
      />

      <AlertsBar
        notifications={notifications}
        onDismiss={(id) => void handleDismissNotification(id)}
      />

      <FilterToolbar
        filters={filters}
        onFiltersChange={setFilters}
        onClearFilters={handleClearFilters}
        hasActiveFilters={activeFilters}
        statuses={statuses}
        products={products}
        dueCount={dueCount}
        onShowDue={handleShowDue}
        sortKey={sortKey}
        sortDir={sortDir}
        onSortChange={handleSortChange}
        visibleCount={visibleCustomers.length}
        totalCount={customers.length}
      />

      {initialLoading && !appState ? (
        <LoadingSkeleton />
      ) : !appState && loadError ? (
        <main id="tableWrap">
          <div className="load-error-card" role="alert">
            <div className="load-error-icon">
              <Icon name="alert-triangle" size={28} />
            </div>
            <h3>לא הצלחנו לטעון את רשימת הלקוחות</h3>
            <p>{loadError}</p>
            <button type="button" className="primary" onClick={() => void load()}>
              נסה שוב
            </button>
          </div>
        </main>
      ) : appState ? (
        <CustomerTable
          customers={visibleCustomers}
          totalCount={customers.length}
          statuses={statuses}
          products={products}
          todayIso={todayIso}
          sortKey={sortKey}
          sortDir={sortDir}
          hasActiveFilters={activeFilters}
          sendingWhatsappId={sendingWhatsappId}
          onToggleSort={handleToggleSort}
          onCreateCustomer={openCreateCustomer}
          onOpenImport={() => setImportOpen(true)}
          onClearFilters={handleClearFilters}
          onEditCustomer={openCustomerDrawer}
          onSendWhatsapp={(id) => void handleSendWhatsapp(id)}
          onSendEmail={(id) => void handleOpenEmailPreview(id)}
          onStatusChange={(id, status) => void handleStatusChange(id, status)}
        />
      ) : null}

      <CustomerEditDialog
        open={createModalOpen}
        customer={null}
        statuses={statuses}
        products={products}
        onClose={() => setCreateModalOpen(false)}
        onSaved={load}
        onProductAdded={handleProductAdded}
        onManageStatuses={() => setSettingsModal({ open: true, tab: "statuses" })}
      />

      <CustomerDrawer
        customer={drawerCustomer}
        statuses={statuses}
        products={products}
        todayIso={todayIso}
        timelineRefreshKey={timelineRefreshKey}
        sendingWhatsapp={drawerCustomerId !== null && sendingWhatsappId === drawerCustomerId}
        drawerPosition={drawerPosition}
        onClose={closeCustomerDrawer}
        onNavigatePrev={handleDrawerPrev}
        onNavigateNext={handleDrawerNext}
        onSaved={load}
        onProductAdded={handleProductAdded}
        onManageStatuses={() => setSettingsModal({ open: true, tab: "statuses" })}
        onStatusChange={handleStatusChange}
        onSendWhatsapp={handleSendWhatsapp}
        onSendEmail={handleOpenEmailPreview}
      />

      <EmailPreviewDialog
        customerId={emailPreviewCustomerId}
        onClose={() => setEmailPreviewCustomerId(null)}
        onSent={handleEmailSent}
      />

      <ImportDialog
        open={importOpen}
        products={products}
        onClose={() => setImportOpen(false)}
        onCommitted={load}
        onFilterNeedsReview={handleFilterNeedsReview}
      />

      <SettingsDialog
        open={settingsModal.open}
        initialTab={settingsModal.tab}
        statusUsageCounts={statusUsageCounts}
        productUsageCounts={productUsageCounts}
        onClose={() => setSettingsModal((prev) => ({ ...prev, open: false }))}
        onChanged={load}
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
