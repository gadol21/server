// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "../src/client/components/ConfirmDialog.js";
import { PerformanceDialog } from "../src/client/components/PerformanceDialog.js";
import { SumitReceiptsDialog } from "../src/client/components/SumitReceiptsDialog.js";
import { ToastProvider } from "../src/client/components/Toast.js";
import type {
  AppConfigProductSummary,
  Customer,
  Performance,
  SumitReceiptRecord,
} from "../src/shared/types.js";

const PRODUCTS: Record<string, AppConfigProductSummary> = {
  sing_along: {
    title: "ערב שירה בציבור",
    kind: "performance",
    payment_link: "https://app.sumit.co.il/pay/show",
  },
};

function makeCustomer(overrides: Partial<Customer> & { id: number; full_name: string }): Customer {
  return {
    role: "",
    id_number: "",
    phone: "052-1111111",
    email: "",
    address: "",
    city: "תל אביב",
    region: "",
    organization: "",
    status: "active",
    products: ["sing_along"],
    next_contact_date: null,
    notes: "",
    followup_due_at: null,
    followup_sent_at: null,
    created_at: "2026-01-01T10:00:00",
    tags: "",
    source: "",
    ...overrides,
  };
}

function makePerf(
  overrides: Partial<Performance> & { id: number; customer_id: number; customer_name: string; event_date: string },
): Performance {
  return {
    customer_organization: "",
    customer_phone: "052-1111111",
    product_key: "sing_along",
    event_kind: "performance",
    event_time: "20:00",
    duration_minutes: 60,
    location: "תל אביב",
    price_ils: 1000,
    status: "scheduled",
    notes: "",
    google_event_id: null,
    google_synced_at: null,
    reminder_sent_at: null,
    thank_you_sent_at: null,
    skip_automations: false,
    payment_status: "unpaid",
    payment_terms: "same_day",
    created_at: "2026-01-01T10:00:00",
    updated_at: null,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Partial payment UI flows", () => {
  it("offers partial vs full payment choice in SumitReceiptsDialog and submits partial_payment: true", async () => {
    const customers = [makeCustomer({ id: 1, full_name: "דנה לוי" })];
    const performances = [
      makePerf({
        id: 10,
        customer_id: 1,
        customer_name: "דנה לוי",
        event_date: "2026-06-15",
        price_ils: 1000,
      }),
    ];
    const pendingReceipt: SumitReceiptRecord = {
      doc_id: 5001,
      doc_number: 101,
      doc_date: "2026-06-15",
      customer_name: "דנה לוי",
      customer_phone: "052-1111111",
      customer_email: null,
      description: "מקדמה",
      total_agorot: 40_000,
      doc_type: 1,
      is_credit: false,
      items: [],
      source: "sumit",
      status: "pending_review",
      matched_customer_id: 1,
      matched_performance_ids: [10],
      ai_suggestion: null,
      resolution_note: "",
      sheet_synced_at: null,
      resolved_at: null,
      created_at: "2026-06-15T10:00:00",
    };

    const resolvePayloads: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/sumit/receipts?") || url === "/api/sumit/receipts") {
        return new Response(JSON.stringify([pendingReceipt]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "/api/sumit/receipts/5001/resolve" && init?.method === "POST") {
        resolvePayloads.push(JSON.parse(String(init.body)));
        return new Response(
          JSON.stringify({
            receipt: {
              ...pendingReceipt,
              status: "approved",
              resolution_action: "partial_payment",
              resolution_note: "תשלום חלקי",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const onChanged = vi.fn().mockResolvedValue(undefined);
    render(
      <ToastProvider>
        <ConfirmProvider>
          <SumitReceiptsDialog
            open
            customers={customers}
            performances={performances}
            initialReceipts={[pendingReceipt]}
            sumitSyncConfigured
            incomeSheetConfigured
            geminiConfigured={false}
            onClose={vi.fn()}
            onChanged={onChanged}
          />
        </ConfirmProvider>
      </ToastProvider>,
    );

    const dialog = screen.getByRole("dialog");
    // Shows 2-option partial payment radio fieldset
    expect(within(dialog).getByText(/סכום הקבלה \(₪400\) נמוך מהיתרה הפתוחה \(₪1,000\)/)).toBeTruthy();
    // Before choosing partial, the yellow mismatch alert is shown
    expect(within(dialog).getByText(/שים לב: סכום הקבלה/)).toBeTruthy();

    // Select "תשלום חלקי"
    const partialRadio = within(dialog).getByRole("radio", { name: /תשלום חלקי/ }) as HTMLInputElement;
    fireEvent.click(partialRadio);
    expect(partialRadio.checked).toBe(true);
    // Mismatch alert hides once partial mode is selected
    expect(within(dialog).queryByText(/שים לב: סכום הקבלה/)).toBeNull();
    expect(within(dialog).getByText(/תישאר יתרה ₪600/)).toBeTruthy();

    // Submit resolution
    fireEvent.click(within(dialog).getByRole("button", { name: /אשר ובצע/ }));

    await waitFor(() => {
      expect(resolvePayloads).toHaveLength(1);
    });
    expect(resolvePayloads[0]).toMatchObject({
      action: "match_events",
      customer_id: 1,
      performance_ids: [10],
      partial_payment: true,
    });
  });

  it("displays partially_paid status, remaining balance, and linked partial receipts in PerformanceDialog", () => {
    const customers = [makeCustomer({ id: 1, full_name: "דנה לוי" })];
    const perf = makePerf({
      id: 10,
      customer_id: 1,
      customer_name: "דנה לוי",
      event_date: "2026-06-15",
      price_ils: 1000,
      payment_status: "partially_paid",
      payment_source: "sumit",
      paid_at: "2026-06-15",
      paid_amount_ils: 400,
      partial_payments: [
        {
          doc_id: 5001,
          doc_number: 101,
          amount_ils: 400,
          paid_at: "2026-06-15",
          payment_source: "sumit",
        },
      ],
    });

    render(
      <ToastProvider>
        <ConfirmProvider>
          <PerformanceDialog
            open
            performance={perf}
            customers={customers}
            products={PRODUCTS}
            incomeSheetConfigured
            onClose={vi.fn()}
            onSaved={vi.fn().mockResolvedValue(undefined)}
            onCustomerQuickCreated={vi.fn().mockResolvedValue(undefined)}
          />
        </ConfirmProvider>
      </ToastProvider>,
    );

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("שולם חלקית")).toBeTruthy();

    // Switch to the dedicated Payment tab
    fireEvent.click(within(dialog).getByRole("tab", { name: /תשלום/ }));

    expect(within(dialog).getByText(/שולם ₪400 מתוך ₪1,000/)).toBeTruthy();
    expect(within(dialog).getByText(/יתרה ₪600/)).toBeTruthy();
    expect(within(dialog).getByText(/קבלות ותשלומים ששויכו \(1\)/)).toBeTruthy();
    expect(within(dialog).getByText(/קבלה #101/)).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: /סמן יתרה כשולמה/ })).toBeTruthy();
  });

  it("shows pre-split installment picker in SumitReceiptsDialog and submits installment_id instead of ad-hoc partial_payment", async () => {
    const customers = [makeCustomer({ id: 1, full_name: "דנה לוי" })];
    const splitPerf = makePerf({
      id: 21,
      customer_id: 1,
      customer_name: "דנה לוי",
      event_date: "2026-06-15",
      price_ils: 1000,
      payment_status: "unpaid",
      payment_terms: "installments",
      payment_installments: [
        {
          id: 301,
          performance_id: 21,
          due_date: "2026-06-01",
          amount_ils: 400,
          label: "מקדמה",
          payment_status: "unpaid",
          payment_source: "none",
          paid_at: null,
          sumit_doc_id: null,
          sumit_doc_number: null,
          reminder_after_sent_at: null,
          reminder_dismissed_at: null,
          reminder_snoozed_until: null,
        },
        {
          id: 302,
          performance_id: 21,
          due_date: "2026-06-20",
          amount_ils: 600,
          label: "יתרה",
          payment_status: "unpaid",
          payment_source: "none",
          paid_at: null,
          sumit_doc_id: null,
          sumit_doc_number: null,
          reminder_after_sent_at: null,
          reminder_dismissed_at: null,
          reminder_snoozed_until: null,
        },
      ],
    });
    const receipt: SumitReceiptRecord = {
      doc_id: 6001,
      doc_number: 201,
      doc_date: "2026-06-02",
      customer_name: "דנה לוי",
      customer_phone: "052-1111111",
      customer_email: null,
      description: "מקדמה",
      total_agorot: 40_000,
      doc_type: 1,
      is_credit: false,
      items: [],
      source: "sumit",
      status: "pending_review",
      matched_customer_id: 1,
      matched_performance_ids: [],
      ai_suggestion: null,
      resolution_note: "",
      sheet_synced_at: null,
      resolved_at: null,
      created_at: "2026-06-02T10:00:00",
    };

    let submittedBody: Record<string, unknown> | null = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/sumit/receipts" && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify([receipt]), { status: 200 });
      }
      if (url === "/api/sumit/receipts/6001/resolve" && init?.method === "POST") {
        submittedBody = JSON.parse(String(init.body || "{}")) as Record<string, unknown>;
        return new Response(
          JSON.stringify({ ...receipt, status: "approved", resolution_action: "partial_payment" }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <ToastProvider>
        <ConfirmProvider>
          <SumitReceiptsDialog
            open
            customers={customers}
            performances={[splitPerf]}
            initialReceipts={[receipt]}
            sumitSyncConfigured
            incomeSheetConfigured
            onClose={vi.fn()}
            onChanged={vi.fn().mockResolvedValue(undefined)}
          />
        </ConfirmProvider>
      </ToastProvider>,
    );

    const dialog = screen.getByRole("dialog");
    const eventCheckbox = within(dialog).getByRole("checkbox");
    fireEvent.click(eventCheckbox);

    // Pre-split installment picker appears (and auto-selects the matching ₪400 installment)
    expect(within(dialog).getByText(/האירוע פוצל לתשלומים מראש/)).toBeTruthy();
    const inst1Radio = within(dialog).getByRole("radio", { name: /תשלום 1\/2 — מקדמה/ });
    expect((inst1Radio as HTMLInputElement).checked).toBe(true);
    // Ad-hoc partial radio is NOT shown for pre-split installments events
    expect(within(dialog).queryByRole("radio", { name: /תשלום חלקי \(מקדמה/ })).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: "אשר ובצע" }));

    await waitFor(() => {
      expect(submittedBody).not.toBeNull();
    });
    expect(submittedBody).toMatchObject({
      action: "match_events",
      performance_ids: [21],
      installment_id: 301,
      partial_payment: false,
    });
  });
});
