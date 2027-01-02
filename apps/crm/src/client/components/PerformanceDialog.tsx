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
import {
  getPaidAmountIls,
  getRemainingBalanceIls,
  isOpenPaymentStatus,
} from "../../shared/paymentBalance.js";
import { resolveProductPaymentLink } from "../../shared/paymentLinks.js";
import {
  fromAgorot,
  PAYMENT_REMINDER_SNOOZE_LABELS,
  toAgorot,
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
  productTracksMissingNextEvent,
  productUsesPrepaidCredits,
} from "../../shared/productCapabilities.js";
import {
  MANUAL_RECEIPT_DOC_ID_BASE,
  PAYMENT_TERMS,
  RELATIVE_PAYMENT_TERMS,
  type AppConfigProductSummary,
  type Customer,
  type EventKind,
  type PaymentInstallment,
  type PaymentInstallmentInput,
  type PaymentLinkPreviewResponse,
  type PaymentSource,
  type PaymentStatus,
  type PaymentTerms,
  type Performance,
  type PerformanceStatus,
  type RecurrenceIntervalWeeks,
  type RecurringLessonSeries,
  type SumitIssueDocumentType,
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
  doInstallmentsMatchPrice,
  getEffectivePerformanceStatus,
  getInstallmentSummary,
  isDeferredPaymentTerms,
  isLessonProductKey,
  normalizePaymentTerms,
  PAYMENT_SOURCE_LABELS,
  PAYMENT_STATUS_META,
  PAYMENT_TERMS_LABELS,
  PERFORMANCE_STATUS_META,
  sortInstallmentsByDate,
} from "../performanceLabels.js";
import { useConfirm } from "./ConfirmDialog.js";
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
  recurringSeries?: readonly RecurringLessonSeries[];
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
  onIssueSumitDocument?: (performance: Performance, docType: SumitIssueDocumentType) => void;
}

interface InstallmentDraft {
  key: string;
  id?: number;
  dueDate: string;
  amountIls: string;
  label: string;
  paymentStatus?: PaymentStatus;
}

let installmentDraftCounter = 1;
function nextInstallmentDraftKey(): string {
  installmentDraftCounter += 1;
  return `inst-${installmentDraftCounter}`;
}

