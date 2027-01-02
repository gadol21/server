import crypto from "node:crypto";
import {
  SUMIT_DOC_TYPE_INVOICE_RECEIPT,
  SUMIT_DOC_TYPE_PAYMENT_REQUEST,
  type Customer,
  type ManualPaymentMethod,
  type Performance,
  type RuntimeConfig,
  type SumitDocumentCustomerPreview,
  type SumitDocumentLineItemPreview,
  type SumitIssueDocumentType,
  type SumitLineMode,
  type SumitPaymentMethod,
} from "../shared/types.js";
import { normalizePhoneForWa } from "./mailer.js";

const HEBREW_MONTH_NAMES = [
  "ינואר",
  "פברואר",
  "מרץ",
  "אפריל",
  "מאי",
  "יוני",
  "יולי",
  "אוגוסט",
  "ספטמבר",
  "אוקטובר",
  "נובמבר",
  "דצמבר",
] as const;

export function formatIsoDateShort(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
}

export function formatHebrewMonth(ym: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(ym);
  if (!m) return ym;
  const idx = Number.parseInt(m[2]!, 10) - 1;
  const monthName = HEBREW_MONTH_NAMES[idx] ?? m[2]!;
  return `${monthName} ${m[1]!}`;
}

export function roundShekels(value: number): number {
  return Math.round(value * 100) / 100;
}

