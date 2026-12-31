import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import type {
  AppConfigProductSummary,
  CalendarLessonImportRecord,
  CalendarLessonImportStatus,
  CalendarLessonMissingField,
  Customer,
  GoogleCalendarSyncResult,
  Performance,
  RecurrenceIntervalWeeks,
} from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import { fmtDateFull, formatDurationHebrew } from "../dateUtils.js";
import { CustomerCombobox } from "./CustomerCombobox.js";
import { Icon } from "./Icon.js";
import { ModalDialog } from "./ModalDialog.js";
import { normalizeTime24h } from "./PerformanceDialog.js";
import { useToast } from "./Toast.js";

export interface CalendarLessonImportsDialogProps {
  open: boolean;
  customers: readonly Customer[];
  products: Record<string, AppConfigProductSummary>;
  initialItems?: readonly CalendarLessonImportRecord[];
  googleCalendarConfigured: boolean;
  geminiConfigured: boolean;
  onClose: () => void;
  onChanged: () => Promise<void>;
}

interface ImportFormDraft {
  customerId: number | null;
  productKey: string;
  eventDate: string;
  eventTime: string;
  durationMinutes: string;
  priceIls: string;
  location: string;
  notes: string;
  isRecurringWeekly: boolean;
  recurrenceIntervalWeeks: RecurrenceIntervalWeeks;
  seriesEndDate: string;
}

interface QuickStudentDraft {
  open: boolean;
  fullName: string;
  phone: string;
  email: string;
  saving: boolean;
}

type FieldErrorMap = Partial<
  Record<
    "customer" | "eventDate" | "eventTime" | "durationMinutes" | "priceIls" | "seriesEndDate",
    string
  >
>;

const MISSING_LABELS: Record<CalendarLessonMissingField, string> = {
  customer: "לא זוהה תלמיד/ה",
  ambiguous_customer: "נמצאו מספר תלמידים מתאימים",
  event_date: "חסר תאריך",
  event_time: "חסרה שעה",
  duration_minutes: "חסר משך שיעור",
  product_key: "חסר סוג שיעור",
  price_ils: "חסר מחיר",
  ambiguous_event: "נדרש אישור שהאירוע הוא שיעור",
  recurring_event: "תבנית חזרה לא נתמכת מהיומן",
  duplicate_lesson: "כבר קיים שיעור או סדרה במועד זה",
  ai_error: "חילוץ AI נכשל",
  create_failed: "יצירת השיעור נכשלה",
};

const STATUS_LABELS: Record<CalendarLessonImportStatus, string> = {
  pending_review: "דורש השלמה",
  auto_created: "נוצר אוטומטית",
  approved_created: "אושר ונוצר",
  dismissed: "התעלמות",
  not_lesson: "אירוע אישי",
};

function defaultCatalogProductKey(
  products: Record<string, AppConfigProductSummary>,
  preferredKey?: string | null,
): string {
  if (preferredKey && preferredKey !== "general" && products[preferredKey]) return preferredKey;
  return Object.keys(products).find((k) => k !== "general") ?? "";
}

function buildDraft(
  item: CalendarLessonImportRecord,
  customers: readonly Customer[],
  products: Record<string, AppConfigProductSummary>,
): ImportFormDraft {
  const ex = item.extracted;
  const customerId = ex?.customer_id ?? item.matched_customer_id ?? null;
  const cust = customerId !== null ? customers.find((c) => c.id === customerId) : undefined;
  const customerProductKey = cust?.products.find((k) => k !== "general" && Boolean(products[k]));
  const productKey = defaultCatalogProductKey(products, ex?.product_key ?? customerProductKey);
  const prod = productKey ? products[productKey] : undefined;

  const durationVal =
    item.duration_minutes ??
    ex?.duration_minutes ??
    cust?.lesson_default_duration ??
    prod?.default_duration_minutes ??
    60;
  const priceVal =
    ex?.price_ils !== null && ex?.price_ils !== undefined
      ? ex.price_ils
      : cust?.lesson_default_price_ils !== null && cust?.lesson_default_price_ils !== undefined
        ? cust.lesson_default_price_ils
        : prod?.default_price_ils !== null && prod?.default_price_ils !== undefined
          ? prod.default_price_ils
          : null;

  return {
    customerId,
    productKey,
    eventDate: item.event_date ?? ex?.event_date ?? "",
    eventTime: item.event_time ?? ex?.event_time ?? "",
    durationMinutes: String(durationVal),
    priceIls: priceVal !== null ? String(priceVal) : "",
    location: item.event_location || ex?.location || cust?.lesson_default_location || "",
    notes: ex?.notes ?? item.event_description ?? "",
    isRecurringWeekly: Boolean(ex?.is_recurring_weekly),
    recurrenceIntervalWeeks: ex?.recurrence_interval_weeks === 2 ? 2 : 1,
    seriesEndDate: ex?.series_end_date ?? "",
  };
}

