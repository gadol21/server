import type { WhatsappTemplateSlot, WhatsappTemplateVarKey } from "./types.js";

export interface WhatsappTemplateVariableSpec {
  key: WhatsappTemplateVarKey;
  index: 1 | 2 | 3 | 4 | 5;
  token: "{{1}}" | "{{2}}" | "{{3}}" | "{{4}}" | "{{5}}";
  namedToken: `{${WhatsappTemplateVarKey}}`;
  label: string;
  sample: string;
}

export const WHATSAPP_TEMPLATE_VARIABLES: readonly WhatsappTemplateVariableSpec[] = [
  { key: "first_name", index: 1, token: "{{1}}", namedToken: "{first_name}", label: "שם פרטי", sample: "דנה" },
  {
    key: "event_title",
    index: 2,
    token: "{{2}}",
    namedToken: "{event_title}",
    label: "שיעור / הופעה",
    sample: "שיעור פיתוח קול",
  },
  {
    key: "date",
    index: 3,
    token: "{{3}}",
    namedToken: "{date}",
    label: "תאריך ושעה",
    sample: "12/05/2026 בשעה 17:00",
  },
  { key: "price", index: 4, token: "{{4}}", namedToken: "{price}", label: "סכום לתשלום", sample: "₪180" },
  {
    key: "payment_link",
    index: 5,
    token: "{{5}}",
    namedToken: "{payment_link}",
    label: "קישור לתשלום",
    sample: "https://app.sumit.co.il/pay/example",
  },
] as const;

export const WHATSAPP_TEMPLATE_VAR_KEYS: readonly WhatsappTemplateVarKey[] =
  WHATSAPP_TEMPLATE_VARIABLES.map((v) => v.key);

export const WHATSAPP_TEMPLATE_VAR_BY_KEY: Record<
  WhatsappTemplateVarKey,
  WhatsappTemplateVariableSpec
> = {
  first_name: WHATSAPP_TEMPLATE_VARIABLES[0]!,
  event_title: WHATSAPP_TEMPLATE_VARIABLES[1]!,
  date: WHATSAPP_TEMPLATE_VARIABLES[2]!,
  price: WHATSAPP_TEMPLATE_VARIABLES[3]!,
  payment_link: WHATSAPP_TEMPLATE_VARIABLES[4]!,
};

export const WHATSAPP_TEMPLATE_EXPECTED_VARS = WHATSAPP_TEMPLATE_VARIABLES.length;

export function isWhatsappTemplateVarKey(value: unknown): value is WhatsappTemplateVarKey {
  return (
    typeof value === "string" &&
    (WHATSAPP_TEMPLATE_VAR_KEYS as readonly string[]).includes(value)
  );
}

/** Normalizes a stored variable mapping list; returns all 5 default variables when unset (null/undefined). */
export function normalizeWhatsappTemplateVars(
  raw: readonly unknown[] | null | undefined,
): WhatsappTemplateVarKey[] {
  if (raw === null || raw === undefined) {
    return [...WHATSAPP_TEMPLATE_VAR_KEYS];
  }
  return raw.filter(isWhatsappTemplateVarKey).slice(0, WHATSAPP_TEMPLATE_EXPECTED_VARS);
}

export interface RecommendedMetaTemplate {
  slot: WhatsappTemplateSlot;
  title: string;
  description: string;
  defaultName: string;
  defaultLanguage: string;
  recommendedBody: string;
  recommendedEditorBody: string;
}

