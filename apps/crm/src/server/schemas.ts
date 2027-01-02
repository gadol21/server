import { z } from "zod";
import {
  normalizePaymentLinksByDuration,
  PAYMENT_LINK_DURATION_MAX,
  PAYMENT_LINK_DURATION_MIN,
  PAYMENT_LINK_MAX_LENGTH,
} from "../shared/paymentLinks.js";
import { doInstallmentsMatchPrice } from "../shared/paymentTerms.js";
import {
  EVENT_KINDS,
  MANUAL_ACTIVITY_KINDS,
  MANUAL_PAYMENT_METHODS,
  PAYMENT_SOURCES,
  PAYMENT_STATUSES,
  PAYMENT_TERMS,
  PERFORMANCE_STATUSES,
  PRODUCT_KINDS,
  RELATIVE_PAYMENT_TERMS,
  SUMIT_ISSUE_DOCUMENT_TYPES,
  SUMIT_LINE_MODES,
  SUMIT_PAYMENT_METHODS,
  type RecurrenceIntervalWeeks,
} from "../shared/types.js";
import { ApiError } from "./db.js";

export const KEY_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const trimmedString = z.string().trim();

const nullableDurationSchema = z.preprocess((val) => {
  if (val === "" || val === null || val === undefined) return null;
  return val;
}, z.coerce.number({ message: "משך לא תקין" }).int().min(15, "משך מינימלי 15 דקות").max(720, "משך מקסימלי 12 שעות").nullable());

const nullableAmountSchema = z.preprocess((val) => {
  if (val === "" || val === null || val === undefined) return null;
  return val;
}, z.coerce.number({ message: "סכום לא תקין" }).finite().min(0, "הסכום חייב להיות חיובי").max(10_000_000, "הסכום גבוה מדי").nullable());

export const createCustomerSchema = z.object({
  full_name: trimmedString.min(1, "שם מלא הוא שדה חובה").describe("Customer or student full name (required)."),
  role: trimmedString.max(120, "תפקיד ארוך מדי").optional().describe("Contact job title or role (e.g. מנהלת תרבות, תלמיד/ה)."),
  id_number: trimmedString.optional().describe("ID number or business/company registration number (ח.פ / ת.ז)."),
  phone: trimmedString.optional().describe("Phone number (e.g. 050-1234567 or +972501234567)."),
  email: trimmedString.optional().describe("Email address."),
  address: trimmedString.optional().describe("Street address."),
  city: trimmedString.optional().describe("City or locality."),
  region: trimmedString.optional().describe("Geographic region."),
  organization: trimmedString.optional().describe("Organization, company, school, or institution name."),
  status: trimmedString
    .optional()
    .describe("Status key (e.g. 'new', 'hot', 'interested', 'active', 'irrelevant'). Call get_crm_config for valid keys."),
  products: z
    .array(trimmedString)
    .optional()
    .describe("Array of product keys interested in (e.g. ['sing_along', 'vocal_lesson']). Call get_crm_config for valid keys."),
  next_contact_date: trimmedString
    .nullable()
    .optional()
    .describe("Next contact date in YYYY-MM-DD format, or null/empty to leave unset."),
  notes: trimmedString.optional().describe("Free-text notes about the customer or student."),
  tags: trimmedString.optional().describe("Comma-separated tags."),
  payer_name: trimmedString
    .max(255, "שם המשלם ארוך מדי")
    .optional()
    .describe("Optional payer full name when someone else pays or receives communications (all WhatsApp/email messages route to the payer)."),
  payer_phone: trimmedString
    .max(100, "טלפון המשלם ארוך מדי")
    .optional()
    .describe("Payer phone number (required when payer_name is provided; used for calls, WhatsApp, and payment reminders)."),
  payer_email: trimmedString
    .max(255, "אימייל המשלם ארוך מדי")
    .optional()
    .describe("Optional payer email address (used for offer and follow-up emails when set)."),
  lesson_default_duration: nullableDurationSchema
    .optional()
    .describe("Optional default vocal lesson duration in minutes for this student."),
  lesson_default_price_ils: nullableAmountSchema
    .optional()
    .describe("Optional default vocal lesson price in ILS for this student."),
  lesson_default_location: trimmedString
    .max(255, "המיקום ארוך מדי")
    .optional()
    .describe("Optional default vocal lesson location or Zoom link for this student."),
  prepaid_lesson_credits: z.coerce
    .number()
    .int()
    .min(0)
    .max(500)
    .optional()
    .describe("Number of remaining prepaid bundle (כרטיסייה) lesson credits."),
  trusted_student: z
    .boolean()
    .optional()
    .describe(
      "Trusted vocal student who may pay in cash or after the lesson; defaults new lessons to skip the day-before payment reminder while keeping the day-after reminder if still unpaid.",
    ),
});

export const updateCustomerSchema = z.object({
  full_name: trimmedString.min(1, "שם מלא הוא שדה חובה").optional().describe("Updated customer/student full name."),
  role: trimmedString.max(120, "תפקיד ארוך מדי").optional().describe("Updated job title or role."),
  id_number: trimmedString.optional().describe("Updated ID / business number."),
  phone: trimmedString.optional().describe("Updated phone number."),
  email: trimmedString.optional().describe("Updated email address."),
  address: trimmedString.optional().describe("Updated street address."),
  city: trimmedString.optional().describe("Updated city."),
  region: trimmedString.optional().describe("Updated region."),
  organization: trimmedString.optional().describe("Updated organization name."),
  status: trimmedString.optional().describe("Updated status key. Call get_crm_config for valid keys."),
  products: z
    .array(trimmedString)
    .optional()
    .describe("Replacement array of product keys. Call get_crm_config for valid keys."),
  next_contact_date: trimmedString
    .nullable()
    .optional()
    .describe("Updated next contact date (YYYY-MM-DD), or null / empty string to clear."),
  notes: trimmedString.optional().describe("Updated notes (replaces existing notes)."),
  followup_due_at: trimmedString
    .nullable()
    .optional()
    .describe("Follow-up due timestamp (YYYY-MM-DDTHH:MM:SS), or null / empty string to clear."),
  tags: trimmedString.optional().describe("Updated comma-separated tags."),
  payer_name: trimmedString
    .max(255, "שם המשלם ארוך מדי")
    .optional()
    .describe("Optional payer full name."),
  payer_phone: trimmedString
    .max(100, "טלפון המשלם ארוך מדי")
    .optional()
    .describe("Payer phone number (required whenever payer_name is non-empty)."),
  payer_email: trimmedString
    .max(255, "אימייל המשלם ארוך מדי")
    .optional()
    .describe("Optional payer email address."),
  lesson_default_duration: nullableDurationSchema
    .optional()
    .describe("Optional default vocal lesson duration in minutes."),
  lesson_default_price_ils: nullableAmountSchema
    .optional()
    .describe("Optional default vocal lesson price in ILS."),
  lesson_default_location: trimmedString
    .max(255, "המיקום ארוך מדי")
    .optional()
    .describe("Optional default vocal lesson location."),
  prepaid_lesson_credits: z.coerce
    .number()
    .int()
    .min(0)
    .max(500)
    .optional()
    .describe("Updated prepaid lesson credits balance."),
  trusted_student: z
    .boolean()
    .optional()
    .describe(
      "Trusted vocal student who may pay in cash or after the lesson; defaults new lessons to skip the day-before payment reminder while keeping the day-after reminder if still unpaid.",
    ),
});