function buildQuickStudentDraft(item: CalendarLessonImportRecord): QuickStudentDraft {
  return {
    open: false,
    fullName: item.extracted?.student_name ?? "",
    phone: item.extracted?.student_phone ?? "",
    email: item.extracted?.student_email ?? "",
    saving: false,
  };
}

export function CalendarLessonImportsDialog({
  open,
  customers,
  products,
  initialItems = [],
  googleCalendarConfigured,
  geminiConfigured,
  onClose,
  onChanged,
}: CalendarLessonImportsDialogProps) {
  const titleId = useId();
  const baseId = useId();
  const toast = useToast();
  const [items, setItems] = useState<CalendarLessonImportRecord[]>(() => [...initialItems]);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [retryingId, setRetryingId] = useState<number | null>(null);
  const [tab, setTab] = useState<"pending" | "history">("pending");
  const [drafts, setDrafts] = useState<Record<number, ImportFormDraft>>({});
  const [quickStudents, setQuickStudents] = useState<Record<number, QuickStudentDraft>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<number, FieldErrorMap>>({});
  const loadSeqRef = useRef(0);
  const initialItemsRef = useRef(initialItems);
  initialItemsRef.current = initialItems;
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const catalogProducts = useMemo(
    () =>
      Object.entries(products)
        .filter(([key]) => key !== "general")
        .map(([key, p]) => ({ key, ...p })),
    [products],
  );

  const mergeDrafts = useCallback(
    (list: readonly CalendarLessonImportRecord[], replaceIds?: ReadonlySet<number>) => {
      setDrafts((prev) => {
        const next = { ...prev };
        for (const item of list) {
          if (!next[item.id] || replaceIds?.has(item.id)) {
            next[item.id] = buildDraft(item, customers, products);
          }
        }
        return next;
      });
      setQuickStudents((prev) => {
        const next = { ...prev };
        for (const item of list) {
          if (!next[item.id] || replaceIds?.has(item.id)) {
            next[item.id] = buildQuickStudentDraft(item);
          }
        }
        return next;
      });
    },
    [customers, products],
  );

  const loadImports = useCallback(
    async (opts?: { showLoading?: boolean }) => {
      const seq = ++loadSeqRef.current;
      if (opts?.showLoading) setLoading(true);
      try {
        const list = await api<CalendarLessonImportRecord[]>(
          "GET",
          "/api/calendar/lesson-imports",
        );
        if (seq !== loadSeqRef.current) return;
        setItems(list);
        mergeDrafts(list);
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        toast(getErrorMessage(err), "error");
      } finally {
        if (seq === loadSeqRef.current) setLoading(false);
      }
    },
    [mergeDrafts, toast],
  );

  useEffect(() => {
    if (!open) {
      setLoading(false);
      return;
    }
    const initial = initialItemsRef.current;
    const hasExisting = itemsRef.current.length > 0;
    if (initial.length > 0 && !hasExisting) {
      setItems([...initial]);
      mergeDrafts(initial);
    }
    void loadImports({ showLoading: !hasExisting && initial.length === 0 });
    return () => {
      loadSeqRef.current += 1;
    };
  }, [open, loadImports, mergeDrafts]);

  const pendingItems = useMemo(
    () => items.filter((item) => item.status === "pending_review"),
    [items],
  );
  const historyItems = useMemo(
    () => items.filter((item) => item.status !== "pending_review"),
    [items],
  );

  const updateDraft = (item: CalendarLessonImportRecord, patch: Partial<ImportFormDraft>) => {
    setDrafts((prev) => ({
      ...prev,
      [item.id]: {
        ...(prev[item.id] ?? buildDraft(item, customers, products)),
        ...patch,
      },
    }));
  };

  const clearError = (itemId: number, field: keyof FieldErrorMap) => {
    setFieldErrors((prev) => {
      const cur = prev[itemId];
      if (!cur || !cur[field]) return prev;
      const next = { ...cur };
      delete next[field];
      return { ...prev, [itemId]: next };
    });
  };

  const handleSelectCustomer = (item: CalendarLessonImportRecord, customer: Customer | null) => {
    clearError(item.id, "customer");
    const current = drafts[item.id] ?? buildDraft(item, customers, products);
    const patch: Partial<ImportFormDraft> = {
      customerId: customer ? customer.id : null,
    };
    if (customer) {
      if (!current.priceIls.trim() && customer.lesson_default_price_ils !== null && customer.lesson_default_price_ils !== undefined) {
        patch.priceIls = String(customer.lesson_default_price_ils);
      }
      if (!current.location.trim() && customer.lesson_default_location?.trim()) {
        patch.location = customer.lesson_default_location.trim();
      }
    }
    updateDraft(item, patch);
  };

  const handleQuickCreateStudent = async (item: CalendarLessonImportRecord) => {
    const qs = quickStudents[item.id] ?? buildQuickStudentDraft(item);
    const fullName = qs.fullName.trim();
    if (!fullName) {
      toast("יש להזין שם מלא לתלמיד/ה החדש/ה", "error");
      return;
    }
    setQuickStudents((prev) => ({ ...prev, [item.id]: { ...qs, saving: true } }));
    try {
      const draft = drafts[item.id];
      const selectedProductKey =
        draft?.productKey && products[draft.productKey]
          ? draft.productKey
          : defaultCatalogProductKey(products);
      const created = await api<Customer>("POST", "/api/customers", {
        full_name: fullName,
        phone: qs.phone.trim(),
        email: qs.email.trim(),
        status: "active",
        products: selectedProductKey ? [selectedProductKey] : [],
      });
      await onChanged();
      updateDraft(item, { customerId: created.id });
      clearError(item.id, "customer");
      setQuickStudents((prev) => ({
        ...prev,
        [item.id]: { open: false, fullName: "", phone: "", email: "", saving: false },
      }));
      toast(`הלקוח "${created.full_name}" נוסף ונבחר`, "success");
    } catch (err) {
      toast(getErrorMessage(err), "error");
      setQuickStudents((prev) => ({ ...prev, [item.id]: { ...qs, saving: false } }));
    }
  };

  const handleSyncNow = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const res = await api<GoogleCalendarSyncResult>("POST", "/api/calendar/sync", {
        force: false,
      });
      if (res.warning) {
        toast(res.warning, "error");
      } else {
        const parts: string[] = [];
        if ((res.pulled_created ?? 0) > 0) parts.push(`נוצרו ${res.pulled_created} שיעורים`);
        if ((res.pulled_pending_review ?? 0) > 0) {
          parts.push(`${res.pulled_pending_review} ממתינים להשלמה`);
        }
        toast(
          parts.length > 0 ? `סנכרון יומן הושלם: ${parts.join(" · ")}` : "היומן מסונכרן – אין אירועים חדשים להשלמה",
          "success",
        );
      }
      await Promise.all([loadImports({ showLoading: false }), onChanged()]);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSyncing(false);
    }
  };

  const handleRetryAi = async (item: CalendarLessonImportRecord) => {
    setRetryingId(item.id);
    try {
      const res = await api<{
        outcome: "auto_created" | "pending_review" | "not_lesson";
        import_record: CalendarLessonImportRecord;
        performances_created?: number;
      }>("POST", `/api/calendar/lesson-imports/${item.id}/retry`);
      setItems((prev) => prev.map((it) => (it.id === res.import_record.id ? res.import_record : it)));
      mergeDrafts([res.import_record], new Set([res.import_record.id]));
      if (res.outcome === "auto_created") {
        toast(
          res.performances_created && res.performances_created > 1
            ? `נוצרה סדרת שיעורים שבועית אוטומטית (${res.performances_created} שיעורים) ✓`
            : "השיעור חולץ ונוצר אוטומטית בהצלחה ✓",
          "success",
        );
      } else if (res.outcome === "not_lesson") {
        toast("האירוע זוהה כאירוע אישי והועבר להיסטוריה", "default");
      } else {
        toast("חילוץ AI הושלם — עדיין נדרשת השלמה ידנית של חלק מהשדות", "default");
      }
      await onChanged();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setRetryingId(null);
    }
  };

  const handleDismiss = async (item: CalendarLessonImportRecord) => {
    setBusyId(item.id);
    try {
      const updated = await api<CalendarLessonImportRecord>(
        "POST",
        `/api/calendar/lesson-imports/${item.id}/dismiss`,
      );
      setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
      toast("האירוע סומן כלא רלוונטי והוסר מרשימת ההשלמה");
      await onChanged();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setBusyId(null);
    }
  };

  const handleApproveSubmit = async (e: FormEvent<HTMLFormElement>, item: CalendarLessonImportRecord) => {
    e.preventDefault();
    const draft = drafts[item.id] ?? buildDraft(item, customers, products);
    const errors: FieldErrorMap = {};

    if (!draft.customerId) {
      errors.customer = "יש לבחור תלמיד/ה או ליצור תלמיד/ה חדש/ה";
    }
    const eventDateTrim = draft.eventDate.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDateTrim)) {
      errors.eventDate = "יש להזין תאריך תקין";
    }
    const normalizedTime = normalizeTime24h(draft.eventTime);
    if (!normalizedTime) {
      errors.eventTime = "יש להזין שעה תקינה (למשל 17:00)";
    }
    const duration = Number.parseInt(draft.durationMinutes, 10);
    if (!Number.isInteger(duration) || duration < 15 || duration > 720) {
      errors.durationMinutes = "משך שיעור חייב להיות בין 15 ל-720 דקות";
    }
    const priceTrim = draft.priceIls.trim();
    let priceIls: number | null = null;
    if (priceTrim !== "") {
      const parsedPrice = Number(priceTrim);
      if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
        errors.priceIls = "יש להזין מחיר חיובי תקין";
      } else {
        priceIls = parsedPrice;
      }
    }
    const seriesEndTrim = draft.isRecurringWeekly ? draft.seriesEndDate.trim() : "";
    if (draft.isRecurringWeekly && seriesEndTrim) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(seriesEndTrim)) {
        errors.seriesEndDate = "יש להזין תאריך סיום תקין";
      } else if (/^\d{4}-\d{2}-\d{2}$/.test(eventDateTrim) && seriesEndTrim < eventDateTrim) {
        errors.seriesEndDate = "תאריך הסיום חייב להיות אחרי תאריך ההתחלה";
      }
    }

    if (Object.keys(errors).length > 0) {
      setFieldErrors((prev) => ({ ...prev, [item.id]: errors }));
      const formEl = e.currentTarget;
      const firstInvalid = errors.customer
        ? document.getElementById(`${baseId}-cust-${item.id}`)
        : formEl.querySelector<HTMLElement>("[data-first-invalid='true']");
      if (firstInvalid) firstInvalid.focus();
      toast(
        draft.isRecurringWeekly
          ? "יש לתקן את השדות המסומנים לפני יצירת הסדרה"
          : "יש לתקן את השדות המסומנים לפני יצירת השיעור",
        "error",
      );
      return;
    }

    setBusyId(item.id);
    try {
      const res = await api<{
        import_record: CalendarLessonImportRecord;
        performance: Performance;
        performances_created?: number;
        sheet_warning?: string;
        calendar_warning?: string;
      }>("POST", `/api/calendar/lesson-imports/${item.id}/approve`, {
        customer_id: draft.customerId,
        product_key: draft.productKey || null,
        event_date: eventDateTrim,
        event_time: normalizedTime,
        duration_minutes: duration,
        location: draft.location.trim(),
        price_ils: priceIls,
        notes: draft.notes.trim(),
        activate_customer: true,
        create_recurring_weekly: draft.isRecurringWeekly,
        ...(draft.isRecurringWeekly
          ? { recurrence_interval_weeks: draft.recurrenceIntervalWeeks }
          : {}),
        series_end_date: draft.isRecurringWeekly ? (seriesEndTrim || null) : null,
      });
      setItems((prev) => prev.map((it) => (it.id === res.import_record.id ? res.import_record : it)));
      const warnings = [res.sheet_warning, res.calendar_warning].filter(Boolean).join(" | ");
      if (res.performances_created !== undefined) {
        if (warnings) {
          toast(`נוצרה סדרת שיעורים (${res.performances_created} שיעורים), אך ${warnings}`, "error");
        } else {
          const cadenceWord = draft.recurrenceIntervalWeeks === 2 ? "דו-שבועית" : "שבועית";
          toast(
            `נוצרה סדרת שיעורים ${cadenceWord} עבור ${res.performance.customer_name} (${res.performances_created} שיעורים נקבעו והאירוע המקורי הוחלף) ✓`,
            "success",
          );
        }
      } else if (warnings) {
        toast(`השיעור נוצר ב-CRM, אך ${warnings}`, "error");
      } else {
        toast(`השיעור עבור ${res.performance.customer_name} נוצר בהצלחה ✓`, "success");
      }
      await onChanged();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setBusyId(null);
    }
  };

  if (!open) return null;

  return (
    <ModalDialog
      id="calendarLessonImportsDlg"
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      className="wide sumit-modal-card"
    >
      <div className="dlg-form">
        <div className="dlg-head">
          <div>
            <h2 id={titleId} className="email-preview-title">
              <Icon name="calendar" size={18} />
              <span>שיעורים חדשים מיומן Google</span>
            </h2>
            <p className="modal-sub">
              אירועים שנוספו ליומן Google וזוהו כשיעורים פוטנציאליים אך דורשים השלמה או תיקון לפני יצירה ב-CRM.
            </p>
          </div>
          <button type="button" className="icon-close" aria-label="סגור" onClick={onClose}>
            <Icon name="x" size={18} />
          </button>
        </div>

        <div className="sumit-toolbar">
          <div className="seg-tabs" role="tablist" aria-label="תצוגת ייבוא שיעורים מהיומן">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "pending"}
              className={tab === "pending" ? "seg-tab active" : "seg-tab"}
              onClick={() => setTab("pending")}
            >
              דורשים השלמה ({pendingItems.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "history"}
              className={tab === "history" ? "seg-tab active" : "seg-tab"}
              onClick={() => setTab("history")}
            >
              היסטוריה ({historyItems.length})
            </button>
          </div>

          {googleCalendarConfigured && (
            <button
              type="button"
              className="ghost compact-btn"
              disabled={syncing}
              onClick={() => void handleSyncNow()}
            >
              <Icon name="refresh-cw" size={14} />
              <span>{syncing ? "מסנכרן…" : "בדוק אירועים חדשים מהיומן"}</span>
            </button>
          )}
        </div>

        <div className="dlg-scroll sumit-body">
          {loading ? (
            <p className="muted-note">טוען אירועים מיומן Google…</p>
          ) : tab === "pending" ? (
            pendingItems.length === 0 ? (
              <div className="empty-state-compact">
                <Icon name="check-circle" size={24} />
                <p>אין אירועים מהיומן שממתינים להשלמה כרגע.</p>
              </div>
            ) : (
              <div className="sumit-receipt-list">
                {pendingItems.map((item) => {
                  const draft = drafts[item.id] ?? buildDraft(item, customers, products);
                  const qs = quickStudents[item.id] ?? buildQuickStudentDraft(item);
                  const errs = fieldErrors[item.id] ?? {};
                  const isBusy = busyId === item.id || retryingId === item.id;
                  const missingSet = new Set(item.missing_fields);
                  const firstErrKey = (
                    ["customer", "eventDate", "eventTime", "durationMinutes", "priceIls", "seriesEndDate"] as const
                  ).find((k) => Boolean(errs[k]));

                  return (
                    <article key={item.id} className="sumit-receipt-card cal-import-card">
                      <div className="sumit-receipt-top">
                        <div>
                          <strong>{item.event_summary || "אירוע ללא כותרת"}</strong>
                          <div className="sumit-receipt-meta tabular-nums">
                            {item.event_date ? fmtDateFull(item.event_date) : "ללא תאריך"}
                            {item.event_time ? ` · ${item.event_time}` : " · ללא שעה (יום שלם)"}
                            {item.duration_minutes ? ` · ${formatDurationHebrew(item.duration_minutes)}` : ""}
                            {item.event_location ? ` · ${item.event_location}` : ""}
                          </div>
                          {item.event_description && (
                            <p className="cal-import-desc">{item.event_description}</p>
                          )}
                        </div>
                        <span className="pill cal-import-status-pill">דורש השלמה</span>
                      </div>

                      <div className="cal-import-warning-box" role="status">
                        <div className="cal-import-warning-head">
                          <span className="cal-import-warning-title">
                            <Icon name="alert-triangle" size={15} />
                            <span>מה חסר או דורש בדיקה:</span>
                          </span>
                          {geminiConfigured && (
                            <button
                              type="button"
                              className="ghost btn-sm"
                              disabled={isBusy}
                              onClick={() => void handleRetryAi(item)}
                            >
                              <Icon name="refresh-cw" size={13} />
                              <span>{retryingId === item.id ? "מנתח…" : "נסה חילוץ AI שוב"}</span>
                            </button>
                          )}
                        </div>
                        {item.missing_fields.length > 0 && (
                          <div className="cal-import-missing-chips">
                            {item.missing_fields.map((f) => (
                              <span key={f} className="cal-missing-chip">
                                {MISSING_LABELS[f] ?? f}
                              </span>
                            ))}
                          </div>
                        )}
                        {item.extracted?.reason && (
                          <p className="cal-import-reason">
                            <strong>הערכת AI:</strong> {item.extracted.reason}
                          </p>
                        )}
                        {item.error_message && (
                          <p className="cal-import-error-detail">{item.error_message}</p>
                        )}
                        {item.is_recurring && (
                          <p className="cal-import-hint">
                            {draft.isRecurringWeekly
                              ? draft.recurrenceIntervalWeeks === 2
                                ? "אישור כאן ייצור סדרה קבועה פעם בשבועיים ב-CRM (ל-3 חודשים קדימה), יוסיף שיעורים נפרדים ליומן Google וימחק את האירוע החוזר המקורי."
                                : "אישור כאן ייצור סדרה שבועית קבועה ב-CRM (ל-3 חודשים קדימה), יוסיף שיעורים נפרדים ליומן Google וימחק את האירוע החוזר המקורי."
                              : 'אירוע זה סומן כחוזר ביומן Google. ניתן לסמן למטה "קבע כסדרת שיעורים קבועה" כדי להמיר אותו לסדרה ב-CRM, או לאשר כאן כשיעור בודד.'}
                          </p>
                        )}
                      </div>

                      <form
                        className="cal-import-form"
                        noValidate
                        onSubmit={(e) => void handleApproveSubmit(e, item)}
                      >
                        <div className="cal-import-student-row">
                          <div className="cal-import-student-pick">
                            <div className="cal-import-label-row">
                              <span className="cal-import-field-label">
                                תלמיד / לקוח <span aria-hidden="true">*</span>
                              </span>
                              {(missingSet.has("customer") || missingSet.has("ambiguous_customer")) &&
                                !draft.customerId && (
                                  <span className="cal-field-needed-badge">נדרש להשלים</span>
                                )}
                              <button
                                type="button"
                                className="link-btn cal-quick-student-toggle"
                                disabled={isBusy}
                                onClick={() =>
                                  setQuickStudents((prev) => ({
                                    ...prev,
                                    [item.id]: { ...qs, open: !qs.open },
                                  }))
                                }
                              >
                                <Icon name="user-plus" size={13} />
                                <span>{qs.open ? "סגור יצירת לקוח" : "+ לקוח חדש"}</span>
                              </button>
                            </div>
                            <CustomerCombobox
                              id={`${baseId}-cust-${item.id}`}
                              customers={customers}
                              value={draft.customerId}
                              placeholder="חפשי לקוח לפי שם או טלפון…"
                              disabled={isBusy}
                              onChange={(c) => handleSelectCustomer(item, c)}
                            />
                            {errs.customer && (
                              <span className="field-error" role="alert">
                                {errs.customer}
                              </span>
                            )}
                          </div>

                          {qs.open && (
                            <div className="cal-quick-student-box">
                              <div className="cal-quick-student-grid">
                                <label>
                                  <span>שם מלא *</span>
                                  <input
                                    type="text"
                                    value={qs.fullName}
                                    disabled={qs.saving}
                                    placeholder="למשל: נועה לוי"
                                    onChange={(e) =>
                                      setQuickStudents((prev) => ({
                                        ...prev,
                                        [item.id]: { ...qs, fullName: e.target.value },
                                      }))
                                    }
                                  />
                                </label>
                                <label>
                                  <span>טלפון</span>
                                  <input
                                    type="tel"
                                    dir="ltr"
                                    value={qs.phone}
                                    disabled={qs.saving}
                                    placeholder="050-0000000"
                                    onChange={(e) =>
                                      setQuickStudents((prev) => ({
                                        ...prev,
                                        [item.id]: { ...qs, phone: e.target.value },
                                      }))
                                    }
                                  />
                                </label>
                                <label>
                                  <span>אימייל</span>
                                  <input
                                    type="email"
                                    dir="ltr"
                                    value={qs.email}
                                    disabled={qs.saving}
                                    onChange={(e) =>
                                      setQuickStudents((prev) => ({
                                        ...prev,
                                        [item.id]: { ...qs, email: e.target.value },
                                      }))
                                    }
                                  />
                                </label>
                              </div>
                              <div className="cal-quick-student-actions">
                                <button
                                  type="button"
                                  className="primary btn-sm"
                                  disabled={qs.saving}
                                  onClick={() => void handleQuickCreateStudent(item)}
                                >
                                  {qs.saving ? "שומר…" : "שמור תלמיד ובחר"}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>

                        <div className="cal-import-fields-grid">
                          <div className="cal-import-field">
                            <div className="cal-import-label-row">
                              <label htmlFor={`${baseId}-date-${item.id}`}>
                                תאריך <span aria-hidden="true">*</span>
                              </label>
                              {missingSet.has("event_date") && !draft.eventDate && (
                                <span className="cal-field-needed-badge">נדרש להשלים</span>
                              )}
                            </div>
                            <input
                              id={`${baseId}-date-${item.id}`}
                              type="date"
                              dir="ltr"
                              required
                              disabled={isBusy}
                              value={draft.eventDate}
                              aria-invalid={errs.eventDate ? "true" : "false"}
                              aria-describedby={errs.eventDate ? `${baseId}-date-err-${item.id}` : undefined}
                              data-first-invalid={firstErrKey === "eventDate" ? "true" : undefined}
                              onChange={(e) => {
                                clearError(item.id, "eventDate");
                                updateDraft(item, { eventDate: e.target.value });
                              }}
                            />
                            {errs.eventDate && (
                              <span id={`${baseId}-date-err-${item.id}`} className="field-error">
                                {errs.eventDate}
                              </span>
                            )}
                          </div>

                          <div className="cal-import-field">
                            <div className="cal-import-label-row">
                              <label htmlFor={`${baseId}-time-${item.id}`}>
                                שעה <span aria-hidden="true">*</span>
                              </label>
                              {missingSet.has("event_time") && !draft.eventTime.trim() && (
                                <span className="cal-field-needed-badge">נדרש להשלים</span>
                              )}
                            </div>
                            <input
                              id={`${baseId}-time-${item.id}`}
                              type="text"
                              dir="ltr"
                              inputMode="numeric"
                              placeholder="17:00"
                              required
                              disabled={isBusy}
                              value={draft.eventTime}
                              aria-invalid={errs.eventTime ? "true" : "false"}
                              aria-describedby={errs.eventTime ? `${baseId}-time-err-${item.id}` : undefined}
                              data-first-invalid={firstErrKey === "eventTime" ? "true" : undefined}
                              onChange={(e) => {
                                clearError(item.id, "eventTime");
                                updateDraft(item, { eventTime: e.target.value });
                              }}
                              onBlur={() => {
                                const norm = normalizeTime24h(draft.eventTime);
                                if (norm) updateDraft(item, { eventTime: norm });
                              }}
                            />
                            {errs.eventTime && (
                              <span id={`${baseId}-time-err-${item.id}`} className="field-error">
                                {errs.eventTime}
                              </span>
                            )}
                          </div>

                          <div className="cal-import-field">
                            <div className="cal-import-label-row">
                              <label htmlFor={`${baseId}-dur-${item.id}`}>משך (דקות)</label>
                              <span className="cal-duration-presets">
                                {[45, 60].map((mins) => (
                                  <button
                                    key={mins}
                                    type="button"
                                    className={
                                      draft.durationMinutes === String(mins)
                                        ? "cal-preset-btn active"
                                        : "cal-preset-btn"
                                    }
                                    disabled={isBusy}
                                    onClick={() => {
                                      clearError(item.id, "durationMinutes");
                                      updateDraft(item, { durationMinutes: String(mins) });
                                    }}
                                  >
                                    {mins}
                                  </button>
                                ))}
                              </span>
                            </div>
                            <input
                              id={`${baseId}-dur-${item.id}`}
                              type="number"
                              dir="ltr"
                              min={15}
                              max={720}
                              disabled={isBusy}
                              value={draft.durationMinutes}
                              aria-invalid={errs.durationMinutes ? "true" : "false"}
                              aria-describedby={errs.durationMinutes ? `${baseId}-dur-err-${item.id}` : undefined}
                              data-first-invalid={firstErrKey === "durationMinutes" ? "true" : undefined}
                              onChange={(e) => {
                                clearError(item.id, "durationMinutes");
                                updateDraft(item, { durationMinutes: e.target.value });
                              }}
                            />
                            {errs.durationMinutes && (
                              <span id={`${baseId}-dur-err-${item.id}`} className="field-error">
                                {errs.durationMinutes}
                              </span>
                            )}
                          </div>

                          <div className="cal-import-field">
                            <div className="cal-import-label-row">
                              <label htmlFor={`${baseId}-price-${item.id}`}>מחיר (₪)</label>
                              {missingSet.has("price_ils") && !draft.priceIls.trim() && (
                                <span className="cal-field-needed-badge">נדרש להשלים</span>
                              )}
                            </div>
                            <input
                              id={`${baseId}-price-${item.id}`}
                              type="text"
                              dir="ltr"
                              inputMode="decimal"
                              placeholder="180"
                              disabled={isBusy}
                              value={draft.priceIls}
                              aria-invalid={errs.priceIls ? "true" : "false"}
                              aria-describedby={errs.priceIls ? `${baseId}-price-err-${item.id}` : undefined}
                              data-first-invalid={firstErrKey === "priceIls" ? "true" : undefined}
                              onChange={(e) => {
                                clearError(item.id, "priceIls");
                                updateDraft(item, { priceIls: e.target.value });
                              }}
                            />
                            {errs.priceIls && (
                              <span id={`${baseId}-price-err-${item.id}`} className="field-error">
                                {errs.priceIls}
                              </span>
                            )}
                          </div>

                          {catalogProducts.length > 0 && (
                            <div className="cal-import-field">
                              <label htmlFor={`${baseId}-prod-${item.id}`}>שירות</label>
                              <select
                                id={`${baseId}-prod-${item.id}`}
                                disabled={isBusy}
                                value={draft.productKey}
                                onChange={(e) => updateDraft(item, { productKey: e.target.value })}
                              >
                                {catalogProducts.map((p) => (
                                  <option key={p.key} value={p.key}>
                                    {p.title}
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}

                          <div className="cal-import-field">
                            <label htmlFor={`${baseId}-loc-${item.id}`}>מיקום / זום</label>
                            <input
                              id={`${baseId}-loc-${item.id}`}
                              type="text"
                              disabled={isBusy}
                              value={draft.location}
                              onChange={(e) => updateDraft(item, { location: e.target.value })}
                            />
                          </div>
                        </div>

                        <div className="cal-import-recurring-box">
                          <label
                            className="cal-import-recurring-toggle"
                            htmlFor={`${baseId}-rec-${item.id}`}
                          >
                            <input
                              id={`${baseId}-rec-${item.id}`}
                              type="checkbox"
                              disabled={isBusy}
                              checked={draft.isRecurringWeekly}
                              onChange={(e) => {
                                clearError(item.id, "seriesEndDate");
                                updateDraft(item, { isRecurringWeekly: e.target.checked });
                              }}
                            />
                            <span>קבע כסדרת שיעורים קבועה</span>
                          </label>
                          {draft.isRecurringWeekly && (
                            <div className="cal-import-recurring-details">
                              <div className="recurring-mode-header">
                                <span className="recurring-mode-label">תדירות:</span>
                                <div
                                  className="series-scope-radios"
                                  role="radiogroup"
                                  aria-label="תדירות הסדרה"
                                >
                                  <label className="radio-pill">
                                    <input
                                      type="radio"
                                      name={`cal-import-interval-${item.id}`}
                                      value="1"
                                      disabled={isBusy}
                                      checked={draft.recurrenceIntervalWeeks === 1}
                                      onChange={() =>
                                        updateDraft(item, { recurrenceIntervalWeeks: 1 })
                                      }
                                    />
                                    <span>כל שבוע</span>
                                  </label>
                                  <label className="radio-pill">
                                    <input
                                      type="radio"
                                      name={`cal-import-interval-${item.id}`}
                                      value="2"
                                      disabled={isBusy}
                                      checked={draft.recurrenceIntervalWeeks === 2}
                                      onChange={() =>
                                        updateDraft(item, { recurrenceIntervalWeeks: 2 })
                                      }
                                    />
                                    <span>פעם בשבועיים</span>
                                  </label>
                                </div>
                              </div>
                              <p className="cal-import-recurring-note">
                                {draft.recurrenceIntervalWeeks === 2
                                  ? "ה-CRM ייצור שיעורים נפרדים פעם בשבועיים (ל-3 חודשים קדימה) וימחק את האירוע המקורי מיומן Google כדי למנוע כפילות."
                                  : "ה-CRM ייצור שיעורים שבועיים נפרדים (ל-3 חודשים קדימה) וימחק את האירוע המקורי מיומן Google כדי למנוע כפילות."}
                              </p>
                              <div className="cal-import-field cal-import-end-date-field">
                                <label htmlFor={`${baseId}-end-${item.id}`}>
                                  עד תאריך (אופציונלי)
                                </label>
                                <input
                                  id={`${baseId}-end-${item.id}`}
                                  type="date"
                                  dir="ltr"
                                  disabled={isBusy}
                                  min={draft.eventDate || undefined}
                                  value={draft.seriesEndDate}
                                  aria-invalid={errs.seriesEndDate ? "true" : "false"}
                                  aria-describedby={
                                    errs.seriesEndDate ? `${baseId}-end-err-${item.id}` : undefined
                                  }
                                  data-first-invalid={
                                    firstErrKey === "seriesEndDate" ? "true" : undefined
                                  }
                                  onChange={(e) => {
                                    clearError(item.id, "seriesEndDate");
                                    updateDraft(item, { seriesEndDate: e.target.value });
                                  }}
                                />
                                {errs.seriesEndDate && (
                                  <span id={`${baseId}-end-err-${item.id}`} className="field-error">
                                    {errs.seriesEndDate}
                                  </span>
                                )}
                              </div>
                            </div>
                          )}
                        </div>

                        <div className="cal-import-field">
                          <label htmlFor={`${baseId}-notes-${item.id}`}>הערות לשיעור</label>
                          <textarea
                            id={`${baseId}-notes-${item.id}`}
                            rows={2}
                            disabled={isBusy}
                            value={draft.notes}
                            onChange={(e) => updateDraft(item, { notes: e.target.value })}
                          />
                        </div>

                        <div className="sumit-card-footer">
                          <button
                            type="button"
                            className="ghost btn-sm muted-btn"
                            disabled={isBusy}
                            onClick={() => void handleDismiss(item)}
                          >
                            לא שיעור / התעלם
                          </button>
                          <div className="spacer" />
                          <button type="submit" className="primary btn-sm" disabled={isBusy}>
                            {busyId === item.id
                              ? draft.isRecurringWeekly
                                ? "יוצר סדרה…"
                                : "יוצר שיעור…"
                              : draft.isRecurringWeekly
                                ? draft.recurrenceIntervalWeeks === 2
                                  ? "צור סדרה דו-שבועית"
                                  : "צור סדרה שבועית"
                                : "צור שיעור"}
                          </button>
                        </div>
                      </form>
                    </article>
                  );
                })}
              </div>
            )
          ) : historyItems.length === 0 ? (
            <p className="muted-note">אין עדיין היסטוריית ייבוא שיעורים מהיומן.</p>
          ) : (
            <div className="sumit-history-list">
              {historyItems.map((item) => {
                const matchedCust =
                  item.matched_customer_id !== null
                    ? customers.find((c) => c.id === item.matched_customer_id)
                    : undefined;
                return (
                  <div key={item.id} className="sumit-history-row">
                    <div>
                      <strong>{item.event_summary || "אירוע ללא כותרת"}</strong>
                      <div className="sumit-receipt-meta tabular-nums">
                        {item.event_date ? fmtDateFull(item.event_date) : "ללא תאריך"}
                        {item.event_time ? ` ${item.event_time}` : ""}
                        {matchedCust ? ` · ${matchedCust.full_name}` : ""}
                        {item.extracted?.reason ? ` · ${item.extracted.reason}` : ""}
                      </div>
                    </div>
                    <span className="pill">{STATUS_LABELS[item.status]}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
