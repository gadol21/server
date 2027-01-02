import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from "react";
import type {
  AppConfigProductSummary,
  Customer,
  Performance,
  SumitCustomerSummary,
  SumitCustomersResponse,
  SumitDocumentIssueResponse,
  SumitDocumentPreviewResponse,
  SumitIssueDocumentType,
  SumitLineMode,
  SumitPaymentMethod,
} from "../../shared/types.js";
import { api, getErrorMessage } from "../api.js";
import { fmtCurrencyIls, fmtDateFull, fmtDayMonth, localTodayIso } from "../dateUtils.js";
import { performanceTitle } from "../performanceLabels.js";
import { Icon } from "./Icon.js";
import { ModalDialog } from "./ModalDialog.js";
import { useToast } from "./Toast.js";

export interface SumitDocumentTarget {
  customerId: number;
  initialDocumentType: SumitIssueDocumentType;
  initialPerformanceIds: number[];
  candidatePerformances?: Performance[];
  month?: string;
}

export interface SumitDocumentDialogProps {
  target: SumitDocumentTarget | null;
  customers: readonly Customer[];
  performances: readonly Performance[];
  products: Record<string, AppConfigProductSummary>;
  onClose: () => void;
  onIssued: (result: SumitDocumentIssueResponse) => Promise<void>;
}

const PAYMENT_METHOD_LABELS: ReadonlyArray<{ value: SumitPaymentMethod; label: string }> = [
  { value: "bank_transfer", label: "העברה בנקאית" },
  { value: "bit_paybox", label: "ביט / פייבוקס" },
  { value: "cash", label: "מזומן" },
  { value: "credit_card", label: "כרטיס אשראי" },
  { value: "cheque", label: "צ׳ק" },
  { value: "other", label: "אחר" },
];

