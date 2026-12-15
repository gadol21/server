import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  PERFORMANCE_STATUSES,
  type Customer,
  type Performance,
  type PerformanceStatus,
} from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import { fmtDateWithWeekday } from "../dateUtils.js";
import { PERFORMANCE_STATUS_META } from "../performanceLabels.js";
import { useConfirm } from "./ConfirmDialog.js";
import { Icon } from "./Icon.js";
import { ModalDialog } from "./ModalDialog.js";
import { useToast } from "./Toast.js";

export interface PerformanceDialogProps {
  open: boolean;
  performance: Performance | null;
  initialDate?: string | null;
  initialCustomerId?: number | null;
  customers: readonly Customer[];
  products: Record<string, { title: string }>;
  onClose: () => void;
  onSaved: (affectedCustomerId: number) => Promise<void>;
  onCustomerQuickCreated: () => Promise<void>;
  onOpenCustomerDrawer?: (customerId: number) => void;
}

interface PerformanceFormState {
  customerId: number | null;
  eventDate: string;
  eventTime: string;
  durationMinutes: string;
  productKey: string;
  location: string;
  priceIls: string;
  status: PerformanceStatus;
  notes: string;
  activateCustomer: boolean;
}

function defaultCustomerLocation(c: Customer | undefined): string {
  if (!c) return "";
  return [c.organization, c.city].map((s) => s.trim()).filter(Boolean).join(", ");
}

function defaultCustomerProduct(
  c: Customer | undefined,
  products: Record<string, { title: string }>,
): string {
  if (!c) return "";
  const match = c.products.find((k) => k !== "general" && Boolean(products[k]));
  return match ?? "";
}

function buildInitialState(
  performance: Performance | null,
  initialDate: string | null | undefined,
  initialCustomerId: number | null | undefined,
  customers: readonly Customer[],
  products: Record<string, { title: string }>,
): PerformanceFormState {
  if (performance) {
    return {
      customerId: performance.customer_id,
      eventDate: performance.event_date,
      eventTime: performance.event_time ?? "",
      durationMinutes: String(performance.duration_minutes || 60),
      productKey: performance.product_key ?? "",
      location: performance.location,
      priceIls: performance.price_ils !== null ? String(performance.price_ils) : "",
      status: performance.status,
      notes: performance.notes,
      activateCustomer: false,
    };
  }
  const cust =
    initialCustomerId !== null && initialCustomerId !== undefined
      ? customers.find((c) => c.id === initialCustomerId)
      : undefined;
  return {
    customerId: cust ? cust.id : null,
    eventDate: initialDate ?? "",
    eventTime: "",
    durationMinutes: "60",
    productKey: defaultCustomerProduct(cust, products),
    location: defaultCustomerLocation(cust),
    priceIls: "",
    status: "scheduled",
    notes: "",
    activateCustomer: true,
  };
}

function isStateEqual(a: PerformanceFormState, b: PerformanceFormState): boolean {
  return (
    a.customerId === b.customerId &&
    a.eventDate === b.eventDate &&
    a.eventTime === b.eventTime &&
    a.durationMinutes === b.durationMinutes &&
    a.productKey === b.productKey &&
    a.location === b.location &&
    a.priceIls === b.priceIls &&
    a.status === b.status &&
    a.notes === b.notes
  );
}

