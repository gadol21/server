import { z } from "zod";
import { MANUAL_ACTIVITY_KINDS, PERFORMANCE_STATUSES } from "../shared/types.js";
import { ApiError } from "./db.js";

export const KEY_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const trimmedString = z.string().trim();

export const createCustomerSchema = z.object({
  full_name: trimmedString.min(1, "שם מלא הוא שדה חובה").describe("Customer full name (required)."),
  role: trimmedString.max(120, "תפקיד ארוך מדי").optional().describe("Contact job title or role (e.g. מנהלת תרבות, רכזת גיל שלישי)."),
  id_number: trimmedString.optional().describe("ID number or business/company registration number (ח.פ / ת.ז)."),
  phone: trimmedString.optional().describe("Phone number (e.g. 050-1234567 or +972501234567)."),
  email: trimmedString.optional().describe("Email address."),
  address: trimmedString.optional().describe("Street address."),
  city: trimmedString.optional().describe("City or locality."),
  region: trimmedString.optional().describe("Geographic region."),
  organization: trimmedString.optional().describe("Organization, company, school, or institution name."),
  status: trimmedString
    .optional()
    .describe("Status key (e.g. 'new', 'hot', 'interested', 'active', 'not_relevant'). Call get_crm_config for valid keys."),
  products: z
    .array(trimmedString)
    .optional()
    .describe("Array of product keys interested in (e.g. ['sing_along', 'band']). Call get_crm_config for valid keys."),
  next_contact_date: trimmedString
    .nullable()
    .optional()
    .describe("Next contact date in YYYY-MM-DD format, or null/empty to leave unset."),
  notes: trimmedString.optional().describe("Free-text notes about the customer."),
  tags: trimmedString.optional().describe("Comma-separated tags."),
});

export const updateCustomerSchema = z.object({
  full_name: trimmedString.min(1, "שם מלא הוא שדה חובה").optional().describe("Updated customer full name."),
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
});

export const manualActivityKindSchema = z.enum(MANUAL_ACTIVITY_KINDS);

const nullableAmountSchema = z.preprocess((val) => {
  if (val === "" || val === null || val === undefined) return null;
  return val;
}, z.coerce.number({ message: "סכום לא תקין" }).finite().min(0, "הסכום חייב להיות חיובי").max(10_000_000, "הסכום גבוה מדי").nullable());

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

export const quickProductSchema = z.object({
  title: trimmedString
    .min(1, "שם המוצר הוא שדה חובה")
    .max(255)
    .describe("Product display title."),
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

const nullableProductKeySchema = z.preprocess((val) => {
  if (val === "" || val === null || val === undefined) return null;
  return typeof val === "string" ? val.trim() : val;
}, z.string().min(1).max(64).nullable());

const requiredIsoDateSchema = trimmedString.refine(
  (v) => isValidIsoDate(v),
  "תאריך ההופעה חייב להיות בפורמט YYYY-MM-DD",
);

export const performanceStatusSchema = z.enum(PERFORMANCE_STATUSES);

export const createPerformanceSchema = z.object({
  customer_id: z.coerce
    .number({ message: "יש לבחור לקוח" })
    .int()
    .positive("יש לבחור לקוח")
    .describe("Numeric customer ID linked to this performance."),
  event_date: requiredIsoDateSchema.describe("Performance date in YYYY-MM-DD format (required)."),
  event_time: nullableEventTimeSchema
    .optional()
    .describe("Optional performance start time in 24-hour HH:MM format, or null."),
  duration_minutes: z.coerce
    .number({ message: "משך הופעה לא תקין" })
    .int()
    .min(15, "משך מינימלי 15 דקות")
    .max(720, "משך מקסימלי 12 שעות")
    .default(60)
    .describe("Estimated performance duration in minutes (default 60)."),
  product_key: nullableProductKeySchema
    .optional()
    .describe("Optional show/product key from CRM settings, or null."),
  location: trimmedString
    .max(255, "המיקום ארוך מדי")
    .default("")
    .describe("Venue, hall, city, or street address for the performance."),
  price_ils: nullableAmountSchema
    .optional()
    .describe("Optional agreed price in ILS."),
  status: performanceStatusSchema
    .default("scheduled")
    .describe("Performance lifecycle status: 'scheduled', 'completed', or 'canceled'."),
  notes: trimmedString
    .max(5000, "ההערה ארוכה מדי")
    .default("")
    .describe("Notes specific to this performance (logistics, audio requirements, schedule)."),
  skip_automations: z
    .boolean()
    .default(false)
    .describe("If true, skip future day-before/day-after reminder automations for this performance."),
  activate_customer: z
    .boolean()
    .default(false)
    .describe("If true, set customer status to 'active' and clear any pending quote follow-up email."),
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
      .describe("Updated performance date (YYYY-MM-DD)."),
    event_time: nullableEventTimeSchema
      .optional()
      .describe("Updated start time (HH:MM), or null to clear."),
    duration_minutes: z.coerce
      .number({ message: "משך הופעה לא תקין" })
      .int()
      .min(15, "משך מינימלי 15 דקות")
      .max(720, "משך מקסימלי 12 שעות")
      .optional()
      .describe("Updated duration in minutes (15-720)."),
    product_key: nullableProductKeySchema
      .optional()
      .describe("Updated show/product key, or null to clear."),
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
      .describe("Updated performance notes."),
    skip_automations: z
      .boolean()
      .optional()
      .describe("Updated flag to opt out of future automated reminders."),
  })
  .refine(
    (data) => Object.values(data).some((v) => v !== undefined),
    { message: "יש לספק לפחות שדה אחד לעדכון" },
  );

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
});
