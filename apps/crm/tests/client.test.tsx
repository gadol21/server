// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/client/App.js";
import type {
  AppStateResponse,
  Customer,
  CustomerActivity,
  CustomerTimelineItem,
  CustomerTimelineResponse,
  EmailPreviewResponse,
  ImportCommitResponse,
  ImportStartResponse,
  ManualActivityKind,
  MessageLogEntry,
  ProductConfig,
  SettingsResponse,
  StatusConfig,
} from "../src/shared/types.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeCustomer(overrides: Partial<Customer> & { id: number; full_name: string }): Customer {
  return {
    role: "",
    id_number: "",
    phone: "",
    email: "",
    address: "",
    city: "",
    region: "",
    organization: "",
    status: "new",
    products: [],
    next_contact_date: null,
    notes: "",
    followup_due_at: null,
    followup_sent_at: null,
    created_at: "2026-12-01T10:00:00",
    tags: "",
    source: "",
    ...overrides,
  };
}

function makeInitialState(): AppStateResponse {
  return {
    customers: [
      makeCustomer({
        id: 1,
        full_name: "דנה כהן",
        role: "מנהלת תרבות",
        phone: "052-7654321",
        email: "dana@example.com",
        city: "ירושלים",
        organization: "מתנ״ס גילה",
        status: "hot",
        products: ["sing_along"],
        next_contact_date: "2020-01-01", // overdue
      }),
      makeCustomer({
        id: 2,
        full_name: "אורי לוי",
        phone: "054-1112233",
        email: "uri@example.com",
        city: "רעננה",
        status: "new",
        products: ["band"],
        next_contact_date: "2099-01-01", // future
      }),
    ],
    notifications: [
      {
        id: 10,
        customer_id: 1,
        kind: "followup_manual",
        text: "יש להתקשר לדנה כהן",
        created_at: "2026-12-10T09:00:00",
        read: false,
      },
    ],
    config: {
      business_name: "הפקות מוזיקה",
      email_mode: "simulated",
      followup_days: 4,
      statuses: [
        { key: "new", label: "חדש", sort_order: 0 },
        { key: "hot", label: "לקוח חם", sort_order: 1 },
      ],
      products: {
        sing_along: { title: "שירה בציבור" },
        band: { title: "הופעת להקה" },
      },
    },
  };
}

function makeSettingsResponse(): SettingsResponse {
  return {
    settings: {
      business_name: "הפקות מוזיקה",
      sender_name: "אורי",
      followup_days: 4,
      whatsapp_template: "היי {first_name}",
      followup_subject: "מעקב",
      followup_body: "מה נשמע?",
    },
    statuses: [
      { key: "new", label: "חדש", sort_order: 0 },
      { key: "hot", label: "לקוח חם", sort_order: 1 },
    ],
    products: [
      {
        key: "general",
        title: "כללי",
        summary: "כללי",
        videos: [],
        pdf: "",
        email_subject: "הצעה",
        email_body: "פרטים",
        sort_order: 0,
      },
      {
        key: "sing_along",
        title: "שירה בציבור",
        summary: "ערב שירה",
        videos: ["https://youtube.com/watch?v=1"],
        pdf: "https://example.com/info.pdf",
        email_subject: "שירה בציבור",
        email_body: "היי {first_name}",
        sort_order: 1,
      },
    ],
    email_mode: "simulated",
    smtp_from: "crm@example.com",
  };
}

