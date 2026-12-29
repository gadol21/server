import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseBindAddr, type SmtpConfig } from "../src/server/config.js";
import { CrmStore, mergeCustomerChanges, splitLegacyBandDuoProducts } from "../src/server/db.js";
import { DEFAULT_PRODUCTS, DEFAULT_SETTINGS, DEFAULT_STATUSES } from "../src/server/defaults.js";
import { followupEmail, normalizePhoneForWa, offerEmail, renderTemplate, sendMail, whatsappMessage } from "../src/server/mailer.js";
import { createApp } from "../src/server/app.js";
import { FollowupScheduler } from "../src/server/scheduler.js";
import type { Customer, ImportCard, Performance, RuntimeConfig, StatusConfig } from "../src/shared/types.js";

const SAMPLE_CFG: RuntimeConfig = {
  settings: DEFAULT_SETTINGS,
  products: Object.fromEntries(DEFAULT_PRODUCTS.map((p) => [p.key, p])),
  productOrder: DEFAULT_PRODUCTS.map((p) => p.key),
  statuses: Object.fromEntries(DEFAULT_STATUSES.map((s) => [s.key, s])),
  statusOrder: DEFAULT_STATUSES.map((s) => s.key),
};

const SIMULATED_SMTP: SmtpConfig = {
  host: "",
  port: 587,
  security: "starttls",
  user: "",
  password: "",
  from_email: "",
  reply_to: "",
};

describe("Config and mailer helpers", () => {
  it("parses BIND_ADDR and fallbacks", () => {
    expect(parseBindAddr("0.0.0.0:3000", undefined, undefined)).toEqual({ host: "0.0.0.0", port: 3000 });
    expect(parseBindAddr(undefined, "127.0.0.1", 8080)).toEqual({ host: "127.0.0.1", port: 8080 });
    expect(parseBindAddr(undefined, undefined, undefined)).toEqual({ host: "127.0.0.1", port: 3000 });
    expect(() => parseBindAddr("not-a-bind-addr", undefined, undefined)).toThrow();
  });

  it("normalizes Israeli numbers for wa.me and renders templates with single, multiple, or empty products", () => {
    expect(normalizePhoneForWa("050-123-4567")).toBe("972501234567");
    expect(normalizePhoneForWa("+972 52 765 4321")).toBe("972527654321");
    expect(normalizePhoneForWa("00 44 20 7946 0958")).toBe("442079460958");

    const customer = { full_name: "דנה כהן", phone: "050-1234567", products: ["sing_along"] };
    const { text, url } = whatsappMessage(customer, SAMPLE_CFG);
    expect(text).toContain("היי דנה!");
    expect(text).toContain("מופע שירה בציבור");
    expect(url).toMatch(/^https:\/\/wa\.me\/972501234567\?text=/);

    const multiCustomer = { full_name: "דנה כהן", phone: "050-1234567", products: ["sing_along", "band", "duo"] };
    const multiText = whatsappMessage(multiCustomer, SAMPLE_CFG).text;
    expect(multiText).toContain("מופע שירה בציבור, הופעת להקה, הופעת דואו");

    const emptyCustomer = { full_name: "דנה כהן", phone: "050-1234567", products: [] };
    expect(offerEmail(emptyCustomer, SAMPLE_CFG).body).toContain("היי דנה");

    const offer = offerEmail(customer, SAMPLE_CFG);
    expect(offer.subject).toContain("מופע שירה בציבור");
    expect(offer.body).toContain("היי דנה");

    const followup = followupEmail(customer, SAMPLE_CFG);
    expect(followup.subject).toContain("מופע שירה בציבור");
    expect(followup.body).toContain("היי דנה");
    expect(renderTemplate("{unknown} {first_name}", customer, SAMPLE_CFG)).toBe("{unknown} דנה");
  });

  it("simulates sending mail when SMTP host is empty", async () => {
    const mode = await sendMail(SIMULATED_SMTP, "נורית", "dana@example.com", "נושא", "תוכן");
    expect(mode).toBe("simulated");
  });

  it("includes the five requested default statuses", () => {
    expect(DEFAULT_STATUSES.map((s) => s.label)).toEqual([
      "לקוח פעיל",
      "לא רלוונטי",
      "מתעניין",
      "לקוח חם",
      "חדש",
    ]);
  });

  it("defines band and duo as separate default products and splits legacy band_duo lists cleanly", () => {
    const byKey = Object.fromEntries(DEFAULT_PRODUCTS.map((p) => [p.key, p.title]));
    expect(byKey.band).toBe("הופעת להקה");
    expect(byKey.duo).toBe("הופעת דואו");
    expect(byKey.band_duo).toBeUndefined();

    expect(splitLegacyBandDuoProducts(["sing_along", "band_duo"])).toEqual(["sing_along", "band", "duo"]);
    expect(splitLegacyBandDuoProducts(["band", "band_duo", "duo"])).toEqual(["band", "duo"]);
    expect(splitLegacyBandDuoProducts(["sing_along"])).toEqual(["sing_along"]);
    expect(splitLegacyBandDuoProducts([])).toEqual([]);
  });

  it("merges duplicate import cards without overwriting existing status or fields", () => {
    const existing: Customer = {
      id: 1,
      full_name: "דנה כהן",
      role: "",
      id_number: "123456789",
      phone: "+972501234567",
      email: "",
      address: "",
      organization: "מתנס רעננה",
      status: "hot",
      products: ["adult_workshop"],
      next_contact_date: "2026-01-10",
      notes: "שיחה קודמת",
      followup_due_at: "2026-01-05T10:00:00",
      followup_sent_at: null,
      created_at: "2026-01-01T10:00:00",
      city: "",
      region: "",
      tags: "",
      source: "",
    };
    const incoming: ImportCard = {
      row: 2,
      full_name: "דנה כהן",
      role: "מנהלת תרבות",
      organization: "מתנס רעננה",
      phone: "+972501234567",
      email: "dana@example.com",
      city: "רעננה",
      region: "שרון והסביבה",
      notes: "הערה חדשה",
      product: "sing_along",
      needs_review: false,
      matched: [],
      warnings: [],
    };
    const changes = mergeCustomerChanges(existing, incoming, "14/12/2026");
    expect(changes.email).toBe("dana@example.com");
    expect(changes.role).toBe("מנהלת תרבות");
    expect(changes.city).toBe("רעננה");
    expect(changes.region).toBe("שרון והסביבה");
    expect(changes.status).toBeUndefined();
    expect(changes.products).toBeUndefined();
    expect(changes.notes).toContain("שיחה קודמת");
    expect(changes.notes).toContain("[ייבוא 14/12/2026] הערה חדשה");
    expect(changes.tags).toContain("עודכן מקובץ חיצוני 14/12/2026");
  });
});

