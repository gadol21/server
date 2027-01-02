import { describe, expect, it } from "vitest";
import { DEFAULT_PRODUCTS, DEFAULT_SETTINGS, DEFAULT_STATUSES } from "../src/server/defaults.js";
import {
  buildBillingCustomer,
  buildDefaultDocumentDescription,
  buildDocumentLines,
  buildSumitCreatePayload,
  buildSumitDocumentWhatsappMessage,
  buildSumitPaymentObject,
  computeSumitPreviewToken,
  findSumitCustomerMatches,
  inferOriginalPaymentRequest,
} from "../src/server/sumitDocumentBuilder.js";
import type { Customer, Performance, RuntimeConfig } from "../src/shared/types.js";

function makeRuntimeConfig(): RuntimeConfig {
  const products: RuntimeConfig["products"] = {};
  for (const p of DEFAULT_PRODUCTS) {
    products[p.key] = { ...p, videos: [...p.videos] };
  }
  products.kindergarten = {
    ...DEFAULT_PRODUCTS[0]!,
    key: "kindergarten",
    title: "הופעה בגנים",
    sumit_item_name: "הופעה מוזיקלית בגן",
    kind: "performance",
  };
  const statuses: RuntimeConfig["statuses"] = {};
  for (const s of DEFAULT_STATUSES) {
    statuses[s.key] = { ...s };
  }
  return {
    settings: { ...DEFAULT_SETTINGS, sender_name: "עומר" },
    products,
    productOrder: Object.keys(products),
    statuses,
    statusOrder: Object.keys(statuses),
  };
}

function makeCustomer(overrides: Partial<Customer> = {}): Customer {
  return {
    id: 10,
    full_name: "אילנה לוי",
    role: "גננת",
    id_number: "512345678",
    phone: "054-6694755",
    email: "gan@example.com",
    address: "הרצל 10",
    city: "תל אביב",
    region: "מרכז",
    organization: "גן אילן",
    status: "active",
    products: ["kindergarten"],
    next_contact_date: null,
    notes: "",
    followup_due_at: null,
    followup_sent_at: null,
    created_at: "2026-01-01T10:00:00",
    tags: "",
    source: "",
    sumit_customer_id: null,
    ...overrides,
  };
}

function makePerf(overrides: Partial<Performance> & { id: number; event_date: string }): Performance {
  return {
    customer_id: 10,
    customer_name: "אילנה לוי",
    customer_organization: "גן אילן",
    customer_phone: "054-6694755",
    product_key: "kindergarten",
    event_kind: "performance",
    event_time: "10:00",
    duration_minutes: 45,
    location: "גן אילן",
    price_ils: 300,
    status: "completed",
    notes: "",
    google_event_id: null,
    google_synced_at: null,
    reminder_sent_at: null,
    thank_you_sent_at: null,
    skip_automations: false,
    payment_status: "unpaid",
    payment_terms: "net_30",
    created_at: "2026-10-01T08:00:00",
    updated_at: null,
    ...overrides,
  };
}

