import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import {
  assessReceiptEventsAmountMismatch,
  MANUAL_PAYMENT_METHOD_LABELS,
} from "../../shared/pendingReceipts.js";
import {
  MANUAL_PAYMENT_METHODS,
  type Customer,
  type ManualPaymentMethod,
  type Performance,
} from "../../shared/types.js";
import { fmtCurrencyIls, fmtDateFull, localTodayIso } from "../dateUtils.js";
import { CustomerCombobox } from "./CustomerCombobox.js";
import { Icon } from "./Icon.js";

export type ManualReceiptAction = "pending" | "match_events" | "prepaid_bundle" | "append_sheet";

export interface ManualReceiptPrefill {
  customerId?: number | null;
  customerName?: string;
  performanceIds?: number[];
  amountIls?: number | null;
  docDate?: string;
  paymentMethod?: ManualPaymentMethod;
  description?: string;
  action?: ManualReceiptAction;
}

export interface ManualReceiptSubmitPayload {
  doc_date: string;
  amount_ils: number;
  customer_id: number | null;
  customer_name: string;
  doc_number: number | null;
  payment_method: ManualPaymentMethod;
  description: string;
  action: ManualReceiptAction;
  performance_ids: number[];
  bundle_lesson_count: number | null;
  sheet_title?: string;
}

export interface ManualReceiptFormProps {
  customers: readonly Customer[];
  openUnpaidEvents: readonly Performance[];
  incomeSheetConfigured: boolean;
  prefill?: ManualReceiptPrefill | null;
  submitting: boolean;
  onCancel: () => void;
  onSubmit: (payload: ManualReceiptSubmitPayload) => Promise<void>;
}

function formatShortSheetDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return iso;
  return `${Number.parseInt(m[3]!, 10)}.${Number.parseInt(m[2]!, 10)}.${m[1]!.slice(2)}`;
}

function parsePositiveAmount(raw: string): number | null {
  const cleaned = raw.trim().replace(/,/g, ".");
  if (!cleaned) return null;
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 && n <= 10_000_000 ? n : null;
}

function parseOptionalReceiptNumber(raw: string): { ok: boolean; value: number | null } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (!/^\d+$/.test(trimmed)) return { ok: false, value: null };
  const n = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(n) || n <= 0 || n > 9_000_000_000_000) {
    return { ok: false, value: null };
  }
  return { ok: true, value: n };
}