function shiftIsoDateDays(iso: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return iso;
  const dt = new Date(
    Date.UTC(Number.parseInt(m[1]!, 10), Number.parseInt(m[2]!, 10) - 1, Number.parseInt(m[3]!, 10) + days),
  );
  const yy = String(dt.getUTCFullYear()).padStart(4, "0");
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function createDefaultInstallmentDrafts(eventDate: string, priceStr: string): InstallmentDraft[] {
  const baseDate = /^\d{4}-\d{2}-\d{2}$/.test(eventDate.trim()) ? eventDate.trim() : localTodayIso();
  const secondDate = shiftIsoDateDays(baseDate, 30);
  const parsedPrice = Number(priceStr.trim());
  let firstAmount = "";
  let secondAmount = "";
  if (priceStr.trim() !== "" && Number.isFinite(parsedPrice) && parsedPrice > 0) {
    const totalAg = toAgorot(parsedPrice);
    const firstAg = Math.floor(totalAg / 2);
    const secondAg = totalAg - firstAg;
    firstAmount = String(fromAgorot(firstAg));
    secondAmount = String(fromAgorot(secondAg));
  }
  return [
    { key: nextInstallmentDraftKey(), dueDate: baseDate, amountIls: firstAmount, label: "" },
    { key: nextInstallmentDraftKey(), dueDate: secondDate, amountIls: secondAmount, label: "" },
  ];
}

function draftsFromInstallments(
  installments: readonly PaymentInstallment[] | undefined,
): InstallmentDraft[] {
  if (!installments || installments.length === 0) return [];
  return sortInstallmentsByDate(installments).map((inst) => ({
    key: `existing-${inst.id}`,
    id: inst.id,
    dueDate: inst.due_date,
    amountIls: String(inst.amount_ils),
    label: inst.label ?? "",
    paymentStatus: inst.payment_status,
  }));
}

type RecurrenceMode = "none" | "weekly" | "biweekly";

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
  recurrenceMode: RecurrenceMode;
  seriesEndDate: string;
  seriesEditScope: "single" | "onwards";
  paymentTerms: PaymentTerms;
  paymentDueDate: string;
  paymentInstallments: InstallmentDraft[];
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

function defaultCustomerLocation(c: Customer | undefined): string {
  if (!c) return "";
  if (c.lesson_default_location?.trim()) {
    return c.lesson_default_location.trim();
  }
  return [c.organization, c.city].map((s) => s.trim()).filter(Boolean).join(", ");
}

function defaultCustomerProduct(
  c: Customer | undefined,
  products: Record<string, AppConfigProductSummary>,
): string {
  if (!c) return "";
  const valid = Array.from(
    new Set(c.products.filter((k) => k !== "general" && Boolean(products[k]))),
  );
  return valid.length === 1 ? valid[0]! : "";
}

function inferDefaultPrice(
  c: Customer | undefined,
  productKey: string,
  products: Record<string, AppConfigProductSummary>,
): string {
  if (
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
  products: Record<string, AppConfigProductSummary>,
): string {
  if (c?.lesson_default_duration) {
    return String(c.lesson_default_duration);
  }
  const prodDur = productKey ? products[productKey]?.default_duration_minutes : null;
  if (prodDur) return String(prodDur);
  return "60";
}

function buildInitialState(
  performance: Performance | null,
  initialDate: string | null | undefined,
  initialTime: string | null | undefined,
  initialCustomerId: number | null | undefined,
  initialEventKind: EventKind | null | undefined,
  customers: readonly Customer[],
  products: Record<string, AppConfigProductSummary>,
  recurringSeries: readonly RecurringLessonSeries[] = [],
): PerformanceFormState {
  if (performance) {
    const prod = performance.product_key ? products[performance.product_key] : undefined;
    const parentSeries = performance.series_id
      ? recurringSeries.find((s) => s.id === performance.series_id)
      : undefined;
    const kind: EventKind =
      prod?.kind ??
      performance.event_kind ??
      (isLessonProductKey(performance.product_key, products) ? "lesson" : "performance");
    const legacyEnabled =
      performance.payment_reminders_enabled !== undefined
        ? performance.payment_reminders_enabled
        : prod
          ? productDefaultReminderBefore(prod, performance.product_key) ||
            productDefaultReminderAfter(prod, performance.product_key)
          : kind === "lesson";
    const paymentReminderBefore =
      performance.payment_reminder_before_enabled !== undefined
        ? performance.payment_reminder_before_enabled
        : legacyEnabled;
    const paymentReminderAfter =
      performance.payment_reminder_after_enabled !== undefined
        ? performance.payment_reminder_after_enabled
        : legacyEnabled;
    const normalizedTerms = normalizePaymentTerms(performance.payment_terms);
    return {
      customerId: performance.customer_id,
      eventKind: kind,
      eventDate: performance.event_date,
      eventTime: performance.event_time ?? "",
      durationMinutes: String(performance.duration_minutes || prod?.default_duration_minutes || 60),
      productKey: performance.product_key ?? "",
      location: performance.location,
      priceIls: performance.price_ils !== null ? String(performance.price_ils) : "",
      notes: performance.notes,
      activateCustomer: false,
      recurrenceMode: performance.series_id
        ? parentSeries?.interval_weeks === 2
          ? "biweekly"
          : "weekly"
        : "none",
      seriesEndDate: "",
      seriesEditScope: "single",
      paymentTerms: normalizedTerms,
      paymentDueDate: performance.payment_due_date ?? "",
      paymentInstallments:
        normalizedTerms === "installments"
          ? draftsFromInstallments(performance.payment_installments)
          : [],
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
  const productKey = defaultCustomerProduct(cust, products);
  const selectedProd = productKey ? products[productKey] : undefined;
  const kind: EventKind = selectedProd?.kind ?? initialEventKind ?? "performance";
  const defaultReminders = inferDefaultPaymentReminders(cust, kind, selectedProd, productKey);
  const defaultTerms = selectedProd ? productDefaultPaymentTerms(selectedProd) : "same_day";
  return {
    customerId: cust ? cust.id : null,
    eventKind: kind,
    eventDate: initialDate ?? "",
    eventTime: initialTime ?? "",
    durationMinutes: inferDefaultDuration(cust, productKey, products),
    productKey,
    location: defaultCustomerLocation(cust),
    priceIls: inferDefaultPrice(cust, productKey, products),
    notes: "",
    activateCustomer: true,
    recurrenceMode: "none",
    seriesEndDate: "",
    seriesEditScope: "single",
    paymentTerms: defaultTerms,
    paymentDueDate: "",
    paymentInstallments: [],
    paymentReminderBefore: defaultReminders.before,
    paymentReminderAfter: defaultReminders.after,
    paymentStatus: "unpaid",
    paymentSource: "none",
  };
}

function areInstallmentDraftsEqual(
  a: readonly InstallmentDraft[],
  b: readonly InstallmentDraft[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i]!.id !== b[i]!.id ||
      a[i]!.dueDate !== b[i]!.dueDate ||
      a[i]!.amountIls !== b[i]!.amountIls ||
      a[i]!.label !== b[i]!.label
    ) {
      return false;
    }
  }
  return true;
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
    a.recurrenceMode === b.recurrenceMode &&
    a.seriesEndDate === b.seriesEndDate &&
    a.paymentTerms === b.paymentTerms &&
    a.paymentDueDate === b.paymentDueDate &&
    areInstallmentDraftsEqual(a.paymentInstallments, b.paymentInstallments) &&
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
  recurringSeries = [],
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
  onIssueSumitDocument,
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
  const recurrenceLabelId = useId();
  const seriesEndDateId = useId();
  const paymentTermsId = useId();
  const paymentTermsHintId = useId();
  const paymentDueDateId = useId();
  const paymentDueDateErrorId = useId();
  const installmentsErrorId = useId();

  const toast = useToast();
  const confirm = useConfirm();
  const dateRef = useRef<HTMLInputElement>(null);
  const timeRef = useRef<HTMLInputElement>(null);
  const priceRef = useRef<HTMLInputElement>(null);
  const paymentDueDateRef = useRef<HTMLInputElement>(null);
  const installmentsSectionRef = useRef<HTMLFieldSetElement>(null);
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
      recurringSeries,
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
      recurringSeries,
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
  const [paymentDueDateError, setPaymentDueDateError] = useState<string | null>(null);
  const [installmentsError, setInstallmentsError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);
  const [paymentBusy, setPaymentBusy] = useState(false);
  const [installmentBusyId, setInstallmentBusyId] = useState<number | null>(null);
  const [liveInstallments, setLiveInstallments] = useState<PaymentInstallment[]>(() =>
    sortInstallmentsByDate(performance?.payment_installments ?? []),
  );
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
  const [seriesIntervalTouched, setSeriesIntervalTouched] = useState(false);
  const productManuallyChosenRef = useRef(false);

  const isEditing = performance !== null;
  const selectedProduct = form.productKey ? products[form.productKey] : undefined;
  const supportsRecurrence = selectedProduct
    ? productSupportsRecurrence(selectedProduct, form.productKey)
    : false;
  const usesPrepaidCredits = selectedProduct
    ? productUsesPrepaidCredits(selectedProduct, form.productKey)
    : false;
  const tracksMissingNext = selectedProduct
    ? productTracksMissingNextEvent(selectedProduct, form.productKey)
    : false;
  const reminderBeforeByProduct = selectedProduct
    ? productDefaultReminderBefore(selectedProduct, form.productKey)
    : false;
  const isSeriesOccurrence = Boolean(performance?.series_id);
  const parentSeries = useMemo(
    () =>
      performance?.series_id
        ? recurringSeries.find((s) => s.id === performance.series_id)
        : undefined,
    [performance?.series_id, recurringSeries],
  );
  const isRecurringSelected = form.recurrenceMode !== "none";
  const recurrenceIntervalWeeks: RecurrenceIntervalWeeks =
    form.recurrenceMode === "biweekly" ? 2 : 1;
  const isEditingSeriesOnwards =
    isEditing && isSeriesOccurrence && form.seriesEditScope === "onwards";
  const isDirty = useMemo(() => !isStateEqual(form, baseline), [form, baseline]);

  useEffect(() => {
    if (!open) return;
    productManuallyChosenRef.current = false;
    const init = buildInitialState(
      performance,
      initialDate,
      initialTime,
      initialCustomerId,
      initialEventKind,
      customers,
      products,
      recurringSeries,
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
    setPaymentDueDateError(null);
    setInstallmentsError(null);
    setSaving(false);
    setDeleting(false);
    setStatusBusy(false);
    setPaymentBusy(false);
    setInstallmentBusyId(null);
    setLiveInstallments(sortInstallmentsByDate(performance?.payment_installments ?? []));
    setPaidAt(performance?.paid_at ?? null);
    setSumitDocId(performance?.sumit_doc_id ?? null);
    setSumitDocNumber(performance?.sumit_doc_number ?? null);
    setSnoozedUntil(performance?.payment_reminder_snoozed_until ?? null);
    setReceiptChoiceTouched(false);
    setSeriesIntervalTouched(false);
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
    setLiveInstallments(sortInstallmentsByDate(performance.payment_installments ?? []));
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
    if (isEditing || !selectedCustomer) return [];
    return findPendingReceiptsForCustomer(pendingSumitReceipts, selectedCustomer);
  }, [isEditing, selectedCustomer, pendingSumitReceipts]);

  // Reset manual pending-receipt override whenever the selected customer changes
  useEffect(() => {
    setReceiptChoiceTouched(false);
  }, [form.customerId]);

  useEffect(() => {
    if (isEditing || !selectedCustomer) {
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
      prepaidCredits: usesPrepaidCredits ? (selectedCustomer.prepaid_lesson_credits ?? 0) : 0,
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
    return null;
  }, [form.productKey, products]);

  const durationPresets = useMemo<number[]>(() => {
    const configured = Object.keys(effectivePaymentProduct?.payment_links_by_duration ?? {})
      .map((k) => Number.parseInt(k, 10))
      .filter((n) => Number.isInteger(n) && n >= 15 && n <= 720);
    const base = supportsRecurrence ? [45, 60] : [];
    const merged = Array.from(new Set([...configured, ...base])).sort((a, b) => a - b);
    return merged.slice(0, 4);
  }, [effectivePaymentProduct, supportsRecurrence]);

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
        message: "יש פרטי אירוע שעדיין לא נשמרו.",
        details: "יציאה עכשיו תבטל את השינויים.",
        confirmLabel: "צא בלי לשמור",
        cancelLabel: "חזור לטופס",
        tone: "danger",
      });
      if (!ok) return;
    }
    onClose();
  }, [confirm, creatingCustomer, deleting, isDirty, onClose, paymentBusy, saving]);

  const handleSelectCustomer = (c: Customer | null) => {
    if (!c) {
      setForm((prev) => ({ ...prev, customerId: null }));
      return;
    }
    setForm((prev) => {
      const inferredProduct = defaultCustomerProduct(c, products);
      const shouldInferProduct = !isEditing && !productManuallyChosenRef.current;
      const nextProduct = shouldInferProduct ? inferredProduct : prev.productKey;
      const productChanged = nextProduct !== prev.productKey;
      const nextProdCfg = nextProduct ? products[nextProduct] : undefined;
      const nextKind: EventKind = nextProdCfg?.kind ?? (shouldInferProduct ? "performance" : prev.eventKind);
      const nextReminders =
        !isEditing && Boolean(nextProdCfg)
          ? inferDefaultPaymentReminders(c, nextKind, nextProdCfg, nextProduct)
          : shouldInferProduct && !nextProdCfg
            ? { before: false, after: false }
            : { before: prev.paymentReminderBefore, after: prev.paymentReminderAfter };
      const nextPaymentTerms =
        !isEditing && nextProdCfg && (!prev.productKey || productChanged)
          ? productDefaultPaymentTerms(nextProdCfg)
          : shouldInferProduct && !nextProdCfg && productChanged
            ? "same_day"
            : prev.paymentTerms;
      const nextSupportsRecurrence = nextProdCfg
        ? productSupportsRecurrence(nextProdCfg, nextProduct)
        : false;
      return {
        ...prev,
        customerId: c.id,
        eventKind: nextKind,
        productKey: nextProduct,
        location: prev.location.trim() ? prev.location : defaultCustomerLocation(c),
        durationMinutes:
          !isEditing &&
          (c.lesson_default_duration ||
            ((!prev.productKey || productChanged) && (nextProdCfg?.default_duration_minutes || productChanged)))
            ? inferDefaultDuration(c, nextProduct, products)
            : prev.durationMinutes,
        priceIls:
          prev.priceIls.trim() && !productChanged
            ? prev.priceIls
            : inferDefaultPrice(c, nextProduct, products),
        paymentTerms: nextPaymentTerms,
        paymentReminderBefore: nextReminders.before,
        paymentReminderAfter: nextReminders.after,
        recurrenceMode: nextSupportsRecurrence ? prev.recurrenceMode : "none",
      };
    });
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
        products: form.productKey ? [form.productKey] : [],
      });
      setForm((prev) => ({
        ...prev,
        customerId: created.id,
      }));
      setQuickCreateOpen(false);
      setQuickName("");
      setQuickPhone("");
      toast(`נוצר לקוח חדש: ${created.full_name}`, "success");
      await onCustomerQuickCreated();
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setCreatingCustomer(false);
    }
  };

  const validateDate = (val: string): string | null => {
    if (!val.trim()) return "יש לבחור תאריך לאירוע";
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
      return "סמן כלקוח פעיל";
    }
    if (hasPendingFollowup) {
      return "בטל מייל מעקב אוטומטי להצעה";
    }
    return null;
  }, [isEditing, selectedCustomer]);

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
    const hasLinkedReceipts =
      form.paymentSource === "sumit" ||
      form.paymentStatus === "partially_paid" ||
      (performance.partial_payments?.length ?? 0) > 0;
    if (nextStatus === "unpaid" && hasLinkedReceipts) {
      const ok = await confirm({
        title: "החזרת האירוע לטרם שולם",
        message:
          (performance.partial_payments?.length ?? 0) > 0
            ? "לאירוע זה שויכו תשלומים חלקיים. להחזיר אותו לסטטוס 'טרם שולם' ולאפס את הסכום ששולם?"
            : "אירוע זה הותאם לקבלה מ-Sumit. להחזיר אותו לסטטוס 'טרם שולם'?",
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
      setLiveInstallments(sortInstallmentsByDate(updated.payment_installments ?? []));

      const baseMsg =
        nextStatus === "paid"
          ? incomeSheetConfigured && !updated.sheet_warning
            ? "סומן כשולם (עודכן גם באקסל הכנסות)"
            : "סומן כשולם"
          : updated.refunded_credit
            ? "סומן כטרם שולם והוחזר זיכוי 1 ליתרת הכרטיסייה"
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

  const handleInstallmentPayment = async (
    inst: PaymentInstallment,
    nextStatus: PaymentStatus,
    nextSource: PaymentSource = "manual",
  ) => {
    if (!performance || paymentBusy || installmentBusyId !== null) return;
    if (nextStatus === "unpaid" && inst.payment_source === "sumit") {
      const ok = await confirm({
        title: "החזרת תשלום מ-Sumit לטרם שולם",
        message: "תשלום זה הותאם לקבלה מ-Sumit. להחזיר אותו לסטטוס 'טרם שולם'?",
        confirmLabel: "כן, החזר לטרם שולם",
        tone: "danger",
      });
      if (!ok) return;
    }
    setInstallmentBusyId(inst.id);
    try {
      const updated = await api<
        Performance & { sheet_warning?: string; calendar_warning?: string }
      >("PUT", `/api/performances/${performance.id}/installments/${inst.id}/payment`, {
        payment_status: nextStatus,
        payment_source: nextSource,
      });
      const sorted = sortInstallmentsByDate(updated.payment_installments ?? []);
      setLiveInstallments(sorted);
      setForm((prev) => ({
        ...prev,
        paymentStatus: updated.payment_status ?? prev.paymentStatus,
        paymentSource: updated.payment_source ?? prev.paymentSource,
        paymentInstallments: prev.paymentInstallments.map((draft) => {
          const match = sorted.find((s) => s.id === draft.id);
          return match ? { ...draft, paymentStatus: match.payment_status } : draft;
        }),
      }));
      setPaidAt(updated.paid_at ?? null);
      setSumitDocId(updated.sumit_doc_id ?? null);
      setSumitDocNumber(updated.sumit_doc_number ?? null);
      setSnoozedUntil(updated.payment_reminder_snoozed_until ?? null);

      const baseMsg =
        nextStatus === "paid"
          ? updated.payment_status === "paid"
            ? incomeSheetConfigured && !updated.sheet_warning
              ? `התשלום (${fmtCurrencyIls(inst.amount_ils)}) סומן כשולם — כל התשלומים הושלמו (עודכן גם באקסל הכנסות)`
              : `התשלום (${fmtCurrencyIls(inst.amount_ils)}) סומן כשולם — כל התשלומים הושלמו`
            : incomeSheetConfigured && !updated.sheet_warning
              ? `התשלום (${fmtCurrencyIls(inst.amount_ils)}) סומן כשולם (עודכן גם באקסל הכנסות)`
              : `התשלום (${fmtCurrencyIls(inst.amount_ils)}) סומן כשולם`
          : `התשלום (${fmtCurrencyIls(inst.amount_ils)}) הוחזר לטרם שולם`;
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
      setInstallmentBusyId(null);
    }
  };

  const handleInstallmentSnooze = async (
    inst: PaymentInstallment,
    untilIso: string | null,
    preset?: PaymentReminderSnoozePreset,
  ) => {
    if (!performance || paymentBusy || installmentBusyId !== null) return;
    setInstallmentBusyId(inst.id);
    try {
      const updated = await api<Performance>(
        "POST",
        `/api/payment-reminders/${performance.id}/snooze`,
        { until: untilIso, installment_id: inst.id },
      );
      setLiveInstallments(sortInstallmentsByDate(updated.payment_installments ?? []));
      toast(
        untilIso
          ? `תזכורת התשלום (${fmtCurrencyIls(inst.amount_ils)}) נדחתה ${preset ? PAYMENT_REMINDER_SNOOZE_LABELS[preset] : ""} (${fmtDayMonth(untilIso)})`.replace(
              /\s+/g,
              " ",
            )
          : "דחיית התזכורת בוטלה",
        "success",
      );
      await onSaved(performance.customer_id);
    } catch (err) {
      toast(getErrorMessage(err), "error");
    } finally {
      setInstallmentBusyId(null);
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
      const baseDeleted = "האירוע נמחק";
      const creditNote = res.refunded_credit ? " (הוחזר זיכוי 1 ליתרת הכרטיסייה)" : "";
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
      title: "ביטול אירוע",
      message: `לבטל את האירוע עבור ${performance.customer_name}?`,
      details: isSeriesOccurrence
        ? "רק מופע זה יסומן כ״בוטל״ (ויוסר מיומן Google ומאקסל ההכנסות אם טרם שולם). שאר המפגשים בסדרה יישארו, ואם שולם מכרטיסייה הזיכוי יוחזר ליתרה."
        : "האירוע יסומן כ״בוטל״ (ויוסר מיומן Google ומאקסל ההכנסות אם טרם שולם). ניתן יהיה לשחזר או למחוק אותו לצמיתות בכל עת, ואם שולם מכרטיסייה הזיכוי יוחזר ליתרה.",
      confirmLabel: "בטל אירוע",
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
      const baseMsg = "האירוע בוטל ונשמר בהיסטוריה";
      const creditNote = res.refunded_credit ? " (הוחזר זיכוי 1 ליתרת הכרטיסייה)" : "";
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
      const baseMsg = "האירוע שוחזר";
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
      title: "מחיקת מפגש זה ואילך",
      message: `למחוק את כל המפגשים של ${performance.customer_name} מתאריך ${fmtDateWithWeekday(performance.event_date)} ואילך?`,
      details:
        "מפגשים שכבר התקיימו או שולמו פרטנית יישמרו. מפגשים עתידיים שטרם שולמו יימחקו לצמיתות (ויוסרו מאקסל ההכנסות ומיומן Google), ומפגשים ששולמו מכרטיסייה יוחזרו ליתרת הלקוח.",
      confirmLabel: "מחק מפגש זה ואילך",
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
          ? ` (הוחזרו ${res.refundedCredits} זיכויים ליתרת הכרטיסייה)`
          : "";
      const syncWarning = [res.sheet_warning, res.calendar_warning].filter(Boolean).join(" | ");
      if (syncWarning) {
        toast(`המפגשים נמחקו ממפגש זה ואילך${creditNote}, אך ${syncWarning}`, "error");
      } else {
        toast(`המפגשים נמחקו ממפגש זה ואילך${creditNote}`, "success");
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
      toast("יש לבחור לקוח לאירוע", "error");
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
      isRecurringSelected &&
      form.seriesEndDate.trim() &&
      form.seriesEndDate.trim() < form.eventDate.trim()
    ) {
      toast("תאריך הסיום של הסדרה חייב להיות אחרי תאריך ההתחלה", "error");
      return;
    }

    const fallbackDur = selectedProduct?.default_duration_minutes ?? 60;
    const parsedDuration = Number.parseInt(form.durationMinutes.trim() || String(fallbackDur), 10);
    const durationMinutes =
      Number.isInteger(parsedDuration) && parsedDuration >= 15 && parsedDuration <= 720
        ? parsedDuration
        : fallbackDur;
    const priceTrimmed = form.priceIls.trim();
    const priceValue = priceTrimmed ? Number(priceTrimmed) : null;

    const isSingleEventSubmission =
      !(isEditing && performance && performance.series_id && form.seriesEditScope === "onwards") &&
      !(!isEditing && supportsRecurrence && isRecurringSelected);

    let validatedPaymentDueDate: string | null = null;
    let validatedInstallments: PaymentInstallmentInput[] | undefined;

    if (isSingleEventSubmission && form.paymentTerms === "specific_date") {
      const dueStr = form.paymentDueDate.trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dueStr)) {
        setPaymentDueDateError("יש לבחור תאריך תקין לתשלום");
        setActiveTab("details");
        queueMicrotask(() => paymentDueDateRef.current?.focus());
        return;
      }
      setPaymentDueDateError(null);
      validatedPaymentDueDate = dueStr;
    } else {
      setPaymentDueDateError(null);
    }

    if (isSingleEventSubmission && form.paymentTerms === "installments") {
      if (form.paymentInstallments.length < 2) {
        setInstallmentsError("בתשלום מפוצל יש להגדיר לפחות 2 תשלומים");
        setActiveTab("details");
        queueMicrotask(() => {
          installmentsSectionRef.current?.querySelector<HTMLElement>("input, button")?.focus();
        });
        return;
      }
      const parsedItems: PaymentInstallmentInput[] = [];
      for (let i = 0; i < form.paymentInstallments.length; i += 1) {
        const row = form.paymentInstallments[i]!;
        const d = row.dueDate.trim();
        const amt = Number(row.amountIls.trim());
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) {
          setInstallmentsError(`יש לבחור תאריך תקין לתשלום #${i + 1}`);
          setActiveTab("details");
          queueMicrotask(() => {
            installmentsSectionRef.current
              ?.querySelector<HTMLInputElement>(`input[name="installment_due_date_${i}"]`)
              ?.focus();
          });
          return;
        }
        if (row.amountIls.trim() === "" || !Number.isFinite(amt) || amt <= 0) {
          setInstallmentsError(`יש להזין סכום חיובי עבור תשלום #${i + 1}`);
          setActiveTab("details");
          queueMicrotask(() => {
            installmentsSectionRef.current
              ?.querySelector<HTMLInputElement>(`input[name="installment_amount_${i}"]`)
              ?.focus();
          });
          return;
        }
        parsedItems.push({
          ...(row.id !== undefined ? { id: row.id } : {}),
          due_date: d,
          amount_ils: amt,
          label: row.label.trim(),
        });
      }
      if (priceValue === null || priceValue <= 0) {
        setPriceError("יש להזין את מחיר האירוע כדי לפצל לתשלומים");
        setInstallmentsError("יש להזין מחיר אירוע שיתאים לסכום התשלומים המפוצלים");
        setActiveTab("details");
        queueMicrotask(() => priceRef.current?.focus());
        return;
      }
      if (!doInstallmentsMatchPrice(priceValue, parsedItems)) {
        const sumIls = fromAgorot(
          parsedItems.reduce((acc, item) => acc + toAgorot(item.amount_ils), 0),
        );
        setInstallmentsError(
          `סכום התשלומים (${fmtCurrencyIls(sumIls)}) חייב להיות שווה בדיוק למחיר האירוע (${fmtCurrencyIls(priceValue)})`,
        );
        setActiveTab("details");
        queueMicrotask(() => {
          installmentsSectionRef.current
            ?.querySelector<HTMLInputElement>('input[name^="installment_amount_"]:not(:disabled)')
            ?.focus();
        });
        return;
      }
      setInstallmentsError(null);
      validatedInstallments = parsedItems;
    } else {
      setInstallmentsError(null);
    }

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
            ...(parentSeries || seriesIntervalTouched
              ? { interval_weeks: recurrenceIntervalWeeks }
              : {}),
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
            toast("הסדרה עודכנה ממפגש זה ואילך", "success");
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
            payment_due_date:
              form.paymentTerms === "specific_date" ? validatedPaymentDueDate : null,
            ...(form.paymentTerms === "installments"
              ? { payment_installments: validatedInstallments }
              : {}),
            payment_reminders_enabled: form.paymentReminderBefore || form.paymentReminderAfter,
            payment_reminder_before_enabled: form.paymentReminderBefore,
            payment_reminder_after_enabled: form.paymentReminderAfter,
          });
          sheetWarning = [res.sheet_warning, res.calendar_warning].filter(Boolean).join(" | ") || undefined;
          const baseSaved = "פרטי האירוע נשמרו";
          const creditNote = res.refunded_credit ? " (הוחזר זיכוי 1 ליתרת הכרטיסייה)" : "";
          if (sheetWarning) {
            toast(`${baseSaved}${creditNote}, אך ${sheetWarning}`, "error");
          } else {
            toast(`${baseSaved}${creditNote}`, "success");
          }
        }
      } else if (supportsRecurrence && isRecurringSelected) {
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
          interval_weeks: recurrenceIntervalWeeks,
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
        const cadenceWord = recurrenceIntervalWeeks === 2 ? "דו-שבועית" : "שבועית";
        const msg = settled
          ? `נקבעה סדרה ${cadenceWord} (${res.performances.length} מפגשים) והמפגש הראשון שולם מקבלה #${receiptNum}`
          : `נקבעה סדרה ${cadenceWord} (${res.performances.length} מפגשים קרובים)`;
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
          ...(form.paymentTerms === "specific_date"
            ? { payment_due_date: validatedPaymentDueDate }
            : {}),
          ...(form.paymentTerms === "installments"
            ? { payment_installments: validatedInstallments }
            : {}),
          payment_reminders_enabled: form.paymentReminderBefore || form.paymentReminderAfter,
          payment_reminder_before_enabled: form.paymentReminderBefore,
          payment_reminder_after_enabled: form.paymentReminderAfter,
          activate_customer: Boolean(smartOptInLabel && form.activateCustomer),
          ...(matchingPendingReceipts.length > 0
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
          ? `האירוע נקבע ושולם מקבלה #${settled.doc_number ?? settled.doc_id} (${fmtCurrencyIls(Math.abs(settled.total_agorot) / 100)} · Sumit)`
          : createdPerfPaidByBundle
            ? "האירוע נקבע ושולם אוטומטית מיתרת הכרטיסייה"
            : "האירוע נקבע בהצלחה";
        if (sheetWarning) {
          toast(`${msg}, אך ${sheetWarning}`, "error");
        } else {
          toast(msg, "success");
        }
      }

      onClose();
      await onSaved(targetCustomerId);

      // Offer immediate 1-tap WhatsApp payment link preview right after scheduling an unpaid event
      // when before-event reminders are enabled and payment terms are same-day.
      if (!sheetWarning) {
        if (
          createdPerfId &&
          !createdPerfPaidByBundle &&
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
      title: "מחיקת אירוע",
      message: `למחוק את האירוע עבור ${performance.customer_name}?`,
      details: isSeriesOccurrence
        ? "רק מופע זה יימחק (שאר המפגשים בסדרה יישארו)."
        : "אירוע זה יוסר לצמיתות מהלוח ומציר הזמן.",
      confirmLabel: "מחק אירוע",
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
      ? "עריכת אירוע"
      : "קביעת אירוע חדש";

  const paymentMeta = PAYMENT_STATUS_META[form.paymentStatus];
  const previewStatus: PerformanceStatus = (() => {
    if (!performance) return "scheduled";
    if (performance.status === "canceled") return "canceled";
    const trimmedDate = form.eventDate.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmedDate)) {
      const fallbackDur = selectedProduct?.default_duration_minutes ?? 60;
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
  const reminderSubjectLabel = "האירוע";
  const isDeferredTerms = isDeferredPaymentTerms(form.paymentTerms);
  const allowCustomDateTerms = !isRecurringSelected && !isEditingSeriesOnwards;
  const availablePaymentTerms = allowCustomDateTerms ? PAYMENT_TERMS : RELATIVE_PAYMENT_TERMS;
  const draftInstallmentsForPreview = useMemo(
    () =>
      form.paymentInstallments
        .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.dueDate.trim()))
        .map((d) => ({
          due_date: d.dueDate.trim(),
          payment_status: d.paymentStatus ?? ("unpaid" as PaymentStatus),
        })),
    [form.paymentInstallments],
  );
  const paymentDueDatePreview =
    form.paymentTerms === "specific_date"
      ? /^\d{4}-\d{2}-\d{2}$/.test(form.paymentDueDate.trim())
        ? form.paymentDueDate.trim()
        : null
      : form.paymentTerms === "installments"
        ? draftInstallmentsForPreview.length > 0
          ? computePaymentDueDate(
              form.eventDate.trim() || localTodayIso(),
              "installments",
              null,
              draftInstallmentsForPreview,
            )
          : null
        : /^\d{4}-\d{2}-\d{2}$/.test(form.eventDate.trim())
          ? computePaymentDueDate(form.eventDate.trim(), form.paymentTerms)
          : null;
  const liveInstallmentsSummary = useMemo(
    () =>
      getInstallmentSummary(
        { payment_terms: form.paymentTerms, payment_installments: liveInstallments },
        localTodayIso(),
      ),
    [form.paymentTerms, liveInstallments],
  );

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
            {form.paymentTerms === "installments"
              ? "תזכורת לאחר חלוף מועד כל תשלום מפוצל"
              : isDeferredTerms
                ? "תזכורת לאחר חלוף מועד התשלום"
                : `תזכורת יום אחרי ${reminderSubjectLabel}`}
          </span>
        </label>
      </div>
      {isDeferredTerms && paymentDueDatePreview && (
        <span className="field-hint tabular-nums">
          {form.paymentTerms === "installments"
            ? `מועד התשלום הפתוח הקרוב: ${fmtDateFull(paymentDueDatePreview)} — תזכורת והתראה ב״היום״ יופיעו לכל חלק רק לאחר שתאריך התשלום שלו חלף.`
            : `מועד תשלום לפי "${PAYMENT_TERMS_LABELS[form.paymentTerms]}": ${fmtDateFull(paymentDueDatePreview)} — תזכורת והתראה ב״היום״ יופיעו רק אם יום התשלום חלף.`}
        </span>
      )}
      {selectedPendingReceipt && !isEditing && (
        <span className="field-hint tabular-nums">
          {isRecurringSelected
            ? `המפגש הראשון בסדרה ישולם אוטומטית מקבלה #${selectedPendingReceipt.doc_number ?? selectedPendingReceipt.doc_id} — תזכורות תשלום יחולו רק על המפגשים הבאים.`
            : `האירוע ישולם אוטומטית מקבלה #${selectedPendingReceipt.doc_number ?? selectedPendingReceipt.doc_id} — לא יישלחו תזכורות תשלום עבורו.`}
        </span>
      )}
      {willConsumePrepaidCredit && (
        <span className="field-hint tabular-nums">
          {isRecurringSelected
            ? `${prepaidCredits === 1 ? "המפגש הראשון" : `${prepaidCredits} המפגשים הראשונים`} בסדרה ישולמו אוטומטית מהכרטיסייה — תזכורות תשלום יחולו רק על המפגשים הבאים.`
            : "האירוע ישולם אוטומטית מיתרת הכרטיסייה — לא יישלחו תזכורות תשלום עבורו."}
        </span>
      )}
      {selectedCustomer?.trusted_student && reminderBeforeByProduct && !form.paymentReminderBefore && (
        <span className="field-hint">
          תזכורת &quot;לפני האירוע&quot; כבויה כברירת מחדל (לקוח מהימן) — ניתן להפעיל ידנית
          לאירוע זה.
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
                <span
                  className={`perf-tab-pay-pill ${
                    liveInstallmentsSummary.isPartiallyPaid
                      ? "pay-tone-partial"
                      : paymentMeta.toneClass
                  }`}
                >
                  {liveInstallmentsSummary.isPartiallyPaid
                    ? `חלקי ${liveInstallmentsSummary.paidCount}/${liveInstallmentsSummary.totalCount}`
                    : paymentMeta.label}
                </span>
              </button>
            </div>
          </div>
        )}

        <div className="dlg-scroll">
          <div className="form-sections">
            {showDetailsTab && (
              <>
                {/* Series edit scope banner when editing a repeating event */}
                {isEditing && isSeriesOccurrence && (
                  <fieldset className="form-section series-scope-box">
                    <legend>
                      {parentSeries?.interval_weeks === 2
                        ? "מפגש קבוע (פעם בשבועיים) – היקף העריכה והמחיקה"
                        : "מפגש קבוע שבועי – היקף העריכה והמחיקה"}
                    </legend>
                    <div
                      className="series-scope-radios"
                      role="radiogroup"
                      aria-label="היקף עריכת ומחיקת מפגש קבוע"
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
                        <span>מפגש זה בלבד</span>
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
                        <span>מפגש זה ואילך (כל המפגשים העתידיים בסדרה)</span>
                      </label>
                    </div>
                    {form.seriesEditScope === "onwards" && (
                      <div className="series-frequency-row">
                        <span className="series-frequency-label">תדירות ממפגש זה ואילך:</span>
                        <div
                          className="series-scope-radios"
                          role="radiogroup"
                          aria-label="תדירות הסדרה ממפגש זה ואילך"
                        >
                          <label className="radio-pill">
                            <input
                              type="radio"
                              name="series_edit_interval"
                              value="weekly"
                              checked={form.recurrenceMode === "weekly"}
                              onChange={() => {
                                setSeriesIntervalTouched(true);
                                setForm((prev) => ({ ...prev, recurrenceMode: "weekly" }));
                              }}
                            />
                            <span>כל שבוע</span>
                          </label>
                          <label className="radio-pill">
                            <input
                              type="radio"
                              name="series_edit_interval"
                              value="biweekly"
                              checked={form.recurrenceMode === "biweekly"}
                              onChange={() => {
                                setSeriesIntervalTouched(true);
                                setForm((prev) => ({ ...prev, recurrenceMode: "biweekly" }));
                              }}
                            />
                            <span>פעם בשבועיים</span>
                          </label>
                        </div>
                      </div>
                    )}
                  </fieldset>
                )}

                {/* Linked Customer Picker + Inline Quick Create */}
                <fieldset className="form-section">
                  <legend>לקוח *</legend>

                  <CustomerCombobox
                    id={comboboxInputId}
                    inputRef={customerSearchRef}
                    customers={customers}
                    products={products}
                    value={form.customerId}
                    disabled={isEditingSeriesOnwards}
                    replaceLabel="החלף לקוח"
                    placeholder="חפשי שם לקוח, ארגון, משלם, טלפון או יישוב…"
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
                        <span>לקוח חדש מהיר</span>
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
                              ? "נותר זיכוי 1"
                              : `נותרו ${prepaidCredits} זיכויים`}
                          </span>
                        </div>
                        <span className="perf-credits-hint-body">
                          {isRecurringSelected
                            ? prepaidCredits === 1
                              ? "המפגש הראשון בסדרה ינוצל אוטומטית מהכרטיסייה ויסומן כשולם (תזכורות תשלום יחולו רק מהמפגש הבא)."
                              : `${prepaidCredits} המפגשים הראשונים בסדרה ינוצלו אוטומטית מהכרטיסייה ויסומנו כשולמו (תזכורות תשלום יחולו רק על המפגשים שאחריהם).`
                            : prepaidCredits === 1
                              ? "מפגש זה ינוצל אוטומטית מהכרטיסייה (הכרטיסייה תסתיים) — יסומן כשולם ולא יישלחו תזכורות תשלום."
                              : prepaidCredits === 2
                                ? "מפגש זה ינוצל אוטומטית מהכרטיסייה (יישאר זיכוי 1 ביתרה) — יסומן כשולם ולא יישלחו תזכורות תשלום."
                                : `מפגש זה ינוצל אוטומטית מהכרטיסייה (יישארו ${prepaidCredits - 1} זיכויים ביתרה) — יסומן כשולם ולא יישלחו תזכורות תשלום.`}
                        </span>
                      </div>
                    ) : (
                      <div
                        className={`perf-credits-hint tabular-nums${!isEditing && usesPrepaidCredits ? " is-inactive" : ""}`}
                      >
                        <Icon name="check-circle" size={14} />
                        <span>
                          ללקוח יתרת כרטיסייה פעילה:{" "}
                          {prepaidCredits === 1 ? "זיכוי 1" : `${prepaidCredits} זיכויים`}
                          {!isEditing && usesPrepaidCredits && selectedPendingReceipt
                            ? " (לא תנוצל כי נבחרה קבלה לשיוך)"
                            : ""}
                        </span>
                      </div>
                    )
                  )}

                  {selectedCustomer && reminderBeforeByProduct && selectedCustomer.trusted_student && (
                    <div className="perf-trusted-hint">
                      <Icon name="check-circle" size={14} />
                      <span>
                        לקוח מהימן — תזכורת לפני אירוע כבויה כברירת מחדל (תזכורת אחרי אירוע נשארת פעילה)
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
                            ? "קבלה ממתינה מ-Sumit ללקוח"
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
                                    {isRecurringSelected ? "לאירוע הראשון בסדרה" : "לאירוע זה"}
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
                                      ייתכן שזו כרטיסייה או תשלום למספר אירועים — לא סומנה אוטומטית כדי לא
                                      לנצל אותה לאירוע אחד בלבד.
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
                                        ממחיר האירוע המוזן ({fmtCurrencyIls(parsedLessonPrice)}).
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
                                  <span>לאישור כרטיסייה או התאמה למספר אירועים ניתן לפתוח את מסך הקבלות.</span>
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
                              {isRecurringSelected
                                ? `האירוע הראשון יסומן כשולם (Sumit) וקבלה #${selectedPendingReceipt.doc_number ?? selectedPendingReceipt.doc_id} תיסגר.`
                                : `האירוע יסומן כשולם (Sumit), קבלה #${selectedPendingReceipt.doc_number ?? selectedPendingReceipt.doc_id} תיסגר ולא יישלחו תזכורות תשלום.`}
                              {(selectedCustomer.prepaid_lesson_credits ?? 0) > 0
                                ? " יתרת הכרטיסייה לא תנוצל."
                                : ""}
                            </span>
                          </>
                        ) : (
                          <span>
                            {matchingPendingReceipts.length === 1
                              ? "הקבלה תישאר ממתינה לאישור — האירוע ייקבע ללא שיוך קבלה."
                              : "הקבלות יישארו ממתינות לאישור — האירוע ייקבע ללא שיוך קבלה."}
                          </span>
                        )}
                      </div>
                    </fieldset>
                  )}

                  {quickCreateOpen && !selectedCustomer && (
                    <div className="quick-customer-panel" role="group" aria-label="יצירת איש קשר מהיר">
                      <div className="quick-customer-grid">
                        <label htmlFor={quickNameId}>
                          <span>שם לקוח *</span>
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
                </fieldset>

                {/* Core Schedule, Location & Price */}
                <fieldset className="form-section">
                  <legend>מועד, מיקום ומחיר</legend>
                  <div className="grid">
                    <div className="field-group">
                      <label htmlFor={dateInputId}>תאריך *</label>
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
                      <label htmlFor={timeInputId}>שעה</label>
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
                        <span>משך (דקות)</span>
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
                        ref={priceRef}
                        id={priceInputId}
                        name="price_ils"
                        type="text"
                        dir="ltr"
                        inputMode="decimal"
                        placeholder="למשל 200"
                        aria-invalid={priceError ? "true" : undefined}
                        aria-describedby={priceError ? priceErrorId : undefined}
                        value={form.priceIls}
                        onBlur={(e) => setPriceError(validatePrice(e.target.value))}
                        onChange={(e) => {
                          setForm((prev) => ({ ...prev, priceIls: e.target.value }));
                          if (priceError) setPriceError(validatePrice(e.target.value));
                          if (installmentsError) setInstallmentsError(null);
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
                        value={
                          (availablePaymentTerms as readonly string[]).includes(form.paymentTerms)
                            ? form.paymentTerms
                            : "same_day"
                        }
                        onChange={(e) => {
                          const nextTerms = normalizePaymentTerms(e.target.value);
                          setPaymentDueDateError(null);
                          setInstallmentsError(null);
                          setForm((prev) => ({
                            ...prev,
                            paymentTerms: nextTerms,
                            paymentDueDate:
                              nextTerms === "specific_date"
                                ? prev.paymentDueDate || prev.eventDate.trim() || localTodayIso()
                                : prev.paymentDueDate,
                            paymentInstallments:
                              nextTerms === "installments" && prev.paymentInstallments.length < 2
                                ? createDefaultInstallmentDrafts(prev.eventDate, prev.priceIls)
                                : prev.paymentInstallments,
                            paymentReminderBefore:
                              !isEditing && nextTerms !== "same_day"
                                ? false
                                : prev.paymentReminderBefore,
                          }));
                        }}
                      >
                        {availablePaymentTerms.map((term) => (
                          <option key={term} value={term}>
                            {PAYMENT_TERMS_LABELS[term]}
                          </option>
                        ))}
                      </select>
                      <span id={paymentTermsHintId} className="field-hint tabular-nums">
                        {form.paymentTerms === "specific_date"
                          ? paymentDueDatePreview
                            ? `מועד תשלום: ${fmtDateFull(paymentDueDatePreview)} (התראה ב״היום״ רק אם חלף)`
                            : "בחרי את התאריך המדויק לתשלום"
                          : form.paymentTerms === "installments"
                            ? "פיצול למספר תאריכים וסכומים — מעקב נפרד לכל תשלום"
                            : isDeferredTerms && paymentDueDatePreview
                              ? `מועד תשלום: ${fmtDateFull(paymentDueDatePreview)} (התראה ב״היום״ רק אם חלף)`
                              : "התראה ב״היום״ לאחר סיום המפגש אם טרם שולם"}
                      </span>
                    </div>

                    {allowCustomDateTerms && form.paymentTerms === "specific_date" && (
                      <div className="field-group">
                        <label htmlFor={paymentDueDateId}>תאריך תשלום *</label>
                        <input
                          ref={paymentDueDateRef}
                          id={paymentDueDateId}
                          name="payment_due_date"
                          type="date"
                          dir="ltr"
                          required
                          aria-invalid={paymentDueDateError ? "true" : undefined}
                          aria-describedby={paymentDueDateError ? paymentDueDateErrorId : undefined}
                          value={form.paymentDueDate}
                          onBlur={(e) => {
                            const v = e.target.value.trim();
                            setPaymentDueDateError(
                              /^\d{4}-\d{2}-\d{2}$/.test(v) ? null : "יש לבחור תאריך תקין לתשלום",
                            );
                          }}
                          onChange={(e) => {
                            const nextVal = e.target.value;
                            setForm((prev) => ({ ...prev, paymentDueDate: nextVal }));
                            if (paymentDueDateError && /^\d{4}-\d{2}-\d{2}$/.test(nextVal.trim())) {
                              setPaymentDueDateError(null);
                            }
                          }}
                        />
                        {paymentDueDateError && (
                          <span id={paymentDueDateErrorId} className="field-error" role="alert">
                            {paymentDueDateError}
                          </span>
                        )}
                      </div>
                    )}

                    {allowCustomDateTerms && form.paymentTerms === "installments" && (() => {
                      const parsedPrice = Number(form.priceIls.trim());
                      const hasValidPrice =
                        form.priceIls.trim() !== "" && Number.isFinite(parsedPrice) && parsedPrice > 0;
                      const sumAgorot = form.paymentInstallments.reduce((acc, row) => {
                        const n = Number(row.amountIls.trim());
                        return row.amountIls.trim() !== "" && Number.isFinite(n) && n > 0
                          ? acc + toAgorot(n)
                          : acc;
                      }, 0);
                      const sumIls = fromAgorot(sumAgorot);
                      const diffAgorot = hasValidPrice ? toAgorot(parsedPrice) - sumAgorot : 0;
                      const diffIls = fromAgorot(Math.abs(diffAgorot));
                      const matchesPrice = hasValidPrice && diffAgorot === 0 && sumAgorot > 0;
                      const lastUnpaidIdx = [...form.paymentInstallments]
                        .map((r, i) => ({ r, i }))
                        .reverse()
                        .find(({ r }) => (r.paymentStatus ?? "unpaid") === "unpaid")?.i;

                      return (
                        <fieldset
                          ref={installmentsSectionRef}
                          className="wide installments-editor-box"
                          aria-describedby={installmentsError ? installmentsErrorId : undefined}
                        >
                          <legend>פיצול תשלומים לתאריכים</legend>
                          <div className="installments-editor-rows">
                            {form.paymentInstallments.map((row, idx) => {
                              const isSettled = row.paymentStatus === "paid";
                              const dateFieldId = `${paymentDueDateId}-inst-date-${idx}`;
                              const amtFieldId = `${paymentDueDateId}-inst-amt-${idx}`;
                              const labelFieldId = `${paymentDueDateId}-inst-lbl-${idx}`;
                              return (
                                <div key={row.key} className="installment-editor-row">
                                  <div className="installment-row-num tabular-nums">
                                    <span>#{idx + 1}</span>
                                    {isSettled && (
                                      <span
                                        className={`perf-pay-pill ${PAYMENT_STATUS_META[row.paymentStatus!].toneClass}`}
                                      >
                                        {PAYMENT_STATUS_META[row.paymentStatus!].label}
                                      </span>
                                    )}
                                  </div>
                                  <div className="installment-row-field installment-row-date">
                                    <label htmlFor={dateFieldId}>תאריך</label>
                                    <input
                                      id={dateFieldId}
                                      name={`installment_due_date_${idx}`}
                                      type="date"
                                      dir="ltr"
                                      required
                                      value={row.dueDate}
                                      onChange={(e) => {
                                        const val = e.target.value;
                                        setForm((prev) => ({
                                          ...prev,
                                          paymentInstallments: prev.paymentInstallments.map((it, i) =>
                                            i === idx ? { ...it, dueDate: val } : it,
                                          ),
                                        }));
                                        if (installmentsError) setInstallmentsError(null);
                                      }}
                                    />
                                  </div>
                                  <div className="installment-row-field installment-row-amount">
                                    <label htmlFor={amtFieldId}>סכום (₪)</label>
                                    <input
                                      id={amtFieldId}
                                      name={`installment_amount_${idx}`}
                                      type="text"
                                      dir="ltr"
                                      inputMode="decimal"
                                      placeholder="500"
                                      disabled={isSettled}
                                      title={
                                        isSettled
                                          ? "כדי לשנות סכום של תשלום שסומן כשולם, בטלי תחילה את סימון התשלום בלשונית ״תשלום ותזכורות״"
                                          : undefined
                                      }
                                      value={row.amountIls}
                                      onChange={(e) => {
                                        const val = e.target.value;
                                        setForm((prev) => ({
                                          ...prev,
                                          paymentInstallments: prev.paymentInstallments.map((it, i) =>
                                            i === idx ? { ...it, amountIls: val } : it,
                                          ),
                                        }));
                                        if (installmentsError) setInstallmentsError(null);
                                      }}
                                    />
                                  </div>
                                  <div className="installment-row-field installment-row-label">
                                    <label htmlFor={labelFieldId}>תיאור (אופציונלי)</label>
                                    <input
                                      id={labelFieldId}
                                      name={`installment_label_${idx}`}
                                      type="text"
                                      maxLength={120}
                                      placeholder="מקדמה / יתרה…"
                                      value={row.label}
                                      onChange={(e) => {
                                        const val = e.target.value;
                                        setForm((prev) => ({
                                          ...prev,
                                          paymentInstallments: prev.paymentInstallments.map((it, i) =>
                                            i === idx ? { ...it, label: val } : it,
                                          ),
                                        }));
                                      }}
                                    />
                                  </div>
                                  <button
                                    type="button"
                                    className="ghost compact-btn installment-remove-btn"
                                    disabled={form.paymentInstallments.length <= 2 || isSettled}
                                    aria-label={`הסר תשלום #${idx + 1}`}
                                    title={
                                      isSettled
                                        ? "לא ניתן למחוק תשלום שסומן כשולם"
                                        : form.paymentInstallments.length <= 2
                                          ? "נדרשים לפחות 2 תשלומים"
                                          : "הסר תשלום"
                                    }
                                    onClick={() => {
                                      setForm((prev) => ({
                                        ...prev,
                                        paymentInstallments: prev.paymentInstallments.filter(
                                          (_, i) => i !== idx,
                                        ),
                                      }));
                                      if (installmentsError) setInstallmentsError(null);
                                    }}
                                  >
                                    <Icon name="trash" size={14} />
                                  </button>
                                </div>
                              );
                            })}
                          </div>

                          <div className="installments-editor-footer">
                            <button
                              type="button"
                              className="ghost compact-btn"
                              disabled={form.paymentInstallments.length >= 24}
                              onClick={() => {
                                setForm((prev) => {
                                  const last = prev.paymentInstallments[prev.paymentInstallments.length - 1];
                                  const nextDate = last?.dueDate
                                    ? shiftIsoDateDays(last.dueDate, 30)
                                    : prev.eventDate.trim() || localTodayIso();
                                  const remaining =
                                    hasValidPrice && diffAgorot > 0 ? String(fromAgorot(diffAgorot)) : "";
                                  return {
                                    ...prev,
                                    paymentInstallments: [
                                      ...prev.paymentInstallments,
                                      {
                                        key: nextInstallmentDraftKey(),
                                        dueDate: nextDate,
                                        amountIls: remaining,
                                        label: "",
                                      },
                                    ],
                                  };
                                });
                                if (installmentsError) setInstallmentsError(null);
                              }}
                            >
                              <Icon name="plus" size={14} />
                              <span>הוסף תשלום</span>
                            </button>

                            <div
                              className={`installments-sum-summary tabular-nums ${
                                matchesPrice ? "is-matched" : "is-mismatch"
                              }`}
                            >
                              {matchesPrice ? (
                                <>
                                  <Icon name="check-circle" size={14} />
                                  <span>
                                    סה״כ תשלומים תואם למחיר האירוע ({fmtCurrencyIls(sumIls)})
                                  </span>
                                </>
                              ) : hasValidPrice ? (
                                <>
                                  <span>
                                    סה״כ תשלומים: {fmtCurrencyIls(sumIls)} מתוך{" "}
                                    {fmtCurrencyIls(parsedPrice)} (
                                    {diffAgorot > 0
                                      ? `חסרים ${fmtCurrencyIls(diffIls)}`
                                      : `עודף של ${fmtCurrencyIls(diffIls)}`}
                                    )
                                  </span>
                                </>
                              ) : (
                                <span>
                                  סה״כ תשלומים: {fmtCurrencyIls(sumIls)} — יש להזין מחיר אירוע זהה
                                </span>
                              )}
                            </div>
                          </div>

                          {!matchesPrice && (sumAgorot > 0 || (hasValidPrice && diffAgorot > 0)) && (
                            <div className="installments-quick-actions">
                              {sumAgorot > 0 && (
                                <button
                                  type="button"
                                  className="ghost compact-btn"
                                  onClick={() => {
                                    setForm((prev) => ({ ...prev, priceIls: String(sumIls) }));
                                    setPriceError(null);
                                    setInstallmentsError(null);
                                  }}
                                >
                                  עדכן מחיר אירוע ל-{fmtCurrencyIls(sumIls)}
                                </button>
                              )}
                              {hasValidPrice && diffAgorot > 0 && lastUnpaidIdx !== undefined && (
                                <button
                                  type="button"
                                  className="ghost compact-btn"
                                  onClick={() => {
                                    setForm((prev) => ({
                                      ...prev,
                                      paymentInstallments: prev.paymentInstallments.map((it, i) => {
                                        if (i !== lastUnpaidIdx) return it;
                                        const curr = Number(it.amountIls.trim());
                                        const baseAg =
                                          it.amountIls.trim() !== "" && Number.isFinite(curr) && curr > 0
                                            ? toAgorot(curr)
                                            : 0;
                                        return {
                                          ...it,
                                          amountIls: String(fromAgorot(baseAg + diffAgorot)),
                                        };
                                      }),
                                    }));
                                    setInstallmentsError(null);
                                  }}
                                >
                                  השלם יתרה ({fmtCurrencyIls(diffIls)}) לתשלום #{lastUnpaidIdx + 1}
                                </button>
                              )}
                            </div>
                          )}

                          {installmentsError && (
                            <span id={installmentsErrorId} className="field-error" role="alert">
                              {installmentsError}
                            </span>
                          )}
                        </fieldset>
                      );
                    })()}

                    <label htmlFor={locationInputId} className="wide">
                      <span>מיקום / קישור זום</span>
                      <input
                        id={locationInputId}
                        name="location"
                        type="text"
                        placeholder="סטודיו, אולם, כתובת או קישור זום…"
                        value={form.location}
                        onChange={(e) =>
                          setForm((prev) => ({ ...prev, location: e.target.value }))
                        }
                      />
                    </label>

                    <label htmlFor={productSelectId}>
                      <span>שירות</span>
                      <select
                        id={productSelectId}
                        name="product_key"
                        value={form.productKey}
                        onChange={(e) => {
                          productManuallyChosenRef.current = true;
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
                              : false;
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
                              recurrenceMode: nextSupportsRecurrence
                                ? prev.recurrenceMode
                                : "none",
                            };
                          });
                        }}
                      >
                        <option value="">אירוע כללי (ללא שיוך לשירות)</option>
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
                                {statusBusy ? "משחזר…" : "שחזר אירוע"}
                              </button>
                            ) : (
                              <button
                                type="button"
                                id="cancelPerformanceBtn"
                                className="ghost compact-btn perf-cancel-action-btn"
                                disabled={saving || deleting || statusBusy}
                                onClick={() => void handleCancelPerformance()}
                              >
                                {statusBusy ? "מבטל…" : "בטל אירוע"}
                              </button>
                            ))}
                        </div>
                        <span className="field-hint">
                          {isEditingSeriesOnwards
                            ? "לביטול אירוע בודד עברי ל״מפגש זה בלבד״. למחיקת המשך הסדרה השתמשי בכפתור ״מחק מפגש זה ואילך״."
                            : performance.status === "canceled"
                              ? "האירוע מסומן כמבוטל — ניתן לשחזר או למחוק אותו לצמיתות."
                              : previewStatus === "completed"
                                ? "המועד עבר — האירוע מסומן אוטומטית כ״התקיים״."
                                : "יתעדכן אוטומטית ל״התקיים״ לאחר סיום המועד."}
                        </span>
                      </div>
                    )}

                    {/* Recurring cadence option when product supports recurrence */}
                    {!isEditing && supportsRecurrence && (
                      <div className="wide recurring-toggle-box">
                        <div className="recurring-mode-header">
                          <span className="recurring-mode-label" id={recurrenceLabelId}>
                            תדירות מפגש
                          </span>
                          <div
                            className="series-scope-radios"
                            role="radiogroup"
                            aria-labelledby={recurrenceLabelId}
                          >
                            <label className="radio-pill">
                              <input
                                type="radio"
                                name="recurrence_mode"
                                value="none"
                                checked={form.recurrenceMode === "none"}
                                onChange={() =>
                                  setForm((prev) => ({
                                    ...prev,
                                    recurrenceMode: "none",
                                  }))
                                }
                              />
                              <span>חד-פעמי</span>
                            </label>
                            <label className="radio-pill">
                              <input
                                type="radio"
                                name="recurrence_mode"
                                value="weekly"
                                checked={form.recurrenceMode === "weekly"}
                                onChange={() =>
                                  setForm((prev) => ({
                                    ...prev,
                                    recurrenceMode: "weekly",
                                    paymentTerms:
                                      prev.paymentTerms === "specific_date" ||
                                      prev.paymentTerms === "installments"
                                        ? "same_day"
                                        : prev.paymentTerms,
                                  }))
                                }
                              />
                              <span>כל שבוע</span>
                            </label>
                            <label className="radio-pill">
                              <input
                                type="radio"
                                name="recurrence_mode"
                                value="biweekly"
                                checked={form.recurrenceMode === "biweekly"}
                                onChange={() =>
                                  setForm((prev) => ({
                                    ...prev,
                                    recurrenceMode: "biweekly",
                                    paymentTerms:
                                      prev.paymentTerms === "specific_date" ||
                                      prev.paymentTerms === "installments"
                                        ? "same_day"
                                        : prev.paymentTerms,
                                  }))
                                }
                              />
                              <span>פעם בשבועיים</span>
                            </label>
                          </div>
                        </div>
                        {isRecurringSelected && (
                          <>
                            <span className="field-hint">
                              {form.recurrenceMode === "biweekly"
                                ? "מפגש קבוע פעם בשבועיים באותו יום ושעה (מוצג 3 חודשים קדימה)"
                                : "מפגש קבוע כל שבוע באותו יום ושעה (מוצג 3 חודשים קדימה)"}
                            </span>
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
                          </>
                        )}
                      </div>
                    )}

                    <label htmlFor={notesId} className="wide">
                      <span>הערות</span>
                      <textarea
                        id={notesId}
                        name="notes"
                        rows={3}
                        placeholder="דגשים, ציוד נדרש, רפרטואר או הערות למפגש…"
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
                    <span
                      className={`pay-status-pill ${
                        liveInstallmentsSummary.isPartiallyPaid
                          ? "pay-tone-partial"
                          : paymentMeta.toneClass
                      }`}
                    >
                      {liveInstallmentsSummary.isPartiallyPaid
                        ? `שולם חלקית (${liveInstallmentsSummary.paidCount}/${liveInstallmentsSummary.totalCount} · ${fmtCurrencyIls(liveInstallmentsSummary.paidAmountIls)} מתוך ${fmtCurrencyIls(liveInstallmentsSummary.totalAmountIls)})`
                        : paymentMeta.label}
                      {!liveInstallmentsSummary.isPartiallyPaid &&
                      (form.paymentStatus === "paid" || form.paymentStatus === "partially_paid") &&
                      PAYMENT_SOURCE_LABELS[form.paymentSource]
                        ? ` · ${PAYMENT_SOURCE_LABELS[form.paymentSource]}`
                        : ""}
                    </span>
                    {!liveInstallmentsSummary.hasInstallments &&
                      form.paymentStatus === "partially_paid" &&
                      (() => {
                        const paidNow = getPaidAmountIls(performance);
                        const remainingNow = getRemainingBalanceIls(performance);
                        return (
                          <span className="perf-price-pill tabular-nums">
                            שולם {fmtCurrencyIls(paidNow)}
                            {performance.price_ils !== null
                              ? ` מתוך ${fmtCurrencyIls(performance.price_ils)}`
                              : ""}
                            {remainingNow !== null ? ` · יתרה ${fmtCurrencyIls(remainingNow)}` : ""}
                          </span>
                        );
                      })()}
                    <span className="perf-terms-pill tabular-nums">
                      תנאי תשלום: {PAYMENT_TERMS_LABELS[form.paymentTerms]}
                      {isDeferredTerms && paymentDueDatePreview && form.paymentTerms !== "installments"
                        ? ` · עד ${fmtDateFull(paymentDueDatePreview)}`
                        : ""}
                    </span>
                    {paidAt && (
                      <span className="muted-inline tabular-nums">
                        {form.paymentStatus === "partially_paid" ? "תשלום אחרון:" : "תאריך תשלום:"}{" "}
                        {fmtDateWithWeekday(paidAt)}
                      </span>
                    )}
                    {receiptBadgeLabel &&
                      !liveInstallmentsSummary.hasInstallments &&
                      (!performance.partial_payments || performance.partial_payments.length <= 1) && (
                        <span className="muted-inline tabular-nums">{receiptBadgeLabel}</span>
                      )}
                    {performance.payment_request_doc_id && (
                      <span className="show-pill show-pill-credit tabular-nums">
                        דרישת תשלום
                        {performance.payment_request_doc_number
                          ? ` #${performance.payment_request_doc_number}`
                          : ""}
                      </span>
                    )}
                    {isOpenPaymentStatus(form.paymentStatus) &&
                      !liveInstallmentsSummary.hasInstallments &&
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

                  {liveInstallmentsSummary.hasInstallments && liveInstallments.length > 0 && (
                    <div className="installments-payment-list">
                      {liveInstallments.map((inst, idx) => {
                        const instMeta = PAYMENT_STATUS_META[inst.payment_status];
                        const isInstBusy = installmentBusyId === inst.id || paymentBusy;
                        const todayStr = localTodayIso();
                        const isInstSnoozed =
                          inst.payment_status === "unpaid" &&
                          Boolean(inst.reminder_snoozed_until) &&
                          inst.reminder_snoozed_until! > todayStr;
                        const isInstOverdue =
                          inst.payment_status === "unpaid" &&
                          !isInstSnoozed &&
                          todayStr > inst.due_date;
                        const instReceipt =
                          inst.sumit_doc_number !== null
                            ? inst.sumit_doc_id !== null &&
                              inst.sumit_doc_id >= MANUAL_RECEIPT_DOC_ID_BASE
                              ? `קבלה ידנית #${inst.sumit_doc_number}`
                              : `קבלה #${inst.sumit_doc_number}`
                            : null;
                        return (
                          <div
                            key={inst.id}
                            className={`installment-payment-row${
                              isInstOverdue ? " is-overdue" : ""
                            }${inst.payment_status === "paid" ? " is-paid" : ""}`}
                          >
                            <div className="installment-payment-info">
                              <span className="installment-payment-index tabular-nums">
                                תשלום {idx + 1}/{liveInstallments.length}
                                {inst.label ? ` · ${inst.label}` : ""}
                              </span>
                              <span className="installment-payment-amount tabular-nums">
                                {fmtCurrencyIls(inst.amount_ils)}
                              </span>
                              <span className="installment-payment-date tabular-nums">
                                מועד: {fmtDateFull(inst.due_date)}
                              </span>
                              <span
                                className={`perf-pay-pill ${
                                  isInstOverdue ? "pay-tone-overdue" : instMeta.toneClass
                                }`}
                              >
                                {isInstOverdue ? "באיחור" : instMeta.label}
                                {inst.payment_status === "paid" &&
                                PAYMENT_SOURCE_LABELS[inst.payment_source]
                                  ? ` · ${PAYMENT_SOURCE_LABELS[inst.payment_source]}`
                                  : ""}
                              </span>
                              {inst.paid_at && (
                                <span className="muted-inline tabular-nums">
                                  שולם ב-{fmtDayMonth(inst.paid_at)}
                                </span>
                              )}
                              {instReceipt && (
                                <span className="muted-inline tabular-nums">{instReceipt}</span>
                              )}
                              {isInstSnoozed && (
                                <span className="perf-snoozed-pill tabular-nums">
                                  <span>נדחה עד {fmtDayMonth(inst.reminder_snoozed_until!)}</span>
                                  <button
                                    type="button"
                                    className="perf-snoozed-clear"
                                    disabled={isInstBusy}
                                    onClick={() => void handleInstallmentSnooze(inst, null)}
                                  >
                                    בטל
                                  </button>
                                </span>
                              )}
                            </div>

                            <div className="installment-payment-actions">
                              {inst.payment_status !== "paid" ? (
                                <button
                                  type="button"
                                  className="ghost compact-btn"
                                  disabled={isInstBusy}
                                  onClick={() =>
                                    void handleInstallmentPayment(inst, "paid", "manual")
                                  }
                                >
                                  <Icon name="check-circle" size={13} />
                                  <span>סמן כשולם</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="ghost compact-btn"
                                  disabled={isInstBusy}
                                  onClick={() =>
                                    void handleInstallmentPayment(inst, "unpaid", "none")
                                  }
                                >
                                  החזר לטרם שולם
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {!liveInstallmentsSummary.hasInstallments &&
                    performance.partial_payments &&
                    performance.partial_payments.length > 0 && (
                      <div className="partial-payments-box tabular-nums">
                        <div className="partial-payments-title">
                          קבלות ותשלומים ששויכו ({performance.partial_payments.length}):
                        </div>
                        <ul className="partial-payments-list">
                          {performance.partial_payments.map((entry) => {
                            const docLbl =
                              entry.doc_number !== null
                                ? `קבלה #${entry.doc_number}`
                                : entry.doc_id >= MANUAL_RECEIPT_DOC_ID_BASE
                                  ? "קבלה ידנית"
                                  : `קבלה #${entry.doc_id}`;
                            const srcLbl = PAYMENT_SOURCE_LABELS[entry.payment_source];
                            return (
                              <li key={entry.doc_id} className="partial-payment-item">
                                <span>
                                  <strong>{docLbl}</strong> · {fmtDateFull(entry.paid_at)}
                                  {srcLbl ? ` (${srcLbl})` : ""}
                                </span>
                                <strong>{fmtCurrencyIls(entry.amount_ils)}</strong>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    )}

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
                          <span>
                            {form.paymentStatus === "partially_paid"
                              ? "שלח קישור תשלום ליתרה בוואטסאפ"
                              : "שלח קישור תשלום בוואטסאפ"}
                          </span>
                        </button>
                        <button
                          type="button"
                          className="ghost compact-btn"
                          disabled={paymentBusy}
                          onClick={() => void handleQuickPayment("paid", "manual")}
                        >
                          <Icon name="check-circle" size={14} />
                          <span>
                            {liveInstallmentsSummary.hasInstallments
                              ? "סמן את כל התשלומים כשולמו"
                              : form.paymentStatus === "partially_paid"
                                ? "סמן יתרה כשולמה"
                                : "סמן כשולם"}
                          </span>
                        </button>
                        {onIssueSumitDocument && (
                          <>
                            <button
                              type="button"
                              className="btn-sumit-sm"
                              disabled={paymentBusy}
                              onClick={() => onIssueSumitDocument(performance, "payment_request")}
                            >
                              <Icon name="clipboard-list" size={14} />
                              <span>הפק דרישת תשלום (Sumit)</span>
                            </button>
                            <button
                              type="button"
                              className="ghost compact-btn"
                              disabled={paymentBusy}
                              onClick={() => onIssueSumitDocument(performance, "receipt")}
                            >
                              <Icon name="receipt" size={14} />
                              <span>הפק קבלה (Sumit)</span>
                            </button>
                          </>
                        )}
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
                      </>
                    ) : (
                      <>
                        {onIssueSumitDocument && !performance.sumit_doc_id && (
                          <button
                            type="button"
                            className="btn-sumit-sm"
                            disabled={paymentBusy}
                            onClick={() => onIssueSumitDocument(performance, "receipt")}
                          >
                            <Icon name="receipt" size={14} />
                            <span>הפק קבלה (Sumit)</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="ghost compact-btn"
                          disabled={paymentBusy}
                          onClick={() => void handleQuickPayment("unpaid", "none")}
                        >
                          {liveInstallmentsSummary.hasInstallments
                            ? "החזר את כל התשלומים לטרם שולם"
                            : "החזר לטרם שולם"}
                        </button>
                      </>
                    )}

                    {(supportsRecurrence || tracksMissingNext) &&
                      !performance.series_id &&
                      onScheduleNextLesson && (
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
                          <span>קבע מפגש הבא</span>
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
                    ? "מחק מפגש זה ואילך"
                    : isSeriesOccurrence
                      ? "מחק מפגש זה"
                      : "מחק אירוע"}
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
                : supportsRecurrence && isRecurringSelected
                  ? selectedPendingReceipt
                    ? "קבע סדרה ושייך קבלה"
                    : willConsumePrepaidCredit
                      ? "קבע סדרה (ניצול כרטיסייה)"
                      : form.recurrenceMode === "biweekly"
                        ? "קבע סדרה דו-שבועית"
                        : "קבע סדרה שבועית"
                  : selectedPendingReceipt
                    ? "קבע אירוע ושייך קבלה"
                    : willConsumePrepaidCredit
                      ? "קבע אירוע (ניצול כרטיסייה)"
                      : "קבע אירוע"}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