export const manualActivityKindSchema = z.enum(MANUAL_ACTIVITY_KINDS);

export const createActivitySchema = z.object({
  kind: manualActivityKindSchema.default("note").describe("Activity type: 'note', 'call', 'meeting', or 'quote'."),
  content: trimmedString
    .min(1, "תוכן הפעילות הוא שדה חובה")
    .max(10_000, "תוכן הפעילות ארוך מדי")
    .describe("Activity text / summary."),
  amount_ils: nullableAmountSchema
    .optional()
    .describe("Optional price/quote amount in ILS (used when kind is 'quote')."),
  next_contact_date: trimmedString
    .nullable()
    .optional()
    .describe("Optional next contact date (YYYY-MM-DD) to update on the customer in the same action, or null/empty to clear. Omit to keep unchanged."),
});

export const updateActivitySchema = z
  .object({
    kind: manualActivityKindSchema.optional().describe("Updated activity type ('note', 'call', 'meeting', or 'quote')."),
    content: trimmedString
      .min(1, "תוכן הפעילות הוא שדה חובה")
      .max(10_000, "תוכן הפעילות ארוך מדי")
      .optional()
      .describe("Updated activity text."),
    amount_ils: nullableAmountSchema
      .optional()
      .describe("Updated quote amount in ILS, or null to clear."),
  })
  .refine((data) => data.kind !== undefined || data.content !== undefined || data.amount_ils !== undefined, {
    message: "יש לספק לפחות שדה אחד לעדכון",
  });

export const settingsSchema = z.object({
  business_name: trimmedString.min(1, "שם העסק הוא שדה חובה").describe("Business display name."),
  sender_name: trimmedString.min(1, "שם השולח הוא שדה חובה").describe("Email sender display name."),
  followup_days: z.coerce
    .number()
    .int()
    .min(1, "מספר ימי מעקב חייב להיות לפחות 1")
    .max(365)
    .describe("Number of days after an offer email before sending an automated follow-up (1-365)."),
  whatsapp_template: z
    .string()
    .min(1, "תבנית הוואטסאפ לא יכולה להיות ריקה")
    .describe("WhatsApp message template supporting {first_name}, {full_name}, {product_title}, {summary}, {links}, {business_name}, {sender_name}."),
  followup_subject: trimmedString
    .min(1, "נושא מייל המעקב לא יכול להיות ריק")
    .describe("Automated follow-up email subject template."),
  followup_body: z
    .string()
    .min(1, "תוכן מייל המעקב לא יכול להיות ריק")
    .describe("Automated follow-up email body template."),
  payment_link_whatsapp_template: z
    .string()
    .optional()
    .describe("WhatsApp template used when sending a payment link on scheduling."),
  payment_reminder_before_template: z
    .string()
    .optional()
    .describe("WhatsApp template used for day-before unpaid payment reminders."),
  payment_reminder_after_template: z
    .string()
    .optional()
    .describe("WhatsApp template used for day-after unpaid payment reminders."),
});

export const statusSchema = z.object({
  label: trimmedString
    .min(1, "שם הסטטוס הוא שדה חובה")
    .max(120)
    .describe("Display label for the status."),
  sort_order: z.coerce
    .number()
    .int()
    .min(0)
    .max(9999)
    .optional()
    .describe("Display sort order (lower values appear first)."),
});

export const productKindSchema = z.enum(PRODUCT_KINDS);
export const eventKindSchema = z.enum(EVENT_KINDS);
export const paymentStatusSchema = z.enum(PAYMENT_STATUSES);
export const paymentSourceSchema = z.enum(PAYMENT_SOURCES);
export const relativePaymentTermsSchema = z.enum(RELATIVE_PAYMENT_TERMS);
export const paymentTermsSchema = z.enum(PAYMENT_TERMS);

export const quickProductSchema = z.object({
  title: trimmedString
    .min(1, "שם המוצר הוא שדה חובה")
    .max(255)
    .describe("Product display title."),
  kind: productKindSchema.optional().describe("Optional kind: 'performance' or 'lesson'."),
});

