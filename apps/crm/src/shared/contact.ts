import type { Customer, Performance } from "./types.js";

export interface CommunicationTarget {
  /** Recipient display name used in greetings, templates, and preview headers. */
  name: string;
  /** Recipient phone used for calls, WhatsApp, payment links, and reminders. */
  phone: string;
  /** Recipient email used for offer emails and automated follow-ups. */
  email: string;
  /** True when any payer field is present on the customer record. */
  hasPayer: boolean;
}

/**
 * Resolves the effective communication target for a customer.
 * When payer details are configured, communications (name, phone, email) route to the payer,
 * falling back per-field to the customer's own details when a specific payer field is empty.
 */
export function resolveCustomerContact(
  customer: Pick<
    Customer,
    "full_name" | "phone" | "email" | "payer_name" | "payer_phone" | "payer_email"
  >,
): CommunicationTarget {
  const payerName = (customer.payer_name ?? "").trim();
  const payerPhone = (customer.payer_phone ?? "").trim();
  const payerEmail = (customer.payer_email ?? "").trim();
  return {
    name: payerName || customer.full_name.trim(),
    phone: payerPhone || customer.phone.trim(),
    email: payerEmail || customer.email.trim(),
    hasPayer: Boolean(payerName || payerPhone || payerEmail),
  };
}

/**
 * Resolves the effective communication target for a scheduled performance/lesson.
 */
export function resolvePerformanceContact(
  performance: Pick<
    Performance,
    | "customer_name"
    | "customer_phone"
    | "customer_payer_name"
    | "customer_payer_phone"
    | "customer_payer_email"
  >,
): CommunicationTarget {
  const payerName = (performance.customer_payer_name ?? "").trim();
  const payerPhone = (performance.customer_payer_phone ?? "").trim();
  const payerEmail = (performance.customer_payer_email ?? "").trim();
  return {
    name: payerName || performance.customer_name.trim(),
    phone: payerPhone || performance.customer_phone.trim(),
    email: payerEmail,
    hasPayer: Boolean(payerName || payerPhone || payerEmail),
  };
}

export function firstName(fullName: string): string {
  return (fullName || "").trim().split(/\s+/)[0] || "שלום";
}

/** 050-123-4567 -> 972501234567 (wa.me format). */
export function normalizePhoneForWa(phone: string): string {
  let digits = (phone || "").replace(/\D/g, "");
  if (digits.startsWith("00")) {
    digits = digits.slice(2);
  }
  if (digits.startsWith("0")) {
    digits = `972${digits.slice(1)}`;
  }
  return digits;
}

