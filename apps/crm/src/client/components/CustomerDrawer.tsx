import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { resolveCustomerContact } from "../../shared/contact.js";
import { getRemainingBalanceIls, isOpenPaymentStatus } from "../../shared/paymentBalance.js";
import type {
  AppConfigProductSummary,
  Customer,
  CustomerTimelineResponse,
  ManualActivityKind,
  Performance,
  ProductConfig,
  RecurringLessonSeries,
  StatusConfig,
  SumitIssueDocumentType,
  SumitReceiptRecord,
} from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import {
  fmtCurrencyIls,
  fmtDateFull,
  fmtDayMonth,
  fmtRelativeDays,
  HEBREW_WEEKDAYS_SHORT,
  nextContactUrgency,
} from "../dateUtils.js";
import {
  computePerformanceDueDate,
  formatPaymentTermsBadge,
  getEffectivePerformanceStatus,
  isDeferredPaymentTerms,
  isUnpaidOverdueEvent,
  PAYMENT_STATUS_META,
  PERFORMANCE_STATUS_META,
  performanceTitle,
} from "../performanceLabels.js";
import { statusToneClass } from "../statusTone.js";
import { clearTimelineDraft } from "../timelineDraft.js";
import { useConfirm } from "./ConfirmDialog.js";
import { CustomerActivityTimeline } from "./CustomerActivityTimeline.js";
import {
  buildCustomerLessonPayload,
  CustomerFormFields,
  initialFormState,
  isFormStateEqual,
  isPayerPhoneMissing,
  isValidOptionalEmail,
  type CustomerFormState,
} from "./CustomerFormFields.js";
import { registerOpenModal, unregisterOpenModal } from "../modalStack.js";
import { ActionMenu } from "./ActionMenu.js";
import { Icon } from "./Icon.js";
import { useToast } from "./Toast.js";

export interface CustomerDrawerProps {
  customer: Customer | null;
  performances?: readonly Performance[];
  recurringSeries?: readonly RecurringLessonSeries[];
  pendingReceipts?: readonly SumitReceiptRecord[];
  statuses: readonly StatusConfig[];
  products: Record<string, AppConfigProductSummary>;
  todayIso: string;
  nowDate?: Date;
  timelineRefreshKey: number;
  sendingWhatsapp?: boolean;
  snoozing?: boolean;
  drawerPosition?: { index: number; total: number } | null;
  onClose: () => void;
  onNavigatePrev?: () => void;
  onNavigateNext?: () => void;
  onSaved: () => Promise<void>;
  onProductAdded: (product: ProductConfig) => void;
  onManageStatuses: () => void;
  onStatusChange: (id: number, status: string) => Promise<void>;
  onSnoozeCustomer?: (id: number, days: number) => Promise<void>;
  onSendWhatsapp: (id: number) => Promise<void>;
  onSendEmail: (id: number) => Promise<void>;
  onSchedulePerformance?: (customerId: number) => void;
  onScheduleLesson?: (customerId: number) => void;
  onEditPerformance?: (performance: Performance) => void;
  onIssueSumitDocument?: (customerId: number, docType: SumitIssueDocumentType) => void;
}

type DrawerMobileTab = "timeline" | "details";

function isOutsideDrawer(clientX: number, clientY: number, dlg: HTMLDialogElement): boolean {
  const r = dlg.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return false;
  return clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom;
}