export const productSchema = z.object({
  title: trimmedString.min(1, "שם המוצר הוא שדה חובה").describe("Product display title."),
  summary: z.string().default("").describe("Short product description inserted into {summary}."),
  videos: z
    .array(trimmedString)
    .default([])
    .transform((arr) => arr.filter(Boolean))
    .describe("List of video URLs (e.g. YouTube links)."),
  pdf: trimmedString.default("").describe("Optional PDF brochure URL."),
  email_subject: trimmedString.min(1, "נושא המייל הוא שדה חובה").describe("Offer email subject template."),
  email_body: z.string().min(1, "תוכן המייל לא יכול להיות ריק").describe("Offer email body template."),
  sort_order: z.coerce.number().int().min(0).max(9999).default(100).describe("Display sort order."),
  kind: productKindSchema.default("performance").describe("Whether this product is a 'performance' or 'lesson'."),
  default_duration_minutes: nullableDurationSchema
    .optional()
    .describe("Optional default duration in minutes."),
  default_price_ils: nullableAmountSchema
    .optional()
    .describe("Optional default price in ILS."),
  payment_link: trimmedString
    .max(PAYMENT_LINK_MAX_LENGTH, "קישור התשלום ארוך מדי")
    .default("")
    .describe("Default pre-configured Sumit payment page URL for this product/lesson type."),
  payment_links_by_duration: z
    .record(z.string(), trimmedString.max(PAYMENT_LINK_MAX_LENGTH, "קישור התשלום ארוך מדי"))
    .optional()
    .default({})
    .superRefine((map, ctx) => {
      const seen = new Set<number>();
      for (const [rawKey, rawVal] of Object.entries(map)) {
        const key = rawKey.trim();
        const val = rawVal.trim();
        if (!val) continue;
        if (!/^\d+$/.test(key)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `משך האירוע לקישור תשלום חייב להיות מספר דקות תקין (${PAYMENT_LINK_DURATION_MIN}–${PAYMENT_LINK_DURATION_MAX})`,
            path: [rawKey],
          });
          continue;
        }
        const mins = Number.parseInt(key, 10);
        if (mins < PAYMENT_LINK_DURATION_MIN || mins > PAYMENT_LINK_DURATION_MAX) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `משך האירוע לקישור תשלום חייב להיות בין ${PAYMENT_LINK_DURATION_MIN} ל-${PAYMENT_LINK_DURATION_MAX} דקות`,
            path: [rawKey],
          });
          continue;
        }
        if (seen.has(mins)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `קיים יותר מקישור תשלום אחד למשך ${mins} דקות`,
            path: [rawKey],
          });
          continue;
        }
        seen.add(mins);
        if (!/^https?:\/\/\S+$/i.test(val)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `קישור התשלום למשך ${mins} דקות חייב להתחיל ב-https:// או http://`,
            path: [rawKey],
          });
        }
      }
    })
    .transform((map) => normalizePaymentLinksByDuration(map))
    .describe(
      "Optional map of duration in minutes (e.g. {'45': 'https://...', '60': 'https://...'}) to Sumit payment page URLs. Overrides payment_link when a lesson or event matches that duration.",
    ),
  supports_recurrence: z
    .boolean()
    .optional()
    .describe("Whether events of this product can be scheduled as weekly recurring series."),
  uses_prepaid_credits: z
    .boolean()
    .optional()
    .describe("Whether events of this product consume prepaid lesson bundle credits."),
  default_payment_terms: relativePaymentTermsSchema
    .optional()
    .describe("Default payment terms for new events of this product (e.g. 'same_day', 'end_of_month', 'net_15', 'net_30')."),
  default_reminder_before: z
    .boolean()
    .optional()
    .describe("Default setting for sending payment reminder before the event."),
  default_reminder_after: z
    .boolean()
    .optional()
    .describe("Default setting for sending payment reminder after the payment due date."),
  track_missing_next_event: z
    .boolean()
    .optional()
    .describe("Whether to flag active customers of this product when they have no upcoming scheduled event."),
  sumit_item_name: trimmedString
    .max(255, "שם הפריט ב-Sumit ארוך מדי")
    .optional()
    .default("")
    .describe("Optional exact Sumit income item name used when issuing documents for this product (defaults to product title)."),
});

export const sendOfferEmailSchema = z.object({
  subject: trimmedString.min(1, "נושא המייל הוא שדה חובה").max(500).optional(),
  body: z.string().trim().min(1, "תוכן המייל לא יכול להיות ריק").max(20_000).optional(),
});

export function parsePositiveId(raw: string): number {
  if (!/^\d+$/.test(raw)) throw new ApiError("מזהה לא תקין", 400);
  const n = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(n) || n <= 0) throw new ApiError("מזהה לא תקין", 400);
  return n;
}

export const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_24H_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isValidIsoDate(val: string): boolean {
  if (!ISO_DATE_RE.test(val)) return false;
  const [yStr, mStr, dStr] = val.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const nullableEventTimeSchema = z.preprocess((val) => {
  if (val === "" || val === null || val === undefined) return null;
  return typeof val === "string" ? val.trim() : val;
}, z.string().regex(TIME_24H_RE, "שעה לא תקינה (HH:MM)").nullable());

const nullableIsoDateSchema = z.preprocess((val) => {
  if (val === "" || val === null || val === undefined) return null;
  return typeof val === "string" ? val.trim() : val;
}, z.string().refine((v) => isValidIsoDate(v), "תאריך לא תקין (YYYY-MM-DD)").nullable());

const nullableProductKeySchema = z.preprocess((val) => {
  if (val === "" || val === null || val === undefined) return null;
  return typeof val === "string" ? val.trim() : val;
}, z.string().min(1).max(64).nullable());

const requiredIsoDateSchema = trimmedString.refine(
  (v) => isValidIsoDate(v),
  "תאריך האירוע חייב להיות בפורמט YYYY-MM-DD",
);

const nullableSumitDocIdSchema = z.preprocess((val) => {
  if (val === "" || val === null) return null;
  if (val === undefined) return undefined;
  return val;
}, z.coerce.number({ message: "מזהה קבלת Sumit לא תקין" }).int("מזהה קבלת Sumit לא תקין").positive("מזהה קבלת Sumit לא תקין").nullable());

export const performanceStatusSchema = z.enum(PERFORMANCE_STATUSES);

export const createPerformanceSchema = z.object({
  customer_id: z.coerce
    .number({ message: "יש לבחור לקוח" })
    .int()
    .positive("יש לבחור לקוח")
    .describe("Numeric customer ID linked to this event."),
  event_date: requiredIsoDateSchema.describe("Event date in YYYY-MM-DD format (required)."),
  event_time: nullableEventTimeSchema
    .optional()
    .describe("Optional start time in 24-hour HH:MM format, or null."),
  duration_minutes: z.coerce
    .number({ message: "משך לא תקין" })
    .int()
    .min(15, "משך מינימלי 15 דקות")
    .max(720, "משך מקסימלי 12 שעות")
    .default(60)
    .describe("Duration in minutes (default 60 for performances, 45 for lessons)."),
  product_key: nullableProductKeySchema
    .optional()
    .describe("Optional product/lesson type key from CRM settings, or null."),
  event_kind: eventKindSchema
    .optional()
    .describe("Optional event kind: 'performance' or 'lesson' (inferred from product if omitted)."),
  location: trimmedString
    .max(255, "המיקום ארוך מדי")
    .default("")
    .describe("Venue, studio, address, or Zoom link."),
  price_ils: nullableAmountSchema
    .optional()
    .describe("Optional agreed price in ILS."),
  status: performanceStatusSchema
    .optional()
    .describe(
      "Optional lifecycle status ('scheduled', 'completed', or 'canceled'). Omit to auto-resolve ('completed' once scheduled end time passes, otherwise 'scheduled').",
    ),
  notes: trimmedString
    .max(5000, "ההערה ארוכה מדי")
    .default("")
    .describe("Notes specific to this event or lesson."),
  skip_automations: z
    .boolean()
    .default(false)
    .describe("If true, skip reminders for this event."),
  activate_customer: z
    .boolean()
    .default(false)
    .describe("If true, set customer status to 'active' and clear any pending quote follow-up email."),
  payment_reminders_enabled: z
    .boolean()
    .optional()
    .describe("Legacy combined toggle for day-before and day-after unpaid payment reminders."),
  payment_reminder_before_enabled: z
    .boolean()
    .optional()
    .describe("Enable day-before unpaid payment reminder (defaults to false for trusted students and performances, true for regular lessons)."),
  payment_reminder_after_enabled: z
    .boolean()
    .optional()
    .describe("Enable day-after unpaid payment reminder (defaults to true for lessons, false for performances)."),
  payment_terms: paymentTermsSchema
    .optional()
    .describe(
      "Payment terms: 'same_day' (default), 'end_of_month', 'net_15', 'net_30', 'net_45', 'net_60', 'specific_date', or 'installments'.",
    ),
  payment_due_date: nullableIsoDateSchema
    .optional()
    .describe("Explicit due date (YYYY-MM-DD), required when payment_terms is 'specific_date'."),
  payment_installments: z
    .array(
      z.object({
        id: z.coerce.number().int().positive().optional(),
        due_date: requiredIsoDateSchema.describe("Installment due date (YYYY-MM-DD)."),
        amount_ils: z.coerce
          .number({ message: "סכום תשלום לא תקין" })
          .finite()
          .positive("סכום כל תשלום חייב להיות גדול מ-0")
          .max(10_000_000, "הסכום גבוה מדי")
          .describe("Installment amount in ILS (must be > 0)."),
        label: trimmedString.max(120, "תיאור התשלום ארוך מדי").default(""),
      }),
    )
    .max(24, "ניתן להגדיר עד 24 תשלומים")
    .optional()
    .describe("Split payment schedule (at least 2 items summing to price_ils), required when payment_terms is 'installments'."),
  payment_status: paymentStatusSchema.optional().describe("Optional initial payment status ('unpaid' or 'paid')."),
  payment_source: paymentSourceSchema.optional().describe("Optional payment source ('none', 'sumit', 'manual', 'manual_cash', 'bundle')."),
  paid_at: nullableIsoDateSchema.optional().describe("Optional paid date (YYYY-MM-DD)."),
  settle_sumit_doc_id: nullableSumitDocIdSchema
    .optional()
    .describe(
      "Optional pending Sumit receipt doc_id to settle and correlate with this newly scheduled lesson. Pass null to explicitly skip settling any pending receipt; omit to auto-settle only when a single unambiguous pending receipt matches.",
    ),
}).superRefine((data, ctx) => {
  if (data.payment_terms === "specific_date" && !data.payment_due_date) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["payment_due_date"],
      message: "יש לבחור תאריך לתשלום",
    });
  }
  if (data.payment_terms === "installments") {
    const items = data.payment_installments ?? [];
    if (items.length < 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["payment_installments"],
        message: "בתשלום מפוצל יש להגדיר לפחות 2 תשלומים",
      });
    } else if (!doInstallmentsMatchPrice(data.price_ils, items)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["payment_installments"],
        message: "סכום התשלומים המפוצלים חייב להיות שווה בדיוק למחיר האירוע",
      });
    }
  }
});

