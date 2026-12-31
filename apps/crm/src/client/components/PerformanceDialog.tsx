import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { resolveCustomerContact } from "../../shared/contact.js";
import { resolveProductPaymentLink } from "../../shared/paymentLinks.js";
import {
  PAYMENT_REMINDER_SNOOZE_LABELS,
  type PaymentReminderSnoozePreset,
} from "../../shared/paymentTerms.js";
import {
  assessPendingReceiptForLesson,
  findPendingReceiptsForCustomer,
  formatReceiptNumberLabel,
  pickDefaultPendingReceiptDocId,
} from "../../shared/pendingReceipts.js";
import {
  productDefaultPaymentTerms,
  productDefaultReminderAfter,
  productDefaultReminderBefore,
  productSupportsRecurrence,
  productUsesPrepaidCredits,
} from "../../shared/productCapabilities.js";
import {
  MANUAL_RECEIPT_DOC_ID_BASE,
  PAYMENT_TERMS,
  type AppConfigProductSummary,
  type Customer,
  type EventKind,
  type PaymentLinkPreviewResponse,
  type PaymentSource,
  type PaymentStatus,
  type PaymentTerms,
  type Performance,
  type PerformanceStatus,
  type RecurringLessonSeries,
  type SumitReceiptRecord,
} from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import {
  fmtCurrencyIls,
  fmtDateFull,
  fmtDateWithWeekday,
  fmtDayMonth,
  localTodayIso,
} from "../dateUtils.js";
import {
  computeAutoPerformanceStatus,
  computePaymentDueDate,
  getEffectivePerformanceStatus,
  isDeferredPaymentTerms,
  isLessonProductKey,
  isVocalStudent,
  normalizePaymentTerms,
  PAYMENT_SOURCE_LABELS,
  PAYMENT_STATUS_META,
  PAYMENT_TERMS_LABELS,
  PERFORMANCE_STATUS_META,
} from "../performanceLabels.js";
import { useConfirm } from "./ConfirmDialog.js";
import { SnoozeReminderMenu } from "./SnoozeReminderMenu.js";
import { CustomerCombobox } from "./CustomerCombobox.js";
import { Icon } from "./Icon.js";
import { ModalDialog } from "./ModalDialog.js";
import { useToast } from "./Toast.js";

export interface PerformanceDialogProps {
  open: boolean;
  performance: Performance | null;
  initialDate?: string | null;
  initialTime?: string | null;
  initialCustomerId?: number | null;
  initialEventKind?: EventKind | null;
  customers: readonly Customer[];
  products: Record<string, AppConfigProductSummary>;
  pendingSumitReceipts?: readonly SumitReceiptRecord[];
  incomeSheetConfigured?: boolean;
  onClose: () => void;
  onSaved: (affectedCustomerId: number) => Promise<void>;
  onCustomerQuickCreated: () => Promise<void>;
  onOpenCustomerDrawer?: (customerId: number) => void;
  onScheduleNextLesson?: (customerId: number) => void;
  onOpenPaymentLinkPreview?: (performanceId: number) => void;
  onOpenSumitReceipts?: () => void;
  onOpenManualReceipt?: (performance: Performance) => void;
}

interface PerformanceFormState {
  customerId: number | null;
  eventKind: EventKind;
  eventDate: string;
  eventTime: string;
  durationMinutes: string;
  productKey: string;
  location: string;
  priceIls: string;
  notes: string;
  activateCustomer: boolean;
  isRecurringWeekly: boolean;
  seriesEndDate: string;
  seriesEditScope: "single" | "onwards";
  paymentTerms: PaymentTerms;
  paymentReminderBefore: boolean;
  paymentReminderAfter: boolean;
  paymentStatus: PaymentStatus;
  paymentSource: PaymentSource;
}

function inferDefaultPaymentReminders(
  c: Customer | undefined,
  eventKind: EventKind,
  product?: AppConfigProductSummary,
  productKey?: string | null,
): { before: boolean; after: boolean } {
  if (product) {
    const terms = productDefaultPaymentTerms(product);
    const usesCredits = productUsesPrepaidCredits(product, productKey);
    const beforeDefault = productDefaultReminderBefore(product, productKey);
    const afterDefault = productDefaultReminderAfter(product, productKey);
    return {
      before:
        terms === "same_day" && beforeDefault && !(usesCredits && c?.trusted_student),
      after: afterDefault,
    };
  }
  if (eventKind !== "lesson") {
    return { before: false, after: false };
  }
  return {
    before: !c?.trusted_student,
    after: true,
  };
}

function defaultCustomerLocation(c: Customer | undefined, eventKind: EventKind): string {
  if (!c) return "";
  if (eventKind === "lesson" && c.lesson_default_location?.trim()) {
    return c.lesson_default_location.trim();
  }
  return [c.organization, c.city].map((s) => s.trim()).filter(Boolean).join(", ");
}

function defaultCustomerProduct(
  c: Customer | undefined,
  products: Record<string, AppConfigProductSummary>,
  preferredKind?: EventKind | null,
): string {
  if (preferredKind === "lesson") {
    const custLesson = c?.products.find((k) => isLessonProductKey(k, products));
    if (custLesson) return custLesson;
    const firstLesson = Object.keys(products).find((k) => isLessonProductKey(k, products));
    if (firstLesson) return firstLesson;
  }
  if (!c) return "";
  const match = c.products.find((k) => k !== "general" && Boolean(products[k]));
  return match ?? "";
}

function inferDefaultPrice(
  c: Customer | undefined,
  productKey: string,
  eventKind: EventKind,
  products: Record<string, AppConfigProductSummary>,
): string {
  if (
    eventKind === "lesson" &&
    c?.lesson_default_price_ils !== null &&
    c?.lesson_default_price_ils !== undefined
  ) {
    return String(c.lesson_default_price_ils);
  }
  const prodPrice = productKey ? products[productKey]?.default_price_ils : null;
  return prodPrice !== null && prodPrice !== undefined ? String(prodPrice) : "";
}

function inferDefaultDuration(
  c: Customer | undefined,
  productKey: string,
  eventKind: EventKind,
  products: Record<string, AppConfigProductSummary>,
): string {
  if (eventKind === "lesson" && c?.lesson_default_duration) {
    return String(c.lesson_default_duration);
  }
  const prodDur = productKey ? products[productKey]?.default_duration_minutes : null;
  if (prodDur) return String(prodDur);
  return eventKind === "lesson" ? "45" : "60";
}

function buildInitialState(
  performance: Performance | null,
  initialDate: string | null | undefined,
  initialTime: string | null | undefined,
  initialCustomerId: number | null | undefined,
  initialEventKind: EventKind | null | undefined,
  customers: readonly Customer[],
  products: Record<string, AppConfigProductSummary>,
): PerformanceFormState {
  if (performance) {
    const kind: EventKind =
      performance.event_kind ??
      (isLessonProductKey(performance.product_key, products) ? "lesson" : "performance");
    const legacyEnabled =
      performance.payment_reminders_enabled !== undefined
        ? performance.payment_reminders_enabled
        : kind === "lesson";
    const paymentReminderBefore =
      performance.payment_reminder_before_enabled !== undefined
        ? performance.payment_reminder_before_enabled
        : legacyEnabled;
    const paymentReminderAfter =
      performance.payment_reminder_after_enabled !== undefined
        ? performance.payment_reminder_after_enabled
        : legacyEnabled;
    return {
      customerId: performance.customer_id,
      eventKind: kind,
      eventDate: performance.event_date,
      eventTime: performance.event_time ?? "",
      durationMinutes: String(performance.duration_minutes || (kind === "lesson" ? 45 : 60)),
      productKey: performance.product_key ?? "",
      location: performance.location,
      priceIls: performance.price_ils !== null ? String(performance.price_ils) : "",
      notes: performance.notes,
      activateCustomer: false,
      isRecurringWeekly: false,
      seriesEndDate: "",
      seriesEditScope: "single",
      paymentTerms: normalizePaymentTerms(performance.payment_terms),
      paymentReminderBefore,
      paymentReminderAfter,
      paymentStatus: performance.payment_status ?? "unpaid",
      paymentSource: performance.payment_source ?? "none",
    };
  }
  const cust =
    initialCustomerId !== null && initialCustomerId !== undefined
      ? customers.find((c) => c.id === initialCustomerId)
      : undefined;
  const kind: EventKind =
    initialEventKind ?? (cust && isVocalStudent(cust, products) ? "lesson" : "performance");
  const productKey = defaultCustomerProduct(cust, products, kind);
  const selectedProd = productKey ? products[productKey] : undefined;
  const defaultReminders = inferDefaultPaymentReminders(cust, kind, selectedProd, productKey);
  const defaultTerms = selectedProd ? productDefaultPaymentTerms(selectedProd) : "same_day";
  return {
    customerId: cust ? cust.id : null,
    eventKind: kind,
    eventDate: initialDate ?? "",
    eventTime: initialTime ?? "",
    durationMinutes: inferDefaultDuration(cust, productKey, kind, products),
    productKey,
    location: defaultCustomerLocation(cust, kind),
    priceIls: inferDefaultPrice(cust, productKey, kind, products),
    notes: "",
    activateCustomer: true,
    isRecurringWeekly: false,
    seriesEndDate: "",
    seriesEditScope: "single",
    paymentTerms: defaultTerms,
    paymentReminderBefore: defaultReminders.before,
    paymentReminderAfter: defaultReminders.after,
    paymentStatus: "unpaid",
    paymentSource: "none",
  };
}

function isStateEqual(a: PerformanceFormState, b: PerformanceFormState): boolean {
  return (
    a.customerId === b.customerId &&
    a.eventKind === b.eventKind &&
    a.eventDate === b.eventDate &&
    a.eventTime === b.eventTime &&
    a.durationMinutes === b.durationMinutes &&
    a.productKey === b.productKey &&
    a.location === b.location &&
    a.priceIls === b.priceIls &&
    a.notes === b.notes &&
    a.isRecurringWeekly === b.isRecurringWeekly &&
    a.seriesEndDate === b.seriesEndDate &&
    a.paymentTerms === b.paymentTerms &&
    a.paymentReminderBefore === b.paymentReminderBefore &&
    a.paymentReminderAfter === b.paymentReminderAfter
  );
}

/**
 * Normalizes flexible 24-hour time entries ("18:00", "9:30", "1800", "930", "18", "18.30")
 * into canonical "HH:MM", returning "" for blank input and null when invalid.
 */
