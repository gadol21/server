import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  AppStateResponse,
  Customer,
  MessageMode,
  ProductConfig,
} from "../shared/types.js";
import { api, getErrorMessage } from "./api.js";
import { AlertsBar } from "./components/AlertsBar.js";
import { CustomerEditDialog } from "./components/CustomerEditDialog.js";
import { CustomerTable } from "./components/CustomerTable.js";
import { FilterToolbar } from "./components/FilterToolbar.js";
import { Header } from "./components/Header.js";
import { ImportDialog } from "./components/ImportDialog.js";
import { SettingsDialog, type SettingsTab } from "./components/SettingsDialog.js";
import { ToastProvider, useToast } from "./components/Toast.js";
import { addLocalDaysIso, localTodayIso } from "./dateUtils.js";
import {
  filterAndSortCustomers,
  hasAnyFilter,
  type SortDir,
  type SortKey,
  type TableFilters,
} from "./filters.js";

const EMPTY_FILTERS: TableFilters = {
  name: "",
  phone: "",
  email: "",
  nextContact: "",
  status: "",
  product: "",
};

function CrmWorkspace() {
  const toast = useToast();

  const [appState, setAppState] = useState<AppStateResponse | null>(null);
  const [filters, setFilters] = useState<TableFilters>(EMPTY_FILTERS);
  const [sortKey, setSortKey] = useState<SortKey>("next_contact_date");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [runningFollowups, setRunningFollowups] = useState(false);

  const [editModal, setEditModal] = useState<{ open: boolean; customerId: number | null }>({
    open: false,
    customerId: null,
  });
  const [importOpen, setImportOpen] = useState(false);
  const [settingsModal, setSettingsModal] = useState<{ open: boolean; tab: SettingsTab }>({
    open: false,
    tab: "general",
  });

  const load = useCallback(async () => {
    try {
      const data = await api<AppStateResponse>("GET", "/api/state");
      setAppState(data);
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
    } catch (err) {
      toast(getErrorMessage(err));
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

  const editingCustomer = useMemo(() => {
    if (editModal.customerId === null) return null;
    return customers.find((c) => c.id === editModal.customerId) ?? null;
  }, [customers, editModal.customerId]);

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
      } catch (err) {
        win?.close();
        toast(getErrorMessage(err));
      }
    },
    [load, toast],
  );

  const handleSendEmail = useCallback(
    async (id: number) => {
      try {
        const { mode, customer } = await api<{ mode: MessageMode; customer: Customer }>(
          "POST",
          `/api/customers/${id}/email`,
        );
        const days = appState?.config.followup_days ?? 4;
        if (mode === "simulated") {
          toast(`מצב הדגמה: המייל ל${customer.full_name} נרשם (לא נשלח בפועל)`);
        } else {
          toast(`המייל נשלח ל${customer.full_name} · מעקב בעוד ${days} ימים`, "success");
        }
        await load();
      } catch (err) {
        toast(getErrorMessage(err));
      }
    },
    [appState?.config.followup_days, load, toast],
  );

  const handleStatusChange = useCallback(
    async (id: number, status: string) => {
      try {
        await api<Customer>("PUT", `/api/customers/${id}`, { status });
        toast("הסטטוס עודכן", "success");
        await load();
      } catch (err) {
        toast(getErrorMessage(err));
        await load();
      }
    },
    [load, toast],
  );

  const handleDismissNotification = useCallback(
    async (id: number) => {
      try {
        await api("POST", "/api/notifications/read", { id });
        await load();
      } catch (err) {
        toast(getErrorMessage(err));
      }
    },
    [load, toast],
  );

  const handleRunFollowups = useCallback(async () => {
    if (runningFollowups) return;
    setRunningFollowups(true);
    try {
      await api("POST", "/api/run-followups");
      toast("הבדיקה הושלמה", "success");
      await load();
    } catch (err) {
      toast(getErrorMessage(err));
    } finally {
      setRunningFollowups(false);
    }
  }, [load, runningFollowups, toast]);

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
    setEditModal({ open: true, customerId: null });
  }, []);

  const openEditCustomer = useCallback((customer: Customer) => {
    setEditModal({ open: true, customerId: customer.id });
  }, []);

  const closeEditCustomer = useCallback(() => {
    setEditModal({ open: false, customerId: null });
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

      {appState && (
        <CustomerTable
          customers={visibleCustomers}
          totalCount={customers.length}
          statuses={statuses}
          products={products}
          todayIso={todayIso}
          sortKey={sortKey}
          sortDir={sortDir}
          onToggleSort={handleToggleSort}
          onCreateCustomer={openCreateCustomer}
          onEditCustomer={openEditCustomer}
          onSendWhatsapp={(id) => void handleSendWhatsapp(id)}
          onSendEmail={(id) => void handleSendEmail(id)}
          onStatusChange={(id, status) => void handleStatusChange(id, status)}
        />
      )}

      <CustomerEditDialog
        open={editModal.open}
        customer={editingCustomer}
        statuses={statuses}
        products={products}
        onClose={closeEditCustomer}
        onSaved={load}
        onProductAdded={handleProductAdded}
        onManageStatuses={() => setSettingsModal({ open: true, tab: "statuses" })}
      />

      <ImportDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onCommitted={load}
      />

      <SettingsDialog
        open={settingsModal.open}
        initialTab={settingsModal.tab}
        onClose={() => setSettingsModal((prev) => ({ ...prev, open: false }))}
        onChanged={load}
      />
    </>
  );
}

export function App() {
  return (
    <ToastProvider>
      <CrmWorkspace />
    </ToastProvider>
  );
}