export const paymentInstallmentInputSchema = z.object({
  id: z.coerce.number().int().positive().optional(),
  due_date: requiredIsoDateSchema.describe("Installment due date (YYYY-MM-DD)."),
  amount_ils: z.coerce
    .number({ message: "סכום תשלום לא תקין" })
    .finite()
    .positive("סכום כל תשלום חייב להיות גדול מ-0")
    .max(10_000_000, "הסכום גבוה מדי")
    .describe("Installment amount in ILS (must be > 0)."),
  label: trimmedString.max(120, "תיאור התשלום ארוך מדי").default(""),
});

export const updatePerformanceSchema = z
  .object({
    customer_id: z.coerce
      .number({ message: "מזהה לקוח לא תקין" })
      .int()
      .positive("יש לבחור לקוח")
      .optional()
      .describe("Updated customer ID."),
    event_date: requiredIsoDateSchema
      .optional()
      .describe("Updated event date (YYYY-MM-DD)."),
    event_time: nullableEventTimeSchema
      .optional()
      .describe("Updated start time (HH:MM), or null to clear."),
    duration_minutes: z.coerce
      .number({ message: "משך לא תקין" })
      .int()
      .min(15, "משך מינימלי 15 דקות")
      .max(720, "משך מקסימלי 12 שעות")
      .optional()
      .describe("Updated duration in minutes (15-720)."),
    product_key: nullableProductKeySchema
      .optional()
      .describe("Updated product/lesson key, or null to clear."),
    event_kind: eventKindSchema
      .optional()
      .describe("Updated event kind ('performance' or 'lesson')."),
    location: trimmedString
      .max(255, "המיקום ארוך מדי")
      .optional()
      .describe("Updated location/venue."),
    price_ils: nullableAmountSchema
      .optional()
      .describe("Updated price in ILS, or null to clear."),
    status: performanceStatusSchema
      .optional()
      .describe("Updated lifecycle status ('scheduled', 'completed', or 'canceled')."),
    notes: trimmedString
      .max(5000, "ההערה ארוכה מדי")
      .optional()
      .describe("Updated notes."),
    skip_automations: z
      .boolean()
      .optional()
      .describe("Updated flag to opt out of reminders."),
    payment_reminders_enabled: z
      .boolean()
      .optional()
      .describe("Legacy combined toggle for day-before and day-after unpaid reminders."),
    payment_reminder_before_enabled: z
      .boolean()
      .optional()
      .describe("Enable/disable day-before unpaid payment reminder."),
    payment_reminder_after_enabled: z
      .boolean()
      .optional()
      .describe("Enable/disable day-after unpaid payment reminder."),
    payment_terms: paymentTermsSchema
      .optional()
      .describe(
        "Updated payment terms ('same_day', 'end_of_month', 'net_15', 'net_30', 'net_45', 'net_60', 'specific_date', or 'installments').",
      ),
    payment_due_date: nullableIsoDateSchema
      .optional()
      .describe("Explicit due date (YYYY-MM-DD) when payment_terms is 'specific_date', or null to clear."),
    payment_installments: z
      .array(paymentInstallmentInputSchema)
      .max(24, "ניתן להגדיר עד 24 תשלומים")
      .optional()
      .describe("Updated split payment installments (at least 2 items summing to price_ils)."),
    payment_status: paymentStatusSchema
      .optional()
      .describe("Updated payment status ('unpaid' or 'paid')."),
    payment_source: paymentSourceSchema
      .optional()
      .describe("Updated payment source."),
    paid_at: nullableIsoDateSchema
      .optional()
      .describe("Updated paid date (YYYY-MM-DD) or null."),
    payment_reminder_snoozed_until: nullableIsoDateSchema
      .optional()
      .describe(
        "Optional ISO date (YYYY-MM-DD) until which unpaid payment reminders and Today alerts are snoozed, or null to clear.",
      ),
  })
  .refine((data) => Object.values(data).some((v) => v !== undefined), {
    message: "יש לספק לפחות שדה אחד לעדכון",
  })
  .superRefine((data, ctx) => {
    if (data.payment_terms === "specific_date" && data.payment_due_date === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["payment_due_date"],
        message: "יש לבחור תאריך לתשלום",
      });
    }
    if (data.payment_installments !== undefined) {
      const effectiveIsInstallments =
        data.payment_terms === undefined || data.payment_terms === "installments";
      if (effectiveIsInstallments && data.payment_installments.length < 2) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["payment_installments"],
          message: "בתשלום מפוצל יש להגדיר לפחות 2 תשלומים",
        });
      } else if (
        effectiveIsInstallments &&
        data.price_ils !== undefined &&
        !doInstallmentsMatchPrice(data.price_ils, data.payment_installments)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["payment_installments"],
          message: "סכום התשלומים המפוצלים חייב להיות שווה בדיוק למחיר האירוע",
        });
      }
    }
  });

