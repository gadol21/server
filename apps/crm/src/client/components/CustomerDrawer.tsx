import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type PointerEvent } from "react";
import type {
  Customer,
  CustomerTimelineResponse,
  ManualActivityKind,
  ProductConfig,
  StatusConfig,
} from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import { fmtDateFull, fmtRelativeDays } from "../dateUtils.js";
import { statusToneClass } from "../statusTone.js";
import { clearTimelineDraft } from "../timelineDraft.js";
import { useConfirm } from "./ConfirmDialog.js";
import { CustomerActivityTimeline } from "./CustomerActivityTimeline.js";
import {
  CustomerFormFields,
  initialFormState,
  isFormStateEqual,
  type CustomerFormState,
} from "./CustomerFormFields.js";
import { Icon } from "./Icon.js";
import { useToast } from "./Toast.js";

export interface CustomerDrawerProps {
  customer: Customer | null;
  statuses: readonly StatusConfig[];
  products: Record<string, { title: string }>;
  todayIso: string;
  timelineRefreshKey: number;
  sendingWhatsapp?: boolean;
  drawerPosition?: { index: number; total: number } | null;
  onClose: () => void;
  onNavigatePrev?: () => void;
  onNavigateNext?: () => void;
  onSaved: () => Promise<void>;
  onProductAdded: (product: ProductConfig) => void;
  onManageStatuses: () => void;
  onStatusChange: (id: number, status: string) => Promise<void>;
  onSendWhatsapp: (id: number) => Promise<void>;
  onSendEmail: (id: number) => Promise<void>;
}

type DrawerMobileTab = "timeline" | "details";

function isOutsideDrawer(clientX: number, clientY: number, dlg: HTMLDialogElement): boolean {
  const r = dlg.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return false;
  return clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom;
}