export const RECOMMENDED_META_TEMPLATES: Record<WhatsappTemplateSlot, RecommendedMetaTemplate> = {
  payment_link: {
    slot: "payment_link",
    title: "שליחת קישור תשלום",
    description: "תבנית לשליחת פרטי שיעור/הופעה וקישור תשלום בלחיצה.",
    defaultName: "crm_payment_link",
    defaultLanguage: "he",
    recommendedBody:
      "היי {{1}}, נקבע {{2}} בתאריך {{3}}.\nעלות: {{4}}\nקישור להסדרת תשלום: {{5}}\nאשמח לראותך!",
    recommendedEditorBody:
      "היי {first_name}, נקבע {event_title} בתאריך {date}.\nעלות: {price}\nקישור להסדרת תשלום: {payment_link}\nאשמח לראותך!",
  },
  payment_reminder_before: {
    slot: "payment_reminder_before",
    title: "תזכורת תשלום – לפני שיעור",
    description: "נשלחת אוטומטית יום לפני (או בשישי בבוקר לשיעור ביום ראשון) כשהשיעור טרם שולם.",
    defaultName: "crm_payment_reminder_before",
    defaultLanguage: "he",
    recommendedBody:
      "היי {{1}}, תזכורת ל{{2}} הקרוב ({{3}}).\nאם עדיין לא הספקת להסדיר תשלום ({{4}}), הנה הקישור: {{5}}\nנתראה בקרוב!",
    recommendedEditorBody:
      "היי {first_name}, תזכורת ל{event_title} הקרוב ({date}).\nאם עדיין לא הספקת להסדיר תשלום ({price}), הנה הקישור: {payment_link}\nנתראה בקרוב!",
  },
  payment_reminder_after: {
    slot: "payment_reminder_after",
    title: "תזכורת תשלום – אחרי שיעור",
    description: "נשלחת אוטומטית יום אחרי השיעור (או בראשון אם חל בשבת) אם התשלום טרם הוסדר.",
    defaultName: "crm_payment_reminder_after",
    defaultLanguage: "he",
    recommendedBody:
      "היי {{1}}, תודה על ה{{2}} ({{3}}).\nרק מזכירה להסדיר תשלום ({{4}}) אם עדיין לא בוצע: {{5}}\nתודה רבה!",
    recommendedEditorBody:
      "היי {first_name}, תודה על ה{event_title} ({date}).\nרק מזכירה להסדיר תשלום ({price}) אם עדיין לא בוצע: {payment_link}\nתודה רבה!",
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

/** Extracts sorted unique positive placeholder indices from a Meta template body (e.g. {{1}}..{{N}}). */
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

/** Validates Meta's structural rules for a Utility template body (allows 0 to maxVars sequential placeholders). */
export function validateMetaTemplateBody(
  bodyText: string,
  maxVars = WHATSAPP_TEMPLATE_EXPECTED_VARS,
): { ok: true; placeholderCount: number } | { ok: false; error: string } {
  const trimmed = bodyText.trim();
  if (!trimmed) {
    return { ok: false, error: "תוכן התבנית לא יכול להיות ריק" };
  }
  if (trimmed.length > 1024) {
    return { ok: false, error: "תוכן התבנית ארוך מדי (מקסימום 1,024 תווים לפי מגבלת Meta)" };
  }
  if (/^\{\{\d+\}\}/.test(trimmed)) {
    return { ok: false, error: "Meta לא מאפשרת לתבנית להתחיל ישירות במשתנה — הוסיפי מילה לפניו" };
  }
  if (/\{\{\d+\}\}$/.test(trimmed)) {
    return { ok: false, error: "Meta לא מאפשרת לתבנית להסתיים ישירות במשתנה — הוסיפי מילה או סימן פיסוק בסוף" };
  }
  if (/\{\{\d+\}\}\s*\{\{\d+\}\}/.test(trimmed)) {
    return { ok: false, error: "Meta לא מאפשרת שני משתנים צמודים בלי טקסט ביניהם" };
  }
  const indices = extractMetaPlaceholderIndices(trimmed);
  if (indices.length > maxVars) {
    return {
      ok: false,
      error: `התבנית יכולה להכיל עד ${maxVars} משתנים — נמצאו ${indices.length}`,
    };
  }
  for (let i = 0; i < indices.length; i += 1) {
    if (indices[i] !== i + 1) {
      return {
        ok: false,
        error: `המשתנים חייבים להיות ממוספרים ברצף {{1}} עד {{${indices.length}}} ללא דילוגים`,
      };
    }
  }
  return { ok: true, placeholderCount: indices.length };
}

export type CompiledWhatsappTemplate =
  | {
      ok: true;
      metaBody: string;
      variables: WhatsappTemplateVarKey[];
      samples: string[];
      placeholderCount: number;
    }
  | { ok: false; error: string };

/**
 * Compiles a CRM editor template (using readable `{first_name}`, `{date}`, etc. OR raw `{{1}}..{{N}}`)
 * into a Meta-compliant positional template body with sequential `{{1}}..{{N}}` placeholders and its
 * ordered variable mapping (supporting any subset of 0–5 variables in any order).
 */
export function compileWhatsappTemplateBody(
  editorBody: string,
  explicitVariables?: readonly WhatsappTemplateVarKey[],
): CompiledWhatsappTemplate {
  const trimmed = editorBody.trim();
  if (!trimmed) {
    return { ok: false, error: "תוכן התבנית לא יכול להיות ריק" };
  }

  const hasPositional = /\{\{\d+\}\}/.test(trimmed);
  const singleBraceMatches = Array.from(trimmed.matchAll(/(?<!\{)\{([a-zA-Z][a-zA-Z0-9_]*)\}(?!\})/g));
  const hasNamed = singleBraceMatches.length > 0;

  if (hasNamed && hasPositional) {
    return {
      ok: false,
      error: "לא ניתן לערבב משתנים עם שם ({first_name}) ומשתנים ממוספרים ({{1}}) באותה תבנית",
    };
  }

  if (hasNamed) {
    const unknownKeys: string[] = [];
    const orderedVars: WhatsappTemplateVarKey[] = [];
    const indexByVar = new Map<WhatsappTemplateVarKey, number>();

    const metaBody = trimmed.replace(
      /(?<!\{)\{([a-zA-Z][a-zA-Z0-9_]*)\}(?!\})/g,
      (match, rawKey: string) => {
        if (!isWhatsappTemplateVarKey(rawKey)) {
          unknownKeys.push(match);
          return match;
        }
        let idx = indexByVar.get(rawKey);
        if (idx === undefined) {
          orderedVars.push(rawKey);
          idx = orderedVars.length;
          indexByVar.set(rawKey, idx);
        }
        return `{{${idx}}}`;
      },
    );

    if (unknownKeys.length > 0) {
      return {
        ok: false,
        error: `משתנה לא מוכר בתבנית: ${unknownKeys.join(", ")}`,
      };
    }

    const validation = validateMetaTemplateBody(metaBody);
    if (!validation.ok) return validation;

    return {
      ok: true,
      metaBody,
      variables: orderedVars,
      samples: orderedVars.map((k) => WHATSAPP_TEMPLATE_VAR_BY_KEY[k].sample),
      placeholderCount: orderedVars.length,
    };
  }

  const validation = validateMetaTemplateBody(trimmed);
  if (!validation.ok) return validation;

  const variables =
    explicitVariables && explicitVariables.length === validation.placeholderCount
      ? [...explicitVariables]
      : WHATSAPP_TEMPLATE_VAR_KEYS.slice(0, validation.placeholderCount);

  return {
    ok: true,
    metaBody: trimmed,
    variables,
    samples: variables.map((k) => WHATSAPP_TEMPLATE_VAR_BY_KEY[k].sample),
    placeholderCount: validation.placeholderCount,
  };
}

/** Converts a Meta positional body (`{{1}}..{{N}}`) into friendly `{first_name}` tokens for the editor. */
export function metaBodyToEditorBody(
  metaBody: string,
  variables: readonly WhatsappTemplateVarKey[],
): string {
  return metaBody.replace(/\{\{(\d+)\}\}/g, (match, rawIdx: string) => {
    const idx = Number.parseInt(rawIdx, 10) - 1;
    const key = idx >= 0 && idx < variables.length ? variables[idx] : undefined;
    return key ? WHATSAPP_TEMPLATE_VAR_BY_KEY[key].namedToken : match;
  });
}

/** Renders a Meta body template with positional parameters {{1}}..{{N}} for local preview/logging. */
export function renderMetaTemplatePreview(bodyText: string, params: readonly string[]): string {
  return bodyText.replace(/\{\{(\d+)\}\}/g, (match, rawIdx: string) => {
    const idx = Number.parseInt(rawIdx, 10) - 1;
    return idx >= 0 && idx < params.length ? (params[idx] ?? match) : match;
  });
}

/** Returns sample values matching the given variable list (or all 5 variables by default). */
export function defaultMetaTemplateSamples(
  variables: readonly WhatsappTemplateVarKey[] = WHATSAPP_TEMPLATE_VAR_KEYS,
): string[] {
  return variables.map((k) => WHATSAPP_TEMPLATE_VAR_BY_KEY[k].sample);
}