export function CustomerDrawer({
  customer,
  performances = [],
  recurringSeries = [],
  pendingReceipts = [],
  statuses,
  products,
  todayIso,
  nowDate,
  timelineRefreshKey,
  sendingWhatsapp = false,
  snoozing = false,
  drawerPosition = null,
  onClose,
  onNavigatePrev,
  onNavigateNext,
  onSaved,
  onProductAdded,
  onManageStatuses,
  onStatusChange,
  onSnoozeCustomer,
  onSendWhatsapp,
  onSendEmail,
  onSchedulePerformance,
  onScheduleLesson,
  onEditPerformance,
  onIssueSumitDocument,
}: CustomerDrawerProps) {
  const open = customer !== null;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressedOutsideRef = useRef(false);
  const titleId = useId();
  const baseId = useId();
  const orgListId = useId();
  const roleListId = useId();
  const toast = useToast();
  const confirm = useConfirm();

  const [form, setForm] = useState<CustomerFormState>(() => initialFormState(customer, statuses));
  const [baseline, setBaseline] = useState<CustomerFormState>(() =>
    initialFormState(customer, statuses),
  );
  const [editMode, setEditMode] = useState(false);
  const [newProductTitle, setNewProductTitle] = useState("");
  const [addingProduct, setAddingProduct] = useState(false);
  const [saving, setSaving] = useState(false);
  const [cancelingFollowup, setCancelingFollowup] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [changingStatus, setChangingStatus] = useState(false);
  const [timelineHasDraft, setTimelineHasDraft] = useState(false);
  const [showAllPerformances, setShowAllPerformances] = useState(false);
  const [mobileTab, setMobileTab] = useState<DrawerMobileTab>("timeline");
  const [focusRequest, setFocusRequest] = useState<{
    kind: ManualActivityKind;
    nonce: number;
  } | null>(null);

  const [timelineState, setTimelineState] = useState<
    | { status: "idle"; data: CustomerTimelineResponse | null }
    | { status: "loading"; data: CustomerTimelineResponse | null }
    | { status: "loaded"; data: CustomerTimelineResponse }
    | { status: "error"; data: CustomerTimelineResponse | null }
  >({ status: "idle", data: null });

  const sortedPerformances = useMemo(() => {
    const refNow = nowDate ?? new Date();
    const unpaidEnded: Performance[] = [];
    const upcoming: Performance[] = [];
    const pastOrCanceled: Performance[] = [];

    for (const p of performances) {
      const effStatus = getEffectivePerformanceStatus(p, refNow, todayIso);
      if (isUnpaidOverdueEvent(p, refNow, todayIso)) {
        unpaidEnded.push(p);
      } else if (effStatus === "scheduled" && p.event_date >= todayIso) {
        upcoming.push(p);
      } else {
        pastOrCanceled.push(p);
      }
    }

    unpaidEnded.sort(
      (a, b) =>
        computePerformanceDueDate(a).localeCompare(computePerformanceDueDate(b)) ||
        a.event_date.localeCompare(b.event_date) ||
        (a.event_time ?? "99:99").localeCompare(b.event_time ?? "99:99"),
    );
    upcoming.sort(
      (a, b) =>
        a.event_date.localeCompare(b.event_date) ||
        (a.event_time ?? "99:99").localeCompare(b.event_time ?? "99:99"),
    );
    pastOrCanceled.sort(
      (a, b) =>
        b.event_date.localeCompare(a.event_date) ||
        (b.event_time ?? "").localeCompare(a.event_time ?? ""),
    );
    return [...unpaidEnded, ...upcoming, ...pastOrCanceled];
  }, [nowDate, performances, todayIso]);

  useEffect(() => {
    setShowAllPerformances(false);
  }, [customer?.id]);

  const isDirty = useMemo(
    () => editMode && !isFormStateEqual(form, baseline),
    [editMode, form, baseline],
  );

  // Sync native <dialog> top-layer modal open/close
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open) {
      if (!dlg.open) {
        if (typeof dlg.showModal === "function") {
          dlg.showModal();
        } else {
          dlg.setAttribute("open", "");
        }
      }
      registerOpenModal(dlg);
      return () => {
        unregisterOpenModal(dlg);
      };
    } else if (dlg.open) {
      if (typeof dlg.close === "function") {
        dlg.close();
      } else {
        dlg.removeAttribute("open");
      }
    }
    unregisterOpenModal(dlg);
  }, [open]);

  const fetchTimeline = useCallback(async (customerId: number) => {
    setTimelineState((prev) => ({ status: "loading", data: prev.data }));
    try {
      const data = await api<CustomerTimelineResponse>(
        "GET",
        `/api/customers/${customerId}/timeline`,
      );
      setTimelineState({ status: "loaded", data });
    } catch {
      setTimelineState((prev) => ({ status: "error", data: prev.data }));
    }
  }, []);

  // Re-initialize drawer when opening a different customer
  useEffect(() => {
    if (!customer) {
      setTimelineState({ status: "idle", data: null });
      setTimelineHasDraft(false);
      setEditMode(false);
      return;
    }
    const next = initialFormState(customer, statuses);
    setForm(next);
    setBaseline(next);
    setEditMode(false);
    setNewProductTitle("");
    setSaving(false);
    setDeleting(false);
    setChangingStatus(false);
    setCancelingFollowup(false);
    setTimelineHasDraft(false);
    setMobileTab("timeline");
    setTimelineState({ status: "loading", data: null });
    void fetchTimeline(customer.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customer?.id]);

  // Keep status, next_contact_date, and followup_due_at in sync when updated outside edit mode
  useEffect(() => {
    if (!customer) return;
    setBaseline((prev) => ({
      ...prev,
      status: customer.status,
      next_contact_date: customer.next_contact_date ?? "",
      followup_due_at: (customer.followup_due_at ?? "").slice(0, 16),
    }));
    setForm((prev) => ({
      ...prev,
      status: customer.status,
      next_contact_date:
        prev.next_contact_date === baseline.next_contact_date
          ? (customer.next_contact_date ?? "")
          : prev.next_contact_date,
      followup_due_at:
        prev.followup_due_at === baseline.followup_due_at
          ? (customer.followup_due_at ?? "").slice(0, 16)
          : prev.followup_due_at,
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customer?.status, customer?.next_contact_date, customer?.followup_due_at]);

  // Refresh timeline when parent notifies
  useEffect(() => {
    if (!customer || timelineRefreshKey === 0) return;
    void fetchTimeline(customer.id);
  }, [customer, timelineRefreshKey, fetchTimeline]);

  const confirmDiscardIfDirty = useCallback(
    async (actionLabel: string): Promise<boolean> => {
      if (saving || deleting) return false;
      if (isDirty || timelineHasDraft) {
        const details =
          isDirty && timelineHasDraft
            ? "יש שינויים שלא נשמרו בפרטי הלקוח וגם טיוטה פתוחה בציר הזמן."
            : timelineHasDraft
              ? "יש טיוטת פעילות פתוחה בציר הזמן שעדיין לא נוספה."
              : "יש שינויים בפרטי הלקוח שעדיין לא נשמרו.";
        const ok = await confirm({
          title: "שינויים שלא נשמרו",
          message: `${actionLabel} בלי לשמור?`,
          details,
          confirmLabel: "המשך בלי לשמור",
          cancelLabel: "חזור לכרטיס",
          tone: "danger",
        });
        if (!ok) return false;
        if (customer && timelineHasDraft) {
          clearTimelineDraft(customer.id);
        }
      }
      return true;
    },
    [confirm, customer, deleting, isDirty, saving, timelineHasDraft],
  );

  const requestClose = useCallback(async () => {
    if (!(await confirmDiscardIfDirty("לצאת מכרטיס הלקוח"))) return;
    onClose();
  }, [confirmDiscardIfDirty, onClose]);

  const handleNavigate = useCallback(
    async (direction: "prev" | "next") => {
      if (direction === "prev" && (!onNavigatePrev || !drawerPosition || drawerPosition.index <= 0)) {
        return;
      }
      if (
        direction === "next" &&
        (!onNavigateNext || !drawerPosition || drawerPosition.index >= drawerPosition.total - 1)
      ) {
        return;
      }
      if (!(await confirmDiscardIfDirty("לעבור ללקוח אחר"))) return;
      if (direction === "prev") onNavigatePrev?.();
      else onNavigateNext?.();
    },
    [confirmDiscardIfDirty, drawerPosition, onNavigateNext, onNavigatePrev],
  );

  const handleCancelEditMode = async () => {
    if (isDirty) {
      const ok = await confirm({
        title: "שינויים שלא נשמרו",
        message: "לבטל את השינויים בפרטי הלקוח?",
        details: "השינויים שערכת לא יישמרו.",
        confirmLabel: "בטל שינויים",
        cancelLabel: "המשך לערוך",
        tone: "danger",
      });
      if (!ok) return;
    }
    setForm(baseline);
    setEditMode(false);
  };

  const updateField = <K extends keyof CustomerFormState>(
    key: K,
    value: CustomerFormState[K],
  ) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const toggleProduct = (key: string) => {
    setForm((prev) => {
      const exists = prev.products.includes(key);
      return {
        ...prev,
        products: exists ? prev.products.filter((k) => k !== key) : [...prev.products, key],
      };
    });
  };

  const handleAddInlineProduct = async () => {
    const title = newProductTitle.trim();
    if (!title || addingProduct) return;
    setAddingProduct(true);
    try {
      const saved = await api<ProductConfig>("POST", "/api/settings/products", { title });
      onProductAdded(saved);
      setForm((prev) => ({
        ...prev,
        products: prev.products.includes(saved.key) ? prev.products : [...prev.products, saved.key],
      }));
      setNewProductTitle("");
      toast(`המופע "${saved.title}" נוסף ונבחר`, "success");
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setAddingProduct(false);
    }
  };

  const handleSaveProfile = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!customer || saving) return;
    if (!isValidOptionalEmail(form.email)) {
      toast("הזן כתובת מייל תקינה", "error");
      return;
    }
    if (!isValidOptionalEmail(form.payer_email)) {
      toast("הזן כתובת מייל תקינה למשלם", "error");
      return;
    }
    if (isPayerPhoneMissing(form)) {
      toast("יש להזין טלפון משלם כאשר הוזן שם משלם", "error");
      return;
    }
    setSaving(true);
    try {
      const updated = await api<Customer>("PUT", `/api/customers/${customer.id}`, {
        full_name: form.full_name,
        role: form.role,
        id_number: form.id_number,
        phone: form.phone,
        email: form.email,
        address: form.address,
        city: form.city,
        region: form.region,
        organization: form.organization,
        products: form.products,
        next_contact_date: form.next_contact_date || null,
        followup_due_at: form.followup_due_at || null,
        tags: form.tags,
        notes: form.notes,
        ...buildCustomerLessonPayload(form),
      });
      const synced = initialFormState(updated, statuses);
      setForm(synced);
      setBaseline(synced);
      setEditMode(false);
      toast("פרטי הלקוח נשמרו", "success");
      await Promise.all([onSaved(), fetchTimeline(customer.id)]);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSaving(false);
    }
  };

  const handleCancelAutoEmail = async () => {
    if (!customer || cancelingFollowup) return;
    setCancelingFollowup(true);
    const prevDue = customer.followup_due_at;
    try {
      await api<Customer>("PUT", `/api/customers/${customer.id}`, {
        followup_due_at: null,
      });
      await onSaved();
      toast("מייל המעקב האוטומטי בוטל", "success", prevDue
        ? {
            label: "בטל",
            onClick: async () => {
              await api<Customer>("PUT", `/api/customers/${customer.id}`, {
                followup_due_at: prevDue,
              });
              await onSaved();
            },
          }
        : undefined);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setCancelingFollowup(false);
    }
  };

  const handleDeleteCustomer = async () => {
    if (!customer || deleting) return;
    const itemCount = timelineState.data?.items.length ?? 0;
    const details =
      itemCount > 0
        ? `יימחקו לצמיתות גם ${itemCount} פריטים בציר הזמן ובהיסטוריית ההודעות.`
        : "כל היסטוריית ההודעות והפעילויות של לקוח זה יימחקו לצמיתות.";
    const ok = await confirm({
      title: `מחיקת לקוח – ${customer.full_name}`,
      message: `למחוק את ${customer.full_name} לצמיתות?`,
      details,
      confirmLabel: "מחק לקוח לצמיתות",
      tone: "danger",
    });
    if (!ok) return;
    setDeleting(true);
    try {
      const res = await api<{ ok: boolean; sheet_warning?: string; calendar_warning?: string }>(
        "DELETE",
        `/api/customers/${customer.id}`,
      );
      const syncWarning = [res.sheet_warning, res.calendar_warning].filter(Boolean).join(" | ");
      if (syncWarning) {
        toast(`הלקוח נמחק, אך ${syncWarning}`, "error");
      } else {
        toast("הלקוח נמחק", "success");
      }
      onClose();
      await onSaved();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setDeleting(false);
    }
  };

  const handleQuickStatus = async (nextStatus: string) => {
    if (!customer || changingStatus) return;
    setChangingStatus(true);
    try {
      await onStatusChange(customer.id, nextStatus);
      await fetchTimeline(customer.id);
    } finally {
      setChangingStatus(false);
    }
  };

  const handleQuickCall = () => {
    setMobileTab("timeline");
    setFocusRequest({ kind: "call", nonce: Date.now() });
  };

  const handleCopy = (value: string, label: string) => {
    if (!value) return;
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(value).catch(() => {});
    }
    toast(`${label} הועתק ללוח`, "success");
  };

  const handleActivityCustomerUpdated = useCallback(
    (updated: Customer) => {
      setBaseline((prev) => ({
        ...prev,
        next_contact_date: updated.next_contact_date ?? "",
      }));
      setForm((prev) => ({
        ...prev,
        next_contact_date: updated.next_contact_date ?? "",
      }));
      void onSaved();
    },
    [onSaved],
  );

  const handleMobileTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      setMobileTab((prev) => (prev === "timeline" ? "details" : "timeline"));
    }
  };

  const contact = customer ? resolveCustomerContact(customer) : null;
  const phoneHref = contact?.phone.replace(/[^\d+]/g, "") ?? "";
  const subtitle = customer
    ? [customer.role, customer.organization, customer.city]
        .map((p) => p.trim())
        .filter((p, idx, arr) => Boolean(p) && arr.indexOf(p) === idx)
        .join(" · ")
    : "";
  const hasUnknownStatus =
    Boolean(customer?.status) && !statuses.some((s) => s.key === customer?.status);
  const currentStatusLabel =
    statuses.find((s) => s.key === customer?.status)?.label ?? customer?.status ?? "";
  const drawerStatusTone = customer ? statusToneClass(customer.status, currentStatusLabel) : "";
  const timelineItems = timelineState.data?.items ?? [];
  const lastContactAt = timelineState.data?.last_contact_at ?? null;

  const urgency = customer ? nextContactUrgency(customer.next_contact_date, todayIso) : "";
  const hasOnlyGeneral =
    Boolean(customer) &&
    customer!.products.length === 1 &&
    customer!.products[0] === "general";
  const displayShows = customer
    ? customer.products
        .filter((k) => k !== "general")
        .map((k) => products[k]?.title ?? k)
    : [];

  const timelineTabId = `${baseId}-tab-timeline`;
  const detailsTabId = `${baseId}-tab-details`;
  const timelinePanelId = `${baseId}-panel-timeline`;
  const detailsPanelId = `${baseId}-panel-details`;

  const handlePointerDown = (e: PointerEvent<HTMLDialogElement>) => {
    const dlg = dialogRef.current;
    if (!dlg) {
      pressedOutsideRef.current = false;
      return;
    }
    pressedOutsideRef.current =
      e.target === dlg && isOutsideDrawer(e.clientX, e.clientY, dlg);
  };

  return (
    <dialog
      ref={dialogRef}
      id="customerDrawer"
      className="drawer-dialog"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        void requestClose();
      }}
      onClose={() => {
        if (dialogRef.current) unregisterOpenModal(dialogRef.current);
      }}
      onPointerDown={handlePointerDown}
      onClick={(e) => {
        const dlg = dialogRef.current;
        const wasPressedOutside = pressedOutsideRef.current;
        pressedOutsideRef.current = false;
        if (e.target !== dlg || !dlg) return;
        const r = dlg.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) {
          void requestClose();
          return;
        }
        if (wasPressedOutside && isOutsideDrawer(e.clientX, e.clientY, dlg)) {
          void requestClose();
        }
      }}
    >
      {customer && (
        <div className="drawer-shell">
          <header className="drawer-header drawer-header-slim">
            <div className="drawer-title-row">
              <div className="drawer-identity">
                <div className="drawer-name-line">
                  <h2 id={titleId}>{customer.full_name}</h2>
                  <select
                    className={`status-inline drawer-status-select${drawerStatusTone ? ` ${drawerStatusTone}` : ""}`}
                    aria-label={`סטטוס עבור ${customer.full_name}`}
                    disabled={changingStatus}
                    value={customer.status}
                    onChange={(e) => void handleQuickStatus(e.target.value)}
                  >
                    {hasUnknownStatus && <option value={customer.status}>{customer.status}</option>}
                    {statuses.map((s) => (
                      <option key={s.key} value={s.key}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="drawer-head-controls">
                {drawerPosition && (
                  <div className="drawer-nav-group" role="group" aria-label="מעבר בין לקוחות">
                    <button
                      type="button"
                      className="drawer-nav-btn"
                      aria-label="לקוח קודם"
                      title="לקוח קודם ברשימה"
                      disabled={drawerPosition.index <= 0 || saving || deleting}
                      onClick={() => void handleNavigate("prev")}
                    >
                      <Icon name="chevron-right" size={16} />
                    </button>
                    <span className="drawer-nav-pos tabular-nums" dir="ltr">
                      {drawerPosition.index + 1} / {drawerPosition.total}
                    </span>
                    <button
                      type="button"
                      className="drawer-nav-btn"
                      aria-label="לקוח הבא"
                      title="לקוח הבא ברשימה"
                      disabled={drawerPosition.index >= drawerPosition.total - 1 || saving || deleting}
                      onClick={() => void handleNavigate("next")}
                    >
                      <Icon name="chevron-left" size={16} />
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  className="icon-close"
                  aria-label="סגור כרטיס לקוח"
                  onClick={() => void requestClose()}
                >
                  <Icon name="x" size={18} />
                </button>
              </div>
            </div>
          </header>

          <div className="drawer-content-wrap">
            {/* Scrollable Context & Action Bar (never consumes sticky viewport on mobile) */}
            <div className="drawer-context-bar">
              {subtitle && <div className="drawer-subtitle">{subtitle}</div>}

              <div className="drawer-context-row">
                <div className="drawer-quick-btns">
                  {contact?.phone ? (
                    <a
                      className="drawer-act-btn btn-call"
                      href={`tel:${phoneHref}`}
                      title={
                        contact.hasPayer && customer.payer_phone?.trim()
                          ? `התקשר למשלם (${contact.name})`
                          : undefined
                      }
                      onClick={handleQuickCall}
                    >
                      <Icon name="phone" size={15} />
                      <span>התקשר</span>
                    </a>
                  ) : (
                    <button
                      type="button"
                      className="drawer-act-btn btn-call"
                      disabled
                      title="אין טלפון"
                    >
                      <Icon name="phone" size={15} />
                      <span>התקשר</span>
                    </button>
                  )}

                  <button
                    type="button"
                    className="drawer-act-btn btn-wa"
                    disabled={!contact?.phone || sendingWhatsapp}
                    title={
                      contact?.phone
                        ? contact.hasPayer
                          ? `תצוגה מקדימה ושליחת וואטסאפ למשלם (${contact.name})`
                          : "תצוגה מקדימה ושליחת וואטסאפ"
                        : "אין טלפון"
                    }
                    onClick={() => void onSendWhatsapp(customer.id)}
                  >
                    <Icon name="whatsapp" size={15} />
                    <span>{sendingWhatsapp ? "פותח…" : "וואטסאפ"}</span>
                  </button>

                  <button
                    type="button"
                    className="drawer-act-btn btn-mail"
                    disabled={!contact?.email}
                    title={
                      contact?.email
                        ? contact.hasPayer
                          ? `תצוגה מקדימה ושליחת מייל למשלם (${contact.email})`
                          : `תצוגה מקדימה ושליחת מייל ל-${contact.email}`
                        : "אין אימייל"
                    }
                    onClick={() => void onSendEmail(customer.id)}
                  >
                    <Icon name="mail" size={15} />
                    <span>מייל</span>
                  </button>
                </div>

                {/* Compact 1-Line "Next Step" Strip with single Snooze dropdown */}
                <div className="drawer-next-step">
                  <div className="next-step-info">
                    {customer.next_contact_date ? (
                      <span
                        className={`due-pill tabular-nums ${
                          urgency === "is-overdue"
                            ? "due-overdue"
                            : urgency === "is-today"
                              ? "due-today"
                              : "due-muted"
                        }`}
                      >
                        <Icon
                          name={urgency === "is-overdue" ? "calendar-clock" : "calendar"}
                          size={13}
                        />
                        <span>
                          {urgency === "is-overdue"
                            ? `באיחור · ${fmtDayMonth(customer.next_contact_date)}`
                            : urgency === "is-today"
                              ? `היום · ${fmtDayMonth(customer.next_contact_date)}`
                              : `שיחה ב-${fmtDateFull(customer.next_contact_date)}`}
                        </span>
                      </span>
                    ) : (
                      <span className="due-pill due-muted">ללא תזכורת שיחה</span>
                    )}

                    {customer.followup_due_at && (
                      <span className="show-pill show-pill-mail tabular-nums">
                        <Icon name="mail" size={12} />
                        <span>מייל מעקב: {fmtDayMonth(customer.followup_due_at)}</span>
                        <button
                          type="button"
                          className="pill-cancel-btn"
                          disabled={cancelingFollowup}
                          onClick={() => void handleCancelAutoEmail()}
                        >
                          בטל
                        </button>
                      </span>
                    )}
                  </div>

                  {onSnoozeCustomer && (
                    <ActionMenu
                      triggerLabel="דחה"
                      menuLabel={`דחיית שיחה ל${customer.full_name}`}
                      disabled={snoozing}
                      items={[
                        {
                          id: "snooze-3",
                          label: "דחה ב-3 ימים",
                          icon: "clock",
                          onSelect: () => void onSnoozeCustomer(customer.id, 3),
                        },
                        {
                          id: "snooze-7",
                          label: "דחה בשבוע",
                          icon: "calendar",
                          onSelect: () => void onSnoozeCustomer(customer.id, 7),
                        },
                      ]}
                    />
                  )}
                </div>
              </div>
            </div>

            {/* Clean Underline Mobile Tabs with full ARIA tablist + keyboard support */}
            <div
              className="drawer-mobile-tabs"
              role="tablist"
              aria-label="תצוגת כרטיס לקוח"
              onKeyDown={handleMobileTabKeyDown}
            >
              <button
                id={timelineTabId}
                type="button"
                role="tab"
                aria-selected={mobileTab === "timeline"}
                aria-controls={timelinePanelId}
                tabIndex={mobileTab === "timeline" ? 0 : -1}
                className={mobileTab === "timeline" ? "on" : ""}
                onClick={() => setMobileTab("timeline")}
              >
                <span>פעילות והיסטוריה</span>
                {timelineItems.length > 0 && (
                  <span className="tab-badge tabular-nums">{timelineItems.length}</span>
                )}
              </button>
              <button
                id={detailsTabId}
                type="button"
                role="tab"
                aria-selected={mobileTab === "details"}
                aria-controls={detailsPanelId}
                tabIndex={mobileTab === "details" ? 0 : -1}
                className={mobileTab === "details" ? "on" : ""}
                onClick={() => setMobileTab("details")}
              >
                <span>פרטי לקוח</span>
                {isDirty && <span className="dirty-dot" aria-label="יש שינויים שלא נשמרו" />}
              </button>
            </div>

            <div className={`drawer-body mobile-tab-${mobileTab}`}>
            {/* Right Pane: Read-First Profile Summary OR Explicit Edit Mode */}
            <section
              id={detailsPanelId}
              role="tabpanel"
              aria-labelledby={detailsTabId}
              className="drawer-col-details"
            >
              {!editMode ? (
                <div className="drawer-read-scroll">
                  <div className="drawer-pane-head">
                    <h3>פרטי לקוח</h3>
                    <button
                      type="button"
                      id="editProfileBtn"
                      className="ghost compact-btn"
                      onClick={() => setEditMode(true)}
                    >
                      <Icon name="pencil" size={14} />
                      <span>ערוך פרטים</span>
                    </button>
                  </div>

                  {/* Unclipped Contact Info Card */}
                  <div className="read-card">
                    <div className="read-row">
                      <div className="read-row-val">
                        <span className="read-label">טלפון</span>
                        <span className="read-value tabular-nums" dir="ltr">
                          {customer.phone || "לא הוזן טלפון"}
                        </span>
                      </div>
                      {customer.phone && (
                        <button
                          type="button"
                          className="ghost compact-btn"
                          onClick={() => handleCopy(customer.phone, "מספר הטלפון")}
                        >
                          <Icon name="copy" size={14} />
                          <span>העתק</span>
                        </button>
                      )}
                    </div>

                    <div className="read-row read-row-sep">
                      <div className="read-row-val">
                        <span className="read-label">כתובת מייל</span>
                        <span className="read-value read-email" dir="ltr">
                          {customer.email || "לא הוזנה כתובת מייל"}
                        </span>
                      </div>
                      {customer.email && (
                        <button
                          type="button"
                          className="ghost compact-btn"
                          aria-label="העתק כתובת מייל"
                          onClick={() => handleCopy(customer.email, "כתובת המייל")}
                        >
                          <Icon name="copy" size={14} />
                          <span>העתק</span>
                        </button>
                      )}
                    </div>

                    {(customer.address ||
                      customer.city ||
                      customer.region ||
                      customer.id_number ||
                      customer.trusted_student ||
                      (customer.prepaid_lesson_credits ?? 0) > 0 ||
                      pendingReceipts.length > 0) && (
                      <div className="read-row read-row-sep read-extra-grid">
                        {(customer.address || customer.city || customer.region) && (
                          <div className="read-row-val">
                            <span className="read-label">מיקום וכתובת</span>
                            <span className="read-value">
                              {[customer.address, customer.city, customer.region]
                                .filter(Boolean)
                                .join(" · ")}
                            </span>
                          </div>
                        )}
                        {(customer.prepaid_lesson_credits ?? 0) > 0 && (
                          <div className="read-row-val">
                            <span className="read-label">יתרת כרטיסייה</span>
                            <span className="read-value tabular-nums">
                              {customer.prepaid_lesson_credits === 1
                                ? "זיכוי 1"
                                : `${customer.prepaid_lesson_credits} זיכויים`}
                            </span>
                          </div>
                        )}
                        {pendingReceipts.length > 0 && (
                          <div className="read-row-val">
                            <span className="read-label">קבלות ממתינות (Sumit)</span>
                            <span className="read-value">
                              <span className="show-pill show-pill-pending-receipt tabular-nums">
                                <Icon name="receipt" size={12} />
                                <span>
                                  {pendingReceipts.length === 1
                                    ? `קבלה #${pendingReceipts[0]!.doc_number ?? pendingReceipts[0]!.doc_id} (${fmtCurrencyIls(Math.abs(pendingReceipts[0]!.total_agorot) / 100)}) — תשויך בקביעת אירוע`
                                    : `${pendingReceipts.length} קבלות ממתינות — ניתנות לשיוך בקביעת אירוע`}
                                </span>
                              </span>
                            </span>
                          </div>
                        )}
                        {customer.trusted_student && (
                          <div className="read-row-val">
                            <span className="read-label">תזכורות תשלום</span>
                            <span className="read-value">
                              <span className="show-pill show-pill-trusted">
                                לקוח מהימן — ללא תזכורת לפני המפגש
                              </span>
                            </span>
                          </div>
                        )}
                        {customer.id_number && (
                          <div className="read-row-val">
                            <span className="read-label">ת"ז / ח"פ</span>
                            <span className="read-value tabular-nums" dir="ltr">
                              {customer.id_number}
                            </span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Dedicated Payer Card (when any payer contact field is set) */}
                  {contact?.hasPayer && (
                    <div className="read-block read-payer-block">
                      <div className="read-block-head">
                        <span className="read-block-title">פרטי משלם</span>
                        <span className="read-payer-hint">כל ההודעות והמיילים נשלחים למשלם</span>
                      </div>
                      <div className="read-card read-payer-card">
                        {customer.payer_name?.trim() && (
                          <div className="read-row">
                            <div className="read-row-val">
                              <span className="read-label">שם משלם</span>
                              <span className="read-value">{customer.payer_name}</span>
                            </div>
                          </div>
                        )}

                        {customer.payer_phone?.trim() && (
                          <div
                            className={`read-row${customer.payer_name?.trim() ? " read-row-sep" : ""}`}
                          >
                            <div className="read-row-val">
                              <span className="read-label">טלפון משלם</span>
                              <span className="read-value tabular-nums" dir="ltr">
                                {customer.payer_phone}
                              </span>
                            </div>
                            <button
                              type="button"
                              className="ghost compact-btn"
                              aria-label="העתק טלפון משלם"
                              onClick={() =>
                                handleCopy(customer.payer_phone ?? "", "מספר הטלפון של המשלם")
                              }
                            >
                              <Icon name="copy" size={14} />
                              <span>העתק</span>
                            </button>
                          </div>
                        )}

                        {customer.payer_email?.trim() && (
                          <div
                            className={`read-row${
                              customer.payer_name?.trim() || customer.payer_phone?.trim()
                                ? " read-row-sep"
                                : ""
                            }`}
                          >
                            <div className="read-row-val">
                              <span className="read-label">כתובת מייל משלם</span>
                              <span className="read-value read-email" dir="ltr">
                                {customer.payer_email}
                              </span>
                            </div>
                            <button
                              type="button"
                              className="ghost compact-btn"
                              aria-label="העתק כתובת מייל משלם"
                              onClick={() =>
                                handleCopy(customer.payer_email ?? "", "כתובת המייל של המשלם")
                              }
                            >
                              <Icon name="copy" size={14} />
                              <span>העתק</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Active recurring series for this customer */}
                  {recurringSeries.filter((s) => s.active).length > 0 && (
                    <div className="read-block">
                      <span className="read-block-title">מערכת אירועים קבועה</span>
                      <div className="read-tags">
                        {recurringSeries
                          .filter((s) => s.active)
                          .map((s) => (
                            <span key={s.id} className="show-pill show-pill-credit tabular-nums">
                              {s.interval_weeks === 2
                                ? `פעם בשבועיים · יום ${HEBREW_WEEKDAYS_SHORT[s.weekday] ?? s.weekday}`
                                : `כל יום ${HEBREW_WEEKDAYS_SHORT[s.weekday] ?? s.weekday}`}
                              {s.event_time ? ` ב-${s.event_time}` : ""}
                              {s.price_ils !== null ? ` · ${fmtCurrencyIls(s.price_ils)}` : ""}
                            </span>
                          ))}
                      </div>
                    </div>
                  )}

                  {/* Shows / Services */}
                  <div className="read-block">
                    <span className="read-block-title">שירותים ומוצרים</span>
                    <div className="read-tags">
                      {hasOnlyGeneral ? (
                        <span className="show-pill show-pill-warn">דרוש סיווג מופע</span>
                      ) : displayShows.length > 0 ? (
                        displayShows.map((title) => (
                          <span key={title} className="show-pill">
                            {title}
                          </span>
                        ))
                      ) : (
                        <span className="muted-inline">טרם נבחרו שירותים</span>
                      )}
                    </div>
                  </div>

                  {/* Linked Events Summary */}
                  <div className="read-block">
                    <div className="read-block-head">
                      <span className="read-block-title">
                        אירועים ומפגשים ({performances.length})
                      </span>
                      <div className="drawer-perf-head-btns">
                        {onIssueSumitDocument && performances.length > 0 && (
                          <button
                            type="button"
                            className="link-inline"
                            onClick={() => onIssueSumitDocument(customer.id, "payment_request")}
                          >
                            <Icon name="receipt" size={13} />
                            <span>הפק מסמך (Sumit)</span>
                          </button>
                        )}
                        {(onSchedulePerformance || onScheduleLesson) && (
                          <button
                            type="button"
                            id="scheduleCustomerPerfBtn"
                            className="link-inline"
                            onClick={() =>
                              (onSchedulePerformance ?? onScheduleLesson)!(customer.id)
                            }
                          >
                            <Icon name="plus" size={13} />
                            <span>קבע אירוע</span>
                          </button>
                        )}
                      </div>
                    </div>
                    {performances.length === 0 ? (
                      <div className="read-card read-note-box">
                        <p className="muted-inline">אין עדיין אירועים משויכים.</p>
                      </div>
                    ) : (
                      <div className="drawer-perf-list">
                        {(showAllPerformances
                          ? sortedPerformances
                          : sortedPerformances.slice(0, 5)
                        ).map((p) => {
                            const effStatus = getEffectivePerformanceStatus(
                              p,
                              nowDate ?? new Date(),
                              todayIso,
                            );
                            const meta = PERFORMANCE_STATUS_META[effStatus];
                            const payMeta = PAYMENT_STATUS_META[p.payment_status ?? "unpaid"];
                            const showName = performanceTitle(p, products);
                            return (
                              <button
                                key={p.id}
                                type="button"
                                className={`drawer-perf-item ${meta.toneClass}`}
                                onClick={() => onEditPerformance?.(p)}
                              >
                                <div className="drawer-perf-main">
                                  <strong>
                                    {p.series_id ? "↻ " : ""}
                                    {showName}
                                  </strong>
                                  <span className="drawer-perf-when tabular-nums">
                                    {fmtDayMonth(p.event_date)}
                                    {p.event_time ? ` · ${p.event_time}` : ""}
                                    {p.location ? ` · ${p.location}` : ""}
                                  </span>
                                </div>
                                <div className="drawer-perf-side">
                                  {p.price_ils !== null && (
                                    <span className="drawer-perf-price tabular-nums">
                                      {p.payment_status === "partially_paid"
                                        ? `${fmtCurrencyIls(p.price_ils)} · יתרה ${fmtCurrencyIls(getRemainingBalanceIls(p) ?? p.price_ils)}`
                                        : fmtCurrencyIls(p.price_ils)}
                                    </span>
                                  )}
                                  <span className={`perf-status-pill ${meta.toneClass}`}>
                                    {meta.label}
                                  </span>
                                  {p.status !== "canceled" && (
                                    <span className={`perf-pay-pill ${payMeta.toneClass}`}>
                                      {payMeta.label}
                                    </span>
                                  )}
                                  {p.status !== "canceled" && isDeferredPaymentTerms(p.payment_terms) && (
                                    <span
                                      className="perf-terms-pill tabular-nums"
                                      title={`מועד תשלום: ${fmtDateFull(computePerformanceDueDate(p))}`}
                                    >
                                      {formatPaymentTermsBadge(p)}
                                    </span>
                                  )}
                                  {p.status !== "canceled" &&
                                    isOpenPaymentStatus(p.payment_status) &&
                                    p.payment_reminder_snoozed_until &&
                                    p.payment_reminder_snoozed_until > todayIso && (
                                      <span
                                        className="perf-snoozed-pill tabular-nums"
                                        title={`תזכורת תשלום נדחתה עד ${fmtDateFull(p.payment_reminder_snoozed_until)}`}
                                      >
                                        תזכורת עד {fmtDayMonth(p.payment_reminder_snoozed_until)}
                                      </span>
                                    )}
                                </div>
                              </button>
                            );
                          })}
                        {sortedPerformances.length > 5 && (
                          <button
                            type="button"
                            className="link-inline drawer-perf-more-btn"
                            onClick={() => setShowAllPerformances((v) => !v)}
                          >
                            {showAllPerformances
                              ? "הצג פחות"
                              : `הצג את כל ${sortedPerformances.length} האירועים`}
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Pinned Note */}
                  <div className="read-block">
                    <span className="read-block-title">הערה נעוצה לשיחה</span>
                    <div className="read-card read-note-box">
                      {customer.notes ? (
                        <p>{customer.notes}</p>
                      ) : (
                        <p className="muted-inline">
                          אין עדיין הערה נעוצה — לחצי על "ערוך פרטים" כדי להוסיף סיכום קצר.
                        </p>
                      )}
                    </div>
                  </div>

                  {customer.tags && (
                    <div className="read-block">
                      <span className="read-block-title">תגיות</span>
                      <div className="read-tags">
                        {customer.tags
                          .split(",")
                          .map((t) => t.trim())
                          .filter(Boolean)
                          .map((tag) => (
                            <span key={tag} className="show-pill">
                              {tag}
                            </span>
                          ))}
                      </div>
                    </div>
                  )}

                  {/* Quiet Metadata + Danger Zone */}
                  <div className="read-meta-footer">
                    <span>קשר אחרון: {fmtRelativeDays(lastContactAt)}</span>
                    <span>נוצר ב-{fmtDateFull(customer.created_at)}</span>
                    {customer.source && <span>מקור: {customer.source}</span>}
                  </div>

                  <div className="drawer-danger-zone">
                    <button
                      type="button"
                      id="delBtn"
                      className="danger-subtle"
                      disabled={deleting || saving}
                      onClick={() => void handleDeleteCustomer()}
                    >
                      <Icon name="trash" size={14} />
                      <span>{deleting ? "מוחק…" : "מחק לקוח לצמיתות"}</span>
                    </button>
                  </div>
                </div>
              ) : (
                <form
                  id="drawerProfileForm"
                  className="drawer-details-form"
                  onSubmit={(e) => void handleSaveProfile(e)}
                >
                  <div className="drawer-details-scroll">
                    <div className="drawer-pane-head">
                      <h3>עריכת פרטי לקוח</h3>
                      <button
                        type="button"
                        className="ghost compact-btn"
                        disabled={saving}
                        onClick={() => void handleCancelEditMode()}
                      >
                        חזור לתצוגה
                      </button>
                    </div>

                    <CustomerFormFields
                      form={form}
                      statuses={statuses}
                      products={products}
                      isEditing
                      hideStatusField
                      notesLabel="הערה נעוצה / סיכום"
                      notesPlaceholder="מידע קבוע על הלקוח (העדפות, קהל, רקע כללי)…"
                      newProductTitle={newProductTitle}
                      addingProduct={addingProduct}
                      onUpdateField={updateField}
                      onToggleProduct={toggleProduct}
                      onNewProductTitleChange={setNewProductTitle}
                      onAddInlineProduct={() => void handleAddInlineProduct()}
                      onManageStatuses={onManageStatuses}
                      orgListId={orgListId}
                      roleListId={roleListId}
                    />
                  </div>

                  <div className="drawer-save-bar is-dirty">
                    <span className="drawer-dirty-hint">
                      {isDirty ? "יש שינויים שלא נשמרו" : "מצב עריכה פעיל"}
                    </span>
                    <div className="drawer-save-actions">
                      <button
                        type="button"
                        className="ghost"
                        disabled={saving}
                        onClick={() => void handleCancelEditMode()}
                      >
                        ביטול
                      </button>
                      <button type="submit" className="primary" disabled={saving || !isDirty}>
                        {saving ? "שומר…" : "שמור שינויים"}
                      </button>
                    </div>
                  </div>
                </form>
              )}
            </section>

            {/* Left Pane: Activity Timeline + Pinned Mobile Context Strip */}
            <section
              id={timelinePanelId}
              role="tabpanel"
              aria-labelledby={timelineTabId}
              className="drawer-col-timeline"
            >
              {(displayShows.length > 0 || customer.notes) && (
                <div className="mobile-context-strip mobile-only-flex">
                  <div className="mobile-context-text">
                    {displayShows.length > 0 && (
                      <strong>{displayShows.slice(0, 2).join(" · ")}</strong>
                    )}
                    {customer.notes && <span>{customer.notes}</span>}
                  </div>
                </div>
              )}

              <CustomerActivityTimeline
                customerId={customer.id}
                items={timelineItems}
                products={products}
                loading={timelineState.status === "loading"}
                error={timelineState.status === "error"}
                focusRequest={focusRequest}
                onRefresh={() => fetchTimeline(customer.id)}
                onCustomerUpdated={handleActivityCustomerUpdated}
                onDraftChange={setTimelineHasDraft}
                onEditPerformance={onEditPerformance}
              />
            </section>
            </div>
          </div>
        </div>
      )}
    </dialog>
  );
}
