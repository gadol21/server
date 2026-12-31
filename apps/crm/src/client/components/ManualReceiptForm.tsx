import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import {
  getPaidAmountIls,
  getRemainingBalanceIls,
  roundIls,
} from "../../shared/paymentBalance.js";
import {
  assessReceiptEventsAmountMismatch,
  MANUAL_PAYMENT_METHOD_LABELS,
  sliceReceiptEventsForDisplay,
  sortEventsForReceiptMatching,
  suggestDeterministicManualReceiptMatch,
} from "../../shared/pendingReceipts.js";
import {
  MANUAL_PAYMENT_METHODS,
  type Customer,
  type ManualPaymentMethod,
  type ManualReceiptSuggestionResponse,
  type Performance,
} from "../../shared/types.js";
import { fmtCurrencyIls, fmtDateFull, localTodayIso } from "../dateUtils.js";
import { formatPaymentTermsBadge, isDeferredPaymentTerms } from "../performanceLabels.js";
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
  installment_id?: number | null;
  partial_payment?: boolean;
  bundle_lesson_count: number | null;
  sheet_title?: string;
}

export interface ManualReceiptSuggestPayload {
  doc_date: string;
  amount_ils: number;
  customer_id: number | null;
  customer_name: string;
  description: string;
  payment_method: ManualPaymentMethod;
}

export interface ManualReceiptFormProps {
  customers: readonly Customer[];
  openUnpaidEvents: readonly Performance[];
  incomeSheetConfigured: boolean;
  geminiConfigured?: boolean;
  prefill?: ManualReceiptPrefill | null;
  submitting: boolean;
  onCancel: () => void;
  onSubmit: (payload: ManualReceiptSubmitPayload) => Promise<void>;
  onSuggest?: (payload: ManualReceiptSuggestPayload) => Promise<ManualReceiptSuggestionResponse>;
}

