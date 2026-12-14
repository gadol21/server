import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseBindAddr, type SmtpConfig } from "../src/server/config.js";
import { CrmStore, mergeLeadChanges } from "../src/server/db.js";
import { DEFAULT_PRODUCTS, DEFAULT_SETTINGS } from "../src/server/defaults.js";
import { followupEmail, normalizePhoneForWa, offerEmail, renderTemplate, sendMail, whatsappMessage } from "../src/server/mailer.js";
import { createApp } from "../src/server/app.js";
import { FollowupScheduler } from "../src/server/scheduler.js";
import type { ImportCard, Lead, RuntimeConfig } from "../src/shared/types.js";

const SAMPLE_CFG: RuntimeConfig = {
  settings: DEFAULT_SETTINGS,
  products: Object.fromEntries(DEFAULT_PRODUCTS.map((p) => [p.key, p])),
  productOrder: DEFAULT_PRODUCTS.map((p) => p.key),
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

  it("normalizes Israeli numbers for wa.me and renders templates", () => {
    expect(normalizePhoneForWa("050-123-4567")).toBe("972501234567");
    expect(normalizePhoneForWa("+972 52 765 4321")).toBe("972527654321");
    expect(normalizePhoneForWa("00 44 20 7946 0958")).toBe("442079460958");

    const lead = { full_name: "דנה כהן", phone: "050-1234567", product: "sing_along" };
    const { text, url } = whatsappMessage(lead, SAMPLE_CFG);
    expect(text).toContain("היי דנה!");
    expect(text).toContain("מופע שירה בציבור");
    expect(url).toMatch(/^https:\/\/wa\.me\/972501234567\?text=/);

    const offer = offerEmail(lead, SAMPLE_CFG);
    expect(offer.subject).toContain("מופע שירה בציבור");
    expect(offer.body).toContain("היי דנה");

    const followup = followupEmail(lead, SAMPLE_CFG);
    expect(followup.subject).toContain("מופע שירה בציבור");
    expect(followup.body).toContain("היי דנה");
    expect(renderTemplate("{unknown} {first_name}", lead, SAMPLE_CFG)).toBe("{unknown} דנה");
  });

  it("simulates sending mail when SMTP host is empty", async () => {
    const mode = await sendMail(SIMULATED_SMTP, "נורית", "dana@example.com", "נושא", "תוכן");
    expect(mode).toBe("simulated");
  });

  it("merges duplicate import cards without overwriting existing status or fields", () => {
    const existing: Lead = {
      id: 1,
      full_name: "דנה כהן",
      phone: "+972501234567",
      email: "",
      organization: "מתנס רעננה",
      status: "offer_sent",
      product: "adult_workshop",
      contact_date: "2026-01-01",
      event_date: null,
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
    const changes = mergeLeadChanges(existing, incoming, "14/12/2026");
    expect(changes.email).toBe("dana@example.com");
    expect(changes.city).toBe("רעננה");
    expect(changes.region).toBe("שרון והסביבה");
    expect(changes.status).toBeUndefined();
    expect(changes.product).toBeUndefined();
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
    await store.pool.query("DELETE FROM message_log");
    await store.pool.query("DELETE FROM notifications");
    await store.pool.query("DELETE FROM leads");
    scheduler = new FollowupScheduler(store, SIMULATED_SMTP);
    app = createApp({ store, smtp: SIMULATED_SMTP, scheduler });
  });

  afterAll(async () => {
    if (store) await store.close();
  });

  it("responds to /api/health and returns seeded settings in /api/state", async () => {
    const health = await app.request("/api/health");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });

    const stateRes = await app.request("/api/state");
    expect(stateRes.status).toBe(200);
    const state = (await stateRes.json()) as {
      leads: Lead[];
      config: { email_mode: string; products: Record<string, { title: string }> };
    };
    expect(state.config.email_mode).toBe("simulated");
    expect(state.config.products.sing_along?.title).toBe("מופע שירה בציבור");
  });

  it("supports full lead lifecycle, simulated email, followups, and settings editing", async () => {
    // Create lead
    const createRes = await app.request("/api/leads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "דנה כהן",
        phone: "050-1234567",
        email: "dana@example.com",
        product: "sing_along",
      }),
    });
    expect(createRes.status).toBe(200);
    const lead = (await createRes.json()) as Lead;
    expect(lead.status).toBe("new");

    // Send simulated offer email -> transitions to offer_sent with followup_due_at
    const emailRes = await app.request(`/api/leads/${lead.id}/email`, { method: "POST" });
    expect(emailRes.status).toBe(200);
    const emailBody = (await emailRes.json()) as { mode: string; lead: Lead };
    expect(emailBody.mode).toBe("simulated");
    expect(emailBody.lead.status).toBe("offer_sent");
    expect(emailBody.lead.followup_due_at).toBeTruthy();

    // Set followup_due_at in the past and trigger followup sweep
    await app.request(`/api/leads/${lead.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ followup_due_at: "2020-01-01T00:00:00" }),
    });
    const runRes = await app.request("/api/run-followups", { method: "POST" });
    expect(runRes.status).toBe(200);

    const afterState = (await (await app.request("/api/state")).json()) as {
      leads: Lead[];
      notifications: Array<{ kind: string }>;
    };
    const updatedLead = afterState.leads.find((l) => l.id === lead.id);
    expect(updatedLead?.status).toBe("followup");
    expect(updatedLead?.followup_sent_at).toBeTruthy();
    expect(afterState.notifications.some((n) => n.kind === "followup_sent")).toBe(true);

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
      }),
    });
    expect(putProd.status).toBe(200);

    const delProd = await app.request("/api/settings/products/custom_show", { method: "DELETE" });
    expect(delProd.status).toBe(200);

    // Delete lead
    const delLead = await app.request(`/api/leads/${lead.id}`, { method: "DELETE" });
    expect(delLead.status).toBe(200);
  });

  it("imports CSV leads and merges duplicates without overwriting status", async () => {
    const csv1 = "שם;טלפון;ארגון\nדנה כהן;0501234567;גן שקד\n";
    const up1 = await app.request("/api/import/file", {
      method: "POST",
      headers: { "X-Filename": encodeURIComponent("leads.csv") },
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
      headers: { "X-Filename": encodeURIComponent("leads2.csv") },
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
});