export function CustomerDrawer({
  customer,
  statuses,
  products,
  todayIso,
  timelineRefreshKey,
  sendingWhatsapp = false,
  drawerPosition = null,
  onClose,
  onNavigatePrev,
  onNavigateNext,
  onSaved,
  onProductAdded,
  onManageStatuses,
  onStatusChange,
  onSendWhatsapp,
  onSendEmail,
}: CustomerDrawerProps) {
  const open = customer !== null;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressedOutsideRef = useRef(false);
  const titleId = useId();
  const orgListId = useId();
  const roleListId = useId();
  const toast = useToast();
  const confirm = useConfirm();

  const [form, setForm] = useState<CustomerFormState>(() => initialFormState(customer, statuses));
  const [baseline, setBaseline] = useState<CustomerFormState>(() =>
    initialFormState(customer, statuses),
  );
  const [newProductTitle, setNewProductTitle] = useState("");
  const [addingProduct, setAddingProduct] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [changingStatus, setChangingStatus] = useState(false);
  const [timelineHasDraft, setTimelineHasDraft] = useState(false);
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

  const isDirty = useMemo(() => !isFormStateEqual(form, baseline), [form, baseline]);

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
    } else if (dlg.open) {
      if (typeof dlg.close === "function") {
        dlg.close();
      } else {
        dlg.removeAttribute("open");
      }
    }
  }, [open]);

  const fetchTimeline = useCallback(async (customerId: number) => {
    setTimelineState((prev) => ({ status: "loading", data: prev.data }));
    try {
      const data = await api<CustomerTimelineResponse>("GET", `/api/customers/${customerId}/timeline`);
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
      return;
    }
    const next = initialFormState(customer, statuses);
    setForm(next);
    setBaseline(next);
    setNewProductTitle("");
    setSaving(false);
    setDeleting(false);
    setChangingStatus(false);
    setTimelineHasDraft(false);
    setMobileTab("timeline");
    setTimelineState({ status: "loading", data: null });
    void fetchTimeline(customer.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customer?.id]);

  // Keep status and next_contact_date in sync when updated via header actions or activity composer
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

  // Refresh timeline when parent notifies (e.g. after WhatsApp/Email/Status action)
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
      toast(`המוצר "${saved.title}" נוסף ונבחר`, "success");
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setAddingProduct(false);
    }
  };

  const handleSaveProfile = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!customer || saving) return;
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
      });
      const synced = initialFormState(updated, statuses);
      setForm(synced);
      setBaseline(synced);
      toast("השינויים נשמרו", "success");
      await Promise.all([onSaved(), fetchTimeline(customer.id)]);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSaving(false);
    }
  };

  const handleResetProfile = () => {
    setForm(baseline);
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
      await api("DELETE", `/api/customers/${customer.id}`);
      toast("הלקוח נמחק", "success");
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

  const handleQuickWhatsapp = async () => {
    if (!customer || sendingWhatsapp) return;
    await onSendWhatsapp(customer.id);
  };

  const handleQuickEmail = async () => {
    if (!customer) return;
    await onSendEmail(customer.id);
  };

  const handleQuickCall = () => {
    setMobileTab("timeline");
    setFocusRequest({ kind: "call", nonce: Date.now() });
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

  const phoneHref = customer?.phone.replace(/[^\d+]/g, "") ?? "";
  const subtitle = customer ? [customer.role, customer.organization].filter(Boolean).join(" · ") : "";
  const hasUnknownStatus =
    Boolean(customer?.status) && !statuses.some((s) => s.key === customer?.status);
  const currentStatusLabel =
    statuses.find((s) => s.key === customer?.status)?.label ?? customer?.status ?? "";
  const drawerStatusTone = customer ? statusToneClass(customer.status, currentStatusLabel) : "";
  const timelineItems = timelineState.data?.items ?? [];
  const lastContactAt = timelineState.data?.last_contact_at ?? null;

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
          <header className="drawer-header">
            <div className="drawer-title-row">
              <div className="drawer-identity">
                <h2 id={titleId}>{customer.full_name}</h2>
                {subtitle && <div className="drawer-subtitle">{subtitle}</div>}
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
                    <span className="drawer-nav-pos" dir="ltr">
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

            <div className="drawer-action-bar">
              <div className="drawer-status-wrap">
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
                <button
                  type="button"
                  className="link-inline desktop-only-meta"
                  title="עריכת רשימת הסטטוסים"
                  onClick={onManageStatuses}
                >
                  <Icon name="settings" size={13} />
                  <span>ערוך סטטוסים</span>
                </button>
              </div>

              <div className="drawer-quick-btns">
                {customer.phone ? (
                  <a
                    className="drawer-act-btn btn-call"
                    href={`tel:${phoneHref}`}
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
                  disabled={!customer.phone || sendingWhatsapp}
                  title={customer.phone ? "שלח וואטסאפ" : "אין טלפון"}
                  onClick={() => void handleQuickWhatsapp()}
                >
                  <Icon name="whatsapp" size={15} />
                  <span>{sendingWhatsapp ? "פותח…" : "וואטסאפ"}</span>
                </button>

                <button
                  type="button"
                  className="drawer-act-btn btn-mail"
                  disabled={!customer.email}
                  title={customer.email ? `תצוגה מקדימה ושליחת מייל ל-${customer.email}` : "אין אימייל"}
                  onClick={() => void handleQuickEmail()}
                >
                  <Icon name="mail" size={15} />
                  <span>מייל</span>
                </button>
              </div>
            </div>

            <div className="drawer-meta-strip">
              <span className="drawer-meta-pill">
                <Icon name="history" size={13} />
                <span>קשר אחרון: {fmtRelativeDays(lastContactAt)}</span>
              </span>
              {customer.next_contact_date && (
                <span
                  className={`date-pill ${
                    customer.next_contact_date < todayIso
                      ? "overdue"
                      : customer.next_contact_date === todayIso
                        ? "today"
                        : "upcoming"
                  }`}
                >
                  {customer.next_contact_date < todayIso
                    ? `באיחור · ${fmtDateFull(customer.next_contact_date)}`
                    : customer.next_contact_date === todayIso
                      ? `היום · ${fmtDateFull(customer.next_contact_date)}`
                      : `קשר הבא · ${fmtDateFull(customer.next_contact_date)}`}
                </span>
              )}
              <span className="drawer-meta-pill muted desktop-only-meta">
                נוצר ב-{fmtDateFull(customer.created_at)}
              </span>
              {customer.source && (
                <span className="drawer-meta-pill muted desktop-only-meta">מקור: {customer.source}</span>
              )}
            </div>

            <div className="drawer-mobile-tabs" role="tablist" aria-label="תצוגת כרטיס לקוח">
              <button
                type="button"
                role="tab"
                aria-selected={mobileTab === "timeline"}
                className={mobileTab === "timeline" ? "on" : ""}
                onClick={() => setMobileTab("timeline")}
              >
                <span>פעילות והיסטוריה</span>
                {timelineItems.length > 0 && (
                  <span className="tab-badge">{timelineItems.length}</span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mobileTab === "details"}
                className={mobileTab === "details" ? "on" : ""}
                onClick={() => setMobileTab("details")}
              >
                <span>פרטי לקוח</span>
                {isDirty && <span className="dirty-dot" aria-label="יש שינויים שלא נשמרו" />}
              </button>
            </div>
          </header>

          <div className={`drawer-body mobile-tab-${mobileTab}`}>
            <section className="drawer-col-details" aria-label="פרטי לקוח">
              <form
                id="drawerProfileForm"
                className="drawer-details-form"
                onSubmit={(e) => void handleSaveProfile(e)}
              >
                <div className="drawer-details-scroll">
                  <div className="mobile-details-meta">
                    <span className="drawer-meta-pill muted">
                      נוצר ב-{fmtDateFull(customer.created_at)}
                    </span>
                    {customer.source && (
                      <span className="drawer-meta-pill muted">מקור: {customer.source}</span>
                    )}
                    <button
                      type="button"
                      className="link-inline"
                      onClick={onManageStatuses}
                    >
                      <Icon name="settings" size={13} />
                      <span>ערוך סטטוסים</span>
                    </button>
                  </div>

                  <CustomerFormFields
                    form={form}
                    statuses={statuses}
                    products={products}
                    isEditing
                    hideStatusField
                    notesLabel="הערות קבועות / סיכום"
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

                  <div className="drawer-danger-zone">
                    <button
                      type="button"
                      id="delBtn"
                      className="danger"
                      disabled={deleting || saving}
                      onClick={() => void handleDeleteCustomer()}
                    >
                      <Icon name="trash" size={14} />
                      <span>{deleting ? "מוחק…" : "מחק לקוח לצמיתות"}</span>
                    </button>
                  </div>
                </div>

                {isDirty ? (
                  <div className="drawer-save-bar is-dirty">
                    <span className="drawer-dirty-hint">יש שינויים שלא נשמרו</span>
                    <div className="drawer-save-actions">
                      <button
                        type="button"
                        className="ghost"
                        disabled={saving}
                        onClick={handleResetProfile}
                      >
                        ביטול שינויים
                      </button>
                      <button type="submit" className="primary" disabled={saving}>
                        {saving ? "שומר…" : "שמור שינויים"}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="drawer-save-bar is-saved" aria-live="polite">
                    <Icon name="check-circle" size={15} />
                    <span>כל הפרטים שמורים</span>
                  </div>
                )}
              </form>
            </section>

            <section className="drawer-col-timeline" aria-label="ציר זמן ופעילויות">
              <CustomerActivityTimeline
                customerId={customer.id}
                items={timelineItems}
                loading={timelineState.status === "loading"}
                error={timelineState.status === "error"}
                focusRequest={focusRequest}
                onDraftChange={setTimelineHasDraft}
                onRefresh={() => fetchTimeline(customer.id)}
                onCustomerUpdated={handleActivityCustomerUpdated}
              />
            </section>
          </div>
        </div>
      )}
    </dialog>
  );
}
