export interface TemplateVariable {
  token: string;
  label: string;
}

export const LEAD_TEMPLATE_VARIABLES: ReadonlyArray<TemplateVariable> = [
  { token: "{first_name}", label: "שם פרטי" },
  { token: "{product_title}", label: "שם המופע" },
  { token: "{links}", label: "קישורים" },
  { token: "{summary}", label: "תקציר" },
  { token: "{full_name}", label: "שם מלא" },
  { token: "{business_name}", label: "שם העסק" },
  { token: "{sender_name}", label: "שם השולח" },
];

export const PAYMENT_TEMPLATE_VARIABLES: ReadonlyArray<TemplateVariable> = [
  { token: "{first_name}", label: "שם פרטי" },
  { token: "{event_title}", label: "שם השיעור / ההופעה" },
  { token: "{event_date}", label: "תאריך" },
  { token: "{event_time_part}", label: "שעה" },
  { token: "{payment_link_part}", label: "קישור תשלום" },
  { token: "{price_part}", label: "סכום מלא" },
  { token: "{price_part_short}", label: "סכום מקוצר" },
];

export function renderSampleTemplate(
  template: string,
  values: Record<string, string>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? (values[key] ?? match) : match,
  );
}

export function insertTokenAtSelection(
  el: HTMLTextAreaElement | HTMLInputElement | null,
  current: string,
  token: string,
): string {
  if (!el) return current ? `${current} ${token}` : token;
  const start = el.selectionStart ?? current.length;
  const end = el.selectionEnd ?? current.length;
  const next = `${current.slice(0, start)}${token}${current.slice(end)}`;
  queueMicrotask(() => {
    el.focus();
    const pos = start + token.length;
    el.setSelectionRange?.(pos, pos);
  });
  return next;
}
