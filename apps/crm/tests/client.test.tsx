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
    await user.click(within(drawer).getByRole("button", { name: "ערוך פעילות" }));
    const editArea = within(drawer).getByLabelText("עריכת תוכן פעילות");
    await user.clear(editArea);
    await user.type(editArea, "הצעה מעודכנת לפורים");
    await user.click(within(drawer).getByRole("button", { name: "שמור" }));
    expect(await within(drawer).findByText("הצעה מעודכנת לפורים")).toBeTruthy();

    // Delete manual activity
    await user.click(within(drawer).getByRole("button", { name: "מחק פעילות" }));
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
    });
  });

  it("opens settings dialog, switches tabs via keyboard, and saves general settings", async () => {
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
});
