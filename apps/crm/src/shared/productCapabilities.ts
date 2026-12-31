import { normalizeRelativePaymentTerms } from "./paymentTerms.js";
import type {
  AppConfigProductSummary,
  PaymentTerms,
  ProductConfig,
  ProductKind,
} from "./types.js";

export type ProductCapabilityFields = {
  kind?: ProductKind;
  supports_recurrence?: boolean;
  uses_prepaid_credits?: boolean;
  default_payment_terms?: PaymentTerms;
  default_reminder_before?: boolean;
  default_reminder_after?: boolean;
  track_missing_next_event?: boolean;
};

export type ProductLike =
  | Pick<
      ProductConfig,
      | "kind"
      | "supports_recurrence"
      | "uses_prepaid_credits"
      | "default_payment_terms"
      | "default_reminder_before"
      | "default_reminder_after"
      | "track_missing_next_event"
    >
  | Pick<
      AppConfigProductSummary,
      | "kind"
      | "supports_recurrence"
      | "uses_prepaid_credits"
      | "default_payment_terms"
      | "default_reminder_before"
      | "default_reminder_after"
      | "track_missing_next_event"
    >
  | ProductCapabilityFields
  | null
  | undefined;

function fallbackIsLesson(product: ProductLike, key?: string | null): boolean {
  if (product?.kind === "lesson") return true;
  if (product?.kind === "performance") return false;
  return key === "vocal_lesson";
}

export function productSupportsRecurrence(
  product: ProductLike,
  key?: string | null,
): boolean {
  if (typeof product?.supports_recurrence === "boolean") {
    return product.supports_recurrence;
  }
  return fallbackIsLesson(product, key);
}

export function productUsesPrepaidCredits(
  product: ProductLike,
  key?: string | null,
): boolean {
  if (typeof product?.uses_prepaid_credits === "boolean") {
    return product.uses_prepaid_credits;
  }
  return fallbackIsLesson(product, key);
}

export function productDefaultPaymentTerms(product: ProductLike): PaymentTerms {
  return normalizeRelativePaymentTerms(product?.default_payment_terms);
}

export function productDefaultReminderBefore(
  product: ProductLike,
  key?: string | null,
): boolean {
  if (typeof product?.default_reminder_before === "boolean") {
    return product.default_reminder_before;
  }
  return fallbackIsLesson(product, key);
}

export function productDefaultReminderAfter(
  product: ProductLike,
  key?: string | null,
): boolean {
  if (typeof product?.default_reminder_after === "boolean") {
    return product.default_reminder_after;
  }
  return fallbackIsLesson(product, key);
}

export function productTracksMissingNextEvent(
  product: ProductLike,
  key?: string | null,
): boolean {
  if (typeof product?.track_missing_next_event === "boolean") {
    return product.track_missing_next_event;
  }
  return fallbackIsLesson(product, key);
}

export function defaultCapabilitiesForKind(kind: ProductKind): {
  supports_recurrence: boolean;
  uses_prepaid_credits: boolean;
  default_payment_terms: PaymentTerms;
  default_reminder_before: boolean;
  default_reminder_after: boolean;
  track_missing_next_event: boolean;
} {
  const isLesson = kind === "lesson";
  return {
    supports_recurrence: isLesson,
    uses_prepaid_credits: isLesson,
    default_payment_terms: "same_day",
    default_reminder_before: isLesson,
    default_reminder_after: isLesson,
    track_missing_next_event: isLesson,
  };
}