const optionalInstallmentIdSchema = z.preprocess(
  (val) => (val === "" || val === null || val === undefined ? undefined : val),
  z.coerce.number().int().positive("מזהה תשלום לא תקין").optional(),
);

export const snoozePaymentReminderSchema = z.object({
  until: nullableIsoDateSchema.describe(
    "ISO date (YYYY-MM-DD) until which the payment reminder is snoozed, or null to clear.",
  ),
  installment_id: optionalInstallmentIdSchema.describe(
    "Optional installment ID when snoozing a single split-payment reminder.",
  ),
});

export const reminderActionInstallmentSchema = z.object({
  installment_id: optionalInstallmentIdSchema.describe(
    "Optional installment ID when acting on a single split-payment reminder.",
  ),
});

export const updatePaymentSchema = z.object({
  payment_status: paymentStatusSchema.describe("New payment status: 'unpaid' or 'paid'."),
  payment_source: paymentSourceSchema
    .optional()
    .describe("Source of payment ('manual', 'manual_cash', 'sumit', 'bundle', 'none')."),
  paid_at: nullableIsoDateSchema.optional().describe("Date paid (YYYY-MM-DD); defaults to today when marking paid."),
});

export const recurrenceIntervalWeeksSchema = z.coerce
  .number({ message: "תדירות חזרה לא תקינה (1 או 2 שבועות)" })
  .int()
  .refine((v): v is RecurrenceIntervalWeeks => v === 1 || v === 2, {
    message: "תדירות חזרה חייבת להיות 1 (כל שבוע) או 2 (פעם בשבועיים)",
  });

export const createRecurringSeriesSchema = z.object({
  customer_id: z.coerce
    .number({ message: "יש לבחור לקוח" })
    .int()
    .positive("יש לבחור לקוח")
    .describe("Customer ID."),
  product_key: nullableProductKeySchema
    .optional()
    .describe("Service product key (defaults to first lesson product if present)."),
  start_date: requiredIsoDateSchema.describe("First event date (YYYY-MM-DD)."),
  end_date: nullableIsoDateSchema.optional().describe("Optional last date (YYYY-MM-DD), or null for ongoing."),
  weekday: z.coerce
    .number({ message: "יום בשבוע לא תקין (0-6)" })
    .int()
    .min(0, "יום בשבוע לא תקין (0-6)")
    .max(6, "יום בשבוע לא תקין (0-6)")
    .optional()
    .describe("Weekday 0 (Sunday) .. 6 (Saturday); defaults to start_date weekday."),
  interval_weeks: recurrenceIntervalWeeksSchema
    .default(1)
    .describe("Recurrence interval in weeks: 1 = weekly (default), 2 = every two weeks (biweekly)."),
  event_time: nullableEventTimeSchema.optional().describe("Recurring event time (HH:MM)."),
  duration_minutes: z.coerce
    .number({ message: "משך אירוע לא תקין" })
    .int()
    .min(15, "משך מינימלי 15 דקות")
    .max(720, "משך מקסימלי 12 שעות")
    .default(45)
    .describe("Event duration in minutes (default 45)."),
  location: trimmedString.max(255, "המיקום ארוך מדי").default("").describe("Event location or Zoom link."),
  price_ils: nullableAmountSchema.optional().describe("Price per event in ILS."),
  notes: trimmedString.max(5000, "ההערה ארוכה מדי").default("").describe("Series notes."),
  payment_reminders_enabled: z
    .boolean()
    .optional()
    .describe("Legacy combined toggle for day-before/day-after unpaid reminders."),
  payment_reminder_before_enabled: z
    .boolean()
    .optional()
    .describe("Enable day-before unpaid payment reminder (defaults to false for trusted customers, true otherwise)."),
  payment_reminder_after_enabled: z
    .boolean()
    .optional()
    .describe("Enable day-after unpaid payment reminder (defaults to true)."),
  payment_terms: relativePaymentTermsSchema
    .optional()
    .describe("Payment terms applied to each event in the series ('same_day', 'end_of_month', 'net_15', 'net_30', 'net_45', 'net_60')."),
  activate_customer: z.boolean().default(true).describe("Mark customer as active."),
  settle_sumit_doc_id: nullableSumitDocIdSchema
    .optional()
    .describe(
      "Optional pending Sumit receipt doc_id to settle and correlate with the first scheduled event in this recurring series. Pass null to skip settling any pending receipt.",
    ),
});

export const updateRecurringSeriesFromDateSchema = z.object({
  from_date: requiredIsoDateSchema.describe("First occurrence date (YYYY-MM-DD) to apply changes from onward."),
  target_date: requiredIsoDateSchema
    .optional()
    .describe("Optional new date (YYYY-MM-DD) for the anchor occurrence; shifts all future occurrences by the exact delta."),
  product_key: nullableProductKeySchema.optional(),
  weekday: z.coerce
    .number({ message: "יום בשבוע לא תקין (0-6)" })
    .int()
    .min(0, "יום בשבוע לא תקין (0-6)")
    .max(6, "יום בשבוע לא תקין (0-6)")
    .optional(),
  interval_weeks: recurrenceIntervalWeeksSchema
    .optional()
    .describe("Optional new recurrence interval in weeks from this date onward (1 = weekly, 2 = biweekly)."),
  event_time: nullableEventTimeSchema.optional(),
  duration_minutes: z.coerce
    .number({ message: "משך אירוע לא תקין" })
    .int()
    .min(15, "משך מינימלי 15 דקות")
    .max(720, "משך מקסימלי 12 שעות")
    .optional(),
  location: trimmedString.max(255, "המיקום ארוך מדי").optional(),
  price_ils: nullableAmountSchema.optional(),
  end_date: nullableIsoDateSchema.optional(),
  notes: trimmedString.max(5000, "ההערה ארוכה מדי").optional(),
  payment_reminders_enabled: z.boolean().optional(),
  payment_reminder_before_enabled: z.boolean().optional(),
  payment_reminder_after_enabled: z.boolean().optional(),
  payment_terms: relativePaymentTermsSchema.optional(),
});