export function SumitDocumentDialog({
  target,
  customers,
  performances,
  products,
  onClose,
  onIssued,
}: SumitDocumentDialogProps) {
  const titleId = useId();
  const toast = useToast();

  const [documentType, setDocumentType] = useState<SumitIssueDocumentType>("payment_request");
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [lineMode, setLineMode] = useState<SumitLineMode>("per_event");
  const [paymentDate, setPaymentDate] = useState(localTodayIso());
  const [dueDate, setDueDate] = useState("");
  const [description, setDescription] = useState("");
  const [descriptionTouched, setDescriptionTouched] = useState(false);
  const [paymentRequestText, setPaymentRequestText] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<SumitPaymentMethod>("bank_transfer");
  const [paymentReference, setPaymentReference] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerIdNumber, setCustomerIdNumber] = useState("");
  const [selectedSumitCustomerId, setSelectedSumitCustomerId] = useState<number | null>(null);
  const [createNewSumitCustomer, setCreateNewSumitCustomer] = useState(false);
  const [editingSumitLink, setEditingSumitLink] = useState(false);
  const [sumitCustomers, setSumitCustomers] = useState<SumitCustomerSummary[]>([]);
  const [sumitCustomerQuery, setSumitCustomerQuery] = useState("");
  const [refreshingCustomers, setRefreshingCustomers] = useState(false);
  const [sendEmail, setSendEmail] = useState(true);
  const [emailAddress, setEmailAddress] = useState("");
  const [prepareWhatsapp, setPrepareWhatsapp] = useState(true);
  const [whatsappPhone, setWhatsappPhone] = useState("");
  const [asDraft, setAsDraft] = useState(false);
  const [confirmDuplicate, setConfirmDuplicate] = useState(false);

  const [preview, setPreview] = useState<SumitDocumentPreviewResponse | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [issuedResult, setIssuedResult] = useState<SumitDocumentIssueResponse | null>(null);
  const [whatsappTextDraft, setWhatsappTextDraft] = useState("");

  const customer = useMemo(
    () => (target ? customers.find((c) => c.id === target.customerId) ?? null : null),
    [customers, target],
  );

  // Build candidate events list: either explicitly provided or all non-canceled events for this customer
  const candidateEvents = useMemo(() => {
    if (!target) return [];
    const base =
      target.candidatePerformances && target.candidatePerformances.length > 0
        ? target.candidatePerformances
        : performances.filter((p) => p.customer_id === target.customerId && p.status !== "canceled");
    const byId = new Map<number, Performance>();
    for (const p of base) {
      if (p.status !== "canceled") byId.set(p.id, p);
    }
    for (const id of target.initialPerformanceIds) {
      if (!byId.has(id)) {
        const found = performances.find((p) => p.id === id);
        if (found) byId.set(found.id, found);
      }
    }
    return Array.from(byId.values()).sort(
      (a, b) =>
        a.event_date.localeCompare(b.event_date) ||
        (a.event_time ?? "").localeCompare(b.event_time ?? "") ||
        a.id - b.id,
    );
  }, [performances, target]);

  const loadSumitCustomers = useCallback(
    async (refresh: boolean) => {
      if (refresh) setRefreshingCustomers(true);
      try {
        const res = await api<SumitCustomersResponse>(
          "GET",
          `/api/sumit/customers${refresh ? "?refresh=true" : ""}`,
        );
        setSumitCustomers(res.customers ?? []);
        if (refresh) {
          toast(`סונכרנו ${res.customers.length} לקוחות מ-Sumit`, "success");
        }
      } catch (err) {
        if (refresh) {
          toast(getErrorMessage(err), "error");
        }
      } finally {
        if (refresh) setRefreshingCustomers(false);
      }
    },
    [toast],
  );

  // Reset state whenever dialog opens for a new target
  useEffect(() => {
    if (!target) {
      setPreview(null);
      setPreviewError(null);
      setIssuedResult(null);
      setSubmitting(false);
      setConfirmDuplicate(false);
      return;
    }

    const cust = customers.find((c) => c.id === target.customerId) ?? null;
    const defaultName =
      cust?.payer_name?.trim() || cust?.organization?.trim() || cust?.full_name?.trim() || "";
    const defaultEmail = cust?.payer_email?.trim() || cust?.email?.trim() || "";
    const defaultPhone = cust?.payer_phone?.trim() || cust?.phone?.trim() || "";
    const initialIds =
      target.initialPerformanceIds.length > 0
        ? target.initialPerformanceIds
        : candidateEvents.filter((p) => p.payment_status !== "paid").map((p) => p.id);

    setDocumentType(target.initialDocumentType);
    setSelectedIds(initialIds);
    setLineMode("per_event");
    setPaymentDate(localTodayIso());
    setDueDate("");
    setDescription("");
    setDescriptionTouched(false);
    setPaymentRequestText("");
    setPaymentMethod("bank_transfer");
    setPaymentReference("");
    setCustomerName(defaultName);
    setCustomerIdNumber(cust?.id_number?.trim() || "");
    setSelectedSumitCustomerId(cust?.sumit_customer_id ?? null);
    setCreateNewSumitCustomer(false);
    setEditingSumitLink(false);
    setSumitCustomerQuery("");
    setEmailAddress(defaultEmail);
    setSendEmail(Boolean(defaultEmail));
    setWhatsappPhone(defaultPhone);
    setPrepareWhatsapp(Boolean(defaultPhone));
    setAsDraft(false);
    setConfirmDuplicate(false);
    setPreview(null);
    setPreviewError(null);
    setSubmitError(null);
    setIssuedResult(null);
    setWhatsappTextDraft("");
    void loadSumitCustomers(false);
  }, [target]); // eslint-disable-line react-hooks/exhaustive-deps

  const refreshPreview = useCallback(async () => {
    if (!target) return;
    if (selectedIds.length === 0) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    setLoadingPreview(true);
    setPreviewError(null);
    try {
      const res = await api<SumitDocumentPreviewResponse>("POST", "/api/sumit/documents/preview", {
        document_type: documentType,
        customer_id: target.customerId,
        performance_ids: selectedIds,
        month: target.month,
        line_mode: lineMode,
        payment_date: documentType === "receipt" ? (paymentDate || undefined) : undefined,
        due_date: documentType === "payment_request" ? (dueDate || null) : null,
        description: descriptionTouched ? description : undefined,
        payment_request_text: documentType === "payment_request" ? paymentRequestText : undefined,
        payment_method: documentType === "receipt" ? paymentMethod : undefined,
        payment_reference: documentType === "receipt" ? paymentReference : undefined,
        send_email: asDraft ? false : sendEmail,
        email_address: emailAddress,
        prepare_whatsapp: asDraft ? false : prepareWhatsapp,
        whatsapp_phone: whatsappPhone,
        customer_name_override: customerName,
        customer_id_number_override: customerIdNumber,
        sumit_customer_id: selectedSumitCustomerId,
        create_new_sumit_customer: createNewSumitCustomer,
        as_draft: asDraft,
      });
      setPreview(res);
      if (!descriptionTouched) {
        setDescription(res.description);
      }
      if (documentType === "payment_request" && !dueDate && res.due_date) {
        setDueDate(res.due_date);
      }
    } catch (err) {
      setPreviewError(getErrorMessage(err));
    } finally {
      setLoadingPreview(false);
    }
  }, [
    asDraft,
    createNewSumitCustomer,
    customerIdNumber,
    customerName,
    description,
    descriptionTouched,
    documentType,
    dueDate,
    emailAddress,
    lineMode,
    paymentDate,
    paymentMethod,
    paymentReference,
    paymentRequestText,
    prepareWhatsapp,
    selectedIds,
    selectedSumitCustomerId,
    sendEmail,
    target,
    whatsappPhone,
  ]);

  useEffect(() => {
    if (!target || issuedResult) return;
    const timer = window.setTimeout(() => {
      void refreshPreview();
    }, 140);
    return () => window.clearTimeout(timer);
  }, [target, issuedResult, refreshPreview]);

  const handleRefreshSumitCustomers = async () => {
    await loadSumitCustomers(true);
    await refreshPreview();
  };

  const toggleEvent = (id: number) => {
    setConfirmDuplicate(false);
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const today = localTodayIso();
  const occurredCandidates = useMemo(
    () => candidateEvents.filter((p) => p.event_date <= today && p.payment_status !== "paid"),
    [candidateEvents, today],
  );
  const unpaidCandidates = useMemo(
    () => candidateEvents.filter((p) => p.payment_status !== "paid"),
    [candidateEvents],
  );

  const filteredSumitCustomers = useMemo(() => {
    const q = sumitCustomerQuery.trim().toLowerCase();
    if (!q) return sumitCustomers.slice(0, 8);
    return sumitCustomers
      .filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          (c.email ?? "").toLowerCase().includes(q) ||
          (c.phone ?? "").replace(/\D/g, "").includes(q.replace(/\D/g, "")) ||
          String(c.id).includes(q),
      )
      .slice(0, 10);
  }, [sumitCustomerQuery, sumitCustomers]);

  const hasDuplicateWarning = useMemo(() => {
    if (!preview || asDraft) return false;
    return preview.performances.some((p) =>
      documentType === "payment_request"
        ? Boolean(p.payment_request_doc_id)
        : Boolean(p.sumit_doc_id) || p.payment_status === "paid",
    );
  }, [asDraft, documentType, preview]);

  const needsCustomerLinkConfirmation = useMemo(() => {
    if (!preview || asDraft) return false;
    return (
      selectedSumitCustomerId === null &&
      preview.sumit_link.suggested_matches.length > 0 &&
      !createNewSumitCustomer
    );
  }, [asDraft, createNewSumitCustomer, preview, selectedSumitCustomerId]);

  const canSubmit =
    Boolean(target) &&
    selectedIds.length > 0 &&
    !loadingPreview &&
    !submitting &&
    Boolean(preview) &&
    (preview?.blocking_errors.length ?? 0) === 0 &&
    (!hasDuplicateWarning || confirmDuplicate) &&
    !needsCustomerLinkConfirmation;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!target || !canSubmit || !preview) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const result = await api<SumitDocumentIssueResponse>("POST", "/api/sumit/documents/issue", {
        document_type: documentType,
        customer_id: target.customerId,
        performance_ids: selectedIds,
        month: target.month,
        line_mode: lineMode,
        payment_date: documentType === "receipt" ? (paymentDate || undefined) : undefined,
        due_date: documentType === "payment_request" ? (dueDate || null) : null,
        description: description.trim() || undefined,
        payment_request_text: documentType === "payment_request" ? paymentRequestText : undefined,
        payment_method: documentType === "receipt" ? paymentMethod : undefined,
        payment_reference: documentType === "receipt" ? paymentReference : undefined,
        send_email: asDraft ? false : sendEmail,
        email_address: emailAddress,
        prepare_whatsapp: asDraft ? false : prepareWhatsapp,
        whatsapp_phone: whatsappPhone,
        customer_name_override: customerName,
        customer_id_number_override: customerIdNumber,
        sumit_customer_id: selectedSumitCustomerId,
        create_new_sumit_customer: createNewSumitCustomer,
        as_draft: asDraft,
        preview_token: preview.preview_token,
        confirm_duplicate: confirmDuplicate,
      });
      setIssuedResult(result);
      setWhatsappTextDraft(result.whatsapp.text);
      const label = documentType === "payment_request" ? "דרישת תשלום" : "קבלה";
      const numSuffix = result.doc_number ? ` #${result.doc_number}` : "";
      toast(
        result.is_draft
          ? `טיוטת ${label}${numSuffix} נשמרה ב-Sumit`
          : `${label}${numSuffix} הופקה בהצלחה ב-Sumit`,
        "success",
      );
      await onIssued(result);
    } catch (err) {
      const msg = getErrorMessage(err);
      setSubmitError(msg);
      toast(msg, "error");
    } finally {
      setSubmitting(false);
    }
  };

  const buildCustomWhatsappUrl = () => {
    if (!issuedResult?.whatsapp.url) return null;
    const base = issuedResult.whatsapp.url.split("?")[0] ?? "";
    if (!base) return null;
    return `${base}?text=${encodeURIComponent(whatsappTextDraft)}`;
  };

  const handleCopyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${label} הועתק`, "success");
    } catch {
      toast("לא ניתן להעתיק ללוח", "error");
    }
  };

  const headingLabel = issuedResult
    ? issuedResult.is_draft
      ? "טיוטה נשמרה ב-Sumit"
      : issuedResult.document_type === "payment_request"
        ? `דרישת תשלום${issuedResult.doc_number ? ` #${issuedResult.doc_number}` : ""} הופקה`
        : `קבלה${issuedResult.doc_number ? ` #${issuedResult.doc_number}` : ""} הופקה`
    : documentType === "payment_request"
      ? "הפקת דרישת תשלום (Sumit)"
      : "הפקת חשבון / קבלה (Sumit)";

  return (
    <ModalDialog
      id="sumitDocumentDialog"
      open={Boolean(target)}
      onClose={onClose}
      labelledBy={titleId}
      className="sumit-doc-dialog"
    >
      <div className="dlg-form sumit-doc-shell">
        <div className="dlg-head">
          <div className="sumit-doc-head-title">
            <h1 id={titleId}>{headingLabel}</h1>
            <span className="sumit-doc-tax-badge">עוסק פטור · 0% מע״מ</span>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="סגור חלון"
            onClick={onClose}
          >
            <Icon name="x" size={18} />
          </button>
        </div>

        {issuedResult ? (
          <>
            <div className="dlg-body sumit-doc-success-body">
          <div className="sumit-doc-success-banner" role="status">
            <div className="sumit-doc-success-icon">
              <Icon name="check-circle" size={26} />
            </div>
            <div>
              <div className="sumit-doc-success-title">
                {issuedResult.is_draft
                  ? `טיוטת ${issuedResult.document_type === "payment_request" ? "דרישת תשלום" : "קבלה"} נשמרה ב-Sumit`
                  : `${issuedResult.document_type === "payment_request" ? "דרישת תשלום" : "חשבון / קבלה"}${
                      issuedResult.doc_number ? ` #${issuedResult.doc_number}` : ""
                    } הופקה בהצלחה`}
              </div>
              <div className="sumit-doc-success-meta tabular-nums">
                <span>סכום: {fmtCurrencyIls(issuedResult.total_ils)}</span>
                <span>·</span>
                <span>
                  {issuedResult.performance_ids.length}{" "}
                  {issuedResult.performance_ids.length === 1 ? "מפגש" : "מפגשים"}
                </span>
                {issuedResult.monthly_limit > 0 && (
                  <>
                    <span>·</span>
                    <span>
                      מכסת API: {issuedResult.calls_this_month}/{issuedResult.monthly_limit} החודש
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="sumit-doc-status-pills">
            {issuedResult.email_sent && issuedResult.email_address ? (
              <span className="sumit-doc-pill is-ok">
                <Icon name="mail" size={13} />
                <span>נשלח במייל ל-{issuedResult.email_address}</span>
              </span>
            ) : (
              <span className="sumit-doc-pill">
                <Icon name="mail" size={13} />
                <span>לא נשלח מייל</span>
              </span>
            )}
            {issuedResult.document_type === "receipt" && !issuedResult.is_draft && (
              <span className={`sumit-doc-pill ${issuedResult.budget_imported ? "is-ok" : "is-warn"}`}>
                <Icon name="receipt" size={13} />
                <span>
                  {issuedResult.budget_imported
                    ? "סונכרן אוטומטית לאפליקציית התקציב"
                    : issuedResult.budget_held
                      ? "ממתין לסיווג קטגוריית הכנסה בתקציב"
                      : "נשמר ב-CRM"}
                </span>
              </span>
            )}
          </div>

          {(issuedResult.resolution_warning ||
            issuedResult.sheet_warning ||
            issuedResult.calendar_warning) && (
            <div className="sumit-doc-alert is-warn" role="alert">
              <Icon name="alert-triangle" size={16} />
              <div>
                {issuedResult.resolution_warning && <p>{issuedResult.resolution_warning}</p>}
                {issuedResult.sheet_warning && <p>{issuedResult.sheet_warning}</p>}
                {issuedResult.calendar_warning && <p>{issuedResult.calendar_warning}</p>}
              </div>
            </div>
          )}

          <div className="sumit-doc-links-card">
            {issuedResult.document_download_url && (
              <div className="sumit-doc-link-row">
                <div>
                  <div className="sumit-doc-link-label">קובץ המסמך (PDF)</div>
                  <div className="sumit-doc-link-hint">
                    פתיחה ראשונה מציגה &quot;מקור&quot;, פתיחות נוספות &quot;העתק נאמן למקור&quot;.
                  </div>
                </div>
                <div className="sumit-doc-link-actions">
                  <a
                    href={issuedResult.document_download_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ghost btn-sm"
                  >
                    <Icon name="download" size={14} />
                    <span>פתח PDF</span>
                  </a>
                  <button
                    type="button"
                    className="ghost btn-sm"
                    onClick={() =>
                      void handleCopyText(issuedResult.document_download_url!, "קישור המסמך")
                    }
                  >
                    <Icon name="copy" size={14} />
                    <span>העתק קישור</span>
                  </button>
                </div>
              </div>
            )}

            {issuedResult.document_payment_url && (
              <div className="sumit-doc-link-row">
                <div>
                  <div className="sumit-doc-link-label">קישור לתשלום מקוון (Sumit)</div>
                  <div className="sumit-doc-link-hint">קישור ישיר לעמוד התשלום של דרישת התשלום.</div>
                </div>
                <div className="sumit-doc-link-actions">
                  <a
                    href={issuedResult.document_payment_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ghost btn-sm"
                  >
                    <Icon name="share" size={14} />
                    <span>פתח עמוד תשלום</span>
                  </a>
                  <button
                    type="button"
                    className="ghost btn-sm"
                    onClick={() =>
                      void handleCopyText(issuedResult.document_payment_url!, "קישור התשלום")
                    }
                  >
                    <Icon name="copy" size={14} />
                    <span>העתק קישור</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {issuedResult.whatsapp.prepared && issuedResult.whatsapp.url && (
            <div className="sumit-doc-wa-ready">
              <div className="sumit-doc-wa-ready-head">
                <span className="sumit-doc-wa-ready-title">
                  <Icon name="whatsapp" size={16} />
                  <span>הודעת WhatsApp מוכנה לשליחה ({issuedResult.whatsapp.phone})</span>
                </span>
                <button
                  type="button"
                  className="ghost compact-btn"
                  onClick={() => void handleCopyText(whatsappTextDraft, "נוסח ההודעה")}
                >
                  <Icon name="copy" size={13} />
                  <span>העתק טקסט</span>
                </button>
              </div>
              <textarea
                rows={4}
                value={whatsappTextDraft}
                onChange={(e) => setWhatsappTextDraft(e.target.value)}
                aria-label="נוסח הודעת וואטסאפ"
              />
              <div className="sumit-doc-wa-ready-actions">
                <a
                  href={buildCustomWhatsappUrl() ?? issuedResult.whatsapp.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-wa-row"
                >
                  <Icon name="whatsapp" size={15} />
                  <span>פתח WhatsApp ושלח עכשיו</span>
                </a>
              </div>
            </div>
          )}

          </div>

          <div className="dlg-actions">
            <button type="button" className="primary" onClick={onClose}>
              סיום וסגירה
            </button>
          </div>
          </>
        ) : (
          <form className="sumit-doc-form" onSubmit={(e) => void handleSubmit(e)}>
            <div className="dlg-body sumit-doc-body">
            {/* Segmented switcher: Payment Request vs Receipt */}
            <div className="sumit-doc-type-tabs" role="tablist" aria-label="סוג מסמך להפקה">
              <button
                type="button"
                role="tab"
                aria-selected={documentType === "payment_request"}
                className={`sumit-doc-type-tab${documentType === "payment_request" ? " is-active" : ""}`}
                onClick={() => {
                  setDocumentType("payment_request");
                  setConfirmDuplicate(false);
                }}
              >
                <Icon name="clipboard-list" size={16} />
                <div>
                  <span className="sumit-doc-tab-title">דרישת תשלום</span>
                  <span className="sumit-doc-tab-sub">בקשת תשלום ללקוח · ללא חיוב מס</span>
                </div>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={documentType === "receipt"}
                className={`sumit-doc-type-tab${documentType === "receipt" ? " is-active" : ""}`}
                onClick={() => {
                  setDocumentType("receipt");
                  setConfirmDuplicate(false);
                }}
              >
                <Icon name="receipt" size={16} />
                <div>
                  <span className="sumit-doc-tab-title">חשבון / קבלה</span>
                  <span className="sumit-doc-tab-sub">אישור תשלום מפורט · 0% מע״מ</span>
                </div>
              </button>
            </div>

            {/* 1. Events selection */}
            <fieldset className="form-section sumit-doc-section">
              <div className="sumit-doc-section-head">
                <legend>
                  אירועים ושיעורים לכלול ({selectedIds.length}/{candidateEvents.length})
                </legend>
                {candidateEvents.length > 1 && (
                  <div className="sumit-doc-quick-select">
                    {occurredCandidates.length > 0 && (
                      <button
                        type="button"
                        className="link-inline"
                        onClick={() => setSelectedIds(occurredCandidates.map((p) => p.id))}
                      >
                        רק שהתקיימו ({occurredCandidates.length})
                      </button>
                    )}
                    {unpaidCandidates.length > 0 && (
                      <button
                        type="button"
                        className="link-inline"
                        onClick={() => setSelectedIds(unpaidCandidates.map((p) => p.id))}
                      >
                        כל הפתוחים ({unpaidCandidates.length})
                      </button>
                    )}
                  </div>
                )}
              </div>

              {candidateEvents.length === 0 ? (
                <div className="sumit-doc-empty-events">
                  לא נמצאו אירועים פעילים ללקוח זה.
                </div>
              ) : (
                <div className="sumit-doc-events-list">
                  {candidateEvents.map((ev) => {
                    const checked = selectedIds.includes(ev.id);
                    const title = performanceTitle(ev, products);
                    const isPaid = ev.payment_status === "paid";
                    return (
                      <label
                        key={ev.id}
                        className={`sumit-doc-event-row${checked ? " is-selected" : ""}`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleEvent(ev.id)}
                        />
                        <div className="sumit-doc-event-info">
                          <span className="sumit-doc-event-date tabular-nums">
                            {fmtDayMonth(ev.event_date)}
                            {ev.event_time ? ` · ${ev.event_time}` : ""}
                          </span>
                          <span className="sumit-doc-event-title">{title}</span>
                          {ev.payment_request_doc_id && (
                            <span className="show-pill show-pill-credit tabular-nums">
                              דרישה{ev.payment_request_doc_number ? ` #${ev.payment_request_doc_number}` : ""}
                            </span>
                          )}
                          {isPaid && (
                            <span className="show-pill">
                              שולם{ev.sumit_doc_number ? ` · קבלה #${ev.sumit_doc_number}` : ""}
                            </span>
                          )}
                        </div>
                        <span className="sumit-doc-event-price tabular-nums">
                          {ev.price_ils !== null ? fmtCurrencyIls(ev.price_ils) : "ללא מחיר"}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}

              {documentType === "receipt" && preview?.original_document_id && (
                <div className="sumit-doc-info-note">
                  <Icon name="check-circle" size={14} />
                  <span>
                    הקבלה תקושר ותסגור אוטומטית את דרישת התשלום
                    {preview.original_document_number ? ` #${preview.original_document_number}` : ""} ב-Sumit.
                  </span>
                </div>
              )}
            </fieldset>

            {/* 2. PDF Line Items Preview */}
            <fieldset className="form-section sumit-doc-section">
              <div className="sumit-doc-section-head">
                <legend>פירוט השורות במסמך (PDF)</legend>
                <div className="sumit-doc-line-mode" role="radiogroup" aria-label="אופן פירוט השורות">
                  <label className={`radio-pill${lineMode === "per_event" ? " is-checked" : ""}`}>
                    <input
                      type="radio"
                      name="sumit_line_mode"
                      checked={lineMode === "per_event"}
                      onChange={() => setLineMode("per_event")}
                    />
                    <span>שורה לכל שיעור</span>
                  </label>
                  <label className={`radio-pill${lineMode === "consolidated" ? " is-checked" : ""}`}>
                    <input
                      type="radio"
                      name="sumit_line_mode"
                      checked={lineMode === "consolidated"}
                      onChange={() => setLineMode("consolidated")}
                    />
                    <span>שורה מאוחדת</span>
                  </label>
                </div>
              </div>

              {loadingPreview && !preview ? (
                <div className="sumit-doc-loading">מכין תצוגה מקדימה…</div>
              ) : preview && preview.lines.length > 0 ? (
                <div className="sumit-doc-lines-wrap">
                  <table className="sumit-doc-lines-table">
                    <thead>
                      <tr>
                        <th>פריט ותיאור</th>
                        <th className="num">כמות</th>
                        <th className="num">מחיר</th>
                        <th className="num">סה״כ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.lines.map((line, i) => (
                        <tr key={`${line.item_name}-${i}`}>
                          <td>
                            <div className="sumit-doc-line-name">{line.item_name}</div>
                            {line.description && (
                              <div className="sumit-doc-line-desc">{line.description}</div>
                            )}
                          </td>
                          <td className="num tabular-nums">{line.quantity}</td>
                          <td className="num tabular-nums">{fmtCurrencyIls(line.unit_price_ils)}</td>
                          <td className="num tabular-nums sumit-doc-line-total">
                            {fmtCurrencyIls(line.total_ils)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr>
                        <td colSpan={3}>סה״כ לתשלום (ללא מע״מ · עוסק פטור)</td>
                        <td className="num tabular-nums sumit-doc-grand-total">
                          {fmtCurrencyIls(preview.total_ils)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                  {documentType === "receipt" && selectedIds.length > 1 && (
                    <div className="field-hint">
                      במסמך ה-PDF יופיע פירוט השורות כנ״ל, ובגוגל שיטס תירשם שורה אחת מאוחדת לתשלום זה.
                    </div>
                  )}
                </div>
              ) : (
                <div className="sumit-doc-empty-events">בחר לפחות מפגש אחד כדי לראות את פירוט המסמך.</div>
              )}
            </fieldset>

            {/* 3. Document & Billing Details */}
            <fieldset className="form-section sumit-doc-section">
              <legend>פרטי לקוח ומסמך</legend>

              {/* Sumit Customer Link / Deduplication */}
              {(() => {
                const linkedFromCache =
                  selectedSumitCustomerId !== null
                    ? preview?.sumit_link.linked_customer ??
                      sumitCustomers.find((c) => c.id === selectedSumitCustomerId) ??
                      null
                    : null;
                const suggested = preview?.sumit_link.suggested_matches ?? [];
                const cacheEmpty =
                  preview?.sumit_link.status === "cache_empty" && sumitCustomers.length === 0;
                const isLinked = selectedSumitCustomerId !== null;
                const boxTone = isLinked
                  ? "is-linked"
                  : suggested.length > 0 && !createNewSumitCustomer
                    ? "is-warn"
                    : "";

                return (
                  <div className={`sumit-doc-link-box ${boxTone}`}>
                    <div className="sumit-doc-link-head">
                      <span className="sumit-doc-link-status">
                        <Icon
                          name={isLinked ? "check-circle" : suggested.length > 0 ? "alert-triangle" : "user-plus"}
                          size={15}
                        />
                        {isLinked ? (
                          <span>
                            מקושר ללקוח ב-Sumit:{" "}
                            {linkedFromCache ? `"${linkedFromCache.name}" ` : ""}
                            (#{selectedSumitCustomerId})
                          </span>
                        ) : createNewSumitCustomer ? (
                          <span>ייווצר כרטיס לקוח חדש ב-Sumit והמזהה יישמר אוטומטית ב-CRM</span>
                        ) : suggested.length > 0 ? (
                          <span>נמצאו לקוחות דומים ב-Sumit – בחר לקישור למניעת כפילות</span>
                        ) : cacheEmpty ? (
                          <span>לקוח זה עדיין לא מקושר ל-Sumit (רשימת לקוחות Sumit טרם סונכרנה)</span>
                        ) : (
                          <span>לקוח חדש ב-Sumit – ייווצר אוטומטית ויקושר ל-CRM</span>
                        )}
                      </span>
                      <div className="sumit-doc-link-head-actions">
                        {isLinked && !editingSumitLink && (
                          <button
                            type="button"
                            className="ghost compact-btn"
                            onClick={() => setEditingSumitLink(true)}
                          >
                            שנה קישור
                          </button>
                        )}
                        {(!isLinked || editingSumitLink) && (
                          <button
                            type="button"
                            className="ghost compact-btn"
                            disabled={refreshingCustomers}
                            onClick={() => void handleRefreshSumitCustomers()}
                          >
                            <Icon name="refresh-cw" size={13} />
                            <span>
                              {refreshingCustomers ? "מרענן…" : "רענן לקוחות מ-Sumit"}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>

                    {(!isLinked || editingSumitLink) && (
                      <>
                        {suggested.length > 0 && (
                          <div className="sumit-doc-match-list">
                            {suggested.map((m) => (
                              <div key={m.customer.id} className="sumit-doc-match-row">
                                <div className="sumit-doc-match-meta">
                                  <div className="sumit-doc-match-name">
                                    <span>{m.customer.name}</span>
                                    <span className="sumit-doc-match-sub tabular-nums">
                                      #{m.customer.id}
                                    </span>
                                    {m.reasons.map((reason) => (
                                      <span key={reason} className="sumit-doc-match-reason">
                                        {reason}
                                      </span>
                                    ))}
                                  </div>
                                  {(m.customer.email || m.customer.phone || m.customer.company_number) && (
                                    <div className="sumit-doc-match-sub" dir="ltr">
                                      {[m.customer.phone, m.customer.email, m.customer.company_number]
                                        .filter(Boolean)
                                        .join(" · ")}
                                    </div>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  className="ghost btn-sm"
                                  onClick={() => {
                                    setSelectedSumitCustomerId(m.customer.id);
                                    setCreateNewSumitCustomer(false);
                                    setEditingSumitLink(false);
                                  }}
                                >
                                  קשר ללקוח זה
                                </button>
                              </div>
                            ))}
                          </div>
                        )}

                        {sumitCustomers.length > 0 && (
                          <div className="sumit-doc-customer-search">
                            <input
                              type="search"
                              value={sumitCustomerQuery}
                              onChange={(e) => setSumitCustomerQuery(e.target.value)}
                              placeholder={`חיפוש מבין ${sumitCustomers.length} לקוחות ב-Sumit לפי שם, טלפון או מייל…`}
                              aria-label="חיפוש לקוח קיים ב-Sumit"
                            />
                            {(sumitCustomerQuery.trim() || editingSumitLink) && (
                              <div className="sumit-doc-customer-results">
                                {filteredSumitCustomers.length === 0 ? (
                                  <div className="field-hint">לא נמצאו לקוחות תואמים ברשימת Sumit.</div>
                                ) : (
                                  filteredSumitCustomers.map((sc) => (
                                    <div key={sc.id} className="sumit-doc-match-row">
                                      <div className="sumit-doc-match-meta">
                                        <div className="sumit-doc-match-name">
                                          <span>{sc.name}</span>
                                          <span className="sumit-doc-match-sub tabular-nums">
                                            #{sc.id}
                                          </span>
                                        </div>
                                        {(sc.email || sc.phone) && (
                                          <div className="sumit-doc-match-sub" dir="ltr">
                                            {[sc.phone, sc.email].filter(Boolean).join(" · ")}
                                          </div>
                                        )}
                                      </div>
                                      <button
                                        type="button"
                                        className="ghost btn-sm"
                                        onClick={() => {
                                          setSelectedSumitCustomerId(sc.id);
                                          setCreateNewSumitCustomer(false);
                                          setEditingSumitLink(false);
                                          setSumitCustomerQuery("");
                                        }}
                                      >
                                        בחר
                                      </button>
                                    </div>
                                  ))
                                )}
                              </div>
                            )}
                          </div>
                        )}

                        {(suggested.length > 0 || editingSumitLink) && (
                          <label className="sumit-doc-confirm-dup">
                            <input
                              type="checkbox"
                              checked={createNewSumitCustomer}
                              onChange={(e) => {
                                const next = e.target.checked;
                                setCreateNewSumitCustomer(next);
                                if (next) {
                                  setSelectedSumitCustomerId(null);
                                  setEditingSumitLink(false);
                                }
                              }}
                            />
                            <span>אין ללקוח כרטיס קיים ב-Sumit – צור לקוח חדש</span>
                          </label>
                        )}
                      </>
                    )}
                  </div>
                );
              })()}

              <div className="grid">
                <label>
                  <span>שם לקוח / משלם על המסמך *</span>
                  <input
                    type="text"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder={customer?.full_name ?? "שם הלקוח"}
                    required
                  />
                </label>
                <label>
                  <span>ח.פ. / ע.מ. / ת.ז. (אופציונלי)</span>
                  <input
                    type="text"
                    dir="ltr"
                    value={customerIdNumber}
                    onChange={(e) => setCustomerIdNumber(e.target.value)}
                    placeholder="מספר זיהוי לחשבונית"
                  />
                </label>

                <div className="sumit-doc-readonly-field">
                  <span className="sumit-doc-readonly-label">תאריך מסמך (קבוע ליום ההנפקה)</span>
                  <div className="sumit-doc-readonly-value tabular-nums">
                    <Icon name="calendar" size={14} />
                    <span>היום · {fmtDateFull(preview?.document_date ?? today)}</span>
                  </div>
                </div>

                {documentType === "payment_request" ? (
                  <label>
                    <span>תאריך יעד לתשלום (אופציונלי)</span>
                    <input
                      type="date"
                      dir="ltr"
                      value={dueDate}
                      onChange={(e) => setDueDate(e.target.value)}
                    />
                  </label>
                ) : (
                  <label>
                    <span>תאריך תשלום *</span>
                    <input
                      type="date"
                      dir="ltr"
                      value={paymentDate}
                      onChange={(e) => setPaymentDate(e.target.value)}
                      required
                    />
                    <span className="field-hint">
                      נרשם בעמודה הראשונה ובגיליון {(paymentDate || today).slice(0, 4)} במסמך ההכנסות
                    </span>
                  </label>
                )}

                {documentType === "receipt" && (
                  <>
                    <label>
                      <span>אמצעי תשלום</span>
                      <select
                        value={paymentMethod}
                        onChange={(e) => setPaymentMethod(e.target.value as SumitPaymentMethod)}
                      >
                        {PAYMENT_METHOD_LABELS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span>אסמכתא / הערת תשלום (אופציונלי)</span>
                      <input
                        type="text"
                        value={paymentReference}
                        onChange={(e) => setPaymentReference(e.target.value)}
                        placeholder="מספר העברה, 4 ספרות או פרטים"
                      />
                    </label>
                  </>
                )}

                <label className="wide">
                  <span>כותרת / תיאור המסמך</span>
                  <input
                    type="text"
                    value={description}
                    onChange={(e) => {
                      setDescription(e.target.value);
                      setDescriptionTouched(true);
                    }}
                    placeholder="למשל: הופעות אוקטובר 2026"
                  />
                </label>

                {documentType === "payment_request" && (
                  <label className="wide">
                    <span>טקסט נוסף בדרישת התשלום (אופציונלי)</span>
                    <input
                      type="text"
                      value={paymentRequestText}
                      onChange={(e) => setPaymentRequestText(e.target.value)}
                      placeholder="למשל: פרטי חשבון להעברה בנקאית"
                    />
                  </label>
                )}
              </div>
            </fieldset>

            {/* 4. Delivery Channels — Separate Email & WhatsApp Checkboxes */}
            <fieldset className="form-section sumit-doc-section">
              <legend>שליחה ללקוח</legend>
              <div className="sumit-doc-delivery-grid">
                <div className={`sumit-doc-channel-card${sendEmail && !asDraft ? " is-enabled" : ""}`}>
                  <label className="sumit-doc-channel-check">
                    <input
                      type="checkbox"
                      checked={sendEmail && !asDraft}
                      disabled={asDraft}
                      onChange={(e) => setSendEmail(e.target.checked)}
                    />
                    <Icon name="mail" size={16} />
                    <span>שלח במייל אוטומטית (דרך Sumit)</span>
                  </label>
                  <input
                    type="email"
                    dir="ltr"
                    value={emailAddress}
                    disabled={asDraft || !sendEmail}
                    onChange={(e) => setEmailAddress(e.target.value)}
                    placeholder="name@example.com"
                    aria-label="כתובת מייל לשליחה"
                  />
                </div>

                <div
                  className={`sumit-doc-channel-card${prepareWhatsapp && !asDraft ? " is-enabled" : ""}`}
                >
                  <label className="sumit-doc-channel-check">
                    <input
                      type="checkbox"
                      checked={prepareWhatsapp && !asDraft}
                      disabled={asDraft}
                      onChange={(e) => setPrepareWhatsapp(e.target.checked)}
                    />
                    <Icon name="whatsapp" size={16} />
                    <span>הכן הודעת WhatsApp עם קישור למסמך</span>
                  </label>
                  <input
                    type="tel"
                    dir="ltr"
                    inputMode="tel"
                    value={whatsappPhone}
                    disabled={asDraft || !prepareWhatsapp}
                    onChange={(e) => setWhatsappPhone(e.target.value)}
                    placeholder="050-0000000"
                    aria-label="מספר טלפון לוואטסאפ"
                  />
                </div>
              </div>

              {prepareWhatsapp && !asDraft && preview?.delivery.whatsapp_preview_text && (
                <div className="sumit-doc-wa-snippet">
                  <span className="sumit-doc-wa-snippet-label">תצוגה מקדימה לוואטסאפ:</span>
                  <pre>{preview.delivery.whatsapp_preview_text}</pre>
                </div>
              )}

              <label className="sumit-doc-draft-check">
                <input
                  type="checkbox"
                  checked={asDraft}
                  onChange={(e) => setAsDraft(e.target.checked)}
                />
                <span>שמור כטיוטה בלבד ב-Sumit (ללא שליחה ללקוח וללא סימון תשלום ב-CRM)</span>
              </label>
            </fieldset>

            {/* Alerts: submit errors, preview errors, blocking errors, warnings */}
            {submitError && (
              <div className="sumit-doc-alert is-error" role="alert">
                <Icon name="alert-triangle" size={16} />
                <span>{submitError}</span>
              </div>
            )}

            {previewError && (
              <div className="sumit-doc-alert is-error" role="alert">
                <Icon name="alert-triangle" size={16} />
                <span>{previewError}</span>
              </div>
            )}

            {preview && preview.blocking_errors.length > 0 && (
              <div className="sumit-doc-alert is-error" role="alert">
                <Icon name="alert-triangle" size={16} />
                <div>
                  {preview.blocking_errors.map((err, i) => (
                    <div key={i}>{err}</div>
                  ))}
                </div>
              </div>
            )}

            {preview && preview.warnings.length > 0 && (
              <div className="sumit-doc-alert is-warn" role="status">
                <Icon name="alert-triangle" size={16} />
                <div>
                  {preview.warnings.map((w, i) => (
                    <div key={i}>{w}</div>
                  ))}
                  {hasDuplicateWarning && (
                    <label className="sumit-doc-confirm-dup">
                      <input
                        type="checkbox"
                        checked={confirmDuplicate}
                        onChange={(e) => setConfirmDuplicate(e.target.checked)}
                      />
                      <span>אני מאשר/ת להפיק מסמך חדש למרות המסמך הקיים</span>
                    </label>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="dlg-actions sumit-doc-foot">
            <button type="button" className="ghost" disabled={submitting} onClick={onClose}>
              ביטול
            </button>
            <button type="submit" className="primary tabular-nums" disabled={!canSubmit}>
              <Icon name={documentType === "payment_request" ? "send" : "receipt"} size={15} />
              <span>
                {submitting
                  ? "מפיק ב-Sumit…"
                  : asDraft
                    ? "שמור טיוטה ב-Sumit"
                    : documentType === "payment_request"
                      ? `הפק דרישת תשלום${preview ? ` · ${fmtCurrencyIls(preview.total_ils)}` : ""}`
                      : `הפק קבלה${preview ? ` · ${fmtCurrencyIls(preview.total_ils)}` : ""}`}
              </span>
            </button>
          </div>
        </form>
      )}
      </div>
    </ModalDialog>
  );
}