export function normalizeTime24h(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  let hours: number;
  let minutes: number;

  const sepMatch = /^(\d{1,2})[:.,](\d{1,2})$/.exec(trimmed);
  if (sepMatch) {
    hours = Number.parseInt(sepMatch[1]!, 10);
    minutes = Number.parseInt(sepMatch[2]!, 10);
    if (sepMatch[2]!.length === 1) return null;
  } else if (/^\d{1,4}$/.test(trimmed)) {
    if (trimmed.length <= 2) {
      hours = Number.parseInt(trimmed, 10);
      minutes = 0;
    } else if (trimmed.length === 3) {
      hours = Number.parseInt(trimmed.slice(0, 1), 10);
      minutes = Number.parseInt(trimmed.slice(1), 10);
    } else {
      hours = Number.parseInt(trimmed.slice(0, 2), 10);
      minutes = Number.parseInt(trimmed.slice(2), 10);
    }
  } else {
    return null;
  }

  if (
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes) ||
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59
  ) {
    return null;
  }

  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export function PerformanceDialog({
  open,
  performance,
  initialDate,
  initialTime = null,
  initialCustomerId,
  initialEventKind = null,
  customers,
  products,
  pendingSumitReceipts = [],
  incomeSheetConfigured = false,
  onClose,
  onSaved,
  onCustomerQuickCreated,
  onOpenCustomerDrawer,
  onScheduleNextLesson,
  onOpenPaymentLinkPreview,
  onOpenSumitReceipts,
  onOpenManualReceipt,
}: PerformanceDialogProps) {
  const titleId = useId();
  const comboboxInputId = useId();
  const dateInputId = useId();
  const dateErrorId = useId();
  const timeInputId = useId();
  const timeErrorId = useId();
  const locationInputId = useId();
  const priceInputId = useId();
  const priceErrorId = useId();
  const productSelectId = useId();
  const notesId = useId();
  const durationId = useId();
  const quickNameId = useId();
  const quickPhoneId = useId();
  const seriesEndDateId = useId();
  const paymentTermsId = useId();
  const paymentTermsHintId = useId();

  const toast = useToast();
  const confirm = useConfirm();
  const dateRef = useRef<HTMLInputElement>(null);
  const timeRef = useRef<HTMLInputElement>(null);
  const customerSearchRef = useRef<HTMLInputElement>(null);
  const quickNameRef = useRef<HTMLInputElement>(null);

  const [form, setForm] = useState<PerformanceFormState>(() =>
    buildInitialState(
      performance,
      initialDate,
      initialTime,
      initialCustomerId,
      initialEventKind,
      customers,
      products,
    ),
  );
  const [baseline, setBaseline] = useState<PerformanceFormState>(() =>
    buildInitialState(
      performance,
      initialDate,
      initialTime,
      initialCustomerId,
      initialEventKind,
      customers,
      products,
    ),
  );

  const [activeTab, setActiveTab] = useState<"details" | "payment">("details");
  const [quickCreateOpen, setQuickCreateOpen] = useState(false);
  const [quickName, setQuickName] = useState("");
  const [quickPhone, setQuickPhone] = useState("");
  const [creatingCustomer, setCreatingCustomer] = useState(false);

  const [dateError, setDateError] = useState<string | null>(null);
  const [timeError, setTimeError] = useState<string | null>(null);
  const [priceError, setPriceError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);
  const [paymentBusy, setPaymentBusy] = useState(false);
  const [paidAt, setPaidAt] = useState<string | null>(() => performance?.paid_at ?? null);
  const [sumitDocId, setSumitDocId] = useState<number | null>(
    () => performance?.sumit_doc_id ?? null,
  );
  const [sumitDocNumber, setSumitDocNumber] = useState<number | null>(
    () => performance?.sumit_doc_number ?? null,
  );
  const [snoozedUntil, setSnoozedUntil] = useState<string | null>(
    () => performance?.payment_reminder_snoozed_until ?? null,
  );
  const receiptBadgeLabel = useMemo(() => {
    if (sumitDocNumber !== null) {
      return sumitDocId !== null && sumitDocId >= MANUAL_RECEIPT_DOC_ID_BASE
        ? `קבלה ידנית #${sumitDocNumber}`
        : `קבלה #${sumitDocNumber}`;
    }
    if (sumitDocId !== null) {
      return sumitDocId >= MANUAL_RECEIPT_DOC_ID_BASE ? "קבלה ידנית" : `קבלה #${sumitDocId}`;
    }
    return null;
  }, [sumitDocId, sumitDocNumber]);
  const [selectedReceiptDocId, setSelectedReceiptDocId] = useState<number | null>(null);
  const [receiptChoiceTouched, setReceiptChoiceTouched] = useState(false);

  const isEditing = performance !== null;
  const isLesson = form.eventKind === "lesson";
  const selectedProduct = form.productKey ? products[form.productKey] : undefined;
  const supportsRecurrence = selectedProduct
    ? productSupportsRecurrence(selectedProduct, form.productKey)
    : isLesson;
  const usesPrepaidCredits = selectedProduct
    ? productUsesPrepaidCredits(selectedProduct, form.productKey)
    : isLesson;
  const isSeriesOccurrence = Boolean(performance?.series_id);
  const isEditingSeriesOnwards =
    isEditing && isSeriesOccurrence && form.seriesEditScope === "onwards";
  const isDirty = useMemo(() => !isStateEqual(form, baseline), [form, baseline]);

  useEffect(() => {
    if (!open) return;
    const init = buildInitialState(
      performance,
      initialDate,
      initialTime,
      initialCustomerId,
      initialEventKind,
      customers,
      products,
    );
    setForm(init);
    setBaseline(init);
    setActiveTab("details");
    setQuickCreateOpen(false);
    setQuickName("");
    setQuickPhone("");
    setCreatingCustomer(false);
    setDateError(null);
    setTimeError(null);
    setPriceError(null);
    setSaving(false);
    setDeleting(false);
    setStatusBusy(false);
    setPaymentBusy(false);
    setPaidAt(performance?.paid_at ?? null);
    setSumitDocId(performance?.sumit_doc_id ?? null);
    setSumitDocNumber(performance?.sumit_doc_number ?? null);
    setSnoozedUntil(performance?.payment_reminder_snoozed_until ?? null);
    setReceiptChoiceTouched(false);
    setSelectedReceiptDocId(null);

    queueMicrotask(() => {
      if (!init.customerId) {
        customerSearchRef.current?.focus();
      } else {
        dateRef.current?.focus();
      }
    });
    // Re-initialize only when dialog opens or target performance changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, performance?.id, initialDate, initialTime, initialCustomerId, initialEventKind]);

  // Keep payment metadata synchronized if parent state refreshes while dialog is open
  useEffect(() => {
    if (!open || !performance) return;
    setPaidAt(performance.paid_at ?? null);
    setSumitDocId(performance.sumit_doc_id ?? null);
    setSumitDocNumber(performance.sumit_doc_number ?? null);
    setSnoozedUntil(performance.payment_reminder_snoozed_until ?? null);
    setForm((prev) => ({
      ...prev,
      paymentStatus: performance.payment_status ?? prev.paymentStatus,
      paymentSource: performance.payment_source ?? prev.paymentSource,
    }));
  }, [open, performance]);

  const selectedCustomer = useMemo(
    () =>
      form.customerId !== null ? customers.find((c) => c.id === form.customerId) ?? null : null,
    [customers, form.customerId],
  );

  const parsedLessonPrice = useMemo<number | null>(() => {
    const trimmed = form.priceIls.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) && n > 0 ? n : null;
  }, [form.priceIls]);

  const matchingPendingReceipts = useMemo<SumitReceiptRecord[]>(() => {
    if (isEditing || !usesPrepaidCredits || !selectedCustomer) return [];
    return findPendingReceiptsForCustomer(pendingSumitReceipts, selectedCustomer);
  }, [isEditing, usesPrepaidCredits, selectedCustomer, pendingSumitReceipts]);

  // Reset manual pending-receipt override whenever the selected student changes
  useEffect(() => {
    setReceiptChoiceTouched(false);
  }, [form.customerId]);

  useEffect(() => {
    if (isEditing || !usesPrepaidCredits || !selectedCustomer) {
      setSelectedReceiptDocId(null);
      return;
    }
    if (matchingPendingReceipts.length === 0) {
      setSelectedReceiptDocId(null);
      return;
    }
    if (receiptChoiceTouched) {
      if (
        selectedReceiptDocId !== null &&
        !matchingPendingReceipts.some((r) => r.doc_id === selectedReceiptDocId)
      ) {
        setSelectedReceiptDocId(null);
      }
      return;
    }
    const defaultDocId = pickDefaultPendingReceiptDocId(matchingPendingReceipts, {
      lessonPriceIls: parsedLessonPrice,
      customerDefaultPriceIls: selectedCustomer.lesson_default_price_ils,
      prepaidCredits: selectedCustomer.prepaid_lesson_credits ?? 0,
    });
    setSelectedReceiptDocId(defaultDocId);
  }, [
    isEditing,
    usesPrepaidCredits,
    selectedCustomer,
    matchingPendingReceipts,
    parsedLessonPrice,
    receiptChoiceTouched,
    selectedReceiptDocId,
  ]);

  const effectiveReceiptDocId =
    !isEditing &&
    usesPrepaidCredits &&
    selectedReceiptDocId !== null &&
    matchingPendingReceipts.some((r) => r.doc_id === selectedReceiptDocId)
      ? selectedReceiptDocId
      : null;

  const selectedPendingReceipt = useMemo(
    () =>
      effectiveReceiptDocId !== null
        ? matchingPendingReceipts.find((r) => r.doc_id === effectiveReceiptDocId) ?? null
        : null,
    [effectiveReceiptDocId, matchingPendingReceipts],
  );

  const prepaidCredits = selectedCustomer?.prepaid_lesson_credits ?? 0;
  const willConsumePrepaidCredit =
    !isEditing &&
    usesPrepaidCredits &&
    prepaidCredits > 0 &&
    !selectedPendingReceipt;

  const productOptions = useMemo(
    () => Object.entries(products).filter(([key]) => key !== "general"),
    [products],
  );

  const effectivePaymentProduct = useMemo<AppConfigProductSummary | null>(() => {
    if (form.productKey && products[form.productKey]) {
      return products[form.productKey]!;
    }
    if (isLesson) {
      const lessonProd = Object.entries(products).find(
        ([k, p]) =>
          isLessonProductKey(k, products) &&
          (Boolean(p.payment_link?.trim()) ||
            Object.keys(p.payment_links_by_duration ?? {}).length > 0),
      );
      if (lessonProd) return lessonProd[1];
    }
    return null;
  }, [form.productKey, isLesson, products]);

  const durationPresets = useMemo<number[]>(() => {
    const configured = Object.keys(effectivePaymentProduct?.payment_links_by_duration ?? {})
      .map((k) => Number.parseInt(k, 10))
      .filter((n) => Number.isInteger(n) && n >= 15 && n <= 720);
    const base = isLesson ? [45, 60] : [];
    const merged = Array.from(new Set([...configured, ...base])).sort((a, b) => a - b);
    return merged.slice(0, 4);
  }, [effectivePaymentProduct, isLesson]);

  const durationPaymentLinkHint = useMemo<string | null>(() => {
    if (!effectivePaymentProduct) return null;
    const byDur = effectivePaymentProduct.payment_links_by_duration ?? {};
    if (Object.keys(byDur).length === 0) return null;
    const parsed = Number.parseInt(form.durationMinutes.trim(), 10);
    const dur = Number.isInteger(parsed) && parsed > 0 ? parsed : null;
    const resolved = resolveProductPaymentLink(effectivePaymentProduct, dur);
    if (resolved.matchedDuration !== null) {
      return `יישלח קישור תשלום ייעודי ל-${resolved.matchedDuration} דק׳`;
    }
    if (resolved.link) {
      return "יישלח קישור תשלום ברירת המחדל";
    }
    return "אין קישור תשלום מוגדר למשך זה";
  }, [effectivePaymentProduct, form.durationMinutes]);

  const requestClose = useCallback(async () => {
    if (saving || deleting || creatingCustomer || paymentBusy) return;
    if (isDirty) {
      const ok = await confirm({
        title: "שינויים שלא נשמרו",
        message: isLesson ? "יש פרטי שיעור שעדיין לא נשמרו." : "יש פרטי הופעה שעדיין לא נשמרו.",
        details: "יציאה עכשיו תבטל את השינויים.",
        confirmLabel: "צא בלי לשמור",
        cancelLabel: "חזור לטופס",
        tone: "danger",
      });
      if (!ok) return;
    }
    onClose();
  }, [confirm, creatingCustomer, deleting, isDirty, isLesson, onClose, paymentBusy, saving]);

  const handleSelectEventKind = (nextKind: EventKind) => {
    setForm((prev) => {
      if (prev.eventKind === nextKind) return prev;
      const cust =
        prev.customerId !== null ? customers.find((c) => c.id === prev.customerId) : undefined;
      const nextProd =
        nextKind === "lesson"
          ? defaultCustomerProduct(cust, products, "lesson")
          : isLessonProductKey(prev.productKey, products)
            ? ""
            : prev.productKey;
      const nextProdCfg = nextProd ? products[nextProd] : undefined;
      const nextReminders = inferDefaultPaymentReminders(cust, nextKind, nextProdCfg, nextProd);
      const nextSupportsRecurrence = nextProdCfg
        ? productSupportsRecurrence(nextProdCfg, nextProd)
        : nextKind === "lesson";
      return {
        ...prev,
        eventKind: nextKind,
        productKey: nextProd,
        durationMinutes: inferDefaultDuration(cust, nextProd, nextKind, products),
        priceIls: prev.priceIls.trim()
          ? prev.priceIls
          : inferDefaultPrice(cust, nextProd, nextKind, products),
        location: prev.location.trim() ? prev.location : defaultCustomerLocation(cust, nextKind),
        paymentTerms: nextProdCfg ? productDefaultPaymentTerms(nextProdCfg) : "same_day",
        paymentReminderBefore: nextReminders.before,
        paymentReminderAfter: nextReminders.after,
        isRecurringWeekly: nextSupportsRecurrence ? prev.isRecurringWeekly : false,
      };
    });
  };

  const handleSelectCustomer = (c: Customer | null) => {
    if (!c) {
      setForm((prev) => ({ ...prev, customerId: null }));
      return;
    }
    setForm((prev) => {
      const studentDetected = isVocalStudent(c, products);
      const nextKind: EventKind =
        !isEditing && studentDetected && !prev.productKey ? "lesson" : prev.eventKind;
      const nextProduct = prev.productKey || defaultCustomerProduct(c, products, nextKind);
      const nextProdCfg = nextProduct ? products[nextProduct] : undefined;
      const nextReminders =
        !isEditing && (nextKind === "lesson" || Boolean(nextProdCfg))
          ? inferDefaultPaymentReminders(c, nextKind, nextProdCfg, nextProduct)
          : { before: prev.paymentReminderBefore, after: prev.paymentReminderAfter };
      const nextPaymentTerms =
        !isEditing && nextProdCfg && !prev.productKey
          ? productDefaultPaymentTerms(nextProdCfg)
          : prev.paymentTerms;
      const nextSupportsRecurrence = nextProdCfg
        ? productSupportsRecurrence(nextProdCfg, nextProduct)
        : nextKind === "lesson";
      return {
        ...prev,
        customerId: c.id,
        eventKind: nextKind,
        productKey: nextProduct,
        location: prev.location.trim() ? prev.location : defaultCustomerLocation(c, nextKind),
        durationMinutes:
          !isEditing && nextKind === "lesson"
            ? inferDefaultDuration(c, nextProduct, nextKind, products)
            : prev.durationMinutes,
        priceIls: prev.priceIls.trim()
          ? prev.priceIls
          : inferDefaultPrice(c, nextProduct, nextKind, products),
        paymentTerms: nextPaymentTerms,
        paymentReminderBefore: nextReminders.before,
        paymentReminderAfter: nextReminders.after,
        isRecurringWeekly: nextSupportsRecurrence ? prev.isRecurringWeekly : false,
      };
    });
    setQuickCreateOpen(false);
  };

  const handleQuickCreateCustomer = async () => {
    const trimmedName = quickName.trim();
    if (!trimmedName || creatingCustomer) return;
    setCreatingCustomer(true);
    try {
      const lessonKey = Object.keys(products).find((k) => isLessonProductKey(k, products));
      const created = await api<Customer>("POST", "/api/customers", {
        full_name: trimmedName,
        phone: quickPhone.trim(),
        status: "active",
        products: isLesson && lessonKey ? [lessonKey] : [],
      });
      setForm((prev) => ({
        ...prev,
        customerId: created.id,
      }));
      setQuickCreateOpen(false);
      setQuickName("");
      setQuickPhone("");
      toast(
        isLesson ? `נוצר תלמיד חדש: ${created.full_name}` : `נוצר לקוח חדש: ${created.full_name}`,
        "success",
      );
      await onCustomerQuickCreated();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setCreatingCustomer(false);
    }
  };

  const validateDate = (val: string): string | null => {
    if (!val.trim()) return isLesson ? "יש לבחור תאריך לשיעור" : "יש לבחור תאריך להופעה";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(val.trim())) return "תאריך לא תקין";
    return null;
  };

  const validateTime = (val: string): string | null => {
    if (!val.trim()) return null;
    if (normalizeTime24h(val) === null) {
      return "יש להזין שעה בפורמט 24 שעות (למשל 18:00)";
    }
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
      return "סמן כפעיל ובטל מייל מעקב להצעה";
    }
    if (needsActivate) {
      return isLesson ? "סמן כתלמיד פעיל" : "סמן כלקוח פעיל";
    }
    if (hasPendingFollowup) {
      return "בטל מייל מעקב אוטומטי להצעה";
    }
    return null;
  }, [isEditing, isLesson, selectedCustomer]);

  const handleSendPaymentLink = async (perfId: number) => {
    if (onOpenPaymentLinkPreview) {
      onOpenPaymentLinkPreview(perfId);
      return;
    }
    setPaymentBusy(true);
    try {
      const preview = await api<PaymentLinkPreviewResponse>(
        "GET",
        `/api/performances/${perfId}/payment-link`,
      );
      if (!preview.url) {
        toast("אין מספר טלפון תקין לשליחת קישור בוואטסאפ", "error");
        return;
      }
      window.open(preview.url, "_blank", "noopener,noreferrer");
      await api("POST", `/api/performances/${perfId}/payment-link/sent`);
      toast("הודעת קישור התשלום נפתחה בוואטסאפ", "success");
      if (form.customerId) await onSaved(form.customerId);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setPaymentBusy(false);
    }
  };

  const handleQuickPayment = async (
    nextStatus: PaymentStatus,
    nextSource: PaymentSource = "manual",
  ) => {
    if (!performance || paymentBusy) return;
    if (nextStatus === "unpaid" && form.paymentSource === "sumit") {
      const ok = await confirm({
        title: "החזרת תשלום מ-Sumit לטרם שולם",
        message: "אירוע זה הותאם לקבלה מ-Sumit. להחזיר אותו לסטטוס 'טרם שולם'?",
        details: incomeSheetConfigured
          ? "הסטטוס יעודכן גם באקסל ההכנסות חזרה ל-'טרם'."
          : undefined,
        confirmLabel: "כן, החזר לטרם שולם",
        tone: "danger",
      });
      if (!ok) return;
    }
    setPaymentBusy(true);
    try {
      const updated = await api<
        Performance & { sheet_warning?: string; calendar_warning?: string; refunded_credit?: boolean }
      >("PUT", `/api/performances/${performance.id}/payment`, {
        payment_status: nextStatus,
        payment_source: nextSource,
      });
      setForm((prev) => ({
        ...prev,
        paymentStatus: updated.payment_status ?? nextStatus,
        paymentSource: updated.payment_source ?? nextSource,
      }));
      setPaidAt(updated.paid_at ?? null);
      setSumitDocId(updated.sumit_doc_id ?? null);
      setSumitDocNumber(updated.sumit_doc_number ?? null);
      setSnoozedUntil(updated.payment_reminder_snoozed_until ?? null);

      const baseMsg =
        nextStatus === "paid"
          ? incomeSheetConfigured && !updated.sheet_warning
            ? "סומן כשולם (עודכן גם באקסל הכנסות)"
            : "סומן כשולם"
          : nextStatus === "waived"
            ? "סומן כפטור מתשלום"
            : updated.refunded_credit
              ? "סומן כטרם שולם והוחזר שיעור 1 ליתרת הכרטיסייה"
              : "סומן כטרם שולם";
      const syncWarning = [updated.sheet_warning, updated.calendar_warning]
        .filter(Boolean)
        .join(" | ");
      if (syncWarning) {
        toast(`${baseMsg} ב-CRM, אך ${syncWarning}`, "error");
      } else {
        toast(baseMsg, "success");
      }
      await onSaved(performance.customer_id);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setPaymentBusy(false);
    }
  };

  const handleSnoozeReminder = async (
    untilIso: string | null,
    preset?: PaymentReminderSnoozePreset,
  ) => {
    if (!performance || paymentBusy) return;
    setPaymentBusy(true);
    try {
      const updated = await api<Performance>(
        "POST",
        `/api/payment-reminders/${performance.id}/snooze`,
        { until: untilIso },
      );
      setSnoozedUntil(updated.payment_reminder_snoozed_until ?? untilIso);
      toast(
        untilIso
          ? `תזכורת התשלום נדחתה ${preset ? PAYMENT_REMINDER_SNOOZE_LABELS[preset] : ""} (${fmtDayMonth(untilIso)})`.replace(
              /\s+/g,
              " ",
            )
          : "דחיית תזכורת התשלום בוטלה",
        "success",
      );
      await onSaved(performance.customer_id);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setPaymentBusy(false);
    }
  };

  const executeDeleteSinglePerformance = async () => {
    if (!performance) return;
    setDeleting(true);
    try {
      const res = await api<{
        ok: boolean;
        sheet_warning?: string;
        calendar_warning?: string;
        refunded_credit?: boolean;
      }>("DELETE", `/api/performances/${performance.id}`);
      const targetCustomerId = performance.customer_id;
      onClose();
      const baseDeleted = isLesson ? "השיעור נמחק" : "ההופעה נמחקה";
      const creditNote = res.refunded_credit ? " (הוחזר שיעור 1 ליתרת הכרטיסייה)" : "";
      const syncWarning = [res.sheet_warning, res.calendar_warning].filter(Boolean).join(" | ");
      if (syncWarning) {
        toast(`${baseDeleted}${creditNote}, אך ${syncWarning}`, "error");
      } else {
        toast(`${baseDeleted}${creditNote}`, "success");
      }
      await onSaved(targetCustomerId);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setDeleting(false);
    }
  };

  const handleCancelPerformance = async () => {
    if (!performance || saving || deleting || statusBusy) return;
    const ok = await confirm({
      title: isLesson ? "ביטול שיעור" : "ביטול הופעה",
      message: isLesson
        ? `לבטל את השיעור של ${performance.customer_name}?`
        : `לבטל את ההופעה עבור ${performance.customer_name}?`,
      details: isSeriesOccurrence
        ? "רק מופע זה יסומן כ״בוטל״, יוסר מהיומן (ומיומן Google ומאקסל ההכנסות אם טרם שולם), ויישמר בהיסטוריה. שאר השיעורים בסדרה יישארו, ואם שולם מכרטיסייה הזיכוי יוחזר ליתרה."
        : "האירוע יסומן כ״בוטל״, יוסר מהיומן (ומיומן Google ומאקסל ההכנסות אם טרם שולם), ויישמר בהיסטוריית הלקוח. אם שולם מכרטיסייה הזיכוי יוחזר ליתרה.",
      confirmLabel: isLesson ? "בטל שיעור" : "בטל הופעה",
      tone: "danger",
    });
    if (!ok) return;
    setStatusBusy(true);
    try {
      const res = await api<
        Performance & { sheet_warning?: string; calendar_warning?: string; refunded_credit?: boolean }
      >("PUT", `/api/performances/${performance.id}`, { status: "canceled" });
      const targetCustomerId = performance.customer_id;
      onClose();
      const baseMsg = isLesson ? "השיעור בוטל ונשמר בהיסטוריה" : "ההופעה בוטלה ונשמרה בהיסטוריה";
      const creditNote = res.refunded_credit ? " (הוחזר שיעור 1 ליתרת הכרטיסייה)" : "";
      const syncWarning = [res.sheet_warning, res.calendar_warning].filter(Boolean).join(" | ");
      if (syncWarning) {
        toast(`${baseMsg}${creditNote}, אך ${syncWarning}`, "error");
      } else {
        toast(`${baseMsg}${creditNote}`, "success");
      }
      await onSaved(targetCustomerId);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setStatusBusy(false);
    }
  };

  const handleRestorePerformance = async () => {
    if (!performance || saving || deleting || statusBusy) return;
    setStatusBusy(true);
    try {
      const res = await api<
        Performance & { sheet_warning?: string; calendar_warning?: string }
      >("PUT", `/api/performances/${performance.id}`, { status: "scheduled" });
      const targetCustomerId = performance.customer_id;
      onClose();
      const baseMsg = isLesson ? "השיעור שוחזר" : "ההופעה שוחזרה";
      const syncWarning = [res.sheet_warning, res.calendar_warning].filter(Boolean).join(" | ");
      if (syncWarning) {
        toast(`${baseMsg}, אך ${syncWarning}`, "error");
      } else {
        toast(baseMsg, "success");
      }
      await onSaved(targetCustomerId);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setStatusBusy(false);
    }
  };

  const handleDeleteSeriesOnwards = async () => {
    if (!performance?.series_id || deleting || saving || statusBusy) return;
    const ok = await confirm({
      title: "מחיקת שיעור זה ואילך",
      message: `למחוק את כל השיעורים של ${performance.customer_name} מתאריך ${fmtDateWithWeekday(performance.event_date)} ואילך?`,
      details:
        "שיעורים שכבר התקיימו או שולמו פרטנית יישמרו. שיעורים עתידיים שטרם שולמו יימחקו לצמיתות (ויוסרו מאקסל ההכנסות ומיומן Google), ושיעורים ששולמו מכרטיסייה יוחזרו ליתרת התלמיד/ה.",
      confirmLabel: "מחק שיעור זה ואילך",
      tone: "danger",
    });
    if (!ok) return;
    setDeleting(true);
    try {
      const res = await api<{
        series: RecurringLessonSeries;
        canceledCount: number;
        refundedCredits?: number;
        sheet_warning?: string;
        calendar_warning?: string;
      }>("POST", `/api/recurring-series/${performance.series_id}/cancel-from-date`, {
        from_date: performance.event_date,
      });
      const targetCustomerId = performance.customer_id;
      onClose();
      const creditNote =
        (res.refundedCredits ?? 0) > 0
          ? ` (הוחזרו ${res.refundedCredits} שיעורים ליתרת הכרטיסייה)`
          : "";
      const syncWarning = [res.sheet_warning, res.calendar_warning].filter(Boolean).join(" | ");
      if (syncWarning) {
        toast(`השיעורים נמחקו משיעור זה ואילך${creditNote}, אך ${syncWarning}`, "error");
      } else {
        toast(`השיעורים נמחקו משיעור זה ואילך${creditNote}`, "success");
      }
      await onSaved(targetCustomerId);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setDeleting(false);
    }
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (saving || deleting || statusBusy) return;

    if (form.customerId === null) {
      setActiveTab("details");
      toast(isLesson ? "יש לבחור תלמיד לשיעור" : "יש לבחור לקוח להופעה", "error");
      queueMicrotask(() => customerSearchRef.current?.focus());
      return;
    }

    const dErr = validateDate(form.eventDate);
    const tErr = validateTime(form.eventTime);
    const pErr = validatePrice(form.priceIls);
    setDateError(dErr);
    setTimeError(tErr);
    setPriceError(pErr);
    if (dErr) {
      setActiveTab("details");
      queueMicrotask(() => dateRef.current?.focus());
      return;
    }
    if (tErr) {
      setActiveTab("details");
      queueMicrotask(() => timeRef.current?.focus());
      return;
    }
    if (pErr) {
      setActiveTab("details");
      return;
    }

    const normalizedTime = normalizeTime24h(form.eventTime);
    const eventTimeValue = normalizedTime ? normalizedTime : null;

    if (
      !isEditing &&
      supportsRecurrence &&
      form.isRecurringWeekly &&
      form.seriesEndDate.trim() &&
      form.seriesEndDate.trim() < form.eventDate.trim()
    ) {
      toast("תאריך הסיום של הסדרה חייב להיות אחרי תאריך ההתחלה", "error");
      return;
    }

    const fallbackDur = isLesson ? 45 : 60;
    const parsedDuration = Number.parseInt(form.durationMinutes.trim() || String(fallbackDur), 10);
    const durationMinutes =
      Number.isInteger(parsedDuration) && parsedDuration >= 15 && parsedDuration <= 720
        ? parsedDuration
        : fallbackDur;
    const priceTrimmed = form.priceIls.trim();
    const priceValue = priceTrimmed ? Number(priceTrimmed) : null;

    setSaving(true);
    try {
      const targetCustomerId = form.customerId;
      let createdPerfId: number | null = null;
      let createdPerfPaidByBundle = false;
      let sheetWarning: string | undefined;

      if (isEditing && performance) {
        if (performance.series_id && form.seriesEditScope === "onwards") {
          const [y, m, d] = form.eventDate.trim().split("-").map(Number);
          const weekday = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
          const res = await api<{
            series: RecurringLessonSeries;
            updatedCount: number;
            sheet_warning?: string;
            calendar_warning?: string;
          }>("PUT", `/api/recurring-series/${performance.series_id}/from-date`, {
            from_date: performance.event_date,
            target_date: form.eventDate.trim(),
            product_key: form.productKey || null,
            weekday,
            event_time: eventTimeValue,
            duration_minutes: durationMinutes,
            location: form.location.trim(),
            price_ils: priceValue,
            end_date: form.seriesEndDate.trim() || undefined,
            notes: form.notes.trim(),
            payment_terms: form.paymentTerms,
            payment_reminders_enabled: form.paymentReminderBefore || form.paymentReminderAfter,
            payment_reminder_before_enabled: form.paymentReminderBefore,
            payment_reminder_after_enabled: form.paymentReminderAfter,
          });
          sheetWarning = [res.sheet_warning, res.calendar_warning].filter(Boolean).join(" | ") || undefined;
          if (sheetWarning) {
            toast(`הסדרה עודכנה ב-CRM, אך ${sheetWarning}`, "error");
          } else {
            toast("הסדרה עודכנה משיעור זה ואילך", "success");
          }
        } else {
          const res = await api<
            Performance & { sheet_warning?: string; calendar_warning?: string; refunded_credit?: boolean }
          >("PUT", `/api/performances/${performance.id}`, {
            customer_id: form.customerId,
            event_kind: form.eventKind,
            event_date: form.eventDate.trim(),
            event_time: eventTimeValue,
            duration_minutes: durationMinutes,
            product_key: form.productKey || null,
            location: form.location.trim(),
            price_ils: priceValue,
            notes: form.notes.trim(),
            payment_terms: form.paymentTerms,
            payment_reminders_enabled: form.paymentReminderBefore || form.paymentReminderAfter,
            payment_reminder_before_enabled: form.paymentReminderBefore,
            payment_reminder_after_enabled: form.paymentReminderAfter,
          });
          sheetWarning = [res.sheet_warning, res.calendar_warning].filter(Boolean).join(" | ") || undefined;
          const baseSaved = isLesson ? "פרטי השיעור נשמרו" : "פרטי ההופעה נשמרו";
          const creditNote = res.refunded_credit ? " (הוחזר שיעור 1 ליתרת הכרטיסייה)" : "";
          if (sheetWarning) {
            toast(`${baseSaved}${creditNote}, אך ${sheetWarning}`, "error");
          } else {
            toast(`${baseSaved}${creditNote}`, "success");
          }
        }
      } else if (supportsRecurrence && form.isRecurringWeekly) {
        const res = await api<{
          series: RecurringLessonSeries;
          performances: Performance[];
          customer: Customer;
          settled_receipt?: SumitReceiptRecord;
          sheet_warning?: string;
          calendar_warning?: string;
        }>("POST", "/api/recurring-series", {
          customer_id: form.customerId,
          product_key: form.productKey || null,
          start_date: form.eventDate.trim(),
          end_date: form.seriesEndDate.trim() || null,
          event_time: eventTimeValue,
          duration_minutes: durationMinutes,
          location: form.location.trim(),
          price_ils: priceValue,
          notes: form.notes.trim(),
          payment_terms: form.paymentTerms,
          payment_reminders_enabled: form.paymentReminderBefore || form.paymentReminderAfter,
          payment_reminder_before_enabled: form.paymentReminderBefore,
          payment_reminder_after_enabled: form.paymentReminderAfter,
          activate_customer: Boolean(smartOptInLabel && form.activateCustomer),
          ...(matchingPendingReceipts.length > 0
            ? { settle_sumit_doc_id: effectiveReceiptDocId }
            : {}),
        });
        const settled = res.settled_receipt;
        const firstUnpaid = res.performances.find(
          (p) => (p.payment_status ?? "unpaid") === "unpaid",
        );
        createdPerfId = settled ? null : firstUnpaid?.id ?? null;
        createdPerfPaidByBundle =
          !settled &&
          res.performances.length > 0 &&
          res.performances[0]?.payment_source === "bundle";
        sheetWarning = [res.sheet_warning, res.calendar_warning].filter(Boolean).join(" | ") || undefined;
        const receiptNum = settled ? settled.doc_number ?? settled.doc_id : null;
        const msg = settled
          ? `נקבעה סדרת שיעורים שבועית (${res.performances.length} מפגשים) והשיעור הראשון שולם מקבלה #${receiptNum}`
          : `נקבעה סדרת שיעורים שבועית (${res.performances.length} מפגשים קרובים)`;
        if (sheetWarning) {
          toast(`${msg}, אך ${sheetWarning}`, "error");
        } else {
          toast(msg, "success");
        }
      } else {
        const res = await api<{
          performance: Performance;
          customer: Customer;
          settled_receipt?: SumitReceiptRecord;
          sheet_warning?: string;
          calendar_warning?: string;
        }>("POST", "/api/performances", {
          customer_id: form.customerId,
          event_kind: form.eventKind,
          event_date: form.eventDate.trim(),
          event_time: eventTimeValue,
          duration_minutes: durationMinutes,
          product_key: form.productKey || null,
          location: form.location.trim(),
          price_ils: priceValue,
          notes: form.notes.trim(),
          payment_terms: form.paymentTerms,
          payment_reminders_enabled: form.paymentReminderBefore || form.paymentReminderAfter,
          payment_reminder_before_enabled: form.paymentReminderBefore,
          payment_reminder_after_enabled: form.paymentReminderAfter,
          activate_customer: Boolean(smartOptInLabel && form.activateCustomer),
          ...(isLesson && matchingPendingReceipts.length > 0
            ? { settle_sumit_doc_id: effectiveReceiptDocId }
            : {}),
        });
        const settled = res.settled_receipt;
        createdPerfPaidByBundle =
          !settled &&
          res.performance.payment_status === "paid" &&
          res.performance.payment_source === "bundle";
        createdPerfId =
          !settled && (res.performance.payment_status ?? "unpaid") === "unpaid"
            ? res.performance.id
            : null;
        sheetWarning = [res.sheet_warning, res.calendar_warning].filter(Boolean).join(" | ") || undefined;
        const msg = settled
          ? `השיעור נקבע ושולם מקבלה #${settled.doc_number ?? settled.doc_id} (${fmtCurrencyIls(Math.abs(settled.total_agorot) / 100)} · Sumit)`
          : createdPerfPaidByBundle
            ? "השיעור נקבע ושולם אוטומטית מיתרת הכרטיסייה"
            : isLesson
              ? "השיעור נקבע בהצלחה"
              : "ההופעה נקבעה בהצלחה";
        if (sheetWarning) {
          toast(`${msg}, אך ${sheetWarning}`, "error");
        } else {
          toast(msg, "success");
        }
      }

      onClose();
      await onSaved(targetCustomerId);

      // Offer immediate 1-tap WhatsApp payment link preview right after scheduling an unpaid vocal lesson
      // unless before-lesson payment notifications were disabled or payment terms are deferred.
      if (!sheetWarning) {
        if (
          createdPerfId &&
          !createdPerfPaidByBundle &&
          isLesson &&
          form.paymentTerms === "same_day" &&
          form.paymentReminderBefore &&
          selectedCustomer &&
          resolveCustomerContact(selectedCustomer).phone
        ) {
          toast("לשלוח קישור תשלום בוואטסאפ?", "default", {
            label: "שלח קישור תשלום",
            onClick: () => void handleSendPaymentLink(createdPerfId!),
          });
        }
      }
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!performance || deleting || saving || statusBusy) return;
    const ok = await confirm({
      title: isLesson ? "מחיקת שיעור" : "מחיקת הופעה",
      message: isLesson
        ? `למחוק את השיעור של ${performance.customer_name}?`
        : `למחוק את ההופעה עבור ${performance.customer_name}?`,
      details: isSeriesOccurrence
        ? "רק מופע זה יימחק (שאר השיעורים בסדרה יישארו)."
        : "אירוע זה יוסר לצמיתות מהלוח ומציר הזמן.",
      confirmLabel: isLesson ? "מחק שיעור" : "מחק הופעה",
      tone: "danger",
    });
    if (!ok) return;
    await executeDeleteSinglePerformance();
  };

  const selectedProductTitle =
    form.productKey && form.productKey !== "general" ? selectedProduct?.title?.trim() : "";
  const dialogHeading = selectedProductTitle
    ? isEditing
      ? `עריכת ${selectedProductTitle}`
      : `קביעת ${selectedProductTitle}`
    : isEditing
      ? isLesson
        ? "עריכת שיעור פיתוח קול"
        : "עריכת הופעה"
      : isLesson
        ? "קביעת שיעור פיתוח קול"
        : "קביעת הופעה חדשה";

  const paymentMeta = PAYMENT_STATUS_META[form.paymentStatus];
  const previewStatus: PerformanceStatus = (() => {
    if (!performance) return "scheduled";
    if (performance.status === "canceled") return "canceled";
    const trimmedDate = form.eventDate.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmedDate)) {
      const fallbackDur = isLesson ? 45 : 60;
      const parsedDur = Number.parseInt(form.durationMinutes.trim() || String(fallbackDur), 10);
      const dur =
        Number.isInteger(parsedDur) && parsedDur >= 15 && parsedDur <= 720
          ? parsedDur
          : fallbackDur;
      const normalizedT = normalizeTime24h(form.eventTime);
      return computeAutoPerformanceStatus({
        event_date: trimmedDate,
        event_time: normalizedT || null,
        duration_minutes: dur,
        event_kind: form.eventKind,
      });
    }
    return getEffectivePerformanceStatus(performance);
  })();
  const previewStatusMeta = PERFORMANCE_STATUS_META[previewStatus];
  const showDetailsTab = !isEditing || activeTab === "details";
  const showPaymentTab = isEditing && activeTab === "payment";
  const reminderSubjectLabel = isLesson ? "השיעור" : "האירוע";
  const isDeferredTerms = isDeferredPaymentTerms(form.paymentTerms);
  const paymentDueDatePreview =
    /^\d{4}-\d{2}-\d{2}$/.test(form.eventDate.trim())
      ? computePaymentDueDate(form.eventDate.trim(), form.paymentTerms)
      : null;

  const paymentReminderControls = (
    <fieldset className="reminder-phase-group">
      <legend className="reminder-phase-legend">תזכורות תשלום (אם טרם שולם)</legend>
      <div className="reminder-phase-checks">
        <label className="perf-optin-check">
          <input
            type="checkbox"
            name="payment_reminder_before_enabled"
            checked={isDeferredTerms ? false : form.paymentReminderBefore}
            disabled={isDeferredTerms}
            onChange={(e) =>
              setForm((prev) => ({
                ...prev,
                paymentReminderBefore: e.target.checked,
              }))
            }
          />
          <span>
            תזכורת יום לפני {reminderSubjectLabel}
            {isDeferredTerms ? " (לא פעיל בתנאי תשלום דחויים)" : ""}
          </span>
        </label>
        <label className="perf-optin-check">
          <input
            type="checkbox"
            name="payment_reminder_after_enabled"
            checked={form.paymentReminderAfter}
            onChange={(e) =>
              setForm((prev) => ({
                ...prev,
                paymentReminderAfter: e.target.checked,
              }))
            }
          />
          <span>
            {isDeferredTerms
              ? "תזכורת לאחר חלוף מועד התשלום"
              : `תזכורת יום אחרי ${reminderSubjectLabel}`}
          </span>
        </label>
      </div>
      {isDeferredTerms && paymentDueDatePreview && (
        <span className="field-hint tabular-nums">
          מועד תשלום לפי &quot;{PAYMENT_TERMS_LABELS[form.paymentTerms]}&quot;:{" "}
          {fmtDateFull(paymentDueDatePreview)} — תזכורת והתראה ב״היום״ יופיעו רק אם יום התשלום חלף.
        </span>
      )}
      {selectedPendingReceipt && !isEditing && (
        <span className="field-hint tabular-nums">
          {form.isRecurringWeekly
            ? `השיעור הראשון בסדרה ישולם אוטומטית מקבלה #${selectedPendingReceipt.doc_number ?? selectedPendingReceipt.doc_id} — תזכורות תשלום יחולו רק על השיעורים הבאים.`
            : `השיעור ישולם אוטומטית מקבלה #${selectedPendingReceipt.doc_number ?? selectedPendingReceipt.doc_id} — לא יישלחו תזכורות תשלום עבורו.`}
        </span>
      )}
      {willConsumePrepaidCredit && (
        <span className="field-hint tabular-nums">
          {form.isRecurringWeekly
            ? `${prepaidCredits === 1 ? "השיעור הראשון" : `${prepaidCredits} השיעורים הראשונים`} בסדרה ישולמו אוטומטית מהכרטיסייה — תזכורות תשלום יחולו רק על השיעורים הבאים.`
            : "השיעור ישולם אוטומטית מיתרת הכרטיסייה — לא יישלחו תזכורות תשלום עבורו."}
        </span>
      )}
      {selectedCustomer?.trusted_student && isLesson && !form.paymentReminderBefore && (
        <span className="field-hint">
          תזכורת &quot;לפני השיעור&quot; כבויה כברירת מחדל (תלמיד/ה מהימן/ת) — ניתן להפעיל ידנית
          לשיעור זה.
        </span>
      )}
    </fieldset>
  );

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
            <span>{dialogHeading}</span>
          </h2>
          <button
            type="button"
            className="icon-close"
            aria-label="סגור חלון"
            onClick={() => void requestClose()}
          >
            <Icon name="x" size={18} />
          </button>
        </div>

        {isEditing && (
          <div className="perf-dlg-tabs-bar">
            <div className="seg-tabs" role="tablist" aria-label="אזורי עריכת אירוע">
              <button
                type="button"
                role="tab"
                id="perfTabDetails"
                aria-selected={activeTab === "details"}
                className={activeTab === "details" ? "seg-tab active" : "seg-tab"}
                onClick={() => setActiveTab("details")}
              >
                פרטי המפגש
              </button>
              <button
                type="button"
                role="tab"
                id="perfTabPayment"
                aria-selected={activeTab === "payment"}
                className={activeTab === "payment" ? "seg-tab active" : "seg-tab"}
                onClick={() => setActiveTab("payment")}
              >
                <span>תשלום ותזכורות</span>
                <span className={`perf-tab-pay-pill ${paymentMeta.toneClass}`}>
                  {paymentMeta.label}
                </span>
              </button>
            </div>
          </div>
        )}

        <div className="dlg-scroll">
          <div className="form-sections">
            {showDetailsTab && (
              <>
                {/* Event Type Switcher: Performance vs Vocal Lesson */}
                {!isSeriesOccurrence && (
                  <div className="event-kind-switcher" role="radiogroup" aria-label="סוג אירוע">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={!isLesson}
                      className={!isLesson ? "event-kind-btn active" : "event-kind-btn"}
                      onClick={() => handleSelectEventKind("performance")}
                    >
                      הופעה / סדנה
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={isLesson}
                      className={isLesson ? "event-kind-btn active" : "event-kind-btn"}
                      onClick={() => handleSelectEventKind("lesson")}
                    >
                      שיעור פיתוח קול
                    </button>
                  </div>
                )}

                {/* Series edit scope banner when editing a weekly repeating lesson */}
                {isEditing && isSeriesOccurrence && (
                  <fieldset className="form-section series-scope-box">
                    <legend>שיעור קבוע שבועי – היקף העריכה והמחיקה</legend>
                    <div
                      className="series-scope-radios"
                      role="radiogroup"
                      aria-label="היקף עריכת ומחיקת שיעור קבוע"
                    >
                      <label className="radio-pill">
                        <input
                          type="radio"
                          name="series_edit_scope"
                          checked={form.seriesEditScope === "single"}
                          onChange={() =>
                            setForm((prev) => ({ ...prev, seriesEditScope: "single" }))
                          }
                        />
                        <span>שיעור זה בלבד</span>
                      </label>
                      <label className="radio-pill">
                        <input
                          type="radio"
                          name="series_edit_scope"
                          checked={form.seriesEditScope === "onwards"}
                          onChange={() =>
                            setForm((prev) => ({ ...prev, seriesEditScope: "onwards" }))
                          }
                        />
                        <span>שיעור זה ואילך (כל השיעורים העתידיים בסדרה)</span>
                      </label>
                    </div>
                  </fieldset>
                )}

                {/* Linked Customer/Student Picker + Inline Quick Create */}
                <fieldset className="form-section">
                  <legend>{isLesson ? "תלמיד/ה *" : "לקוח *"}</legend>

                  <CustomerCombobox
                    id={comboboxInputId}
                    inputRef={customerSearchRef}
                    customers={customers}
                    products={products}
                    value={form.customerId}
                    prioritizeStudents={isLesson}
                    disabled={isEditingSeriesOnwards}
                    replaceLabel={isLesson ? "החלף תלמיד" : "החלף לקוח"}
                    placeholder={
                      isLesson
                        ? "חפשי שם תלמיד/ה, משלם או טלפון…"
                        : "חפשי שם לקוח, ארגון, טלפון או יישוב…"
                    }
                    onChange={handleSelectCustomer}
                    selectedActions={
                      isEditing && selectedCustomer && onOpenCustomerDrawer ? (
                        <button
                          type="button"
                          className="ghost btn-sm"
                          onClick={() => {
                            onClose();
                            onOpenCustomerDrawer(selectedCustomer.id);
                          }}
                        >
                          פתח כרטיס
                        </button>
                      ) : undefined
                    }
                    trailingSlot={
                      <button
                        type="button"
                        id="quickNewCustomerToggleBtn"
                        className="ghost"
                        aria-expanded={quickCreateOpen}
                        onClick={() => {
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
                        <span>{isLesson ? "תלמיד חדש מהיר" : "לקוח חדש מהיר"}</span>
                      </button>
                    }
                  />

                  {selectedCustomer && prepaidCredits > 0 && (
                    willConsumePrepaidCredit ? (
                      <div className="perf-credits-hint is-consuming tabular-nums" role="status">
                        <div className="perf-credits-hint-head">
                          <Icon name="check-circle" size={15} />
                          <span>
                            כרטיסייה פעילה ·{" "}
                            {prepaidCredits === 1
                              ? "נותר שיעור 1"
                              : `נותרו ${prepaidCredits} שיעורים`}
                          </span>
                        </div>
                        <span className="perf-credits-hint-body">
                          {form.isRecurringWeekly
                            ? prepaidCredits === 1
                              ? "השיעור הראשון בסדרה ינוצל אוטומטית מהכרטיסייה ויסומן כשולם (תזכורות תשלום יחולו רק מהשיעור הבא)."
                              : `${prepaidCredits} השיעורים הראשונים בסדרה ינוצלו אוטומטית מהכרטיסייה ויסומנו כשולמו (תזכורות תשלום יחולו רק על השיעורים שאחריהם).`
                            : prepaidCredits === 1
                              ? "שיעור זה ינוצל אוטומטית מהכרטיסייה (הכרטיסייה תסתיים) — יסומן כשולם ולא יישלחו תזכורות תשלום."
                              : prepaidCredits === 2
                                ? "שיעור זה ינוצל אוטומטית מהכרטיסייה (יישאר שיעור 1 ביתרה) — יסומן כשולם ולא יישלחו תזכורות תשלום."
                                : `שיעור זה ינוצל אוטומטית מהכרטיסייה (יישארו ${prepaidCredits - 1} שיעורים ביתרה) — יסומן כשולם ולא יישלחו תזכורות תשלום.`}
                        </span>
                      </div>
                    ) : (
                      <div
                        className={`perf-credits-hint tabular-nums${!isEditing && isLesson ? " is-inactive" : ""}`}
                      >
                        <Icon name="check-circle" size={14} />
                        <span>
                          לתלמיד/ה יתרת כרטיסייה פעילה:{" "}
                          {prepaidCredits === 1 ? "שיעור 1" : `${prepaidCredits} שיעורים`}
                          {!isEditing && isLesson && selectedPendingReceipt
                            ? " (לא תנוצל כי נבחרה קבלה לשיוך)"
                            : ""}
                        </span>
                      </div>
                    )
                  )}

                  {selectedCustomer && isLesson && selectedCustomer.trusted_student && (
                    <div className="perf-trusted-hint">
                      <Icon name="check-circle" size={14} />
                      <span>
                        תלמיד/ה מהימן/ת — תזכורת לפני שיעור כבויה כברירת מחדל (תזכורת אחרי שיעור נשארת פעילה)
                      </span>
                    </div>
                  )}

                  {selectedCustomer && matchingPendingReceipts.length > 0 && (
                    <fieldset
                      className={`perf-pending-receipt-box${selectedPendingReceipt ? " is-active" : ""}`}
                    >
                      <legend className="perf-pending-receipt-legend">
                        <Icon name="receipt" size={14} />
                        <span>
                          {matchingPendingReceipts.length === 1
                            ? "קבלה ממתינה מ-Sumit לתלמיד/ה"
                            : `${matchingPendingReceipts.length} קבלות ממתינות מ-Sumit`}
                        </span>
                      </legend>

                      {matchingPendingReceipts.length === 1 ? (
                        (() => {
                          const r = matchingPendingReceipts[0]!;
                          const assessment = assessPendingReceiptForLesson(r, {
                            lessonPriceIls: parsedLessonPrice,
                            customerDefaultPriceIls: selectedCustomer.lesson_default_price_ils,
                          });
                          const receiptLabel = formatReceiptNumberLabel(r);
                          const itemsText = r.items
                            .map((i) => i.name.trim())
                            .filter(Boolean)
                            .join(", ");
                          const showPayerName =
                            Boolean(r.customer_name.trim()) &&
                            r.customer_name.trim() !== selectedCustomer.full_name.trim();
                          const metaParts = [
                            showPayerName ? `משלם: ${r.customer_name.trim()}` : "",
                            itemsText || r.description.trim(),
                          ].filter(Boolean);
                          const isChecked = effectiveReceiptDocId === r.doc_id;
                          return (
                            <>
                              <label className="perf-pending-receipt-option">
                                <input
                                  type="checkbox"
                                  name="settle_sumit_doc_id"
                                  checked={isChecked}
                                  onChange={(e) => {
                                    setReceiptChoiceTouched(true);
                                    setSelectedReceiptDocId(e.target.checked ? r.doc_id : null);
                                  }}
                                />
                                <span className="perf-pending-receipt-option-body">
                                  <span className="perf-pending-receipt-main tabular-nums">
                                    סגור ושייך קבלה {receiptLabel} ({fmtCurrencyIls(assessment.amountIls)} ·{" "}
                                    {fmtDateFull(r.doc_date)}){" "}
                                    {form.isRecurringWeekly ? "לשיעור הראשון בסדרה" : "לשיעור זה"}
                                  </span>
                                  {metaParts.length > 0 && (
                                    <span className="perf-pending-receipt-meta">
                                      {metaParts.join(" · ")}
                                    </span>
                                  )}
                                </span>
                              </label>
                              {assessment.isLikelyBundle && (
                                <div className="perf-pending-receipt-warn">
                                  <div className="perf-pending-receipt-warn-row">
                                    <Icon name="alert-triangle" size={14} />
                                    <span>
                                      ייתכן שזו כרטיסייה או תשלום למספר שיעורים — לא סומנה אוטומטית כדי לא
                                      לנצל אותה לשיעור אחד בלבד.
                                    </span>
                                  </div>
                                  {onOpenSumitReceipts && (
                                    <button
                                      type="button"
                                      className="ghost compact-btn"
                                      onClick={() => onOpenSumitReceipts()}
                                    >
                                      פתח קבלות לאישור
                                    </button>
                                  )}
                                </div>
                              )}
                              {!assessment.isLikelyBundle &&
                                assessment.priceMismatch &&
                                parsedLessonPrice !== null && (
                                  <div className="perf-pending-receipt-warn tabular-nums">
                                    <div className="perf-pending-receipt-warn-row">
                                      <Icon name="alert-triangle" size={14} />
                                      <span>
                                        שים לב: סכום הקבלה ({fmtCurrencyIls(assessment.amountIls)}) שונה
                                        ממחיר השיעור המוזן ({fmtCurrencyIls(parsedLessonPrice)}).
                                      </span>
                                    </div>
                                  </div>
                                )}
                            </>
                          );
                        })()
                      ) : (
                        <div className="perf-pending-receipt-radios">
                          {matchingPendingReceipts.map((r) => {
                            const assessment = assessPendingReceiptForLesson(r, {
                              lessonPriceIls: parsedLessonPrice,
                              customerDefaultPriceIls: selectedCustomer.lesson_default_price_ils,
                            });
                            const receiptLabel = formatReceiptNumberLabel(r);
                            const itemsText = r.items
                              .map((i) => i.name.trim())
                              .filter(Boolean)
                              .join(", ");
                            const showPayerName =
                              Boolean(r.customer_name.trim()) &&
                              r.customer_name.trim() !== selectedCustomer.full_name.trim();
                            const metaParts = [
                              showPayerName ? `משלם: ${r.customer_name.trim()}` : "",
                              itemsText || r.description.trim(),
                            ].filter(Boolean);
                            return (
                              <label key={r.doc_id} className="perf-pending-receipt-option">
                                <input
                                  type="radio"
                                  name="settle_sumit_doc_id"
                                  value={String(r.doc_id)}
                                  checked={effectiveReceiptDocId === r.doc_id}
                                  onChange={() => {
                                    setReceiptChoiceTouched(true);
                                    setSelectedReceiptDocId(r.doc_id);
                                  }}
                                />
                                <span className="perf-pending-receipt-option-body">
                                  <span className="perf-pending-receipt-main tabular-nums">
                                    קבלה {receiptLabel} · {fmtCurrencyIls(assessment.amountIls)} ·{" "}
                                    {fmtDateFull(r.doc_date)}
                                    {assessment.isLikelyBundle && (
                                      <span className="perf-receipt-inline-badge">ייתכן כרטיסייה</span>
                                    )}
                                    {!assessment.isLikelyBundle &&
                                      assessment.priceMismatch &&
                                      parsedLessonPrice !== null && (
                                        <span className="perf-receipt-inline-badge">סכום שונה</span>
                                      )}
                                  </span>
                                  {metaParts.length > 0 && (
                                    <span className="perf-pending-receipt-meta">
                                      {metaParts.join(" · ")}
                                    </span>
                                  )}
                                </span>
                              </label>
                            );
                          })}
                          <label className="perf-pending-receipt-option perf-pending-receipt-skip">
                            <input
                              type="radio"
                              name="settle_sumit_doc_id"
                              value=""
                              checked={effectiveReceiptDocId === null}
                              onChange={() => {
                                setReceiptChoiceTouched(true);
                                setSelectedReceiptDocId(null);
                              }}
                            />
                            <span className="perf-pending-receipt-option-body">
                              <span className="perf-pending-receipt-main">
                                אל תשייך קבלה כעת (השאר ממתינות)
                              </span>
                            </span>
                          </label>
                          {onOpenSumitReceipts &&
                            matchingPendingReceipts.some(
                              (r) =>
                                assessPendingReceiptForLesson(r, {
                                  lessonPriceIls: parsedLessonPrice,
                                  customerDefaultPriceIls: selectedCustomer.lesson_default_price_ils,
                                }).isLikelyBundle,
                            ) && (
                              <div className="perf-pending-receipt-warn">
                                <div className="perf-pending-receipt-warn-row">
                                  <Icon name="alert-triangle" size={14} />
                                  <span>לאישור כרטיסייה או התאמה למספר שיעורים ניתן לפתוח את מסך הקבלות.</span>
                                </div>
                                <button
                                  type="button"
                                  className="ghost compact-btn"
                                  onClick={() => onOpenSumitReceipts()}
                                >
                                  פתח קבלות לאישור
                                </button>
                              </div>
                            )}
                        </div>
                      )}

                      <div className="perf-pending-receipt-status" role="status">
                        {selectedPendingReceipt ? (
                          <>
                            <Icon name="check-circle" size={14} />
                            <span className="tabular-nums">
                              {form.isRecurringWeekly
                                ? `השיעור הראשון יסומן כשולם (Sumit) וקבלה #${selectedPendingReceipt.doc_number ?? selectedPendingReceipt.doc_id} תיסגר.`
                                : `השיעור יסומן כשולם (Sumit), קבלה #${selectedPendingReceipt.doc_number ?? selectedPendingReceipt.doc_id} תיסגר ולא יישלחו תזכורות תשלום.`}
                              {(selectedCustomer.prepaid_lesson_credits ?? 0) > 0
                                ? " יתרת הכרטיסייה לא תנוצל."
                                : ""}
                            </span>
                          </>
                        ) : (
                          <span>
                            {matchingPendingReceipts.length === 1
                              ? "הקבלה תישאר ממתינה לאישור — השיעור ייקבע ללא שיוך קבלה."
                              : "הקבלות יישארו ממתינות לאישור — השיעור ייקבע ללא שיוך קבלה."}
                          </span>
                        )}
                      </div>
                    </fieldset>
                  )}

                  {quickCreateOpen && !selectedCustomer && (
                    <div className="quick-customer-panel" role="group" aria-label="יצירת איש קשר מהיר">
                      <div className="quick-customer-grid">
                        <label htmlFor={quickNameId}>
                          <span>{isLesson ? "שם התלמיד/ה *" : "שם איש קשר *"}</span>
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
                          {creatingCustomer
                            ? "יוצר…"
                            : isLesson
                              ? "צור ובחר תלמיד"
                              : "צור ובחר לקוח"}
                        </button>
                      </div>
                    </div>
                  )}
                </fieldset>

                {/* Core Schedule, Location & Price */}
                <fieldset className="form-section">
                  <legend>מועד, מיקום ומחיר</legend>
                  <div className="grid">
                    <div className="field-group">
                      <label htmlFor={dateInputId}>
                        {isLesson ? "תאריך השיעור *" : "תאריך ההופעה *"}
                      </label>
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

                    <div className="field-group">
                      <label htmlFor={timeInputId}>שעה {isLesson ? "" : "(אופציונלי)"}</label>
                      <input
                        ref={timeRef}
                        id={timeInputId}
                        name="event_time"
                        type="text"
                        dir="ltr"
                        inputMode="numeric"
                        autoComplete="off"
                        maxLength={5}
                        placeholder="18:00"
                        aria-invalid={timeError ? "true" : undefined}
                        aria-describedby={timeError ? timeErrorId : undefined}
                        value={form.eventTime}
                        onBlur={(e) => {
                          const normalized = normalizeTime24h(e.target.value);
                          if (normalized !== null) {
                            setForm((prev) =>
                              prev.eventTime === normalized
                                ? prev
                                : { ...prev, eventTime: normalized },
                            );
                            setTimeError(null);
                          } else {
                            setTimeError(validateTime(e.target.value));
                          }
                        }}
                        onChange={(e) => {
                          const nextVal = e.target.value;
                          setForm((prev) => ({ ...prev, eventTime: nextVal }));
                          if (timeError) setTimeError(validateTime(nextVal));
                        }}
                      />
                      {timeError && (
                        <span id={timeErrorId} className="field-error" role="alert">
                          {timeError}
                        </span>
                      )}
                    </div>

                    <div className="field-group">
                      <label htmlFor={durationId}>
                        <span>{isLesson ? "משך השיעור (דקות)" : "משך ההופעה (דקות)"}</span>
                        <input
                          id={durationId}
                          name="duration_minutes"
                          type="number"
                          min={15}
                          max={720}
                          dir="ltr"
                          inputMode="numeric"
                          value={form.durationMinutes}
                          onChange={(e) =>
                            setForm((prev) => ({ ...prev, durationMinutes: e.target.value }))
                          }
                        />
                      </label>
                      {durationPresets.length > 0 && (
                        <div className="date-presets" role="group" aria-label="בחירה מהירה של משך">
                          {durationPresets.map((mins) => {
                            const active = form.durationMinutes.trim() === String(mins);
                            return (
                              <button
                                key={mins}
                                type="button"
                                className={`chip-btn${active ? " on" : ""}`}
                                aria-pressed={active}
                                onClick={() =>
                                  setForm((prev) => ({ ...prev, durationMinutes: String(mins) }))
                                }
                              >
                                {mins} דק׳
                              </button>
                            );
                          })}
                        </div>
                      )}
                      {durationPaymentLinkHint && (
                        <span className="field-hint">{durationPaymentLinkHint}</span>
                      )}
                    </div>

                    <div className="field-group">
                      <label htmlFor={priceInputId}>מחיר (₪)</label>
                      <input
                        id={priceInputId}
                        name="price_ils"
                        type="text"
                        dir="ltr"
                        inputMode="decimal"
                        placeholder={isLesson ? "למשל 180" : "למשל 4500"}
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

                    <div className="field-group">
                      <label htmlFor={paymentTermsId}>תנאי תשלום</label>
                      <select
                        id={paymentTermsId}
                        name="payment_terms"
                        aria-describedby={paymentTermsHintId}
                        value={form.paymentTerms}
                        onChange={(e) => {
                          const nextTerms = normalizePaymentTerms(e.target.value);
                          setForm((prev) => ({
                            ...prev,
                            paymentTerms: nextTerms,
                            paymentReminderBefore:
                              !isEditing && nextTerms !== "same_day"
                                ? false
                                : prev.paymentReminderBefore,
                          }));
                        }}
                      >
                        {PAYMENT_TERMS.map((term) => (
                          <option key={term} value={term}>
                            {PAYMENT_TERMS_LABELS[term]}
                          </option>
                        ))}
                      </select>
                      <span id={paymentTermsHintId} className="field-hint tabular-nums">
                        {isDeferredTerms && paymentDueDatePreview
                          ? `מועד תשלום: ${fmtDateFull(paymentDueDatePreview)} (התראה ב״היום״ רק אם חלף)`
                          : "התראה ב״היום״ לאחר סיום המפגש אם טרם שולם"}
                      </span>
                    </div>

                    <label htmlFor={locationInputId} className="wide">
                      <span>{isLesson ? "מיקום / קישור זום" : "מיקום / אולם"}</span>
                      <input
                        id={locationInputId}
                        name="location"
                        type="text"
                        placeholder={
                          isLesson
                            ? "סטודיו, בית התלמיד/ה או קישור זום…"
                            : "מתנ״ס, אולם אירועים, כתובת או עיר…"
                        }
                        value={form.location}
                        onChange={(e) =>
                          setForm((prev) => ({ ...prev, location: e.target.value }))
                        }
                      />
                    </label>

                    <label htmlFor={productSelectId}>
                      <span>{isLesson ? "סוג שיעור (וקישור תשלום)" : "מופע / סדנה"}</span>
                      <select
                        id={productSelectId}
                        name="product_key"
                        value={form.productKey}
                        onChange={(e) => {
                          const nextKey = e.target.value;
                          const prod = nextKey ? products[nextKey] : undefined;
                          const nextKind: EventKind =
                            prod?.kind === "lesson"
                              ? "lesson"
                              : prod
                                ? "performance"
                                : form.eventKind;
                          setForm((prev) => {
                            const nextReminders = !isEditing && prod
                              ? inferDefaultPaymentReminders(
                                  selectedCustomer ?? undefined,
                                  nextKind,
                                  prod,
                                  nextKey,
                                )
                              : !isEditing && nextKind !== prev.eventKind
                                ? inferDefaultPaymentReminders(
                                    selectedCustomer ?? undefined,
                                    nextKind,
                                  )
                                : {
                                    before: prev.paymentReminderBefore,
                                    after: prev.paymentReminderAfter,
                                  };
                            const nextPaymentTerms =
                              !isEditing && prod
                                ? productDefaultPaymentTerms(prod)
                                : prev.paymentTerms;
                            const nextSupportsRecurrence = prod
                              ? productSupportsRecurrence(prod, nextKey)
                              : nextKind === "lesson";
                            return {
                              ...prev,
                              productKey: nextKey,
                              eventKind: nextKind,
                              durationMinutes:
                                prod?.default_duration_minutes && !isEditing
                                  ? String(prod.default_duration_minutes)
                                  : prev.durationMinutes,
                              priceIls:
                                prod?.default_price_ils !== null &&
                                prod?.default_price_ils !== undefined &&
                                !prev.priceIls.trim()
                                  ? String(prod.default_price_ils)
                                  : prev.priceIls,
                              paymentTerms: nextPaymentTerms,
                              paymentReminderBefore: nextReminders.before,
                              paymentReminderAfter: nextReminders.after,
                              isRecurringWeekly: nextSupportsRecurrence
                                ? prev.isRecurringWeekly
                                : false,
                            };
                          });
                        }}
                      >
                        <option value="">
                          {isLesson ? "שיעור פיתוח קול כללי" : "הופעה כללית (ללא שיוך לקטלוג)"}
                        </option>
                        {productOptions.map(([key, prod]) => (
                          <option key={key} value={key}>
                            {prod.title}
                          </option>
                        ))}
                      </select>
                    </label>

                    {isEditing && performance && (
                      <div className="field-group perf-status-readonly-group">
                        <span className="field-label-text">סטטוס</span>
                        <div className="perf-status-readonly-row">
                          <span
                            id="performanceStatusBadge"
                            className={`perf-status-pill ${previewStatusMeta.toneClass}`}
                          >
                            {previewStatusMeta.label}
                          </span>
                          {!isEditingSeriesOnwards &&
                            (performance.status === "canceled" ? (
                              <button
                                type="button"
                                id="restorePerformanceBtn"
                                className="ghost compact-btn"
                                disabled={saving || deleting || statusBusy}
                                onClick={() => void handleRestorePerformance()}
                              >
                                {statusBusy ? "משחזר…" : isLesson ? "שחזר שיעור" : "שחזר הופעה"}
                              </button>
                            ) : (
                              <button
                                type="button"
                                id="cancelPerformanceBtn"
                                className="ghost compact-btn perf-cancel-action-btn"
                                disabled={saving || deleting || statusBusy}
                                onClick={() => void handleCancelPerformance()}
                              >
                                {statusBusy ? "מבטל…" : isLesson ? "בטל שיעור" : "בטל הופעה"}
                              </button>
                            ))}
                        </div>
                        <span className="field-hint">
                          {isEditingSeriesOnwards
                            ? "לביטול מופע בודד עברי ל״שיעור זה בלבד״. למחיקת המשך הסדרה השתמשי בכפתור ״מחק שיעור זה ואילך״."
                            : performance.status === "canceled"
                              ? "האירוע בוטל (נשמר בהיסטוריה וברשימה בלבד, ואינו מופיע ביומן)."
                              : previewStatus === "completed"
                                ? "המועד עבר — האירוע מסומן אוטומטית כ״התקיים״."
                                : "יתעדכן אוטומטית ל״התקיים״ לאחר סיום המועד."}
                        </span>
                      </div>
                    )}

                    {/* Weekly repeating option when product supports recurrence */}
                    {!isEditing && supportsRecurrence && (
                      <div className="wide recurring-toggle-box">
                        <label className="perf-optin-check">
                          <input
                            type="checkbox"
                            checked={form.isRecurringWeekly}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                isRecurringWeekly: e.target.checked,
                              }))
                            }
                          />
                          <span>מפגש קבוע כל שבוע באותו יום ושעה (מוצג 3 חודשים קדימה)</span>
                        </label>
                        {form.isRecurringWeekly && (
                          <label htmlFor={seriesEndDateId} className="recurring-end-field">
                            <span>תאריך סיום (אופציונלי — השאירי ריק להמשך ללא הגבלה)</span>
                            <input
                              id={seriesEndDateId}
                              type="date"
                              dir="ltr"
                              value={form.seriesEndDate}
                              onChange={(e) =>
                                setForm((prev) => ({ ...prev, seriesEndDate: e.target.value }))
                              }
                            />
                          </label>
                        )}
                      </div>
                    )}

                    <label htmlFor={notesId} className="wide">
                      <span>{isLesson ? "הערות לשיעור (שירים, תרגילים…)" : "הערות להופעה"}</span>
                      <textarea
                        id={notesId}
                        name="notes"
                        rows={3}
                        placeholder={
                          isLesson
                            ? "תרגילי נשימה, רפרטואר, דגשים לשיעור הבא…"
                            : "ציוד נדרש, איש קשר במקום, שעת הגעה להקמה…"
                        }
                        value={form.notes}
                        onChange={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))}
                      />
                    </label>
                  </div>
                </fieldset>

                {!isEditing && (
                  <div className="perf-create-options">
                    {paymentReminderControls}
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
                  </div>
                )}
              </>
            )}

            {/* Payment Tracking, Payment Link & Reminders (Dedicated Tab in Edit Mode) */}
            {showPaymentTab && performance && (
              <fieldset className="form-section payment-section-box">
                <legend>מצב תשלום ופעולות מיידיות</legend>
                <div className="payment-controls-wrap">
                  <div className="payment-status-line">
                    <span className={`pay-status-pill ${paymentMeta.toneClass}`}>
                      {paymentMeta.label}
                      {form.paymentStatus === "paid" && PAYMENT_SOURCE_LABELS[form.paymentSource]
                        ? ` · ${PAYMENT_SOURCE_LABELS[form.paymentSource]}`
                        : ""}
                    </span>
                    <span className="perf-terms-pill tabular-nums">
                      תנאי תשלום: {PAYMENT_TERMS_LABELS[form.paymentTerms]}
                      {isDeferredTerms && paymentDueDatePreview
                        ? ` · עד ${fmtDateFull(paymentDueDatePreview)}`
                        : ""}
                    </span>
                    {paidAt && (
                      <span className="muted-inline tabular-nums">
                        תאריך תשלום: {fmtDateWithWeekday(paidAt)}
                      </span>
                    )}
                    {receiptBadgeLabel && (
                      <span className="muted-inline tabular-nums">{receiptBadgeLabel}</span>
                    )}
                    {form.paymentStatus === "unpaid" &&
                      snoozedUntil &&
                      snoozedUntil > localTodayIso() && (
                        <span className="perf-snoozed-pill tabular-nums">
                          <span>תזכורת נדחתה עד {fmtDateFull(snoozedUntil)}</span>
                          <button
                            type="button"
                            className="perf-snoozed-clear"
                            disabled={paymentBusy}
                            onClick={() => void handleSnoozeReminder(null)}
                          >
                            בטל דחייה
                          </button>
                        </span>
                      )}
                  </div>

                  <p className="field-hint">
                    פעולות התשלום למטה מתעדכנות מיידית (ואין צורך ללחוץ על &quot;שמור שינויים&quot; עבורן).
                  </p>

                  <div className="payment-action-btns">
                    {form.paymentStatus !== "paid" ? (
                      <>
                        <button
                          type="button"
                          className="btn-wa-sm"
                          disabled={paymentBusy}
                          onClick={() => void handleSendPaymentLink(performance.id)}
                        >
                          <Icon name="whatsapp" size={14} />
                          <span>שלח קישור תשלום בוואטסאפ</span>
                        </button>
                        <button
                          type="button"
                          className="ghost compact-btn"
                          disabled={paymentBusy}
                          onClick={() => void handleQuickPayment("paid", "manual")}
                        >
                          <Icon name="check-circle" size={14} />
                          <span>סמן כשולם</span>
                        </button>
                        <button
                          type="button"
                          className="ghost compact-btn"
                          disabled={paymentBusy}
                          onClick={() => void handleQuickPayment("paid", "manual_cash")}
                        >
                          <span>שולם במזומן</span>
                        </button>
                        {onOpenManualReceipt && (
                          <button
                            type="button"
                            className="ghost compact-btn"
                            disabled={paymentBusy}
                            onClick={() => onOpenManualReceipt(performance)}
                          >
                            <Icon name="receipt" size={14} />
                            <span>תעד קבלה ידנית</span>
                          </button>
                        )}
                        {form.paymentStatus === "unpaid" && (
                          <SnoozeReminderMenu
                            todayIso={localTodayIso()}
                            disabled={paymentBusy}
                            variant="dialog"
                            menuLabel={`דחיית תזכורת ל${performance.customer_name}`}
                            onSelect={(preset, until) => handleSnoozeReminder(until, preset)}
                          />
                        )}
                      </>
                    ) : (
                      <button
                        type="button"
                        className="ghost compact-btn"
                        disabled={paymentBusy}
                        onClick={() => void handleQuickPayment("unpaid", "none")}
                      >
                        החזר לטרם שולם
                      </button>
                    )}

                    {isLesson && !performance.series_id && onScheduleNextLesson && (
                      <button
                        type="button"
                        className="ghost compact-btn"
                        onClick={() => {
                          const cid = performance.customer_id;
                          onClose();
                          onScheduleNextLesson(cid);
                        }}
                      >
                        <Icon name="plus" size={14} />
                        <span>קבע שיעור הבא</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="payment-reminder-setting">{paymentReminderControls}</div>
              </fieldset>
            )}
          </div>
        </div>

        <div className="dlg-actions">
          {isEditing && (
            <button
              type="button"
              id="deletePerformanceBtn"
              className="danger-subtle"
              disabled={saving || deleting || statusBusy}
              onClick={() =>
                void (isEditingSeriesOnwards ? handleDeleteSeriesOnwards() : handleDelete())
              }
            >
              <Icon name="trash" size={14} />
              <span>
                {deleting
                  ? "מוחק…"
                  : isEditingSeriesOnwards
                    ? "מחק שיעור זה ואילך"
                    : isSeriesOccurrence
                      ? "מחק שיעור זה"
                      : isLesson
                        ? "מחק שיעור"
                        : "מחק הופעה"}
              </span>
            </button>
          )}
          <div className="spacer" />
          <button
            type="button"
            className="ghost"
            disabled={saving || deleting || statusBusy}
            onClick={() => void requestClose()}
          >
            ביטול
          </button>
          <button type="submit" className="primary" disabled={saving || deleting || statusBusy}>
            {saving
              ? "שומר…"
              : isEditing
                ? "שמור שינויים"
                : supportsRecurrence && form.isRecurringWeekly
                  ? selectedPendingReceipt
                    ? "קבע סדרה ושייך קבלה"
                    : willConsumePrepaidCredit
                      ? "קבע סדרה (ניצול כרטיסייה)"
                      : "קבע סדרה שבועית"
                  : isLesson
                    ? selectedPendingReceipt
                      ? "קבע שיעור ושייך קבלה"
                      : willConsumePrepaidCredit
                        ? "קבע שיעור (ניצול כרטיסייה)"
                        : "קבע שיעור"
                    : "קבע הופעה"}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
