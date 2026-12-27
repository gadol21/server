// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CustomerActivityTimeline } from "../src/client/components/CustomerActivityTimeline.js";
import { ConfirmProvider } from "../src/client/components/ConfirmDialog.js";
import { PaymentRemindersStrip } from "../src/client/components/PaymentRemindersStrip.js";
import { PaymentWhatsappDialog } from "../src/client/components/PaymentWhatsappDialog.js";
import { ToastProvider } from "../src/client/components/Toast.js";
import type { CustomerTimelineItem, PaymentReminderItem } from "../src/shared/types.js";

function makeReminder(overrides: Partial<PaymentReminderItem> = {}): PaymentReminderItem {
  return {
    performance_id: 42,
    customer_id: 7,
    customer_name: "דנה כהן",
    customer_phone: "052-1234567",
    event_date: "2026-05-14",
    event_time: "17:00",
    event_kind: "lesson",
    event_title: "שיעור פיתוח קול",
    price_ils: 180,
    phase: "before",
    payment_link: "https://pay.example.com/vocal",
    message_text: "היי דנה, תזכורת ידנית",
    whatsapp_url: "https://wa.me/972521234567?text=hello",
    delivery_mode: "whatsapp_business_api",
    whatsapp_mode: "real",
    can_send_via_api: true,
    api_missing_fields: [],
    api_template_name: "crm_payment_reminder_before",
    api_template_language: "he",
    api_preview_text: "היי דנה, תזכורת לשיעור פיתוח קול הקרוב.",
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("YCloud WhatsApp UI components", () => {
  it("defaults PaymentWhatsappDialog to YCloud direct send and allows switching to manual wa.me", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          performance: { id: 42 },
          send_result: { mode: "sent", delivery_status: "accepted" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const onClose = vi.fn();
    const onSent = vi.fn().mockResolvedValue(undefined);

    render(
      <ToastProvider>
        <PaymentWhatsappDialog
          target={{ mode: "payment_reminder", reminder: makeReminder() }}
          onClose={onClose}
          onSent={onSent}
        />
      </ToastProvider>,
    );

    // Defaults to YCloud tab with rendered Meta template preview and direct send CTA
    expect(
      screen.getByRole("tab", { name: /שליחה ישירה/ }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByText(/היי דנה, תזכורת לשיעור פיתוח קול הקרוב/)).toBeTruthy();
    const sendBtn = screen.getByRole("button", {
      name: /שלח ב-WhatsApp \(YCloud\)/,
    }) as HTMLButtonElement;
    expect(sendBtn.disabled).toBe(false);

    // Switching to manual wa.me tab reveals editable textarea and wa.me button
    await user.click(screen.getByRole("tab", { name: /wa\.me/ }));
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(
      "היי דנה, תזכורת ידנית",
    );
    expect(screen.getByRole("button", { name: "פתח ב-WhatsApp" })).toBeTruthy();

    // Switching back to YCloud and submitting calls POST /api/payment-reminders/42/send
    await user.click(screen.getByRole("tab", { name: /שליחה ישירה/ }));
    await user.click(screen.getByRole("button", { name: /שלח ב-WhatsApp \(YCloud\)/ }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/payment-reminders/42/send",
        expect.objectContaining({ method: "POST" }),
      );
    });
    expect(onSent).toHaveBeenCalledWith(7);
  });

  it("renders a Failed badge and retry button copy in PaymentRemindersStrip when last_delivery_status is failed", () => {
    render(
      <ToastProvider>
        <PaymentRemindersStrip
          reminders={[
            makeReminder({
              last_delivery_status: "failed",
              last_delivery_error: "Number not on WhatsApp",
            }),
          ]}
          onUpdated={async () => {}}
        />
      </ToastProvider>,
    );

    expect(screen.getByText("שליחה נכשלה")).toBeTruthy();
    expect(screen.getByRole("button", { name: /נסה שוב \/ וואטסאפ/ })).toBeTruthy();
  });

  it("renders WhatsApp inbound, phone-app echo, read, and failed delivery pills in CustomerActivityTimeline", () => {
    const items: CustomerTimelineItem[] = [
      {
        item_type: "message",
        timestamp: "2026-05-13T11:00:00",
        message: {
          id: 1,
          customer_id: 7,
          channel: "whatsapp",
          subject: "תזכורת תשלום",
          body: "היי דנה",
          mode: "sent",
          error: "",
          sent_at: "2026-05-13T11:00:00",
          direction: "outbound",
          delivery_status: "read",
        },
      },
      {
        item_type: "message",
        timestamp: "2026-05-13T11:10:00",
        message: {
          id: 2,
          customer_id: 7,
          channel: "whatsapp",
          subject: "הודעת WhatsApp נכנסת",
          body: "שילמתי!",
          mode: "sent",
          error: "",
          sent_at: "2026-05-13T11:10:00",
          direction: "inbound",
          delivery_status: "delivered",
        },
      },
      {
        item_type: "message",
        timestamp: "2026-05-13T11:15:00",
        message: {
          id: 3,
          customer_id: 7,
          channel: "whatsapp",
          subject: "הודעה שנשלחה מהטלפון",
          body: "מעולה תודה!",
          mode: "sent",
          error: "",
          sent_at: "2026-05-13T11:15:00",
          direction: "outbound_app",
          delivery_status: "sent",
        },
      },
      {
        item_type: "message",
        timestamp: "2026-05-13T11:20:00",
        message: {
          id: 4,
          customer_id: 7,
          channel: "whatsapp",
          subject: "תזכורת תשלום",
          body: "היי דנה",
          mode: "failed",
          error: "Not on WhatsApp",
          sent_at: "2026-05-13T11:20:00",
          direction: "outbound",
          delivery_status: "failed",
        },
      },
    ];

    render(
      <ToastProvider>
        <ConfirmProvider>
          <CustomerActivityTimeline
            customerId={7}
            items={items}
            loading={false}
            error={false}
            onRefresh={async () => {}}
            onCustomerUpdated={() => {}}
          />
        </ConfirmProvider>
      </ToastProvider>,
    );

    expect(screen.getByText("נקרא")).toBeTruthy();
    expect(screen.getByText("התקבל מ-WhatsApp")).toBeTruthy();
    expect(screen.getByText("נשלח מהטלפון")).toBeTruthy();
    expect(screen.getByText("נכשל")).toBeTruthy();
  });
});