export function PerformanceDialog({
  open,
  performance,
  initialDate,
  initialCustomerId,
  customers,
  products,
  onClose,
  onSaved,
  onCustomerQuickCreated,
  onOpenCustomerDrawer,
}: PerformanceDialogProps) {
  const titleId = useId();
  const comboboxInputId = useId();
  const listboxId = useId();
  const dateInputId = useId();
  const dateErrorId = useId();
  const timeInputId = useId();
  const locationInputId = useId();
  const priceInputId = useId();
  const priceErrorId = useId();
  const productSelectId = useId();
  const notesId = useId();
  const durationId = useId();
  const quickNameId = useId();
  const quickPhoneId = useId();

  const toast = useToast();
  const confirm = useConfirm();
  const dateRef = useRef<HTMLInputElement>(null);
  const customerSearchRef = useRef<HTMLInputElement>(null);
  const comboboxRef = useRef<HTMLDivElement>(null);
  const quickNameRef = useRef<HTMLInputElement>(null);

  const [form, setForm] = useState<PerformanceFormState>(() =>
    buildInitialState(performance, initialDate, initialCustomerId, customers, products),
  );
  const [baseline, setBaseline] = useState<PerformanceFormState>(() =>
    buildInitialState(performance, initialDate, initialCustomerId, customers, products),
  );

  const [customerSearch, setCustomerSearch] = useState("");
  const [comboboxOpen, setComboboxOpen] = useState(false);
  const [quickCreateOpen, setQuickCreateOpen] = useState(false);
  const [quickName, setQuickName] = useState("");
  const [quickPhone, setQuickPhone] = useState("");
  const [creatingCustomer, setCreatingCustomer] = useState(false);

  const [dateError, setDateError] = useState<string | null>(null);
  const [priceError, setPriceError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const isEditing = performance !== null;
  const isDirty = useMemo(() => !isStateEqual(form, baseline), [form, baseline]);

  useEffect(() => {
    if (!open || !comboboxOpen) return;
    const handlePointerDown = (e: globalThis.PointerEvent) => {
      const target = e.target as Node | null;
      if (target && comboboxRef.current?.contains(target)) return;
      setComboboxOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [open, comboboxOpen]);

  useEffect(() => {
    if (!open) return;
    const init = buildInitialState(
      performance,
      initialDate,
      initialCustomerId,
      customers,
      products,
    );
    setForm(init);
    setBaseline(init);
    setCustomerSearch("");
    setComboboxOpen(false);
    setQuickCreateOpen(false);
    setQuickName("");
    setQuickPhone("");
    setCreatingCustomer(false);
    setDateError(null);
    setPriceError(null);
    setSaving(false);
    setDeleting(false);

    queueMicrotask(() => {
      if (!init.customerId) {
        customerSearchRef.current?.focus();
      } else {
        dateRef.current?.focus();
      }
    });
    // Re-initialize only when dialog opens or target performance changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, performance?.id, initialDate, initialCustomerId]);

  const selectedCustomer = useMemo(
    () => (form.customerId !== null ? customers.find((c) => c.id === form.customerId) ?? null : null),
    [customers, form.customerId],
  );

  const matchingCustomers = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, "");
    const activeFirst = [...customers].sort((a, b) => {
      const aIrrel = a.status === "irrelevant" ? 1 : 0;
      const bIrrel = b.status === "irrelevant" ? 1 : 0;
      if (aIrrel !== bIrrel) return aIrrel - bIrrel;
      return a.full_name.localeCompare(b.full_name, "he");
    });
    if (!q) return activeFirst.slice(0, 12);
    return activeFirst
      .filter((c) => {
        if (
          c.full_name.toLowerCase().includes(q) ||
          c.organization.toLowerCase().includes(q) ||
          c.city.toLowerCase().includes(q)
        ) {
          return true;
        }
        if (qDigits && c.phone.replace(/\D/g, "").includes(qDigits)) {
          return true;
        }
        return false;
      })
      .slice(0, 12);
  }, [customerSearch, customers]);

  const productOptions = useMemo(
    () => Object.entries(products).filter(([key]) => key !== "general"),
    [products],
  );

  const requestClose = useCallback(async () => {
    if (saving || deleting || creatingCustomer) return;
    if (isDirty) {
      const ok = await confirm({
        title: "שינויים שלא נשמרו",
        message: "יש פרטי הופעה שעדיין לא נשמרו.",
        details: "יציאה עכשיו תבטל את השינויים.",
        confirmLabel: "צא בלי לשמור",
        cancelLabel: "חזור לטופס",
        tone: "danger",
      });
      if (!ok) return;
    }
    onClose();
  }, [confirm, creatingCustomer, deleting, isDirty, onClose, saving]);

  const handleSelectCustomer = (c: Customer) => {
    setForm((prev) => ({
      ...prev,
      customerId: c.id,
      location: prev.location.trim() ? prev.location : defaultCustomerLocation(c),
      productKey: prev.productKey ? prev.productKey : defaultCustomerProduct(c, products),
    }));
    setCustomerSearch("");
    setComboboxOpen(false);
    setQuickCreateOpen(false);
  };

  const handleQuickCreateCustomer = async () => {
    const trimmedName = quickName.trim();
    if (!trimmedName || creatingCustomer) return;
    setCreatingCustomer(true);
    try {
      const created = await api<Customer>("POST", "/api/customers", {
        full_name: trimmedName,
        phone: quickPhone.trim(),
        status: "active",
      });
      setForm((prev) => ({
        ...prev,
        customerId: created.id,
      }));
      setQuickCreateOpen(false);
      setQuickName("");
      setQuickPhone("");
      setCustomerSearch("");
      setComboboxOpen(false);
      toast(`נוצר לקוח חדש: ${created.full_name}`, "success");
      await onCustomerQuickCreated();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setCreatingCustomer(false);
    }
  };

  const validateDate = (val: string): string | null => {
    if (!val.trim()) return "יש לבחור תאריך להופעה";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(val.trim())) return "תאריך לא תקין";
    return null;
  };

  const validatePrice = (val: string): string | null => {
    const trimmed = val.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n < 0 || n > 10_000_000) {
      return "יש להזין מחיר תקין (0 עד 10,000,000)";
    }
    return null;
  };

  const smartOptInLabel = useMemo(() => {
    if (isEditing || !selectedCustomer) return null;
    const needsActivate = selectedCustomer.status !== "active";
    const hasPendingFollowup = Boolean(selectedCustomer.followup_due_at);
    if (needsActivate && hasPendingFollowup) {
      return "סמן כלקוח פעיל ובטל מייל מעקב להצעה";
    }
    if (needsActivate) {
      return "סמן כלקוח פעיל";
    }
    if (hasPendingFollowup) {
      return "בטל מייל מעקב אוטומטי להצעה";
    }
    return null;
  }, [isEditing, selectedCustomer]);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (saving || deleting) return;

    if (form.customerId === null) {
      toast("יש לבחור לקוח להופעה", "error");
      customerSearchRef.current?.focus();
      return;
    }

    const dErr = validateDate(form.eventDate);
    const pErr = validatePrice(form.priceIls);
    setDateError(dErr);
    setPriceError(pErr);
    if (dErr) {
      dateRef.current?.focus();
      return;
    }
    if (pErr) return;

    const parsedDuration = Number.parseInt(form.durationMinutes.trim() || "60", 10);
    const durationMinutes =
      Number.isInteger(parsedDuration) && parsedDuration >= 15 && parsedDuration <= 720
        ? parsedDuration
        : 60;
    const priceTrimmed = form.priceIls.trim();
    const priceValue = priceTrimmed ? Number(priceTrimmed) : null;

    setSaving(true);
    try {
      if (isEditing && performance) {
        await api<Performance>("PUT", `/api/performances/${performance.id}`, {
          customer_id: form.customerId,
          event_date: form.eventDate.trim(),
          event_time: form.eventTime.trim() || null,
          duration_minutes: durationMinutes,
          product_key: form.productKey || null,
          location: form.location.trim(),
          price_ils: priceValue,
          status: form.status,
          notes: form.notes.trim(),
        });
        toast("פרטי ההופעה נשמרו", "success");
      } else {
        await api<{ performance: Performance; customer: Customer }>("POST", "/api/performances", {
          customer_id: form.customerId,
          event_date: form.eventDate.trim(),
          event_time: form.eventTime.trim() || null,
          duration_minutes: durationMinutes,
          product_key: form.productKey || null,
          location: form.location.trim(),
          price_ils: priceValue,
          status: form.status,
          notes: form.notes.trim(),
          activate_customer: Boolean(smartOptInLabel && form.activateCustomer),
        });
        toast("ההופעה נקבעה בהצלחה", "success");
      }
      const targetCustomerId = form.customerId;
      onClose();
      await onSaved(targetCustomerId);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!performance || deleting || saving) return;
    const ok = await confirm({
      title: "מחיקת הופעה",
      message: `למחוק את ההופעה עבור ${performance.customer_name}?`,
      details: "הופעה זו תוסר לצמיתות מהלוח ומציר הזמן של הלקוח.",
      confirmLabel: "מחק הופעה",
      tone: "danger",
    });
    if (!ok) return;
    setDeleting(true);
    try {
      await api("DELETE", `/api/performances/${performance.id}`);
      const targetCustomerId = performance.customer_id;
      onClose();
      toast("ההופעה נמחקה", "success");
      await onSaved(targetCustomerId);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <ModalDialog
      id="performanceDlg"
      open={open}
      onClose={() => void requestClose()}
      labelledBy={titleId}
    >
      <form id="performanceForm" className="dlg-form" onSubmit={(e) => void handleSubmit(e)}>
        <div className="dlg-head">
          <h2 id={titleId} className="email-preview-title">
            <Icon name="music" size={18} />
            <span>{isEditing ? "עריכת הופעה" : "קביעת הופעה חדשה"}</span>
          </h2>
          <button
            type="button"
            className="icon-close"
            aria-label="סגור חלון הופעה"
            onClick={() => void requestClose()}
          >
            <Icon name="x" size={18} />
          </button>
        </div>

        <div className="dlg-scroll">
          <div className="form-sections">
            {/* Linked Customer Picker + Inline Quick Customer Create */}
            <fieldset className="form-section">
              <legend>לקוח *</legend>

              {selectedCustomer ? (
                <div className="selected-customer-chip">
                  <div className="selected-customer-meta">
                    <strong>{selectedCustomer.full_name}</strong>
                    <span>
                      {[selectedCustomer.organization, selectedCustomer.city, selectedCustomer.phone]
                        .filter(Boolean)
                        .join(" · ") || "לקוח CRM"}
                    </span>
                  </div>
                  <div className="selected-customer-actions">
                    {isEditing && onOpenCustomerDrawer && (
                      <button
                        type="button"
                        className="ghost compact-btn"
                        onClick={() => {
                          onClose();
                          onOpenCustomerDrawer(selectedCustomer.id);
                        }}
                      >
                        פתח כרטיס
                      </button>
                    )}
                    <button
                      type="button"
                      className="ghost compact-btn"
                      onClick={() => {
                        setForm((prev) => ({ ...prev, customerId: null }));
                        setComboboxOpen(true);
                        queueMicrotask(() => customerSearchRef.current?.focus());
                      }}
                    >
                      החלף לקוח
                    </button>
                  </div>
                </div>
              ) : (
                <div className="customer-picker-wrap">
                  <div className="customer-picker-input-row">
                    <div
                      ref={comboboxRef}
                      className="customer-combobox"
                      onBlur={(e) => {
                        const next = e.relatedTarget as Node | null;
                        if (!next || !comboboxRef.current?.contains(next)) {
                          setComboboxOpen(false);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (comboboxOpen && e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          setComboboxOpen(false);
                        }
                      }}
                    >
                      <label htmlFor={comboboxInputId} className="visually-hidden">
                        חיפוש ובחירת לקוח להופעה
                      </label>
                      <input
                        ref={customerSearchRef}
                        id={comboboxInputId}
                        type="search"
                        role="combobox"
                        aria-expanded={comboboxOpen}
                        aria-controls={listboxId}
                        aria-autocomplete="list"
                        autoComplete="off"
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        placeholder="חפשי שם לקוח, ארגון, טלפון או יישוב…"
                        value={customerSearch}
                        onFocus={() => setComboboxOpen(true)}
                        onClick={() => setComboboxOpen(true)}
                        onChange={(e) => {
                          setCustomerSearch(e.target.value);
                          setComboboxOpen(true);
                        }}
                      />
                      {comboboxOpen && (
                        <div
                          id={listboxId}
                          role="listbox"
                          aria-label="רשימת לקוחות לבחירה"
                          className="customer-combobox-list"
                        >
                          {matchingCustomers.length === 0 ? (
                            <div className="customer-combobox-empty">
                              <span>לא נמצאו לקוחות תואמים</span>
                            </div>
                          ) : (
                            matchingCustomers.map((c) => (
                              <button
                                key={c.id}
                                type="button"
                                role="option"
                                aria-selected={false}
                                className="customer-combobox-option"
                                onClick={() => handleSelectCustomer(c)}
                              >
                                <strong>{c.full_name}</strong>
                                <span>
                                  {[c.organization, c.city, c.phone].filter(Boolean).join(" · ")}
                                </span>
                              </button>
                            ))
                          )}
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      id="quickNewCustomerToggleBtn"
                      className="ghost"
                      aria-expanded={quickCreateOpen}
                      onClick={() => {
                        setComboboxOpen(false);
                        setQuickCreateOpen((v) => {
                          const next = !v;
                          if (next) {
                            queueMicrotask(() => quickNameRef.current?.focus());
                          }
                          return next;
                        });
                      }}
                    >
                      <Icon name="user-plus" size={15} />
                      <span>לקוח חדש מהיר</span>
                    </button>
                  </div>

                  {quickCreateOpen && (
                    <div className="quick-customer-panel" role="group" aria-label="יצירת לקוח מהיר">
                      <div className="quick-customer-grid">
                        <label htmlFor={quickNameId}>
                          <span>שם איש קשר *</span>
                          <input
                            ref={quickNameRef}
                            id={quickNameId}
                            type="text"
                            placeholder="למשל: אורי כהן"
                            value={quickName}
                            onChange={(e) => setQuickName(e.target.value)}
                          />
                        </label>
                        <label htmlFor={quickPhoneId}>
                          <span>טלפון</span>
                          <input
                            id={quickPhoneId}
                            type="tel"
                            dir="ltr"
                            inputMode="tel"
                            placeholder="052-0000000"
                            value={quickPhone}
                            onChange={(e) => setQuickPhone(e.target.value)}
                          />
                        </label>
                      </div>
                      <div className="quick-customer-actions">
                        <button
                          type="button"
                          className="ghost compact-btn"
                          disabled={creatingCustomer}
                          onClick={() => setQuickCreateOpen(false)}
                        >
                          ביטול
                        </button>
                        <button
                          type="button"
                          id="saveQuickCustomerBtn"
                          className="primary compact-btn"
                          disabled={!quickName.trim() || creatingCustomer}
                          onClick={() => void handleQuickCreateCustomer()}
                        >
                          {creatingCustomer ? "יוצר…" : "צור ובחר לקוח"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </fieldset>

            {/* Core Performance Details */}
            <fieldset className="form-section">
              <legend>מועד, מיקום ומחיר</legend>
              <div className="grid">
                <div className="field-group">
                  <label htmlFor={dateInputId}>תאריך ההופעה *</label>
                  <input
                    ref={dateRef}
                    id={dateInputId}
                    name="event_date"
                    type="date"
                    dir="ltr"
                    required
                    aria-invalid={dateError ? "true" : undefined}
                    aria-describedby={dateError ? dateErrorId : undefined}
                    value={form.eventDate}
                    onBlur={(e) => setDateError(validateDate(e.target.value))}
                    onChange={(e) => {
                      setForm((prev) => ({ ...prev, eventDate: e.target.value }));
                      if (dateError) setDateError(null);
                    }}
                  />
                  {form.eventDate && (
                    <span className="date-readout tabular-nums">
                      {fmtDateWithWeekday(form.eventDate)}
                    </span>
                  )}
                  {dateError && (
                    <span id={dateErrorId} className="field-error" role="alert">
                      {dateError}
                    </span>
                  )}
                </div>

                <label htmlFor={timeInputId}>
                  <span>שעה (אופציונלי)</span>
                  <input
                    id={timeInputId}
                    name="event_time"
                    type="time"
                    dir="ltr"
                    value={form.eventTime}
                    onChange={(e) => setForm((prev) => ({ ...prev, eventTime: e.target.value }))}
                  />
                </label>

                <label htmlFor={locationInputId}>
                  <span>מיקום / אולם</span>
                  <input
                    id={locationInputId}
                    name="location"
                    type="text"
                    placeholder="מתנ״ס, אולם אירועים, כתובת או עיר…"
                    value={form.location}
                    onChange={(e) => setForm((prev) => ({ ...prev, location: e.target.value }))}
                  />
                </label>

                <div className="field-group">
                  <label htmlFor={priceInputId}>מחיר מוסכם (₪)</label>
                  <input
                    id={priceInputId}
                    name="price_ils"
                    type="text"
                    dir="ltr"
                    inputMode="decimal"
                    placeholder="למשל 4500"
                    aria-invalid={priceError ? "true" : undefined}
                    aria-describedby={priceError ? priceErrorId : undefined}
                    value={form.priceIls}
                    onBlur={(e) => setPriceError(validatePrice(e.target.value))}
                    onChange={(e) => {
                      setForm((prev) => ({ ...prev, priceIls: e.target.value }));
                      if (priceError) setPriceError(validatePrice(e.target.value));
                    }}
                  />
                  {priceError && (
                    <span id={priceErrorId} className="field-error" role="alert">
                      {priceError}
                    </span>
                  )}
                </div>

                <label htmlFor={productSelectId}>
                  <span>מופע / סדנה</span>
                  <select
                    id={productSelectId}
                    name="product_key"
                    value={form.productKey}
                    onChange={(e) => setForm((prev) => ({ ...prev, productKey: e.target.value }))}
                  >
                    <option value="">הופעה כללית (ללא שיוך לקטלוג)</option>
                    {productOptions.map(([key, prod]) => (
                      <option key={key} value={key}>
                        {prod.title}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="field-group">
                  <span className="field-label-text">סטטוס ההופעה</span>
                  <div className="perf-status-group" role="radiogroup" aria-label="סטטוס ההופעה">
                    {PERFORMANCE_STATUSES.map((st) => {
                      const meta = PERFORMANCE_STATUS_META[st];
                      const active = form.status === st;
                      return (
                        <button
                          key={st}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          className={`perf-status-choice ${meta.toneClass}${active ? " active" : ""}`}
                          onClick={() => setForm((prev) => ({ ...prev, status: st }))}
                        >
                          {meta.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <label htmlFor={notesId} className="wide">
                  <span>הערות להופעה</span>
                  <textarea
                    id={notesId}
                    name="notes"
                    rows={3}
                    placeholder="ציוד נדרש, איש קשר במקום, שעת הגעה להקמה…"
                    value={form.notes}
                    onChange={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))}
                  />
                </label>
              </div>
            </fieldset>

            {smartOptInLabel && (
              <label className="perf-optin-check">
                <input
                  type="checkbox"
                  checked={form.activateCustomer}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, activateCustomer: e.target.checked }))
                  }
                />
                <span>{smartOptInLabel}</span>
              </label>
            )}

            <details className="form-extra-details">
              <summary>פרטים נוספים (משך הופעה והכנה ליומן Google)</summary>
              <div className="grid form-extra-grid">
                <label htmlFor={durationId}>
                  <span>משך משוער (דקות)</span>
                  <input
                    id={durationId}
                    name="duration_minutes"
                    type="number"
                    min={15}
                    max={720}
                    dir="ltr"
                    value={form.durationMinutes}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, durationMinutes: e.target.value }))
                    }
                  />
                </label>
                <div className="field-hint perf-future-hint">
                  נתוני המועד, המיקום והמשך נשמרים בצורה מוכנה לסנכרון עתידי מול Google Calendar ולתזכורות אוטומטיות יום לפני/אחרי ההופעה.
                </div>
              </div>
            </details>
          </div>
        </div>

        <div className="dlg-actions">
          {isEditing && (
            <button
              type="button"
              id="deletePerformanceBtn"
              className="danger-subtle"
              disabled={saving || deleting}
              onClick={() => void handleDelete()}
            >
              <Icon name="trash" size={14} />
              <span>{deleting ? "מוחק…" : "מחק הופעה"}</span>
            </button>
          )}
          <div className="spacer" />
          <button
            type="button"
            className="ghost"
            disabled={saving || deleting}
            onClick={() => void requestClose()}
          >
            ביטול
          </button>
          <button type="submit" className="primary" disabled={saving || deleting}>
            {saving ? "שומר…" : isEditing ? "שמור שינויים" : "קבע הופעה"}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
