// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SumitDocumentDialog } from "../src/client/components/SumitDocumentDialog.js";
import { ToastProvider } from "../src/client/components/Toast.js";
import type {
  AppConfigProductSummary,
  Customer,
  Performance,
  SumitDocumentIssueResponse,
  SumitDocumentPreviewResponse,
} from "../src/shared/types.js";

const PRODUCTS: Record<string, AppConfigProductSummary> = {
  kindergarten: {
    title: "הופעה בגנים",
    kind: "performance",
    sumit_item_name: "הופעה מוזיקלית בגן",
  },
};

const CUSTOMER: Customer = {
  id: 7,
  full_name: "אילנה לוי",
  role: "גננת",
  id_number: "512345678",
  phone: "054-6694755",
  email: "omerkattan@gmail.com",
  address: "",
  city: "תל אביב",
  region: "",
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
};

const EVENTS: Performance[] = [
  {
    id: 101,
    customer_id: 7,
    customer_name: "אילנה לוי",
    customer_organization: "גן אילן",
    customer_phone: "054-6694755",
    product_key: "kindergarten",
    event_kind: "performance",
    event_date: "2026-10-04",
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
    created_at: "2026-10-01T09:00:00",
    updated_at: null,
  },
  {
    id: 102,
    customer_id: 7,
    customer_name: "אילנה לוי",
    customer_organization: "גן אילן",
    customer_phone: "054-6694755",
    product_key: "kindergarten",
    event_kind: "performance",
    event_date: "2026-10-18",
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
    created_at: "2026-10-01T09:00:00",
    updated_at: null,
  },
];