export function ManualReceiptForm({
  customers,
  openUnpaidEvents,
  incomeSheetConfigured,
  prefill,
  submitting,
  onCancel,
  onSubmit,
}: ManualReceiptFormProps) {
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const dateInputId = `${idPrefix}-date`;
  const dateErrorId = `${idPrefix}-date-err`;
  const amountInputId = `${idPrefix}-amount`;
  const amountErrorId = `${idPrefix}-amount-err`;
  const docNumberInputId = `${idPrefix}-doc-number`;
  const docNumberErrorId = `${idPrefix}-doc-number-err`;
  const customerInputId = `${idPrefix}-customer`;
  const customerErrorId = `${idPrefix}-customer-err`;
  const descriptionInputId = `${idPrefix}-desc`;
  const bundleInputId = `${idPrefix}-bundle`;
  const sheetTitleInputId = `${idPrefix}-sheet-title`;

  const dateRef = useRef<HTMLInputElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const docNumberRef = useRef<HTMLInputElement>(null);
  const customerComboboxRef = useRef<HTMLInputElement>(null);
  const externalNameRef = useRef<HTMLInputElement>(null);

  const defaultAction: ManualReceiptAction =
    prefill?.action ??
    ((prefill?.performanceIds?.length ?? 0) > 0
      ? "match_events"
      : openUnpaidEvents.length > 0
        ? "match_events"
        : incomeSheetConfigured
          ? "append_sheet"
          : "pending");

  const [docDate, setDocDate] = useState<string>(() => prefill?.docDate || localTodayIso());
  const [amountRaw, setAmountRaw] = useState<string>(() =>
    prefill?.amountIls !== undefined && prefill.amountIls !== null && prefill.amountIls > 0
      ? String(prefill.amountIls)
      : "",
  );
  const [docNumberRaw, setDocNumberRaw] = useState<string>("");
  const [paymentMethod, setPaymentMethod] = useState<ManualPaymentMethod>(
    () => prefill?.paymentMethod ?? "cash",
  );
  const [customerId, setCustomerId] = useState<number | null>(() => prefill?.customerId ?? null);
  const [isExternalCustomer, setIsExternalCustomer] = useState<boolean>(
    () => Boolean(!prefill?.customerId && prefill?.customerName?.trim()),
  );
  const [externalCustomerName, setExternalCustomerName] = useState<string>(() =>
    !prefill?.customerId ? prefill?.customerName ?? "" : "",
  );
  const [description, setDescription] = useState<string>(() => prefill?.description ?? "");
  const [action, setAction] = useState<ManualReceiptAction>(defaultAction);
  const [performanceIds, setPerformanceIds] = useState<number[]>(() =>
    prefill?.performanceIds ? [...prefill.performanceIds] : [],
  );
  const [bundleCount, setBundleCount] = useState<string>("3");
  const [sheetTitle, setSheetTitle] = useState<string>("");
  const [eventSearch, setEventSearch] = useState<string>("");

  const [dateError, setDateError] = useState<string | null>(null);
  const [amountError, setAmountError] = useState<string | null>(null);
  const [docNumberError, setDocNumberError] = useState<string | null>(null);
  const [customerError, setCustomerError] = useState<string | null>(null);
  const [assignmentError, setAssignmentError] = useState<string | null>(null);

  const selectedCustomer = useMemo(
    () => (customerId !== null ? customers.find((c) => c.id === customerId) ?? null : null),
    [customers, customerId],
  );

  const resolvedCustomerName = useMemo(() => {
    if (isExternalCustomer) return externalCustomerName.trim();
    if (selectedCustomer) {
      return (selectedCustomer.payer_name || "").trim() || selectedCustomer.full_name.trim();
    }
    return "";
  }, [isExternalCustomer, externalCustomerName, selectedCustomer]);

  useEffect(() => {
    if (!prefill) return;
    setDocDate(prefill.docDate || localTodayIso());
    setAmountRaw(
      prefill.amountIls !== undefined && prefill.amountIls !== null && prefill.amountIls > 0
        ? String(prefill.amountIls)
        : "",
    );
    setPaymentMethod(prefill.paymentMethod ?? "cash");
    setCustomerId(prefill.customerId ?? null);
    const external = Boolean(!prefill.customerId && prefill.customerName?.trim());
    setIsExternalCustomer(external);
    setExternalCustomerName(external ? prefill.customerName ?? "" : "");
    setDescription(prefill.description ?? "");
    setPerformanceIds(prefill.performanceIds ? [...prefill.performanceIds] : []);
    setAction(
      prefill.action ??
        ((prefill.performanceIds?.length ?? 0) > 0
          ? "match_events"
          : openUnpaidEvents.length > 0
            ? "match_events"
            : incomeSheetConfigured
              ? "append_sheet"
              : "pending"),
    );
    setDateError(null);
    setAmountError(null);
    setDocNumberError(null);
    setCustomerError(null);
    setAssignmentError(null);
    // Focus receipt number or amount when prefilled from an existing event
    queueMicrotask(() => {
      if (prefill.amountIls && prefill.amountIls > 0) {
        docNumberRef.current?.focus();
      } else {
        amountRef.current?.focus();
      }
    });
  }, [prefill, openUnpaidEvents.length, incomeSheetConfigured]);

  const priorityCustomerIds = useMemo(
    () => new Set(openUnpaidEvents.map((e) => e.customer_id)),
    [openUnpaidEvents],
  );

  const docDateMs = Date.parse(`${docDate}T00:00:00Z`) || 0;

  const candidateEvents = useMemo(() => {
    const base = customerId
      ? openUnpaidEvents.filter((e) => e.customer_id === customerId)
      : openUnpaidEvents;
    return [...base].sort((a, b) => {
      const aSelected = performanceIds.includes(a.id) ? 1 : 0;
      const bSelected = performanceIds.includes(b.id) ? 1 : 0;
      if (aSelected !== bSelected) return bSelected - aSelected;
      const da = Math.abs((Date.parse(`${a.event_date}T00:00:00Z`) || 0) - docDateMs);
      const db = Math.abs((Date.parse(`${b.event_date}T00:00:00Z`) || 0) - docDateMs);
      return da - db || a.event_date.localeCompare(b.event_date);
    });
  }, [customerId, docDateMs, openUnpaidEvents, performanceIds]);

  const evSearch = eventSearch.trim().toLowerCase();
  const searchedEvents = useMemo(
    () =>
      evSearch
        ? candidateEvents.filter((ev) =>
            `${ev.customer_name} ${ev.event_date} ${ev.event_time ?? ""} ${ev.location} ${ev.price_ils ?? ""}`
              .toLowerCase()
              .includes(evSearch),
          )
        : candidateEvents,
    [candidateEvents, evSearch],
  );
  const visibleEvents = evSearch ? searchedEvents : searchedEvents.slice(0, 25);
  const isTruncatedList = !evSearch && searchedEvents.length > 25;
  const showEventSearch = candidateEvents.length > 6;

  const handleCustomerChange = (customer: Customer | null) => {
    setIsExternalCustomer(false);
    setExternalCustomerName("");
    setCustomerId(customer ? customer.id : null);
    setPerformanceIds([]);
    setCustomerError(null);
    setAssignmentError(null);
    if (
      customer &&
      !amountRaw.trim() &&
      customer.lesson_default_price_ils &&
      customer.lesson_default_price_ils > 0
    ) {
      setAmountRaw(String(customer.lesson_default_price_ils));
      setAmountError(null);
    }
  };

  const switchToExternalCustomer = () => {
    setIsExternalCustomer(true);
    setCustomerId(null);
    setPerformanceIds([]);
    setCustomerError(null);
    setAssignmentError(null);
    if (action === "match_events" || action === "prepaid_bundle") {
      setAction(incomeSheetConfigured ? "append_sheet" : "pending");
    }
    queueMicrotask(() => externalNameRef.current?.focus());
  };

  const switchToCrmCustomer = () => {
    setIsExternalCustomer(false);
    setExternalCustomerName("");
    setCustomerError(null);
    setAssignmentError(null);
    queueMicrotask(() => customerComboboxRef.current?.focus());
  };

  const handleToggleEvent = (ev: Performance) => {
    setAssignmentError(null);
    const exists = performanceIds.includes(ev.id);
    const nextIds = exists
      ? performanceIds.filter((id) => id !== ev.id)
      : [...performanceIds, ev.id];
    setPerformanceIds(nextIds);

    if (!exists) {
      if (!customerId) {
        setIsExternalCustomer(false);
        setExternalCustomerName("");
        setCustomerId(ev.customer_id);
        setCustomerError(null);
      }
      if (!amountRaw.trim()) {
        const selectedSum = openUnpaidEvents
          .filter((item) => nextIds.includes(item.id) && item.price_ils !== null && item.price_ils > 0)
          .reduce((acc, item) => acc + (item.price_ils ?? 0), 0);
        if (selectedSum > 0) {
          setAmountRaw(String(selectedSum));
          setAmountError(null);
        }
      }
    }
  };

  const validateDate = (val: string): string | null =>
    /^\d{4}-\d{2}-\d{2}$/.test(val.trim()) ? null : "יש לבחור תאריך קבלה תקין";

  const validateAmount = (val: string): string | null =>
    parsePositiveAmount(val) !== null ? null : "יש להזין סכום חיובי בשקלים (למשל 180)";

  const validateDocNumber = (val: string): string | null =>
    parseOptionalReceiptNumber(val).ok ? null : "מספר הקבלה חייב להכיל ספרות בלבד";

  const validateCustomer = (): string | null => {
    if (isExternalCustomer) {
      return externalCustomerName.trim().length > 0 ? null : "יש להזין שם לקוח לקבלה";
    }
    return customerId !== null
      ? null
      : "יש לבחור לקוח/תלמיד מהרשימה (או ללחוץ על 'לקוח חיצוני' להזנת שם חופשי)";
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    const dErr = validateDate(docDate);
    const aErr = validateAmount(amountRaw);
    const nErr = validateDocNumber(docNumberRaw);
    const cErr = validateCustomer();
    let assignErr: string | null = null;
    if (action === "match_events" && performanceIds.length === 0) {
      assignErr = "יש לבחור לפחות אירוע או שיעור אחד להתאמה (או לבחור פעולה אחרת)";
    } else if (action === "prepaid_bundle" && !customerId) {
      assignErr = "יש לבחור תלמיד/ה מהמערכת עבור כרטיסייה";
    }

    setDateError(dErr);
    setAmountError(aErr);
    setDocNumberError(nErr);
    setCustomerError(cErr);
    setAssignmentError(assignErr);

    if (dErr) {
      dateRef.current?.focus();
      return;
    }
    if (aErr) {
      amountRef.current?.focus();
      return;
    }
    if (nErr) {
      docNumberRef.current?.focus();
      return;
    }
    if (cErr) {
      if (isExternalCustomer) {
        externalNameRef.current?.focus();
      } else {
        customerComboboxRef.current?.focus();
      }
      return;
    }
    if (assignErr) return;

    const amountIls = parsePositiveAmount(amountRaw)!;
    const parsedDocNumber = parseOptionalReceiptNumber(docNumberRaw).value;

    await onSubmit({
      doc_date: docDate.trim(),
      amount_ils: amountIls,
      customer_id: isExternalCustomer ? null : customerId,
      customer_name: resolvedCustomerName,
      doc_number: parsedDocNumber,
      payment_method: paymentMethod,
      description: description.trim(),
      action,
      performance_ids:
        action === "match_events" || action === "prepaid_bundle" ? performanceIds : [],
      bundle_lesson_count:
        action === "prepaid_bundle"
          ? Math.max(1, Math.min(100, Number.parseInt(bundleCount, 10) || 1))
          : null,
      sheet_title: sheetTitle.trim() || undefined,
    });
  };

  const formattedSheetDate = formatShortSheetDate(docDate);
  const previewReceivedCell =
    paymentMethod === "cash" ? `שולם במזומן ${formattedSheetDate}` : formattedSheetDate;
  const showSheetTitleField =
    action === "append_sheet" ||
    action === "prepaid_bundle" ||
    (action === "match_events" && performanceIds.length > 1);
  const amountMismatch = useMemo(() => {
    if (action !== "match_events" || performanceIds.length === 0) return null;
    const selectedSet = new Set(performanceIds);
    const selected = openUnpaidEvents.filter((ev) => selectedSet.has(ev.id));
    return assessReceiptEventsAmountMismatch(parsePositiveAmount(amountRaw), selected);
  }, [action, amountRaw, openUnpaidEvents, performanceIds]);

  return (
    <form
      id="manualReceiptForm"
      className="manual-receipt-card"
      onSubmit={(e) => void handleSubmit(e)}
      noValidate
      aria-labelledby={titleId}
    >
      <div className="manual-receipt-head">
        <div>
          <h3 id={titleId} className="manual-receipt-title">
            <Icon name="receipt" size={16} />
            <span>תיעוד קבלה ידנית / פיזית</span>
          </h3>
          <p className="manual-receipt-sub">
            לתשלומים במזומן או קבלות מפנקס פיזי שלא הונפקו דרך Sumit.
          </p>
        </div>
      </div>

      <fieldset className="manual-receipt-section">
        <legend>פרטי הקבלה</legend>

        <div className="manual-receipt-grid">
          <div className="sumit-field-stack">
            <label htmlFor={dateInputId}>
              תאריך קבלה <span aria-hidden="true">*</span>
            </label>
            <input
              ref={dateRef}
              id={dateInputId}
              name="doc_date"
              type="date"
              dir="ltr"
              required
              disabled={submitting}
              aria-invalid={dateError ? "true" : "false"}
              aria-describedby={dateError ? dateErrorId : undefined}
              value={docDate}
              onChange={(e) => {
                setDocDate(e.target.value);
                if (dateError) setDateError(null);
              }}
              onBlur={() => setDateError(validateDate(docDate))}
            />
            {dateError && (
              <span id={dateErrorId} className="manual-field-error">
                {dateError}
              </span>
            )}
          </div>

          <div className="sumit-field-stack">
            <label htmlFor={amountInputId}>
              סכום (₪) <span aria-hidden="true">*</span>
            </label>
            <input
              ref={amountRef}
              id={amountInputId}
              name="amount_ils"
              type="text"
              inputMode="decimal"
              enterKeyHint="next"
              dir="ltr"
              autoComplete="off"
              placeholder="למשל 180"
              required
              disabled={submitting}
              aria-invalid={amountError ? "true" : "false"}
              aria-describedby={amountError ? amountErrorId : undefined}
              value={amountRaw}
              onChange={(e) => {
                setAmountRaw(e.target.value);
                if (amountError) setAmountError(null);
              }}
              onBlur={() => {
                if (amountRaw.trim()) setAmountError(validateAmount(amountRaw));
              }}
            />
            {amountError && (
              <span id={amountErrorId} className="manual-field-error">
                {amountError}
              </span>
            )}
          </div>

          <div className="sumit-field-stack">
            <label htmlFor={docNumberInputId}>מספר קבלה (אופציונלי)</label>
            <input
              ref={docNumberRef}
              id={docNumberInputId}
              name="doc_number"
              type="text"
              inputMode="numeric"
              enterKeyHint="next"
              dir="ltr"
              autoComplete="off"
              placeholder="למשל 1042"
              disabled={submitting}
              aria-invalid={docNumberError ? "true" : "false"}
              aria-describedby={docNumberError ? docNumberErrorId : undefined}
              value={docNumberRaw}
              onChange={(e) => {
                setDocNumberRaw(e.target.value);
                if (docNumberError) setDocNumberError(null);
              }}
              onBlur={() => setDocNumberError(validateDocNumber(docNumberRaw))}
            />
            {docNumberError && (
              <span id={docNumberErrorId} className="manual-field-error">
                {docNumberError}
              </span>
            )}
          </div>
        </div>

        <fieldset className="manual-receipt-radios-group">
          <legend>אמצעי תשלום</legend>
          <div className="sumit-action-radios">
            {MANUAL_PAYMENT_METHODS.map((method) => (
              <label key={method} className="radio-pill">
                <input
                  type="radio"
                  name="payment_method"
                  value={method}
                  checked={paymentMethod === method}
                  disabled={submitting}
                  onChange={() => setPaymentMethod(method)}
                />
                <span>{MANUAL_PAYMENT_METHOD_LABELS[method]}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="manual-receipt-customer-slot">
          {isExternalCustomer ? (
            <div className="sumit-field-stack">
              <div className="manual-receipt-customer-label-row">
                <label htmlFor={customerInputId}>
                  שם לקוח חיצוני (שאינו במערכת) <span aria-hidden="true">*</span>
                </label>
                <button
                  type="button"
                  className="ghost btn-sm"
                  disabled={submitting}
                  onClick={switchToCrmCustomer}
                >
                  בחר לקוח מהמערכת
                </button>
              </div>
              <input
                ref={externalNameRef}
                id={customerInputId}
                name="customer_name"
                type="text"
                enterKeyHint="next"
                placeholder="למשל: הופעה פרטית / שם המשלם"
                required
                disabled={submitting}
                aria-invalid={customerError ? "true" : "false"}
                aria-describedby={customerError ? customerErrorId : undefined}
                value={externalCustomerName}
                onChange={(e) => {
                  setExternalCustomerName(e.target.value);
                  if (customerError) setCustomerError(null);
                }}
                onBlur={() => {
                  if (externalCustomerName.trim()) setCustomerError(null);
                }}
              />
            </div>
          ) : (
            <CustomerCombobox
              id={customerInputId}
              inputRef={customerComboboxRef}
              customers={customers}
              value={customerId}
              label="לקוח / תלמיד *"
              placeholder="חיפוש ובחירת תלמיד או לקוח (מסנן את השיעורים למטה)…"
              priorityCustomerIds={priorityCustomerIds}
              disabled={submitting}
              onChange={handleCustomerChange}
              trailingSlot={
                <button
                  type="button"
                  className="ghost btn-sm"
                  disabled={submitting}
                  onClick={switchToExternalCustomer}
                  title="הזנת שם חופשי עבור הכנסה מלקוח שאינו שמור במערכת"
                >
                  לקוח חיצוני
                </button>
              }
            />
          )}
          {customerError && (
            <span id={customerErrorId} className="manual-field-error">
              {customerError}
            </span>
          )}
        </div>

        <div className="sumit-field-stack">
          <label htmlFor={descriptionInputId}>תיאור / הערה (אופציונלי)</label>
          <input
            id={descriptionInputId}
            name="description"
            type="text"
            enterKeyHint="done"
            placeholder="למשל: שיעור פיתוח קול במזומן · פנקס קבלות"
            disabled={submitting}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
      </fieldset>

      <fieldset className="manual-receipt-section">
        <legend>שיוך הקבלה</legend>

        <div className="sumit-action-radios" role="radiogroup" aria-label="שיוך הקבלה הידנית">
          {(
            [
              ["match_events", "התאם לאירוע/שיעורים"],
              ["prepaid_bundle", "כרטיסייה (מראש)"],
              ["append_sheet", "שורה חדשה באקסל"],
              ["pending", "שמור בממתינות"],
            ] as const
          ).map(([val, label]) => (
            <label key={val} className="radio-pill">
              <input
                type="radio"
                name="manual_receipt_action"
                value={val}
                checked={action === val}
                disabled={submitting}
                onChange={() => {
                  setAction(val);
                  setAssignmentError(null);
                  if ((val === "match_events" || val === "prepaid_bundle") && isExternalCustomer) {
                    setIsExternalCustomer(false);
                    setExternalCustomerName("");
                  }
                }}
              />
              <span>{label}</span>
            </label>
          ))}
        </div>

        {action === "prepaid_bundle" && (
          <div className="manual-receipt-bundle-row">
            <div className="sumit-field-stack">
              <label htmlFor={bundleInputId}>מספר שיעורים בכרטיסייה</label>
              <input
                id={bundleInputId}
                name="bundle_lesson_count"
                type="text"
                inputMode="numeric"
                dir="ltr"
                disabled={submitting}
                value={bundleCount}
                onChange={(e) => setBundleCount(e.target.value)}
              />
            </div>
          </div>
        )}

        {(action === "match_events" || action === "prepaid_bundle") &&
          (candidateEvents.length > 0 ? (
            <div className="sumit-event-checklist">
              <span className="field-hint">
                {action === "prepaid_bundle"
                  ? selectedCustomer
                    ? `שיעורים פתוחים של ${selectedCustomer.full_name} שיסומנו כשולמו (היתרה תישמר כקרדיט):`
                    : "שיעורים שכבר נקבעו ויסומנו כשולמו (היתרה תישמר כקרדיט):"
                  : selectedCustomer
                    ? `שיעורים / אירועים פתוחים של ${selectedCustomer.full_name} (בחירה של יותר מ-1 תאחד לשורה אחת באקסל):`
                    : "בחר/י לקוח למעלה לסינון לפי תלמיד, או סמני שיעור/אירוע פתוח מהרשימה:"}
              </span>

              {showEventSearch && (
                <div className="sumit-checklist-search">
                  <Icon name="search" size={13} />
                  <input
                    type="search"
                    placeholder="סנן שיעורים לפי שם, תאריך או סכום…"
                    aria-label="סינון רשימת אירועים פתוחים"
                    value={eventSearch}
                    onChange={(e) => setEventSearch(e.target.value)}
                  />
                </div>
              )}

              {isTruncatedList && (
                <span className="field-hint">
                  מוצגים 25 האירועים הקרובים ביותר לתאריך הקבלה — בחרי לקוח/תלמיד למעלה לצמצום
                </span>
              )}

              {visibleEvents.length === 0 ? (
                <p className="field-hint">לא נמצאו אירועים תואמים לסינון.</p>
              ) : (
                visibleEvents.map((ev) => (
                  <label key={ev.id} className="check-row">
                    <input
                      type="checkbox"
                      disabled={submitting}
                      checked={performanceIds.includes(ev.id)}
                      onChange={() => handleToggleEvent(ev)}
                    />
                    <span className="tabular-nums">
                      {ev.customer_name} · {fmtDateFull(ev.event_date)}
                      {ev.event_time ? ` ${ev.event_time}` : ""}
                      {ev.price_ils !== null ? ` · ${fmtCurrencyIls(ev.price_ils)}` : ""}
                    </span>
                  </label>
                ))
              )}
            </div>
          ) : (
            <p className="field-hint">
              {action === "prepaid_bundle"
                ? `אין שיעורים פתוחים כרגע${selectedCustomer ? ` עבור ${selectedCustomer.full_name}` : ""} — כל ${Math.max(1, Number.parseInt(bundleCount, 10) || 1)} השיעורים יישמרו כיתרת כרטיסייה לשיעורים הבאים.`
                : selectedCustomer
                  ? `אין שיעורים או אירועים פתוחים שטרם שולמו עבור ${selectedCustomer.full_name}. ניתן לבחור 'שורה חדשה באקסל' או 'שמור בממתינות'.`
                  : "אין אירועים או שיעורים פתוחים שטרם שולמו. ניתן לבחור 'שורה חדשה באקסל' או 'שמור בממתינות'."}
            </p>
          ))}

        {action === "pending" && (
          <p className="field-hint">
            הקבלה תישמר תחת &quot;ממתינות לאישור&quot; ותוצע אוטומטית לשיוך בעת קביעת השיעור הבא של
            התלמיד/ה.
          </p>
        )}

        {showSheetTitleField && (
          <div className="sumit-title-field sumit-field-stack">
            <label htmlFor={sheetTitleInputId}>תיאור השורה באקסל (עמודת שם המופע)</label>
            <input
              id={sheetTitleInputId}
              name="sheet_title"
              type="text"
              placeholder={description.trim() || resolvedCustomerName || "הכנסה מקבלה ידנית"}
              disabled={submitting}
              value={sheetTitle}
              onChange={(e) => setSheetTitle(e.target.value)}
            />
          </div>
        )}

        {amountMismatch && (
          <div className="perf-pending-receipt-warn tabular-nums" role="status">
            <div className="perf-pending-receipt-warn-row">
              <Icon name="alert-triangle" size={14} />
              <span>
                שים לב: סכום הקבלה ({fmtCurrencyIls(amountMismatch.receiptAmountIls)}) שונה{" "}
                {amountMismatch.selectedCount === 1
                  ? `ממחיר האירוע שנבחר (${fmtCurrencyIls(amountMismatch.selectedSumIls)})`
                  : `מסכום ${amountMismatch.selectedCount} השיעורים/אירועים שנבחרו (${fmtCurrencyIls(amountMismatch.selectedSumIls)})`}
                . עדיין ניתן לשמור.
              </span>
            </div>
          </div>
        )}

        {assignmentError && (
          <div className="manual-field-error" role="alert">
            {assignmentError}
          </div>
        )}

        {incomeSheetConfigured && action !== "pending" && (
          <div className="manual-receipt-preview tabular-nums">
            <Icon name="info" size={14} />
            <span>
              יעודכן באקסל ההכנסות: התקבל <strong>{previewReceivedCell}</strong> · הנפקתי קבלה:{" "}
              <strong>כן</strong>
            </span>
          </div>
        )}
      </fieldset>

      <div className="sumit-card-footer manual-receipt-footer">
        <button type="button" className="ghost" disabled={submitting} onClick={onCancel}>
          ביטול
        </button>
        <button type="submit" id="saveManualReceiptBtn" className="primary" disabled={submitting}>
          <Icon name="check-circle" size={15} />
          <span>{submitting ? "שומר קבלה…" : "שמור קבלה ידנית"}</span>
        </button>
      </div>
    </form>
  );
}