describe("React CRM client", () => {
  let state: AppStateResponse;
  let activities: CustomerActivity[];
  let messages: MessageLogEntry[];
  let nextActivityId: number;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    window.sessionStorage.clear();
    state = makeInitialState();
    nextActivityId = 200;
    activities = [
      {
        id: 101,
        customer_id: 1,
        kind: "status_change",
        content: 'סטטוס שונה מ-"חדש" ל-"לקוח חם"',
        amount_ils: null,
        metadata: { from: "new", to: "hot" },
        created_at: "2026-12-11T10:00:00",
        updated_at: null,
      },
    ];
    messages = [
      {
        id: 501,
        customer_id: 1,
        channel: "email",
        subject: "הצעה לשירה בציבור",
        body: "שלום דנה, מצורפים פרטים מלאים על המופע.",
        mode: "sent",
        error: "",
        sent_at: "2026-12-10T12:00:00",
      },
    ];

    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();

      if (method === "GET" && url === "/api/state") {
        return jsonResponse(state);
      }
      if (method === "POST" && url === "/api/notifications/read") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { id: number };
        state = {
          ...state,
          notifications: state.notifications.filter((n) => n.id !== body.id),
        };
        return jsonResponse({ ok: true });
      }
      if (method === "POST" && url === "/api/run-followups") {
        return jsonResponse({ ok: true });
      }
      if (method === "POST" && url === "/api/customers") {
        const body = JSON.parse(String(init?.body ?? "{}")) as Partial<Customer>;
        const created = makeCustomer({
          id: 99,
          full_name: body.full_name ?? "ללא שם",
          role: body.role ?? "",
          phone: body.phone ?? "",
          email: body.email ?? "",
          status: body.status ?? "new",
          products: body.products ?? [],
          next_contact_date: body.next_contact_date ?? null,
        });
        state = { ...state, customers: [...state.customers, created] };
        return jsonResponse(created, 201);
      }
      if (method === "GET" && /^\/api\/customers\/\d+\/timeline$/.test(url)) {
        const id = Number(url.split("/")[3]);
        const items: CustomerTimelineItem[] = [
          ...activities
            .filter((a) => a.customer_id === id)
            .map((activity): CustomerTimelineItem => ({
              item_type: "activity",
              timestamp: activity.created_at,
              activity,
            })),
          ...messages
            .filter((m) => m.customer_id === id)
            .map((message): CustomerTimelineItem => ({
              item_type: "message",
              timestamp: message.sent_at,
              message,
            })),
        ].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
        const resp: CustomerTimelineResponse = {
          customer_id: id,
          last_contact_at: "2026-12-10T12:00:00",
          items,
        };
        return jsonResponse(resp);
      }
      if (method === "POST" && /^\/api\/customers\/\d+\/activities$/.test(url)) {
        const id = Number(url.split("/")[3]);
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          kind?: ManualActivityKind;
          content: string;
          amount_ils?: number | null;
          next_contact_date?: string | null;
        };
        const createdAct: CustomerActivity = {
          id: nextActivityId++,
          customer_id: id,
          kind: body.kind ?? "note",
          content: body.content,
          amount_ils: body.kind === "quote" ? (body.amount_ils ?? null) : null,
          metadata: {},
          created_at: "2026-12-15T12:00:00",
          updated_at: null,
        };
        activities = [createdAct, ...activities];
        let updatedCustomer = state.customers.find((c) => c.id === id)!;
        if (body.next_contact_date !== undefined) {
          updatedCustomer = { ...updatedCustomer, next_contact_date: body.next_contact_date || null };
          state = {
            ...state,
            customers: state.customers.map((c) => (c.id === id ? updatedCustomer : c)),
          };
        }
        return jsonResponse({ activity: createdAct, customer: updatedCustomer }, 201);
      }
      if (method === "PUT" && /^\/api\/customers\/\d+\/activities\/\d+$/.test(url)) {
        const parts = url.split("/");
        const actId = Number(parts[5]);
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          kind?: ManualActivityKind;
          content?: string;
          amount_ils?: number | null;
        };
        let updatedAct: CustomerActivity | undefined;
        activities = activities.map((a) => {
          if (a.id !== actId) return a;
          updatedAct = {
            ...a,
            kind: body.kind ?? a.kind,
            content: body.content ?? a.content,
            amount_ils: body.amount_ils !== undefined ? body.amount_ils : a.amount_ils,
            updated_at: "2026-12-15T12:05:00",
          };
          return updatedAct;
        });
        return jsonResponse(updatedAct ?? {});
      }
      if (method === "DELETE" && /^\/api\/customers\/\d+\/activities\/\d+$/.test(url)) {
        const actId = Number(url.split("/")[5]);
        activities = activities.filter((a) => a.id !== actId);
        return jsonResponse({ ok: true });
      }
      if (method === "PUT" && /^\/api\/customers\/\d+$/.test(url)) {
        const id = Number(url.split("/").pop());
        const body = JSON.parse(String(init?.body ?? "{}")) as Partial<Customer>;
        let updated: Customer | undefined;
        state = {
          ...state,
          customers: state.customers.map((c) => {
            if (c.id !== id) return c;
            updated = { ...c, ...body };
            return updated;
          }),
        };
        return jsonResponse(updated ?? {});
      }
      if (method === "GET" && /^\/api\/customers\/\d+\/email-preview$/.test(url)) {
        const id = Number(url.split("/")[3]);
        const cust = state.customers.find((c) => c.id === id);
        if (!cust || !cust.email) {
          return jsonResponse({ error: "ללקוח הזה אין כתובת מייל – הוסף אותה בעריכה" }, 400);
        }
        const resp: EmailPreviewResponse = {
          customer_id: cust.id,
          customer_name: cust.full_name,
          to: cust.email,
          subject: "הצעה לשירה בציבור",
          body: `היי ${cust.full_name},\n\nמצורפים הפרטים על המופע.`,
          email_mode: state.config.email_mode,
          followup_days: state.config.followup_days,
          product_titles: cust.products.map((k) => state.config.products[k]?.title ?? k),
        };
        return jsonResponse(resp);
      }
      if (method === "POST" && /^\/api\/customers\/\d+\/email$/.test(url)) {
        const id = Number(url.split("/")[3]);
        const cust = state.customers.find((c) => c.id === id)!;
        const body = init?.body ? (JSON.parse(String(init.body)) as { subject?: string; body?: string }) : {};
        messages = [
          {
            id: nextActivityId++,
            customer_id: id,
            channel: "email",
            subject: body.subject ?? "הצעה לשירה בציבור",
            body: body.body ?? "פרטים",
            mode: state.config.email_mode === "real" ? "sent" : "simulated",
            error: "",
            sent_at: "2026-12-15T12:10:00",
          },
          ...messages,
        ];
        return jsonResponse({
          mode: state.config.email_mode === "real" ? "sent" : "simulated",
          customer: cust,
        });
      }
      if (method === "POST" && /^\/api\/customers\/\d+\/whatsapp$/.test(url)) {
        const id = Number(url.split("/")[3]);
        const cust = state.customers.find((c) => c.id === id)!;
        messages = [
          {
            id: nextActivityId++,
            customer_id: id,
            channel: "whatsapp",
            subject: "",
            body: `היי ${cust.full_name}`,
            mode: "simulated",
            error: "",
            sent_at: "2026-12-15T12:12:00",
          },
          ...messages,
        ];
        return jsonResponse({ url: "https://wa.me/972527654321?text=hi", customer: cust });
      }
      if (method === "GET" && url.endsWith("/log")) {
        return jsonResponse(messages);
      }
      if (method === "POST" && url === "/api/settings/products") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { title: string };
        const saved: ProductConfig = {
          key: "workshop",
          title: body.title,
          summary: "",
          videos: [],
          pdf: "",
          email_subject: body.title,
          email_body: "",
          sort_order: 2,
        };
        state = {
          ...state,
          config: {
            ...state.config,
            products: { ...state.config.products, [saved.key]: { title: saved.title } },
          },
        };
        return jsonResponse(saved, 201);
      }
      if (method === "PUT" && /^\/api\/settings\/products\/[^/]+$/.test(url)) {
        const key = decodeURIComponent(url.split("/").pop() ?? "");
        const body = JSON.parse(String(init?.body ?? "{}")) as Omit<ProductConfig, "key">;
        const saved: ProductConfig = { key, ...body };
        state = {
          ...state,
          config: {
            ...state.config,
            products: { ...state.config.products, [saved.key]: { title: saved.title } },
          },
        };
        return jsonResponse(saved);
      }
      if (method === "GET" && url === "/api/settings") {
        return jsonResponse(makeSettingsResponse());
      }
      if (method === "PUT" && url === "/api/settings") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { business_name: string };
        state = {
          ...state,
          config: { ...state.config, business_name: body.business_name },
        };
        return jsonResponse(body);
      }
      if (method === "POST" && url === "/api/settings/statuses") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { label: string };
        const saved: StatusConfig = { key: "proposal", label: body.label, sort_order: 2 };
        state = {
          ...state,
          config: { ...state.config, statuses: [...state.config.statuses, saved] },
        };
        return jsonResponse(saved, 201);
      }
      if (method === "POST" && url === "/api/import/url") {
        const resp: ImportStartResponse = {
          import_id: "imp123",
          source: "Google Sheet",
          field_labels: {
            full_name: "שם איש קשר",
            first_name: "שם פרטי",
            last_name: "שם משפחה",
            role: "תפקיד",
            organization: "ארגון / מוסד",
            phone: "טלפון",
            email: "אימייל",
            city: "עיר / יישוב",
            notes: "הערות",
            ignore: "התעלם",
          },
          tables: [
            {
              index: 0,
              name: "גיליון 1",
              has_header: true,
              headers: ["שם", "טלפון"],
              fields: ["full_name", "phone"],
              detail: [
                { field: "full_name", reason: "כותרת", score: 10 },
                { field: "phone", reason: "כותרת", score: 10 },
              ],
              row_count: 1,
              valid_count: 1,
              skipped: [],
              skipped_count: 0,
              needs_review: 0,
              warning_count: 0,
              preview: [
                {
                  row: 2,
                  full_name: "נועה ישראלי",
                  role: "",
                  organization: "",
                  phone: "+972501234567",
                  email: "",
                  city: "תל אביב",
                  region: "",
                  notes: "",
                  product: "sing_along",
                  product_title: "שירה בציבור",
                  needs_review: false,
                  matched: [],
                  warnings: [],
                },
              ],
            },
          ],
        };
        return jsonResponse(resp);
      }
      if (method === "POST" && url === "/api/import/commit") {
        const resp: ImportCommitResponse = {
          created: 1,
          updated: 0,
          unchanged: 0,
          needs_review: 0,
          skipped: [],
          warnings: 0,
          by_product: { "שירה בציבור": 1 },
        };
        return jsonResponse(resp);
      }
      return jsonResponse({ error: `Unhandled ${method} ${url}` }, 404);
    });

    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("loads state, filters, sorts with aria-sort, and dismisses notifications", async () => {
    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByText("הפקות מוזיקה")).toBeTruthy();
    expect(screen.getByText("2 לקוחות")).toBeTruthy();
    expect(screen.getByText("יש להתקשר לדנה כהן")).toBeTruthy();

    const table = screen.getByRole("table");
    const headers = within(table).getAllByRole("columnheader").map((th) => th.textContent?.trim());
    expect(headers).toHaveLength(8);
    expect(headers).not.toContain('ת"ז/ח"פ');
    expect(headers).not.toContain("פרטי כתובת");
    expect(within(table).getByLabelText("סטטוס עבור דנה כהן").classList.contains("tone-hot")).toBe(
      true,
    );

    // Dismiss alert
    await user.click(screen.getByRole("button", { name: "הבנתי" }));
    await waitFor(() => {
      expect(screen.queryByText("יש להתקשר לדנה כהן")).toBeNull();
    });

    // Search filter
    const searchInput = screen.getByPlaceholderText("חיפוש שם, טלפון, מייל, יישוב…");
    await user.type(searchInput, "רעננה");
    expect(screen.getByText("מציג 1 מתוך 2 לקוחות")).toBeTruthy();

    // Clear filter
    await user.click(screen.getByRole("button", { name: "נקה סינון" }));
    expect(screen.getByText("2 לקוחות")).toBeTruthy();

    // Sort by name and check aria-sort transitions
    const nameSortBtn = screen.getByRole("button", { name: "שם מלא" });
    const nameHeader = nameSortBtn.closest("th");
    expect(nameHeader?.getAttribute("aria-sort")).toBeNull();

    await user.click(nameSortBtn);
    expect(nameHeader?.getAttribute("aria-sort")).toBe("ascending");

    await user.click(nameSortBtn);
    expect(nameHeader?.getAttribute("aria-sort")).toBe("descending");
  });

  it("creates a customer with role and inline product, then opens CustomerDrawer with timeline, quote composer, and hybrid save", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // Open create modal
    await user.click(document.getElementById("newCustomerBtn")!);
    const editDlg = document.getElementById("editDlg")!;
    expect(editDlg.hasAttribute("open")).toBe(true);

    // Fill name, role & add inline product
    const nameInput = within(editDlg).getByLabelText("שם מלא *");
    await user.type(nameInput, "רוני שחר");
    const roleInput = within(editDlg).getByLabelText("תפקיד");
    await user.type(roleInput, "רכזת קהילה");

    const inlineProdInput = within(editDlg).getByPlaceholderText("הוסף מוצר / מופע חדש…");
    await user.type(inlineProdInput, "סדנת קצב");
    await user.click(within(editDlg).getByRole("button", { name: "הוסף" }));

    expect(await within(editDlg).findByText("סדנת קצב")).toBeTruthy();

    // Submit create form
    await user.click(within(editDlg).getByRole("button", { name: "שמור" }));
    await waitFor(() => {
      expect(screen.getByText("3 לקוחות")).toBeTruthy();
    });

    // Open existing customer drawer by clicking on the customer name
    const table = screen.getByRole("table");
    await user.click(within(table).getByRole("button", { name: "דנה כהן" }));
    const drawer = document.getElementById("customerDrawer")!;
    expect(drawer.hasAttribute("open")).toBe(true);
    expect(within(drawer).getByText("מנהלת תרבות · מתנ״ס גילה")).toBeTruthy();

    // Unified timeline shows email (with expandable body) and system status change
    expect(await within(drawer).findByText("הצעה לשירה בציבור")).toBeTruthy();
    expect(within(drawer).getByText('סטטוס שונה מ-"חדש" ל-"לקוח חם"')).toBeTruthy();
    await user.click(within(drawer).getByRole("button", { name: "הצג תוכן מלא" }));
    expect(within(drawer).getByRole("button", { name: "הסתר תוכן" })).toBeTruthy();

    // Add a quote activity with ILS amount + next contact date
    await user.click(within(drawer).getByRole("button", { name: "הצעת מחיר" }));
    await user.type(within(drawer).getByLabelText("תוכן הפעילות"), "הצעה למופע פורים");
    await user.type(within(drawer).getByPlaceholderText("למשל 3500"), "4500");
    await user.click(within(drawer).getByRole("button", { name: "הוסף לציר הזמן" }));

    expect(await within(drawer).findByText("הצעה למופע פורים")).toBeTruthy();
    expect(within(drawer).getByText("₪4,500")).toBeTruthy();

    // Filter timeline by quotes
    await user.click(within(drawer).getByRole("button", { name: /הצעות מחיר/ }));
    expect(within(drawer).getByText("הצעה למופע פורים")).toBeTruthy();
    expect(within(drawer).queryByText("הצעה לשירה בציבור")).toBeNull();

    // Edit manual activity inline
    await user.click(within(drawer).getByRole("button", { name: /ערוך פעילות/ }));
    const editArea = within(drawer).getByLabelText("עריכת תוכן פעילות");
    await user.clear(editArea);
    await user.type(editArea, "הצעה מעודכנת לפורים");
    await user.click(within(drawer).getByRole("button", { name: "שמור" }));
    expect(await within(drawer).findByText("הצעה מעודכנת לפורים")).toBeTruthy();

    // Delete manual activity via ConfirmDialog
    await user.click(within(drawer).getByRole("button", { name: /מחק פעילות/ }));
    const confirmDlg = document.getElementById("confirmDlg")!;
    expect(confirmDlg.hasAttribute("open")).toBe(true);
    await user.click(within(confirmDlg).getByRole("button", { name: "מחק פעילות" }));
    await waitFor(() => {
      expect(within(drawer).queryByText("הצעה מעודכנת לפורים")).toBeNull();
    });

    // Hybrid save bar appears when editing profile details in the drawer
    const cityInput = within(drawer).getByLabelText("יישוב");
    await user.clear(cityInput);
    await user.type(cityInput, "תל אביב");
    expect(within(drawer).getByText("יש שינויים שלא נשמרו")).toBeTruthy();
    await user.click(within(drawer).getByRole("button", { name: "שמור שינויים" }));
    await waitFor(() => {
      expect(within(drawer).queryByText("יש שינויים שלא נשמרו")).toBeNull();
      expect(within(drawer).getByText("כל הפרטים שמורים")).toBeTruthy();
    });
  });

  it("opens settings dialog, switches tabs via keyboard, saves general settings, and auto-generates product keys", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    await user.click(document.getElementById("settingsBtn")!);
    const settingsDlg = document.getElementById("settingsDlg")!;
    expect(settingsDlg.hasAttribute("open")).toBe(true);

    // Update business name in General tab
    const bizInput = await within(settingsDlg).findByLabelText("שם העסק");
    await waitFor(() => {
      expect((bizInput as HTMLInputElement).value).toBe("הפקות מוזיקה");
    });
    await user.clear(bizInput);
    await user.type(bizInput, "סטודיו חדש");
    await user.click(within(settingsDlg).getByRole("button", { name: "שמור הגדרות כלליות" }));

    await waitFor(() => {
      expect(document.getElementById("bizName")?.textContent).toBe("סטודיו חדש");
    });

    // Navigate to Statuses tab with RTL ArrowLeft key
    const generalTab = within(settingsDlg).getByRole("tab", { name: "כללי ותבניות" });
    generalTab.focus();
    await user.keyboard("{ArrowLeft}");
    const statusesTab = within(settingsDlg).getByRole("tab", { name: "סטטוסים" });
    expect(statusesTab.getAttribute("aria-selected")).toBe("true");

    // Add a new status
    const newStatusInput = within(settingsDlg).getByPlaceholderText(
      "שם סטטוס חדש (למשל: נשלחה הצעה)",
    );
    await user.type(newStatusInput, "נשלחה הצעה");
    await user.click(within(settingsDlg).getByRole("button", { name: "הוסף סטטוס" }));
    expect(await within(settingsDlg).findByDisplayValue("נשלחה הצעה")).toBeTruthy();

    // Switch to Products tab and create a product without typing an English system key
    await user.click(within(settingsDlg).getByRole("tab", { name: "מוצרים וקישורים" }));
    await user.click(within(settingsDlg).getByRole("button", { name: "מוצר חדש" }));
    await user.type(within(settingsDlg).getByLabelText("שם מוצר לתצוגה"), "הופעה אקוסטית");
    await user.type(within(settingsDlg).getByLabelText("נושא מייל הצעה"), "הצעה להופעה אקוסטית");
    await user.click(within(settingsDlg).getByRole("button", { name: "שמור מוצר" }));

    await waitFor(() => {
      const prodPut = fetchMock.mock.calls.find(
        ([u, init]) =>
          typeof u === "string" &&
          /^\/api\/settings\/products\/prod_[a-z0-9]+$/.test(u) &&
          init?.method === "PUT",
      );
      expect(prodPut).toBeTruthy();
    });
  });

  it("imports customers from Google URL through all 3 wizard steps", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    await user.click(document.getElementById("importBtn")!);
    const importDlg = document.getElementById("importDlg")!;
    expect(importDlg.hasAttribute("open")).toBe(true);

    // Step 1: submit URL
    const urlInput = within(importDlg).getByPlaceholderText(
      "https://docs.google.com/spreadsheets/d/…",
    );
    await user.type(urlInput, "https://docs.google.com/spreadsheets/d/abc/edit");
    await user.click(within(importDlg).getByRole("button", { name: "טען" }));

    // Step 2: review table & commit
    expect(await within(importDlg).findByText("נועה ישראלי")).toBeTruthy();
    const commitBtn = within(importDlg).getByRole("button", { name: "המר וצור 1 כרטיסי לקוח" });
    await user.click(commitBtn);

    // Step 3: summary
    expect(await within(importDlg).findByText("כרטיסים חדשים")).toBeTruthy();
    expect(within(importDlg).getByText("שירה בציבור: 1")).toBeTruthy();
  });

  it("shows inline retry card and alert toast on initial load error, then recovers", async () => {
    const user = userEvent.setup();
    let failFirst = true;
    const baseFetch = fetchMock;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "/api/state" && failFirst) {
          failFirst = false;
          return jsonResponse({ error: "כשל זמני בשרת" }, 500);
        }
        return baseFetch(input, init);
      }),
    );

    render(<App />);

    expect(await screen.findByText("לא הצלחנו לטעון את רשימת הלקוחות")).toBeTruthy();
    const alertToast = document.getElementById("toast")!;
    expect(alertToast.getAttribute("role")).toBe("alert");
    expect(alertToast.classList.contains("toast-error")).toBe(true);
    expect(alertToast.textContent).toContain("כשל זמני בשרת");
    await user.click(within(alertToast).getByRole("button", { name: "סגור הודעה" }));

    await user.click(screen.getByRole("button", { name: "נסה שוב" }));
    expect(await screen.findByText("הפקות מוזיקה")).toBeTruthy();
  });

  it("opens email preview before sending and confirms before running followups", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    const table = screen.getByRole("table");
    await user.click(within(table).getByRole("button", { name: "שלח מייל ל-דנה כהן" }));

    const previewDlg = document.getElementById("emailPreviewDlg")!;
    expect(previewDlg.hasAttribute("open")).toBe(true);
    const subjectInput = await within(previewDlg).findByLabelText("נושא המייל");
    await user.clear(subjectInput);
    await user.type(subjectInput, "הצעה מותאמת לדנה");
    await user.click(within(previewDlg).getByRole("button", { name: "שלח (מצב הדגמה)" }));

    await waitFor(() => {
      const emailCall = fetchMock.mock.calls.find(
        ([u, init]) => u === "/api/customers/1/email" && init?.method === "POST",
      );
      expect(emailCall).toBeTruthy();
      expect(JSON.parse(String(emailCall?.[1]?.body))).toMatchObject({
        subject: "הצעה מותאמת לדנה",
      });
    });

    // Trigger followups requires confirmation first
    await user.click(document.getElementById("runNow")!);
    const confirmDlg = document.getElementById("confirmDlg")!;
    expect(confirmDlg.hasAttribute("open")).toBe(true);
    await user.click(within(confirmDlg).getByRole("button", { name: "בדוק עכשיו" }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([u, init]) => u === "/api/run-followups" && init?.method === "POST"),
      ).toBe(true);
    });
  });

  it("refreshes drawer timeline after WhatsApp, guards unsaved drafts, cancels edit on Escape, and resets empty search", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("open", vi.fn(() => ({ location: { href: "" }, close: vi.fn() })));
    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // Empty state reset CTA inside filtered empty state
    const searchInput = screen.getByPlaceholderText("חיפוש שם, טלפון, מייל, יישוב…");
    await user.type(searchInput, "אין_התאמה_כזו");
    const table = screen.getByRole("table");
    await user.click(within(table).getByRole("button", { name: "הצג את כל הלקוחות" }));
    expect(screen.getByText("2 לקוחות")).toBeTruthy();

    // Open drawer for דנה כהן
    await user.click(within(table).getByRole("button", { name: "דנה כהן" }));
    const drawer = document.getElementById("customerDrawer")!;
    expect(await within(drawer).findByText("הצעה לשירה בציבור")).toBeTruthy();

    // WhatsApp from drawer refreshes timeline
    const timelineCallsBefore = fetchMock.mock.calls.filter(
      ([u]) => u === "/api/customers/1/timeline",
    ).length;
    await user.click(within(drawer).getByRole("button", { name: "וואטסאפ" }));
    await waitFor(() => {
      const timelineCallsAfter = fetchMock.mock.calls.filter(
        ([u]) => u === "/api/customers/1/timeline",
      ).length;
      expect(timelineCallsAfter).toBeGreaterThan(timelineCallsBefore);
    });

    // Unsaved composer draft prompts before closing drawer
    const composerInput = within(drawer).getByLabelText("תוכן הפעילות");
    await user.type(composerInput, "טיוטת שיחה");
    await user.click(within(drawer).getByRole("button", { name: "סגור כרטיס לקוח" }));
    const confirmDlg = document.getElementById("confirmDlg")!;
    expect(confirmDlg.hasAttribute("open")).toBe(true);
    await user.click(within(confirmDlg).getByRole("button", { name: "חזור לכרטיס" }));
    expect(drawer.hasAttribute("open")).toBe(true);

    // Add note, open inline edit, and press Escape inside edit box -> closes edit only, keeps drawer open
    await user.click(within(drawer).getByRole("button", { name: "הוסף לציר הזמן" }));
    expect(await within(drawer).findByText("טיוטת שיחה")).toBeTruthy();

    const editBtns = within(drawer).getAllByRole("button", { name: /ערוך פעילות/ });
    await user.click(editBtns[0]!);
    const editBox = within(drawer).getByLabelText("עריכת תוכן פעילות");
    editBox.focus();
    await user.keyboard("{Escape}");
    expect(within(drawer).queryByLabelText("עריכת תוכן פעילות")).toBeNull();
    expect(drawer.hasAttribute("open")).toBe(true);
  });

  it("truncates multi-product rows in desktop table to 1 badge plus +N pill while mobile cards show all badges", async () => {
    state.config.products.duo = { title: "הופעת דואו" };
    state.customers[0] = makeCustomer({
      id: 1,
      full_name: "דנה כהן",
      role: "מנהלת תרבות ומפיקת אירועים",
      organization: "מתנ״ס מרכז הרצליה",
      status: "hot",
      products: ["sing_along", "band", "duo"],
      next_contact_date: "2020-01-01",
    });

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    const table = screen.getByRole("table");
    const firstRow = within(table).getAllByRole("row")[1]!;
    expect(within(firstRow).getByText("שירה בציבור")).toBeTruthy();
    expect(within(firstRow).queryByText("הופעת להקה")).toBeNull();

    const moreBadge = within(firstRow).getByText("+2");
    expect(moreBadge.getAttribute("dir")).toBe("ltr");
    expect(moreBadge.getAttribute("title")).toBe("הופעת להקה · הופעת דואו");
    expect(moreBadge.getAttribute("aria-label")).toBe("ועוד 2 מוצרים: הופעת להקה, הופעת דואו");

    const subMeta = firstRow.querySelector(".name-cell .sub-meta")!;
    expect(subMeta.getAttribute("title")).toBe("מנהלת תרבות ומפיקת אירועים · מתנ״ס מרכז הרצליה");

    const firstMobileCard = document.querySelector(".mobile-cards article")!;
    expect(within(firstMobileCard as HTMLElement).getByText("שירה בציבור")).toBeTruthy();
    expect(within(firstMobileCard as HTMLElement).getByText("הופעת להקה")).toBeTruthy();
    expect(within(firstMobileCard as HTMLElement).getByText("הופעת דואו")).toBeTruthy();
  });

  it("syncs workspace filters and drawer customer to URL and restores them on reload", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<App />);
    await screen.findByText("הפקות מוזיקה");

    const searchInput = screen.getByPlaceholderText("חיפוש שם, טלפון, מייל, יישוב…");
    await user.type(searchInput, "דנה");
    const table = screen.getByRole("table");
    await user.click(within(table).getByRole("button", { name: "דנה כהן" }));

    expect(window.location.search).toContain("customer=1");
    expect(window.location.search).toContain("q=");
    unmount();

    // Reload from saved URL params
    window.history.replaceState(null, "", "/?q=%D7%93%D7%A0%D7%94&status=hot&customer=1");
    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    expect((screen.getByPlaceholderText("חיפוש שם, טלפון, מייל, יישוב…") as HTMLInputElement).value).toBe(
      "דנה",
    );
    const drawer = document.getElementById("customerDrawer")!;
    await waitFor(() => {
      expect(drawer.hasAttribute("open")).toBe(true);
    });
    expect(within(drawer).getByRole("heading", { name: "דנה כהן" })).toBeTruthy();
  });

  it("persists timeline composer drafts in sessionStorage and supports clearing restored drafts", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<App />);
    await screen.findByText("הפקות מוזיקה");

    const table = screen.getByRole("table");
    await user.click(within(table).getByRole("button", { name: "דנה כהן" }));
    const drawer = document.getElementById("customerDrawer")!;
    const composerInput = within(drawer).getByLabelText("תוכן הפעילות");
    await user.type(composerInput, "טיוטה שנשמרת אוטומטית");

    expect(window.sessionStorage.getItem("crm:timeline-draft:1")).toContain(
      "טיוטה שנשמרת אוטומטית",
    );
    unmount();

    // Reload with drawer open -> restored banner + text present
    window.history.replaceState(null, "", "/?customer=1");
    render(<App />);
    await screen.findByText("הפקות מוזיקה");
    const reopenedDrawer = document.getElementById("customerDrawer")!;
    expect(await within(reopenedDrawer).findByText("שוחזרה טיוטה שמורה")).toBeTruthy();
    expect(
      (within(reopenedDrawer).getByLabelText("תוכן הפעילות") as HTMLTextAreaElement).value,
    ).toBe("טיוטה שנשמרת אוטומטית");

    await user.click(within(reopenedDrawer).getByRole("button", { name: "נקה טיוטה" }));
    expect(within(reopenedDrawer).queryByText("שוחזרה טיוטה שמורה")).toBeNull();
    expect(window.sessionStorage.getItem("crm:timeline-draft:1")).toBeNull();
  });

  it("navigates Next and Previous customers inside CustomerDrawer with dirty-change guard", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    const table = screen.getByRole("table");
    await user.click(within(table).getByRole("button", { name: "דנה כהן" }));
    const drawer = document.getElementById("customerDrawer")!;
    expect(within(drawer).getByText("1 / 2")).toBeTruthy();

    await user.click(within(drawer).getByRole("button", { name: "לקוח הבא" }));
    await waitFor(() => {
      expect(within(drawer).getByRole("heading", { name: "אורי לוי" })).toBeTruthy();
    });
    expect(within(drawer).getByText("2 / 2")).toBeTruthy();

    // Make dirty change then try navigating back
    const cityInput = within(drawer).getByLabelText("יישוב");
    await user.clear(cityInput);
    await user.type(cityInput, "חיפה");
    await user.click(within(drawer).getByRole("button", { name: "לקוח קודם" }));

    const confirmDlg = document.getElementById("confirmDlg")!;
    expect(confirmDlg.hasAttribute("open")).toBe(true);
    await user.click(within(confirmDlg).getByRole("button", { name: "המשך בלי לשמור" }));

    await waitFor(() => {
      expect(within(drawer).getByRole("heading", { name: "דנה כהן" })).toBeTruthy();
    });
  });

  it("shows 3-step Import stepper + needs-review filter CTA and live template previews in Settings", async () => {
    const user = userEvent.setup();
    const baseFetch = fetchMock;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "POST" && url === "/api/import/commit") {
          const resp: ImportCommitResponse = {
            created: 1,
            updated: 0,
            unchanged: 0,
            needs_review: 1,
            skipped: [],
            warnings: 0,
            by_product: { sing_along: 1 },
          };
          return jsonResponse(resp);
        }
        return baseFetch(input, init);
      }),
    );

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // Settings live previews
    await user.click(document.getElementById("settingsBtn")!);
    const settingsDlg = document.getElementById("settingsDlg")!;
    const waBox = await within(settingsDlg).findByLabelText("תבנית הודעת וואטסאפ");
    await waitFor(() => {
      expect((waBox as HTMLTextAreaElement).value).toBe("היי {first_name}");
    });
    await user.clear(waBox);
    await user.type(waBox, "שלום שלום ");
    await user.click(within(settingsDlg).getAllByRole("button", { name: "+ שם פרטי" })[0]!);
    const waPreview = within(settingsDlg).getByLabelText("תצוגה מקדימה להודעת וואטסאפ");
    expect(waPreview.textContent).toContain("שלום שלום דנה");

    await user.click(within(settingsDlg).getByRole("tab", { name: "מוצרים וקישורים" }));
    await user.selectOptions(within(settingsDlg).getByLabelText("בחר מוצר לעריכה"), "sing_along");
    const offerBody = within(settingsDlg).getByLabelText("תוכן מייל הצעה");
    await user.clear(offerBody);
    await user.type(offerBody, "הצעה למופע: ");
    await user.click(within(settingsDlg).getAllByRole("button", { name: "+ שם מלא" })[0]!);
    await user.type(offerBody, " - ");
    await user.click(within(settingsDlg).getAllByRole("button", { name: "+ שם המוצר" })[0]!);
    const offerPreview = within(settingsDlg).getByLabelText("תצוגה מקדימה למייל הצעה");
    expect(offerPreview.textContent).toContain("דנה כהן");
    expect(offerPreview.textContent).toContain("שירה בציבור");

    await user.click(within(settingsDlg).getByRole("button", { name: "סגור" }));
    const confirmDlg = document.getElementById("confirmDlg")!;
    if (confirmDlg.hasAttribute("open")) {
      await user.click(within(confirmDlg).getByRole("button", { name: "צא בלי לשמור" }));
    }

    // Import 3-step stepper + needs-review filter CTA
    await user.click(document.getElementById("importBtn")!);
    const importDlg = document.getElementById("importDlg")!;
    const stepper = within(importDlg).getByLabelText("שלבי הייבוא");
    expect(within(stepper).getByText("בחירת קובץ").closest("li")?.getAttribute("aria-current")).toBe(
      "step",
    );

    await user.type(
      within(importDlg).getByPlaceholderText("https://docs.google.com/spreadsheets/d/…"),
      "https://docs.google.com/spreadsheets/d/abc/edit",
    );
    await user.click(within(importDlg).getByRole("button", { name: "טען" }));
    expect(await within(importDlg).findByText("נועה ישראלי")).toBeTruthy();
    expect(within(stepper).getByText("בדיקה והתאמה").closest("li")?.getAttribute("aria-current")).toBe(
      "step",
    );

    await user.click(within(importDlg).getByRole("button", { name: "המר וצור 1 כרטיסי לקוח" }));
    expect(await within(importDlg).findByText("שירה בציבור: 1")).toBeTruthy();
    await user.click(within(importDlg).getByRole("button", { name: "הצג לקוחות שדורשים סיווג" }));

    expect(importDlg.hasAttribute("open")).toBe(false);
    expect((screen.getByPlaceholderText("חיפוש שם, טלפון, מייל, יישוב…") as HTMLInputElement).value).toBe(
      "דרוש סיווג ידני",
    );
  });

  it("renders the custom website icon image in the header instead of an inline SVG", async () => {
    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    const brandSlot = document.querySelector(".brand-icon")!;
    expect(brandSlot).toBeTruthy();
    expect(brandSlot.querySelector("svg")).toBeNull();

    const logoImg = brandSlot.querySelector("img");
    expect(logoImg).toBeTruthy();
    expect(logoImg?.getAttribute("src")).toBe("/icon-192.png");
    expect(logoImg?.getAttribute("alt")).toBe("");
    expect(logoImg?.getAttribute("width")).toBe("32");
    expect(logoImg?.getAttribute("height")).toBe("32");
  });

  it("keeps phone and email table cells aligned with RTL headers while isolating LTR values", async () => {
    state.customers.push(
      makeCustomer({
        id: 3,
        full_name: "מירב גבאי",
        organization: "מרכז יבור הרצליה",
        phone: "",
        email: "",
        city: "",
        next_contact_date: null,
      }),
    );

    render(<App />);
    const table = await screen.findByRole("table");
    const rows = within(table).getAllByRole("row");

    // Populated row: <td> inherits RTL alignment, inline values have dir="ltr"
    const populatedRow = rows.find((row) => row.textContent?.includes("דנה כהן"))!;
    const populatedCells = within(populatedRow).getAllByRole("cell");
    expect(populatedCells[1]!.getAttribute("dir")).toBeNull();
    expect(populatedCells[2]!.getAttribute("dir")).toBeNull();
    expect(within(populatedCells[1]!).getByText("052-7654321").getAttribute("dir")).toBe("ltr");
    expect(within(populatedCells[2]!).getByRole("link", { name: "dana@example.com" }).getAttribute("dir")).toBe("ltr");

    // Empty row: <td> inherits RTL alignment so all "—" fillers align uniformly under their headers
    const emptyRow = rows.find((row) => row.textContent?.includes("מירב גבאי"))!;
    const emptyCells = within(emptyRow).getAllByRole("cell");
    for (const colIdx of [1, 2, 3, 4]) {
      expect(emptyCells[colIdx]!.getAttribute("dir")).toBeNull();
      expect(emptyCells[colIdx]!.textContent).toBe("—");
    }
  });
});