function mockPreview(
  body: Record<string, unknown>,
  extra?: Partial<SumitDocumentPreviewResponse>,
): SumitDocumentPreviewResponse {
  const lineMode = body.line_mode === "consolidated" ? "consolidated" : "per_event";
  const docType = body.document_type === "receipt" ? "receipt" : "payment_request";
  const linkedId = typeof body.sumit_customer_id === "number" ? body.sumit_customer_id : null;
  return {
    preview_token: "tok-123456",
    document_type: docType,
    sumit_doc_type: docType === "receipt" ? 1 : 13,
    line_mode: lineMode,
    document_date: "2027-01-02",
    payment_date:
      docType === "receipt"
        ? typeof body.payment_date === "string" && body.payment_date
          ? body.payment_date
          : "2027-01-02"
        : null,
    due_date: docType === "payment_request" ? "2026-11-30" : null,
    description: "הופעות אוקטובר 2026 (2 הופעות)",
    payment_request_text: "",
    as_draft: Boolean(body.as_draft),
    customer: {
      customer_id: 7,
      sumit_customer_id: linkedId,
      name: "גן אילן",
      email: "omerkattan@gmail.com",
      phone: "054-6694755",
      company_number: "512345678",
      address: "",
      city: "תל אביב",
    },
    sumit_link: {
      status: linkedId ? "linked" : "will_create_new",
      linked_customer: linkedId
        ? {
            id: linkedId,
            name: "גן אילן רמת גן",
            email: "omerkattan@gmail.com",
            phone: "054-6694755",
            company_number: null,
          }
        : null,
      suggested_matches: [],
      cache_updated_at: "2027-01-02T08:00:00Z",
      cached_count: 1,
    },
    performances: EVENTS.map((e) => ({
      id: e.id,
      event_date: e.event_date,
      event_time: e.event_time,
      product_key: e.product_key,
      product_title: "הופעה בגנים",
      sumit_item_name: "הופעה מוזיקלית בגן",
      price_ils: e.price_ils,
      status: e.status,
      payment_status: "unpaid",
      payment_request_doc_id: null,
      payment_request_doc_number: null,
      sumit_doc_id: null,
      sumit_doc_number: null,
    })),
    lines:
      lineMode === "consolidated"
        ? [
            {
              performance_ids: [101, 102],
              item_name: "הופעה מוזיקלית בגן",
              description: "הופעה בגנים (2 מפגשים: 04/10/2026, 18/10/2026)",
              quantity: 2,
              unit_price_ils: 300,
              total_ils: 600,
            },
          ]
        : [
            {
              performance_ids: [101],
              item_name: "הופעה מוזיקלית בגן",
              description: "הופעה בגנים – 04/10/2026 (10:00)",
              quantity: 1,
              unit_price_ils: 300,
              total_ils: 300,
            },
            {
              performance_ids: [102],
              item_name: "הופעה מוזיקלית בגן",
              description: "הופעה בגנים – 18/10/2026 (10:00)",
              quantity: 1,
              unit_price_ils: 300,
              total_ils: 300,
            },
          ],
    total_ils: 600,
    original_document_id: null,
    original_document_number: null,
    payment_method: docType === "receipt" ? "bank_transfer" : null,
    payment_reference: "",
    delivery: {
      send_email: body.send_email !== false,
      email_address: "omerkattan@gmail.com",
      prepare_whatsapp: body.prepare_whatsapp !== false,
      whatsapp_phone: "054-6694755",
      whatsapp_preview_text: "היי אילנה,\nמצרף דרישת תשלום על סך ₪600.",
    },
    warnings: [],
    blocking_errors: [],
    sumit_configured: true,
    ...extra,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("SumitDocumentDialog UI", () => {
  it("renders per-event preview, independent email/WhatsApp checkboxes, and post-issue confirmation links", async () => {
    const issuePayloads: Record<string, unknown>[] = [];
    const issueResponse: SumitDocumentIssueResponse = {
      doc_id: 2881106837,
      doc_number: 1001,
      document_type: "payment_request",
      sumit_doc_type: 13,
      is_draft: false,
      customer_id: 7,
      sumit_customer_id: 555,
      performance_ids: [101, 102],
      total_ils: 600,
      document_date: "2027-01-02",
      payment_date: null,
      document_download_url: "https://app.sumit.co.il/download/1001",
      document_payment_url: "https://app.sumit.co.il/pay/1001",
      email_sent: false,
      email_address: null,
      whatsapp: {
        prepared: true,
        phone: "054-6694755",
        text: "היי אילנה,\nמצרף דרישת תשלום מס׳ 1001 על סך ₪600.\nhttps://app.sumit.co.il/pay/1001",
        url: "https://wa.me/972546694755?text=hello",
      },
      calls_this_month: 5,
      monthly_limit: 240,
      budget_imported: false,
      budget_held: false,
      receipt: null,
    };

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (url.includes("/api/sumit/customers")) {
        return new Response(
          JSON.stringify({
            configured: true,
            calls_this_month: 1,
            monthly_limit: 240,
            updated_at: "2027-01-02T08:00:00Z",
            customers: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/sumit/documents/preview")) {
        return new Response(JSON.stringify(mockPreview(body)), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/api/sumit/documents/issue")) {
        issuePayloads.push(body);
        return new Response(JSON.stringify(issueResponse), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });

    const onIssued = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(
      <ToastProvider>
        <SumitDocumentDialog
          target={{
            customerId: 7,
            initialDocumentType: "payment_request",
            initialPerformanceIds: [101, 102],
            candidatePerformances: EVENTS,
            month: "2026-10",
          }}
          customers={[CUSTOMER]}
          performances={EVENTS}
          products={PRODUCTS}
          onClose={onClose}
          onIssued={onIssued}
        />
      </ToastProvider>,
    );

    // Wait for per-event preview table to render 2 lines
    await waitFor(() => {
      expect(screen.getByText(/04\/10\/2026/)).toBeTruthy();
      expect(screen.getByText(/18\/10\/2026/)).toBeTruthy();
    });

    // Document date is read-only today (not an editable date input)
    expect(screen.getByText(/תאריך מסמך \(קבוע ליום ההנפקה\)/)).toBeTruthy();

    // Both Email and WhatsApp checkboxes are checked by default and independently toggleable
    const emailCheckbox = screen.getByLabelText(/שלח במייל אוטומטית/) as HTMLInputElement;
    const waCheckbox = screen.getByLabelText(/הכן הודעת WhatsApp/) as HTMLInputElement;
    expect(emailCheckbox.checked).toBe(true);
    expect(waCheckbox.checked).toBe(true);

    // Uncheck email while keeping WhatsApp checked
    fireEvent.click(emailCheckbox);
    expect(emailCheckbox.checked).toBe(false);
    expect(waCheckbox.checked).toBe(true);

    // Submit the form to issue the document
    await waitFor(() => {
      const submitBtn = screen.getByRole("button", { name: /הפק דרישת תשלום/ }) as HTMLButtonElement;
      expect(submitBtn.disabled).toBe(false);
    });
    fireEvent.click(screen.getByRole("button", { name: /הפק דרישת תשלום/ }));

    // Verify issue request respected separate email/WhatsApp selections
    await waitFor(() => {
      expect(issuePayloads).toHaveLength(1);
    });
    expect(issuePayloads[0]!.send_email).toBe(false);
    expect(issuePayloads[0]!.prepare_whatsapp).toBe(true);
    expect(issuePayloads[0]!.line_mode).toBe("per_event");
    expect(onIssued).toHaveBeenCalledTimes(1);

    // Post-issue confirmation shows PDF link, payment link, and WhatsApp send link
    await waitFor(() => {
      expect(screen.getByText(/^דרישת תשלום #1001 הופקה בהצלחה$/)).toBeTruthy();
      expect(screen.getByRole("link", { name: /פתח PDF/ }).getAttribute("href")).toBe(
        "https://app.sumit.co.il/download/1001",
      );
      expect(screen.getByRole("link", { name: /פתח עמוד תשלום/ }).getAttribute("href")).toBe(
        "https://app.sumit.co.il/pay/1001",
      );
      expect(
        screen.getByRole("link", { name: /פתח WhatsApp ושלח עכשיו/ }).getAttribute("href"),
      ).toContain("https://wa.me/972546694755");
    });

    expect(fetchMock).toHaveBeenCalled();
  });

  it("requires resolving suggested Sumit customer match and sends selected payment_date for receipts", async () => {
    const issuePayloads: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (url.includes("/api/sumit/customers")) {
        return new Response(
          JSON.stringify({
            configured: true,
            calls_this_month: 1,
            monthly_limit: 240,
            updated_at: "2027-01-02T08:00:00Z",
            customers: [
              {
                id: 777001,
                name: "גן אילן רמת גן",
                email: "omerkattan@gmail.com",
                phone: "054-6694755",
                company_number: null,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/sumit/documents/preview")) {
        const linkedId = typeof body.sumit_customer_id === "number" ? body.sumit_customer_id : null;
        return new Response(
          JSON.stringify(
            mockPreview(body, {
              sumit_link: linkedId
                ? {
                    status: "linked",
                    linked_customer: {
                      id: 777001,
                      name: "גן אילן רמת גן",
                      email: "omerkattan@gmail.com",
                      phone: "054-6694755",
                      company_number: null,
                    },
                    suggested_matches: [],
                    cache_updated_at: "2027-01-02T08:00:00Z",
                    cached_count: 1,
                  }
                : {
                    status: "suggested_match",
                    linked_customer: null,
                    suggested_matches: [
                      {
                        customer: {
                          id: 777001,
                          name: "גן אילן רמת גן",
                          email: "omerkattan@gmail.com",
                          phone: "054-6694755",
                          company_number: null,
                        },
                        score: 170,
                        reasons: ["אימייל זהה", "שם דומה"],
                      },
                    ],
                    cache_updated_at: "2027-01-02T08:00:00Z",
                    cached_count: 1,
                  },
            }),
          ),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/sumit/documents/issue")) {
        issuePayloads.push(body);
        return new Response(
          JSON.stringify({
            doc_id: 2881109999,
            doc_number: 40012,
            document_type: "receipt",
            sumit_doc_type: 1,
            is_draft: false,
            customer_id: 7,
            sumit_customer_id: 777001,
            performance_ids: [101, 102],
            total_ils: 600,
            document_date: "2027-01-02",
            payment_date: "2026-12-31",
            document_download_url: "https://app.sumit.co.il/download/40012",
            document_payment_url: null,
            email_sent: true,
            email_address: "omerkattan@gmail.com",
            whatsapp: { prepared: false, phone: "", text: "", url: null },
            calls_this_month: 6,
            monthly_limit: 240,
            budget_imported: true,
            budget_held: false,
            receipt: null,
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });

    render(
      <ToastProvider>
        <SumitDocumentDialog
          target={{
            customerId: 7,
            initialDocumentType: "receipt",
            initialPerformanceIds: [101, 102],
            candidatePerformances: EVENTS,
          }}
          customers={[CUSTOMER]}
          performances={EVENTS}
          products={PRODUCTS}
          onClose={vi.fn()}
          onIssued={vi.fn().mockResolvedValue(undefined)}
        />
      </ToastProvider>,
    );

    // Suggested match appears and blocks submit until linked or explicitly overridden
    await waitFor(() => {
      expect(screen.getByText("גן אילן רמת גן")).toBeTruthy();
      const submitBtn = screen.getByRole("button", { name: /הפק קבלה/ }) as HTMLButtonElement;
      expect(submitBtn.disabled).toBe(true);
    });

    // Change payment date to 2026-12-31 and link to the suggested Sumit customer
    const payDateInput = screen.getByLabelText(/תאריך תשלום/) as HTMLInputElement;
    fireEvent.change(payDateInput, { target: { value: "2026-12-31" } });
    expect(screen.getByText(/בגיליון 2026 במסמך ההכנסות/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "קשר ללקוח זה" }));

    await waitFor(() => {
      const submitBtn = screen.getByRole("button", { name: /הפק קבלה/ }) as HTMLButtonElement;
      expect(submitBtn.disabled).toBe(false);
    });

    fireEvent.click(screen.getByRole("button", { name: /הפק קבלה/ }));
    await waitFor(() => {
      expect(issuePayloads).toHaveLength(1);
    });
    expect(issuePayloads[0]!.sumit_customer_id).toBe(777001);
    expect(issuePayloads[0]!.payment_date).toBe("2026-12-31");
  });
});