describe("sumitDocumentBuilder", () => {
  it("builds one itemized line per lesson/performance by default and supports consolidated mode", () => {
    const cfg = makeRuntimeConfig();
    const events = [
      makePerf({ id: 2, event_date: "2026-10-18", price_ils: 300 }),
      makePerf({ id: 1, event_date: "2026-10-04", price_ils: 300 }),
    ];

    const perEvent = buildDocumentLines(events, cfg, "per_event");
    expect(perEvent).toHaveLength(2);
    expect(perEvent[0]!.performance_ids).toEqual([1]);
    expect(perEvent[0]!.item_name).toBe("הופעה מוזיקלית בגן");
    expect(perEvent[0]!.description).toContain("04/10/2026");
    expect(perEvent[0]!.unit_price_ils).toBe(300);
    expect(perEvent[1]!.performance_ids).toEqual([2]);
    expect(perEvent[1]!.description).toContain("18/10/2026");

    const consolidated = buildDocumentLines(events, cfg, "consolidated");
    expect(consolidated).toHaveLength(1);
    expect(consolidated[0]!.quantity).toBe(2);
    expect(consolidated[0]!.unit_price_ils).toBe(300);
    expect(consolidated[0]!.total_ils).toBe(600);
    expect(consolidated[0]!.description).toContain("04/10/2026");
    expect(consolidated[0]!.description).toContain("18/10/2026");
  });

  it("builds exact Sumit Type=13 PaymentRequest payload without duplicating customer or items", () => {
    const cfg = makeRuntimeConfig();
    const customer = buildBillingCustomer(makeCustomer());
    const events = [
      makePerf({ id: 1, event_date: "2026-10-04", price_ils: 300 }),
      makePerf({ id: 2, event_date: "2026-10-18", price_ils: 300 }),
    ];
    const lines = buildDocumentLines(events, cfg, "per_event");
    const desc = buildDefaultDocumentDescription(events, cfg, customer.name, "2026-10");
    expect(desc).toContain("אוקטובר 2026");

    const payload = buildSumitCreatePayload({
      document_type: "payment_request",
      document_date: "2026-11-01",
      due_date: "2026-11-30",
      description: desc,
      payment_request_text: "העברה לחשבון 12-345-67890",
      as_draft: false,
      customer,
      lines,
      total_ils: 600,
      original_document_id: null,
      payment_method: "bank_transfer",
      payment_reference: "",
      send_email: true,
      email_address: "gan@example.com",
    });

    const details = payload.Details as Record<string, unknown>;
    expect(details.Type).toBe(13);
    expect(details.Language).toBe(0);
    expect(details.Currency).toBe(0);
    expect(details.DueDate).toBe("2026-11-30");
    expect(details.PaymentRequestText).toBe("העברה לחשבון 12-345-67890");
    expect(details.Customer).toMatchObject({
      Name: "גן אילן",
      EmailAddress: "gan@example.com",
      CompanyNumber: "512345678",
      SearchMode: 0,
    });
    expect(details.SendByEmail).toEqual({
      EmailAddress: "gan@example.com",
      Original: true,
      SendAsPaymentRequest: true,
    });
    expect(payload.VATIncluded).toBe(true);
    expect(payload.Payments).toBeUndefined();
    const items = payload.Items as Array<{ Item: { Name: string; SearchMode: number } }>;
    expect(items).toHaveLength(2);
    expect(items[0]!.Item).toEqual({ Name: "הופעה מוזיקלית בגן", SearchMode: 3 });
  });

  it("builds exact Sumit Type=1 VAT-exempt InvoiceAndReceipt payload with stored CustomerID and OriginalDocumentID", () => {
    const customer = buildBillingCustomer(makeCustomer({ sumit_customer_id: 998877 }));
    const events = [
      makePerf({
        id: 1,
        event_date: "2026-10-04",
        price_ils: 300,
        payment_request_doc_id: 2881106837,
        payment_request_doc_number: 1000,
      }),
      makePerf({
        id: 2,
        event_date: "2026-10-18",
        price_ils: 300,
        payment_request_doc_id: 2881106837,
        payment_request_doc_number: 1000,
      }),
    ];
    const orig = inferOriginalPaymentRequest(events);
    expect(orig).toEqual({ doc_id: 2881106837, doc_number: 1000 });

    const payload = buildSumitCreatePayload({
      document_type: "receipt",
      document_date: "2026-11-10",
      due_date: null,
      description: "הופעות אוקטובר 2026",
      payment_request_text: "",
      as_draft: false,
      customer,
      lines: [
        { item_name: "הופעה מוזיקלית בגן", description: "04/10/2026", quantity: 1, unit_price_ils: 300 },
        { item_name: "הופעה מוזיקלית בגן", description: "18/10/2026", quantity: 1, unit_price_ils: 300 },
      ],
      total_ils: 600,
      original_document_id: orig!.doc_id,
      payment_method: "bank_transfer",
      payment_reference: "REF-42",
      send_email: false,
      email_address: "gan@example.com",
    });

    const details = payload.Details as Record<string, unknown>;
    expect(details.Type).toBe(1);
    expect(details.Customer).toEqual({ ID: 998877, SearchMode: 1 });
    expect(details.SendByEmail).toBeUndefined();
    expect(payload.OriginalDocumentID).toBe(2881106837);
    expect(payload.Payments).toEqual([
      {
        Amount: 600,
        Type: 3,
        Details_BankTransfer: { Reference: "REF-42", DueDate: "2026-11-10" },
      },
    ]);
  });

  it("maps all payment methods to their Sumit Payments types", () => {
    expect(buildSumitPaymentObject(100, "cash", "", "2026-11-10")).toMatchObject({ Type: 2, Details_Cash: {} });
    expect(buildSumitPaymentObject(100, "bank_transfer", "123", "2026-11-10")).toMatchObject({ Type: 3 });
    expect(buildSumitPaymentObject(100, "cheque", "99", "2026-11-10")).toMatchObject({ Type: 4 });
    expect(buildSumitPaymentObject(100, "credit_card", "", "2026-11-10")).toMatchObject({ Type: 5 });
    expect(buildSumitPaymentObject(100, "bit_paybox", "Bit", "2026-11-10")).toMatchObject({ Type: 6 });
    expect(buildSumitPaymentObject(100, "other", "הערה", "2026-11-10")).toMatchObject({ Type: 8 });
  });

  it("builds ready-to-tap WhatsApp message and wa.me URL and stable preview_token", () => {
    const wa = buildSumitDocumentWhatsappMessage({
      document_type: "payment_request",
      customer_name: "אילנה לוי",
      description: "הופעות אוקטובר 2026",
      total_ils: 600,
      doc_number: 1001,
      document_url: "https://app.sumit.co.il/pay/abc",
      sender_name: "עומר",
      phone: "054-6694755",
    });
    expect(wa.url).toContain("https://wa.me/972546694755?text=");
    expect(wa.text).toContain("דרישת תשלום מס׳ 1001");
    expect(wa.text).toContain("₪600");
    expect(wa.text).toContain("https://app.sumit.co.il/pay/abc");

    const t1 = computeSumitPreviewToken({
      document_type: "payment_request",
      customer_id: 10,
      performance_ids: [2, 1],
      total_ils: 600,
      document_date: "2027-01-02",
      payment_date: null,
      sumit_customer_id: null,
      create_new_sumit_customer: false,
      as_draft: false,
    });
    const t2 = computeSumitPreviewToken({
      document_type: "payment_request",
      customer_id: 10,
      performance_ids: [1, 2],
      total_ils: 600,
      document_date: "2027-01-02",
      payment_date: null,
      sumit_customer_id: null,
      create_new_sumit_customer: false,
      as_draft: false,
    });
    expect(t1).toBe(t2);
  });

  it("keeps document_date on Details.Date while sending separate payment_date on Sumit Payments", () => {
    const customer = buildBillingCustomer(makeCustomer({ sumit_customer_id: 444 }));
    const payload = buildSumitCreatePayload({
      document_type: "receipt",
      document_date: "2027-01-02",
      payment_date: "2026-12-31",
      due_date: null,
      description: "הופעות דצמבר 2026",
      payment_request_text: "",
      as_draft: false,
      customer,
      customer_create_mode: "linked",
      lines: [{ item_name: "הופעה בגנים", description: "10/12/2026", quantity: 1, unit_price_ils: 300 }],
      total_ils: 300,
      original_document_id: null,
      payment_method: "bank_transfer",
      payment_reference: "TX-9",
      send_email: false,
      email_address: "",
    });
    const details = payload.Details as Record<string, unknown>;
    expect(details.Date).toBe("2027-01-02");
    expect(payload.Payments).toEqual([
      {
        Amount: 300,
        Type: 3,
        Details_BankTransfer: { Reference: "TX-9", DueDate: "2026-12-31" },
      },
    ]);

    const digital = buildSumitPaymentObject(300, "bit_paybox", "", "2026-12-31", "2027-01-02");
    expect(digital).toEqual({
      Amount: 300,
      Type: 6,
      Details_Digital: { Description: "Bit / PayBox (31/12/2026)" },
    });
  });

  it("finds existing Sumit customer matches even when names differ across systems", () => {
    const crmCustomer = makeCustomer({
      full_name: "אילנה לוי",
      organization: "גן אילן",
      phone: "054-6694755",
      email: "gan@example.com",
      id_number: "512345678",
    });
    const billing = buildBillingCustomer(crmCustomer);
    const sumitList = [
      {
        id: 100,
        name: "לקוח אחר לגמרי",
        phone: "050-0000000",
        email: "other@example.com",
        company_number: null,
      },
      {
        id: 200,
        name: "גן אילן רמת גן",
        phone: "+972-54-6694755",
        email: null,
        company_number: null,
      },
      {
        id: 300,
        name: "עמותת אילן בע״מ",
        phone: null,
        email: "gan@example.com",
        company_number: "512345678",
      },
    ];

    const matches = findSumitCustomerMatches(crmCustomer, billing, sumitList);
    expect(matches.map((m) => m.customer.id)).toEqual([300, 200]);
    expect(matches[0]!.reasons).toContain("ח.פ. / ת.ז. זהה");
    expect(matches[0]!.reasons).toContain("אימייל זהה");
    expect(matches[1]!.reasons).toContain("טלפון זהה");
    expect(matches[1]!.reasons).toContain("שם דומה");
  });
});