export const cancelRecurringSeriesFromDateSchema = z.object({
  from_date: requiredIsoDateSchema.describe("Cancel this occurrence date and all future occurrences (YYYY-MM-DD)."),
});

export const listPerformancesQuerySchema = z.object({
  from: trimmedString
    .refine((v) => v === "" || isValidIsoDate(v), "תאריך התחלה לא תקין (YYYY-MM-DD)")
    .transform((v) => v || undefined)
    .optional(),
  to: trimmedString
    .refine((v) => v === "" || isValidIsoDate(v), "תאריך סיום לא תקין (YYYY-MM-DD)")
    .transform((v) => v || undefined)
    .optional(),
  customer_id: z.preprocess(
    (val) => (val === "" || val === null || val === undefined ? undefined : val),
    z.coerce.number().int().positive("מזהה לקוח לא תקין").optional(),
  ),
  status: z.preprocess(
    (val) => (val === "" || val === null || val === undefined ? undefined : val),
    performanceStatusSchema.optional(),
  ),
  event_kind: z.preprocess(
    (val) => (val === "" || val === null || val === undefined ? undefined : val),
    eventKindSchema.optional(),
  ),
  payment_status: z.preprocess(
    (val) => (val === "" || val === null || val === undefined ? undefined : val),
    paymentStatusSchema.optional(),
  ),
});

export const internalSumitReceiptItemSchema = z.object({
  name: z.string().default(""),
  quantity: z.coerce.number().default(1),
  total: z.coerce.number().default(0),
  business_id: z.coerce.number().int().nullable().optional(),
});

export const internalSumitReceiptSchema = z.object({
  doc_id: z.coerce.number({ message: "מזהה מסמך Sumit לא תקין" }).int().positive("מזהה מסמך Sumit לא תקין"),
  number: z.coerce.number().int().nullable().optional(),
  date: requiredIsoDateSchema,
  customer: z.string().default(""),
  total_agorot: z.coerce.number({ message: "סכום קבלה לא תקין" }).int(),
  doc_type: z.coerce.number().int().default(2),
  is_credit: z.boolean().default(false),
  customer_phone: z.string().nullable().optional(),
  customer_email: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  items: z.array(internalSumitReceiptItemSchema).default([]),
});

export const internalSumitBatchSchema = z.object({
  receipts: z.array(internalSumitReceiptSchema).max(500, "ניתן לשלוח עד 500 קבלות בקריאה אחת"),
});

export const resolveSumitReceiptSchema = z.object({
  action: z.enum(["match_events", "prepaid_bundle", "append_sheet", "ignore"], {
    message: "פעולה לא תקינה לטיפול בקבלה",
  }),
  customer_id: z.coerce
    .number({ message: "מזהה לקוח לא תקין" })
    .int()
    .positive("מזהה לקוח לא תקין")
    .nullable()
    .optional(),
  performance_ids: z
    .array(z.coerce.number({ message: "מזהה אירוע לא תקין" }).int().positive("מזהה אירוע לא תקין"))
    .default([]),
  partial_payment: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      "When true with action='match_events' and a single event, records this receipt as a partial payment, marks the event 'partially_paid' (or 'paid' if remaining balance reaches 0), lowers the remaining balance, and splits the unpaid row in Google Sheets.",
    ),
  installment_id: optionalInstallmentIdSchema.describe(
    "Optional specific unpaid installment ID to settle when action='match_events' targets a single pre-split installments event.",
  ),
  bundle_lesson_count: z.coerce
    .number({ message: "מספר אירועים בכרטיסייה חייב להיות בין 1 ל-100" })
    .int("מספר אירועים בכרטיסייה חייב להיות מספר שלם")
    .min(1, "מספר אירועים בכרטיסייה חייב להיות לפחות 1")
    .max(100, "מספר אירועים בכרטיסייה לא יכול לעלות על 100")
    .nullable()
    .optional(),
  sheet_title: trimmedString.max(255, "תיאור השורה ארוך מדי (עד 255 תווים)").optional(),
  note: trimmedString.max(1000, "ההערה ארוכה מדי").optional(),
});

export const unassignSumitReceiptSchema = z.object({
  note: trimmedString.max(1000, "ההערה ארוכה מדי").optional(),
});

export const manualPaymentMethodSchema = z.enum(MANUAL_PAYMENT_METHODS, {
  message: "אמצעי תשלום לא תקין",
});

export const createManualReceiptSchema = z.object({
  doc_date: requiredIsoDateSchema.describe("Receipt date (YYYY-MM-DD)."),
  amount_ils: z.coerce
    .number({ message: "יש להזין סכום תקין בשקלים" })
    .refine((n) => Number.isFinite(n) && n > 0 && n <= 10_000_000, "הסכום חייב להיות גדול מ-0")
    .describe("Receipt amount in ILS (must be > 0)."),
  customer_id: z
    .preprocess(
      (val) => (val === "" || val === null || val === undefined ? null : val),
      z.coerce
        .number({ message: "מזהה לקוח לא תקין" })
        .int()
        .positive("מזהה לקוח לא תקין")
        .nullable(),
    )
    .optional()
    .describe("Optional CRM customer ID."),
  customer_name: trimmedString
    .max(255, "שם הלקוח ארוך מדי")
    .default("")
    .describe("Customer or payer name printed on the physical receipt."),
  doc_number: z
    .preprocess(
      (val) => (val === "" || val === null || val === undefined ? null : val),
      z.coerce
        .number({ message: "מספר קבלה חייב להיות מספר שלם חיובי" })
        .int("מספר קבלה חייב להיות מספר שלם חיובי")
        .positive("מספר קבלה חייב להיות מספר שלם חיובי")
        .max(9_000_000_000_000, "מספר קבלה גדול מדי")
        .nullable(),
    )
    .optional()
    .describe("Optional physical receipt number from the paper receipt book."),
  payment_method: manualPaymentMethodSchema
    .default("cash")
    .describe("Payment method ('cash', 'bank_transfer', 'bit_paybox', 'other'). Defaults to 'cash'."),
  description: trimmedString
    .max(1000, "התיאור ארוך מדי")
    .default("")
    .describe("Optional receipt description or item note."),
  action: z
    .enum(["pending", "match_events", "prepaid_bundle", "append_sheet"], {
      message: "פעולה לא תקינה לתיעוד קבלה ידנית",
    })
    .default("pending")
    .describe(
      "Immediate assignment action: 'pending' (save as pending_review), 'match_events', 'prepaid_bundle', or 'append_sheet'.",
    ),
  performance_ids: z
    .array(z.coerce.number({ message: "מזהה אירוע לא תקין" }).int().positive("מזהה אירוע לא תקין"))
    .default([])
    .describe("Event IDs to mark paid when action is 'match_events' or 'prepaid_bundle'."),
  partial_payment: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      "When true with action='match_events' and a single event, applies this receipt as a partial payment, lowers the open balance, and splits the unpaid row in Google Sheets.",
    ),
  installment_id: optionalInstallmentIdSchema.describe(
    "Optional specific unpaid installment ID to settle when action='match_events' targets a single pre-split installments event.",
  ),
  bundle_lesson_count: z
    .preprocess(
      (val) => (val === "" || val === null || val === undefined ? null : val),
      z.coerce
        .number({ message: "מספר אירועים בכרטיסייה חייב להיות בין 1 ל-100" })
        .int("מספר אירועים בכרטיסייה חייב להיות מספר שלם")
        .min(1, "מספר אירועים בכרטיסייה חייב להיות לפחות 1")
        .max(100, "מספר אירועים בכרטיסייה לא יכול לעלות על 100")
        .nullable(),
    )
    .optional()
    .describe("Total event count in the prepaid bundle when action is 'prepaid_bundle'."),
  sheet_title: trimmedString
    .max(255, "תיאור השורה ארוך מדי (עד 255 תווים)")
    .optional()
    .describe("Optional Income Google Sheet title."),
  note: trimmedString
    .max(1000, "ההערה ארוכה מדי")
    .optional()
    .describe("Optional resolution note."),
});