const MYSQL_URL = process.env.MYSQL_URL;

describe.skipIf(!MYSQL_URL)("MySQL + Hono API integration", () => {
  let store: CrmStore;
  let scheduler: FollowupScheduler;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    store = await CrmStore.connect(MYSQL_URL!, "Asia/Jerusalem");
    await store.pool.query("DELETE FROM performances");
    await store.pool.query("DELETE FROM customer_activities");
    await store.pool.query("DELETE FROM message_log");
    await store.pool.query("DELETE FROM notifications");
    await store.pool.query("DELETE FROM leads");
    scheduler = new FollowupScheduler(store, SIMULATED_SMTP);
    app = createApp({ store, smtp: SIMULATED_SMTP, scheduler });
  });

  afterAll(async () => {
    if (store) await store.close();
  });

  it("responds to /api/health and returns seeded settings and statuses in /api/state", async () => {
    const health = await app.request("/api/health");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });

    const stateRes = await app.request("/api/state");
    expect(stateRes.status).toBe(200);
    const state = (await stateRes.json()) as {
      customers: Customer[];
      leads: Customer[];
      config: { email_mode: string; statuses: StatusConfig[]; products: Record<string, { title: string }> };
    };
    expect(state.customers).toEqual([]);
    expect(state.leads).toEqual([]);
    expect(state.config.email_mode).toBe("simulated");
    expect(state.config.products.sing_along?.title).toBe("מופע שירה בציבור");
    expect(state.config.products.band?.title).toBe("הופעת להקה");
    expect(state.config.products.duo?.title).toBe("הופעת דואו");
    expect(state.config.products.band_duo).toBeUndefined();
    expect(state.config.statuses.map((s) => s.label)).toEqual([
      "לקוח פעיל",
      "לא רלוונטי",
      "מתעניין",
      "לקוח חם",
      "חדש",
    ]);
  });

  it("supports full customer lifecycle, multi-select products, editable statuses, simulated email, and followups", async () => {
    // Create customer with default empty products and new fields
    const createRes = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "דנה כהן",
        id_number: "514937374",
        phone: "050-1234567",
        email: "dana@example.com",
        address: "הרצל 12",
        city: "ירושלים",
        next_contact_date: "2026-12-20",
      }),
    });
    expect(createRes.status).toBe(200);
    const customer = (await createRes.json()) as Customer;
    expect(customer.status).toBe("new");
    expect(customer.products).toEqual([]);
    expect(customer.id_number).toBe("514937374");
    expect(customer.address).toBe("הרצל 12");
    expect(customer.next_contact_date).toBe("2026-12-20");

    // Quick-add a product and assign multiple products
    const quickProdRes = await app.request("/api/settings/products", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "מופע פורים" }),
    });
    expect(quickProdRes.status).toBe(200);
    const quickProd = (await quickProdRes.json()) as { key: string; title: string };

    const updateRes = await app.request(`/api/customers/${customer.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ products: ["sing_along", quickProd.key], status: "hot" }),
    });
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as Customer;
    expect(updated.products).toEqual(["sing_along", quickProd.key]);
    expect(updated.status).toBe("hot");

    // Preview offer email before sending
    const previewRes = await app.request(`/api/customers/${customer.id}/email-preview`);
    expect(previewRes.status).toBe(200);
    const previewBody = (await previewRes.json()) as {
      customer_id: number;
      to: string;
      subject: string;
      body: string;
      email_mode: string;
      product_titles: string[];
    };
    expect(previewBody.customer_id).toBe(customer.id);
    expect(previewBody.to).toBe("dana@example.com");
    expect(previewBody.email_mode).toBe("simulated");
    expect(previewBody.subject).toBeTruthy();
    expect(previewBody.body).toContain("דנה");
    expect(previewBody.product_titles).toContain("מופע פורים");

    // Preview WhatsApp message and switch product_key without logging or auto-sending
    const waPreviewRes = await app.request(`/api/customers/${customer.id}/whatsapp-preview`);
    expect(waPreviewRes.status).toBe(200);
    const waPreview = (await waPreviewRes.json()) as {
      customer_id: number;
      phone_digits: string;
      text: string;
      url: string;
      product_key: string;
      product_options: Array<{ key: string; title: string }>;
    };
    expect(waPreview.customer_id).toBe(customer.id);
    expect(waPreview.phone_digits).toBe("972501234567");
    expect(waPreview.product_key).toBe("sing_along");
    expect(waPreview.product_options.map((p) => p.key)).toEqual(["sing_along", quickProd.key]);
    expect(waPreview.text).toContain("דנה");
    expect(waPreview.url).toContain("https://wa.me/972501234567?text=");

    const waPreviewSwitchedRes = await app.request(
      `/api/customers/${customer.id}/whatsapp-preview?product_key=${encodeURIComponent(quickProd.key)}`,
    );
    expect(waPreviewSwitchedRes.status).toBe(200);
    const waPreviewSwitched = (await waPreviewSwitchedRes.json()) as {
      product_key: string;
      text: string;
    };
    expect(waPreviewSwitched.product_key).toBe(quickProd.key);
    expect(waPreviewSwitched.text).toContain("מופע פורים");

    // Send simulated offer email with custom subject override -> starts followup timer
    const emailRes = await app.request(`/api/customers/${customer.id}/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subject: "הצעה מותאמת לדנה", body: "שלום דנה, מצורפת ההצעה." }),
    });
    expect(emailRes.status).toBe(200);
    const emailBody = (await emailRes.json()) as { mode: string; customer: Customer };
    expect(emailBody.mode).toBe("simulated");
    expect(emailBody.customer.followup_due_at).toBeTruthy();

    const logAfterEmail = (await (await app.request(`/api/customers/${customer.id}/log`)).json()) as Array<{
      subject: string;
      body: string;
    }>;
    expect(logAfterEmail[0]?.subject).toBe("הצעה מותאמת לדנה");
    expect(logAfterEmail[0]?.body).toBe("שלום דנה, מצורפת ההצעה.");

    // Set followup_due_at in the past and trigger followup sweep
    await app.request(`/api/customers/${customer.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ followup_due_at: "2020-01-01T00:00:00" }),
    });
    const runRes = await app.request("/api/run-followups", { method: "POST" });
    expect(runRes.status).toBe(200);

    const afterState = (await (await app.request("/api/state")).json()) as {
      customers: Customer[];
      notifications: Array<{ kind: string; customer_id: number | null }>;
    };
    const updatedCustomer = afterState.customers.find((c) => c.id === customer.id);
    expect(updatedCustomer?.followup_sent_at).toBeTruthy();
    expect(afterState.notifications.some((n) => n.kind === "followup_sent" && n.customer_id === customer.id)).toBe(true);

    // Add and delete custom status
    const addStatusRes = await app.request("/api/settings/statuses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "בבדיקה" }),
    });
    expect(addStatusRes.status).toBe(200);
    const customStatus = (await addStatusRes.json()) as StatusConfig;
    const delStatusRes = await app.request(`/api/settings/statuses/${customStatus.key}`, { method: "DELETE" });
    expect(delStatusRes.status).toBe(200);

    // Update settings & add/delete custom product
    const putSettings = await app.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...DEFAULT_SETTINGS, followup_days: 5 }),
    });
    expect(putSettings.status).toBe(200);

    const putProd = await app.request("/api/settings/products/custom_show", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "מופע מיוחד",
        summary: "תקציר",
        videos: ["https://youtube.com/watch?v=123"],
        pdf: "",
        email_subject: "הצעה למופע מיוחד",
        email_body: "היי {first_name}",
        sort_order: 10,
        payment_link: "https://app.sumit.co.il/pay/default",
        payment_links_by_duration: {
          "60": "https://app.sumit.co.il/pay/60",
          "45": "https://app.sumit.co.il/pay/45",
        },
      }),
    });
    expect(putProd.status).toBe(200);
    const savedProd = (await putProd.json()) as { payment_links_by_duration?: Record<string, string> };
    expect(savedProd.payment_links_by_duration).toEqual({
      "45": "https://app.sumit.co.il/pay/45",
      "60": "https://app.sumit.co.il/pay/60",
    });

    const settingsAfterProd = (await (await app.request("/api/settings")).json()) as {
      products: Array<{ key: string; payment_links_by_duration?: Record<string, string> }>;
    };
    const loadedCustom = settingsAfterProd.products.find((p) => p.key === "custom_show");
    expect(loadedCustom?.payment_links_by_duration).toEqual({
      "45": "https://app.sumit.co.il/pay/45",
      "60": "https://app.sumit.co.il/pay/60",
    });

    const delProd = await app.request("/api/settings/products/custom_show", { method: "DELETE" });
    expect(delProd.status).toBe(200);

    // Delete customer & quick product
    const delCustomer = await app.request(`/api/customers/${customer.id}`, { method: "DELETE" });
    expect(delCustomer.status).toBe(200);
    const delQuickProd = await app.request(`/api/settings/products/${quickProd.key}`, { method: "DELETE" });
    expect(delQuickProd.status).toBe(200);
  });

  it("keeps backwards-compatible /api/leads aliases and /api/state leads alias working", async () => {
    const createdRes = await app.request("/api/leads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "לקוח תאימות",
        phone: "050-555-6666",
        email: "compat@example.com",
      }),
    });
    expect(createdRes.status).toBe(200);
    const created = (await createdRes.json()) as Customer;

    const stateRes = await app.request("/api/state");
    const state = (await stateRes.json()) as { customers: Customer[]; leads: Customer[] };
    expect(state.customers.some((c) => c.id === created.id)).toBe(true);
    expect(state.leads.some((c) => c.id === created.id)).toBe(true);

    const waRes = await app.request(`/api/leads/${created.id}/whatsapp`, { method: "POST" });
    expect(waRes.status).toBe(200);
    const waBody = (await waRes.json()) as { url: string; customer: Customer; lead: Customer };
    expect(waBody.customer.id).toBe(created.id);
    expect(waBody.lead.id).toBe(created.id);

    const emailRes = await app.request(`/api/leads/${created.id}/email`, { method: "POST" });
    expect(emailRes.status).toBe(200);
    const emailBody = (await emailRes.json()) as { mode: string; customer: Customer; lead: Customer };
    expect(emailBody.customer.id).toBe(created.id);
    expect(emailBody.lead.id).toBe(created.id);

    const logRes = await app.request(`/api/leads/${created.id}/log`);
    expect(logRes.status).toBe(200);
    const log = (await logRes.json()) as Array<{ customer_id: number; channel: string }>;
    expect(log).toHaveLength(1);
    expect(log[0]!.customer_id).toBe(created.id);
    expect(log[0]!.channel).toBe("email");

    expect((await app.request(`/api/leads/${created.id}`, { method: "DELETE" })).status).toBe(200);
  });

  it("imports CSV customers and merges duplicates without overwriting status", async () => {
    const csv1 = "שם;טלפון;ארגון\nדנה כהן;0501234567;גן שקד\n";
    const up1 = await app.request("/api/import/file", {
      method: "POST",
      headers: { "X-Filename": encodeURIComponent("customers.csv") },
      body: Buffer.from(csv1, "utf8"),
    });
    expect(up1.status).toBe(200);
    const start = (await up1.json()) as { import_id: string; tables: Array<{ index: number; valid_count: number }> };
    expect(start.tables).toHaveLength(1);
    expect(start.tables[0]!.valid_count).toBe(1);

    const commit1 = await app.request("/api/import/commit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ import_id: start.import_id, tables: [0] }),
    });
    expect(commit1.status).toBe(200);
    const res1 = (await commit1.json()) as { created: number; updated: number };
    expect(res1.created).toBe(1);
    expect(res1.updated).toBe(0);

    // Second import with same phone + new email should merge without duplicating
    const csv2 = "שם;טלפון;אימייל;ארגון\nדנה כהן;050-123-4567;dana@gan.co.il;גן שקד\n";
    const up2 = await app.request("/api/import/file", {
      method: "POST",
      headers: { "X-Filename": encodeURIComponent("customers2.csv") },
      body: Buffer.from(csv2, "utf8"),
    });
    const start2 = (await up2.json()) as { import_id: string };
    const commit2 = await app.request("/api/import/commit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ import_id: start2.import_id, tables: [0] }),
    });
    const res2 = (await commit2.json()) as { created: number; updated: number };
    expect(res2.created).toBe(0);
    expect(res2.updated).toBe(1);
  });

  it("enforces status and product constraints, validation, and empty-contact safeguards", async () => {
    // Reject empty full_name
    const badName = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ full_name: "   " }),
    });
    expect(badName.status).toBe(400);

    // Reject unknown status & unknown product
    const badStatus = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ full_name: "בדיקה", status: "nonexistent" }),
    });
    expect(badStatus.status).toBe(400);

    const badProd = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ full_name: "בדיקה", products: ["nonexistent"] }),
    });
    expect(badProd.status).toBe(400);

    // Create customer with name only (no phone, no email, no products)
    const minimalRes = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ full_name: "לקוח מינימלי" }),
    });
    expect(minimalRes.status).toBe(200);
    const minimal = (await minimalRes.json()) as Customer;
    expect(minimal.phone).toBe("");
    expect(minimal.email).toBe("");
    expect(minimal.products).toEqual([]);
    expect(minimal.next_contact_date).toBeNull();

    // WhatsApp & email reject when phone / email missing
    expect((await app.request(`/api/customers/${minimal.id}/whatsapp`, { method: "POST" })).status).toBe(400);
    expect((await app.request(`/api/customers/${minimal.id}/email-preview`)).status).toBe(400);
    expect((await app.request(`/api/customers/${minimal.id}/email`, { method: "POST" })).status).toBe(400);

    // Add custom status, assign it, test rename & duplicate rejection & in-use delete rejection
    const stRes = await app.request("/api/settings/statuses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "ממתין לאישור" }),
    });
    expect(stRes.status).toBe(200);
    const st = (await stRes.json()) as StatusConfig;

    // Duplicate label on POST -> 409
    const dupStRes = await app.request("/api/settings/statuses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "ממתין לאישור" }),
    });
    expect(dupStRes.status).toBe(409);

    // Duplicate label on PUT -> 409
    const dupRenameRes = await app.request(`/api/settings/statuses/${st.key}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "לקוח חם" }),
    });
    expect(dupRenameRes.status).toBe(409);

    // Valid rename -> 200
    const renameRes = await app.request(`/api/settings/statuses/${st.key}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "ממתין לחתימה" }),
    });
    expect(renameRes.status).toBe(200);
    expect(((await renameRes.json()) as StatusConfig).label).toBe("ממתין לחתימה");

    // Assign custom status + quick product + next_contact_date + duplicate products (should deduplicate)
    const qpRes = await app.request("/api/settings/products", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "סדנת חנוכה" }),
    });
    expect(qpRes.status).toBe(200);
    const qp = (await qpRes.json()) as { key: string; title: string };

    // Calling quick-add again with same title returns existing product instead of duplicating
    const qpAgain = await app.request("/api/settings/products", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "סדנת חנוכה" }),
    });
    expect(qpAgain.status).toBe(200);
    expect(((await qpAgain.json()) as { key: string }).key).toBe(qp.key);

    const assignRes = await app.request(`/api/customers/${minimal.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status: st.key,
        products: [qp.key, qp.key, "sing_along"],
        next_contact_date: "2026-12-30",
      }),
    });
    expect(assignRes.status).toBe(200);
    const assigned = (await assignRes.json()) as Customer;
    expect(assigned.products).toEqual([qp.key, "sing_along"]);
    expect(assigned.next_contact_date).toBe("2026-12-30");

    // Deleting in-use status or in-use product -> 409
    expect((await app.request(`/api/settings/statuses/${st.key}`, { method: "DELETE" })).status).toBe(409);
    expect((await app.request(`/api/settings/products/${qp.key}`, { method: "DELETE" })).status).toBe(409);

    // Clearing next_contact_date and removing products
    const clearRes = await app.request(`/api/customers/${minimal.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ next_contact_date: "", products: [], status: "new" }),
    });
    expect(clearRes.status).toBe(200);
    const cleared = (await clearRes.json()) as Customer;
    expect(cleared.next_contact_date).toBeNull();
    expect(cleared.products).toEqual([]);

    // Now deleting the unused custom status & product succeeds
    expect((await app.request(`/api/settings/statuses/${st.key}`, { method: "DELETE" })).status).toBe(200);
    expect((await app.request(`/api/settings/products/${qp.key}`, { method: "DELETE" })).status).toBe(200);

    // Clean up customer
    expect((await app.request(`/api/customers/${minimal.id}`, { method: "DELETE" })).status).toBe(200);
  });

  it("safely upgrades a legacy leads table schema without losing compatibility", async () => {
    const legacyUrl = new URL(MYSQL_URL!);
    legacyUrl.pathname = "/crm_legacy_upgrade_test";
    const baseUrl = new URL(MYSQL_URL!);
    baseUrl.pathname = "/";

    // Create a fresh DB with the OLD leads schema
    const mysql = await import("mysql2/promise");
    const admin = await mysql.createConnection({ uri: baseUrl.toString() });
    try {
      await admin.query("DROP DATABASE IF EXISTS crm_legacy_upgrade_test");
      await admin.query("CREATE DATABASE crm_legacy_upgrade_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
      await admin.query("USE crm_legacy_upgrade_test");
      await admin.query(`CREATE TABLE leads (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        full_name VARCHAR(255) NOT NULL,
        phone VARCHAR(100) NOT NULL DEFAULT '',
        email VARCHAR(255) NOT NULL DEFAULT '',
        organization VARCHAR(255) NOT NULL DEFAULT '',
        status VARCHAR(32) NOT NULL DEFAULT 'new',
        product VARCHAR(64) NOT NULL,
        contact_date VARCHAR(20) NULL,
        event_date VARCHAR(20) NULL,
        notes TEXT NOT NULL,
        followup_due_at VARCHAR(32) NULL,
        followup_sent_at VARCHAR(32) NULL,
        created_at VARCHAR(32) NOT NULL,
        city VARCHAR(120) NOT NULL DEFAULT '',
        region VARCHAR(120) NOT NULL DEFAULT '',
        tags VARCHAR(500) NOT NULL DEFAULT '',
        source VARCHAR(255) NOT NULL DEFAULT ''
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
      await admin.query(`CREATE TABLE sumit_receipts (
        doc_id BIGINT PRIMARY KEY,
        doc_number BIGINT NULL,
        doc_date VARCHAR(20) NOT NULL,
        customer_name VARCHAR(255) NOT NULL DEFAULT '',
        customer_phone VARCHAR(100) NULL,
        customer_email VARCHAR(255) NULL,
        description TEXT NOT NULL,
        total_agorot BIGINT NOT NULL,
        doc_type INT NOT NULL DEFAULT 2,
        is_credit TINYINT(1) NOT NULL DEFAULT 0,
        items_json TEXT NOT NULL,
        status VARCHAR(32) NOT NULL,
        matched_customer_id BIGINT NULL,
        matched_performance_ids_json TEXT NOT NULL,
        ai_suggestion_json TEXT NULL,
        resolution_note TEXT NOT NULL,
        sheet_synced_at VARCHAR(32) NULL,
        created_at VARCHAR(32) NOT NULL,
        resolved_at VARCHAR(32) NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
      await admin.query(
        `INSERT INTO sumit_receipts
          (doc_id, doc_number, doc_date, customer_name, description, total_agorot, doc_type, is_credit,
           items_json, status, matched_customer_id, matched_performance_ids_json, resolution_note, created_at)
         VALUES (777, 12, '2026-01-10', 'לקוח ותיק', 'שיעור', 20000, 405, 0, '[]', 'approved', NULL, '[]', 'הותאם', '2026-01-10T10:00:00')`,
      );
    } finally {
      await admin.end();
    }

    const upgradedStore = await CrmStore.connect(legacyUrl.toString(), "Asia/Jerusalem");
    try {
      const cfg = await upgradedStore.loadRuntimeConfig();
      expect(cfg.statusOrder).toHaveLength(5);
      const created = await upgradedStore.createCustomer(
        {
          full_name: "לקוח אחרי שדרוג",
          id_number: "123456789",
          address: "דיזנגוף 10",
          next_contact_date: "2026-12-25",
          products: ["sing_along", "band", "duo"],
        },
        cfg,
      );
      expect(created.id_number).toBe("123456789");
      expect(created.address).toBe("דיזנגוף 10");
      expect(created.next_contact_date).toBe("2026-12-25");
      expect(created.products).toEqual(["sing_along", "band", "duo"]);

      const legacyReceipt = await upgradedStore.getSumitReceipt(777);
      expect(legacyReceipt?.status).toBe("approved");
      expect(legacyReceipt?.resolution_action).toBeNull();
      const resetReceipt = await upgradedStore.resetSumitReceiptToPending(777, {
        status: "pending_review",
        resolution_note: "הוחזר להמתנה",
      });
      expect(resetReceipt.status).toBe("pending_review");
    } finally {
      await upgradedStore.close();
      const cleanup = await mysql.createConnection({ uri: baseUrl.toString() });
      await cleanup.query("DROP DATABASE IF EXISTS crm_legacy_upgrade_test");
      await cleanup.end();
    }
  }, 15_000);

  it("idempotently splits legacy band_duo product into band and duo and migrates existing customers", async () => {
    const legacyUrl = new URL(MYSQL_URL!);
    legacyUrl.pathname = "/crm_band_duo_migration_test";
    const baseUrl = new URL(MYSQL_URL!);
    baseUrl.pathname = "/";

    const mysql = await import("mysql2/promise");
    const admin = await mysql.createConnection({ uri: baseUrl.toString() });
    try {
      await admin.query("DROP DATABASE IF EXISTS crm_band_duo_migration_test");
      await admin.query(
        "CREATE DATABASE crm_band_duo_migration_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci",
      );
      await admin.query("USE crm_band_duo_migration_test");
      await admin.query(`CREATE TABLE products (
        product_key VARCHAR(64) PRIMARY KEY,
        title VARCHAR(255) NOT NULL,
        summary TEXT NOT NULL,
        videos_json TEXT NOT NULL,
        pdf VARCHAR(1000) NOT NULL DEFAULT '',
        email_subject VARCHAR(500) NOT NULL,
        email_body TEXT NOT NULL,
        sort_order INT NOT NULL DEFAULT 0
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
      await admin.query(`CREATE TABLE leads (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        full_name VARCHAR(255) NOT NULL,
        id_number VARCHAR(64) NOT NULL DEFAULT '',
        phone VARCHAR(100) NOT NULL DEFAULT '',
        email VARCHAR(255) NOT NULL DEFAULT '',
        address VARCHAR(255) NOT NULL DEFAULT '',
        city VARCHAR(120) NOT NULL DEFAULT '',
        region VARCHAR(120) NOT NULL DEFAULT '',
        organization VARCHAR(255) NOT NULL DEFAULT '',
        status VARCHAR(64) NOT NULL DEFAULT 'new',
        products_json TEXT NOT NULL,
        next_contact_date VARCHAR(20) NULL,
        contact_date VARCHAR(20) NULL,
        event_date VARCHAR(20) NULL,
        notes TEXT NOT NULL,
        followup_due_at VARCHAR(32) NULL,
        followup_sent_at VARCHAR(32) NULL,
        created_at VARCHAR(32) NOT NULL,
        tags VARCHAR(500) NOT NULL DEFAULT '',
        source VARCHAR(255) NOT NULL DEFAULT ''
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      await admin.execute(
        `INSERT INTO products (product_key, title, summary, videos_json, pdf, email_subject, email_body, sort_order)
         VALUES
           ('sing_along', 'מופע שירה בציבור', 'תקציר', '[]', '', 'נושא', 'תוכן', 0),
           ('band_duo', 'הופעת להקה / דואו', 'תקציר ישן', '["https://youtube.com/watch?v=custom"]', 'https://drive.google.com/custom.pdf', 'הופעת להקה / דואו', 'תוכן', 1),
           ('general', 'כללי', 'תקציר', '[]', '', 'נושא', 'תוכן', 2)`,
      );
      await admin.execute(
        `INSERT INTO leads (full_name, status, products_json, contact_date, event_date, notes, created_at)
         VALUES ('לקוח עם להקה ודואו', 'interested', '["sing_along","band_duo"]', '2026-01-01', '2026-06-01', '', '2026-01-01T10:00:00')`,
      );
    } finally {
      await admin.end();
    }

    let store1: CrmStore | undefined;
    let store2: CrmStore | undefined;
    try {
      store1 = await CrmStore.connect(legacyUrl.toString(), "Asia/Jerusalem");
      const cfg1 = await store1.loadRuntimeConfig();
      expect(cfg1.products.band_duo).toBeUndefined();
      expect(cfg1.products.band?.title).toBe("הופעת להקה");
      expect(cfg1.products.duo?.title).toBe("הופעת דואו");
      expect(cfg1.products.band?.videos).toEqual(["https://youtube.com/watch?v=custom"]);
      expect(cfg1.products.band?.pdf).toBe("https://drive.google.com/custom.pdf");
      expect(cfg1.products.duo?.videos).toEqual(["https://youtube.com/watch?v=custom"]);
      expect(cfg1.products.duo?.pdf).toBe("https://drive.google.com/custom.pdf");
      expect(cfg1.productOrder).toEqual(["sing_along", "band", "duo", "general", "vocal_lesson"]);

      const customers = await store1.listCustomers();
      expect(customers).toHaveLength(1);
      expect(customers[0]!.products).toEqual(["sing_along", "band", "duo"]);

      // Reconnecting is idempotent and does not re-create deleted products
      await store1.updateCustomer(customers[0]!.id, { products: ["sing_along", "band"] }, cfg1);
      await store1.deleteProduct("duo");
      await store1.close();
      store1 = undefined;

      store2 = await CrmStore.connect(legacyUrl.toString(), "Asia/Jerusalem");
      const cfg2 = await store2.loadRuntimeConfig();
      expect(cfg2.products.band_duo).toBeUndefined();
      expect(cfg2.products.band?.title).toBe("הופעת להקה");
      expect(cfg2.products.duo).toBeUndefined();
    } finally {
      if (store1) await store1.close();
      if (store2) await store2.close();
      const cleanup = await mysql.createConnection({ uri: baseUrl.toString() });
      await cleanup.query("DROP DATABASE IF EXISTS crm_band_duo_migration_test");
      await cleanup.end();
    }
  });

  it("exposes /mcp backed by MySQL and interoperates cleanly with the REST API", async () => {
    const client = new Client({ name: "mysql-mcp-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
      fetch: async (input, init) => app.fetch(new Request(input, init)),
    });
    await client.connect(transport);
    try {
      const parseText = <T>(res: { content?: unknown; isError?: boolean }): T => {
        expect(res.isError).not.toBe(true);
        const blocks = res.content as Array<{ type: string; text?: string }>;
        return JSON.parse(blocks.find((b) => b.type === "text")!.text!) as T;
      };

      const created = parseText<{ customer: Customer }>(
        await client.callTool({
          name: "create_customer",
          arguments: {
            full_name: "רוני שמיר",
            phone: "054-777-1122",
            email: "roni@example.com",
            organization: "תיאטרון גבעתיים",
            products: ["sing_along"],
          },
        }),
      );
      expect(created.customer.id).toBeGreaterThan(0);

      // Visible through REST /api/state
      const state = (await (await app.request("/api/state")).json()) as { customers: Customer[] };
      expect(state.customers.some((c) => c.id === created.customer.id && c.full_name === "רוני שמיר")).toBe(true);

      // Modify through MCP
      const updated = parseText<{ customer: Customer }>(
        await client.callTool({
          name: "update_customer",
          arguments: {
            id: created.customer.id,
            status: "hot",
            notes: "עודכן דרך MCP מול MySQL",
          },
        }),
      );
      expect(updated.customer.status).toBe("hot");

      // Search through MCP
      const listed = parseText<{ total: number; customers: Customer[] }>(
        await client.callTool({
          name: "list_customers",
          arguments: { query: "גבעתיים", status: "hot" },
        }),
      );
      expect(listed.total).toBe(1);
      expect(listed.customers[0]!.id).toBe(created.customer.id);

      // Clean up through MCP
      const deleted = parseText<{ ok: boolean }>(
        await client.callTool({
          name: "delete_customer",
          arguments: { id: created.customer.id },
        }),
      );
      expect(deleted.ok).toBe(true);
    } finally {
      await client.close();
    }
  });

  it("persists role, logs automatic status/date changes, and supports manual activity CRUD on the timeline", async () => {
    const createRes = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "תמר אברהמי",
        role: "מנהלת תרבות",
        organization: "מתנ״ס כפר סבא",
        phone: "050-5551234",
        email: "tamar@example.com",
      }),
    });
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as Customer;
    expect(created.role).toBe("מנהלת תרבות");

    // Status change creates a system audit entry
    const statusRes = await app.request(`/api/customers/${created.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "hot" }),
    });
    expect(statusRes.status).toBe(200);

    // Add quote activity + atomic next_contact_date update
    const actRes = await app.request(`/api/customers/${created.id}/activities`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "quote",
        content: "הצעת מחיר למופע יום האישה",
        amount_ils: 4200,
        next_contact_date: "2027-02-01",
      }),
    });
    expect(actRes.status).toBe(201);
    const actBody = (await actRes.json()) as {
      activity: { id: number; kind: string; amount_ils: number | null };
      customer: Customer;
    };
    expect(actBody.activity.kind).toBe("quote");
    expect(actBody.activity.amount_ils).toBe(4200);
    expect(actBody.customer.next_contact_date).toBe("2027-02-01");

    // Edit manual activity
    const editRes = await app.request(`/api/customers/${created.id}/activities/${actBody.activity.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "הצעת מחיר מעודכנת כולל הגברה", amount_ils: 4800 }),
    });
    expect(editRes.status).toBe(200);

    // Timeline includes manual quote + status_change + next_contact_change + last_contact_at
    const tlRes = await app.request(`/api/customers/${created.id}/timeline`);
    expect(tlRes.status).toBe(200);
    const tl = (await tlRes.json()) as {
      last_contact_at: string | null;
      items: Array<{ item_type: string; activity?: { id: number; kind: string; amount_ils: number | null } }>;
    };
    expect(tl.last_contact_at).toBeTruthy();
    const kinds = tl.items.filter((i) => i.item_type === "activity").map((i) => i.activity!.kind);
    expect(kinds).toContain("quote");
    expect(kinds).toContain("status_change");
    expect(kinds).toContain("next_contact_change");

    // Attempting to delete system audit entry fails with 400
    const sysItem = tl.items.find((i) => i.item_type === "activity" && i.activity!.kind === "status_change");
    const badDel = await app.request(`/api/customers/${created.id}/activities/${sysItem!.activity!.id}`, {
      method: "DELETE",
    });
    expect(badDel.status).toBe(400);

    // Deleting manual activity succeeds
    const okDel = await app.request(`/api/customers/${created.id}/activities/${actBody.activity.id}`, {
      method: "DELETE",
    });
    expect(okDel.status).toBe(200);

    // Cleanup customer
    const delCust = await app.request(`/api/customers/${created.id}`, { method: "DELETE" });
    expect(delCust.status).toBe(200);
  });

  it("supports performance CRUD, filters, atomic activate_customer, timeline cards, product guard, and cascade delete", async () => {
    const custRes = await app.request("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "רון מזרחי",
        organization: "היכל התרבות כפר סבא",
        phone: "052-8889900",
        email: "ron@kfarsaba.example",
        status: "interested",
        products: ["sing_along"],
      }),
    });
    expect(custRes.status).toBe(200);
    const customer = (await custRes.json()) as Customer;
    await store.startTimer(customer.id, 4);

    // Create scheduled performance with activate_customer: true
    const createRes = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: customer.id,
        event_date: "2027-04-12",
        event_time: "20:30",
        duration_minutes: 90,
        product_key: "sing_along",
        location: "היכל התרבות כפר סבא",
        price_ils: 5200,
        notes: "בדיקת סאונד ב-18:30",
        activate_customer: true,
      }),
    });
    expect(createRes.status).toBe(201);
    const createdBody = (await createRes.json()) as {
      performance: Performance;
      customer: Customer;
    };
    expect(createdBody.performance.status).toBe("scheduled");
    expect(createdBody.performance.price_ils).toBe(5200);
    expect(createdBody.performance.duration_minutes).toBe(90);
    expect(createdBody.performance.customer_name).toBe("רון מזרחי");
    expect(createdBody.customer.status).toBe("active");
    expect(createdBody.customer.followup_due_at).toBeNull();

    // Filter by month range, customer_id, and status
    const listMatch = await app.request(
      `/api/performances?from=2027-04-01&to=2027-04-30&customer_id=${customer.id}&status=scheduled`,
    );
    expect(listMatch.status).toBe(200);
    const listed = (await listMatch.json()) as Performance[];
    expect(listed.length).toBe(1);
    expect(listed[0]!.id).toBe(createdBody.performance.id);

    const listEmpty = await app.request("/api/performances?from=2027-05-01&to=2027-05-31");
    expect(listEmpty.status).toBe(200);
    expect((await listEmpty.json()) as Performance[]).toEqual([]);

    // Update performance status and price
    const putRes = await app.request(`/api/performances/${createdBody.performance.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "completed", price_ils: 5500, notes: "מופע מוצלח" }),
    });
    expect(putRes.status).toBe(200);
    const updatedPerf = (await putRes.json()) as Performance;
    expect(updatedPerf.status).toBe("completed");
    expect(updatedPerf.price_ils).toBe(5500);

    // /api/state includes performances & /timeline returns performance card + status_change
    const stateRes = await app.request("/api/state");
    expect(stateRes.status).toBe(200);
    const stateBody = (await stateRes.json()) as { performances?: Performance[] };
    expect(stateBody.performances?.some((p) => p.id === updatedPerf.id)).toBe(true);

    const tlRes = await app.request(`/api/customers/${customer.id}/timeline`);
    expect(tlRes.status).toBe(200);
    const tl = (await tlRes.json()) as {
      items: Array<{ item_type: string; performance?: Performance }>;
    };
    expect(tl.items.some((i) => i.item_type === "performance" && i.performance?.id === updatedPerf.id)).toBe(true);

    // Product used by a performance cannot be deleted (409) until performance is removed
    const customProdRes = await app.request("/api/settings/products", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "מופע מיוחד לבדיקה" }),
    });
    expect(customProdRes.status).toBe(200);
    const customProd = (await customProdRes.json()) as { key: string; title: string };

    const customPerfRes = await app.request("/api/performances", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: customer.id,
        event_date: "2027-04-20",
        product_key: customProd.key,
        location: "רעננה",
      }),
    });
    expect(customPerfRes.status).toBe(201);
    const customPerf = ((await customPerfRes.json()) as { performance: Performance }).performance;
    expect(customPerf.id).toBeGreaterThan(0);

    const blockedProdDel = await app.request(`/api/settings/products/${customProd.key}`, { method: "DELETE" });
    expect(blockedProdDel.status).toBe(409);

    const delPerf1 = await app.request(`/api/performances/${updatedPerf.id}`, { method: "DELETE" });
    expect(delPerf1.status).toBe(200);

    // Deleting the customer cascades deletion of remaining customPerf
    const delCust = await app.request(`/api/customers/${customer.id}`, { method: "DELETE" });
    expect(delCust.status).toBe(200);

    const afterCustDel = await app.request(`/api/performances?customer_id=${customer.id}`);
    expect((await afterCustDel.json()) as Performance[]).toEqual([]);

    const okProdDel = await app.request(`/api/settings/products/${customProd.key}`, { method: "DELETE" });
    expect(okProdDel.status).toBe(200);
  });

  it("tracks Google Calendar sync state and stale/due queries in MySQL", async () => {
    const cfg = await store.loadRuntimeConfig();
    const customer = await store.createCustomer(
      { full_name: "בדיקת יומן גוגל", phone: "050-8887766", products: ["vocal_lesson"] },
      cfg,
    );
    const created = await store.createPerformance(
      {
        customer_id: customer.id,
        product_key: "vocal_lesson",
        event_kind: "lesson",
        event_date: "2027-05-01",
        event_time: "17:00",
        duration_minutes: 45,
      },
      cfg,
    );

    // Newly created performance is due for Google Calendar sync
    let due = await store.listEventsDueForGoogleCalendarSync();
    expect(due.some((p) => p.id === created.performance.id)).toBe(true);

    // After marking synced, it disappears from due list
    await store.updatePerformanceGoogleSync(created.performance.id, {
      google_event_id: "gcal_mysql_1",
      google_synced_at: "2099-01-01T00:00:00",
    });
    due = await store.listEventsDueForGoogleCalendarSync();
    expect(due.some((p) => p.id === created.performance.id)).toBe(false);

    // Marking customer performances stale puts it back in due list while keeping google_event_id
    const staleByCustomer = await store.markCustomerPerformancesCalendarStale(customer.id);
    expect(staleByCustomer).toBe(1);
    due = await store.listEventsDueForGoogleCalendarSync();
    const found = due.find((p) => p.id === created.performance.id);
    expect(found?.google_event_id).toBe("gcal_mysql_1");
    expect(found?.google_synced_at).toBeNull();

    // Mark synced again, then mark stale by product key
    await store.updatePerformanceGoogleSync(created.performance.id, {
      google_event_id: "gcal_mysql_1",
      google_synced_at: "2099-01-01T00:00:00",
    });
    const staleByProduct = await store.markProductPerformancesCalendarStale("vocal_lesson");
    expect(staleByProduct).toBeGreaterThanOrEqual(1);
    due = await store.listEventsDueForGoogleCalendarSync();
    expect(due.some((p) => p.id === created.performance.id)).toBe(true);

    // Canceled performance with google_event_id stays due until cleared
    await store.updatePerformanceGoogleSync(created.performance.id, {
      google_event_id: "gcal_mysql_1",
      google_synced_at: "2099-01-01T00:00:00",
    });
    await store.updatePerformance(created.performance.id, { status: "canceled" }, cfg);
    due = await store.listEventsDueForGoogleCalendarSync();
    expect(due.some((p) => p.id === created.performance.id)).toBe(true);

    // Lookup by google_event_id and reset day-before reminder
    await store.updatePerformanceGoogleSync(created.performance.id, {
      google_event_id: "gcal_mysql_lookup_1",
      google_synced_at: "2099-01-01T00:00:00",
    });
    const byEventId = await store.findPerformanceByGoogleEventId("gcal_mysql_lookup_1");
    expect(byEventId?.id).toBe(created.performance.id);
    await store.markPerformanceReminderSent(created.performance.id, "before");
    expect((await store.getPerformance(created.performance.id)).payment_reminder_before_sent_at).toBeTruthy();
    await store.resetPerformanceBeforePaymentReminder(created.performance.id);
    expect((await store.getPerformance(created.performance.id)).payment_reminder_before_sent_at).toBeNull();

    // Sync token & watch channel persistence per calendar ID (independent columns on the same row)
    const testCalId = "test-cal@group.calendar.google.com";
    expect(await store.getGoogleCalendarSyncToken(testCalId)).toBeNull();
    expect(await store.getGoogleCalendarWatchChannel(testCalId)).toBeNull();

    await store.saveGoogleCalendarSyncToken(testCalId, "tok_alpha_1");
    expect(await store.getGoogleCalendarSyncToken(testCalId)).toBe("tok_alpha_1");

    const watchChannel = {
      channelId: "chan-mysql-1",
      resourceId: "res-mysql-1",
      token: "secret-tok-123",
      webhookUrl: "https://crm.example.com/webhooks/google-calendar",
      expirationMs: 1_900_000_000_000,
    };
    await store.saveGoogleCalendarWatchChannel(testCalId, watchChannel);
    expect(await store.getGoogleCalendarWatchChannel(testCalId)).toEqual(watchChannel);
    // Saving watch channel preserves sync_token
    expect(await store.getGoogleCalendarSyncToken(testCalId)).toBe("tok_alpha_1");

    // Updating sync_token preserves watch channel
    await store.saveGoogleCalendarSyncToken(testCalId, "tok_alpha_2");
    expect(await store.getGoogleCalendarSyncToken(testCalId)).toBe("tok_alpha_2");
    expect(await store.getGoogleCalendarWatchChannel(testCalId)).toEqual(watchChannel);

    await store.saveGoogleCalendarWatchChannel(testCalId, null);
    expect(await store.getGoogleCalendarWatchChannel(testCalId)).toBeNull();
    expect(await store.getGoogleCalendarSyncToken(testCalId)).toBe("tok_alpha_2");

    await store.saveGoogleCalendarSyncToken(testCalId, null);
    expect(await store.getGoogleCalendarSyncToken(testCalId)).toBeNull();

    // Clearing google_event_id removes canceled event from due list
    await store.updatePerformanceGoogleSync(created.performance.id, {
      google_event_id: null,
      google_synced_at: null,
    });
    due = await store.listEventsDueForGoogleCalendarSync();
    expect(due.some((p) => p.id === created.performance.id)).toBe(false);

    await store.deleteCustomer(customer.id);
  });

  it("persists Web Push VAPID config, device subscriptions, preferences, and atomic delivery deduplication in MySQL", async () => {
    const ensured1 = await store.ensurePushConfig("pub_key_1", "priv_key_1", "mailto:crm@example.com");
    expect(ensured1.vapid_public_key).toBe("pub_key_1");
    expect(ensured1.vapid_private_key).toBe("priv_key_1");
    expect(ensured1.preferences.morning_digest_enabled).toBe(true);

    // Calling ensurePushConfig again with different keys must keep existing persisted keys
    const ensured2 = await store.ensurePushConfig("pub_key_2", "priv_key_2", "mailto:other@example.com");
    expect(ensured2.vapid_public_key).toBe("pub_key_1");

    // Update preferences
    const updatedPrefs = await store.updatePushPreferences({
      ...ensured1.preferences,
      morning_digest_time: "09:15",
      upcoming_event_lead_minutes: 30,
      sumit_receipts_enabled: false,
    });
    expect(updatedPrefs.morning_digest_time).toBe("09:15");
    expect(updatedPrefs.upcoming_event_lead_minutes).toBe(30);
    expect(updatedPrefs.sumit_receipts_enabled).toBe(false);
    const reloaded = await store.getPushConfig();
    expect(reloaded?.preferences.morning_digest_time).toBe("09:15");
    expect(reloaded?.preferences.sumit_receipts_enabled).toBe(false);

    // Subscriptions CRUD & per-device preferences
    const ep = "https://fcm.googleapis.com/fcm/send/mysql-test-device";
    const subRes = await store.upsertPushSubscription({
      endpoint: ep,
      p256dh: "p256dh_val",
      auth: "auth_val",
      user_agent: "Mozilla/5.0 (iPhone)",
      device_label: "iPhone · Safari",
    });
    expect(subRes.subscriber_count).toBe(1);
    expect(subRes.preferences.sumit_receipts_enabled).toBe(true);
    expect(await store.hasPushSubscription(ep)).toBe(subRes.id);

    const updatedSubPrefs = await store.updatePushSubscriptionPreferences(subRes.id, {
      ...subRes.preferences,
      morning_digest_enabled: false,
      sumit_receipts_enabled: false,
      upcoming_event_lead_minutes: 15,
    });
    expect(updatedSubPrefs?.morning_digest_enabled).toBe(false);
    expect(updatedSubPrefs?.sumit_receipts_enabled).toBe(false);
    expect(updatedSubPrefs?.upcoming_event_lead_minutes).toBe(15);

    // Updating an unknown subscription returns null
    expect(await store.updatePushSubscriptionPreferences("0".repeat(64), subRes.preferences)).toBeNull();

    // Re-subscribing same endpoint preserves its per-device preferences
    const reSub = await store.upsertPushSubscription({
      endpoint: ep,
      p256dh: "p256dh_val_2",
      auth: "auth_val_2",
      user_agent: "Mozilla/5.0 (iPhone)",
      device_label: "iPhone · Safari",
    });
    expect(reSub.preferences.morning_digest_enabled).toBe(false);
    expect(reSub.preferences.sumit_receipts_enabled).toBe(false);
    expect(reSub.preferences.upcoming_event_lead_minutes).toBe(15);

    await store.touchPushSubscriptionsSent([subRes.id]);
    const list = await store.listPushSubscriptions();
    expect(list).toHaveLength(1);
    expect(list[0]!.device_label).toBe("iPhone · Safari");
    expect(list[0]!.last_sent_at).toBeTruthy();
    expect(list[0]!.preferences.sumit_receipts_enabled).toBe(false);

    // Atomic delivery key claim
    expect(await store.claimPushDelivery("morning_digest:2099-01-01", "morning_digest")).toBe(true);
    expect(await store.claimPushDelivery("morning_digest:2099-01-01", "morning_digest")).toBe(false);

    // Unsubscribe
    expect(await store.deletePushSubscriptionById(subRes.id)).toBe(true);
    expect(await store.hasPushSubscription(ep)).toBeNull();
  });
});