const SUGGESTION_CONFIDENCE_LABELS: Record<"high" | "medium" | "low", string> = {
  high: "ביטחון גבוה",
  medium: "ביטחון בינוני",
  low: "בדיקה ידנית",
};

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
  geminiConfigured = false,
  prefill,
  submitting,
  onCancel,
  onSubmit,
  onSuggest,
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
  const [installmentId, setInstallmentId] = useState<number | null>(null);
  const [partialPayment, setPartialPayment] = useState<boolean>(false);
  const [bundleCount, setBundleCount] = useState<string>("3");
  const [sheetTitle, setSheetTitle] = useState<string>("");
  const [eventSearch, setEventSearch] = useState<string>("");
  const [showAllEvents, setShowAllEvents] = useState<boolean>(false);

  const [suggesting, setSuggesting] = useState<boolean>(false);
  const [suggestionResult, setSuggestionResult] = useState<ManualReceiptSuggestionResponse | null>(
    null,
  );
  const [suggestionError, setSuggestionError] = useState<string | null>(null);

  const autoMatchedKeyRef = useRef<string | null>(null);
  const selectionAutoAppliedRef = useRef<boolean>(false);
  const userTouchedSelectionRef = useRef<boolean>(Boolean(prefill?.performanceIds?.length));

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
    setInstallmentId(null);
    setPartialPayment(false);
    autoMatchedKeyRef.current = null;
    selectionAutoAppliedRef.current = false;
    userTouchedSelectionRef.current = Boolean(prefill.performanceIds?.length);
    setShowAllEvents(false);
    setSuggestionResult(null);
    setSuggestionError(null);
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

  const referenceDateIso = useMemo(
    () => (/^\d{4}-\d{2}-\d{2}$/.test(docDate.trim()) ? docDate.trim() : localTodayIso()),
    [docDate],
  );

  const candidateEvents = useMemo(() => {
    const base = customerId
      ? openUnpaidEvents.filter((e) => e.customer_id === customerId)
      : openUnpaidEvents;
    return sortEventsForReceiptMatching(base);
  }, [customerId, openUnpaidEvents]);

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
  const { visible: visibleEvents, hiddenCount: hiddenFutureCount } = useMemo(
    () =>
      sliceReceiptEventsForDisplay(searchedEvents, {
        referenceDateIso,
        showAll: showAllEvents || Boolean(evSearch),
        minVisible: 25,
        minFutureBuffer: 5,
      }),
    [evSearch, referenceDateIso, searchedEvents, showAllEvents],
  );
  const showEventSearch = candidateEvents.length > 6;

  const parsedAmountIls = useMemo(() => parsePositiveAmount(amountRaw), [amountRaw]);
  const hasValidDocDate = /^\d{4}-\d{2}-\d{2}$/.test(docDate.trim());
  const hasDeterministicInputs =
    hasValidDocDate && parsedAmountIls !== null && !isExternalCustomer && customerId !== null;

  const deterministicMatch = useMemo(() => {
    if (!hasDeterministicInputs || parsedAmountIls === null) return null;
    return suggestDeterministicManualReceiptMatch(
      {
        doc_date: docDate.trim(),
        amount_ils: parsedAmountIls,
        customer_id: customerId,
        customer_name: resolvedCustomerName,
        description: description.trim(),
      },
      customers,
      openUnpaidEvents,
    );
  }, [
    customers,
    customerId,
    description,
    docDate,
    hasDeterministicInputs,
    openUnpaidEvents,
    parsedAmountIls,
    resolvedCustomerName,
  ]);

  const deterministicAutoApplies =
    deterministicMatch !== null && (deterministicMatch.confidence === "high" || !geminiConfigured);

  const autoMatchKey = `${action}|${docDate.trim()}|${parsedAmountIls ?? ""}|${isExternalCustomer ? `ext:${externalCustomerName.trim()}` : `cid:${customerId ?? ""}`}|${description.trim()}`;

  useEffect(() => {
    if (autoMatchKey === autoMatchedKeyRef.current) return;
    autoMatchedKeyRef.current = autoMatchKey;

    if (action !== "match_events" || userTouchedSelectionRef.current) return;

    if (!hasDeterministicInputs) {
      if (selectionAutoAppliedRef.current) {
        setPerformanceIds([]);
        setInstallmentId(null);
        selectionAutoAppliedRef.current = false;
      }
      return;
    }

    if (deterministicAutoApplies && deterministicMatch) {
      const validIds = new Set(openUnpaidEvents.map((ev) => ev.id));
      const matchedIds = deterministicMatch.performance_ids.filter((id) => validIds.has(id));
      setPerformanceIds(matchedIds);
      setInstallmentId(deterministicMatch.installment_id ?? null);
      setPartialPayment(false);
      selectionAutoAppliedRef.current = true;
      setAssignmentError(null);
      setSuggestionError(null);
      setSuggestionResult({ suggestion: deterministicMatch, source: "deterministic" });
      return;
    }

    if (selectionAutoAppliedRef.current) {
      setPerformanceIds([]);
      setInstallmentId(null);
      setPartialPayment(false);
      selectionAutoAppliedRef.current = false;
    }
    setSuggestionResult((prev) => (prev?.source === "deterministic" ? null : prev));
  }, [
    action,
    autoMatchKey,
    deterministicAutoApplies,
    deterministicMatch,
    hasDeterministicInputs,
    openUnpaidEvents,
  ]);

  const showAiSuggestButton =
    Boolean(onSuggest) &&
    geminiConfigured &&
    hasValidDocDate &&
    parsedAmountIls !== null &&
    (customerId !== null || resolvedCustomerName.length > 0 || description.trim().length > 0) &&
    !deterministicAutoApplies &&
    !(suggestionResult?.source === "ai" && suggestionResult.suggestion !== null);

  const selectedEvents = useMemo(() => {
    const idSet = new Set(performanceIds);
    return candidateEvents.filter((ev) => idSet.has(ev.id));
  }, [candidateEvents, performanceIds]);
  const selectedTotalIls = useMemo(
    () => selectedEvents.reduce((sum, ev) => sum + (getRemainingBalanceIls(ev) ?? 0), 0),
    [selectedEvents],
  );
  const selectedHasPrices = useMemo(
    () => selectedEvents.some((ev) => ev.price_ils !== null && ev.price_ils > 0),
    [selectedEvents],
  );
  const selectedMatchesReceipt =
    parsedAmountIls !== null &&
    selectedEvents.length > 0 &&
    selectedHasPrices &&
    Math.abs(selectedTotalIls - parsedAmountIls) <= 0.5;
  const singleSelectedEvent =
    action === "match_events" && selectedEvents.length === 1 ? selectedEvents[0]! : null;
  const singleSelectedRemaining = singleSelectedEvent
    ? getRemainingBalanceIls(singleSelectedEvent)
    : null;
  const selectableInstallments = useMemo(() => {
    if (
      !singleSelectedEvent ||
      singleSelectedEvent.payment_terms !== "installments" ||
      !singleSelectedEvent.payment_installments ||
      singleSelectedEvent.payment_installments.length === 0
    ) {
      return [];
    }
    return singleSelectedEvent.payment_installments.filter(
      (inst) => inst.payment_status === "unpaid",
    );
  }, [singleSelectedEvent]);
  const isInstallmentsEvent =
    singleSelectedEvent?.payment_terms === "installments" &&
    Boolean(singleSelectedEvent.payment_installments?.length);
  const canChooseInstallment = isInstallmentsEvent && selectableInstallments.length > 1;
  const activeInstallment = useMemo(
    () =>
      canChooseInstallment && installmentId !== null
        ? selectableInstallments.find((inst) => inst.id === installmentId) ?? null
        : null,
    [canChooseInstallment, installmentId, selectableInstallments],
  );
  const canChoosePartialPayment =
    singleSelectedEvent !== null &&
    !isInstallmentsEvent &&
    parsedAmountIls !== null &&
    parsedAmountIls > 0 &&
    (singleSelectedRemaining === null || parsedAmountIls < singleSelectedRemaining - 0.5);
  const projectedRemainingAfterPartial =
    singleSelectedRemaining !== null && parsedAmountIls !== null
      ? roundIls(Math.max(0, singleSelectedRemaining - parsedAmountIls))
      : null;

  const clearSuggestionFeedback = () => {
    if (suggestionResult) setSuggestionResult(null);
    if (suggestionError) setSuggestionError(null);
  };

  const handleCustomerChange = (customer: Customer | null) => {
    setIsExternalCustomer(false);
    setExternalCustomerName("");
    setCustomerId(customer ? customer.id : null);
    setPerformanceIds([]);
    setInstallmentId(null);
    setPartialPayment(false);
    selectionAutoAppliedRef.current = false;
    userTouchedSelectionRef.current = false;
    setShowAllEvents(false);
    setCustomerError(null);
    setAssignmentError(null);
    clearSuggestionFeedback();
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
    setInstallmentId(null);
    setPartialPayment(false);
    selectionAutoAppliedRef.current = false;
    userTouchedSelectionRef.current = false;
    setShowAllEvents(false);
    setCustomerError(null);
    setAssignmentError(null);
    clearSuggestionFeedback();
    if (action === "match_events" || action === "prepaid_bundle") {
      setAction(incomeSheetConfigured ? "append_sheet" : "pending");
    }
    queueMicrotask(() => externalNameRef.current?.focus());
  };

  const switchToCrmCustomer = () => {
    setIsExternalCustomer(false);
    setExternalCustomerName("");
    selectionAutoAppliedRef.current = false;
    userTouchedSelectionRef.current = false;
    setCustomerError(null);
    setAssignmentError(null);
    clearSuggestionFeedback();
    queueMicrotask(() => customerComboboxRef.current?.focus());
  };

  const handleToggleEvent = (ev: Performance) => {
    setAssignmentError(null);
    selectionAutoAppliedRef.current = false;
    userTouchedSelectionRef.current = true;
    const exists = performanceIds.includes(ev.id);
    const nextIds = exists
      ? performanceIds.filter((id) => id !== ev.id)
      : [...performanceIds, ev.id];
    setPerformanceIds(nextIds);
    if (nextIds.length !== 1) {
      setPartialPayment(false);
      setInstallmentId(null);
    } else {
      const onlyEv = openUnpaidEvents.find((item) => item.id === nextIds[0]);
      if (
        onlyEv &&
        onlyEv.payment_terms === "installments" &&
        onlyEv.payment_installments &&
        parsedAmountIls !== null
      ) {
        const unpaid = onlyEv.payment_installments.filter((i) => i.payment_status === "unpaid");
        const matched = unpaid.filter((i) => Math.abs(i.amount_ils - parsedAmountIls) <= 0.5);
        setInstallmentId(matched.length >= 1 ? matched[0]!.id : null);
        setPartialPayment(false);
      } else {
        setInstallmentId(null);
      }
    }

    if (!exists) {
      if (!customerId) {
        setIsExternalCustomer(false);
        setExternalCustomerName("");
        setCustomerId(ev.customer_id);
        setCustomerError(null);
      }
      if (!amountRaw.trim()) {
        const selectedSum = openUnpaidEvents
          .filter((item) => nextIds.includes(item.id))
          .reduce((acc, item) => acc + (getRemainingBalanceIls(item) ?? 0), 0);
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
      : "יש לבחור לקוח מהרשימה (או ללחוץ על 'לקוח חיצוני' להזנת שם חופשי)";
  };

  const handleSuggest = async () => {
    if (!onSuggest || suggesting || submitting) return;

    const dErr = validateDate(docDate);
    const aErr = validateAmount(amountRaw);
    setDateError(dErr);
    setAmountError(aErr);
    setSuggestionError(null);
    setAssignmentError(null);

    if (dErr) {
      dateRef.current?.focus();
      return;
    }
    if (aErr) {
      amountRef.current?.focus();
      return;
    }
    if (!customerId && !resolvedCustomerName && !description.trim()) {
      setCustomerError("יש לבחור לקוח או להזין שם/תיאור לפני חיפוש התאמה עם AI");
      if (isExternalCustomer) {
        externalNameRef.current?.focus();
      } else {
        customerComboboxRef.current?.focus();
      }
      return;
    }

    const amountIls = parsePositiveAmount(amountRaw)!;
    setSuggesting(true);
    try {
      const res = await onSuggest({
        doc_date: docDate.trim(),
        amount_ils: amountIls,
        customer_id: isExternalCustomer ? null : customerId,
        customer_name: resolvedCustomerName,
        description: description.trim(),
        payment_method: paymentMethod,
      });
      setSuggestionResult(res);

      const sug = res.suggestion;
      if (sug) {
        const validEventIds = new Set(openUnpaidEvents.map((ev) => ev.id));
        const filteredPerfIds = sug.performance_ids.filter((id) => validEventIds.has(id));

        if (sug.customer_id !== null && customers.some((c) => c.id === sug.customer_id)) {
          setIsExternalCustomer(false);
          setExternalCustomerName("");
          setCustomerId(sug.customer_id);
          setCustomerError(null);
        }

        if (
          sug.action === "match_events" ||
          sug.action === "prepaid_bundle" ||
          sug.action === "append_sheet"
        ) {
          setAction(sug.action);
        }

        if (sug.action === "match_events" || sug.action === "prepaid_bundle") {
          setPerformanceIds(filteredPerfIds);
          setInstallmentId(sug.action === "match_events" ? sug.installment_id ?? null : null);
          setPartialPayment(false);
          selectionAutoAppliedRef.current = true;
          userTouchedSelectionRef.current = false;
        } else {
          setPerformanceIds([]);
          setInstallmentId(null);
          setPartialPayment(false);
          selectionAutoAppliedRef.current = false;
          userTouchedSelectionRef.current = false;
        }

        if (sug.action === "prepaid_bundle" && sug.bundle_lesson_count) {
          setBundleCount(String(Math.max(1, Math.min(100, sug.bundle_lesson_count))));
        }

        if (sug.sheet_title && sug.sheet_title.trim()) {
          setSheetTitle(sug.sheet_title.trim());
        }
      }
    } catch (err) {
      setSuggestionResult(null);
      setSuggestionError(err instanceof Error ? err.message : "חיפוש התאמה עם AI נכשל");
    } finally {
      setSuggesting(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting || suggesting) return;

    const dErr = validateDate(docDate);
    const aErr = validateAmount(amountRaw);
    const nErr = validateDocNumber(docNumberRaw);
    const cErr = validateCustomer();
    let assignErr: string | null = null;
    if (action === "match_events" && performanceIds.length === 0) {
      assignErr = "יש לבחור לפחות אירוע אחד להתאמה (או לבחור פעולה אחרת)";
    } else if (action === "prepaid_bundle" && !customerId) {
      assignErr = "יש לבחור לקוח מהמערכת עבור כרטיסייה";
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
      installment_id:
        action === "match_events" && performanceIds.length === 1 && activeInstallment
          ? activeInstallment.id
          : null,
      partial_payment:
        action === "match_events" && performanceIds.length === 1 && canChoosePartialPayment
          ? partialPayment
          : false,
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
    return assessReceiptEventsAmountMismatch(parsedAmountIls, selected);
  }, [action, openUnpaidEvents, parsedAmountIls, performanceIds]);

  const controlsDisabled = submitting || suggesting;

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
              disabled={controlsDisabled}
              aria-invalid={dateError ? "true" : "false"}
              aria-describedby={dateError ? dateErrorId : undefined}
              value={docDate}
              onChange={(e) => {
                setDocDate(e.target.value);
                if (dateError) setDateError(null);
                clearSuggestionFeedback();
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
              disabled={controlsDisabled}
              aria-invalid={amountError ? "true" : "false"}
              aria-describedby={amountError ? amountErrorId : undefined}
              value={amountRaw}
              onChange={(e) => {
                setAmountRaw(e.target.value);
                if (amountError) setAmountError(null);
                clearSuggestionFeedback();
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
              disabled={controlsDisabled}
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
                  disabled={controlsDisabled}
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
                  disabled={controlsDisabled}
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
                disabled={controlsDisabled}
                aria-invalid={customerError ? "true" : "false"}
                aria-describedby={customerError ? customerErrorId : undefined}
                value={externalCustomerName}
                onChange={(e) => {
                  setExternalCustomerName(e.target.value);
                  if (customerError) setCustomerError(null);
                  clearSuggestionFeedback();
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
              label="לקוח *"
              placeholder="חיפוש ובחירת לקוח (מסנן את האירועים למטה)…"
              priorityCustomerIds={priorityCustomerIds}
              disabled={controlsDisabled}
              onChange={handleCustomerChange}
              trailingSlot={
                <button
                  type="button"
                  className="ghost btn-sm"
                  disabled={controlsDisabled}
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
            placeholder="למשל: תשלום במזומן עבור אירוע · פנקס קבלות"
            disabled={controlsDisabled}
            value={description}
            onChange={(e) => {
              setDescription(e.target.value);
              clearSuggestionFeedback();
            }}
          />
        </div>
      </fieldset>

      <fieldset className="manual-receipt-section">
        <legend>שיוך הקבלה</legend>

        <div className="manual-receipt-assign-bar">
          <div className="sumit-action-radios" role="radiogroup" aria-label="שיוך הקבלה הידנית">
            {(
              [
                ["match_events", "התאם לאירועים"],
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
                  disabled={controlsDisabled}
                  onChange={() => {
                    setAction(val);
                    if (val !== "match_events") {
                      setPartialPayment(false);
                      setInstallmentId(null);
                    }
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

          {showAiSuggestButton && (
            <button
              type="button"
              id="suggestManualReceiptBtn"
              className="ghost btn-sm"
              disabled={controlsDisabled}
              onClick={() => void handleSuggest()}
              title="לא נמצאה התאמה מדויקת אוטומטית — הפעל הצעת AI לפי תאריך, סכום, לקוח ותיאור"
            >
              <Icon name="sparkles" size={14} />
              <span>{suggesting ? "מחפש התאמה עם AI…" : "הצע התאמה עם AI"}</span>
            </button>
          )}
        </div>

        {suggestionError && (
          <div className="manual-field-error" role="alert">
            {suggestionError}
          </div>
        )}

        {suggestionResult && (
          <div className="sumit-ai-box" role="status" aria-live="polite">
            {suggestionResult.suggestion ? (
              <>
                <span className="sumit-ai-badge">
                  {suggestionResult.source === "ai" ? "הצעת AI" : "התאמה אוטומטית"} ·{" "}
                  {SUGGESTION_CONFIDENCE_LABELS[suggestionResult.suggestion.confidence]}
                </span>
                <span>{suggestionResult.suggestion.reason || "הוצעה התאמה לקבלה."}</span>
              </>
            ) : (
              <>
                <span className="sumit-ai-badge">ללא התאמה אוטומטית</span>
                <span>
                  {suggestionResult.warning
                    ? `לא ניתן להשלים הצעת AI (${suggestionResult.warning}) — ניתן לבחור אירועים ידנית למטה.`
                    : "לא נמצאה התאמה אוטומטית חד-משמעית — ניתן לבחור אירועים ידנית למטה."}
                </span>
              </>
            )}
          </div>
        )}

        {action === "prepaid_bundle" && (
          <div className="manual-receipt-bundle-row">
            <div className="sumit-field-stack">
              <label htmlFor={bundleInputId}>מספר אירועים בכרטיסייה</label>
              <input
                id={bundleInputId}
                name="bundle_lesson_count"
                type="text"
                inputMode="numeric"
                dir="ltr"
                disabled={controlsDisabled}
                value={bundleCount}
                onChange={(e) => setBundleCount(e.target.value)}
              />
            </div>
          </div>
        )}

        {(action === "match_events" || action === "prepaid_bundle") &&
          (candidateEvents.length > 0 ? (
            <div className="sumit-event-checklist">
              <div className="sumit-checklist-header">
                <span className="field-hint">
                  {action === "prepaid_bundle"
                    ? selectedCustomer
                      ? `אירועים פתוחים של ${selectedCustomer.full_name} שיסומנו כשולמו (היתרה תישמר כקרדיט):`
                      : "אירועים שכבר נקבעו ויסומנו כשולמו (היתרה תישמר כקרדיט):"
                    : selectedCustomer
                      ? `אירועים פתוחים של ${selectedCustomer.full_name} לפי תאריך (אירועים שחלפו קודם):`
                      : "בחר/י לקוח למעלה לסינון לפי לקוח, או סמני אירוע פתוח מהרשימה:"}
                </span>
                {action === "match_events" && performanceIds.length > 0 && (
                  <div className="sumit-checklist-quick-actions">
                    <button
                      type="button"
                      className="ghost compact-btn muted-btn"
                      disabled={controlsDisabled}
                      onClick={() => {
                        setPerformanceIds([]);
                        setInstallmentId(null);
                        setPartialPayment(false);
                        selectionAutoAppliedRef.current = false;
                        userTouchedSelectionRef.current = false;
                      }}
                    >
                      נקה בחירה
                    </button>
                  </div>
                )}
              </div>

              {action === "match_events" && selectedEvents.length > 0 && (
                <div
                  className={`sumit-selected-summary tabular-nums${selectedMatchesReceipt ? " is-exact" : ""}`}
                  role="status"
                >
                  <span>
                    {selectedEvents.length === 1
                      ? "נבחר אירוע 1"
                      : `נבחרו ${selectedEvents.length} אירועים`}
                    {selectedHasPrices
                      ? ` · ${selectedEvents.some((ev) => ev.payment_status === "partially_paid") ? "יתרה פתוחה" : "סה״כ"} ${fmtCurrencyIls(selectedTotalIls)}`
                      : ""}
                  </span>
                  {selectedMatchesReceipt && (
                    <span className="sumit-match-ok">תואם לסכום הקבלה ✓</span>
                  )}
                </div>
              )}

              {showEventSearch && (
                <div className="sumit-checklist-search">
                  <Icon name="search" size={13} />
                  <input
                    type="search"
                    placeholder="סנן אירועים לפי שם, תאריך או סכום…"
                    aria-label="סינון רשימת אירועים פתוחים"
                    value={eventSearch}
                    onChange={(e) => setEventSearch(e.target.value)}
                  />
                </div>
              )}

              {visibleEvents.length === 0 ? (
                <p className="field-hint">לא נמצאו אירועים תואמים לסינון.</p>
              ) : (
                <div className="sumit-event-checklist-rows">
                  {visibleEvents.map((ev) => {
                    const isFuture = ev.event_date > referenceDateIso;
                    const isPartial = ev.payment_status === "partially_paid";
                    const paid = getPaidAmountIls(ev);
                    const remaining = getRemainingBalanceIls(ev);
                    return (
                      <label key={ev.id} className="check-row">
                        <input
                          type="checkbox"
                          disabled={controlsDisabled}
                          checked={performanceIds.includes(ev.id)}
                          onChange={() => handleToggleEvent(ev)}
                        />
                        <span className="tabular-nums">
                          {ev.customer_name} · {fmtDateFull(ev.event_date)}
                          {ev.event_time ? ` ${ev.event_time}` : ""}
                          {isPartial
                            ? remaining !== null
                              ? ` · יתרה ${fmtCurrencyIls(remaining)} (שולם ${fmtCurrencyIls(paid)} מתוך ${fmtCurrencyIls(ev.price_ils ?? 0)})`
                              : ` · שולם ${fmtCurrencyIls(paid)}`
                            : ev.price_ils !== null
                              ? ` · ${fmtCurrencyIls(ev.price_ils)}`
                              : ""}
                          {isPartial && (
                            <span className="perf-pay-pill pay-tone-partial sumit-partial-tag">
                              שולם חלקית
                            </span>
                          )}
                          {isDeferredPaymentTerms(ev.payment_terms) && (
                            <span className="perf-terms-pill sumit-terms-tag">
                              {formatPaymentTermsBadge(ev)}
                            </span>
                          )}
                          {isFuture && <span className="sumit-future-tag">עתידי</span>}
                        </span>
                      </label>
                    );
                  })}
                  {hiddenFutureCount > 0 && (
                    <button
                      type="button"
                      className="ghost compact-btn sumit-checklist-expand-btn"
                      disabled={controlsDisabled}
                      onClick={() => setShowAllEvents(true)}
                    >
                      הצג עוד {hiddenFutureCount} אירועים עתידיים
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <p className="field-hint">
              {action === "prepaid_bundle"
                ? `אין אירועים פתוחים כרגע${selectedCustomer ? ` עבור ${selectedCustomer.full_name}` : ""} — כל ${Math.max(1, Number.parseInt(bundleCount, 10) || 1)} הזיכויים יישמרו כיתרת כרטיסייה לאירועים הבאים.`
                : selectedCustomer
                  ? `אין אירועים פתוחים שטרם שולמו עבור ${selectedCustomer.full_name}. ניתן לבחור 'שורה חדשה באקסל' או 'שמור בממתינות'.`
                  : "אין אירועים פתוחים שטרם שולמו. ניתן לבחור 'שורה חדשה באקסל' או 'שמור בממתינות'."}
            </p>
          ))}

        {canChooseInstallment && singleSelectedEvent && (
          <fieldset className="sumit-partial-choice tabular-nums">
            <legend>האירוע פוצל לתשלומים מראש — לאיזה תשלום לשייך את הקבלה?</legend>
            <div className="sumit-partial-choice-options">
              {selectableInstallments.map((inst) => {
                const allInsts = singleSelectedEvent.payment_installments ?? selectableInstallments;
                const totalCount = allInsts.length;
                const instOrdinal = Math.max(1, allInsts.findIndex((x) => x.id === inst.id) + 1);
                const isSelected = activeInstallment?.id === inst.id;
                const remainingAfter =
                  singleSelectedRemaining !== null
                    ? roundIls(Math.max(0, singleSelectedRemaining - inst.amount_ils))
                    : null;
                return (
                  <label
                    key={inst.id}
                    className={`sumit-partial-option${isSelected ? " is-selected" : ""}`}
                  >
                    <input
                      type="radio"
                      name="manual_installment_mode"
                      checked={isSelected}
                      disabled={controlsDisabled}
                      onChange={() => {
                        setInstallmentId(inst.id);
                        setPartialPayment(false);
                      }}
                    />
                    <span className="sumit-partial-option-body">
                      <strong>
                        תשלום {instOrdinal}/{totalCount}
                        {inst.label ? ` — ${inst.label}` : ""} · {fmtCurrencyIls(inst.amount_ils)}{" "}
                        (יעד {fmtDateFull(inst.due_date)})
                      </strong>
                      <span className="field-hint">
                        {remainingAfter !== null && remainingAfter > 0.01
                          ? `יסמן תשלום זה כשולם (תישאר יתרה ${fmtCurrencyIls(remainingAfter)}) ויעדכן את שורת התשלום באקסל.`
                          : "יסמן תשלום זה כשולם ויסגור את האירוע במלואו."}
                      </span>
                    </span>
                  </label>
                );
              })}
              <label
                className={`sumit-partial-option${activeInstallment === null ? " is-selected" : ""}`}
              >
                <input
                  type="radio"
                  name="manual_installment_mode"
                  checked={activeInstallment === null}
                  disabled={controlsDisabled}
                  onChange={() => {
                    setInstallmentId(null);
                    setPartialPayment(false);
                  }}
                />
                <span className="sumit-partial-option-body">
                  <strong>
                    סגור את כל היתרה הפתוחה ({selectableInstallments.length} תשלומים
                    {singleSelectedRemaining !== null
                      ? ` · ${fmtCurrencyIls(singleSelectedRemaining)}`
                      : ""}
                    )
                  </strong>
                  <span className="field-hint">
                    יסמן את כל התשלומים הפתוחים כשולמו במלואם
                    {parsedAmountIls !== null ? ` (${fmtCurrencyIls(parsedAmountIls)})` : ""}.
                  </span>
                </span>
              </label>
            </div>
          </fieldset>
        )}

        {canChoosePartialPayment && parsedAmountIls !== null && (
          <fieldset className="sumit-partial-choice tabular-nums">
            <legend>
              {singleSelectedRemaining !== null
                ? `סכום הקבלה (${fmtCurrencyIls(parsedAmountIls)}) נמוך מהיתרה הפתוחה (${fmtCurrencyIls(singleSelectedRemaining)}) — כיצד לשייך?`
                : "אופן שיוך הקבלה לאירוע"}
            </legend>
            <div className="sumit-partial-choice-options">
              <label className={`sumit-partial-option${partialPayment ? " is-selected" : ""}`}>
                <input
                  type="radio"
                  name="manual_partial_mode"
                  checked={partialPayment}
                  disabled={controlsDisabled}
                  onChange={() => setPartialPayment(true)}
                />
                <span className="sumit-partial-option-body">
                  <strong>תשלום חלקי (מקדמה / תשלום ראשון)</strong>
                  <span className="field-hint">
                    {projectedRemainingAfterPartial !== null
                      ? `יסמן כשולם חלקית, יפחית ${fmtCurrencyIls(parsedAmountIls)} (תישאר יתרה ${fmtCurrencyIls(projectedRemainingAfterPartial)}), ויפצל את שורת ה״טרם״ באקסל לשתיים.`
                      : `יסמן כשולם חלקית ויוסיף שורה משולמת של ${fmtCurrencyIls(parsedAmountIls)} באקסל לצד שורת ה״טרם״.`}
                  </span>
                </span>
              </label>
              <label className={`sumit-partial-option${!partialPayment ? " is-selected" : ""}`}>
                <input
                  type="radio"
                  name="manual_partial_mode"
                  checked={!partialPayment}
                  disabled={controlsDisabled}
                  onChange={() => setPartialPayment(false)}
                />
                <span className="sumit-partial-option-body">
                  <strong>תשלום מלא (סגור יתרה)</strong>
                  <span className="field-hint">
                    יסמן את האירוע כשולם במלואו בסכום הקבלה ({fmtCurrencyIls(parsedAmountIls)}).
                  </span>
                </span>
              </label>
            </div>
          </fieldset>
        )}

        {action === "pending" && (
          <p className="field-hint">
            הקבלה תישמר תחת &quot;ממתינות לאישור&quot; עם הצעת התאמה אוטומטית (במידה וקיימת) ותוצע
            לשיוך גם בעת קביעת האירוע הבא של הלקוח.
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
              disabled={controlsDisabled}
              value={sheetTitle}
              onChange={(e) => setSheetTitle(e.target.value)}
            />
          </div>
        )}

        {activeInstallment && parsedAmountIls !== null ? (
          Math.abs(parsedAmountIls - activeInstallment.amount_ils) > 0.5 && (
            <div className="perf-pending-receipt-warn tabular-nums" role="status">
              <div className="perf-pending-receipt-warn-row">
                <Icon name="alert-triangle" size={14} />
                <span>
                  שים לב: סכום הקבלה ({fmtCurrencyIls(parsedAmountIls)}) שונה מסכום התשלום שנבחר (
                  {fmtCurrencyIls(activeInstallment.amount_ils)}). עדיין ניתן לשמור.
                </span>
              </div>
            </div>
          )
        ) : (
          amountMismatch &&
          !(canChoosePartialPayment && partialPayment) && (
            <div className="perf-pending-receipt-warn tabular-nums" role="status">
              <div className="perf-pending-receipt-warn-row">
                <Icon name="alert-triangle" size={14} />
                <span>
                  שים לב: סכום הקבלה ({fmtCurrencyIls(amountMismatch.receiptAmountIls)}) שונה{" "}
                  {amountMismatch.selectedCount === 1
                    ? `מהיתרה הפתוחה של האירוע שנבחר (${fmtCurrencyIls(amountMismatch.selectedSumIls)})`
                    : `מסכום ${amountMismatch.selectedCount} האירועים שנבחרו (${fmtCurrencyIls(amountMismatch.selectedSumIls)})`}
                  . עדיין ניתן לשמור.
                </span>
              </div>
            </div>
          )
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
              {activeInstallment && parsedAmountIls !== null ? (
                <>
                  יעודכן באקסל ההכנסות: שורת התשלום תסומן כשולמה —{" "}
                  <strong>{previewReceivedCell}</strong> ({fmtCurrencyIls(parsedAmountIls)}, קבלה:{" "}
                  <strong>כן</strong>)
                  {singleSelectedRemaining !== null &&
                  roundIls(Math.max(0, singleSelectedRemaining - activeInstallment.amount_ils)) > 0
                    ? ` · יתרת שאר התשלומים: ${fmtCurrencyIls(roundIls(Math.max(0, singleSelectedRemaining - activeInstallment.amount_ils)))}`
                    : ""}
                </>
              ) : canChoosePartialPayment && partialPayment && parsedAmountIls !== null ? (
                <>
                  יעודכן באקסל ההכנסות: שורת ה״טרם״ תתפצל — שורה משולמת{" "}
                  <strong>{previewReceivedCell}</strong> ({fmtCurrencyIls(parsedAmountIls)}, קבלה:{" "}
                  <strong>כן</strong>)
                  {projectedRemainingAfterPartial !== null
                    ? ` + שורת ״טרם״ ליתרה (${fmtCurrencyIls(projectedRemainingAfterPartial)})`
                    : " + שורת ״טרם״ ליתרה"}
                </>
              ) : (
                <>
                  יעודכן באקסל ההכנסות: התקבל <strong>{previewReceivedCell}</strong> · הנפקתי קבלה:{" "}
                  <strong>כן</strong>
                </>
              )}
            </span>
          </div>
        )}
      </fieldset>

      <div className="sumit-card-footer manual-receipt-footer">
        <button type="button" className="ghost" disabled={controlsDisabled} onClick={onCancel}>
          ביטול
        </button>
        <button
          type="submit"
          id="saveManualReceiptBtn"
          className="primary"
          disabled={controlsDisabled}
        >
          <Icon name="check-circle" size={15} />
          <span>{submitting ? "שומר קבלה…" : "שמור קבלה ידנית"}</span>
        </button>
      </div>
    </form>
  );
}
