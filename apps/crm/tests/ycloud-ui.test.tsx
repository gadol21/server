// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PaymentRemindersStrip } from "../src/client/components/PaymentRemindersStrip.js";
import { PaymentWhatsappDialog } from "../src/client/components/PaymentWhatsappDialog.js";
import { ToastProvider } from "../src/client/components/Toast.js";
import type { PaymentReminderItem } from "../src/shared/types.js";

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
});