export const suggestManualReceiptSchema = z.object({
  doc_date: requiredIsoDateSchema.describe("Receipt date (YYYY-MM-DD)."),
  amount_ils: z.coerce
    .number({ message: "יש להזין סכום תקין בשקלים" })
    .refine((n) => Number.isFinite(n) && n > 0 && n <= 10_000_000, "הסכום חייב להיות גדול מ-0")
    .describe("Receipt amount in ILS (must be > 0)."),
  customer_id: z
    .preprocess(
      (val) => (val === "" || val === null || val === undefined ? null : val),
      z.coerce
        .number({ message: "מזהה לקוח לא תקין" })
        .int()
        .positive("מזהה לקוח לא תקין")
        .nullable(),
    )
    .optional()
    .describe("Optional CRM customer ID."),
  customer_name: trimmedString
    .max(255, "שם הלקוח ארוך מדי")
    .default("")
    .describe("Optional customer or payer name."),
  description: trimmedString
    .max(1000, "התיאור ארוך מדי")
    .default("")
    .describe("Optional receipt description or item note."),
  payment_method: manualPaymentMethodSchema
    .default("cash")
    .describe("Payment method."),
});

export const approveCalendarLessonImportSchema = z.object({
  customer_id: z.coerce
    .number({ message: "יש לבחור לקוח" })
    .int()
    .positive("יש לבחור לקוח"),
  product_key: nullableProductKeySchema.optional(),
  event_date: requiredIsoDateSchema,
  event_time: z.preprocess(
    (val) => (typeof val === "string" ? val.trim() : val),
    z.string().regex(TIME_24H_RE, "יש להזין שעה תקינה (HH:MM)"),
  ),
  duration_minutes: z.coerce
    .number({ message: "משך לא תקין" })
    .int()
    .min(15, "משך מינימלי 15 דקות")
    .max(720, "משך מקסימלי 12 שעות")
    .default(45),
  location: trimmedString.max(255, "המיקום ארוך מדי").default(""),
  price_ils: nullableAmountSchema.optional(),
  notes: trimmedString.max(5000, "ההערה ארוכה מדי").default(""),
  activate_customer: z.boolean().default(true),
  create_recurring_weekly: z.boolean().default(false),
  recurrence_interval_weeks: recurrenceIntervalWeeksSchema.optional(),
  series_end_date: nullableIsoDateSchema.optional(),
  payment_reminder_before_enabled: z.boolean().optional(),
  payment_reminder_after_enabled: z.boolean().optional(),
  payment_terms: paymentTermsSchema.optional(),
});

export const pushSubscriptionIdSchema = trimmedString.regex(
  /^[a-f0-9]{64}$/i,
  "מזהה מכשיר לא תקין",
);

export const pushPreferencesSchema = z.object({
  morning_digest_enabled: z.boolean(),
  morning_digest_time: z
    .string()
    .trim()
    .regex(TIME_24H_RE, "שעת תדריך הבוקר אינה תקינה (HH:MM)"),
  upcoming_event_enabled: z.boolean(),
  upcoming_event_lead_minutes: z.coerce
    .number({ message: "זמן ההתראה לפני אירוע אינו תקין" })
    .int()
    .min(15, "זמן ההתראה חייב להיות לפחות 15 דקות")
    .max(240, "זמן ההתראה יכול להיות עד 4 שעות"),
  payment_reminders_enabled: z.boolean(),
  payment_reminders_time: z
    .string()
    .trim()
    .regex(TIME_24H_RE, "שעת תזכורות התשלום אינה תקינה (HH:MM)"),
  sumit_receipts_enabled: z.boolean(),
  calendar_and_followups_enabled: z.boolean(),
});

export const pushPreferencesUpdateSchema = pushPreferencesSchema.extend({
  subscription_id: pushSubscriptionIdSchema.optional(),
  endpoint: trimmedString.min(1).max(2048).optional(),
});

export const pushSubscribeSchema = z.object({
  endpoint: trimmedString.min(1, "כתובת התראה לא תקינה").max(2048, "כתובת התראה ארוכה מדי"),
  keys: z.object({
    p256dh: trimmedString.min(1, "מפתח הצפנה חסר").max(255),
    auth: trimmedString.min(1, "מפתח אימות חסר").max(255),
  }),
  preferences: pushPreferencesSchema.optional(),
});

export const pushStatusSchema = z.object({
  endpoint: trimmedString.min(1).max(2048),
});

export const pushUnsubscribeSchema = z
  .object({
    endpoint: trimmedString.min(1).max(2048).optional(),
    id: pushSubscriptionIdSchema.optional(),
  })
  .refine((data) => Boolean(data.endpoint || data.id), {
    message: "יש לציין מכשיר להסרה",
  });

export const pushTestSchema = z.object({
  endpoint: trimmedString.min(1).max(2048).optional(),
});

export const sumitIssueDocumentTypeSchema = z.enum(SUMIT_ISSUE_DOCUMENT_TYPES);
export const sumitLineModeSchema = z.enum(SUMIT_LINE_MODES);
export const sumitPaymentMethodSchema = z.enum(SUMIT_PAYMENT_METHODS);

const MONTH_YM_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

const sumitDocumentLineOverrideSchema = z.object({
  item_name: trimmedString.min(1, "שם פריט הוא שדה חובה").max(255),
  description: trimmedString.max(1000).optional().default(""),
  quantity: z.coerce
    .number({ message: "כמות לא תקינה" })
    .finite()
    .positive("כמות חייבת להיות גדולה מ-0")
    .max(1000),
  unit_price_ils: z.coerce
    .number({ message: "מחיר יחידה לא תקין" })
    .finite()
    .positive("מחיר חייב להיות גדול מ-0")
    .max(10_000_000),
});

