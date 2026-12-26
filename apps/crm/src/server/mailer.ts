import nodemailer from "nodemailer";
import type { Customer, MessageMode, ProductConfig, RuntimeConfig } from "../shared/types.js";
import type { SmtpConfig } from "./config.js";

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&#39;";
      default:
        return ch;
    }
  });
}

export function firstName(fullName: string): string {
  return (fullName || "").trim().split(" ")[0] || "שלום";
}

export function buildLinks(product: ProductConfig): string {
  const lines = product.videos.filter(Boolean).map((v) => `🎬 סרטון: ${v}`);
  if (product.pdf) {
    lines.push(`📄 קובץ PDF: ${product.pdf}`);
  }
  return lines.join("\n");
}

function resolveProducts(customer: Pick<Customer, "products">, cfg: RuntimeConfig): ProductConfig[] {
  const matched: ProductConfig[] = [];
  for (const key of customer.products || []) {
    const found = cfg.products[key];
    if (found) matched.push(found);
  }
  return matched;
}

function resolvePrimaryProduct(customer: Pick<Customer, "products">, cfg: RuntimeConfig): ProductConfig {
  const matched = resolveProducts(customer, cfg);
  if (matched[0]) return matched[0];
  if (cfg.products.general) return cfg.products.general;
  const firstKey = cfg.productOrder[0];
  if (firstKey && cfg.products[firstKey]) return cfg.products[firstKey]!;
  const fallback = Object.values(cfg.products)[0];
  if (fallback) return fallback;
  return {
    key: "general",
    title: cfg.settings.business_name,
    summary: "",
    videos: [],
    pdf: "",
    email_subject: `היכרות והצעה – ${cfg.settings.business_name}`,
    email_body: `היי {first_name},\n\nאשמח להכיר ולספר על הפעילות שלי.\n\nבברכה,\n{business_name}`,
    sort_order: 0,
  };
}

export function renderTemplate(
  template: string,
  customer: Pick<Customer, "full_name" | "products" | "payer_name">,
  cfg: RuntimeConfig,
): string {
  const matched = resolveProducts(customer, cfg);
  const primary = resolvePrimaryProduct(customer, cfg);
  const productTitle = matched.length > 0 ? matched.map((p) => p.title).join(", ") : primary.title;
  const summary = matched.length > 0 ? matched.map((p) => p.summary).filter(Boolean).join("\n\n") : primary.summary;
  const links =
    matched.length > 0
      ? matched.map((p) => buildLinks(p)).filter(Boolean).join("\n\n")
      : buildLinks(primary);
  const recipientName = (customer.payer_name ?? "").trim() || customer.full_name;

  const values: Record<string, string> = {
    first_name: firstName(recipientName),
    full_name: recipientName,
    product_title: productTitle,
    summary,
    links,
    business_name: cfg.settings.business_name,
    sender_name: cfg.settings.sender_name,
  };
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? (values[key] ?? match) : match,
  );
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

export function whatsappMessage(
  customer: Pick<Customer, "full_name" | "phone" | "products" | "payer_name" | "payer_phone">,
  cfg: RuntimeConfig,
): { text: string; url: string } {
  const text = renderTemplate(cfg.settings.whatsapp_template, customer, cfg);
  const targetPhone = (customer.payer_phone ?? "").trim() || customer.phone;
  const url = `https://wa.me/${normalizePhoneForWa(targetPhone)}?text=${encodeURIComponent(text)}`;
  return { text, url };
}

export function offerEmail(
  customer: Pick<Customer, "full_name" | "products" | "payer_name">,
  cfg: RuntimeConfig,
): { subject: string; body: string } {
  const primary = resolvePrimaryProduct(customer, cfg);
  return {
    subject: renderTemplate(primary.email_subject, customer, cfg),
    body: renderTemplate(primary.email_body, customer, cfg),
  };
}

export function followupEmail(
  customer: Pick<Customer, "full_name" | "products" | "payer_name">,
  cfg: RuntimeConfig,
): { subject: string; body: string } {
  return {
    subject: renderTemplate(cfg.settings.followup_subject, customer, cfg),
    body: renderTemplate(cfg.settings.followup_body, customer, cfg),
  };
}

export async function sendMail(
  smtp: SmtpConfig,
  senderName: string,
  toEmail: string,
  subject: string,
  body: string,
): Promise<Extract<MessageMode, "sent" | "simulated">> {
  if (!smtp.host) {
    return "simulated";
  }

  const fromEmail = smtp.from_email || smtp.user;
  const htmlBody = escapeHtml(body)
    .replace(/(https?:\/\/\S+)/g, '<a href="$1">$1</a>')
    .replace(/\n/g, "<br>");

  const transporter = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.security === "ssl",
    requireTLS: smtp.security === "starttls",
    auth: smtp.user ? { user: smtp.user, pass: smtp.password } : undefined,
    connectionTimeout: 30_000,
    greetingTimeout: 30_000,
    socketTimeout: 30_000,
  });

  await transporter.sendMail({
    from: fromEmail ? `"${senderName.replace(/"/g, '\\"')}" <${fromEmail}>` : senderName,
    to: toEmail,
    replyTo: smtp.reply_to || undefined,
    subject,
    text: body,
    html: `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px">${htmlBody}</div>`,
  });

  return "sent";
}
