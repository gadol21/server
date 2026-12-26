export const PAYMENT_LINK_DURATION_MIN = 15;
export const PAYMENT_LINK_DURATION_MAX = 720;
export const PAYMENT_LINK_MAX_LENGTH = 1000;

/**
 * Normalizes a duration-to-payment-link map into canonical numeric minute keys
 * sorted ascending (e.g. `{ "45": "https://...", "60": "https://..." }`),
 * stripping invalid keys and blank URLs.
 */
export function normalizePaymentLinksByDuration(
  raw: Record<string, string> | null | undefined,
): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const entries: Array<[number, string]> = [];
  const seen = new Set<number>();
  for (const [rawKey, rawVal] of Object.entries(raw)) {
    if (typeof rawVal !== "string") continue;
    const key = rawKey.trim();
    const val = rawVal.trim();
    if (!val || !/^\d+$/.test(key)) continue;
    const mins = Number.parseInt(key, 10);
    if (
      !Number.isInteger(mins) ||
      mins < PAYMENT_LINK_DURATION_MIN ||
      mins > PAYMENT_LINK_DURATION_MAX
    ) {
      continue;
    }
    if (seen.has(mins)) continue;
    seen.add(mins);
    entries.push([mins, val]);
  }
  entries.sort((a, b) => a[0] - b[0]);
  const out: Record<string, string> = {};
  for (const [mins, url] of entries) {
    out[String(mins)] = url;
  }
  return out;
}

export interface ProductPaymentLinkSource {
  payment_link?: string;
  payment_links_by_duration?: Record<string, string>;
}

/**
 * Resolves the payment link for a product given an optional event duration in minutes.
 * Prefers an exact duration match from `payment_links_by_duration`, falling back to `payment_link`.
 */
export function resolveProductPaymentLink(
  product: ProductPaymentLinkSource | null | undefined,
  durationMinutes?: number | null,
): { link: string; matchedDuration: number | null } {
  if (!product) {
    return { link: "", matchedDuration: null };
  }
  if (typeof durationMinutes === "number" && Number.isFinite(durationMinutes) && durationMinutes > 0) {
    const mins = Math.round(durationMinutes);
    const byDur = product.payment_links_by_duration?.[String(mins)]?.trim();
    if (byDur) {
      return { link: byDur, matchedDuration: mins };
    }
  }
  return { link: (product.payment_link ?? "").trim(), matchedDuration: null };
}