export function formatIls(amount: number): string {
  const rounded = roundShekels(amount);
  const formatted = Number.isInteger(rounded)
    ? rounded.toLocaleString("he-IL")
    : rounded.toLocaleString("he-IL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `₪${formatted}`;
}

export function resolveSumitItemName(
  perf: Pick<Performance, "product_key" | "event_kind">,
  cfg: RuntimeConfig,
): { productTitle: string; sumitItemName: string } {
  const product = perf.product_key ? cfg.products[perf.product_key] : undefined;
  const fallbackTitle = perf.event_kind === "lesson" ? "שיעור פיתוח קול" : "הופעה";
  const productTitle = product?.title?.trim() || fallbackTitle;
  const sumitItemName = product?.sumit_item_name?.trim() || productTitle;
  return { productTitle, sumitItemName };
}

export function buildBillingCustomer(
  customer: Customer,
  overrides?: {
    customer_name_override?: string;
    email_address?: string;
    whatsapp_phone?: string;
    customer_id_number_override?: string;
  },
): SumitDocumentCustomerPreview {
  const defaultName =
    customer.payer_name?.trim() ||
    customer.organization?.trim() ||
    customer.full_name.trim();
  const defaultEmail = customer.payer_email?.trim() || customer.email.trim();
  const defaultPhone = customer.payer_phone?.trim() || customer.phone.trim();
  return {
    customer_id: customer.id,
    sumit_customer_id: customer.sumit_customer_id ?? null,
    name: overrides?.customer_name_override?.trim() || defaultName,
    email: overrides?.email_address?.trim() ?? defaultEmail,
    phone: overrides?.whatsapp_phone?.trim() ?? defaultPhone,
    company_number: overrides?.customer_id_number_override?.trim() || customer.id_number?.trim() || "",
    address: customer.address?.trim() || "",
    city: customer.city?.trim() || "",
  };
}

export function buildDefaultDocumentDescription(
  performances: Performance[],
  cfg: RuntimeConfig,
  customerName: string,
  month?: string,
): string {
  if (performances.length === 0) {
    return customerName ? `שירותים – ${customerName}` : "שירותים";
  }
  if (performances.length === 1) {
    const p = performances[0]!;
    const { productTitle } = resolveSumitItemName(p, cfg);
    return `${productTitle} – ${formatIsoDateShort(p.event_date)}`;
  }
  const allLessons = performances.every((p) => p.event_kind === "lesson");
  const allPerfs = performances.every((p) => p.event_kind !== "lesson");
  const kindPlural = allLessons ? "שיעורים" : allPerfs ? "הופעות" : "מפגשים";
  const months = Array.from(new Set(performances.map((p) => p.event_date.slice(0, 7))));
  const periodLabel =
    months.length === 1
      ? formatHebrewMonth(months[0]!)
      : month && months.every((m) => m === month)
        ? formatHebrewMonth(month)
        : `${formatIsoDateShort(performances[0]!.event_date)}–${formatIsoDateShort(performances[performances.length - 1]!.event_date)}`;
  return `${kindPlural} ${periodLabel} (${performances.length} ${kindPlural})`;
}

export function buildDocumentLines(
  performances: Performance[],
  cfg: RuntimeConfig,
  lineMode: SumitLineMode,
): SumitDocumentLineItemPreview[] {
  const sorted = [...performances].sort(
    (a, b) => a.event_date.localeCompare(b.event_date) || (a.event_time ?? "").localeCompare(b.event_time ?? "") || a.id - b.id,
  );

  if (lineMode === "consolidated") {
    // Group by (sumitItemName, unitPrice) when prices are uniform per product, or collapse into one row if single product.
    const groups = new Map<
      string,
      {
        performance_ids: number[];
        item_name: string;
        product_title: string;
        dates: string[];
        unit_price_ils: number;
        total_ils: number;
      }
    >();
    for (const p of sorted) {
      const price = p.price_ils ?? 0;
      const { productTitle, sumitItemName } = resolveSumitItemName(p, cfg);
      const key = `${sumitItemName}::${roundShekels(price)}`;
      const existing = groups.get(key);
      const dateStr = formatIsoDateShort(p.event_date);
      if (existing) {
        existing.performance_ids.push(p.id);
        existing.dates.push(dateStr);
        existing.total_ils = roundShekels(existing.total_ils + price);
      } else {
        groups.set(key, {
          performance_ids: [p.id],
          item_name: sumitItemName,
          product_title: productTitle,
          dates: [dateStr],
          unit_price_ils: roundShekels(price),
          total_ils: roundShekels(price),
        });
      }
    }
    return Array.from(groups.values()).map((g) => ({
      performance_ids: g.performance_ids,
      item_name: g.item_name,
      description:
        g.dates.length === 1
          ? `${g.product_title} – ${g.dates[0]!}`
          : `${g.product_title} (${g.dates.length} מפגשים: ${g.dates.join(", ")})`,
      quantity: g.performance_ids.length,
      unit_price_ils: g.unit_price_ils,
      total_ils: g.total_ils,
    }));
  }

  // Default: per_event — one explicit line per lesson/performance with date in description
  return sorted.map((p) => {
    const { productTitle, sumitItemName } = resolveSumitItemName(p, cfg);
    const price = roundShekels(p.price_ils ?? 0);
    const timeSuffix = p.event_time ? ` (${p.event_time})` : "";
    const locationSuffix = p.location?.trim() ? ` · ${p.location.trim()}` : "";
    return {
      performance_ids: [p.id],
      item_name: sumitItemName,
      description: `${productTitle} – ${formatIsoDateShort(p.event_date)}${timeSuffix}${locationSuffix}`,
      quantity: 1,
      unit_price_ils: price,
      total_ils: price,
    };
  });
}

export function inferOriginalPaymentRequest(
  performances: Performance[],
): { doc_id: number; doc_number: number | null } | null {
  const ids = Array.from(
    new Set(
      performances
        .map((p) => p.payment_request_doc_id)
        .filter((id): id is number => typeof id === "number" && id > 0),
    ),
  );
  if (ids.length !== 1) return null;
  const docId = ids[0]!;
  // Only auto-link if every selected performance belongs to this payment request
  if (!performances.every((p) => p.payment_request_doc_id === docId)) {
    return null;
  }
  const docNumber = performances.find((p) => p.payment_request_doc_id === docId)?.payment_request_doc_number ?? null;
  return { doc_id: docId, doc_number: docNumber };
}

export function computeSumitPreviewToken(input: {
  document_type: SumitIssueDocumentType;
  customer_id: number;
  performance_ids: number[];
  total_ils: number;
  document_date: string;
  payment_date: string | null;
  sumit_customer_id: number | null;
  create_new_sumit_customer: boolean;
  as_draft: boolean;
}): string {
  const canonical = JSON.stringify({
    t: input.document_type,
    c: input.customer_id,
    p: [...input.performance_ids].sort((a, b) => a - b),
    a: roundShekels(input.total_ils),
    d: input.document_date,
    pd: input.payment_date ?? "",
    sc: input.sumit_customer_id ?? null,
    cn: Boolean(input.create_new_sumit_customer),
    dr: Boolean(input.as_draft),
  });
  return crypto.createHash("sha256").update(canonical).digest("hex").slice(0, 24);
}

export function mapSumitPaymentMethodToManual(
  method: SumitPaymentMethod | null | undefined,
): ManualPaymentMethod | null {
  switch (method) {
    case "cash":
      return "cash";
    case "bank_transfer":
      return "bank_transfer";
    case "bit_paybox":
      return "bit_paybox";
    case "credit_card":
    case "cheque":
    case "other":
      return "other";
    default:
      return null;
  }
}

export function buildSumitPaymentObject(
  amountIls: number,
  method: SumitPaymentMethod,
  reference: string,
  paymentDate: string,
  documentDate?: string,
): Record<string, unknown> {
  const amount = roundShekels(amountIls);
  const ref = reference.trim();
  const dateNote =
    documentDate && paymentDate && paymentDate !== documentDate
      ? ` (${formatIsoDateShort(paymentDate)})`
      : "";
  switch (method) {
    case "cash":
      return { Amount: amount, Type: 2, Details_Cash: {} };
    case "bank_transfer":
      return {
        Amount: amount,
        Type: 3,
        Details_BankTransfer: {
          ...(ref ? { Reference: ref } : {}),
          DueDate: paymentDate,
        },
      };
    case "cheque":
      return {
        Amount: amount,
        Type: 4,
        Details_Cheque: {
          ...(ref ? { ChequeNumber: ref } : {}),
          DueDate: paymentDate,
        },
      };
    case "credit_card":
      return {
        Amount: amount,
        Type: 5,
        Details_CreditCard: {
          Payments: 1,
        },
      };
    case "bit_paybox":
      return {
        Amount: amount,
        Type: 6,
        Details_Digital: {
          Description: `${ref || "Bit / PayBox"}${dateNote}`,
        },
      };
    case "other":
    default:
      return {
        Amount: amount,
        Type: 8,
        Details_Other: {
          ...(ref ? { Description: ref } : {}),
          DueDate: paymentDate,
        },
      };
  }
}

export type SumitCustomerCreateMode = "linked" | "create_new" | "auto";

export function buildSumitCreatePayload(params: {
  document_type: SumitIssueDocumentType;
  /** Document issue date — always today. */
  document_date: string;
  /** Actual payment date for receipts (falls back to document_date). */
  payment_date?: string | null;
  due_date: string | null;
  description: string;
  payment_request_text: string;
  as_draft: boolean;
  customer: SumitDocumentCustomerPreview;
  customer_create_mode?: SumitCustomerCreateMode;
  lines: Array<{
    item_name: string;
    description: string;
    quantity: number;
    unit_price_ils: number;
  }>;
  total_ils: number;
  original_document_id: number | null;
  payment_method: SumitPaymentMethod;
  payment_reference: string;
  send_email: boolean;
  email_address: string;
}): Record<string, unknown> {
  const sumitDocType =
    params.document_type === "payment_request"
      ? SUMIT_DOC_TYPE_PAYMENT_REQUEST
      : SUMIT_DOC_TYPE_INVOICE_RECEIPT;

  const mode: SumitCustomerCreateMode =
    params.customer_create_mode ??
    (params.customer.sumit_customer_id ? "linked" : "auto");

  // Linked: pass Sumit ID + SearchMode: 1 (None) for exact, zero-duplicate linking.
  // Explicit create_new: pass SearchMode: 1 (None) + ExternalIdentifier so Sumit creates a clean new card.
  // Fallback auto (only when customer cache hasn't been synced yet): SearchMode: 0 (Automatic).
  const customerObj: Record<string, unknown> =
    mode === "linked" && params.customer.sumit_customer_id
      ? {
          ID: params.customer.sumit_customer_id,
          SearchMode: 1,
        }
      : {
          Name: params.customer.name,
          ...(params.customer.email ? { EmailAddress: params.customer.email } : {}),
          ...(params.customer.phone ? { Phone: params.customer.phone } : {}),
          ...(params.customer.company_number ? { CompanyNumber: params.customer.company_number } : {}),
          ...(params.customer.address ? { Address: params.customer.address } : {}),
          ...(params.customer.city ? { City: params.customer.city } : {}),
          ExternalIdentifier: `crm:${params.customer.customer_id}`,
          SearchMode: mode === "create_new" ? 1 : 0,
        };

  const details: Record<string, unknown> = {
    Type: sumitDocType,
    Date: params.document_date,
    Language: 0, // Hebrew
    Currency: 0, // ILS
    Customer: customerObj,
    ...(params.description.trim() ? { Description: params.description.trim() } : {}),
    ...(params.as_draft ? { IsDraft: true } : {}),
  };

  if (params.document_type === "payment_request") {
    if (params.due_date) {
      details.DueDate = params.due_date;
    }
    if (params.payment_request_text.trim()) {
      details.PaymentRequestText = params.payment_request_text.trim();
    }
  }

  if (!params.as_draft && params.send_email && params.email_address.trim()) {
    details.SendByEmail = {
      EmailAddress: params.email_address.trim(),
      Original: true,
      SendAsPaymentRequest: params.document_type === "payment_request",
    };
  }

  // Use Item.SearchMode = 3 (Name) so identical item names across multiple lines reuse the exact
  // same Sumit IncomeItem rather than creating duplicates.
  const items = params.lines.map((line) => ({
    Item: {
      Name: line.item_name.trim(),
      SearchMode: 3,
    },
    Quantity: line.quantity,
    UnitPrice: roundShekels(line.unit_price_ils),
    ...(line.description.trim() ? { Description: line.description.trim() } : {}),
  }));

  const payload: Record<string, unknown> = {
    Details: details,
    VATIncluded: true,
    Items: items,
  };

  if (params.document_type === "receipt") {
    const effectivePaymentDate = params.payment_date || params.document_date;
    if (params.original_document_id) {
      payload.OriginalDocumentID = params.original_document_id;
    }
    payload.Payments = [
      buildSumitPaymentObject(
        params.total_ils,
        params.payment_method,
        params.payment_reference,
        effectivePaymentDate,
        params.document_date,
      ),
    ];
  }

  return payload;
}

function normalizeDigits(val: string | null | undefined): string {
  return (val ?? "").replace(/\D+/g, "");
}

function normalizeIsraeliPhone(val: string | null | undefined): string {
  const digits = normalizeDigits(val);
  if (!digits) return "";
  if (digits.startsWith("972") && digits.length >= 11) {
    return `0${digits.slice(3)}`;
  }
  return digits;
}

function normalizeEmail(val: string | null | undefined): string {
  return (val ?? "").trim().toLowerCase();
}

function normalizeTextForMatch(val: string | null | undefined): string {
  return (val ?? "")
    .toLowerCase()
    .replace(/["'״׳`.,\-–—()[\]/\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const GENERIC_ORG_STOPWORDS = new Set([
  "בעמ",
  "בע״מ",
  "חברה",
  "עמותת",
  "עמותה",
  "מרכז",
  "קבוצת",
  "של",
  "את",
  "ה",
]);

function significantTokens(text: string): string[] {
  return normalizeTextForMatch(text)
    .split(" ")
    .filter((t) => t.length >= 2 && !GENERIC_ORG_STOPWORDS.has(t));
}

export function findSumitCustomerMatches(
  crmCustomer: Customer,
  billingCustomer: SumitDocumentCustomerPreview,
  sumitCustomers: readonly import("../shared/types.js").SumitCustomerSummary[],
): import("../shared/types.js").SumitCustomerMatchSuggestion[] {
  if (sumitCustomers.length === 0) return [];

  const targetCompanyNum = normalizeDigits(billingCustomer.company_number || crmCustomer.id_number);
  const targetEmails = new Set(
    [billingCustomer.email, crmCustomer.payer_email, crmCustomer.email]
      .map(normalizeEmail)
      .filter(Boolean),
  );
  const targetPhones = new Set(
    [billingCustomer.phone, crmCustomer.payer_phone, crmCustomer.phone]
      .map(normalizeIsraeliPhone)
      .filter((p) => p.length >= 7),
  );
  const targetNames = Array.from(
    new Set(
      [billingCustomer.name, crmCustomer.payer_name, crmCustomer.organization, crmCustomer.full_name]
        .map(normalizeTextForMatch)
        .filter(Boolean),
    ),
  );
  const targetTokenSets = targetNames
    .map((n) => significantTokens(n))
    .filter((t) => t.length > 0);

  const scored: import("../shared/types.js").SumitCustomerMatchSuggestion[] = [];

  for (const sc of sumitCustomers) {
    let score = 0;
    const reasons: string[] = [];

    const scCompany = normalizeDigits(sc.company_number);
    if (targetCompanyNum && targetCompanyNum.length >= 5 && scCompany && scCompany === targetCompanyNum) {
      score += 100;
      reasons.push("ח.פ. / ת.ז. זהה");
    }

    const scEmail = normalizeEmail(sc.email);
    if (scEmail && targetEmails.has(scEmail)) {
      score += 95;
      reasons.push("אימייל זהה");
    }

    const scPhone = normalizeIsraeliPhone(sc.phone);
    if (scPhone && scPhone.length >= 7 && targetPhones.has(scPhone)) {
      score += 95;
      reasons.push("טלפון זהה");
    }

    const scNameNorm = normalizeTextForMatch(sc.name);
    if (scNameNorm) {
      if (targetNames.includes(scNameNorm)) {
        score += 90;
        reasons.push("שם זהה");
      } else {
        const substringMatch = targetNames.some(
          (tn) => tn.length >= 3 && (scNameNorm.includes(tn) || tn.includes(scNameNorm)),
        );
        if (substringMatch) {
          score += 75;
          reasons.push("שם דומה");
        } else {
          const scTokens = new Set(significantTokens(scNameNorm));
          if (scTokens.size > 0) {
            let bestOverlap = 0;
            for (const tTokens of targetTokenSets) {
              const overlap = tTokens.filter((t) => scTokens.has(t)).length;
              const minLen = Math.min(tTokens.length, scTokens.size);
              if (overlap > 0 && minLen > 0) {
                const ratio = overlap / minLen;
                if (ratio > bestOverlap) bestOverlap = ratio;
              }
            }
            if (bestOverlap >= 0.5 && scTokens.size >= 1) {
              score += Math.round(50 + bestOverlap * 20);
              reasons.push("שם דומה");
            }
          }
        }
      }
    }

    if (score >= 60) {
      scored.push({ customer: sc, score, reasons });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.customer.name.localeCompare(b.customer.name, "he"));
  return scored.slice(0, 5);
}

const ORG_PREFIX_WORDS = new Set([
  "גן",
  "מתנס",
  "מתנ״ס",
  'מתנ"ס',
  "בית",
  "עיריית",
  "מועצה",
  "מועצת",
  "מרכז",
  "חברת",
  "עמותת",
  "קבוצת",
]);

export function buildSumitDocumentWhatsappMessage(params: {
  document_type: SumitIssueDocumentType;
  customer_name: string;
  contact_name?: string;
  description: string;
  total_ils: number;
  doc_number: number | null;
  document_url: string | null;
  sender_name: string;
  phone: string;
}): { text: string; url: string | null } {
  const personName = (params.contact_name ?? "").trim();
  const rawName = personName || params.customer_name.trim();
  const tokens = rawName.split(/\s+/).filter(Boolean);
  const greetingTarget =
    tokens.length === 0
      ? ""
      : ORG_PREFIX_WORDS.has(tokens[0]!)
        ? rawName
        : tokens[0]!;
  const greeting = greetingTarget ? `היי ${greetingTarget},` : "שלום,";
  const amountText = formatIls(params.total_ils);
  const numPart = params.doc_number ? ` מס׳ ${params.doc_number}` : "";
  const descPart = params.description.trim() ? ` עבור ${params.description.trim()}` : "";

  const lines: string[] = [greeting];
  if (params.document_type === "payment_request") {
    lines.push(`מצרף דרישת תשלום${numPart}${descPart} על סך ${amountText}.`);
  } else {
    lines.push(`תודה רבה על התשלום! מצרף קבלה${numPart}${descPart} על סך ${amountText}.`);
  }
  if (params.document_url) {
    lines.push(params.document_url);
  }
  if (params.sender_name.trim()) {
    lines.push(`תודה, ${params.sender_name.trim()}`);
  }
  const text = lines.join("\n");
  const waPhone = normalizePhoneForWa(params.phone);
  const url = waPhone ? `https://wa.me/${waPhone}?text=${encodeURIComponent(text)}` : null;
  return { text, url };
}