export const previewSumitDocumentSchema = z.object({
  document_type: sumitIssueDocumentTypeSchema.describe(
    "Document type to issue: 'payment_request' (דרישת תשלום, Sumit Type=13) or 'receipt' (חשבון/קבלה לעוסק פטור, Sumit Type=1).",
  ),
  customer_id: z.coerce
    .number({ message: "יש לבחור לקוח" })
    .int()
    .positive("יש לבחור לקוח")
    .describe("Numeric CRM customer ID."),
  performance_ids: z
    .array(z.coerce.number().int().positive())
    .max(100, "ניתן לכלול עד 100 מפגשים במסמך אחד")
    .optional()
    .describe(
      "Explicit list of performance/lesson IDs to include. If omitted, provide 'month' (YYYY-MM) or 'from'/'to' date range.",
    ),
  month: z
    .preprocess(
      (v) => (v === "" || v === null ? undefined : typeof v === "string" ? v.trim() : v),
      z.string().regex(MONTH_YM_RE, "פורמט חודש לא תקין (YYYY-MM)").optional(),
    )
    .describe("Optional month filter (YYYY-MM, e.g. '2026-10') when performance_ids is omitted."),
  from: z
    .preprocess(
      (v) => (v === "" || v === null ? undefined : typeof v === "string" ? v.trim() : v),
      z.string().refine((s) => isValidIsoDate(s), "תאריך התחלה לא תקין (YYYY-MM-DD)").optional(),
    )
    .describe("Optional start date filter (YYYY-MM-DD) when performance_ids is omitted."),
  to: z
    .preprocess(
      (v) => (v === "" || v === null ? undefined : typeof v === "string" ? v.trim() : v),
      z.string().refine((s) => isValidIsoDate(s), "תאריך סיום לא תקין (YYYY-MM-DD)").optional(),
    )
    .describe("Optional end date filter (YYYY-MM-DD) when performance_ids is omitted."),
  only_occurred: z
    .boolean()
    .optional()
    .describe("When filtering by month/date range, include only events whose date <= today (default true)."),
  only_unpaid: z
    .boolean()
    .optional()
    .describe("When filtering by month/date range, include only unpaid events (default true)."),
  exclude_already_requested: z
    .boolean()
    .optional()
    .describe("When filtering by month/date range for payment_request, exclude events that already have a payment request (default true for payment_request, false for receipt)."),
  line_mode: sumitLineModeSchema
    .optional()
    .default("per_event")
    .describe("PDF line layout: 'per_event' (default: one line per lesson/performance with its date) or 'consolidated' (single combined line)."),
  payment_date: z
    .preprocess(
      (v) => (v === "" || v === null ? undefined : typeof v === "string" ? v.trim() : v),
      z.string().refine((s) => isValidIsoDate(s), "תאריך תשלום לא תקין (YYYY-MM-DD)").optional(),
    )
    .describe(
      "Actual payment date (YYYY-MM-DD) for receipts; defaults to today. Document issue date is always today, while payment_date drives the Sumit payment record, Income Sheet first column, and year tab.",
    ),
  due_date: nullableIsoDateSchema
    .optional()
    .describe("Optional payment due date (YYYY-MM-DD) for payment requests."),
  description: trimmedString
    .max(500, "התיאור ארוך מדי")
    .optional()
    .describe("Optional Hebrew document description header."),
  payment_request_text: trimmedString
    .max(2000, "הטקסט לדרישת התשלום ארוך מדי")
    .optional()
    .describe("Optional extra note printed on payment requests."),
  payment_method: sumitPaymentMethodSchema
    .optional()
    .describe("Payment method for receipts: 'bank_transfer' (default), 'bit_paybox', 'cash', 'credit_card', 'cheque', or 'other'."),
  payment_reference: trimmedString
    .max(120, "אסמכתא ארוכה מדי")
    .optional()
    .describe("Optional payment reference / transaction note for receipts."),
  send_email: z
    .boolean()
    .optional()
    .describe("Whether Sumit should email the document to the customer upon issuance (defaults to true when email is available)."),
  email_address: trimmedString
    .max(255, "כתובת מייל ארוכה מדי")
    .optional()
    .describe("Optional recipient email override."),
  prepare_whatsapp: z
    .boolean()
    .optional()
    .describe("Whether to generate a ready-to-send WhatsApp message and wa.me link with the document URL (defaults to true when phone is available)."),
  whatsapp_phone: trimmedString
    .max(100, "מספר טלפון ארוך מדי")
    .optional()
    .describe("Optional recipient WhatsApp phone override."),
  customer_name_override: trimmedString
    .max(255, "שם הלקוח ארוך מדי")
    .optional()
    .describe("Optional billing name override for the Sumit document."),
  customer_id_number_override: trimmedString
    .max(64, "מספר ח.פ./ע.מ. ארוך מדי")
    .optional()
    .describe("Optional Israeli ID / company number override for the Sumit document."),
  sumit_customer_id: z
    .preprocess(
      (v) => (v === "" || v === undefined ? undefined : v === null ? null : v),
      z.coerce.number().int().positive("מזהה לקוח Sumit לא תקין").nullable().optional(),
    )
    .describe("Optional existing Sumit customer ID to link to this CRM customer before issuing (prevents duplicate Sumit customers)."),
  create_new_sumit_customer: z
    .boolean()
    .optional()
    .default(false)
    .describe("Set true to explicitly create a new customer in Sumit even when similar existing Sumit customers were detected."),
  as_draft: z
    .boolean()
    .optional()
    .default(false)
    .describe("If true, create a Sumit draft only (no email sent, no payment/sheet changes in CRM)."),
});

export const issueSumitDocumentSchema = previewSumitDocumentSchema.extend({
  preview_token: trimmedString
    .max(128)
    .optional()
    .describe("Preview token returned by preview_sumit_document (required by MCP tool to guarantee user reviewed the preview)."),
  confirm_duplicate: z
    .boolean()
    .optional()
    .default(false)
    .describe("Set true to explicitly proceed when a selected event already has a payment request or receipt."),
  lines_override: z
    .array(sumitDocumentLineOverrideSchema)
    .min(1)
    .max(100)
    .optional()
    .describe("Optional custom line items overriding the auto-generated lines."),
});

export const linkSumitCustomerSchema = z.object({
  sumit_customer_id: z.preprocess(
    (v) => (v === "" || v === null || v === undefined ? null : v),
    z.coerce.number().int().positive("מזהה לקוח Sumit לא תקין").nullable(),
  ),
});

