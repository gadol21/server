// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { App } from "../src/client/App.js";
import { normalizeTime24h } from "../src/client/components/PerformanceDialog.js";
import { PerformancesView } from "../src/client/components/PerformancesView.js";
import { localTodayIso } from "../src/client/dateUtils.js";
import { computeReminderSnoozeDate } from "../src/shared/paymentTerms.js";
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
  Performance,
  ProductConfig,
  SettingsResponse,
  StatusConfig,
  SumitReceiptRecord,
  WhatsappPreviewResponse,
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
    performances: [],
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
  let nextPerformanceId: number;
  let fetchMock: Mock<typeof fetch>;

  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    window.sessionStorage.clear();
    window.localStorage.clear();
    document.querySelector('meta[name="color-scheme"]')?.remove();
    state = makeInitialState();
    nextActivityId = 200;
    nextPerformanceId = 700;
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

    const snoozedRemindersCache = new Map<
      number,
      NonNullable<AppStateResponse["payment_reminders"]>
    >();

    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();

      if (method === "GET" && url === "/api/state") {
        return jsonResponse(state);
      }
      if (method === "POST" && url === "/api/notifications/read") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number };
        state = {
          ...state,
          notifications:
            body.id === undefined ? [] : state.notifications.filter((n) => n.id !== body.id),
        };
        return jsonResponse({ ok: true });
      }
      if (method === "POST" && url === "/api/run-followups") {
        return jsonResponse({ ok: true });
      }
      if (method === "POST" && url === "/api/calendar/sync") {
        let created = 0;
        const syncedAt = "2026-12-26T12:00:00";
        state = {
          ...state,
          performances: (state.performances ?? []).map((p) => {
            if (p.status !== "canceled" && !p.google_event_id) {
              created += 1;
              return { ...p, google_event_id: `evt_${p.id}`, google_synced_at: syncedAt };
            }
            return p;
          }),
        };
        const activeCount = (state.performances ?? []).filter((p) => p.status !== "canceled").length;
        return jsonResponse({
          created,
          updated: 0,
          deleted: 0,
          failed: 0,
          total_active: activeCount,
          synced_total: activeCount,
        });
      }
      if (method === "GET" && url.startsWith("/api/calendar/lesson-imports")) {
        return jsonResponse(state.pending_calendar_lessons ?? []);
      }
      if (method === "POST" && /^\/api\/calendar\/lesson-imports\/\d+\/approve$/.test(url)) {
        const importId = Number(url.split("/")[4]);
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          customer_id: number;
          product_key?: string | null;
          event_date: string;
          event_time: string;
          duration_minutes?: number;
          location?: string;
          price_ils?: number | null;
          notes?: string;
          create_recurring_weekly?: boolean;
          series_end_date?: string | null;
        };
        const customer = state.customers.find((c) => c.id === body.customer_id)!;
        const target = (state.pending_calendar_lessons ?? []).find((x) => x.id === importId)!;
        const createdPerf: Performance = {
          id: 950 + importId,
          customer_id: customer.id,
          customer_name: customer.full_name,
          customer_organization: customer.organization,
          customer_phone: customer.phone,
          product_key: body.product_key ?? "vocal_lesson",
          event_kind: "lesson",
          event_date: body.event_date,
          event_time: body.event_time,
          duration_minutes: body.duration_minutes ?? 45,
          location: body.location ?? "",
          price_ils: body.price_ils ?? null,
          status: "scheduled",
          notes: body.notes ?? "",
          google_event_id: target.google_event_id,
          google_synced_at: "2026-12-28T10:00:00",
          reminder_sent_at: null,
          thank_you_sent_at: null,
          skip_automations: false,
          payment_status: "unpaid",
          payment_source: "none",
          created_at: "2026-12-28T10:00:00",
          updated_at: null,
        };
        const updatedRecord = {
          ...target,
          status: "approved_created" as const,
          missing_fields: [],
          error_message: "",
          created_performance_id: createdPerf.id,
          matched_customer_id: customer.id,
          resolved_at: "2026-12-28T10:00:00",
        };
        state = {
          ...state,
          performances: [...(state.performances ?? []), createdPerf],
          pending_calendar_lessons: (state.pending_calendar_lessons ?? []).filter(
            (x) => x.id !== importId,
          ),
          notifications: state.notifications.filter((n) => n.id !== target.notification_id),
        };
        return jsonResponse({
          import_record: updatedRecord,
          performance: createdPerf,
          ...(body.create_recurring_weekly ? { performances_created: 4 } : {}),
          customer,
        });
      }
      if (method === "POST" && /^\/api\/calendar\/lesson-imports\/\d+\/dismiss$/.test(url)) {
        const importId = Number(url.split("/")[4]);
        const target = (state.pending_calendar_lessons ?? []).find((x) => x.id === importId)!;
        const updatedRecord = {
          ...target,
          status: "dismissed" as const,
          resolved_at: "2026-12-28T10:00:00",
        };
        state = {
          ...state,
          pending_calendar_lessons: (state.pending_calendar_lessons ?? []).filter(
            (x) => x.id !== importId,
          ),
          notifications: state.notifications.filter((n) => n.id !== target.notification_id),
        };
        return jsonResponse(updatedRecord);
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
          ...(state.performances ?? [])
            .filter((p) => p.customer_id === id)
            .map((performance): CustomerTimelineItem => ({
              item_type: "performance",
              timestamp: `${performance.event_date}T${performance.event_time ?? "00:00"}:00`,
              performance,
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
      if (method === "GET" && /^\/api\/customers\/\d+\/whatsapp-preview(\?.*)?$/.test(url)) {
        const parsed = new URL(url, "http://localhost");
        const id = Number(parsed.pathname.split("/")[3]);
        const cust = state.customers.find((c) => c.id === id);
        if (!cust || !cust.phone) {
          return jsonResponse({ error: "ללקוח הזה אין מספר טלפון – הוסף אותו בעריכה" }, 400);
        }
        const options = cust.products
          .filter((k) => k !== "general")
          .map((key) => ({ key, title: state.config.products[key]?.title ?? key }));
        const reqKey = parsed.searchParams.get("product_key");
        const selectedKey =
          reqKey && state.config.products[reqKey]
            ? reqKey
            : options[0]?.key ?? "sing_along";
        const selectedTitle = state.config.products[selectedKey]?.title ?? selectedKey;
        const digits = `972${cust.phone.replace(/\D/g, "").replace(/^0/, "")}`;
        const text = `היי ${cust.full_name}, פרטים על ${selectedTitle}`;
        const resp: WhatsappPreviewResponse = {
          customer_id: cust.id,
          customer_name: cust.full_name,
          phone: cust.phone,
          phone_digits: digits,
          text,
          url: `https://wa.me/${digits}?text=${encodeURIComponent(text)}`,
          product_key: selectedKey,
          product_options: options,
        };
        return jsonResponse(resp);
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
            products: {
              ...state.config.products,
              [saved.key]: {
                title: saved.title,
                kind: saved.kind,
                default_duration_minutes: saved.default_duration_minutes,
                default_price_ils: saved.default_price_ils,
                payment_link: saved.payment_link,
                payment_links_by_duration: saved.payment_links_by_duration,
              },
            },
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
      if (method === "GET" && url.startsWith("/api/performances")) {
        return jsonResponse(state.performances ?? []);
      }
      if (method === "POST" && /^\/api\/payment-reminders\/\d+\/sent$/.test(url)) {
        const perfId = Number(url.split("/")[3]);
        state = {
          ...state,
          payment_reminders: (state.payment_reminders ?? []).filter(
            (r) => r.performance_id !== perfId,
          ),
        };
        return jsonResponse({ ok: true });
      }
      if (method === "POST" && /^\/api\/payment-reminders\/\d+\/snooze$/.test(url)) {
        const perfId = Number(url.split("/")[3]);
        const body = JSON.parse(String(init?.body ?? "{}")) as { until?: string | null };
        const until = body.until ?? null;
        const target = (state.performances ?? []).find((p) => p.id === perfId);
        const updated: Performance | null = target
          ? { ...target, payment_reminder_snoozed_until: until }
          : null;
        if (updated) {
          state = {
            ...state,
            performances: (state.performances ?? []).map((p) => (p.id === perfId ? updated : p)),
          };
        }
        if (until) {
          const removed = (state.payment_reminders ?? []).filter(
            (r) => r.performance_id === perfId,
          );
          if (removed.length > 0) {
            snoozedRemindersCache.set(perfId, removed);
          }
          state = {
            ...state,
            payment_reminders: (state.payment_reminders ?? []).filter(
              (r) => r.performance_id !== perfId,
            ),
          };
        } else {
          const restored = snoozedRemindersCache.get(perfId);
          if (restored && restored.length > 0) {
            snoozedRemindersCache.delete(perfId);
            state = {
              ...state,
              payment_reminders: [...(state.payment_reminders ?? []), ...restored],
            };
          }
        }
        return jsonResponse(
          updated ?? { id: perfId, payment_reminder_snoozed_until: until },
        );
      }
      if (method === "PUT" && /^\/api\/performances\/\d+\/payment$/.test(url)) {
        const perfId = Number(url.split("/")[3]);
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          payment_status?: "unpaid" | "paid";
          payment_source?: "none" | "sumit" | "manual" | "manual_cash" | "bundle";
        };
        const target = (state.performances ?? []).find((p) => p.id === perfId);
        if (!target) {
          return jsonResponse({ error: "not found" }, 404);
        }
        const updated: Performance = {
          ...target,
          payment_status: body.payment_status ?? target.payment_status,
          payment_source: body.payment_source ?? target.payment_source,
        };
        state = {
          ...state,
          performances: (state.performances ?? []).map((p) => (p.id === perfId ? updated : p)),
        };
        return jsonResponse(updated);
      }
      if (method === "PUT" && /^\/api\/performances\/\d+\/installments\/\d+\/payment$/.test(url)) {
        const parts = url.split("/");
        const perfId = Number(parts[3]);
        const instId = Number(parts[5]);
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          payment_status?: "unpaid" | "paid";
          payment_source?: "none" | "sumit" | "manual" | "manual_cash" | "bundle";
        };
        const target = (state.performances ?? []).find((p) => p.id === perfId);
        if (!target) {
          return jsonResponse({ error: "not found" }, 404);
        }
        const nextInstallments = (target.payment_installments ?? []).map((inst) =>
          inst.id === instId
            ? {
                ...inst,
                payment_status: body.payment_status ?? inst.payment_status,
                payment_source: body.payment_source ?? inst.payment_source,
                paid_at: body.payment_status === "paid" ? "2026-06-02" : null,
              }
            : inst,
        );
        const allPaid =
          nextInstallments.length > 0 &&
          nextInstallments.every((i) => i.payment_status === "paid");
        const updated: Performance = {
          ...target,
          payment_installments: nextInstallments,
          payment_status: allPaid ? "paid" : "unpaid",
          payment_source: allPaid ? body.payment_source ?? "manual" : "none",
          paid_at: allPaid ? "2026-06-02" : null,
        };
        state = {
          ...state,
          performances: (state.performances ?? []).map((p) => (p.id === perfId ? updated : p)),
        };
        return jsonResponse(updated);
      }
      if (method === "GET" && url === "/api/sumit/receipts") {
        return jsonResponse(state.pending_sumit_receipts ?? []);
      }
      if (method === "POST" && /^\/api\/sumit\/receipts\/\d+\/resolve$/.test(url)) {
        const docId = Number(url.split("/")[4]);
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          action?: string;
          customer_id?: number | null;
          performance_ids?: number[];
        };
        const target = (state.pending_sumit_receipts ?? []).find((r) => r.doc_id === docId);
        if (!target) {
          return jsonResponse({ error: "not found" }, 404);
        }
        const perfIds = body.performance_ids ?? [];
        const updated = {
          ...target,
          status:
            body.action === "ignore"
              ? ("ignored" as const)
              : body.action === "append_sheet"
                ? ("appended_to_sheet" as const)
                : ("approved" as const),
          matched_customer_id: body.customer_id ?? target.matched_customer_id,
          matched_performance_ids: perfIds,
          resolution_action: (body.action as SumitReceiptRecord["resolution_action"]) ?? null,
        };
        state = {
          ...state,
          pending_sumit_receipts: (state.pending_sumit_receipts ?? []).map((r) =>
            r.doc_id === docId ? updated : r,
          ),
          performances: (state.performances ?? []).map((p) =>
            perfIds.includes(p.id)
              ? { ...p, payment_status: "paid" as const, payment_source: "sumit" as const, sumit_doc_id: docId }
              : p,
          ),
        };
        return jsonResponse(updated);
      }
      if (method === "POST" && /^\/api\/sumit\/receipts\/\d+\/unassign$/.test(url)) {
        const docId = Number(url.split("/")[4]);
        const target = (state.pending_sumit_receipts ?? []).find((r) => r.doc_id === docId);
        if (!target) {
          return jsonResponse({ error: "not found" }, 404);
        }
        const updated = {
          ...target,
          status: target.is_credit ? ("refund_notice" as const) : ("pending_review" as const),
          matched_customer_id: null,
          matched_performance_ids: [],
          resolution_action: null,
          resolution_note: "הוחזרה להמתנה מהיסטוריית הקבלות",
          resolved_at: null,
        };
        state = {
          ...state,
          pending_sumit_receipts: (state.pending_sumit_receipts ?? []).map((r) =>
            r.doc_id === docId ? updated : r,
          ),
          performances: (state.performances ?? []).map((p) =>
            p.sumit_doc_id === docId
              ? { ...p, payment_status: "unpaid" as const, payment_source: "none" as const, sumit_doc_id: null }
              : p,
          ),
        };
        return jsonResponse(updated);
      }
      if (method === "POST" && /^\/api\/sumit\/receipts\/\d+\/reassign$/.test(url)) {
        const docId = Number(url.split("/")[4]);
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          action?: string;
          customer_id?: number | null;
          performance_ids?: number[];
        };
        const target = (state.pending_sumit_receipts ?? []).find((r) => r.doc_id === docId);
        if (!target) {
          return jsonResponse({ error: "not found" }, 404);
        }
        const perfIds = body.performance_ids ?? [];
        const updated = {
          ...target,
          status:
            body.action === "ignore"
              ? ("ignored" as const)
              : body.action === "append_sheet"
                ? ("appended_to_sheet" as const)
                : ("approved" as const),
          matched_customer_id: body.customer_id ?? target.matched_customer_id,
          matched_performance_ids: perfIds,
          resolution_action: (body.action as SumitReceiptRecord["resolution_action"]) ?? null,
          resolution_note: "הותאם ואושר ידנית",
        };
        state = {
          ...state,
          pending_sumit_receipts: (state.pending_sumit_receipts ?? []).map((r) =>
            r.doc_id === docId ? updated : r,
          ),
          performances: (state.performances ?? []).map((p) => {
            if (perfIds.includes(p.id)) {
              return {
                ...p,
                payment_status: "paid" as const,
                payment_source: "sumit" as const,
                sumit_doc_id: docId,
              };
            }
            if (p.sumit_doc_id === docId) {
              return {
                ...p,
                payment_status: "unpaid" as const,
                payment_source: "none" as const,
                sumit_doc_id: null,
              };
            }
            return p;
          }),
        };
        return jsonResponse(updated);
      }
      if (method === "POST" && url === "/api/sumit/receipts/manual/suggest") {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          doc_date: string;
          amount_ils: number;
          customer_id?: number | null;
        };
        const matchingPast = (state.performances ?? [])
          .filter(
            (p) =>
              p.status !== "canceled" &&
              (p.payment_status ?? "unpaid") === "unpaid" &&
              (!body.customer_id || p.customer_id === body.customer_id) &&
              p.event_date <= body.doc_date,
          )
          .sort((a, b) => a.event_date.localeCompare(b.event_date));
        const sum = matchingPast.reduce((acc, p) => acc + (p.price_ils ?? 0), 0);
        if (matchingPast.length > 0 && Math.abs(sum - body.amount_ils) <= 0.5) {
          return jsonResponse({
            source: "deterministic",
            suggestion: {
              action: "match_events",
              customer_id: matchingPast[0]!.customer_id,
              performance_ids: matchingPast.map((p) => p.id),
              bundle_lesson_count: null,
              confidence: "high",
              reason: `נמצאו ${matchingPast.length} מפגשים פתוחים עד תאריך הקבלה שסכומם תואם בדיוק לסכום הקבלה (₪${body.amount_ils})`,
            },
          });
        }
        if (matchingPast.length > 0) {
          return jsonResponse({
            source: "ai",
            suggestion: {
              action: "match_events",
              customer_id: matchingPast[0]!.customer_id,
              performance_ids: matchingPast.map((p) => p.id),
              bundle_lesson_count: null,
              confidence: "high",
              reason: `הצעת AI: תשלום חודשי מוזל עבור ${matchingPast.length} מפגשים (₪${body.amount_ils})`,
            },
          });
        }
        return jsonResponse({ suggestion: null, source: "none" });
      }
      if (method === "POST" && url === "/api/sumit/receipts/manual") {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          doc_date: string;
          amount_ils: number;
          customer_id?: number | null;
          customer_name?: string;
          doc_number?: number | null;
          payment_method?: SumitReceiptRecord["payment_method"];
          description?: string;
          action?: string;
          performance_ids?: number[];
          bundle_lesson_count?: number | null;
          sheet_title?: string;
        };
        const existingManualIds = (state.pending_sumit_receipts ?? [])
          .map((r) => r.doc_id)
          .filter((id) => id >= 900_000_000_000_000);
        const nextDocId = Math.max(900_000_000_000_000, ...existingManualIds) + 1;
        const perfIds = body.performance_ids ?? [];
        const status: SumitReceiptRecord["status"] =
          body.action === "pending"
            ? "pending_review"
            : body.action === "append_sheet"
              ? "appended_to_sheet"
              : "approved";
        const created: SumitReceiptRecord = {
          doc_id: nextDocId,
          doc_number: body.doc_number ?? null,
          doc_date: body.doc_date,
          customer_name: body.customer_name || "לקוח ידני",
          customer_phone: null,
          customer_email: null,
          description: body.description ?? "",
          total_agorot: Math.round(body.amount_ils * 100),
          doc_type: 2,
          is_credit: false,
          items: body.description ? [{ name: body.description, quantity: 1, total: body.amount_ils }] : [],
          source: "manual",
          payment_method: body.payment_method ?? "cash",
          status,
          matched_customer_id: body.customer_id ?? null,
          matched_performance_ids: perfIds,
          ai_suggestion: null,
          resolution_note:
            status === "pending_review"
              ? "קבלה ידנית – ממתינה לשיוך"
              : status === "appended_to_sheet"
                ? "נוסף כשורה חדשה באקסל הכנסות"
                : "הותאם ואושר ידנית",
          resolution_action:
            body.action && body.action !== "pending"
              ? (body.action as SumitReceiptRecord["resolution_action"])
              : null,
          bundle_lesson_count: body.action === "prepaid_bundle" ? body.bundle_lesson_count ?? 1 : null,
          sheet_synced_at: status === "pending_review" ? null : "2026-12-29T10:00:00",
          created_at: "2026-12-29T10:00:00",
          resolved_at: status === "pending_review" ? null : "2026-12-29T10:00:00",
        };
        const paySource = body.payment_method === "cash" ? ("manual_cash" as const) : ("manual" as const);
        state = {
          ...state,
          pending_sumit_receipts: [created, ...(state.pending_sumit_receipts ?? [])],
          performances: (state.performances ?? []).map((p) =>
            perfIds.includes(p.id)
              ? {
                  ...p,
                  payment_status: "paid" as const,
                  payment_source: body.action === "prepaid_bundle" ? ("bundle" as const) : paySource,
                  paid_at: body.doc_date,
                  sumit_doc_id: nextDocId,
                  sumit_doc_number: body.doc_number ?? null,
                }
              : p,
          ),
        };
        return jsonResponse(created, 201);
      }
      if (method === "DELETE" && /^\/api\/sumit\/receipts\/\d+$/.test(url)) {
        const docId = Number(url.split("/")[4]);
        state = {
          ...state,
          pending_sumit_receipts: (state.pending_sumit_receipts ?? []).filter((r) => r.doc_id !== docId),
          performances: (state.performances ?? []).map((p) =>
            p.sumit_doc_id === docId
              ? {
                  ...p,
                  payment_status: "unpaid" as const,
                  payment_source: "none" as const,
                  paid_at: null,
                  sumit_doc_id: null,
                  sumit_doc_number: null,
                }
              : p,
          ),
        };
        return jsonResponse({ deleted: true, doc_id: docId });
      }
      if (method === "POST" && url === "/api/performances") {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          customer_id: number;
          event_kind?: Performance["event_kind"];
          event_date: string;
          event_time?: string | null;
          duration_minutes?: number;
          product_key?: string | null;
          location?: string;
          price_ils?: number | null;
          status?: Performance["status"];
          notes?: string;
          activate_customer?: boolean;
          payment_reminders_enabled?: boolean;
          payment_reminder_before_enabled?: boolean;
          payment_reminder_after_enabled?: boolean;
          settle_sumit_doc_id?: number | null;
        };
        let targetCustomer = state.customers.find((c) => c.id === body.customer_id)!;
        if (body.activate_customer) {
          const hasActive = state.config.statuses.some((s) => s.key === "active");
          targetCustomer = {
            ...targetCustomer,
            status: hasActive ? "active" : targetCustomer.status,
            followup_due_at: null,
          };
          state = {
            ...state,
            customers: state.customers.map((c) => (c.id === targetCustomer.id ? targetCustomer : c)),
          };
        }
        const pendingToSettle =
          typeof body.settle_sumit_doc_id === "number"
            ? (state.pending_sumit_receipts ?? []).find(
                (r) => r.doc_id === body.settle_sumit_doc_id,
              ) ?? null
            : null;
        const createdPerf: Performance = {
          id: nextPerformanceId++,
          customer_id: targetCustomer.id,
          customer_name: targetCustomer.full_name,
          customer_phone: targetCustomer.phone,
          customer_organization: targetCustomer.organization,
          event_kind: body.event_kind ?? "performance",
          event_date: body.event_date,
          event_time: body.event_time ?? null,
          duration_minutes: body.duration_minutes ?? 60,
          product_key: body.product_key ?? null,
          location: body.location ?? "",
          price_ils: body.price_ils ?? null,
          status: body.status ?? "scheduled",
          notes: body.notes ?? "",
          google_event_id: null,
          google_synced_at: null,
          reminder_sent_at: null,
          thank_you_sent_at: null,
          skip_automations: false,
          payment_status: pendingToSettle ? "paid" : "unpaid",
          payment_source: pendingToSettle ? "sumit" : "none",
          paid_at: pendingToSettle ? pendingToSettle.doc_date : null,
          sumit_doc_id: pendingToSettle ? pendingToSettle.doc_id : null,
          sumit_doc_number: pendingToSettle ? pendingToSettle.doc_number : null,
          payment_reminders_enabled: body.payment_reminders_enabled,
          payment_reminder_before_enabled: body.payment_reminder_before_enabled,
          payment_reminder_after_enabled: body.payment_reminder_after_enabled,
          created_at: "2026-12-15T12:00:00",
          updated_at: null,
        };
        const settledReceipt = pendingToSettle
          ? {
              ...pendingToSettle,
              status: "approved" as const,
              matched_customer_id: targetCustomer.id,
              matched_performance_ids: [createdPerf.id],
              resolution_note: "שויך ושולם בעת קביעת שיעור",
              resolved_at: "2026-12-15T12:00:00",
            }
          : undefined;
        state = {
          ...state,
          performances: [...(state.performances ?? []), createdPerf],
          pending_sumit_receipts: pendingToSettle
            ? (state.pending_sumit_receipts ?? []).filter(
                (r) => r.doc_id !== pendingToSettle.doc_id,
              )
            : state.pending_sumit_receipts,
        };
        return jsonResponse(
          {
            performance: createdPerf,
            customer: targetCustomer,
            ...(settledReceipt ? { settled_receipt: settledReceipt } : {}),
          },
          201,
        );
      }
      if (method === "PUT" && /^\/api\/performances\/\d+$/.test(url)) {
        const perfId = Number(url.split("/").pop());
        const body = JSON.parse(String(init?.body ?? "{}")) as Partial<Performance>;
        let updatedPerf: Performance | undefined;
        state = {
          ...state,
          performances: (state.performances ?? []).map((p) => {
            if (p.id !== perfId) return p;
            updatedPerf = { ...p, ...body, updated_at: "2026-12-15T12:10:00" };
            return updatedPerf;
          }),
        };
        return jsonResponse(updatedPerf ?? {});
      }
      if (method === "DELETE" && /^\/api\/performances\/\d+$/.test(url)) {
        const perfId = Number(url.split("/").pop());
        state = {
          ...state,
          performances: (state.performances ?? []).filter((p) => p.id !== perfId),
        };
        return jsonResponse({ ok: true });
      }
      if (method === "POST" && url === "/api/recurring-series") {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          customer_id: number;
          product_key?: string | null;
          start_date: string;
          end_date?: string | null;
          interval_weeks?: 1 | 2;
          event_time?: string | null;
          duration_minutes?: number;
          location?: string;
          price_ils?: number | null;
          notes?: string;
        };
        const cust = state.customers.find((c) => c.id === body.customer_id);
        const seriesId = 900 + (state.recurring_series?.length ?? 0) + 1;
        const intervalWeeks: 1 | 2 = body.interval_weeks === 2 ? 2 : 1;
        const [y, m, d] = body.start_date.split("-").map(Number);
        const weekday = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
        const series = {
          id: seriesId,
          customer_id: body.customer_id,
          customer_name: cust?.full_name ?? "",
          product_key: body.product_key ?? "vocal_lesson",
          weekday,
          interval_weeks: intervalWeeks,
          event_time: body.event_time ?? null,
          duration_minutes: body.duration_minutes ?? 45,
          location: body.location ?? "",
          price_ils: body.price_ils ?? null,
          start_date: body.start_date,
          end_date: body.end_date ?? null,
          notes: body.notes ?? "",
          payment_reminders_enabled: true,
          active: true,
          created_at: "2026-12-15T12:00:00",
          updated_at: null,
        };
        const perf: Performance = {
          id: 9000 + seriesId,
          customer_id: body.customer_id,
          customer_name: cust?.full_name ?? "",
          customer_organization: cust?.organization ?? "",
          customer_phone: cust?.phone ?? "",
          product_key: series.product_key,
          event_kind: "lesson",
          event_date: body.start_date,
          event_time: series.event_time,
          duration_minutes: series.duration_minutes,
          location: series.location,
          price_ils: series.price_ils,
          status: "scheduled",
          notes: series.notes,
          google_event_id: null,
          google_synced_at: null,
          reminder_sent_at: null,
          thank_you_sent_at: null,
          skip_automations: false,
          series_id: seriesId,
          series_original_date: body.start_date,
          series_exception: false,
          payment_status: "unpaid",
          payment_source: "none",
          created_at: "2026-12-15T12:00:00",
          updated_at: null,
        };
        state = {
          ...state,
          recurring_series: [...(state.recurring_series ?? []), series],
          performances: [...(state.performances ?? []), perf],
        };
        return jsonResponse({ series, performances: [perf], customer: cust ?? state.customers[0] }, 201);
      }
      if (method === "PUT" && /^\/api\/recurring-series\/\d+\/from-date$/.test(url)) {
        const seriesId = Number(url.split("/")[3]);
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          interval_weeks?: 1 | 2;
          event_time?: string | null;
          price_ils?: number | null;
        };
        let updatedSeries = (state.recurring_series ?? []).find((s) => s.id === seriesId);
        if (updatedSeries) {
          updatedSeries = {
            ...updatedSeries,
            ...(body.interval_weeks !== undefined ? { interval_weeks: body.interval_weeks } : {}),
            ...(body.event_time !== undefined ? { event_time: body.event_time } : {}),
            ...(body.price_ils !== undefined ? { price_ils: body.price_ils } : {}),
          };
          state = {
            ...state,
            recurring_series: (state.recurring_series ?? []).map((s) =>
              s.id === seriesId ? updatedSeries! : s,
            ),
          };
        }
        return jsonResponse({
          series: updatedSeries ?? { id: seriesId, interval_weeks: body.interval_weeks ?? 1 },
          updatedCount: 1,
        });
      }
      if (method === "POST" && /^\/api\/recurring-series\/\d+\/cancel-from-date$/.test(url)) {
        const parts = url.split("/");
        const seriesId = Number(parts[3]);
        const body = JSON.parse(String(init?.body ?? "{}")) as { from_date: string };
        const toDelete = (state.performances ?? []).filter(
          (p) =>
            p.series_id === seriesId &&
            p.event_date >= body.from_date &&
            ((p.payment_status ?? "unpaid") === "unpaid" ||
              (p.payment_status === "paid" && p.payment_source === "bundle")),
        );
        const deletedIds = new Set(toDelete.map((p) => p.id));
        state = {
          ...state,
          performances: (state.performances ?? []).filter((p) => !deletedIds.has(p.id)),
        };
        return jsonResponse({
          series: {
            id: seriesId,
            customer_id: toDelete[0]?.customer_id ?? 1,
            customer_name: toDelete[0]?.customer_name ?? "",
            product_key: "vocal_lesson",
            weekday: 0,
            event_time: "17:00",
            duration_minutes: 45,
            location: "",
            price_ils: 200,
            start_date: body.from_date,
            end_date: body.from_date,
            notes: "",
            active: false,
            created_at: "2026-12-01T10:00:00",
            updated_at: "2026-12-15T12:15:00",
          },
          canceledCount: toDelete.length,
          refundedCredits: 0,
        });
      }
      return jsonResponse({ error: `Unhandled ${method} ${url}` }, 404);
    });

    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  async function openManageMenuItem(
    user: ReturnType<typeof userEvent.setup>,
    itemId: "importBtn" | "settingsBtn" | "helpBtn",
  ) {
    await user.click(document.getElementById("manageMenuBtn")!);
    await user.click(document.getElementById(itemId)!);
  }

  it("auto-defaults to Today tab when due items exist, supports 3-tab switching, search, sort, and alert dismissal", async () => {
    const user = userEvent.setup();
    state.config.statuses.push({ key: "irrelevant", label: "לא רלוונטי", sort_order: 2 });
    state.customers.push(
      makeCustomer({
        id: 3,
        full_name: "יונתן שמעוני",
        status: "irrelevant",
        next_contact_date: "2020-01-01",
      }),
    );

    render(<App />);

    expect(await screen.findByText("הפקות מוזיקה")).toBeTruthy();
    // Auto-defaults to Today tab because דנה כהן is overdue (irrelevant customer is excluded into Archive)
    expect(document.getElementById("tab-today")?.getAttribute("aria-selected")).toBe("true");
    expect(document.getElementById("workspaceHeading")?.textContent).toBe("תור להיום · 1");

    const agenda = screen.getByRole("region", { name: "רשימת לקוחות" });
    expect(within(agenda).getByRole("button", { name: "דנה כהן" })).toBeTruthy();
    expect(within(agenda).queryByRole("button", { name: "אורי לוי" })).toBeNull();

    // Open InboxSheet via header bell and dismiss alert
    const inboxBtn = document.getElementById("headerInboxBtn")!;
    expect(inboxBtn.textContent).toContain("1");
    await user.click(inboxBtn);
    const inboxDlg = document.getElementById("inboxSheetDialog")!;
    expect(within(inboxDlg).getByText("יש להתקשר לדנה כהן")).toBeTruthy();
    await user.click(within(inboxDlg).getByRole("button", { name: "הבנתי" }));
    await waitFor(() => {
      expect(within(inboxDlg).queryByText("יש להתקשר לדנה כהן")).toBeNull();
    });
    await user.click(within(inboxDlg).getByRole("button", { name: "סגור תיבת טיפול" }));

    // Switch to All active customers tab (Quiet Directory)
    await user.click(document.getElementById("tab-all")!);
    expect(document.getElementById("tab-all")?.getAttribute("aria-selected")).toBe("true");
    expect(document.getElementById("tab-all")?.textContent).toContain("2");
    const danaDirRow = document.querySelector('.directory-row[data-customer-id="1"]') as HTMLElement;
    expect(danaDirRow.querySelector(".status-pill.tone-hot")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "רשימת לקוחות" })).queryByRole("button", { name: "יונתן שמעוני" })).toBeNull();

    // Search filter
    const searchInput = document.getElementById("filterName") as HTMLInputElement;
    await user.type(searchInput, "רעננה");
    expect(screen.getByText("מציג 1 מתוך 2")).toBeTruthy();

    // Clear filter
    await user.click(document.getElementById("clearFiltersBtn")!);
    expect(document.querySelectorAll(".directory-row")).toHaveLength(2);

    // Sort by name ascending via More Filters popover sort select
    await user.click(document.getElementById("moreFiltersBtn")!);
    await user.selectOptions(document.getElementById("sortSelect")!, "full_name:asc");
    const rows = Array.from(document.querySelectorAll(".directory-row"));
    expect(rows[0]?.textContent).toContain("אורי לוי");

    // Archive tab contains irrelevant customer
    await user.click(document.getElementById("tab-archive")!);
    expect(document.getElementById("tab-archive")?.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: "יונתן שמעוני" })).toBeTruthy();
  });

  it("snoozes a due customer with 1 click, shows celebratory Today-complete empty state, and supports Toast Undo", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    const row = document.querySelector('.focus-card[data-customer-id="1"]') as HTMLElement;
    expect(row).toBeTruthy();

    await user.click(within(row).getByRole("button", { name: "דחה" }));
    await user.click(screen.getByRole("menuitem", { name: "דחה ב-3 ימים" }));

    // Last due customer snoozed -> celebratory Today-complete state + Undo toast
    expect(await screen.findByText("היום טופל במלואו!")).toBeTruthy();
    const toastEl = document.getElementById("toast")!;
    expect(toastEl.textContent).toContain("התזכורת לדנה כהן נדחתה ב-3 ימים");

    await user.click(within(toastEl).getByRole("button", { name: "בטל" }));
    await waitFor(() => {
      expect(screen.queryByText("היום טופל במלואו!")).toBeNull();
      expect(document.querySelector('.focus-card[data-customer-id="1"]')).toBeTruthy();
    });
  });

  it("creates a customer with quick capture + duplicate detection, then opens Read-First CustomerDrawer, logs quote, and edits profile", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // Open create modal
    await user.click(document.getElementById("newCustomerBtn")!);
    const editDlg = document.getElementById("editDlg")!;
    expect(editDlg.hasAttribute("open")).toBe(true);

    // Non-blocking duplicate phone detection banner
    await user.type(within(editDlg).getByLabelText("טלפון"), "052-7654321");
    expect(within(editDlg).getByText(/נמצא לקוח קיים עם פרט זה:/)).toBeTruthy();
    expect(within(editDlg).getByText("דנה כהן")).toBeTruthy();

    // Clear phone to a fresh one, fill name, role & add inline show
    await user.clear(within(editDlg).getByLabelText("טלפון"));
    await user.type(within(editDlg).getByLabelText("טלפון"), "050-9998877");
    await user.type(within(editDlg).getByLabelText("שם מלא *"), "רוני שחר");
    await user.type(within(editDlg).getByLabelText("תפקיד"), "רכזת קהילה");

    const inlineProdInput = within(editDlg).getByPlaceholderText("הוסף מופע / סדנה חדשה…");
    await user.type(inlineProdInput, "סדנת קצב");
    await user.click(within(editDlg).getByRole("button", { name: "הוסף" }));
    expect(await within(editDlg).findByText("סדנת קצב")).toBeTruthy();

    // Submit create form
    await user.click(within(editDlg).getByRole("button", { name: "שמור" }));
    await user.click(document.getElementById("tab-all")!);
    await waitFor(() => {
      expect(document.getElementById("tab-all")?.textContent).toContain("3");
      expect(screen.getByRole("button", { name: "רוני שחר" })).toBeTruthy();
    });

    // Open existing customer drawer in Read-First mode
    const agenda = screen.getByRole("region", { name: "רשימת לקוחות" });
    await user.click(within(agenda).getByRole("button", { name: "דנה כהן" }));
    const drawer = document.getElementById("customerDrawer")!;
    expect(drawer.hasAttribute("open")).toBe(true);
    expect(within(drawer).getByText("מנהלת תרבות · מתנ״ס גילה · ירושלים")).toBeTruthy();
    // Read-first mode: shows Copy buttons & Edit Profile CTA, no editable city input yet
    expect(within(drawer).queryByLabelText("יישוב")).toBeNull();
    expect(document.getElementById("editProfileBtn")).toBeTruthy();

    // Unified timeline shows email (with expandable body) and system status change
    expect(await within(drawer).findByText("הצעה לשירה בציבור")).toBeTruthy();
    expect(within(drawer).getByText('סטטוס שונה מ-"חדש" ל-"לקוח חם"')).toBeTruthy();
    await user.click(within(drawer).getByRole("button", { name: "הצג תוכן מלא" }));
    expect(within(drawer).getByRole("button", { name: "הסתר תוכן" })).toBeTruthy();

    // Add a quote activity with ILS amount
    await user.click(within(drawer).getByRole("button", { name: "הצעת מחיר" }));
    await user.type(within(drawer).getByLabelText("תוכן הפעילות"), "הצעה למופע פורים");
    await user.type(within(drawer).getByPlaceholderText("למשל 3500"), "4500");
    await user.click(within(drawer).getByRole("button", { name: "הוסף לציר הזמן" }));

    expect(await within(drawer).findByText("הצעה למופע פורים")).toBeTruthy();
    expect(within(drawer).getByText("₪4,500")).toBeTruthy();

    // Filter timeline by calls & notes (includes quotes, excludes emails)
    await user.click(within(drawer).getByRole("button", { name: /שיחות והערות/ }));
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

    // Click explicit "ערוך פרטים" -> edit city -> save -> returns to Read-First summary
    await user.click(document.getElementById("editProfileBtn")!);
    const cityInput = within(drawer).getByLabelText("יישוב");
    await user.clear(cityInput);
    await user.type(cityInput, "תל אביב");
    await user.click(within(drawer).getByRole("button", { name: "שמור שינויים" }));
    await waitFor(() => {
      expect(document.getElementById("editProfileBtn")).toBeTruthy();
      expect(within(drawer).getAllByText(/תל אביב/).length).toBeGreaterThan(0);
    });
  });

  it("cancels scheduled auto-email from the Drawer Next Step ribbon with 1 click", async () => {
    const user = userEvent.setup();
    state.customers[0] = makeCustomer({
      ...state.customers[0]!,
      followup_due_at: "2026-12-18T09:00:00",
    });

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    const agenda = screen.getByRole("region", { name: "רשימת לקוחות" });
    await user.click(within(agenda).getByRole("button", { name: "דנה כהן" }));
    const drawer = document.getElementById("customerDrawer")!;
    expect(within(drawer).getByText(/מייל מעקב:/)).toBeTruthy();

    await user.click(within(drawer).getByRole("button", { name: "בטל" }));
    await waitFor(() => {
      expect(within(drawer).queryByText(/מייל מעקב:/)).toBeNull();
    });
  });

  it("opens full-page settings via Manage menu, switches theme (light/dark/system), saves sections, and auto-generates show/lesson keys", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    await openManageMenuItem(user, "settingsBtn");
    const settingsPage = document.getElementById("settingsWorkspace")!;
    expect(settingsPage).toBeTruthy();

    // 3-state theme selector updates localStorage and meta[name="color-scheme"]
    await user.click(within(settingsPage).getByRole("button", { name: "כהה" }));
    expect(window.localStorage.getItem("color-scheme")).toBe("dark");
    expect(document.querySelector('meta[name="color-scheme"]')?.getAttribute("content")).toBe("dark");

    await user.click(within(settingsPage).getByRole("button", { name: "בהיר" }));
    expect(window.localStorage.getItem("color-scheme")).toBe("light");
    expect(document.querySelector('meta[name="color-scheme"]')?.getAttribute("content")).toBe("light");

    // Update business name in General & Display section
    const bizInput = await within(settingsPage).findByLabelText("שם העסק");
    await waitFor(() => {
      expect((bizInput as HTMLInputElement).value).toBe("הפקות מוזיקה");
    });
    await user.clear(bizInput);
    await user.type(bizInput, "סטודיו חדש");
    await user.click(within(settingsPage).getByRole("button", { name: "שמור הגדרות כלליות" }));

    await waitFor(() => {
      expect(document.getElementById("bizName")?.textContent).toBe("סטודיו חדש");
    });

    // Navigate to Statuses section via sidebar nav
    await user.click(document.getElementById("settingsNav-statuses")!);
    expect(document.getElementById("settingsNav-statuses")?.getAttribute("aria-current")).toBe("page");

    // Add a new status
    const newStatusInput = within(settingsPage).getByPlaceholderText(
      "שם סטטוס חדש (למשל: נשלחה הצעה)",
    );
    await user.type(newStatusInput, "נשלחה הצעה");
    await user.click(within(settingsPage).getByRole("button", { name: "הוסף סטטוס" }));
    expect(await within(settingsPage).findByDisplayValue("נשלחה הצעה")).toBeTruthy();

    // Switch to Shows & Lessons section and create a show across sub-tabs without typing an English system key
    await user.click(document.getElementById("settingsNav-products")!);
    await user.click(within(settingsPage).getByRole("button", { name: "שירות חדש" }));
    await user.type(within(settingsPage).getByLabelText("שם השירות לתצוגה"), "הופעה אקוסטית");
    await user.click(within(settingsPage).getByRole("tab", { name: "מייל הצעה" }));
    await user.type(within(settingsPage).getByLabelText("נושא מייל הצעה"), "הצעה להופעה אקוסטית");
    await user.click(within(settingsPage).getByRole("button", { name: "צור שירות" }));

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

  it("imports customers from Google URL through all 3 wizard steps via Manage menu", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    await openManageMenuItem(user, "importBtn");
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

    expect(await screen.findByText("לא ניתן לטעון את רשימת הלקוחות")).toBeTruthy();
    const alertToast = document.getElementById("toast")!;
    expect(alertToast.getAttribute("role")).toBe("alert");
    expect(alertToast.classList.contains("toast-error")).toBe(true);
    expect(alertToast.textContent).toContain("כשל זמני בשרת");
    await user.click(within(alertToast).getByRole("button", { name: "סגור הודעה" }));

    await user.click(screen.getByRole("button", { name: "נסה שוב" }));
    expect(await screen.findByText("הפקות מוזיקה")).toBeTruthy();
  });

  it("opens email preview before sending and triggers followups with confirmation inside Settings", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    const danaCard = document.querySelector('.focus-card[data-customer-id="1"]') as HTMLElement;
    await user.click(within(danaCard).getByRole("button", { name: "דחה" }));
    await user.click(screen.getByRole("menuitem", { name: "שלח מייל" }));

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

    // Trigger followups from Settings Email & Automation section -> requires confirmation first
    await openManageMenuItem(user, "settingsBtn");
    const settingsPage = document.getElementById("settingsWorkspace")!;
    await within(settingsPage).findByLabelText("שם העסק");
    await user.click(document.getElementById("settingsNav-email")!);
    await user.click(document.getElementById("runNow")!);

    const confirmDlg = document.getElementById("confirmDlg")!;
    expect(confirmDlg.hasAttribute("open")).toBe(true);
    await user.click(within(confirmDlg).getByRole("button", { name: "הרץ בדיקה (תרגול)" }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([u, init]) => u === "/api/run-followups" && init?.method === "POST"),
      ).toBe(true);
    });
  });

  it("opens WhatsApp preview with multi-show selector, edits text before opening wa.me, guards drafts, and opens HelpDialog", async () => {
    const user = userEvent.setup();
    const openSpy = vi.fn((_url?: string, _target?: string, _features?: string) => ({
      location: { href: "" },
      close: vi.fn(),
    }));
    vi.stubGlobal("open", openSpy);

    state.customers[0] = makeCustomer({
      ...state.customers[0]!,
      products: ["sing_along", "band"],
    });

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // Click Practice Mode pill -> opens HelpDialog
    await user.click(document.getElementById("mailMode")!);
    const helpDlg = document.getElementById("helpDlg")!;
    expect(helpDlg.hasAttribute("open")).toBe(true);
    expect(within(helpDlg).getByText('מה זה "מצב תרגול"?')).toBeTruthy();
    await user.click(within(helpDlg).getByRole("button", { name: "הבנתי" }));
    expect(helpDlg.hasAttribute("open")).toBe(false);

    // Empty state reset CTA inside filtered empty state
    const searchInput = document.getElementById("filterName") as HTMLInputElement;
    await user.type(searchInput, "אין_התאמה_כזו");
    await user.click(screen.getByRole("button", { name: "הצג את כל הלקוחות" }));
    expect(searchInput.value).toBe("");

    // Open drawer for דנה כהן
    const agenda = screen.getByRole("region", { name: "רשימת לקוחות" });
    await user.click(within(agenda).getByRole("button", { name: "דנה כהן" }));
    const drawer = document.getElementById("customerDrawer")!;
    expect(await within(drawer).findByText("הצעה לשירה בציבור")).toBeTruthy();

    // WhatsApp from drawer opens WhatsappPreviewDialog, allows switching show & editing text
    const timelineCallsBefore = fetchMock.mock.calls.filter(
      ([u]) => u === "/api/customers/1/timeline",
    ).length;
    await user.click(within(drawer).getByRole("button", { name: "וואטסאפ" }));
    const waDlg = document.getElementById("whatsappPreviewDlg")!;
    expect(waDlg.hasAttribute("open")).toBe(true);
    const waText = (await within(waDlg).findByLabelText(/נוסח ההודעה/)) as HTMLTextAreaElement;
    expect(waText.value).toContain("שירה בציבור");

    // Switch show to "הופעת להקה"
    await user.click(within(waDlg).getByRole("button", { name: "הופעת להקה" }));
    await waitFor(() => {
      expect(waText.value).toContain("הופעת להקה");
    });

    await user.type(waText, " - נדבר מחר");
    await user.click(within(waDlg).getByRole("button", { name: "פתח ב-WhatsApp" }));
    expect(openSpy).toHaveBeenCalledWith(
      expect.stringContaining("https://wa.me/972527654321?text="),
      "_blank",
      "noopener,noreferrer",
    );
    expect(decodeURIComponent(String(openSpy.mock.calls[0]?.[0]))).toContain("נדבר מחר");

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

  it("keeps Today focus cards concise with deduplicated context and shows full show pills + classification warning in CustomerDrawer", async () => {
    const user = userEvent.setup();
    state.config.products.duo = { title: "הופעת דואו" };
    state.config.products.kids = { title: "מופע לילדים" };
    state.config.products.jazz = { title: "הרכב ג׳אז" };
    state.customers[0] = makeCustomer({
      id: 1,
      full_name: "דנה כהן",
      role: "ועד עובדים",
      organization: "ועד עובדים",
      city: "הרצליה",
      status: "hot",
      products: ["sing_along", "band", "duo", "kids"],
      next_contact_date: "2020-01-01",
      notes: "רוצה מופע סוף שנה לעובדים",
    });
    state.customers[1] = makeCustomer({
      id: 2,
      full_name: "אורי לוי",
      status: "new",
      products: ["general"],
      next_contact_date: "2020-01-02",
    });

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    const firstRow = document.querySelector('.focus-card[data-customer-id="1"]') as HTMLElement;
    // Deduplicates identical role & organization and shows pre-call note cleanly on focus card
    expect(within(firstRow).getByText("ועד עובדים · הרצליה")).toBeTruthy();
    expect(within(firstRow).getByText("רוצה מופע סוף שנה לעובדים")).toBeTruthy();

    // Opening drawer surfaces all show tags
    await user.click(within(firstRow).getByRole("button", { name: "דנה כהן" }));
    const drawer = document.getElementById("customerDrawer")!;
    expect(within(drawer).getByText("שירה בציבור")).toBeTruthy();
    expect(within(drawer).getByText("הופעת להקה")).toBeTruthy();
    expect(within(drawer).getByText("הופעת דואו")).toBeTruthy();
    expect(within(drawer).getByText("מופע לילדים")).toBeTruthy();
    await user.click(within(drawer).getByRole("button", { name: "סגור כרטיס לקוח" }));

    // General-only customer is flagged as needing classification inside CustomerDrawer
    const secondRow = document.querySelector('.focus-card[data-customer-id="2"]') as HTMLElement;
    await user.click(within(secondRow).getByRole("button", { name: "אורי לוי" }));
    expect(within(drawer).getByText("דרוש סיווג מופע")).toBeTruthy();
  });

  it("syncs workspace tab, filters, and drawer customer to URL and restores them on reload", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // Starts on Today tab -> serialized as view=today in URL
    expect(window.location.search).toContain("view=today");

    await user.click(document.getElementById("tab-all")!);
    const searchInput = document.getElementById("filterName") as HTMLInputElement;
    await user.type(searchInput, "דנה");
    const agenda = screen.getByRole("region", { name: "רשימת לקוחות" });
    await user.click(within(agenda).getByRole("button", { name: "דנה כהן" }));

    expect(window.location.search).not.toContain("view=today");
    expect(window.location.search).toContain("customer=1");
    expect(window.location.search).toContain("q=");
    unmount();

    // Reload from saved URL params
    window.history.replaceState(null, "", "/?view=all&q=%D7%93%D7%A0%D7%94&status=hot&customer=1");
    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    expect(document.getElementById("tab-all")?.getAttribute("aria-selected")).toBe("true");
    expect((document.getElementById("filterName") as HTMLInputElement).value).toBe("דנה");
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

    const agenda = screen.getByRole("region", { name: "רשימת לקוחות" });
    await user.click(within(agenda).getByRole("button", { name: "דנה כהן" }));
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

  it("navigates Next and Previous customers inside CustomerDrawer with dirty-change guard in edit mode", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    await user.click(document.getElementById("tab-all")!);
    const agenda = screen.getByRole("region", { name: "רשימת לקוחות" });
    await user.click(within(agenda).getByRole("button", { name: "דנה כהן" }));
    const drawer = document.getElementById("customerDrawer")!;
    expect(within(drawer).getByText("1 / 2")).toBeTruthy();

    await user.click(within(drawer).getByRole("button", { name: "לקוח הבא" }));
    await waitFor(() => {
      expect(within(drawer).getByRole("heading", { name: "אורי לוי" })).toBeTruthy();
    });
    expect(within(drawer).getByText("2 / 2")).toBeTruthy();

    // Enter edit mode, make dirty change, then try navigating back
    await user.click(document.getElementById("editProfileBtn")!);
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

  it("shows 3-step Import stepper + needs-review filter CTA and per-field live template previews in Settings", async () => {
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

    // Settings Template Studio live previews with per-field variable chips
    await openManageMenuItem(user, "settingsBtn");
    const settingsPage = document.getElementById("settingsWorkspace")!;
    await within(settingsPage).findByLabelText("שם העסק");
    await user.click(document.getElementById("settingsNav-templates")!);

    const waBox = await within(settingsPage).findByLabelText("תבנית הודעת וואטסאפ");
    await waitFor(() => {
      expect((waBox as HTMLTextAreaElement).value).toBe("היי {first_name}");
    });
    await user.clear(waBox);
    await user.type(waBox, "שלום שלום ");
    const waVarGroup = within(settingsPage).getByRole("group", { name: "הוספת שדות לתבנית וואטסאפ" });
    await user.click(within(waVarGroup).getByRole("button", { name: "+ שם פרטי" }));
    const waPreview = within(settingsPage).getByLabelText("תצוגה מקדימה להודעת וואטסאפ");
    expect(waPreview.textContent).toContain("שלום שלום דנה");

    // Switch template pill tabs with RTL ArrowLeft keyboard shortcut to Follow-up Email & Payment Link
    const waTplTab = within(settingsPage).getByRole("tab", { name: /הצעה בוואטסאפ/ });
    waTplTab.focus();
    await user.keyboard("{ArrowLeft}");
    const followupTab = within(settingsPage).getByRole("tab", { name: /מייל מעקב/ });
    expect(followupTab.getAttribute("aria-selected")).toBe("true");
    await user.click(within(settingsPage).getByRole("tab", { name: /קישור תשלום/ }));
    const payVarGroup = within(settingsPage).getByRole("group", { name: "הוספת שדות לקישור תשלום" });
    await user.click(within(payVarGroup).getByRole("button", { name: "+ שם פרטי" }));

    // Guarded section switch discards unsaved template changes when confirmed
    await user.click(document.getElementById("settingsNav-products")!);
    const switchConfirm = document.getElementById("confirmDlg")!;
    expect(switchConfirm.hasAttribute("open")).toBe(true);
    await user.click(within(switchConfirm).getByRole("button", { name: "עבור בלי לשמור" }));

    // Select show in rail and edit its Offer Email sub-tab with live preview
    const productsRail = within(settingsPage).getByLabelText("רשימת שירותים");
    await user.click(within(productsRail).getByRole("button", { name: /שירה בציבור/ }));
    await user.click(within(settingsPage).getByRole("tab", { name: "מייל הצעה" }));
    const offerBody = within(settingsPage).getByLabelText("תוכן מייל הצעה");
    await user.clear(offerBody);
    await user.type(offerBody, "הצעה למופע: ");
    const offerVarGroup = within(settingsPage).getByRole("group", { name: "הוספת שדות למייל הצעה" });
    await user.click(within(offerVarGroup).getByRole("button", { name: "+ שם מלא" }));
    await user.type(offerBody, " - ");
    await user.click(within(offerVarGroup).getByRole("button", { name: "+ שם המופע" }));
    const offerPreview = within(settingsPage).getByLabelText("תצוגה מקדימה למייל הצעה");
    expect(offerPreview.textContent).toContain("דנה כהן");
    expect(offerPreview.textContent).toContain("שירה בציבור");

    await user.click(document.getElementById("settingsBackBtn")!);
    const confirmDlg = document.getElementById("confirmDlg")!;
    if (confirmDlg.hasAttribute("open")) {
      await user.click(within(confirmDlg).getByRole("button", { name: "צא בלי לשמור" }));
    }

    // Import 3-step stepper + needs-review filter CTA
    await openManageMenuItem(user, "importBtn");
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
    expect((document.getElementById("filterName") as HTMLInputElement).value).toBe("דרוש סיווג ידני");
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

  it("keeps phone and email disabled/enabled row action slots aligned and isolates LTR values in Read-First drawer", async () => {
    const user = userEvent.setup();
    state.customers.push(
      makeCustomer({
        id: 3,
        full_name: "מירב גבאי",
        organization: "מרכז יבור הרצליה",
        phone: "",
        email: "",
        city: "",
        next_contact_date: "2020-01-03",
      }),
    );

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // Card with phone has enabled WhatsApp button; card without phone renders disabled WhatsApp button
    const danaRow = document.querySelector('.focus-card[data-customer-id="1"]') as HTMLElement;
    const danaWaBtn = within(danaRow).getByRole("button", { name: "וואטסאפ" }) as HTMLButtonElement;
    expect(danaWaBtn.disabled).toBe(false);

    const meiravRow = document.querySelector('.focus-card[data-customer-id="3"]') as HTMLElement;
    const meiravWaBtn = within(meiravRow).getByRole("button", { name: "וואטסאפ" }) as HTMLButtonElement;
    expect(meiravWaBtn.disabled).toBe(true);

    // Open Dana's drawer -> phone & email are rendered with dir="ltr" inside Read-First card, and Mail is enabled
    await user.click(within(danaRow).getByRole("button", { name: "דנה כהן" }));
    const drawer = document.getElementById("customerDrawer")!;
    expect(within(drawer).getByText("052-7654321").closest("[dir='ltr']")).toBeTruthy();
    expect(within(drawer).getByText("dana@example.com").closest("[dir='ltr']")).toBeTruthy();
    expect((drawer.querySelector("button.btn-mail") as HTMLButtonElement).disabled).toBe(false);
    await user.click(within(drawer).getByRole("button", { name: "סגור כרטיס לקוח" }));

    // Open Meirav's drawer -> Mail button is disabled when no email exists
    await user.click(within(meiravRow).getByRole("button", { name: "מירב גבאי" }));
    expect((drawer.querySelector("button.btn-mail") as HTMLButtonElement).disabled).toBe(true);
  });

  it("switches to Performances calendar/list, computes KPI excluding canceled, and renders Upcoming strip on Today", async () => {
    const user = userEvent.setup();
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const toIso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const todayIso = toIso(now);
    const lastDayOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const inThreeDays = new Date(
      now.getFullYear(),
      now.getMonth(),
      Math.min(lastDayOfMonth, now.getDate() + 3),
    );
    const upcomingIso = toIso(inThreeDays);
    const sameMonthOther = new Date(now.getFullYear(), now.getMonth(), now.getDate() === 1 ? 2 : 1);
    const canceledIso = toIso(sameMonthOther);

    state.performances = [
      {
        id: 701,
        customer_id: 1,
        customer_name: "דנה כהן",
        customer_phone: "052-7654321",
        customer_organization: "מתנ״ס גילה",
        event_date: upcomingIso,
        event_time: upcomingIso === todayIso ? null : "20:00",
        duration_minutes: 90,
        product_key: "sing_along",
        location: "אולם גילה ירושלים",
        price_ils: 4200,
        status: "scheduled",
        notes: "כולל הגברה",
        google_event_id: null,
        google_synced_at: null,
        reminder_sent_at: null,
        thank_you_sent_at: null,
        skip_automations: false,
        created_at: "2026-12-10T10:00:00",
        updated_at: null,
      },
      {
        id: 702,
        customer_id: 2,
        customer_name: "אורי לוי",
        customer_phone: "054-1112233",
        customer_organization: "",
        event_date: canceledIso,
        event_time: null,
        duration_minutes: 60,
        product_key: "band",
        location: "רעננה",
        price_ils: 9000,
        status: "canceled",
        notes: "",
        google_event_id: null,
        google_synced_at: null,
        reminder_sent_at: null,
        thank_you_sent_at: null,
        skip_automations: false,
        created_at: "2026-12-10T10:00:00",
        updated_at: null,
      },
    ];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // Upcoming strip is intentionally omitted from Today view so follow-ups stay focused
    expect(screen.queryByLabelText("הופעות קרובות ב-14 הימים הקרובים")).toBeNull();
    expect(screen.queryByText(/הופעות( ושיעורים)? קרובות|הופעות ושיעורים קרובים/)).toBeNull();

    // Switch top-level navigation to Events ("אירועים") — nav badge still counts upcoming events
    const navButtons = screen.getAllByRole("button", { name: /אירועים/ });
    expect(navButtons[0]!.textContent).toContain("1");
    await user.click(navButtons[0]!);
    expect(await screen.findByRole("heading", { name: "לוח אירועים" })).toBeTruthy();

    // KPI counts only non-canceled events in the active month (1 event, ₪4,200)
    const kpiLine = document.querySelector(".perf-kpi-line")!;
    expect(kpiLine.textContent).toContain("אירוע 1");
    expect(kpiLine.textContent).toContain("4,200");
    expect(kpiLine.textContent).not.toContain("13,200");

    // Calendar shows Israeli RTL grid with Sunday first ("א׳"), lists both active and canceled events (with canceled filter available)
    const weekdays = document.querySelector(".perf-cal-weekdays")!;
    expect(weekdays.firstElementChild?.textContent).toBe("א׳");
    expect(screen.getAllByText("דנה כהן").length).toBeGreaterThan(0);
    expect(screen.getAllByText("אורי לוי").length).toBeGreaterThan(0);
    const statusSelectCal = document.getElementById("perfStatusFilter") as HTMLSelectElement;
    expect(Array.from(statusSelectCal.options).some((o) => o.value === "canceled")).toBe(true);

    // Clicking the canceled event on the calendar opens PerformanceDialog with both restore and permanent delete actions
    await user.click(screen.getAllByText("אורי לוי")[0]!);
    const editDlg = document.getElementById("performanceDlg")!;
    expect(editDlg.hasAttribute("open")).toBe(true);
    expect(document.getElementById("restorePerformanceBtn")).toBeTruthy();
    expect(document.getElementById("deletePerformanceBtn")).toBeTruthy();
    await user.click(within(editDlg).getByRole("button", { name: "ביטול" }));

    // Toggle to List view ("רשימה") and verify both active and canceled cards are visible in history
    await user.click(document.getElementById("perfViewListBtn")!);
    expect(document.querySelector('[data-performance-id="701"]')).toBeTruthy();
    expect(document.querySelector('[data-performance-id="702"]')).toBeTruthy();
    expect(todayIso.length).toBe(10);
  });

  it("creates performance via combobox + inline quick customer, and shows/edits/deletes in Customer Drawer", async () => {
    const user = userEvent.setup();
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const targetIso = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(Math.min(28, now.getDate() + 2))}`;

    state.config.statuses.push({ key: "active", label: "לקוח פעיל", sort_order: 2 });
    state.customers[0]!.followup_due_at = "2026-12-20T09:00:00";

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // Switch to Events and click "+ אירוע חדש"
    await user.click(screen.getAllByRole("button", { name: /אירועים/ })[0]!);
    await screen.findByRole("heading", { name: "לוח אירועים" });

    await user.click(document.getElementById("newPerformanceBtn")!);

    const perfDlg = document.getElementById("performanceDlg")!;
    expect(perfDlg.hasAttribute("open")).toBe(true);

    // Inline quick customer creation inside PerformanceDialog keeps modal open and selects the new customer
    await user.click(document.getElementById("quickNewCustomerToggleBtn")!);
    await user.type(within(perfDlg).getByLabelText(/שם לקוח/), "יעל בר-אור");
    await user.type(within(perfDlg).getByLabelText("טלפון"), "050-9876543");
    await user.click(document.getElementById("saveQuickCustomerBtn")!);
    await waitFor(() => {
      expect(within(perfDlg).getByText("יעל בר-אור")).toBeTruthy();
    });

    // Switch to existing lead דנה כהן -> pre-checked activate_customer opt-in appears
    await user.click(within(perfDlg).getByRole("button", { name: /החלף/ }));
    const combobox = within(perfDlg).getByRole("combobox", { name: /חיפוש ובחירת/ });
    await user.click(combobox);
    await user.type(combobox, "דנה");
    await user.click(await within(perfDlg).findByRole("option", { name: /דנה כהן/ }));

    const activateCheckbox = within(perfDlg).getByLabelText(/סמן כפעיל/) as HTMLInputElement;
    expect(activateCheckbox.checked).toBe(true);

    const dateInput = within(perfDlg).getByLabelText(/תאריך/) as HTMLInputElement;
    await user.clear(dateInput);
    await user.type(dateInput, targetIso);
    await user.type(within(perfDlg).getByLabelText("שעה"), "19:30");
    await user.type(within(perfDlg).getByLabelText("מחיר (₪)"), "3800");
    await user.click(within(perfDlg).getByRole("button", { name: "קבע אירוע" }));

    await waitFor(() => {
      expect(perfDlg.hasAttribute("open")).toBe(false);
    });
    expect(state.performances?.length).toBe(1);
    expect(state.customers.find((c) => c.id === 1)?.status).toBe("active");
    expect(state.customers.find((c) => c.id === 1)?.followup_due_at).toBeNull();

    // Open דנה כהן Drawer from List view customer button -> Read-First shows event & Timeline filter works
    await user.click(document.getElementById("perfViewListBtn")!);
    await user.click(document.querySelector(".perf-customer-link")!);

    const drawer = document.getElementById("customerDrawer")!;
    expect(await within(drawer).findByRole("button", { name: /קבע אירוע/ })).toBeTruthy();
    expect(within(drawer).getAllByText(/19:30/).length).toBeGreaterThan(0);
    const tlFilters = within(drawer).getByRole("group", { name: "סינון ציר זמן" });
    await user.click(within(tlFilters).getByRole("button", { name: /הודעות והופעות/ }));
    expect(within(drawer).getAllByText(/3,800/).length).toBeGreaterThan(0);

    // Edit and delete performance via drawer card
    await user.click(within(drawer).getByRole("button", { name: /ערוך הופעה/ }));
    expect(perfDlg.hasAttribute("open")).toBe(true);
    await user.click(document.getElementById("deletePerformanceBtn")!);
    const confirmDlg = document.getElementById("confirmDlg")!;
    expect(confirmDlg.hasAttribute("open")).toBe(true);
    await user.click(within(confirmDlg).getByRole("button", { name: "מחק אירוע" }));

    await waitFor(() => {
      expect(state.performances?.length).toBe(0);
    });
  });

  it("closes the PerformanceDialog customer dropdown when clicking outside, pressing Escape, or toggling quick new customer", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    await user.click(screen.getAllByRole("button", { name: /אירועים/ })[0]!);
    await screen.findByRole("heading", { name: "לוח אירועים" });
    await user.click(document.getElementById("newPerformanceBtn")!);

    const perfDlg = document.getElementById("performanceDlg")!;
    expect(perfDlg.hasAttribute("open")).toBe(true);

    const combobox = within(perfDlg).getByRole("combobox", { name: /חיפוש ובחירת/ });
    // Opening dialog focuses combobox -> dropdown is open
    await waitFor(() => {
      expect(within(perfDlg).getByRole("listbox", { name: /רשימת .* לבחירה/ })).toBeTruthy();
    });
    expect(combobox.getAttribute("aria-expanded")).toBe("true");

    // 1. Clicking outside the combobox (on dialog title) closes the dropdown
    await user.click(within(perfDlg).getByRole("heading", { name: "קביעת אירוע חדש" }));
    expect(within(perfDlg).queryByRole("listbox", { name: /רשימת .* לבחירה/ })).toBeNull();
    expect(combobox.getAttribute("aria-expanded")).toBe("false");

    // 2. Re-opening via click and pressing Escape closes only the dropdown, keeping dialog open
    await user.click(combobox);
    expect(within(perfDlg).getByRole("listbox", { name: /רשימת .* לבחירה/ })).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(within(perfDlg).queryByRole("listbox", { name: /רשימת .* לבחירה/ })).toBeNull();
    expect(perfDlg.hasAttribute("open")).toBe(true);

    // 3. Re-opening via click and clicking "לקוח חדש מהיר" closes the dropdown and shows quick-create panel
    await user.click(combobox);
    expect(within(perfDlg).getByRole("listbox", { name: /רשימת .* לבחירה/ })).toBeTruthy();
    await user.click(document.getElementById("quickNewCustomerToggleBtn")!);
    expect(within(perfDlg).queryByRole("listbox", { name: /רשימת .* לבחירה/ })).toBeNull();
    expect(within(perfDlg).getByRole("group", { name: /יצירת .* מהיר/ })).toBeTruthy();

    // 4. Duration is directly visible in the main form without a collapsible section
    const durationInput = within(perfDlg).getByLabelText("משך (דקות)") as HTMLInputElement;
    expect(durationInput.value).toBe("60");
    expect(durationInput.closest("details")).toBeNull();
    expect(perfDlg.textContent).not.toContain("Google");
  });

  it("shows a single context-aware schedule button on mobile calendar and pre-fills the selected day", async () => {
    const user = userEvent.setup();
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const year = now.getFullYear();
    const month = pad(now.getMonth() + 1);
    const targetIso = `${year}-${month}-21`;
    const targetLabel = `21/${month}/${year}`;
    const targetShort = `21/${month}`;

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    await user.click(screen.getAllByRole("button", { name: /אירועים/ })[0]!);
    await screen.findByRole("heading", { name: "לוח אירועים" });

    const mobileCal = document.querySelector(".perf-calendar-mobile") as HTMLElement;
    const dayBtn = within(mobileCal).getByRole("button", { name: targetLabel });
    await user.click(dayBtn);

    // No duplicate schedule CTAs inside the mobile calendar/empty-state panel
    expect(within(mobileCal).queryByRole("button", { name: /קבע לתאריך/ })).toBeNull();
    expect(within(mobileCal).queryByRole("button", { name: /קבע הופעה/ })).toBeNull();
    expect(within(mobileCal).getByRole("button", { name: "כל החודש" })).toBeTruthy();

    // The single mobile bottom button reflects the selected date and pre-fills it in PerformanceDialog
    const mobileFab = document.getElementById("mobileNewPerformanceBtn")!;
    expect(mobileFab.textContent).toContain(`קבע אירוע ל-${targetShort}`);

    await user.click(mobileFab);
    const perfDlg = document.getElementById("performanceDlg")!;
    expect(perfDlg.hasAttribute("open")).toBe(true);
    const dateInput = within(perfDlg).getByLabelText(/תאריך/) as HTMLInputElement;
    expect(dateInput.value).toBe(targetIso);
  });

  it("returns to the main customers page when pressing the business name or icon", async () => {
    const user = userEvent.setup();

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // 1. Navigate to Events section and click the business name to return home
    await user.click(screen.getAllByRole("button", { name: /אירועים/ })[0]!);
    await screen.findByRole("heading", { name: "לוח אירועים" });

    await user.click(document.getElementById("bizName")!);

    expect(screen.queryByRole("heading", { name: "לוח אירועים" })).toBeNull();
    expect(document.getElementById("navCustomersBtn")?.getAttribute("aria-current")).toBe("page");

    // 2. Switch to "כל הלקוחות", apply a search filter, open a customer drawer, then click brand icon
    await user.click(screen.getByRole("tab", { name: /כל הלקוחות/ }));
    const searchInput = screen.getByPlaceholderText(/חיפוש לפי שם/) as HTMLInputElement;
    await user.type(searchInput, "אורי");
    expect(searchInput.value).toBe("אורי");

    await user.click(screen.getAllByText("אורי לוי")[0]!);
    expect(await screen.findByRole("dialog")).toBeTruthy();

    await user.click(document.querySelector("#brandHomeBtn .brand-logo")!);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect((screen.getByPlaceholderText(/חיפוש לפי שם/) as HTMLInputElement).value).toBe("");
    expect(document.getElementById("navCustomersBtn")?.getAttribute("aria-current")).toBe("page");
  });

  it("renders vocal student audience filters, PaymentRemindersStrip, and Sumit pending badge", async () => {
    const user = userEvent.setup();
    state.config.products.vocal_lesson = {
      title: "שיעור פיתוח קול",
      kind: "lesson",
      default_duration_minutes: 45,
      default_price_ils: 200,
    };
    state.customers.push(
      makeCustomer({
        id: 3,
        full_name: "נועה שיר",
        payer_name: "יעל שיר",
        phone: "052-9990001",
        status: "new",
        products: ["vocal_lesson"],
        prepaid_lesson_credits: 2,
      }),
    );
    state.payment_reminders = [
      {
        performance_id: 801,
        customer_id: 3,
        customer_name: "נועה שיר",
        customer_phone: "052-9990001",
        event_kind: "lesson",
        event_title: "שיעור פיתוח קול",
        event_date: "2026-12-26",
        event_time: "17:00",
        price_ils: 200,
        phase: "before",
        payment_link: "https://app.sumit.co.il/pay/vocal",
        message_text: "היי נועה",
        whatsapp_url: "https://wa.me/972529990001?text=hi",
        delivery_mode: "manual_whatsapp",
      },
    ];
    state.pending_sumit_receipts = [
      {
        doc_id: 5001,
        doc_number: 222,
        doc_date: "2026-12-25",
        customer_name: "יעל שיר",
        customer_phone: null,
        customer_email: null,
        description: "כרטיסייה",
        total_agorot: 80000,
        doc_type: 405,
        is_credit: false,
        items: [{ name: "כרטיסייה", quantity: 1, total: 80000 }],
        status: "pending_review",
        matched_customer_id: 3,
        matched_performance_ids: [],
        ai_suggestion: null,
        resolution_note: "",
        sheet_synced_at: null,
        created_at: "2026-12-25T10:00:00",
        resolved_at: null,
      },
    ];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // Today summary chips & header Inbox badge reflect pending reminders + Sumit receipt (+ 1 notification)
    const remindersChip = document.getElementById("todayRemindersChipBtn")!;
    expect(remindersChip).toBeTruthy();
    expect(document.getElementById("headerInboxBtn")?.textContent).toContain("2");
    await user.click(remindersChip);
    expect(screen.getByLabelText("תזכורות תשלום ממתינות")).toBeTruthy();

    // Switch to All tab and filter by customers missing next session inside More Filters popover
    await user.click(document.getElementById("tab-all")!);
    await user.click(document.getElementById("moreFiltersBtn")!);
    const popover = document.getElementById("moreFiltersPopover")!;
    await user.click(within(popover).getByRole("button", { name: /ללא מפגש הבא/ }));
    const agenda = screen.getByRole("region", { name: "רשימת לקוחות" });
    expect(within(agenda).getByRole("button", { name: "נועה שיר" })).toBeTruthy();
    expect(within(agenda).queryByRole("button", { name: "דנה כהן" })).toBeNull();
    // Open drawer to verify prepaid credits
    await user.click(within(agenda).getByRole("button", { name: "נועה שיר" }));
    const drawer = document.getElementById("customerDrawer")!;
    expect(within(drawer).getByText(/יתרת כרטיסייה/)).toBeTruthy();
    expect(within(drawer).getByText(/2 זיכויים/)).toBeTruthy();
  });

  it("searches across all active customers from Today tab (Option A), surfaces archive hits, clears with X, and toggles More Filters popover", async () => {
    const user = userEvent.setup();
    state.customers.push(
      makeCustomer({
        id: 10,
        full_name: "איתי לוי",
        phone: "054-1112233",
        status: "active",
        next_contact_date: "2027-06-01", // Not due today!
      }),
      makeCustomer({
        id: 11,
        full_name: "איתי ארכיון",
        phone: "054-9998877",
        status: "irrelevant",
        next_contact_date: null,
      }),
    );

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // Starts on Today tab; typing finds non-due active customer + shows scope & archive hit
    const searchInput = document.getElementById("filterName") as HTMLInputElement;
    await user.type(searchInput, "איתי");
    expect(screen.getByText("מחפש בכל הלקוחות הפעילים")).toBeTruthy();
    const agenda = screen.getByRole("region", { name: "רשימת לקוחות" });
    expect(within(agenda).getByRole("button", { name: "איתי לוי" })).toBeTruthy();

    // Clicking the archive match hint jumps to Archive keeping the search text
    const archiveHint = screen.getByRole("button", { name: /נמצאו גם 1 בארכיון/ });
    await user.click(archiveHint);
    expect(within(agenda).getByRole("button", { name: "איתי ארכיון" })).toBeTruthy();

    // Explicit X clear button clears the search input
    await user.click(screen.getByRole("button", { name: "נקה חיפוש" }));
    expect(searchInput.value).toBe("");

    // On All tab, More Filters popover houses status & product filters and displays active filter tags
    await user.click(document.getElementById("tab-all")!);
    expect(document.getElementById("moreFiltersPopover")).toBeNull();
    await user.click(document.getElementById("moreFiltersBtn")!);
    const popover = document.getElementById("moreFiltersPopover")!;
    expect(popover).toBeTruthy();
    await user.click(within(popover).getByRole("button", { name: "לקוח חם" }));
    await user.click(within(popover).getByRole("button", { name: "סיום" }));
    expect(document.getElementById("moreFiltersPopover")).toBeNull();
    expect(screen.getByText("סטטוס: לקוח חם")).toBeTruthy();
  });

  it("filters customers with no associated products via the quick chip and More Filters dropdown", async () => {
    const user = userEvent.setup();
    state.customers.push(
      makeCustomer({
        id: 21,
        full_name: "יעל מזרחי",
        phone: "054-7778899",
        status: "new",
        products: [],
        next_contact_date: "2027-06-01",
      }),
      makeCustomer({
        id: 22,
        full_name: "רן עם מופע",
        phone: "054-1234567",
        status: "active",
        products: ["sing_along"],
        next_contact_date: "2027-06-01",
      }),
      makeCustomer({
        id: 23,
        full_name: "ארכיון מזרחי",
        phone: "054-0001122",
        status: "irrelevant",
        products: [],
        next_contact_date: null,
      }),
    );

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    await user.click(document.getElementById("tab-all")!);
    const agenda = screen.getByRole("region", { name: "רשימת לקוחות" });

    // Open unified More Filters popover housing tracking chips and product dropdown
    await user.click(document.getElementById("moreFiltersBtn")!);
    const popover = document.getElementById("moreFiltersPopover")!;
    const trackingGroup = within(popover).getByRole("group", { name: "סינון לפי מעקב מפגשים" });

    // Quick chip appears with count of active customers lacking products (excludes archived customer 23)
    const noProductChip = within(trackingGroup).getByRole("button", { name: /ללא מוצר/ });
    expect(noProductChip.textContent).toContain("1");

    await user.click(noProductChip);
    expect(noProductChip.getAttribute("aria-pressed")).toBe("true");
    expect(within(agenda).getByRole("button", { name: "יעל מזרחי" })).toBeTruthy();
    expect(within(agenda).queryByRole("button", { name: "רן עם מופע" })).toBeNull();
    expect(within(agenda).queryByRole("button", { name: "דנה כהן" })).toBeNull();
    expect(document.querySelector(".active-filter-tag")?.textContent).toContain("ללא מוצר משויך");

    // More Filters product select stays synced with __none__
    const productSelect = document.getElementById("filterProduct") as HTMLSelectElement;
    expect(productSelect.value).toBe("__none__");

    // Switching back to "all products" clears the filter and restores customers with products
    await user.selectOptions(productSelect, "");
    expect(within(agenda).getByRole("button", { name: "רן עם מופע" })).toBeTruthy();
    expect(within(agenda).getByRole("button", { name: "יעל מזרחי" })).toBeTruthy();

    // Selecting "ללא מוצר משויך" from the dropdown resets an incompatible missing-next filter
    await user.click(within(trackingGroup).getByRole("button", { name: /ללא מפגש הבא/ }));
    await user.selectOptions(document.getElementById("filterProduct") as HTMLSelectElement, "__none__");
    expect(within(agenda).getByRole("button", { name: "יעל מזרחי" })).toBeTruthy();
    expect(within(agenda).queryByRole("button", { name: "רן עם מופע" })).toBeNull();
  });

  it("opens PaymentWhatsappDialog preview before wa.me and allows toggling PaymentRemindersStrip via Today summary chip", async () => {
    const user = userEvent.setup();
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    state.payment_reminders = [
      {
        performance_id: 901,
        customer_id: 1,
        customer_name: "דנה כהן",
        customer_phone: "052-1112233",
        event_kind: "lesson",
        event_title: "שיעור פיתוח קול",
        event_date: "2026-12-27",
        event_time: "18:00",
        price_ils: 200,
        phase: "before",
        payment_link: "",
        message_text: "היי דנה, תזכורת לשיעור מחר",
        whatsapp_url: "https://wa.me/972521112233?text=orig",
        delivery_mode: "manual_whatsapp",
      },
    ];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // Reminders start collapsed behind Today summary chip; clicking expands and collapses them cleanly
    const remindersChip = document.getElementById("todayRemindersChipBtn")!;
    expect(screen.queryByRole("button", { name: "תזכורת וואטסאפ" })).toBeNull();
    await user.click(remindersChip);
    expect(screen.getByRole("button", { name: "תזכורת וואטסאפ" })).toBeTruthy();
    await user.click(remindersChip);
    expect(screen.queryByRole("button", { name: "תזכורת וואטסאפ" })).toBeNull();
    await user.click(remindersChip);

    // Clicking WhatsApp opens preview modal WITHOUT immediately opening wa.me
    await user.click(screen.getByRole("button", { name: "תזכורת וואטסאפ" }));
    expect(openSpy).not.toHaveBeenCalled();

    const waDlg = document.getElementById("paymentWhatsappDlg")!;
    expect(waDlg.hasAttribute("open")).toBe(true);
    // Missing payment link warning is visible inside the modal
    expect(waDlg.textContent).toContain("לא הוגדר קישור תשלום");

    const textarea = within(waDlg).getByRole("textbox") as HTMLTextAreaElement;
    await user.clear(textarea);
    await user.type(textarea, "הודעה ערוכה");
    await user.click(within(waDlg).getByRole("button", { name: "פתח ב-WhatsApp" }));

    expect(openSpy).toHaveBeenCalledWith(
      `https://wa.me/972521112233?text=${encodeURIComponent("הודעה ערוכה")}`,
      "_blank",
      "noopener,noreferrer",
    );
    openSpy.mockRestore();
  });

  it("supports calendar search, orthogonal unpaid+product filter, unified status colors, and anchored +N day agenda panel", async () => {
    const user = userEvent.setup();
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const dayIso = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-15`;
    const makePerf = (
      id: number,
      name: string,
      productKey: string,
      kind: "lesson" | "performance",
      paid: "paid" | "unpaid",
    ): Performance => ({
      id,
      customer_id: 1,
      customer_name: name,
      customer_organization: "",
      customer_phone: "052-1112233",
      product_key: productKey,
      event_kind: kind,
      event_date: dayIso,
      event_time: `1${id}:00`,
      duration_minutes: 45,
      location: "סטודיו",
      price_ils: 200,
      status: "scheduled",
      notes: "",
      google_event_id: null,
      google_synced_at: null,
      reminder_sent_at: null,
      thank_you_sent_at: null,
      skip_automations: false,
      payment_status: paid,
      payment_source: paid === "paid" ? "manual" : "none",
      created_at: "2026-12-01T10:00:00",
      updated_at: null,
    });
    state.config.products = {
      ...state.config.products,
      vocal_lesson: {
        title: "שיעור פיתוח קול",
        kind: "lesson",
        default_duration_minutes: 45,
        default_price_ils: 200,
      },
    };
    state.performances = [
      makePerf(1, "נועה אלון", "vocal_lesson", "lesson", "unpaid"),
      makePerf(2, "יעל בר", "vocal_lesson", "lesson", "paid"),
      makePerf(3, "תמר גל", "vocal_lesson", "lesson", "unpaid"),
      makePerf(4, "מתנ״ס צפון", "sing_along", "performance", "unpaid"),
      {
        ...makePerf(5, "אירוע מבוטל", "sing_along", "performance", "unpaid"),
        status: "canceled",
      },
    ];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    await user.click(document.getElementById("navPerformancesBtn")!);
    await screen.findByRole("heading", { name: "לוח אירועים" });

    // All calendar chips share unified status colors (no purple .is-lesson override) and canceled events remain visible
    expect(document.querySelectorAll(".perf-event-chip.is-lesson").length).toBe(0);
    const statusFilter = document.getElementById("perfStatusFilter") as HTMLSelectElement;
    expect(Array.from(statusFilter.options).some((opt) => opt.value === "canceled")).toBe(true);

    // 5 events on day 15 (4 active + 1 canceled) -> "+2 נוספים" opens anchored day panel WITHOUT leaving Calendar view
    await user.click(screen.getByRole("button", { name: "+2 נוספים" }));
    expect(document.querySelector(".perf-day-panel")).toBeTruthy();
    expect(within(document.querySelector(".perf-day-panel") as HTMLElement).getByText("אירוע מבוטל")).toBeTruthy();
    expect(document.getElementById("perfViewCalendarBtn")?.getAttribute("aria-selected")).toBe("true");

    // Orthogonal filter: product select + unpaid shows only 2 unpaid vocal_lesson events (excluding canceled & paid)
    const perfProductSelect = document.getElementById("perfProductFilter") as HTMLSelectElement;
    await user.selectOptions(perfProductSelect, "vocal_lesson");
    await user.click(document.getElementById("perfUnpaidToggle")!);
    const dayPanel = document.querySelector(".perf-day-panel") as HTMLElement;
    expect(within(dayPanel).getByText("נועה אלון")).toBeTruthy();
    expect(within(dayPanel).getByText("תמר גל")).toBeTruthy();
    expect(within(dayPanel).queryByText("יעל בר")).toBeNull();
    expect(within(dayPanel).queryByText("מתנ״ס צפון")).toBeNull();

    // Search narrows down to a single customer
    await user.type(document.getElementById("perfSearchInput")!, "תמר");
    expect(within(dayPanel).queryByText("נועה אלון")).toBeNull();
    expect(within(dayPanel).getByText("תמר גל")).toBeTruthy();
  });

  it("infers the product when selecting a single-product customer in PerformanceDialog, updates on switch, and leaves multi-product customers unselected", async () => {
    const user = userEvent.setup();
    state.config.products = {
      ...state.config.products,
      vocal_lesson: {
        title: "שיעור פיתוח קול",
        kind: "lesson",
        default_duration_minutes: 45,
        default_price_ils: 200,
        supports_recurrence: true,
      },
      sing_along: {
        title: "שירה בציבור",
        kind: "performance",
        default_duration_minutes: 90,
        default_price_ils: 3500,
        default_payment_terms: "net_30",
      },
    };
    state.customers = [
      makeCustomer({
        id: 1,
        full_name: "אילן בלום",
        phone: "052-1112233",
        products: ["vocal_lesson"],
      }),
      makeCustomer({
        id: 2,
        full_name: "דנה כהן",
        phone: "050-7654321",
        products: ["sing_along"],
      }),
      makeCustomer({
        id: 3,
        full_name: "לקוח מרובה שירותים",
        phone: "054-9998877",
        products: ["vocal_lesson", "sing_along"],
      }),
    ];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    await user.click(document.getElementById("navPerformancesBtn")!);
    await screen.findByRole("heading", { name: "לוח אירועים" });
    await user.click(document.getElementById("newPerformanceBtn")!);

    const perfDlg = document.getElementById("performanceDlg")!;
    const productSelect = perfDlg.querySelector<HTMLSelectElement>('select[name="product_key"]')!;
    const durInput = perfDlg.querySelector<HTMLInputElement>('input[name="duration_minutes"]')!;
    const priceInput = perfDlg.querySelector<HTMLInputElement>('input[name="price_ils"]')!;
    const combo = within(perfDlg).getByPlaceholderText(/חפשי שם לקוח/);

    // 1. Selecting single-product customer (vocal_lesson) auto-infers product, duration, price, and recurrence
    await user.click(combo);
    await user.type(combo, "אילן");
    await user.click(within(perfDlg).getByRole("option", { name: /אילן בלום/ }));
    expect(productSelect.value).toBe("vocal_lesson");
    expect(durInput.value).toBe("45");
    expect(priceInput.value).toBe("200");

    // 2. Switching to another single-product customer (sing_along) updates inferred product & defaults
    await user.click(within(perfDlg).getByRole("button", { name: "החלף לקוח" }));
    const combo2 = within(perfDlg).getByPlaceholderText(/חפשי שם לקוח/);
    await user.click(combo2);
    await user.type(combo2, "דנה");
    await user.click(within(perfDlg).getByRole("option", { name: /דנה כהן/ }));
    expect(productSelect.value).toBe("sing_along");
    expect(durInput.value).toBe("90");
    expect(priceInput.value).toBe("3500");

    // 3. Switching to a multi-product customer leaves product unselected ("") so user picks explicitly
    await user.click(within(perfDlg).getByRole("button", { name: "החלף לקוח" }));
    const combo3 = within(perfDlg).getByPlaceholderText(/חפשי שם לקוח/);
    await user.click(combo3);
    await user.type(combo3, "מרובה");
    await user.click(within(perfDlg).getByRole("option", { name: /לקוח מרובה שירותים/ }));
    expect(productSelect.value).toBe("");

    // 4. Once user manually picks a product, selecting another customer preserves the manual choice
    await user.selectOptions(productSelect, "band");
    await user.click(within(perfDlg).getByRole("button", { name: "החלף לקוח" }));
    const combo4 = within(perfDlg).getByPlaceholderText(/חפשי שם לקוח/);
    await user.click(combo4);
    await user.type(combo4, "אילן");
    await user.click(within(perfDlg).getByRole("option", { name: /אילן בלום/ }));
    expect(productSelect.value).toBe("band");
  });

  it("uses plain Hebrew, searchable combobox, and confirmation before ignoring in SumitReceiptsDialog", async () => {
    const user = userEvent.setup();
    state.config.sumit_sync_configured = true;
    state.pending_sumit_receipts = [
      {
        doc_id: 7001,
        doc_number: 410,
        doc_date: "2026-12-25",
        customer_name: "יעל שיר",
        customer_phone: null,
        customer_email: null,
        description: "שיעור פיתוח קול",
        total_agorot: 20000,
        doc_type: 405,
        is_credit: false,
        items: [{ name: "שיעור פיתוח קול", quantity: 1, total: 20000 }],
        status: "pending_review",
        matched_customer_id: null,
        matched_performance_ids: [],
        ai_suggestion: {
          action: "match_events",
          customer_id: null,
          performance_ids: [],
          bundle_lesson_count: null,
          confidence: "medium",
          reason: "נמצאו שתי אפשרויות",
        },
        resolution_note: "",
        sheet_synced_at: null,
        created_at: "2026-12-25T10:00:00",
        resolved_at: null,
      },
    ];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    await user.click(document.getElementById("headerInboxBtn")!);
    await user.click(within(document.getElementById("inboxSheetDialog")!).getByRole("button", { name: "בדוק קבלות" }));
    const dlg = document.getElementById("sumitReceiptsDlg")!;
    expect(dlg.hasAttribute("open")).toBe(true);

    // Plain Hebrew copy (no dev jargon or English confidence)
    expect(within(dlg).getByRole("button", { name: /סנכרון מהיר/ })).toBeTruthy();
    expect(within(dlg).getByText(/ביטחון בינוני/)).toBeTruthy();
    expect(dlg.textContent).not.toContain("משוך מהמטמון");
    expect(dlg.textContent).not.toContain("(medium)");

    // Searchable CustomerCombobox is rendered inside the Sumit card
    expect(within(dlg).getByRole("combobox", { name: "לקוח" })).toBeTruthy();

    // Clicking "התעלם מקבלה" prompts confirmation dialog instead of silently ignoring
    await user.click(within(dlg).getByRole("button", { name: "התעלם מקבלה" }));
    const confirmDlg = screen.getByRole("dialog", { name: /להתעלם מהקבלה/ });
    expect(confirmDlg).toBeTruthy();
    await user.click(within(confirmDlg).getByRole("button", { name: "כן, התעלם מקבלה" }));
    await waitFor(() => {
      expect(within(dlg).getByText("אין קבלות שממתינות לאישור כרגע.")).toBeTruthy();
    });
  });

  it("renders Sumit payment requests (doc_type 13) with dedicated badge, match-only controls, and approves linking", async () => {
    const user = userEvent.setup();
    state.config.sumit_sync_configured = true;
    state.performances = [
      {
        id: 88,
        customer_id: 1,
        customer_name: "דנה לוי",
        customer_organization: "גן שמש",
        customer_phone: "050-1112222",
        product_key: "live_show",
        event_kind: "performance",
        event_date: "2027-01-15",
        event_time: "18:00",
        duration_minutes: 60,
        location: "תל אביב",
        price_ils: 1500,
        status: "scheduled",
        notes: "",
        google_event_id: null,
        google_synced_at: null,
        reminder_sent_at: null,
        thank_you_sent_at: null,
        skip_automations: false,
        payment_status: "unpaid",
        payment_source: "none",
        payment_terms: "same_day",
        paid_at: null,
        sumit_doc_id: null,
        sumit_doc_number: null,
        payment_request_doc_id: null,
        payment_request_doc_number: null,
        payment_request_issued_at: null,
        created_at: "2026-12-20T10:00:00",
        updated_at: null,
      },
    ];
    state.pending_sumit_receipts = [
      {
        doc_id: 7050,
        doc_number: 505,
        doc_date: "2026-12-25",
        customer_name: "עמותת גן שמש",
        customer_phone: null,
        customer_email: null,
        description: "",
        total_agorot: 150000,
        doc_type: 13,
        is_credit: false,
        items: [],
        status: "pending_review",
        matched_customer_id: 1,
        matched_performance_ids: [88],
        ai_suggestion: {
          action: "match_events",
          customer_id: 1,
          performance_ids: [88],
          bundle_lesson_count: null,
          confidence: "medium",
          reason: "התאמה אפשרית לפי שם ארגון וסכום",
        },
        resolution_note: "",
        sheet_synced_at: null,
        created_at: "2026-12-25T10:00:00",
        resolved_at: null,
      },
    ];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    await user.click(document.getElementById("headerInboxBtn")!);
    const inboxDlg = document.getElementById("inboxSheetDialog")!;
    expect(within(inboxDlg).getByText("דרישת תשלום אחת ממתינה לאישור")).toBeTruthy();

    await user.click(within(inboxDlg).getByRole("button", { name: "בדוק קבלות" }));
    const dlg = document.getElementById("sumitReceiptsDlg")!;
    expect(dlg.hasAttribute("open")).toBe(true);

    expect(within(dlg).getByText("דרישת תשלום")).toBeTruthy();
    expect(within(dlg).queryByText("כרטיסייה (מראש)")).toBeNull();
    expect(within(dlg).queryByText("שורה חדשה באקסל")).toBeNull();
    expect(within(dlg).getByText("תואם לסכום דרישת התשלום ✓")).toBeTruthy();

    await user.click(within(dlg).getByRole("button", { name: "קשר וסמן 'כן' באקסל" }));
    await waitFor(() => {
      expect(within(dlg).getByText("אין קבלות שממתינות לאישור כרגע.")).toBeTruthy();
    });
  });

  it("does not flash loading state or double-fetch receipts when ignoring a Sumit receipt", async () => {
    const user = userEvent.setup();
    state.config.sumit_sync_configured = true;
    state.pending_sumit_receipts = [
      {
        doc_id: 7101,
        doc_number: 501,
        doc_date: "2026-12-25",
        customer_name: "יעל שיר",
        customer_phone: null,
        customer_email: null,
        description: "שיעור פיתוח קול",
        total_agorot: 20000,
        doc_type: 405,
        is_credit: false,
        items: [{ name: "שיעור פיתוח קול", quantity: 1, total: 20000 }],
        status: "pending_review",
        matched_customer_id: null,
        matched_performance_ids: [],
        ai_suggestion: null,
        resolution_note: "",
        sheet_synced_at: null,
        created_at: "2026-12-25T10:00:00",
        resolved_at: null,
      },
      {
        doc_id: 7102,
        doc_number: 502,
        doc_date: "2026-12-26",
        customer_name: "עומר דן",
        customer_phone: null,
        customer_email: null,
        description: "שיעור גיטרה",
        total_agorot: 25000,
        doc_type: 405,
        is_credit: false,
        items: [{ name: "שיעור גיטרה", quantity: 1, total: 25000 }],
        status: "pending_review",
        matched_customer_id: null,
        matched_performance_ids: [],
        ai_suggestion: null,
        resolution_note: "",
        sheet_synced_at: null,
        created_at: "2026-12-26T10:00:00",
        resolved_at: null,
      },
    ];

    const countReceiptsGets = () =>
      fetchMock.mock.calls.filter(([input, init]) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = (init?.method ?? "GET").toUpperCase();
        return method === "GET" && url === "/api/sumit/receipts";
      }).length;

    const countStateGets = () =>
      fetchMock.mock.calls.filter(([input, init]) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = (init?.method ?? "GET").toUpperCase();
        return method === "GET" && url === "/api/state";
      }).length;

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    await user.click(document.getElementById("headerInboxBtn")!);
    await user.click(within(document.getElementById("inboxSheetDialog")!).getByRole("button", { name: "בדוק קבלות" }));
    const dlg = document.getElementById("sumitReceiptsDlg")!;
    await waitFor(() => {
      expect(countReceiptsGets()).toBe(1);
    });
    expect(within(dlg).getByText(/יעל שיר/)).toBeTruthy();
    expect(within(dlg).getByText(/עומר דן/)).toBeTruthy();

    let sawLoadingPlaceholder = false;
    let remainingReceiptUnmounted = false;
    const observer = new MutationObserver(() => {
      if (dlg.textContent?.includes("טוען קבלות…")) {
        sawLoadingPlaceholder = true;
      }
      if (!dlg.textContent?.includes("עומר דן")) {
        remainingReceiptUnmounted = true;
      }
    });
    observer.observe(dlg, { childList: true, subtree: true, characterData: true });

    const stateGetsBefore = countStateGets();
    const ignoreButtons = within(dlg).getAllByRole("button", { name: "התעלם מקבלה" });
    await user.click(ignoreButtons[0]!);
    const confirmDlg = screen.getByRole("dialog", { name: /להתעלם מהקבלה/ });
    await user.click(within(confirmDlg).getByRole("button", { name: "כן, התעלם מקבלה" }));

    await waitFor(() => {
      expect(within(dlg).queryByText(/יעל שיר/)).toBeNull();
      expect(countStateGets()).toBe(stateGetsBefore + 1);
      expect(countReceiptsGets()).toBe(2);
    });

    // Give React effects a tick to ensure updating pendingSumitReceipts does not trigger a 3rd fetch
    await new Promise((resolve) => setTimeout(resolve, 25));
    observer.disconnect();

    expect(sawLoadingPlaceholder).toBe(false);
    expect(remainingReceiptUnmounted).toBe(false);
    expect(countReceiptsGets()).toBe(2);
    expect(within(dlg).getByText(/עומר דן/)).toBeTruthy();
    expect(within(dlg).getByRole("tab", { name: "היסטוריה (1)" })).toBeTruthy();
  });

  it("allows reassigning a receipt to a different lesson or moving it back to unassigned from receipt history", async () => {
    const user = userEvent.setup();
    state.config.sumit_sync_configured = true;
    const customer = state.customers[0]!;
    state.performances = [
      {
        id: 501,
        customer_id: customer.id,
        customer_name: customer.full_name,
        customer_organization: customer.organization,
        customer_phone: customer.phone,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: "2026-12-20",
        event_time: "16:00",
        duration_minutes: 45,
        location: "סטודיו",
        price_ils: 200,
        status: "scheduled",
        notes: "",
        payment_status: "paid",
        payment_source: "sumit",
        paid_at: "2026-12-21",
        sumit_doc_id: 7201,
        sumit_doc_number: 610,
        reminder_sent_at: null,
        thank_you_sent_at: null,
        skip_automations: false,
        google_event_id: null,
        google_synced_at: null,
        created_at: "2026-12-01T10:00:00",
        updated_at: null,
      },
      {
        id: 502,
        customer_id: customer.id,
        customer_name: customer.full_name,
        customer_organization: customer.organization,
        customer_phone: customer.phone,
        event_kind: "lesson",
        product_key: "vocal_lesson",
        event_date: "2026-12-27",
        event_time: "17:00",
        duration_minutes: 45,
        location: "סטודיו",
        price_ils: 200,
        status: "scheduled",
        notes: "",
        payment_status: "unpaid",
        payment_source: "none",
        paid_at: null,
        sumit_doc_id: null,
        sumit_doc_number: null,
        reminder_sent_at: null,
        thank_you_sent_at: null,
        skip_automations: false,
        google_event_id: null,
        google_synced_at: null,
        created_at: "2026-12-01T10:00:00",
        updated_at: null,
      },
    ];
    state.pending_sumit_receipts = [
      {
        doc_id: 7201,
        doc_number: 610,
        doc_date: "2026-12-21",
        customer_name: customer.full_name,
        customer_phone: null,
        customer_email: null,
        description: "שיעור פיתוח קול",
        total_agorot: 20000,
        doc_type: 405,
        is_credit: false,
        items: [{ name: "שיעור פיתוח קול", quantity: 1, total: 20000 }],
        status: "approved",
        matched_customer_id: customer.id,
        matched_performance_ids: [501],
        ai_suggestion: null,
        resolution_note: "הותאם ואושר ידנית",
        resolution_action: "match_events",
        sheet_synced_at: "2026-12-21T10:00:00",
        created_at: "2026-12-21T10:00:00",
        resolved_at: "2026-12-21T10:00:00",
      },
    ];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // Open Receipts via InboxSheet quick link even when pending count is 0
    await user.click(document.getElementById("headerInboxBtn")!);
    await user.click(
      within(document.getElementById("inboxSheetDialog")!).getByRole("button", {
        name: /קבלות והתאמות/,
      }),
    );
    const dlg = document.getElementById("sumitReceiptsDlg")!;

    // Switch to History tab
    await user.click(within(dlg).getByRole("tab", { name: "היסטוריה (1)" }));
    expect(within(dlg).getByText(/משויך ל:.*20\/12\/2026/)).toBeTruthy();

    // Open inline Reassign editor for receipt #610
    await user.click(within(dlg).getByRole("button", { name: /שנה שיוך לקבלה #610/ }));
    expect(within(dlg).getByText("משויך כרגע")).toBeTruthy();

    // Uncheck lesson 501 (20/12/2026) and check lesson 502 (27/12/2026)
    const checkboxes = within(dlg).getAllByRole("checkbox") as HTMLInputElement[];
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0]!.checked).toBe(true);
    expect(checkboxes[1]!.checked).toBe(false);
    await user.click(checkboxes[0]!);
    await user.click(checkboxes[1]!);

    await user.click(within(dlg).getByRole("button", { name: "שמור שיוך חדש" }));

    await waitFor(() => {
      expect(within(dlg).getByText(/משויך ל:.*27\/12\/2026/)).toBeTruthy();
    });
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) =>
          String(input) === "/api/sumit/receipts/7201/reassign" &&
          String(init?.method).toUpperCase() === "POST",
      ),
    ).toBe(true);

    // Move receipt back to unassigned via "החזר להמתנה" + confirmation dialog
    await user.click(within(dlg).getByRole("button", { name: /החזר להמתנה קבלה #610/ }));
    const confirmDlg = screen.getByRole("dialog", { name: /להחזיר קבלה ללא שיוך/ });
    await user.click(within(confirmDlg).getByRole("button", { name: "כן, החזר להמתנה" }));

    await waitFor(() => {
      expect(within(dlg).getByRole("tab", { name: "ממתינות לאישור (1)" })).toBeTruthy();
      expect(within(dlg).getByRole("tab", { name: "היסטוריה (0)" })).toBeTruthy();
    });
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) =>
          String(input) === "/api/sumit/receipts/7201/unassign" &&
          String(init?.method).toUpperCase() === "POST",
      ),
    ).toBe(true);
  });

  it("uses an explicit 24-hour time input with normalization and validation", async () => {
    expect(normalizeTime24h("")).toBe("");
    expect(normalizeTime24h("18:00")).toBe("18:00");
    expect(normalizeTime24h("9:30")).toBe("09:30");
    expect(normalizeTime24h("1830")).toBe("18:30");
    expect(normalizeTime24h("930")).toBe("09:30");
    expect(normalizeTime24h("18")).toBe("18:00");
    expect(normalizeTime24h("18.45")).toBe("18:45");
    expect(normalizeTime24h("24:00")).toBeNull();
    expect(normalizeTime24h("18:60")).toBeNull();
    expect(normalizeTime24h("9:5")).toBeNull();
    expect(normalizeTime24h("abc")).toBeNull();

    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    await user.click(document.getElementById("navPerformancesBtn")!);
    await screen.findByRole("heading", { name: "לוח אירועים" });
    await user.click(document.getElementById("newPerformanceBtn")!);

    const perfDlg = document.getElementById("performanceDlg")!;
    const timeInput = within(perfDlg).getByLabelText(/שעה/) as HTMLInputElement;
    expect(timeInput.type).toBe("text");
    expect(timeInput.inputMode).toBe("numeric");

    // Auto-formats 1830 -> 18:30 on blur
    await user.type(timeInput, "1830");
    await user.tab();
    expect(timeInput.value).toBe("18:30");

    // Rejects invalid 24h time with inline alert
    await user.clear(timeInput);
    await user.type(timeInput, "25:00");
    await user.tab();
    expect(within(perfDlg).getByRole("alert").textContent).toContain("24 שעות");
  });

  it("displays payer name, phone, and email on customer card, routes actions to payer, and saves payer edits", async () => {
    const user = userEvent.setup();
    state.customers.push(
      makeCustomer({
        id: 42,
        full_name: "תמר תלמידה",
        phone: "",
        email: "",
        payer_name: "דנה משלמת",
        payer_phone: "053-4445566",
        payer_email: "dana.payer@example.com",
        status: "active",
        products: ["sing_along"],
      }),
    );

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // Search by payer_email finds the student from Today tab (renders quiet directory row)
    const searchInput = screen.getByPlaceholderText(/חיפוש לפי שם, משלם/);
    await user.type(searchInput, "dana.payer");
    const agenda = screen.getByRole("region", { name: "רשימת לקוחות" });
    const row = within(agenda).getByRole("button", { name: "תמר תלמידה" }).closest("article")!;
    expect(row).toBeTruthy();

    // Open customer card drawer
    await user.click(within(row).getByRole("button", { name: "תמר תלמידה" }));
    const drawer = document.getElementById("customerDrawer")!;
    expect(drawer.hasAttribute("open")).toBe(true);

    // Header Call, WhatsApp, and Email route to payer
    const callLink = drawer.querySelector("a.btn-call") as HTMLAnchorElement | null;
    expect(callLink?.getAttribute("href")).toBe("tel:0534445566");
    const drawerWa = drawer.querySelector("button.btn-wa") as HTMLButtonElement;
    const drawerMail = drawer.querySelector("button.btn-mail") as HTMLButtonElement;
    expect(drawerWa.disabled).toBe(false);
    expect(drawerMail.disabled).toBe(false);

    // Dedicated "פרטי משלם" block renders all 3 fields + routing note (no "הורה" payer label)
    expect(within(drawer).getByText("פרטי משלם")).toBeTruthy();
    expect(within(drawer).getByText("כל ההודעות והמיילים נשלחים למשלם")).toBeTruthy();
    expect(within(drawer).getByText("דנה משלמת")).toBeTruthy();
    expect(within(drawer).getByText("053-4445566")).toBeTruthy();
    expect(within(drawer).getByText("dana.payer@example.com")).toBeTruthy();
    expect(drawer.textContent).not.toContain("שם משלם / הורה");

    // Enter Edit mode and verify payer inputs are directly visible
    await user.click(document.getElementById("editProfileBtn")!);
    const payerNameInput = drawer.querySelector('input[name="payer_name"]') as HTMLInputElement;
    const payerPhoneInput = drawer.querySelector('input[name="payer_phone"]') as HTMLInputElement;
    const payerEmailInput = drawer.querySelector('input[name="payer_email"]') as HTMLInputElement;
    expect(payerNameInput.value).toBe("דנה משלמת");
    expect(payerPhoneInput.value).toBe("053-4445566");
    expect(payerEmailInput.value).toBe("dana.payer@example.com");

    // Clearing payer_phone while payer_name is filled shows inline error and blocks saving
    await user.clear(payerPhoneInput);
    expect(within(drawer).getByText("טלפון משלם *")).toBeTruthy();
    expect(within(drawer).getByRole("alert").textContent).toContain("יש להזין טלפון משלם");
    await user.click(within(drawer).getByRole("button", { name: "שמור שינויים" }));
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) => String(url) === "/api/customers/42" && init?.method === "PUT",
      ),
    ).toBe(false);

    // Error toast mounts inside the open modal drawer (so it is not inert) and its X button dismisses it
    const errorToast = document.getElementById("toast")!;
    expect(drawer.contains(errorToast)).toBe(true);
    expect(errorToast.classList.contains("show")).toBe(true);
    await user.click(within(errorToast).getByRole("button", { name: "סגור הודעה" }));
    expect(errorToast.classList.contains("show")).toBe(false);
    expect(drawer.hasAttribute("open")).toBe(true);

    // Filling payer_phone clears the inline error and allows saving
    await user.type(payerPhoneInput, "054-9998877");
    expect(within(drawer).queryByRole("alert")).toBeNull();
    await user.clear(payerEmailInput);
    await user.type(payerEmailInput, "new.payer@example.com");
    await user.click(within(drawer).getByRole("button", { name: "שמור שינויים" }));

    await waitFor(() => {
      const putCall = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === "/api/customers/42" && init?.method === "PUT",
      );
      expect(putCall).toBeTruthy();
      const body = JSON.parse(String(putCall?.[1]?.body)) as Record<string, unknown>;
      expect(body.payer_name).toBe("דנה משלמת");
      expect(body.payer_phone).toBe("054-9998877");
      expect(body.payer_email).toBe("new.payer@example.com");
    });
  });

  it("shows unpaid overdue lessons and performances in Today only after payment due date passes (with 1-click mark paid & undo)", async () => {
    const user = userEvent.setup();
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const yesterdayIso = `${yesterday.getFullYear()}-${pad(yesterday.getMonth() + 1)}-${pad(yesterday.getDate())}`;

    state.config.products.vocal_lesson = {
      title: "שיעור פיתוח קול",
      kind: "lesson",
      default_duration_minutes: 45,
      default_price_ils: 200,
    };
    // Remove all due call dates so Today opens purely because of overdue unpaid events
    state.customers = [
      makeCustomer({
        id: 21,
        full_name: "מאיה לוי",
        phone: "052-4445566",
        status: "active",
        products: ["vocal_lesson"],
        next_contact_date: null,
      }),
      makeCustomer({
        id: 22,
        full_name: "תמר גל",
        phone: "052-7778899",
        status: "active",
        products: ["vocal_lesson"],
        next_contact_date: "2099-01-01",
      }),
      makeCustomer({
        id: 23,
        full_name: "נועה עתיד",
        phone: "052-1110000",
        status: "active",
        products: ["vocal_lesson"],
        next_contact_date: null,
      }),
      makeCustomer({
        id: 24,
        full_name: "מתנ״ס צפון",
        phone: "03-5551122",
        status: "active",
        products: ["sing_along"],
        next_contact_date: null,
      }),
      makeCustomer({
        id: 25,
        full_name: "גן שקד",
        phone: "052-9991111",
        status: "active",
        products: ["vocal_lesson"],
        next_contact_date: null,
      }),
    ];

    const makeLessonPerf = (
      id: number,
      customerId: number,
      customerName: string,
      overrides: Partial<Performance> = {},
    ): Performance => ({
      id,
      customer_id: customerId,
      customer_name: customerName,
      customer_organization: "",
      customer_phone: "052-4445566",
      product_key: "vocal_lesson",
      event_kind: "lesson",
      event_date: "2020-05-10",
      event_time: "16:00",
      duration_minutes: 45,
      location: "סטודיו",
      price_ils: 200,
      status: "scheduled",
      notes: "",
      google_event_id: null,
      google_synced_at: null,
      reminder_sent_at: null,
      thank_you_sent_at: null,
      skip_automations: true,
      payment_reminders_enabled: false,
      payment_status: "unpaid",
      payment_source: "none",
      payment_terms: "same_day",
      created_at: "2020-05-01T10:00:00",
      updated_at: null,
      ...overrides,
    });

    state.performances = [
      // Maya: 1 unpaid past vocal lesson (same_day -> overdue)
      makeLessonPerf(901, 21, "מאיה לוי", { event_date: "2020-05-10", price_ils: 200 }),
      // Tamar: 2 unpaid past vocal lessons + 6 future recurring lessons
      makeLessonPerf(902, 22, "תמר גל", { event_date: "2020-05-01", price_ils: 200 }),
      makeLessonPerf(903, 22, "תמר גל", { event_date: "2020-05-08", price_ils: 200 }),
      ...Array.from({ length: 6 }, (_, i) =>
        makeLessonPerf(910 + i, 22, "תמר גל", {
          event_date: `2099-06-${String(i + 1).padStart(2, "0")}`,
          payment_status: "unpaid",
        }),
      ),
      // Noa: only a future unpaid lesson -> must NOT appear in Today
      makeLessonPerf(920, 23, "נועה עתיד", { event_date: "2099-05-10" }),
      // Matnas: unpaid past regular performance (same_day -> overdue -> MUST appear in Today!)
      makeLessonPerf(921, 24, "מתנ״ס צפון", {
        event_kind: "performance",
        product_key: "sing_along",
        event_date: "2020-05-10",
        price_ils: 3500,
      }),
      // Gan Shaked: unpaid past lesson from yesterday with net_30 -> due date hasn't passed -> must NOT appear in Today!
      makeLessonPerf(922, 25, "גן שקד", {
        event_date: yesterdayIso,
        price_ils: 250,
        payment_terms: "net_30",
      }),
    ];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // Auto-selects Today tab because overdue unpaid lessons & performances exist
    expect(document.getElementById("tab-today")?.getAttribute("aria-selected")).toBe("true");
    expect(document.getElementById("workspaceHeading")?.textContent).toBe("תור להיום · 3");

    const agenda = screen.getByRole("region", { name: "רשימת לקוחות" });
    expect(within(agenda).getByRole("button", { name: "מאיה לוי" })).toBeTruthy();
    expect(within(agenda).getByRole("button", { name: "תמר גל" })).toBeTruthy();
    expect(within(agenda).getByRole("button", { name: "מתנ״ס צפון" })).toBeTruthy();
    expect(within(agenda).getByText(/תשלום פתוח · ₪3,500/)).toBeTruthy();
    expect(within(agenda).queryByRole("button", { name: "נועה עתיד" })).toBeNull();
    expect(within(agenda).queryByRole("button", { name: "גן שקד" })).toBeNull();

    // Tamar's single focus card summarizes 2 unpaid lessons totaling ₪400
    expect(within(agenda).getByText(/2 תשלומים פתוחים · ₪400/)).toBeTruthy();

    // Opening Tamar's drawer surfaces her unpaid ended lessons at the top before the 6 upcoming ones
    await user.click(within(agenda).getByRole("button", { name: "הסדר תשלומים" }));
    const drawer = document.getElementById("customerDrawer")!;
    await waitFor(() => {
      expect(drawer.hasAttribute("open")).toBe(true);
    });
    const drawerPerfItems = Array.from(drawer.querySelectorAll(".drawer-perf-item"));
    expect(drawerPerfItems[0]?.textContent).toContain("01/05");
    expect(drawerPerfItems[1]?.textContent).toContain("08/05");
    await user.click(within(drawer).getByRole("button", { name: "סגור כרטיס לקוח" }));

    // Clicking "סמן כשולם" on Maya settles payment and removes her from Today immediately
    const mayaRow = agenda.querySelector('[data-customer-id="21"]') as HTMLElement;
    const payButtons = within(mayaRow).getAllByRole("button", { name: "סמן כשולם" });
    await user.click(payButtons[0]!);

    await waitFor(() => {
      expect(within(agenda).queryByRole("button", { name: "מאיה לוי" })).toBeNull();
    });
    expect(document.getElementById("workspaceHeading")?.textContent).toBe("תור להיום · 2");

    // Clicking Undo ("בטל") in the toast restores Maya to Today
    const undoBtn = await screen.findByRole("button", { name: "בטל" });
    await user.click(undoBtn);
    await waitFor(() => {
      expect(within(agenda).getByRole("button", { name: "מאיה לוי" })).toBeTruthy();
    });

    // Gan Shaked's deferred lesson is still visibly marked "טרם שולם" + "שוטף + 30" in All Customers drawer
    await user.click(document.getElementById("tab-all")!);
    await user.click(screen.getByRole("button", { name: "גן שקד" }));
    await waitFor(() => {
      expect(drawer.hasAttribute("open")).toBe(true);
    });
    expect(within(drawer).getByText("טרם שולם")).toBeTruthy();
    expect(within(drawer).getByText("שוטף + 30")).toBeTruthy();
  });

  it("always opens on Today tab by default even when there are no due items or unpaid lessons", async () => {
    const user = userEvent.setup();
    state.customers = [
      makeCustomer({
        id: 31,
        full_name: "אורי עתיד",
        phone: "054-1112233",
        status: "active",
        products: ["band"],
        next_contact_date: "2099-01-01",
      }),
    ];
    state.performances = [];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    expect(document.getElementById("tab-today")?.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("היום טופל במלואו!")).toBeTruthy();

    // Switching to All Customers and clicking the brand logo returns to Today even when empty
    await user.click(document.getElementById("tab-all")!);
    expect(document.getElementById("tab-all")?.getAttribute("aria-selected")).toBe("true");
    await user.click(document.getElementById("brandHomeBtn")!);
    expect(document.getElementById("tab-today")?.getAttribute("aria-selected")).toBe("true");
  });

  it("displays Google Calendar sync status and triggers manual sync in PerformancesView", async () => {
    const user = userEvent.setup();
    state.config.google_calendar_configured = true;
    state.config.google_calendar_target = "owner@gmail.com";
    state.performances = [
      {
        id: 801,
        customer_id: 1,
        customer_name: "איתי לוי",
        customer_organization: "",
        customer_phone: "050-1112233",
        product_key: "sing_along",
        event_kind: "performance",
        event_date: "2026-12-28",
        event_time: "20:00",
        duration_minutes: 60,
        location: "תל אביב",
        price_ils: 2000,
        status: "scheduled",
        notes: "",
        google_event_id: "evt_801",
        google_synced_at: "2026-12-26T09:00:00",
        reminder_sent_at: null,
        thank_you_sent_at: null,
        skip_automations: false,
        payment_status: "unpaid",
        created_at: "2026-12-25T10:00:00",
        updated_at: null,
      },
      {
        id: 802,
        customer_id: 2,
        customer_name: "נועה גל",
        customer_organization: "",
        customer_phone: "052-4445566",
        product_key: "vocal_lesson",
        event_kind: "lesson",
        event_date: "2026-12-29",
        event_time: "17:00",
        duration_minutes: 45,
        location: "סטודיו",
        price_ils: 180,
        status: "scheduled",
        notes: "",
        google_event_id: null,
        google_synced_at: null,
        reminder_sent_at: null,
        thank_you_sent_at: null,
        skip_automations: false,
        payment_status: "unpaid",
        created_at: "2026-12-25T11:00:00",
        updated_at: null,
      },
    ];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // Navigate to performances & lessons calendar
    await user.click(document.getElementById("navPerformancesBtn")!);
    await waitFor(() => {
      expect(document.getElementById("googleCalendarSyncStatus")?.textContent).toContain(
        "1 ממתינים לסנכרון ליומן",
      );
    });

    const syncBtn = document.getElementById("syncGoogleCalendarBtn") as HTMLButtonElement;
    expect(syncBtn).toBeTruthy();
    await user.click(syncBtn);

    await waitFor(() => {
      expect(document.getElementById("googleCalendarSyncStatus")?.textContent).toContain(
        "מסונכרן ליומן Google (2)",
      );
    });
    expect(await screen.findByText(/יומן Google סונכרן: נוספו 1/)).toBeTruthy();
  });

  it("renders a Google Calendar-like 24-hour weekly view with proportional lesson blocks, overlaps, untimed bar, navigation, and slot time prefill", async () => {
    const user = userEvent.setup();
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const todayIso = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const sunday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay());
    const dayAt = (offset: number) => {
      const d = new Date(sunday.getFullYear(), sunday.getMonth(), sunday.getDate() + offset);
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    };
    const mondayIso = dayAt(1);
    const wednesdayIso = dayAt(3);
    const nextWeekMondayIso = dayAt(8);

    const makePerf = (
      id: number,
      overrides: Partial<NonNullable<typeof state.performances>[number]>,
    ) => ({
      id,
      customer_id: 1,
      customer_name: "נועה אלון",
      customer_organization: "",
      customer_phone: "050-1111111",
      product_key: "vocal_lesson",
      event_kind: "lesson" as const,
      event_date: mondayIso,
      event_time: "16:00",
      duration_minutes: 45,
      location: "סטודיו",
      price_ils: 200,
      status: "scheduled" as const,
      notes: "",
      google_event_id: null,
      google_synced_at: null,
      reminder_sent_at: null,
      thank_you_sent_at: null,
      skip_automations: false,
      payment_status: "unpaid" as const,
      payment_source: "none" as const,
      created_at: "2026-12-01T10:00:00",
      updated_at: null,
      ...overrides,
    });

    state.performances = [
      makePerf(801, {
        customer_name: "נועה אלון",
        event_date: mondayIso,
        event_time: "16:00",
        duration_minutes: 45,
      }),
      makePerf(802, {
        customer_name: "יעל בר",
        event_date: mondayIso,
        event_time: "16:30",
        duration_minutes: 60,
        payment_status: "paid",
      }),
      makePerf(803, {
        customer_name: "מתנ״ס מרכז",
        event_kind: "performance",
        product_key: "sing_along",
        event_date: wednesdayIso,
        event_time: null,
        duration_minutes: 90,
        price_ils: 3500,
      }),
      makePerf(804, {
        customer_name: "שירה לוי",
        event_date: nextWeekMondayIso,
        event_time: "10:00",
        duration_minutes: 45,
      }),
    ];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    await user.click(document.getElementById("navPerformancesBtn")!);
    await screen.findByRole("heading", { name: "לוח אירועים" });

    // Switch to Weekly View ("לוח שבועי")
    const weekTab = document.getElementById("perfViewWeekBtn")!;
    await user.click(weekTab);
    expect(weekTab.getAttribute("aria-selected")).toBe("true");

    // All 24 hours (00:00 through 23:00) are rendered in the time gutter
    const desktopWeek = document.querySelector(".perf-week-desktop") as HTMLElement;
    expect(desktopWeek).toBeTruthy();
    const hourLabels = Array.from(desktopWeek.querySelectorAll(".perf-week-time-label")).map((el) =>
      el.textContent?.trim(),
    );
    expect(hourLabels).toHaveLength(24);
    expect(hourLabels[0]).toBe("00:00");
    expect(hourLabels[16]).toBe("16:00");
    expect(hourLabels[23]).toBe("23:00");

    // 7 Israeli day columns (Sunday through Saturday)
    const headerDays = desktopWeek.querySelectorAll(".perf-week-day-head");
    expect(headerDays).toHaveLength(7);
    expect(headerDays[0]?.textContent).toContain("א׳");
    expect(headerDays[6]?.textContent).toContain("ש׳");

    // Weekly KPI summarizes total non-canceled events and total scheduled duration
    const kpiLine = document.querySelector(".perf-kpi-line")!;
    expect(kpiLine.textContent).toContain("3 אירועים");
    expect(kpiLine.textContent).toContain("3 שעות ו-15 דק׳");

    // Proportional timed lesson blocks display exact time range & side-by-side overlap widths
    const lesson1 = desktopWeek.querySelector<HTMLButtonElement>('[data-performance-id="801"]')!;
    const lesson2 = desktopWeek.querySelector<HTMLButtonElement>('[data-performance-id="802"]')!;
    expect(lesson1.style.top).toBe("960px"); // 16:00 -> 16 * 60
    expect(lesson1.style.height).toBe("43px"); // 45px - 2px separation
    expect(lesson1.style.inlineSize).toBe("calc(50% - 4px)");
    expect(lesson1.textContent).toContain("16:00–16:45");
    expect(lesson1.textContent).toContain("נועה אלון");

    expect(lesson2.style.top).toBe("990px"); // 16:30 -> 16.5 * 60
    expect(lesson2.style.height).toBe("58px"); // 60px - 2px separation
    expect(lesson2.style.inlineSize).toBe("calc(50% - 4px)");
    expect(lesson2.textContent).toContain("16:30–17:30");

    // Untimed event appears in the sticky "ללא שעה" all-day bar
    const alldayBar = desktopWeek.querySelector(".perf-week-allday-grid") as HTMLElement;
    expect(alldayBar).toBeTruthy();
    expect(within(alldayBar).getByText("מתנ״ס מרכז")).toBeTruthy();

    // Next-week lesson is hidden until clicking "הבא" (next week)
    expect(desktopWeek.querySelector('[data-performance-id="804"]')).toBeNull();
    await user.click(document.getElementById("nextWeekBtn")!);
    expect(desktopWeek.querySelector('[data-performance-id="804"]')).toBeTruthy();
    expect(desktopWeek.querySelector('[data-performance-id="801"]')).toBeNull();

    // Jump back to current week via "היום"
    await user.click(document.getElementById("todayWeekBtn")!);
    expect(desktopWeek.querySelector('[data-performance-id="801"]')).toBeTruthy();

    // Clicking an empty hour slot pre-fills date and HH:MM in PerformanceDialog
    const slot = desktopWeek.querySelector<HTMLButtonElement>(
      `button.perf-week-hour-slot[data-date="${wednesdayIso}"][data-hour="11"]`,
    )!;
    await user.click(slot);
    const perfDlg = document.getElementById("performanceDlg")!;
    expect(perfDlg.hasAttribute("open")).toBe(true);
    const dateInput = within(perfDlg).getByLabelText(/תאריך/) as HTMLInputElement;
    const timeInput = within(perfDlg).getByLabelText(/שעה/) as HTMLInputElement;
    expect(dateInput.value).toBe(wednesdayIso);
    expect(timeInput.value).toBe("11:00");
    expect(todayIso.length).toBe(10);
  });

  it("configures 45-min and 60-min payment links in SettingsDialog and shows duration presets & payment link hint in PerformanceDialog", async () => {
    const user = userEvent.setup();
    const vocalProduct: ProductConfig = {
      key: "vocal_lesson",
      title: "שיעור פיתוח קול",
      summary: "שיעור אישי",
      videos: [],
      pdf: "",
      email_subject: "שיעור פיתוח קול",
      email_body: "היי {first_name}",
      sort_order: 2,
      kind: "lesson",
      default_duration_minutes: 45,
      default_price_ils: 180,
      payment_link: "https://app.sumit.co.il/pay/default",
      payment_links_by_duration: {},
    };
    state.config.products.vocal_lesson = {
      title: vocalProduct.title,
      kind: "lesson",
      default_duration_minutes: 45,
      default_price_ils: 180,
      payment_link: vocalProduct.payment_link,
      payment_links_by_duration: {},
    };
    state.customers[0]!.products = ["vocal_lesson"];

    const baseImpl = fetchMock.getMockImplementation()!;
    const savedPayloads: Array<Record<string, unknown>> = [];
    fetchMock.mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "GET" && url === "/api/settings") {
        const res = makeSettingsResponse();
        res.products.push(vocalProduct);
        return jsonResponse(res);
      }
      if (method === "PUT" && url === "/api/settings/products/vocal_lesson") {
        savedPayloads.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      }
      return baseImpl(input, init);
    });

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // Open Settings -> Shows & Lessons section -> select vocal_lesson
    await user.click(document.getElementById("manageMenuBtn")!);
    await user.click(document.getElementById("settingsBtn")!);
    const settingsPage = document.getElementById("settingsWorkspace")!;
    await within(settingsPage).findByLabelText("שם העסק");
    await user.click(document.getElementById("settingsNav-products")!);
    const productsRail = within(settingsPage).getByLabelText("רשימת שירותים");
    await user.click(within(productsRail).getByRole("button", { name: /שיעור פיתוח קול/ }));

    // Quick-add 45 min and 60 min payment link rows
    await user.click(within(settingsPage).getByRole("button", { name: "הוסף 45 דק׳" }));
    await user.click(within(settingsPage).getByRole("button", { name: "הוסף 60 דק׳" }));
    const urlInputs = Array.from(
      settingsPage.querySelectorAll<HTMLInputElement>('input[name^="payment_link_url_"]'),
    );
    expect(urlInputs).toHaveLength(2);

    // Submitting with duration set but URL empty shows accessible error and does not save
    await user.click(within(settingsPage).getByRole("button", { name: "שמור שירות" }));
    expect(within(settingsPage).getByRole("alert").textContent).toContain("45");
    expect(savedPayloads).toHaveLength(0);

    await user.type(urlInputs[0]!, "https://app.sumit.co.il/pay/vocal-45");
    await user.type(urlInputs[1]!, "https://app.sumit.co.il/pay/vocal-60");

    // Save product and verify payload includes payment_links_by_duration
    await user.click(within(settingsPage).getByRole("button", { name: "שמור שירות" }));
    await waitFor(() => {
      expect(savedPayloads).toHaveLength(1);
    });
    expect(savedPayloads[0]?.payment_links_by_duration).toEqual({
      "45": "https://app.sumit.co.il/pay/vocal-45",
      "60": "https://app.sumit.co.il/pay/vocal-60",
    });

    // Leave Settings and open PerformanceDialog for a new vocal lesson
    await user.click(document.getElementById("settingsBackBtn")!);
    await user.click(document.getElementById("navPerformancesBtn")!);
    await screen.findByRole("heading", { name: "לוח אירועים" });
    await user.click(document.getElementById("newPerformanceBtn")!);

    const perfDlg = document.getElementById("performanceDlg")!;
    await waitFor(() => {
      expect(perfDlg.hasAttribute("open")).toBe(true);
    });
    await user.selectOptions(
      perfDlg.querySelector<HTMLSelectElement>('select[name="product_key"]')!,
      "vocal_lesson",
    );

    // Default 45-min duration shows specific 45-min payment link hint
    expect(within(perfDlg).getByText("יישלח קישור תשלום ייעודי ל-45 דק׳")).toBeTruthy();

    // Clicking the 60-min quick chip switches duration and updates hint
    const chip60 = within(perfDlg).getByRole("button", { name: "60 דק׳" });
    await user.click(chip60);
    expect(chip60.getAttribute("aria-pressed")).toBe("true");
    expect(within(perfDlg).getByText("יישלח קישור תשלום ייעודי ל-60 דק׳")).toBeTruthy();

    // Typing an unmapped duration (30) shows default fallback hint
    const durInput = perfDlg.querySelector<HTMLInputElement>('input[name="duration_minutes"]')!;
    await user.clear(durInput);
    await user.type(durInput, "30");
    expect(within(perfDlg).getByText("יישלח קישור תשלום ברירת המחדל")).toBeTruthy();
  });

  it("lets users mark a vocal student as trusted and pre-populates after-only payment reminders when scheduling", async () => {
    const user = userEvent.setup();
    state.config.products = {
      ...state.config.products,
      vocal_lesson: {
        title: "שיעור פיתוח קול",
        kind: "lesson",
        default_duration_minutes: 45,
        default_price_ils: 200,
      },
    };
    state.customers = [
      {
        ...state.customers[0]!,
        id: 1,
        full_name: "נועה לוי",
        phone: "052-1112233",
        products: ["vocal_lesson"],
        trusted_student: false,
      },
      {
        ...state.customers[0]!,
        id: 2,
        full_name: "אורי כהן",
        phone: "054-2223344",
        products: ["vocal_lesson"],
        trusted_student: true,
      },
    ];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // 1. Trusted customer badge is visible inside CustomerDrawer
    await user.click(document.getElementById("tab-all")!);
    await user.click(screen.getByRole("button", { name: "אורי כהן" }));
    const drawer = document.getElementById("customerDrawer")!;
    expect(drawer.hasAttribute("open")).toBe(true);
    expect(drawer.textContent).toContain("לקוח מהימן");
    await user.click(drawer.querySelector("button.icon-close") as HTMLElement);

    // 2. Open non-trusted customer drawer -> edit -> toggle trusted_student -> save
    await user.click(screen.getByRole("button", { name: "נועה לוי" }));
    expect(drawer.hasAttribute("open")).toBe(true);
    await user.click(within(drawer).getByRole("button", { name: "ערוך פרטים" }));
    const extraSummary = drawer.querySelector(".form-extra-details > summary") as HTMLElement;
    await user.click(extraSummary);
    const trustedCheckbox = within(drawer).getByRole("checkbox", {
      name: /לקוח מהימן/,
    }) as HTMLInputElement;
    expect(trustedCheckbox.checked).toBe(false);
    await user.click(trustedCheckbox);
    expect(trustedCheckbox.checked).toBe(true);
    await user.click(within(drawer).getByRole("button", { name: "שמור שינויים" }));

    await waitFor(() => {
      expect(state.customers.find((c) => c.id === 1)?.trusted_student).toBe(true);
    });
    expect(drawer.textContent).toContain("לקוח מהימן — ללא תזכורת לפני המפגש");
    await user.click(drawer.querySelector("button.icon-close") as HTMLElement);

    // 3. Reset student #1 to non-trusted so we can test BOTH trusted (#2) and regular (#1) in PerformanceDialog
    state.customers[0]!.trusted_student = false;

    await user.click(document.getElementById("navPerformancesBtn")!);
    await screen.findByRole("heading", { name: "לוח אירועים" });
    await user.click(document.getElementById("newPerformanceBtn")!);

    const perfDlg = document.getElementById("performanceDlg")!;
    await user.selectOptions(
      perfDlg.querySelector<HTMLSelectElement>('select[name="product_key"]')!,
      "vocal_lesson",
    );

    const beforeCheck = within(perfDlg).getByRole("checkbox", {
      name: "תזכורת יום לפני האירוע",
    }) as HTMLInputElement;
    const afterCheck = within(perfDlg).getByRole("checkbox", {
      name: "תזכורת יום אחרי האירוע",
    }) as HTMLInputElement;

    // Default with no customer selected -> both checked for a vocal lesson
    expect(beforeCheck.checked).toBe(true);
    expect(afterCheck.checked).toBe(true);

    // Select trusted customer (#2 אורי כהן) -> before auto-unchecked, after stays checked!
    const combo = within(perfDlg).getByPlaceholderText(/חפשי שם לקוח/);
    await user.click(combo);
    await user.type(combo, "אורי");
    await user.click(within(perfDlg).getByRole("option", { name: /אורי כהן/ }));

    expect(beforeCheck.checked).toBe(false);
    expect(afterCheck.checked).toBe(true);
    expect(perfDlg.textContent).toContain("לקוח מהימן");

    // Fill date and save -> persists before=false, after=true and does NOT prompt to send pre-event payment link
    const dateInput = within(perfDlg).getByLabelText(/תאריך/) as HTMLInputElement;
    await user.clear(dateInput);
    await user.type(dateInput, "2026-12-28");
    await user.click(within(perfDlg).getByRole("button", { name: "קבע אירוע" }));

    await waitFor(() => {
      expect(state.performances).toHaveLength(1);
    });
    const savedTrustedLesson = state.performances![0]!;
    expect(savedTrustedLesson.payment_reminder_before_enabled).toBe(false);
    expect(savedTrustedLesson.payment_reminder_after_enabled).toBe(true);
    expect(savedTrustedLesson.payment_reminders_enabled).toBe(true);
    expect(screen.queryByRole("button", { name: "שלח קישור תשלום" })).toBeNull();

    // 4. Schedule an event for non-trusted customer (#1 נועה לוי) -> both pre-checked, user can set after-only manually
    await user.click(document.getElementById("newPerformanceBtn")!);
    await user.selectOptions(
      perfDlg.querySelector<HTMLSelectElement>('select[name="product_key"]')!,
      "vocal_lesson",
    );
    const combo2 = within(perfDlg).getByPlaceholderText(/חפשי שם לקוח/);
    await user.click(combo2);
    await user.type(combo2, "נועה");
    await user.click(within(perfDlg).getByRole("option", { name: /נועה לוי/ }));

    const beforeCheck2 = within(perfDlg).getByRole("checkbox", {
      name: "תזכורת יום לפני האירוע",
    }) as HTMLInputElement;
    const afterCheck2 = within(perfDlg).getByRole("checkbox", {
      name: "תזכורת יום אחרי האירוע",
    }) as HTMLInputElement;
    expect(beforeCheck2.checked).toBe(true);
    expect(afterCheck2.checked).toBe(true);

    // Uncheck only "before" -> after-only notification
    await user.click(beforeCheck2);
    expect(beforeCheck2.checked).toBe(false);
    expect(afterCheck2.checked).toBe(true);

    const dateInput2 = within(perfDlg).getByLabelText(/תאריך/) as HTMLInputElement;
    await user.clear(dateInput2);
    await user.type(dateInput2, "2026-12-29");
    await user.click(within(perfDlg).getByRole("button", { name: "קבע אירוע" }));

    await waitFor(() => {
      expect(state.performances).toHaveLength(2);
    });
    const savedManualAfterOnly = state.performances![1]!;
    expect(savedManualAfterOnly.payment_reminder_before_enabled).toBe(false);
    expect(savedManualAfterOnly.payment_reminder_after_enabled).toBe(true);

    // 5. Edit existing event -> Payment tab displays independent before/after checkboxes and saves changes
    await user.click(document.getElementById("perfViewListBtn")!);
    const noaCard = screen.getByText("נועה לוי").closest("article") as HTMLElement;
    await user.click(within(noaCard).getByRole("button", { name: "ערוך" }));
    await user.click(within(perfDlg).getByRole("tab", { name: /תשלום ותזכורות/ }));
    const editBefore = within(perfDlg).getByRole("checkbox", {
      name: "תזכורת יום לפני האירוע",
    }) as HTMLInputElement;
    const editAfter = within(perfDlg).getByRole("checkbox", {
      name: "תזכורת יום אחרי האירוע",
    }) as HTMLInputElement;
    expect(editBefore.checked).toBe(false);
    expect(editAfter.checked).toBe(true);

    await user.click(editBefore);
    await user.click(within(perfDlg).getByRole("button", { name: "שמור שינויים" }));
    await waitFor(() => {
      expect(state.performances![1]!.payment_reminder_before_enabled).toBe(true);
    });
  });

  it("shows warning badge in InboxSheet for incomplete Google Calendar lessons and lets user fix fields and create the lesson", async () => {
    const user = userEvent.setup();
    state.config.google_calendar_configured = true;
    state.config.gemini_configured = true;
    state.config.products = {
      ...state.config.products,
      vocal_lesson: {
        title: "שיעור פיתוח קול",
        kind: "lesson",
        default_duration_minutes: 45,
        default_price_ils: 180,
        payment_link: "",
      },
    };
    state.notifications = [
      {
        id: 77,
        customer_id: null,
        kind: "calendar_lesson_review",
        text: 'אירוע חדש מיומן Google ("שיעור פיתוח קול שירה", 29/12/2026) דורש בדיקה והשלמה לפני יצירת שיעור: לא זוהה תלמיד/ה במערכת · חסרה שעת שיעור',
        created_at: "2026-12-28T09:00:00",
        read: false,
      },
    ];
    state.pending_calendar_lessons = [
      {
        id: 12,
        google_event_id: "gcal_evt_missing_1",
        calendar_id: "owner@gmail.com",
        remote_updated_at: "2026-12-28T09:00:00Z",
        event_summary: "שיעור פיתוח קול שירה",
        event_description: "שיעור ניסיון",
        event_location: "סטודיו",
        event_date: "2026-12-29",
        event_time: null,
        duration_minutes: 45,
        is_recurring: false,
        recurrence_rule: null,
        status: "pending_review",
        extracted: {
          classification: "lesson",
          confidence: "medium",
          customer_id: null,
          student_name: "שירה דוד",
          student_phone: "052-7778899",
          student_email: null,
          product_key: "vocal_lesson",
          event_date: "2026-12-29",
          event_time: null,
          duration_minutes: 45,
          price_ils: 180,
          location: "סטודיו",
          notes: "שיעור ניסיון",
          reason: "התלמידה שירה דוד לא נמצאה במערכת וחסרה שעה",
        },
        missing_fields: ["customer", "event_time"],
        error_message: "",
        created_performance_id: null,
        matched_customer_id: null,
        notification_id: 77,
        created_at: "2026-12-28T09:00:00",
        updated_at: "2026-12-28T09:00:00",
        resolved_at: null,
      },
    ];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // Header Inbox bell shows deduplicated count (1) and InboxSheet exposes fix action
    const inboxBtn = document.getElementById("headerInboxBtn")!;
    expect(inboxBtn.textContent).toContain("1");
    await user.click(inboxBtn);
    const inboxDlg = document.getElementById("inboxSheetDialog")!;
    await user.click(within(inboxDlg).getByRole("button", { name: "תקן וצור אירוע" }));

    const dlg = document.getElementById("calendarLessonImportsDlg") as HTMLElement;
    expect(dlg).toBeTruthy();
    await within(dlg).findByText("שיעור פיתוח קול שירה");
    expect(within(dlg).getByText("לא זוהה לקוח")).toBeTruthy();
    expect(within(dlg).getByText("חסרה שעה")).toBeTruthy();

    // Quick-create the new customer inline (prefilled from Gemini extraction)
    await user.click(within(dlg).getByRole("button", { name: /\+ לקוח חדש/ }));
    const quickNameInput = within(dlg).getByDisplayValue("שירה דוד") as HTMLInputElement;
    expect(quickNameInput).toBeTruthy();
    await user.click(within(dlg).getByRole("button", { name: "שמור לקוח ובחר" }));

    await waitFor(() => {
      expect(state.customers.some((c) => c.full_name === "שירה דוד")).toBe(true);
    });

    // Fill the missing event start time and submit
    const timeInput = within(dlg).getByLabelText(/שעה/) as HTMLInputElement;
    await user.type(timeInput, "17:30");
    await user.click(within(dlg).getByRole("button", { name: "צור אירוע" }));

    await waitFor(() => {
      expect(state.performances).toHaveLength(1);
    });
    expect(state.performances![0]!.customer_name).toBe("שירה דוד");
    expect(state.performances![0]!.event_date).toBe("2026-12-29");
    expect(state.performances![0]!.event_time).toBe("17:30");
    expect(state.pending_calendar_lessons).toHaveLength(0);
    expect(document.querySelector("#headerInboxBtn .header-inbox-badge")).toBeNull();
  });

  it("pre-checks weekly recurring series option for incomplete weekly calendar events and sends create_recurring_weekly + series_end_date", async () => {
    const user = userEvent.setup();
    state.config.google_calendar_configured = true;
    state.config.gemini_configured = true;
    state.config.products = {
      ...state.config.products,
      vocal_lesson: {
        title: "שיעור פיתוח קול",
        kind: "lesson",
        default_duration_minutes: 45,
        default_price_ils: null,
        payment_link: "",
      },
    };
    state.pending_calendar_lessons = [
      {
        id: 21,
        google_event_id: "gcal_weekly_pending_1",
        calendar_id: "owner@gmail.com",
        remote_updated_at: "2026-12-28T09:00:00Z",
        event_summary: "שיעור שבועי דנה",
        event_description: "שיעור קבוע",
        event_location: "סטודיו",
        event_date: "2026-12-29",
        event_time: "18:00",
        duration_minutes: 45,
        is_recurring: true,
        recurrence_rule: "RRULE:FREQ=WEEKLY;UNTIL=20270331",
        status: "pending_review",
        extracted: {
          classification: "lesson",
          confidence: "high",
          customer_id: 1,
          student_name: "דנה כהן",
          student_phone: null,
          student_email: null,
          product_key: "vocal_lesson",
          event_date: "2026-12-29",
          event_time: "18:00",
          duration_minutes: 45,
          price_ils: null,
          location: "סטודיו",
          notes: "שיעור קבוע",
          reason: "חסר מחיר לשיעור",
          is_recurring_weekly: true,
          series_end_date: "2027-03-31",
        },
        missing_fields: ["price_ils"],
        error_message: "",
        created_performance_id: null,
        matched_customer_id: 1,
        notification_id: null,
        created_at: "2026-12-28T09:00:00",
        updated_at: "2026-12-28T09:00:00",
        resolved_at: null,
      },
    ];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    await user.click(document.getElementById("headerInboxBtn")!);
    await user.click(
      within(document.getElementById("inboxSheetDialog")!).getByRole("button", {
        name: "השלם וצור אירוע",
      }),
    );
    const dlg = document.getElementById("calendarLessonImportsDlg") as HTMLElement;
    await within(dlg).findByText("שיעור שבועי דנה");

    // Weekly recurring checkbox is pre-checked and end date is prefilled from UNTIL
    const recCheck = within(dlg).getByRole("checkbox", {
      name: "קבע כסדרת אירועים קבועה",
    }) as HTMLInputElement;
    expect(recCheck.checked).toBe(true);
    const endDateInput = within(dlg).getByLabelText("עד תאריך (אופציונלי)") as HTMLInputElement;
    expect(endDateInput.value).toBe("2027-03-31");

    // Fill missing price and submit as weekly series
    const priceInput = within(dlg).getByLabelText(/מחיר/) as HTMLInputElement;
    await user.type(priceInput, "200");
    await user.click(within(dlg).getByRole("button", { name: "צור סדרה שבועית" }));

    await waitFor(() => {
      expect(state.pending_calendar_lessons).toHaveLength(0);
    });
    const approveCall = fetchMock.mock.calls.find(
      ([url, init]) =>
        typeof url === "string" &&
        url === "/api/calendar/lesson-imports/21/approve" &&
        (init?.method ?? "GET").toUpperCase() === "POST",
    );
    expect(approveCall).toBeTruthy();
    const sentPayload = JSON.parse(String(approveCall![1]?.body ?? "{}")) as Record<string, unknown>;
    expect(sentPayload.create_recurring_weekly).toBe(true);
    expect(sentPayload.recurrence_interval_weeks).toBe(1);
    expect(sentPayload.series_end_date).toBe("2027-03-31");
    expect(sentPayload.price_ils).toBe(200);
  });

  it("shows pending Sumit receipt indications on student row, drawer, and scheduling dialog, and settles on schedule (with opt-out and bundle safety)", async () => {
    const user = userEvent.setup();
    state.customers = [
      makeCustomer({
        id: 1,
        full_name: "נועה לוי",
        phone: "052-1112233",
        status: "active",
        products: ["vocal_lesson"],
        lesson_default_price_ils: 180,
      }),
      makeCustomer({
        id: 2,
        full_name: "גיל כרטיסייה",
        phone: "052-9998877",
        status: "active",
        products: ["vocal_lesson"],
        lesson_default_price_ils: 180,
      }),
      makeCustomer({
        id: 3,
        full_name: "מאיה כפולה",
        phone: "052-5556677",
        status: "active",
        products: ["vocal_lesson"],
        lesson_default_price_ils: 180,
      }),
    ];
    state.pending_sumit_receipts = [
      {
        doc_id: 6101,
        doc_number: 801,
        doc_date: "2026-12-25",
        customer_name: "נועה לוי",
        customer_phone: "052-1112233",
        customer_email: null,
        description: "שיעור פיתוח קול",
        total_agorot: 18000,
        doc_type: 405,
        is_credit: false,
        items: [{ name: "שיעור פיתוח קול", quantity: 1, total: 18000 }],
        status: "pending_review",
        matched_customer_id: 1,
        matched_performance_ids: [],
        ai_suggestion: null,
        resolution_note: "",
        sheet_synced_at: null,
        created_at: "2026-12-25T10:00:00",
        resolved_at: null,
      },
      {
        doc_id: 6102,
        doc_number: 802,
        doc_date: "2026-12-24",
        customer_name: "גיל כרטיסייה",
        customer_phone: "052-9998877",
        customer_email: null,
        description: "כרטיסייה 3 שיעורים",
        total_agorot: 54000,
        doc_type: 405,
        is_credit: false,
        items: [{ name: "כרטיסייה", quantity: 3, total: 54000 }],
        status: "pending_review",
        matched_customer_id: 2,
        matched_performance_ids: [],
        ai_suggestion: null,
        resolution_note: "",
        sheet_synced_at: null,
        created_at: "2026-12-24T10:00:00",
        resolved_at: null,
      },
      {
        doc_id: 6103,
        doc_number: 803,
        doc_date: "2026-12-20",
        customer_name: "מאיה כפולה",
        customer_phone: "052-5556677",
        customer_email: null,
        description: "שיעור 1",
        total_agorot: 18000,
        doc_type: 405,
        is_credit: false,
        items: [{ name: "שיעור פיתוח קול", quantity: 1, total: 18000 }],
        status: "pending_review",
        matched_customer_id: 3,
        matched_performance_ids: [],
        ai_suggestion: null,
        resolution_note: "",
        sheet_synced_at: null,
        created_at: "2026-12-20T10:00:00",
        resolved_at: null,
      },
      {
        doc_id: 6104,
        doc_number: 804,
        doc_date: "2026-12-26",
        customer_name: "מאיה כפולה",
        customer_phone: "052-5556677",
        customer_email: null,
        description: "שיעור 2",
        total_agorot: 18000,
        doc_type: 405,
        is_credit: false,
        items: [{ name: "שיעור פיתוח קול", quantity: 1, total: 18000 }],
        status: "pending_review",
        matched_customer_id: 3,
        matched_performance_ids: [],
        ai_suggestion: null,
        resolution_note: "",
        sheet_synced_at: null,
        created_at: "2026-12-26T10:00:00",
        resolved_at: null,
      },
    ];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // 1. CustomerTable shows pending receipt pill for students with pending receipts
    await user.click(document.getElementById("tab-all")!);
    const noaRow = screen.getByRole("button", { name: "נועה לוי" }).closest("article") as HTMLElement;
    expect(within(noaRow).getByText(/קבלה ממתינה · ₪180/)).toBeTruthy();
    const mayaRow = screen.getByRole("button", { name: "מאיה כפולה" }).closest("article") as HTMLElement;
    expect(within(mayaRow).getByText("2 קבלות ממתינות")).toBeTruthy();

    // 2. CustomerDrawer also shows pending receipt summary
    await user.click(within(noaRow).getByRole("button", { name: "נועה לוי" }));
    const drawer = document.getElementById("customerDrawer") as HTMLElement;
    expect(within(drawer).getByText("קבלות ממתינות (Sumit)")).toBeTruthy();
    expect(within(drawer).getByText(/קבלה #801/)).toBeTruthy();

    // 3. Schedule event for נועה לוי -> single pending receipt pre-checked, actionable button, settles on submit
    await user.click(within(drawer).getByRole("button", { name: /קבע אירוע/ }));
    const perfDlg = document.getElementById("performanceDlg") as HTMLElement;
    const settleCheckbox = within(perfDlg).getByRole("checkbox", {
      name: /סגור ושייך קבלה #801/,
    }) as HTMLInputElement;
    expect(settleCheckbox.checked).toBe(true);
    expect(within(perfDlg).getByRole("button", { name: "קבע אירוע ושייך קבלה" })).toBeTruthy();

    // Unchecking switches button back to regular "קבע אירוע", re-checking restores it
    await user.click(settleCheckbox);
    expect(settleCheckbox.checked).toBe(false);
    expect(within(perfDlg).getByRole("button", { name: "קבע אירוע" })).toBeTruthy();
    await user.click(settleCheckbox);
    expect(settleCheckbox.checked).toBe(true);

    const dateInput = within(perfDlg).getByLabelText(/תאריך/) as HTMLInputElement;
    await user.clear(dateInput);
    await user.type(dateInput, "2026-12-29");
    await user.click(within(perfDlg).getByRole("button", { name: "קבע אירוע ושייך קבלה" }));

    await waitFor(() => {
      expect(state.performances).toHaveLength(1);
    });
    expect(state.performances![0]!.payment_status).toBe("paid");
    expect(state.performances![0]!.payment_source).toBe("sumit");
    expect(state.performances![0]!.sumit_doc_id).toBe(6101);
    expect(state.pending_sumit_receipts!.some((r) => r.doc_id === 6101)).toBe(false);
    // Should NOT prompt to send a payment link since event was settled by receipt
    expect(screen.queryByRole("button", { name: "שלח קישור תשלום" })).toBeNull();

    // 4. Bundle receipt for גיל כרטיסייה is NOT pre-checked and shows safety warning
    await user.click(within(drawer).getByRole("button", { name: "סגור כרטיס לקוח" }));
    await user.click(screen.getByRole("button", { name: "גיל כרטיסייה" }));
    await user.click(within(drawer).getByRole("button", { name: /קבע אירוע/ }));
    const bundleCheck = within(perfDlg).getByRole("checkbox", {
      name: /סגור ושייך קבלה #802/,
    }) as HTMLInputElement;
    expect(bundleCheck.checked).toBe(false);
    expect(within(perfDlg).getByText(/ייתכן שזו כרטיסייה/)).toBeTruthy();
    expect(within(perfDlg).getByRole("button", { name: "קבע אירוע" })).toBeTruthy();
    await user.click(within(perfDlg).getByRole("button", { name: "ביטול" }));

    // 5. Multiple pending receipts for מאיה כפולה show radio buttons (oldest #803 pre-selected) + opt-out
    await user.click(within(drawer).getByRole("button", { name: "סגור כרטיס לקוח" }));
    await user.click(screen.getByRole("button", { name: "מאיה כפולה" }));
    await user.click(within(drawer).getByRole("button", { name: /קבע אירוע/ }));
    const radio803 = within(perfDlg).getByRole("radio", { name: /קבלה #803/ }) as HTMLInputElement;
    const radio804 = within(perfDlg).getByRole("radio", { name: /קבלה #804/ }) as HTMLInputElement;
    const radioSkip = within(perfDlg).getByRole("radio", {
      name: /אל תשייך קבלה כעת/,
    }) as HTMLInputElement;
    expect(radio803.checked).toBe(true);
    expect(radio804.checked).toBe(false);
    expect(radioSkip.checked).toBe(false);

    // Choose #804 explicitly and submit
    await user.click(radio804);
    expect(radio804.checked).toBe(true);
    const dateInput2 = within(perfDlg).getByLabelText(/תאריך/) as HTMLInputElement;
    await user.clear(dateInput2);
    await user.type(dateInput2, "2026-12-30");
    await user.click(within(perfDlg).getByRole("button", { name: "קבע אירוע ושייך קבלה" }));

    await waitFor(() => {
      expect(state.performances).toHaveLength(2);
    });
    expect(state.performances![1]!.sumit_doc_id).toBe(6104);
    expect(state.pending_sumit_receipts!.some((r) => r.doc_id === 6104)).toBe(false);
    expect(state.pending_sumit_receipts!.some((r) => r.doc_id === 6103)).toBe(true);
  });

  it("explicitly indicates when scheduling a lesson or recurring series will consume a prepaid כרטיסייה slot", async () => {
    const user = userEvent.setup();
    state.config.products = {
      ...state.config.products,
      vocal_lesson: {
        title: "שיעור פיתוח קול",
        kind: "lesson",
        uses_prepaid_credits: true,
        supports_recurrence: true,
        default_duration_minutes: 45,
        default_price_ils: 180,
      },
    };
    state.customers = [
      makeCustomer({
        id: 1,
        full_name: "דניאל כרטיסייה",
        phone: "052-7778899",
        status: "active",
        products: ["vocal_lesson"],
        lesson_default_price_ils: 180,
        prepaid_lesson_credits: 3,
      }),
    ];
    state.pending_sumit_receipts = [
      {
        doc_id: 6201,
        doc_number: 901,
        doc_date: "2026-12-26",
        customer_name: "דניאל כרטיסייה",
        customer_phone: "052-7778899",
        customer_email: null,
        description: "שיעור פיתוח קול",
        total_agorot: 18000,
        doc_type: 405,
        is_credit: false,
        items: [{ name: "שיעור פיתוח קול", quantity: 1, total: 18000 }],
        status: "pending_review",
        matched_customer_id: 1,
        matched_performance_ids: [],
        ai_suggestion: null,
        resolution_note: "",
        sheet_synced_at: null,
        created_at: "2026-12-26T10:00:00",
        resolved_at: null,
      },
    ];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    await user.click(document.getElementById("tab-all")!);
    await user.click(screen.getByRole("button", { name: "דניאל כרטיסייה" }));
    const drawer = document.getElementById("customerDrawer") as HTMLElement;
    await user.click(within(drawer).getByRole("button", { name: /קבע אירוע/ }));

    const perfDlg = document.getElementById("performanceDlg") as HTMLElement;
    // Defaults to consuming a prepaid credit (pending receipt unchecked when credits > 0)
    expect(within(perfDlg).getByText(/כרטיסייה פעילה · נותרו 3 זיכויים/)).toBeTruthy();
    expect(
      within(perfDlg).getByText(/מפגש זה ינוצל אוטומטית מהכרטיסייה \(יישארו 2 זיכויים ביתרה\)/),
    ).toBeTruthy();
    expect(
      within(perfDlg).getByRole("button", { name: "קבע אירוע (ניצול כרטיסייה)" }),
    ).toBeTruthy();

    // Selecting weekly recurring updates the bundle consumption message & submit button
    const weeklyRadio = within(perfDlg).getByRole("radio", {
      name: "כל שבוע",
    }) as HTMLInputElement;
    const oneTimeRadio = within(perfDlg).getByRole("radio", {
      name: "חד-פעמי",
    }) as HTMLInputElement;
    await user.click(weeklyRadio);
    expect(
      within(perfDlg).getByText(/3 המפגשים הראשונים בסדרה ינוצלו אוטומטית מהכרטיסייה/),
    ).toBeTruthy();
    expect(
      within(perfDlg).getByRole("button", { name: "קבע סדרה (ניצול כרטיסייה)" }),
    ).toBeTruthy();
    await user.click(oneTimeRadio);

    // Explicitly selecting the pending receipt switches credit hint to inactive ("לא תנוצל")
    const settleCheck = within(perfDlg).getByRole("checkbox", {
      name: /סגור ושייך קבלה #901/,
    }) as HTMLInputElement;
    expect(settleCheck.checked).toBe(false);
    await user.click(settleCheck);
    expect(within(perfDlg).getByText(/לא תנוצל כי נבחרה קבלה לשיוך/)).toBeTruthy();
    expect(within(perfDlg).getByRole("button", { name: "קבע אירוע ושייך קבלה" })).toBeTruthy();
  });

  it("allows documenting a manual physical cash receipt from the Receipts dialog, filtering by source, and deleting it", async () => {
    const user = userEvent.setup();
    state.config = {
      ...state.config,
      income_sheet_configured: true,
      sumit_sync_configured: true,
    };
    state.customers = [
      makeCustomer({
        id: 1,
        full_name: "מאיה מזומן",
        phone: "050-5551234",
        products: ["vocal_lesson"],
        lesson_default_price_ils: 180,
        status: "active",
      }),
      makeCustomer({
        id: 2,
        full_name: "תלמיד אחר",
        phone: "054-1119999",
        products: ["vocal_lesson"],
        lesson_default_price_ils: 200,
        status: "active",
      }),
    ];
    state.performances = [
      {
        id: 501,
        customer_id: 1,
        customer_name: "מאיה מזומן",
        customer_organization: "",
        customer_phone: "050-5551234",
        product_key: "vocal_lesson",
        event_kind: "lesson",
        event_date: "2026-12-29",
        event_time: "17:00",
        duration_minutes: 45,
        location: "",
        price_ils: 180,
        status: "scheduled",
        notes: "",
        google_event_id: null,
        google_synced_at: null,
        reminder_sent_at: null,
        thank_you_sent_at: null,
        skip_automations: false,
        payment_status: "unpaid",
        payment_source: "none",
        paid_at: null,
        sumit_doc_id: null,
        sumit_doc_number: null,
        created_at: "2026-12-28T10:00:00",
        updated_at: null,
      },
      {
        id: 502,
        customer_id: 2,
        customer_name: "תלמיד אחר",
        customer_organization: "",
        customer_phone: "054-1119999",
        product_key: "vocal_lesson",
        event_kind: "lesson",
        event_date: "2026-12-30",
        event_time: "18:00",
        duration_minutes: 45,
        location: "",
        price_ils: 200,
        status: "scheduled",
        notes: "",
        google_event_id: null,
        google_synced_at: null,
        reminder_sent_at: null,
        thank_you_sent_at: null,
        skip_automations: false,
        payment_status: "unpaid",
        payment_source: "none",
        paid_at: null,
        sumit_doc_id: null,
        sumit_doc_number: null,
        created_at: "2026-12-28T10:00:00",
        updated_at: null,
      },
    ];
    state.pending_sumit_receipts = [];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // Open Receipts dialog via header menu
    await user.click(document.getElementById("manageMenuBtn")!);
    await user.click(document.getElementById("sumitReceiptsBtn")!);

    const dlg = document.getElementById("sumitReceiptsDlg") as HTMLElement;
    expect(dlg).toBeTruthy();
    await user.click(within(dlg).getByRole("button", { name: /הוסף קבלה ידנית/ }));

    // Only a single customer combobox (no duplicate customer name text field)
    expect(within(dlg).queryByLabelText(/שם הלקוח בקבלה/)).toBeNull();
    const customerInput = within(dlg).getByRole("combobox", { name: /לקוח/ });
    await user.click(customerInput);
    await user.click(within(dlg).getByRole("option", { name: /מאיה מזומן/ }));

    // Selecting מאיה מזומן filters events strictly to her events (hides תלמיד אחר) and auto-fills default price
    expect(within(dlg).getByText(/אירועים פתוחים של מאיה מזומן/)).toBeTruthy();
    expect(within(dlg).queryByRole("checkbox", { name: /תלמיד אחר/ })).toBeNull();

    const docNumberInput = within(dlg).getByLabelText(/מספר קבלה/);
    await user.type(docNumberInput, "1042");

    // Selecting מאיה מזומן auto-filled ₪180 and deterministically matched her open ₪180 lesson
    const lessonCheckbox = within(dlg).getByRole("checkbox", {
      name: /מאיה מזומן/,
    }) as HTMLInputElement;
    expect(lessonCheckbox.checked).toBe(true);

    // Changing amount to mismatch (₪150) clears auto-match; manually selecting the lesson shows non-blocking warning while keeping Save enabled
    const amountInput = within(dlg).getByLabelText(/סכום \(₪\)/);
    await user.clear(amountInput);
    await user.type(amountInput, "150");
    if (!lessonCheckbox.checked) {
      await user.click(lessonCheckbox);
    }
    expect(within(dlg).getByText(/שים לב: סכום הקבלה/)).toBeTruthy();
    expect(within(dlg).getByText(/עדיין ניתן לשמור/)).toBeTruthy();
    expect(
      (within(dlg).getByRole("button", { name: /שמור קבלה ידנית/ }) as HTMLButtonElement).disabled,
    ).toBe(false);

    // Restoring matching amount clears the warning
    await user.clear(amountInput);
    await user.type(amountInput, "180");
    expect(within(dlg).queryByText(/שים לב: סכום הקבלה/)).toBeNull();

    // Sheet preview confirms cash + receiptIssued = כן
    expect(within(dlg).getByText(/שולם במזומן/)).toBeTruthy();
    expect(within(dlg).getByText("כן")).toBeTruthy();

    await user.click(within(dlg).getByRole("button", { name: /שמור קבלה ידנית/ }));

    // History view now shows the recorded manual cash receipt with its badge and delete button
    await waitFor(() => {
      expect(within(dlg).getByText(/#1042 · מאיה מזומן/)).toBeTruthy();
    });
    expect(within(dlg).getByText("ידנית · מזומן")).toBeTruthy();
    expect(state.performances![0]!.payment_status).toBe("paid");
    expect(state.performances![0]!.payment_source).toBe("manual_cash");
    expect(state.performances![0]!.sumit_doc_number).toBe(1042);

    // Filter by source -> Sumit hides it, manual shows it
    const sourceSelect = within(dlg).getByLabelText("סינון היסטוריה לפי מקור");
    await user.selectOptions(sourceSelect, "sumit");
    expect(within(dlg).getByText(/לא נמצאו קבלות תואמות/)).toBeTruthy();
    await user.selectOptions(sourceSelect, "manual");
    expect(within(dlg).getByText(/#1042 · מאיה מזומן/)).toBeTruthy();

    // Delete the manual receipt and confirm
    await user.click(within(dlg).getByRole("button", { name: /מחק קבלה ידנית #1042/ }));
    const confirmDlg = document.getElementById("confirmDlg") as HTMLElement;
    await user.click(within(confirmDlg).getByRole("button", { name: "כן, מחק קבלה" }));

    await waitFor(() => {
      expect(state.pending_sumit_receipts).toHaveLength(0);
    });
    expect(state.performances![0]!.payment_status).toBe("unpaid");
  });

  it("lets the user set payment_terms with live due-date preview and disables before-reminder on deferred terms", async () => {
    const user = userEvent.setup();
    state.config.products.vocal_lesson = {
      title: "שיעור מוזיקה בגן",
      kind: "lesson",
      default_duration_minutes: 45,
      default_price_ils: 250,
    };
    state.customers = [
      makeCustomer({
        id: 51,
        full_name: "גן שקד",
        phone: "052-1234567",
        status: "active",
        products: ["vocal_lesson"],
        next_contact_date: null,
      }),
    ];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    await user.click(document.getElementById("tab-all")!);
    await user.click(screen.getByRole("button", { name: "גן שקד" }));
    const drawer = document.getElementById("customerDrawer") as HTMLElement;
    await user.click(within(drawer).getByRole("button", { name: /קבע אירוע/ }));

    const perfDlg = document.getElementById("performanceDlg") as HTMLElement;
    const dateInput = within(perfDlg).getByLabelText(/תאריך/) as HTMLInputElement;
    await user.clear(dateInput);
    await user.type(dateInput, "2026-04-06");

    const termsSelect = within(perfDlg).getByLabelText("תנאי תשלום") as HTMLSelectElement;
    expect(termsSelect.value).toBe("same_day");

    await user.selectOptions(termsSelect, "end_of_month");
    expect(termsSelect.value).toBe("end_of_month");
    expect(within(perfDlg).getByText(/מועד תשלום: 30\/04\/2026/)).toBeTruthy();

    // Day-before reminder is automatically disabled for deferred terms
    const beforeCheck = perfDlg.querySelector(
      'input[name="payment_reminder_before_enabled"]',
    ) as HTMLInputElement;
    expect(beforeCheck.disabled).toBe(true);
    expect(beforeCheck.checked).toBe(false);

    // Select weekly recurring and submit -> sends payment_terms: "end_of_month" and interval_weeks: 1 to /api/recurring-series
    const weeklyRadio = within(perfDlg).getByRole("radio", {
      name: "כל שבוע",
    }) as HTMLInputElement;
    await user.click(weeklyRadio);
    await user.click(within(perfDlg).getByRole("button", { name: "קבע סדרה שבועית" }));

    await waitFor(() => {
      const seriesCall = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === "/api/recurring-series" && (init as RequestInit | undefined)?.method === "POST",
      );
      expect(seriesCall).toBeTruthy();
      const payload = JSON.parse(String((seriesCall![1] as RequestInit).body ?? "{}")) as Record<
        string,
        unknown
      >;
      expect(payload.payment_terms).toBe("end_of_month");
      expect(payload.payment_reminder_before_enabled).toBe(false);
      expect(payload.interval_weeks).toBe(1);
    });
  });

  it("supports settling 4 monthly kindergarten lessons with 1 Sumit receipt via quick-select and exact-sum badge", async () => {
    const user = userEvent.setup();
    state.config.sumit_sync_configured = true;
    state.config.income_sheet_configured = true;
    state.customers = [
      makeCustomer({
        id: 61,
        full_name: "גן שקד",
        phone: "052-1234567",
        status: "active",
        products: ["vocal_lesson"],
        next_contact_date: null,
      }),
    ];
    state.performances = ["2026-04-06", "2026-04-13", "2026-04-20", "2026-04-27"].map(
      (date, idx) => ({
        id: 600 + idx,
        customer_id: 61,
        customer_name: "גן שקד",
        customer_organization: "גן שקד",
        customer_phone: "052-1234567",
        product_key: "vocal_lesson",
        event_kind: "lesson",
        event_date: date,
        event_time: "09:30",
        duration_minutes: 45,
        location: "גן שקד",
        price_ils: 250,
        status: "scheduled",
        notes: "",
        google_event_id: null,
        google_synced_at: null,
        reminder_sent_at: null,
        thank_you_sent_at: null,
        skip_automations: false,
        series_id: 12,
        payment_status: "unpaid",
        payment_source: "none",
        payment_terms: "end_of_month",
        created_at: "2026-04-01T10:00:00",
        updated_at: null,
      }),
    );
    state.pending_sumit_receipts = [
      {
        doc_id: 8801,
        doc_number: 8801,
        doc_date: "2026-04-30",
        customer_name: "גן שקד",
        customer_phone: "052-1234567",
        customer_email: null,
        description: "חוג מוזיקה אפריל",
        total_agorot: 100000,
        doc_type: 2,
        is_credit: false,
        items: [{ name: "חוג מוזיקה אפריל", quantity: 1, total: 100000 }],
        status: "pending_review",
        matched_customer_id: 61,
        matched_performance_ids: [],
        ai_suggestion: null,
        resolution_note: "",
        sheet_synced_at: null,
        created_at: "2026-04-30T15:00:00",
        resolved_at: null,
      },
    ];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // Open Receipts dialog via header Inbox bell
    await user.click(document.getElementById("headerInboxBtn")!);
    await user.click(
      within(document.getElementById("inboxSheetDialog")!).getByRole("button", {
        name: "בדוק קבלות",
      }),
    );
    const sumitDlg = await screen.findByRole("dialog", { name: /קבלות והתאמה לאקסל הכנסות/ });

    // Past-only quick-select button should not be shown
    expect(within(sumitDlg).queryByRole("button", { name: /מפגשים עד תאריך הקבלה/ })).toBeNull();

    // Select all 4 April events directly from the chronological checklist
    const checkboxes = within(sumitDlg).getAllByRole("checkbox");
    expect(checkboxes.length).toBeGreaterThanOrEqual(4);
    for (let i = 0; i < 4; i += 1) {
      await user.click(checkboxes[i]!);
    }

    expect(within(sumitDlg).getByText(/נבחרו 4 אירועים · סה״כ ₪1,000/)).toBeTruthy();
    expect(within(sumitDlg).getByText("תואם לסכום הקבלה ✓")).toBeTruthy();

    await user.click(within(sumitDlg).getByRole("button", { name: "אשר ובצע" }));

    await waitFor(() => {
      const resolveCall = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === "/api/sumit/receipts/8801/resolve" &&
          (init as RequestInit | undefined)?.method === "POST",
      );
      expect(resolveCall).toBeTruthy();
      const payload = JSON.parse(String((resolveCall![1] as RequestInit).body ?? "{}")) as {
        action: string;
        performance_ids: number[];
      };
      expect(payload.action).toBe("match_events");
      expect([...payload.performance_ids].sort((a, b) => a - b)).toEqual([600, 601, 602, 603]);
    });
  });

  it("keeps PaymentRemindersStrip for day-before reminders only, consolidates overdue reminders into Today with 'תזכורת וואטסאפ' & 'דחה תזכורת', and supports Undo", async () => {
    const user = userEvent.setup();
    const today = localTodayIso();
    const tomorrowIso = computeReminderSnoozeDate(today, "tomorrow");
    const nextWeekIso = computeReminderSnoozeDate(today, "next_week");
    const nextMonthIso = computeReminderSnoozeDate(today, "next_month");

    state.customers = [
      makeCustomer({
        id: 71,
        full_name: "אלה שחר",
        phone: "052-7778899",
        status: "active",
        products: ["vocal_lesson"],
        next_contact_date: "",
      }),
      makeCustomer({
        id: 72,
        full_name: "נועה שיר",
        phone: "052-8889900",
        status: "active",
        products: ["vocal_lesson"],
        next_contact_date: "",
      }),
    ];
    state.performances = [
      // Overdue unpaid lesson for Ella -> appears ONCE in Today (NOT duplicated in top strip)
      {
        id: 710,
        customer_id: 71,
        customer_name: "אלה שחר",
        customer_organization: "",
        customer_phone: "052-7778899",
        product_key: "vocal_lesson",
        event_kind: "lesson",
        event_date: "2020-05-10",
        event_time: "17:00",
        duration_minutes: 45,
        location: "זום",
        price_ils: 220,
        status: "completed",
        notes: "",
        google_event_id: null,
        google_synced_at: null,
        reminder_sent_at: null,
        thank_you_sent_at: null,
        skip_automations: false,
        payment_status: "unpaid",
        payment_source: "none",
        payment_terms: "same_day",
        payment_reminder_snoozed_until: null,
        created_at: "2020-05-01T10:00:00",
        updated_at: null,
      },
      // Tomorrow lesson for Noa -> appears ONLY in top PaymentRemindersStrip (not yet overdue in Today)
      {
        id: 720,
        customer_id: 72,
        customer_name: "נועה שיר",
        customer_organization: "",
        customer_phone: "052-8889900",
        product_key: "vocal_lesson",
        event_kind: "lesson",
        event_date: tomorrowIso,
        event_time: "18:00",
        duration_minutes: 45,
        location: "סטודיו",
        price_ils: 200,
        status: "scheduled",
        notes: "",
        google_event_id: null,
        google_synced_at: null,
        reminder_sent_at: null,
        thank_you_sent_at: null,
        skip_automations: false,
        payment_status: "unpaid",
        payment_source: "none",
        payment_terms: "same_day",
        payment_reminder_snoozed_until: null,
        created_at: "2026-12-01T10:00:00",
        updated_at: null,
      },
    ];
    state.payment_reminders = [
      {
        performance_id: 710,
        customer_id: 71,
        customer_name: "אלה שחר",
        customer_phone: "052-7778899",
        event_kind: "lesson",
        event_title: "שיעור פיתוח קול",
        event_date: "2020-05-10",
        event_time: "17:00",
        price_ils: 220,
        payment_terms: "same_day",
        payment_due_date: "2020-05-10",
        phase: "after",
        payment_link: "https://pay.example/710",
        message_text: "היי אלה, תזכורת לתשלום אחרי השיעור",
        whatsapp_url: "https://wa.me/972527778899?text=hi",
        delivery_mode: "manual_whatsapp",
      },
      {
        performance_id: 720,
        customer_id: 72,
        customer_name: "נועה שיר",
        customer_phone: "052-8889900",
        event_kind: "lesson",
        event_title: "שיעור פיתוח קול",
        event_date: tomorrowIso,
        event_time: "18:00",
        price_ils: 200,
        payment_terms: "same_day",
        payment_due_date: tomorrowIso,
        phase: "before",
        payment_link: "https://pay.example/720",
        message_text: "היי נועה, תזכורת לשיעור מחר",
        whatsapp_url: "https://wa.me/972528889900?text=hi",
        delivery_mode: "manual_whatsapp",
      },
    ];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // 1. Day-before ("מחר") reminder chip opens ONLY Noa's reminder (never duplicates Ella's overdue one)
    await user.click(document.getElementById("todayRemindersChipBtn")!);
    const strip = screen.getByLabelText("תזכורות תשלום ממתינות");
    expect(within(strip).getByText("נועה שיר")).toBeTruthy();
    expect(within(strip).queryByText("אלה שחר")).toBeNull();

    // Open 'דחה תזכורת' in PaymentRemindersStrip, inspect all 3 options, snooze Noa to next week & undo
    await user.click(within(strip).getByRole("button", { name: /דחה תזכורת/ }));
    const menu = screen.getByRole("menu", { name: /דחיית תזכורת תשלום לנועה שיר/ });
    expect(within(menu).getByRole("menuitem", { name: /למחר/ })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: /לשבוע הבא/ })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: /לחודש הבא/ })).toBeTruthy();

    await user.click(within(menu).getByRole("menuitem", { name: /לשבוע הבא/ }));
    await waitFor(() => {
      const snoozeCall = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === "/api/payment-reminders/720/snooze" &&
          (init as RequestInit | undefined)?.method === "POST",
      );
      expect(snoozeCall).toBeTruthy();
      expect(JSON.parse(String((snoozeCall![1] as RequestInit).body))).toEqual({
        until: nextWeekIso,
      });
    });
    await waitFor(() => {
      expect(screen.queryByLabelText("תזכורות תשלום ממתינות")).toBeNull();
    });

    // Clicking Undo ("בטל") restores Noa's day-before reminder chip and embedded strip
    await user.click(await screen.findByRole("button", { name: "בטל" }));
    await waitFor(() => {
      expect(document.getElementById("todayRemindersChipBtn")).toBeTruthy();
    });

    // 2. Ella's overdue lesson appears ONCE in Today with 'תזכורת' opening the after-reminder preview
    const agenda = screen.getByRole("region", { name: "רשימת לקוחות" });
    const row = agenda.querySelector('[data-customer-id="71"]') as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "תזכורת" }));
    const waDlg = document.getElementById("paymentWhatsappDlg")!;
    expect(waDlg.hasAttribute("open")).toBe(true);
    expect(waDlg.textContent).toContain("תזכורת לאחר אירוע");
    expect((within(waDlg).getByRole("textbox") as HTMLTextAreaElement).value).toBe(
      "היי אלה, תזכורת לתשלום אחרי השיעור",
    );
    await user.click(within(waDlg).getByRole("button", { name: "ביטול" }));

    // 3. Snooze Ella directly from Today focus card overflow menu using "לחודש הבא"
    await user.click(within(row).getByRole("button", { name: /פעולות נוספות ודחייה לאלה שחר/ }));
    const rowMenu = screen.getByRole("menu", { name: /פעולות נוספות ודחייה לאלה שחר/ });
    await user.click(within(rowMenu).getByRole("menuitem", { name: /לחודש הבא/ }));

    await waitFor(() => {
      const monthCall = [...fetchMock.mock.calls]
        .reverse()
        .find(
          ([url, init]) =>
            String(url) === "/api/payment-reminders/710/snooze" &&
            (init as RequestInit | undefined)?.method === "POST",
        );
      expect(monthCall).toBeTruthy();
      expect(JSON.parse(String((monthCall![1] as RequestInit).body))).toEqual({
        until: nextMonthIso,
      });
    });

    await waitFor(() => {
      expect(screen.getByText("היום טופל במלואו!")).toBeTruthy();
    });

    // Event remains marked "טרם שולם" in All Customers drawer alongside snooze badge
    await user.click(document.getElementById("tab-all")!);
    await user.click(screen.getByRole("button", { name: "אלה שחר" }));
    const drawer = document.getElementById("customerDrawer")!;
    await waitFor(() => {
      expect(drawer.hasAttribute("open")).toBe(true);
    });
    expect(within(drawer).getByText("טרם שולם")).toBeTruthy();
    expect(within(drawer).getByText(/תזכורת עד/)).toBeTruthy();
  });

  it("consolidates multiple notifications into the priority-sorted InboxSheet with dismiss-all", async () => {
    const user = userEvent.setup();
    state.notifications = [
      {
        id: 201,
        customer_id: 1,
        kind: "followup_sent",
        text: "נשלח מייל מעקב לדנה כהן",
        created_at: "2026-12-30T08:00:00",
        read: false,
      },
      {
        id: 202,
        customer_id: 2,
        kind: "calendar_warning",
        text: "מחיקת שיעור של אורי לוי נחסמה ושוחזרה",
        created_at: "2026-12-30T08:05:00",
        read: false,
      },
      {
        id: 203,
        customer_id: null,
        kind: "error",
        text: "שגיאת חיבור ליומן Google",
        created_at: "2026-12-30T08:10:00",
        read: false,
      },
      {
        id: 204,
        customer_id: 1,
        kind: "sumit_matched",
        text: "התקבל תשלום מ-Sumit עבור דנה כהן",
        created_at: "2026-12-30T08:12:00",
        read: false,
      },
    ];

    render(<App />);
    expect(await screen.findByText("הפקות מוזיקה")).toBeTruthy();

    // Main Today canvas stays uncluttered; count 4 is surfaced on header Inbox bell & Today summary chip
    expect(document.getElementById("headerInboxBtn")?.textContent).toContain("4");
    expect(document.getElementById("todayInboxChipBtn")?.textContent).toContain("4 התראות לטיפול");
    expect(screen.queryByText("שגיאת חיבור ליומן Google")).toBeNull();

    // Opening InboxSheet shows all 4 notifications in priority order (error -> warning -> info)
    await user.click(document.getElementById("headerInboxBtn")!);
    const inboxDlg = document.getElementById("inboxSheetDialog")!;
    expect(inboxDlg).toBeTruthy();
    const visibleTexts = Array.from(inboxDlg.querySelectorAll(".inbox-notif-text")).map(
      (el) => el.textContent,
    );
    expect(visibleTexts).toEqual([
      "שגיאת חיבור ליומן Google",
      "מחיקת שיעור של אורי לוי נחסמה ושוחזרה",
      "נשלח מייל מעקב לדנה כהן",
      "התקבל תשלום מ-Sumit עבור דנה כהן",
    ]);

    // Clicking "נקה הכל" sends POST /api/notifications/read with {} and transitions to calm empty state
    await user.click(within(inboxDlg).getByRole("button", { name: "נקה הכל" }));
    await waitFor(() => {
      expect(within(inboxDlg).getByText("הכל מטופל")).toBeTruthy();
    });
    const clearAllCall = [...fetchMock.mock.calls]
      .reverse()
      .find(
        ([url, init]) =>
          String(url) === "/api/notifications/read" &&
          (init as RequestInit | undefined)?.method === "POST",
      );
    expect(clearAllCall).toBeTruthy();
    expect(JSON.parse(String((clearAllCall![1] as RequestInit).body))).toEqual({});
  });

  it("unifies the recurring lesson delete button with the 'this lesson onwards' scope and supports soft-cancel, restore, and permanent delete", async () => {
    const user = userEvent.setup();
    const today = new Date();
    const fmt = (offsetDays: number) => {
      const d = new Date(today.getTime() + offsetDays * 86_400_000);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, "0");
      const day = String(d.getDate()).padStart(2, "0");
      return `${y}-${m}-${day}`;
    };
    const date1 = fmt(1);
    const date2 = fmt(8);
    const date3 = fmt(15);

    state.performances = [
      {
        id: 501,
        customer_id: 2,
        customer_name: "אורי לוי",
        customer_phone: "052-5556677",
        customer_organization: "",
        event_kind: "lesson",
        event_date: date1,
        event_time: "17:00",
        duration_minutes: 45,
        product_key: "vocal_lesson",
        location: "סטודיו",
        price_ils: 200,
        status: "scheduled",
        notes: "",
        google_event_id: null,
        google_synced_at: null,
        reminder_sent_at: null,
        thank_you_sent_at: null,
        skip_automations: false,
        series_id: 77,
        series_original_date: date1,
        series_exception: false,
        payment_status: "unpaid",
        payment_source: "none",
        paid_at: null,
        created_at: "2026-12-01T10:00:00",
        updated_at: null,
      },
      {
        id: 502,
        customer_id: 2,
        customer_name: "אורי לוי",
        customer_phone: "052-5556677",
        customer_organization: "",
        event_kind: "lesson",
        event_date: date2,
        event_time: "17:00",
        duration_minutes: 45,
        product_key: "vocal_lesson",
        location: "סטודיו",
        price_ils: 200,
        status: "scheduled",
        notes: "",
        google_event_id: null,
        google_synced_at: null,
        reminder_sent_at: null,
        thank_you_sent_at: null,
        skip_automations: false,
        series_id: 77,
        series_original_date: date2,
        series_exception: false,
        payment_status: "unpaid",
        payment_source: "none",
        paid_at: null,
        created_at: "2026-12-01T10:00:00",
        updated_at: null,
      },
      {
        id: 503,
        customer_id: 2,
        customer_name: "אורי לוי",
        customer_phone: "052-5556677",
        customer_organization: "",
        event_kind: "lesson",
        event_date: date3,
        event_time: "17:00",
        duration_minutes: 45,
        product_key: "vocal_lesson",
        location: "סטודיו",
        price_ils: 200,
        status: "scheduled",
        notes: "",
        google_event_id: null,
        google_synced_at: null,
        reminder_sent_at: null,
        thank_you_sent_at: null,
        skip_automations: false,
        series_id: 77,
        series_original_date: date3,
        series_exception: false,
        payment_status: "unpaid",
        payment_source: "none",
        paid_at: null,
        created_at: "2026-12-01T10:00:00",
        updated_at: null,
      },
    ];

    render(<App />);
    expect(await screen.findByText("הפקות מוזיקה")).toBeTruthy();

    // Navigate to Performances/Lessons list view and open the 2nd recurring lesson
    await user.click(document.getElementById("navPerformancesBtn")!);
    await user.click(document.getElementById("perfViewListBtn")!);
    const editButtons = await screen.findAllByRole("button", { name: "ערוך" });
    expect(editButtons.length).toBe(3);
    await user.click(editButtons[1]!);

    const perfDlg = document.getElementById("performanceDlg")!;
    expect(perfDlg.hasAttribute("open")).toBe(true);

    // Only ONE delete button exists ("מחק מפגש זה"); no redundant second cancel-series button
    const deleteBtn = document.getElementById("deletePerformanceBtn")!;
    expect(deleteBtn.textContent).toContain("מחק מפגש זה");
    expect(within(perfDlg).queryByRole("button", { name: /בטל ממפגש זה ואילך/ })).toBeNull();
    expect(perfDlg.querySelectorAll(".dlg-actions .danger-subtle").length).toBe(1);

    // Selecting "מפגש זה ואילך" transforms the single delete button into "מחק מפגש זה ואילך"
    await user.click(within(perfDlg).getByLabelText(/מפגש זה ואילך/));
    expect(deleteBtn.textContent).toContain("מחק מפגש זה ואילך");
    expect(perfDlg.querySelectorAll(".dlg-actions .danger-subtle").length).toBe(1);

    // Clicking the unified delete button confirms and calls cancel-from-date to delete occ #2 & #3
    await user.click(deleteBtn);
    const confirmDlg = document.getElementById("confirmDlg")!;
    expect(confirmDlg.hasAttribute("open")).toBe(true);
    await user.click(within(confirmDlg).getByRole("button", { name: "מחק מפגש זה ואילך" }));

    await waitFor(() => {
      expect(state.performances?.length).toBe(1);
    });
    expect(state.performances?.[0]?.id).toBe(501);
    const cancelSeriesCall = [...fetchMock.mock.calls]
      .reverse()
      .find(
        ([url, init]) =>
          String(url) === "/api/recurring-series/77/cancel-from-date" &&
          (init as RequestInit | undefined)?.method === "POST",
      );
    expect(cancelSeriesCall).toBeTruthy();
    expect(JSON.parse(String((cancelSeriesCall![1] as RequestInit).body))).toEqual({
      from_date: date2,
    });

    // Now edit the remaining event (#501): manual status radiogroup is gone; read-only badge + explicit Cancel / Delete exist
    const remainingEditBtns = await screen.findAllByRole("button", { name: "ערוך" });
    expect(remainingEditBtns.length).toBe(1);
    await user.click(remainingEditBtns[0]!);
    expect(perfDlg.hasAttribute("open")).toBe(true);

    expect(within(perfDlg).queryByRole("radiogroup", { name: "סטטוס האירוע" })).toBeNull();
    expect(document.getElementById("performanceStatusBadge")?.textContent).toBe("מתוכנן");

    // Click explicit "בטל אירוע" -> confirms & soft-cancels via PUT { status: "canceled" }
    const cancelBtn = document.getElementById("cancelPerformanceBtn")!;
    expect(cancelBtn.textContent).toContain("בטל אירוע");
    await user.click(cancelBtn);
    expect(confirmDlg.hasAttribute("open")).toBe(true);
    await user.click(within(confirmDlg).getByRole("button", { name: "בטל אירוע" }));

    await waitFor(() => {
      expect(state.performances?.[0]?.status).toBe("canceled");
    });
    const cancelPutCall = [...fetchMock.mock.calls]
      .reverse()
      .find(
        ([url, init]) =>
          String(url) === "/api/performances/501" &&
          (init as RequestInit | undefined)?.method === "PUT",
      );
    expect(cancelPutCall).toBeTruthy();
    expect(JSON.parse(String((cancelPutCall![1] as RequestInit).body))).toEqual({
      status: "canceled",
    });

    // Reopen canceled event from List view -> shows "בוטל" badge and "שחזר אירוע", restoring via PUT { status: "scheduled" }
    const canceledEditBtns = await screen.findAllByRole("button", { name: "ערוך" });
    await user.click(canceledEditBtns[0]!);
    expect(perfDlg.hasAttribute("open")).toBe(true);
    expect(document.getElementById("performanceStatusBadge")?.textContent).toBe("בוטל");
    const restoreBtn = document.getElementById("restorePerformanceBtn")!;
    expect(restoreBtn.textContent).toContain("שחזר אירוע");
    await user.click(restoreBtn);

    await waitFor(() => {
      expect(state.performances?.[0]?.status).toBe("scheduled");
    });

    // Permanent delete via footer button deletes the event completely
    const restoredEditBtns = await screen.findAllByRole("button", { name: "ערוך" });
    await user.click(restoredEditBtns[0]!);
    expect(perfDlg.hasAttribute("open")).toBe(true);
    await user.click(document.getElementById("deletePerformanceBtn")!);
    expect(confirmDlg.hasAttribute("open")).toBe(true);
    await user.click(within(confirmDlg).getByRole("button", { name: "מחק אירוע" }));

    await waitFor(() => {
      expect(state.performances?.length).toBe(0);
    });
    const deleteSingleCall = [...fetchMock.mock.calls]
      .reverse()
      .find(
        ([url, init]) =>
          String(url) === "/api/performances/501" &&
          (init as RequestInit | undefined)?.method === "DELETE",
      );
    expect(deleteSingleCall).toBeTruthy();
  });

  it("displays past scheduled lessons automatically as התקיים in List view and read-only dialog badge", async () => {
    const user = userEvent.setup();
    state.performances = [
      {
        id: 601,
        customer_id: 1,
        customer_name: "דנה כהן",
        customer_phone: "052-7654321",
        customer_organization: "",
        event_kind: "lesson",
        event_date: "2025-05-01",
        event_time: "17:00",
        duration_minutes: 45,
        product_key: "vocal_lesson",
        location: "סטודיו",
        price_ils: 200,
        status: "scheduled",
        notes: "",
        google_event_id: null,
        google_synced_at: null,
        reminder_sent_at: null,
        thank_you_sent_at: null,
        skip_automations: false,
        payment_status: "paid",
        payment_source: "manual",
        paid_at: "2025-05-01",
        created_at: "2025-04-20T10:00:00",
        updated_at: null,
      },
    ];

    render(<App />);
    expect(await screen.findByText("הפקות מוזיקה")).toBeTruthy();

    await user.click(document.getElementById("navPerformancesBtn")!);
    await user.click(document.getElementById("perfViewListBtn")!);

    const card = document.querySelector('[data-performance-id="601"]')!;
    expect(card).toBeTruthy();
    expect(card.textContent).toContain("התקיים");

    await user.click(within(card as HTMLElement).getByRole("button", { name: "ערוך" }));
    const perfDlg = document.getElementById("performanceDlg")!;
    expect(perfDlg.hasAttribute("open")).toBe(true);
    expect(document.getElementById("performanceStatusBadge")?.textContent).toBe("התקיים");
    expect(within(perfDlg).getByText(/המועד עבר/)).toBeTruthy();
  });

  it("orders manual receipt events chronologically (passed first without hiding behind future lessons) and runs auto-match suggestions", async () => {
    const user = userEvent.setup();
    state.config = {
      ...state.config,
      sumit_sync_configured: true,
      gemini_configured: true,
    };
    state.customers = [
      makeCustomer({
        id: 81,
        full_name: "אילן בלום",
        phone: "054-459-1965",
        status: "active",
        products: ["vocal_lesson"],
      }),
    ];

    const pastDates = ["2026-12-03", "2026-12-10", "2026-12-17", "2026-12-24", "2026-12-29"];
    const futureDates = Array.from({ length: 26 }, (_, idx) => {
      const dt = new Date(Date.UTC(2027, 0, 5 + idx * 3));
      const y = dt.getUTCFullYear();
      const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
      const d = String(dt.getUTCDate()).padStart(2, "0");
      return `${y}-${m}-${d}`;
    });
    state.performances = [
      ...futureDates.map((date, idx) => ({
        id: 900 + idx,
        customer_id: 81,
        customer_name: "אילן בלום",
        customer_organization: "",
        customer_phone: "054-459-1965",
        product_key: "vocal_lesson",
        event_kind: "lesson" as const,
        event_date: date,
        event_time: "10:00",
        duration_minutes: 45,
        location: "גן",
        price_ils: 200,
        status: "scheduled" as const,
        notes: "",
        google_event_id: null,
        google_synced_at: null,
        reminder_sent_at: null,
        thank_you_sent_at: null,
        skip_automations: false,
        series_id: 15,
        payment_status: "unpaid" as const,
        payment_source: "none" as const,
        payment_terms: "end_of_month" as const,
        created_at: "2026-12-01T10:00:00",
        updated_at: null,
      })),
      ...pastDates.map((date, idx) => ({
        id: 800 + idx,
        customer_id: 81,
        customer_name: "אילן בלום",
        customer_organization: "",
        customer_phone: "054-459-1965",
        product_key: "vocal_lesson",
        event_kind: "lesson" as const,
        event_date: date,
        event_time: "10:00",
        duration_minutes: 45,
        location: "גן",
        price_ils: 200,
        status: "completed" as const,
        notes: "",
        google_event_id: null,
        google_synced_at: null,
        reminder_sent_at: null,
        thank_you_sent_at: null,
        skip_automations: false,
        series_id: 15,
        payment_status: "unpaid" as const,
        payment_source: "none" as const,
        payment_terms: "end_of_month" as const,
        created_at: "2026-12-01T10:00:00",
        updated_at: null,
      })),
    ];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    await user.click(document.getElementById("manageMenuBtn")!);
    await user.click(document.getElementById("sumitReceiptsBtn")!);
    await user.click(document.getElementById("addManualReceiptBtn")!);

    const form = document.getElementById("manualReceiptForm")!;
    expect(form).toBeTruthy();

    // Set receipt date to 2026-12-31 and amount to 1000 (5 × ₪200)
    const dateInput = form.querySelector('input[name="doc_date"]') as HTMLInputElement;
    await user.clear(dateInput);
    await user.type(dateInput, "2026-12-31");
    const amountInput = form.querySelector('input[name="amount_ils"]') as HTMLInputElement;
    await user.clear(amountInput);
    await user.type(amountInput, "1000");

    // Select customer אילן בלום
    const customerInput = within(form).getByRole("combobox", { name: /לקוח/ });
    await user.click(customerInput);
    await user.click(within(form).getByRole("option", { name: /אילן בלום/ }));

    // Past-only quick-select button should not be shown
    expect(within(form).queryByRole("button", { name: /מפגשים עד תאריך הקבלה/ })).toBeNull();

    // All 5 past lessons must appear first in chronological order (oldest -> newest), ahead of future lessons
    const checklistRows = Array.from(form.querySelectorAll(".sumit-event-checklist .check-row"));
    expect(checklistRows.length).toBeGreaterThanOrEqual(25);
    expect(checklistRows[0]!.textContent).toContain("03/12/2026");
    expect(checklistRows[1]!.textContent).toContain("10/12/2026");
    expect(checklistRows[2]!.textContent).toContain("17/12/2026");
    expect(checklistRows[3]!.textContent).toContain("24/12/2026");
    expect(checklistRows[4]!.textContent).toContain("29/12/2026");
    expect(checklistRows[5]!.textContent).toContain("05/01/2027");
    expect(checklistRows[5]!.textContent).toContain("עתידי");

    // Remaining future lessons can be expanded via button
    const expandBtn = within(form).getByRole("button", { name: /הצג עוד 6 אירועים עתידיים/ });
    await user.click(expandBtn);
    expect(form.querySelectorAll(".sumit-event-checklist .check-row").length).toBe(31);

    // Deterministic code match runs automatically when customer + amount (₪1,000 = 5 × ₪200) are filled:
    // all 5 past lessons are already checked, exact-sum badge is visible, and the AI button stays hidden (0 server suggest calls).
    expect(within(form).getByText(/נמצאו 5 מפגשים פתוחים עד תאריך הקבלה/)).toBeTruthy();
    expect(within(form).getByText(/נבחרו 5 אירועים · סה״כ ₪1,000/)).toBeTruthy();
    expect(within(form).getByText("תואם לסכום הקבלה ✓")).toBeTruthy();
    expect(document.getElementById("suggestManualReceiptBtn")).toBeNull();
    const checkedAfterAuto = Array.from(
      form.querySelectorAll<HTMLInputElement>('.sumit-event-checklist input[type="checkbox"]'),
    ).filter((cb) => cb.checked);
    expect(checkedAfterAuto).toHaveLength(5);

    const suggestCallsBeforeAi = fetchMock.mock.calls.filter(
      ([url]) => String(url) === "/api/sumit/receipts/manual/suggest",
    ).length;
    expect(suggestCallsBeforeAi).toBe(0);

    // Changing amount to a discounted monthly flat sum (₪950) cannot be matched deterministically:
    // auto-selection clears and the AI button now appears.
    await user.clear(amountInput);
    await user.type(amountInput, "950");

    const checkedAfterDiscount = Array.from(
      form.querySelectorAll<HTMLInputElement>('.sumit-event-checklist input[type="checkbox"]'),
    ).filter((cb) => cb.checked);
    expect(checkedAfterDiscount).toHaveLength(0);

    const suggestBtn = document.getElementById("suggestManualReceiptBtn")!;
    expect(suggestBtn).toBeTruthy();
    expect(suggestBtn.textContent).toContain("הצע התאמה עם AI");
    await user.click(suggestBtn);

    await waitFor(() => {
      expect(within(form).getByText(/הצעת AI: תשלום חודשי מוזל עבור 5 מפגשים/)).toBeTruthy();
    });
    const checkedAfterAi = Array.from(
      form.querySelectorAll<HTMLInputElement>('.sumit-event-checklist input[type="checkbox"]'),
    ).filter((cb) => cb.checked);
    expect(checkedAfterAi).toHaveLength(5);
    expect(document.getElementById("suggestManualReceiptBtn")).toBeNull();
  });

  it("keeps Receipts & manual receipt entry 1-tap accessible at 0 pending via InboxSheet, Balances tab, and Manage menu", async () => {
    const user = userEvent.setup();
    state.notifications = [];
    state.pending_sumit_receipts = [];
    state.pending_calendar_lessons = [];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // 1. InboxSheet at 0 pending shows calm empty state + direct Receipts quick link
    const inboxBtn = document.getElementById("headerInboxBtn")!;
    expect(inboxBtn.querySelector(".header-inbox-badge")).toBeNull();
    await user.click(inboxBtn);
    const inboxDlg = document.getElementById("inboxSheetDialog")!;
    expect(within(inboxDlg).getByText("הכל מטופל")).toBeTruthy();
    await user.click(
      within(inboxDlg).getByRole("button", { name: /קבלות והתאמות \/ הוספת קבלה ידנית/ }),
    );
    const sumitDlg1 = document.getElementById("sumitReceiptsDlg")!;
    expect(sumitDlg1.hasAttribute("open")).toBe(true);
    await user.click(within(sumitDlg1).getByRole("button", { name: "סגור" }));
    expect(document.getElementById("sumitReceiptsDlg")).toBeNull();

    // 2. Balances tab toolbar provides a direct "קבלות / קבלה ידנית" button
    await user.click(document.getElementById("tab-balances")!);
    const balancesReceiptsBtn = document.getElementById("balancesReceiptsBtn")!;
    expect(balancesReceiptsBtn).toBeTruthy();
    await user.click(balancesReceiptsBtn);
    const sumitDlg2 = document.getElementById("sumitReceiptsDlg")!;
    expect(sumitDlg2.hasAttribute("open")).toBe(true);
    await user.click(within(sumitDlg2).getByRole("button", { name: "סגור" }));
    expect(document.getElementById("sumitReceiptsDlg")).toBeNull();

    // 3. Header Manage menu still exposes Receipts & Matching
    await user.click(document.getElementById("manageMenuBtn")!);
    await user.click(document.getElementById("sumitReceiptsBtn")!);
    expect(document.getElementById("sumitReceiptsDlg")?.hasAttribute("open")).toBe(true);
  });

  it("supports keyboard navigation and Escape dismissal on Focus Card ActionMenu", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    const card = document.querySelector('.focus-card[data-customer-id="1"]') as HTMLElement;
    const snoozeTrigger = within(card).getByRole("button", { name: "דחה" });
    snoozeTrigger.focus();
    await user.keyboard("{ArrowDown}");

    const menu = screen.getByRole("menu", { name: /דחיית שיחה ופעולות נוספות לדנה כהן/ });
    expect(menu).toBeTruthy();
    const firstItem = within(menu).getByRole("menuitem", { name: "דחה ב-3 ימים" });
    const secondItem = within(menu).getByRole("menuitem", { name: "דחה בשבוע" });
    expect(document.activeElement).toBe(firstItem);

    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(secondItem);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(snoozeTrigger);
    });
  });

  it("supports scheduling with specific_date and split installments (blocking mismatched sum until fixed) and per-installment payment tracking", async () => {
    const user = userEvent.setup();
    state.customers = [
      makeCustomer({
        id: 71,
        full_name: "מרכז תרבות דוגמה",
        phone: "052-5551234",
        status: "active",
        products: ["sing_along"],
        next_contact_date: null,
      }),
    ];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // 1. Open drawer -> schedule new event with specific_date
    await user.click(document.getElementById("tab-all")!);
    await user.click(screen.getByRole("button", { name: "מרכז תרבות דוגמה" }));
    const drawer = document.getElementById("customerDrawer") as HTMLElement;
    await user.click(within(drawer).getByRole("button", { name: /קבע אירוע/ }));

    const perfDlg = document.getElementById("performanceDlg") as HTMLElement;
    const eventDateInput = perfDlg.querySelector('input[name="event_date"]') as HTMLInputElement;
    await user.clear(eventDateInput);
    await user.type(eventDateInput, "2026-06-20");

    const priceInput = perfDlg.querySelector('input[name="price_ils"]') as HTMLInputElement;
    await user.clear(priceInput);
    await user.type(priceInput, "2000");

    const termsSelect = within(perfDlg).getByLabelText("תנאי תשלום") as HTMLSelectElement;
    await user.selectOptions(termsSelect, "specific_date");
    const dueDateInput = perfDlg.querySelector('input[name="payment_due_date"]') as HTMLInputElement;
    expect(dueDateInput).toBeTruthy();
    await user.clear(dueDateInput);
    await user.type(dueDateInput, "2026-06-10");
    expect(within(perfDlg).getByText(/מועד תשלום: 10\/06\/2026/)).toBeTruthy();

    // 2. Switch to split installments — pre-populates 2 rows summing to ₪2,000
    await user.selectOptions(termsSelect, "installments");
    const amt0 = perfDlg.querySelector('input[name="installment_amount_0"]') as HTMLInputElement;
    const amt1 = perfDlg.querySelector('input[name="installment_amount_1"]') as HTMLInputElement;
    expect(amt0.value).toBe("1000");
    expect(amt1.value).toBe("1000");

    // Change first amount to 500 without updating second -> sum 1,500 != 2,000 -> submit is blocked with alert
    await user.clear(amt0);
    await user.type(amt0, "500");
    await user.click(within(perfDlg).getByRole("button", { name: "קבע אירוע" }));
    expect(within(perfDlg).getByRole("alert").textContent).toContain("חייב להיות שווה בדיוק למחיר האירוע");
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url) === "/api/performances" && (init as RequestInit | undefined)?.method === "POST",
      ),
    ).toBe(false);

    // Click quick-fix button to fill remaining ₪500 into installment #2 -> sum matches ₪2,000 -> submits cleanly
    await user.click(within(perfDlg).getByRole("button", { name: /השלם יתרה/ }));
    expect(amt1.value).toBe("1500");
    await user.click(within(perfDlg).getByRole("button", { name: "קבע אירוע" }));

    await waitFor(() => {
      const postCall = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === "/api/performances" && (init as RequestInit | undefined)?.method === "POST",
      );
      expect(postCall).toBeTruthy();
      const payload = JSON.parse(String((postCall![1] as RequestInit).body ?? "{}")) as Record<
        string,
        unknown
      >;
      expect(payload.payment_terms).toBe("installments");
      expect(payload.price_ils).toBe(2000);
      const insts = payload.payment_installments as Array<{ amount_ils: number }>;
      expect(insts).toHaveLength(2);
      expect(insts[0]?.amount_ils).toBe(500);
      expect(insts[1]?.amount_ils).toBe(1500);
    });
  });

  it("lets users mark individual split installments as paid in the PerformanceDialog Payment tab", async () => {
    const user = userEvent.setup();
    state.customers = [
      makeCustomer({
        id: 72,
        full_name: "עיריית דוגמה",
        phone: "052-5559999",
        status: "active",
        products: ["sing_along"],
        next_contact_date: null,
      }),
    ];
    state.performances = [
      {
        id: 720,
        customer_id: 72,
        customer_name: "עיריית דוגמה",
        customer_organization: "עיריית דוגמה",
        customer_phone: "052-5559999",
        product_key: "sing_along",
        event_kind: "performance",
        event_date: "2026-06-20",
        event_time: "19:00",
        duration_minutes: 90,
        location: "היכל התרבות",
        price_ils: 2000,
        status: "scheduled",
        notes: "",
        google_event_id: null,
        google_synced_at: null,
        reminder_sent_at: null,
        thank_you_sent_at: null,
        skip_automations: false,
        payment_status: "unpaid",
        payment_source: "none",
        payment_terms: "installments",
        payment_installments: [
          {
            id: 901,
            performance_id: 720,
            due_date: "2026-06-01",
            amount_ils: 500,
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
            id: 902,
            performance_id: 720,
            due_date: "2026-06-25",
            amount_ils: 1500,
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
        created_at: "2026-05-01T10:00:00",
        updated_at: null,
      },
    ];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    await user.click(document.getElementById("tab-all")!);
    await user.click(screen.getByRole("button", { name: "עיריית דוגמה" }));
    const drawer = document.getElementById("customerDrawer") as HTMLElement;
    expect(within(drawer).getByText("2 תשלומים")).toBeTruthy();

    await user.click(within(drawer).getByText("2 תשלומים").closest("button")!);
    const perfDlg = document.getElementById("performanceDlg") as HTMLElement;
    await user.click(within(perfDlg).getByRole("tab", { name: /תשלום ותזכורות/ }));

    expect(within(perfDlg).getByText(/תשלום 1\/2 · מקדמה/)).toBeTruthy();
    expect(within(perfDlg).getByText(/תשלום 2\/2 · יתרה/)).toBeTruthy();
    // Cash, snooze, and waived buttons are removed from the dialog
    expect(within(perfDlg).queryByRole("button", { name: /^מזומן$/ })).toBeNull();
    expect(within(perfDlg).queryByRole("button", { name: /שולם במזומן/ })).toBeNull();
    expect(within(perfDlg).queryByRole("button", { name: /דחה תזכורת/ })).toBeNull();
    expect(within(perfDlg).queryByRole("button", { name: /^פטור$/ })).toBeNull();

    const markButtons = within(perfDlg).getAllByRole("button", { name: "סמן כשולם" });
    await user.click(markButtons[0]!);

    await waitFor(() => {
      const instPayCall = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === "/api/performances/720/installments/901/payment" &&
          (init as RequestInit | undefined)?.method === "PUT",
      );
      expect(instPayCall).toBeTruthy();
      expect(within(perfDlg).getByText(/שולם חלקית \(1\/2/)).toBeTruthy();
      expect(within(perfDlg).getByText("חלקי 1/2")).toBeTruthy();
    });
  });

  it("supports creating, displaying, and editing biweekly recurring events (פעם בשבועיים)", async () => {
    const user = userEvent.setup();
    state.config = {
      ...state.config,
      products: {
        ...state.config.products,
        vocal_lesson: {
          title: "שיעור פיתוח קול",
          kind: "lesson",
          default_duration_minutes: 45,
          default_price_ils: 220,
          supports_recurrence: true,
        },
      },
    };
    state.customers = [
      makeCustomer({
        id: 81,
        full_name: "אורי שחר",
        phone: "054-7778899",
        status: "active",
        products: ["vocal_lesson"],
        next_contact_date: null,
        lesson_default_duration: 45,
        lesson_default_price_ils: 220,
      }),
    ];
    state.performances = [];
    state.recurring_series = [];

    render(<App />);
    await screen.findByText("הפקות מוזיקה");

    // 1. Open customer drawer and schedule a new biweekly recurring event
    await user.click(document.getElementById("tab-all")!);
    await user.click(screen.getByRole("button", { name: "אורי שחר" }));
    const drawer = document.getElementById("customerDrawer") as HTMLElement;
    await user.click(within(drawer).getByRole("button", { name: /קבע אירוע/ }));

    const perfDlg = document.getElementById("performanceDlg") as HTMLElement;
    const biweeklyRadio = within(perfDlg).getByRole("radio", {
      name: "פעם בשבועיים",
    }) as HTMLInputElement;
    await user.click(biweeklyRadio);
    expect(biweeklyRadio.checked).toBe(true);
    expect(within(perfDlg).getByText(/מפגש קבוע פעם בשבועיים/)).toBeTruthy();

    await user.click(within(perfDlg).getByRole("button", { name: "קבע סדרה דו-שבועית" }));

    await waitFor(() => {
      const seriesCall = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === "/api/recurring-series" && (init as RequestInit | undefined)?.method === "POST",
      );
      expect(seriesCall).toBeTruthy();
      const payload = JSON.parse(String((seriesCall![1] as RequestInit).body ?? "{}")) as Record<
        string,
        unknown
      >;
      expect(payload.interval_weeks).toBe(2);
    });

    // 2. CustomerDrawer displays the biweekly recurring series summary
    await waitFor(() => {
      expect(within(drawer).getByText(/פעם בשבועיים · יום/)).toBeTruthy();
    });
    await user.click(within(drawer).getByRole("button", { name: "סגור כרטיס לקוח" }));

    // 3. PerformancesView list displays the "פעם בשבועיים" pill
    await user.click(document.getElementById("navPerformancesBtn")!);
    await user.click(document.getElementById("perfViewListBtn")!);
    expect(await screen.findByText("פעם בשבועיים")).toBeTruthy();

    // 4. Editing the biweekly occurrence shows the biweekly legend and allows switching to weekly from this occurrence onwards
    const card = document.querySelector(".perf-list-card") as HTMLElement;
    await user.click(within(card).getByRole("button", { name: /פרטים ועריכה|ערוך/ }));
    const editDlg = document.getElementById("performanceDlg") as HTMLElement;
    expect(within(editDlg).getByText(/מפגש קבוע \(פעם בשבועיים\)/)).toBeTruthy();

    await user.click(within(editDlg).getByRole("radio", { name: /מפגש זה ואילך/ }));
    const editWeeklyRadio = within(editDlg).getByRole("radio", { name: "כל שבוע" });
    await user.click(editWeeklyRadio);
    await user.click(within(editDlg).getByRole("button", { name: "שמור שינויים" }));

    await waitFor(() => {
      const updateCall = fetchMock.mock.calls.find(
        ([url, init]) =>
          /^\/api\/recurring-series\/\d+\/from-date$/.test(String(url)) &&
          (init as RequestInit | undefined)?.method === "PUT",
      );
      expect(updateCall).toBeTruthy();
      const payload = JSON.parse(String((updateCall![1] as RequestInit).body ?? "{}")) as Record<
        string,
        unknown
      >;
      expect(payload.interval_weeks).toBe(1);
    });
  });

  it("applies lifecycle x payment color classes across monthly and weekly calendar views while keeping the green paid checkmark", () => {
    const now = new Date(2026, 11, 23, 18, 0, 0);
    const todayIso = "2026-12-23";
    const mkPerf = (
      id: number,
      name: string,
      event_date: string,
      event_time: string | null,
      status: "scheduled" | "completed" | "canceled",
      payment_status: "unpaid" | "partially_paid" | "paid",
    ): Performance => ({
      id,
      customer_id: 1,
      customer_name: name,
      customer_organization: "",
      customer_phone: "050-0000000",
      product_key: "sing_along",
      event_kind: "performance",
      event_date,
      event_time,
      duration_minutes: 60,
      location: "תל אביב",
      price_ils: 500,
      status,
      notes: "",
      google_event_id: null,
      google_synced_at: null,
      reminder_sent_at: null,
      thank_you_sent_at: null,
      skip_automations: false,
      payment_status,
      payment_source: payment_status === "paid" ? "manual" : "none",
      created_at: "2026-12-01T10:00:00",
      updated_at: null,
    });

    const perfs: Performance[] = [
      mkPerf(901, "דנה עבר לא שולם", "2026-12-21", "10:00", "scheduled", "unpaid"),
      mkPerf(902, "רוני עתיד לא שולם", "2026-12-24", "12:00", "scheduled", "unpaid"),
      mkPerf(903, "תמר עתיד שולם", "2026-12-24", "14:00", "scheduled", "paid"),
      mkPerf(904, "יעל עבר שולם", "2026-12-21", "16:00", "completed", "paid"),
      mkPerf(905, "מיכל בוטל", "2026-12-22", "18:00", "canceled", "unpaid"),
      mkPerf(906, "נועה ללא שעה שולם", "2026-12-25", null, "scheduled", "paid"),
    ];

    const baseProps = {
      performances: perfs,
      products: { sing_along: { title: "שירה בציבור", kind: "performance" as const } },
      todayIso,
      nowDate: now,
      monthIso: "2026-12",
      weekStartIso: "2026-12-20",
      onChangeMonth: () => {},
      onChangeViewMode: () => {},
      onCreatePerformance: () => {},
      onEditPerformance: () => {},
      onOpenCustomer: () => {},
    };

    const expectations: Array<[number, string, string, boolean]> = [
      [901, "דנה עבר לא שולם", "perf-cal-tone-completed-unpaid", false],
      [902, "רוני עתיד לא שולם", "perf-cal-tone-scheduled-unpaid", false],
      [903, "תמר עתיד שולם", "perf-cal-tone-scheduled-paid", true],
      [904, "יעל עבר שולם", "perf-cal-tone-completed-paid", true],
      [905, "מיכל בוטל", "perf-cal-tone-canceled", false],
      [906, "נועה ללא שעה שולם", "perf-cal-tone-scheduled-paid", true],
    ];

    // 1. Monthly view (desktop chips + mobile dots)
    const { rerender } = render(<PerformancesView {...baseProps} viewMode="calendar" />);
    const monthlyDesktop = document.querySelector(".perf-calendar-desktop") as HTMLElement;
    const monthlyMobile = document.querySelector(".perf-calendar-mobile") as HTMLElement;
    for (const [, name, expectedClass, expectCheck] of expectations) {
      const chip = within(monthlyDesktop).getByRole("button", { name: new RegExp(name) });
      expect(chip.classList.contains("perf-event-chip")).toBe(true);
      expect(chip.classList.contains(expectedClass)).toBe(true);
      expect(Boolean(chip.querySelector(".perf-ev-paid-mark"))).toBe(expectCheck);
    }
    expect(monthlyMobile.querySelectorAll(".perf-mobile-dot.perf-cal-tone-completed-unpaid").length).toBe(1);
    expect(monthlyMobile.querySelectorAll(".perf-mobile-dot.perf-cal-tone-scheduled-unpaid").length).toBe(1);
    expect(monthlyMobile.querySelectorAll(".perf-mobile-dot.perf-cal-tone-scheduled-paid").length).toBe(2);
    expect(monthlyMobile.querySelectorAll(".perf-mobile-dot.perf-cal-tone-completed-paid").length).toBe(1);
    expect(monthlyMobile.querySelectorAll(".perf-mobile-dot.perf-cal-tone-canceled").length).toBe(1);

    // 2. Weekly view (desktop timed blocks, all-day chip, and mobile dots)
    rerender(<PerformancesView {...baseProps} viewMode="week" />);
    const weeklyDesktop = document.querySelector(".perf-week-desktop") as HTMLElement;
    for (const [id, , expectedClass, expectCheck] of expectations) {
      const el = weeklyDesktop.querySelector(`[data-performance-id="${id}"]`) as HTMLElement | null;
      expect(el).toBeTruthy();
      expect(el!.classList.contains(expectedClass)).toBe(true);
      expect(Boolean(el!.querySelector(".perf-ev-paid-mark"))).toBe(expectCheck);
    }
    expect(document.querySelectorAll(".perf-week-mobile .perf-mobile-dot.perf-cal-tone-completed-unpaid").length).toBe(1);
    expect(document.querySelectorAll(".perf-week-mobile .perf-mobile-dot.perf-cal-tone-scheduled-paid").length).toBe(2);
  });
});





