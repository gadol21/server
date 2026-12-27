import type { WhatsappTemplateSlot } from "./types.js";

export interface WhatsappTemplateVariableSpec {
  index: 1 | 2 | 3 | 4 | 5;
  token: "{{1}}" | "{{2}}" | "{{3}}" | "{{4}}" | "{{5}}";
  label: string;
  sample: string;
}

export const WHATSAPP_TEMPLATE_VARIABLES: readonly WhatsappTemplateVariableSpec[] = [
  { index: 1, token: "{{1}}", label: "שם פרטי", sample: "דנה" },
  { index: 2, token: "{{2}}", label: "שיעור / הופעה", sample: "שיעור פיתוח קול" },
  { index: 3, token: "{{3}}", label: "תאריך ושעה", sample: "12/05/2026 בשעה 17:00" },
  { index: 4, token: "{{4}}", label: "סכום לתשלום", sample: "₪180" },
  { index: 5, token: "{{5}}", label: "קישור לתשלום", sample: "https://app.sumit.co.il/pay/example" },
] as const;

export const WHATSAPP_TEMPLATE_EXPECTED_VARS = WHATSAPP_TEMPLATE_VARIABLES.length;

export interface RecommendedMetaTemplate {
  slot: WhatsappTemplateSlot;
  title: string;
  description: string;
  defaultName: string;
  defaultLanguage: string;
  recommendedBody: string;
}

export const RECOMMENDED_META_TEMPLATES: Record<WhatsappTemplateSlot, RecommendedMetaTemplate> = {
  payment_link: {
    slot: "payment_link",
    title: "שליחת קישור תשלום",
    description: "תבנית Utility לשליחת פרטי שיעור/הופעה וקישור תשלום בלחיצה.",
    defaultName: "crm_payment_link",
    defaultLanguage: "he",
    recommendedBody:
      "היי {{1}}, נקבע {{2}} בתאריך {{3}}.\nעלות: {{4}}\nקישור להסדרת תשלום: {{5}}\nאשמח לראותך!",
  },
  payment_reminder_before: {
    slot: "payment_reminder_before",
    title: "תזכורת תשלום – לפני שיעור",
    description: "נשלחת אוטומטית יום לפני (או בשישי בבוקר לשיעור ביום ראשון) כשהשיעור טרם שולם.",
    defaultName: "crm_payment_reminder_before",
    defaultLanguage: "he",
    recommendedBody:
      "היי {{1}}, תזכורת ל{{2}} הקרוב ({{3}}).\nאם עדיין לא הספקת להסדיר תשלום ({{4}}), הנה הקישור: {{5}}\nנתראה בקרוב!",
  },
  payment_reminder_after: {
    slot: "payment_reminder_after",
    title: "תזכורת תשלום – אחרי שיעור",
    description: "נשלחת אוטומטית יום אחרי השיעור (או בראשון אם חל בשבת) אם התשלום טרם הוסדר.",
    defaultName: "crm_payment_reminder_after",
    defaultLanguage: "he",
    recommendedBody:
      "היי {{1}}, תודה על ה{{2}} ({{3}}).\nרק מזכירה להסדיר תשלום ({{4}}) אם עדיין לא בוצע: {{5}}\nתודה רבה!",
  },
};

export const WHATSAPP_TEMPLATE_SLOTS: readonly WhatsappTemplateSlot[] = [
  "payment_link",
  "payment_reminder_before",
  "payment_reminder_after",
];

export const DEFAULT_WHATSAPP_SEND_START = "10:00";
export const DEFAULT_WHATSAPP_SEND_END = "20:00";
export const DEFAULT_WHATSAPP_FRIDAY_CUTOFF = "14:00";

export const META_TEMPLATE_NAME_RE = /^[a-z0-9_]{1,512}$/;

/** Extracts sorted unique positive placeholder indices from a Meta template body (e.g. {{1}}..{{5}}). */
export function extractMetaPlaceholderIndices(bodyText: string): number[] {
  const found = new Set<number>();
  const re = /\{\{(\d+)\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(bodyText)) !== null) {
    const n = Number.parseInt(m[1]!, 10);
    if (Number.isInteger(n) && n > 0) found.add(n);
  }
  return Array.from(found).sort((a, b) => a - b);
}

/** Validates Meta's structural rules for a Utility template body before submitting via YCloud. */
export function validateMetaTemplateBody(
  bodyText: string,
  expectedVars = WHATSAPP_TEMPLATE_EXPECTED_VARS,
): { ok: true; placeholderCount: number } | { ok: false; error: string } {
  const trimmed = bodyText.trim();
  if (!trimmed) {
    return { ok: false, error: "תוכן התבנית לא יכול להיות ריק" };
  }
  if (trimmed.length > 1024) {
    return { ok: false, error: "תוכן התבנית ארוך מדי (מקסימום 1,024 תווים לפי מגבלת Meta)" };
  }
  if (/^\{\{\d+\}\}/.test(trimmed)) {
    return { ok: false, error: "Meta לא מאפשרת לתבנית להתחיל ישירות במשתנה ({{1}}) — הוסיפי מילה לפניו" };
  }
  if (/\{\{\d+\}\}$/.test(trimmed)) {
    return { ok: false, error: "Meta לא מאפשרת לתבנית להסתיים ישירות במשתנה — הוסיפי מילה או סימן פיסוק בסוף" };
  }
  if (/\{\{\d+\}\}\s*\{\{\d+\}\}/.test(trimmed)) {
    return { ok: false, error: "Meta לא מאפשרת שני משתנים צמודים בלי טקסט ביניהם" };
  }
  const indices = extractMetaPlaceholderIndices(trimmed);
  if (indices.length !== expectedVars) {
    return {
      ok: false,
      error: `התבנית חייבת לכלול את כל ${expectedVars} המשתנים ({{1}} עד {{${expectedVars}}}) — נמצאו ${indices.length}`,
    };
  }
  for (let i = 0; i < expectedVars; i += 1) {
    if (indices[i] !== i + 1) {
      return {
        ok: false,
        error: `המשתנים חייבים להיות ממוספרים ברצף {{1}} עד {{${expectedVars}}}`,
      };
    }
  }
  return { ok: true, placeholderCount: indices.length };
}

/** Renders a Meta body template with positional parameters {{1}}..{{N}} for local preview/logging. */
export function renderMetaTemplatePreview(bodyText: string, params: readonly string[]): string {
  return bodyText.replace(/\{\{(\d+)\}\}/g, (match, rawIdx: string) => {
    const idx = Number.parseInt(rawIdx, 10) - 1;
    return idx >= 0 && idx < params.length ? (params[idx] ?? match) : match;
  });
}

/** Returns the default sample values array matching {{1}}..{{5}} for Meta template review submission. */
export function defaultMetaTemplateSamples(): string[] {
  return WHATSAPP_TEMPLATE_VARIABLES.map((v) => v.sample);
}
