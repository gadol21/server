import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { PoolConnection } from "mysql2/promise";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createApp } from "../src/server/app.js";
import type { SmtpConfig } from "../src/server/config.js";
import {
  ApiError,
  type ActivityCreateData,
  type ActivityUpdateData,
  type CrmStore,
  type CustomerCreateData,
  type CustomerUpdateData,
  type PerformanceCreateData,
  type PerformanceListFilters,
  type PerformanceUpdateData,
  type RecurringSeriesCreateData,
  type RecurringSeriesUpdateFromDateData,
} from "../src/server/db.js";
import { DEFAULT_PRODUCTS, DEFAULT_SETTINGS, DEFAULT_STATUSES } from "../src/server/defaults.js";
import * as ingest from "../src/server/ingest.js";
import { createCrmMcpHandler, MCP_REGISTRARS, type McpRegistrar } from "../src/server/mcp/index.js";
import { runTool } from "../src/server/mcp/helpers.js";
import type { FollowupScheduler } from "../src/server/scheduler.js";
import { CrmService, type CrmStorePort } from "../src/server/service.js";
import { addDaysIso, isoWeekday, nowIso, shiftIsoDate } from "../src/server/time.js";
import {
  isManualActivityKind,
  MANUAL_RECEIPT_DOC_ID_BASE,
  type BusinessSettings,
  type Customer,
  type CustomerActivity,
  type CustomerTimelineResponse,
  type MessageChannel,
  type MessageLogEntry,
  type MessageMode,
  type NotificationItem,
  type PaymentSource,
  type PaymentStatus,
  type Performance,
  type ProductConfig,
  type RecurringLessonSeries,
  type RuntimeConfig,
  type StatusConfig,
  type SumitAiSuggestion,
  type SumitReceiptItem,
  type SumitReceiptRecord,
  type SumitReceiptStatus,
} from "../src/shared/types.js";

const SIMULATED_SMTP: SmtpConfig = {
  host: "",
  port: 587,
  security: "starttls",
  user: "",
  password: "",
  from_email: "",
  reply_to: "",
};

class InMemoryCrmStore implements CrmStorePort {
  readonly tz = "Asia/Jerusalem";
  private nextCustomerId = 1;
  private nextActivityId = 1;
  private nextMsgId = 1;
  private nextNotifId = 1;
  private nextPerformanceId = 1;

  settings: BusinessSettings = { ...DEFAULT_SETTINGS };
  statuses: Map<string, StatusConfig> = new Map(DEFAULT_STATUSES.map((s) => [s.key, { ...s }]));
  products: Map<string, ProductConfig> = new Map(
    DEFAULT_PRODUCTS.map((p) => [p.key, { ...p, videos: [...p.videos] }]),
  );
  customers: Map<number, Customer> = new Map();
  activities: CustomerActivity[] = [];
  messages: MessageLogEntry[] = [];
  notifications: NotificationItem[] = [];
  performances: Performance[] = [];

  async ping(): Promise<void> {}

  async withTransaction<T>(fn: (conn: PoolConnection) => Promise<T>): Promise<T> {
    return fn(undefined as unknown as PoolConnection);
  }

  async loadRuntimeConfig(): Promise<RuntimeConfig> {
    const sortedStatuses = Array.from(this.statuses.values()).sort(
      (a, b) => a.sort_order - b.sort_order || a.key.localeCompare(b.key),
    );
    const sortedProducts = Array.from(this.products.values()).sort(
      (a, b) => a.sort_order - b.sort_order || a.key.localeCompare(b.key),
    );
    return {
      settings: { ...this.settings },
      statuses: Object.fromEntries(sortedStatuses.map((s) => [s.key, { ...s }])),
      statusOrder: sortedStatuses.map((s) => s.key),
      products: Object.fromEntries(sortedProducts.map((p) => [p.key, { ...p, videos: [...p.videos] }])),
      productOrder: sortedProducts.map((p) => p.key),
    };
  }

  async updateSettings(settings: BusinessSettings): Promise<BusinessSettings> {
    this.settings = { ...settings };
    return { ...this.settings };
  }

  async upsertStatus(status: StatusConfig): Promise<StatusConfig> {
    this.statuses.set(status.key, { ...status });
    return { ...status };
  }

  async deleteStatus(statusKey: string): Promise<void> {
    if (this.statuses.size <= 1) {
      throw new ApiError("חייב להישאר לפחות סטטוס אחד במערכת", 400);
    }
    for (const customer of this.customers.values()) {
      if (customer.status === statusKey) {
        throw new ApiError("לא ניתן למחוק סטטוס שמשויך ללקוחות קיימים", 409);
      }
    }
    if (!this.statuses.delete(statusKey)) {
      throw new ApiError("הסטטוס לא נמצא", 404);
    }
  }

  async upsertProduct(product: ProductConfig): Promise<ProductConfig> {
    this.products.set(product.key, { ...product, videos: [...product.videos] });
    return { ...product, videos: [...product.videos] };
  }

  async deleteProduct(productKey: string): Promise<void> {
    if (productKey === ingest.GENERAL_PRODUCT) {
      throw new ApiError('לא ניתן למחוק את המוצר "כללי"', 400);
    }
    for (const customer of this.customers.values()) {
      if (customer.products.includes(productKey)) {
        throw new ApiError("לא ניתן למחוק מוצר שמשויך ללקוחות קיימים", 409);
      }
    }
    if (this.performances.some((p) => p.product_key === productKey)) {
      throw new ApiError("לא ניתן למחוק מוצר שמשויך להופעות קיימות", 409);
    }
    if (!this.products.delete(productKey)) {
      throw new ApiError("המוצר לא נמצא", 404);
    }
  }

  async listCustomers(): Promise<Customer[]> {
    return Array.from(this.customers.values())
      .sort((a, b) => b.id - a.id)
      .map((c) => ({ ...c, products: [...c.products] }));
  }

  async listUnreadNotifications(): Promise<NotificationItem[]> {
    return this.notifications
      .filter((n) => !n.read)
      .sort((a, b) => b.id - a.id)
      .map((n) => ({ ...n }));
  }

  async getCustomer(customerId: number): Promise<Customer> {
    const found = this.customers.get(customerId);
    if (!found) throw new ApiError("הלקוח לא נמצא", 404);
    return { ...found, products: [...found.products] };
  }

  async startTimer(customerId: number, followupDays: number): Promise<void> {
    const customer = this.customers.get(customerId);
    if (!customer) throw new ApiError("הלקוח לא נמצא", 404);
    customer.followup_due_at = addDaysIso(followupDays, new Date(), this.tz);
    customer.followup_sent_at = null;
  }

  private validateProducts(products: string[] | undefined, cfg: RuntimeConfig): string[] {
    const list = Array.from(new Set((products ?? []).map((p) => p.trim()).filter(Boolean)));
    for (const p of list) {
      if (!(p in cfg.products)) throw new ApiError("סוג מוצר לא חוקי");
    }
    return list;
  }

  private validateStatus(status: string | undefined, cfg: RuntimeConfig): string {
    const chosen = (status ?? "").trim() || ("new" in cfg.statuses ? "new" : (cfg.statusOrder[0] ?? ""));
    if (chosen && !(chosen in cfg.statuses)) {
      throw new ApiError("סטטוס לא חוקי");
    }
    return chosen;
  }

  async createCustomer(data: CustomerCreateData, cfg: RuntimeConfig): Promise<Customer> {
    const products = this.validateProducts(data.products, cfg);
    const status = this.validateStatus(data.status, cfg);
    const id = this.nextCustomerId++;
    const customer: Customer = {
      id,
      full_name: data.full_name,
      role: data.role ?? "",
      id_number: data.id_number ?? "",
      phone: data.phone ?? "",
      email: data.email ?? "",
      address: data.address ?? "",
      city: data.city ?? "",
      region: data.region ?? "",
      organization: data.organization ?? "",
      status,
      products,
      next_contact_date: data.next_contact_date || null,
      notes: data.notes ?? "",
      followup_due_at: null,
      followup_sent_at: null,
      created_at: nowIso(this.tz),
      tags: data.tags ?? "",
      source: "",
      trusted_student: Boolean(data.trusted_student),
    };
    this.customers.set(id, customer);
    return { ...customer, products: [...customer.products] };
  }

  async updateCustomer(customerId: number, data: CustomerUpdateData, cfg: RuntimeConfig): Promise<Customer> {
    const customer = this.customers.get(customerId);
    if (!customer) throw new ApiError("הלקוח לא נמצא", 404);
    const prevStatus = customer.status;
    const prevNextContact = customer.next_contact_date;

    if (data.products !== undefined) {
      customer.products = this.validateProducts(data.products, cfg);
    }
    if (data.status !== undefined) {
      customer.status = this.validateStatus(data.status, cfg);
    }
    if (data.full_name !== undefined) customer.full_name = data.full_name;
    if (data.role !== undefined) customer.role = data.role;
    if (data.id_number !== undefined) customer.id_number = data.id_number;
    if (data.phone !== undefined) customer.phone = data.phone;
    if (data.email !== undefined) customer.email = data.email;
    if (data.address !== undefined) customer.address = data.address;
    if (data.city !== undefined) customer.city = data.city;
    if (data.region !== undefined) customer.region = data.region;
    if (data.organization !== undefined) customer.organization = data.organization;
    if (data.notes !== undefined) customer.notes = data.notes;
    if (data.tags !== undefined) customer.tags = data.tags;
    if (data.trusted_student !== undefined) customer.trusted_student = data.trusted_student;
    if ("next_contact_date" in data && data.next_contact_date !== undefined) {
      customer.next_contact_date = data.next_contact_date === "" ? null : data.next_contact_date;
    }
    if ("followup_due_at" in data && data.followup_due_at !== undefined) {
      customer.followup_due_at = data.followup_due_at === "" ? null : data.followup_due_at;
    }

    if (customer.status !== prevStatus) {
      const fromLabel = cfg.statuses[prevStatus]?.label ?? prevStatus;
      const toLabel = cfg.statuses[customer.status]?.label ?? customer.status;
      this.activities.push({
        id: this.nextActivityId++,
        customer_id: customerId,
        kind: "status_change",
        content: `סטטוס שונה מ-"${fromLabel}" ל-"${toLabel}"`,
        amount_ils: null,
        metadata: { from: prevStatus, to: customer.status, from_label: fromLabel, to_label: toLabel },
        created_at: nowIso(this.tz),
        updated_at: null,
      });
    }
    if (customer.next_contact_date !== prevNextContact) {
      this.activities.push({
        id: this.nextActivityId++,
        customer_id: customerId,
        kind: "next_contact_change",
        content: customer.next_contact_date
          ? `תאריך קשר הבא עודכן ל-${customer.next_contact_date}`
          : "תאריך קשר הבא נוקה",
        amount_ils: null,
        metadata: { from: prevNextContact, to: customer.next_contact_date },
        created_at: nowIso(this.tz),
        updated_at: null,
      });
    }

    return { ...customer, products: [...customer.products] };
  }

  async deleteCustomer(customerId: number): Promise<void> {
    if (!this.customers.has(customerId)) throw new ApiError("הלקוח לא נמצא", 404);
    this.customers.delete(customerId);
    this.messages = this.messages.filter((m) => m.customer_id !== customerId);
    this.activities = this.activities.filter((a) => a.customer_id !== customerId);
    this.performances = this.performances.filter((p) => p.customer_id !== customerId);
  }

  async listActivities(customerId: number): Promise<CustomerActivity[]> {
    return this.activities
      .filter((a) => a.customer_id === customerId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id)
      .map((a) => ({ ...a, metadata: { ...a.metadata } }));
  }

  async createActivity(
    customerId: number,
    data: ActivityCreateData,
  ): Promise<{ activity: CustomerActivity; customer: Customer }> {
    const customer = this.customers.get(customerId);
    if (!customer) throw new ApiError("הלקוח לא נמצא", 404);
    const kind = data.kind ?? "note";
    const activity: CustomerActivity = {
      id: this.nextActivityId++,
      customer_id: customerId,
      kind,
      content: data.content,
      amount_ils: kind === "quote" && data.amount_ils !== undefined ? data.amount_ils : null,
      metadata: {},
      created_at: nowIso(this.tz),
      updated_at: null,
    };
    this.activities.push(activity);

    if (data.next_contact_date !== undefined) {
      const nextDate = data.next_contact_date === "" ? null : data.next_contact_date;
      if (nextDate !== customer.next_contact_date) {
        const prev = customer.next_contact_date;
        customer.next_contact_date = nextDate;
        this.activities.push({
          id: this.nextActivityId++,
          customer_id: customerId,
          kind: "next_contact_change",
          content: nextDate ? `תאריך קשר הבא עודכן ל-${nextDate}` : "תאריך קשר הבא נוקה",
          amount_ils: null,
          metadata: { from: prev, to: nextDate },
          created_at: nowIso(this.tz),
          updated_at: null,
        });
      }
    }

    return {
      activity: { ...activity, metadata: { ...activity.metadata } },
      customer: { ...customer, products: [...customer.products] },
    };
  }

  async updateActivity(
    customerId: number,
    activityId: number,
    data: ActivityUpdateData,
  ): Promise<CustomerActivity> {
    const existing = this.activities.find((a) => a.id === activityId && a.customer_id === customerId);
    if (!existing) throw new ApiError("הפעילות לא נמצא", 404);
    if (!isManualActivityKind(existing.kind)) {
      throw new ApiError("לא ניתן לערוך רישום מערכת אוטומטי", 400);
    }
    const nextKind = data.kind ?? existing.kind;
    existing.kind = nextKind;
    if (data.content !== undefined) existing.content = data.content;
    existing.amount_ils =
      nextKind !== "quote"
        ? null
        : data.amount_ils !== undefined
          ? data.amount_ils
          : existing.amount_ils;
    existing.updated_at = nowIso(this.tz);
    return { ...existing, metadata: { ...existing.metadata } };
  }

  async deleteActivity(customerId: number, activityId: number): Promise<void> {
    const idx = this.activities.findIndex((a) => a.id === activityId && a.customer_id === customerId);
    if (idx === -1) throw new ApiError("הפעילות לא נמצאה", 404);
    if (!isManualActivityKind(this.activities[idx]!.kind)) {
      throw new ApiError("לא ניתן למחוק רישום מערכת אוטומטי", 400);
    }
    this.activities.splice(idx, 1);
  }

  async logMessage(
    customerId: number,
    channel: MessageChannel,
    subject: string,
    body: string,
    mode: MessageMode,
    error = "",
  ): Promise<void> {
    this.messages.push({
      id: this.nextMsgId++,
      customer_id: customerId,
      channel,
      subject,
      body,
      mode,
      error,
      sent_at: nowIso(this.tz),
    });
  }

  async getMessageLog(customerId: number): Promise<MessageLogEntry[]> {
    return this.messages
      .filter((m) => m.customer_id === customerId)
      .sort((a, b) => b.id - a.id)
      .map((m) => ({ ...m }));
  }

  addNotification(customerId: number | null, kind: NotificationItem["kind"], text: string): NotificationItem {
    const item: NotificationItem = {
      id: this.nextNotifId++,
      customer_id: customerId,
      kind,
      text,
      created_at: nowIso(this.tz),
      read: false,
    };
    this.notifications.push(item);
    return item;
  }

  async markNotificationRead(id?: number): Promise<void> {
    for (const n of this.notifications) {
      if (id === undefined || n.id === id) {
        n.read = true;
      }
    }
  }

  private withCustomerInfo(p: Performance): Performance {
    const c = this.customers.get(p.customer_id);
    const partialPayments = this.receiptPayments.get(p.id);
    return {
      ...p,
      customer_name: c?.full_name ?? p.customer_name,
      customer_phone: c?.phone ?? p.customer_phone,
      customer_organization: c?.organization ?? p.customer_organization,
      ...(partialPayments && partialPayments.length > 0
        ? { partial_payments: partialPayments.map((e) => ({ ...e })) }
        : {}),
    };
  }

  async listPerformances(filters?: PerformanceListFilters): Promise<Performance[]> {
    return this.performances
      .filter((p) => {
        if (filters?.from && p.event_date < filters.from) return false;
        if (filters?.to && p.event_date > filters.to) return false;
        if (filters?.customerId !== undefined && p.customer_id !== filters.customerId) return false;
        if (filters?.status && p.status !== filters.status) return false;
        if (filters?.paymentStatus && (p.payment_status ?? "unpaid") !== filters.paymentStatus) return false;
        if (
          filters?.openForPayment &&
          (p.payment_status ?? "unpaid") !== "unpaid" &&
          p.payment_status !== "partially_paid"
        ) {
          return false;
        }
        return true;
      })
      .sort(
        (a, b) =>
          a.event_date.localeCompare(b.event_date) ||
          (a.event_time ?? "99:99").localeCompare(b.event_time ?? "99:99") ||
          a.id - b.id,
      )
      .map((p) => this.withCustomerInfo(p));
  }

  async getPerformance(performanceId: number, _conn?: PoolConnection): Promise<Performance> {
    const found = this.performances.find((p) => p.id === performanceId);
    if (!found) throw new ApiError("ההופעה לא נמצאה", 404);
    return this.withCustomerInfo(found);
  }

  async getPerformanceForUpdate(performanceId: number, _conn: PoolConnection): Promise<Performance> {
    return this.getPerformance(performanceId);
  }

  async autoCompletePastPerformances(): Promise<number> {
    return 0;
  }

  async createPerformance(
    data: PerformanceCreateData,
    cfg: RuntimeConfig,
  ): Promise<{ performance: Performance; customer: Customer; settledReceipt: SumitReceiptRecord | null }> {
    const customer = this.customers.get(data.customer_id);
    if (!customer) throw new ApiError("הלקוח לא נמצא", 404);
    if (data.product_key && !(data.product_key in cfg.products)) {
      throw new ApiError("סוג מוצר לא חוקי");
    }
    const eventKind =
      data.event_kind ?? (data.product_key && cfg.products[data.product_key]?.kind === "lesson" ? "lesson" : "performance");
    const defaultBefore = eventKind === "lesson" ? !customer.trusted_student : false;
    const defaultAfter = eventKind === "lesson";
    const beforeEnabled =
      data.payment_reminder_before_enabled ??
      (data.payment_reminders_enabled !== undefined ? data.payment_reminders_enabled : defaultBefore);
    const afterEnabled =
      data.payment_reminder_after_enabled ??
      (data.payment_reminders_enabled !== undefined ? data.payment_reminders_enabled : defaultAfter);

    let paymentStatus = data.payment_status ?? "unpaid";
    let paymentSource = data.payment_source ?? "none";
    let paidAt = data.paid_at ?? null;
    let sumitDocId: number | null = null;
    let sumitDocNumber: number | null = null;
    let lockedReceipt: SumitReceiptRecord | null = null;

    if (typeof data.settle_sumit_doc_id === "number") {
      const rec = this.sumitReceipts.get(data.settle_sumit_doc_id);
      if (!rec) throw new ApiError("הקבלה לא נמצאה", 404);
      if (rec.status !== "pending_review") throw new ApiError("הקבלה כבר טופלה בעבר – לא ניתן לשייך שוב", 409);
      if (rec.is_credit || rec.total_agorot <= 0) throw new ApiError("לא ניתן לשייך זיכוי מ-Sumit לשיעור", 400);
      lockedReceipt = rec;
      paymentStatus = "paid";
      paymentSource = "sumit";
      paidAt = rec.doc_date;
      sumitDocId = rec.doc_id;
      sumitDocNumber = rec.doc_number;
    }

    const perf: Performance = {
      id: this.nextPerformanceId++,
      customer_id: customer.id,
      customer_name: customer.full_name,
      customer_phone: customer.phone,
      customer_organization: customer.organization,
      event_kind: eventKind,
      event_date: data.event_date,
      event_time: data.event_time ?? null,
      duration_minutes: data.duration_minutes ?? 60,
      product_key: data.product_key ?? null,
      location: data.location ?? "",
      price_ils: data.price_ils ?? null,
      status: data.status ?? "scheduled",
      notes: data.notes ?? "",
      google_event_id: null,
      google_synced_at: null,
      reminder_sent_at: null,
      thank_you_sent_at: null,
      skip_automations: data.skip_automations ?? false,
      payment_status: paymentStatus,
      payment_source: paymentSource,
      paid_at: paidAt,
      sumit_doc_id: sumitDocId,
      sumit_doc_number: sumitDocNumber,
      payment_reminders_enabled: beforeEnabled || afterEnabled,
      payment_reminder_before_enabled: beforeEnabled,
      payment_reminder_after_enabled: afterEnabled,
      created_at: nowIso(this.tz),
      updated_at: null,
    };
    this.performances.push(perf);

    let settledReceipt: SumitReceiptRecord | null = null;
    if (lockedReceipt) {
      const mode = data.settle_sumit_mode ?? "approved";
      settledReceipt = await this.updateSumitReceiptResolution(lockedReceipt.doc_id, {
        status: mode,
        matched_customer_id: customer.id,
        matched_performance_ids: [perf.id],
        resolution_note:
          mode === "auto_matched"
            ? "הותאם אוטומטית בעת קביעת שיעור"
            : "שויך ושולם בעת קביעת שיעור",
        sheet_synced_at: null,
      });
    }

    if (data.activate_customer) {
      customer.followup_due_at = null;
      if ("active" in cfg.statuses && customer.status !== "active") {
        const prev = customer.status;
        customer.status = "active";
        const fromLabel = cfg.statuses[prev]?.label ?? prev;
        const toLabel = cfg.statuses.active?.label ?? "active";
        this.activities.push({
          id: this.nextActivityId++,
          customer_id: customer.id,
          kind: "status_change",
          content: `סטטוס שונה מ-"${fromLabel}" ל-"${toLabel}"`,
          amount_ils: null,
          metadata: { from: prev, to: "active", from_label: fromLabel, to_label: toLabel },
          created_at: nowIso(this.tz),
          updated_at: null,
        });
      }
    }

    return {
      performance: this.withCustomerInfo(perf),
      customer: { ...customer, products: [...customer.products] },
      settledReceipt,
    };
  }

  async updatePerformance(
    performanceId: number,
    data: PerformanceUpdateData,
    cfg: RuntimeConfig,
  ): Promise<Performance> {
    const existing = this.performances.find((p) => p.id === performanceId);
    if (!existing) throw new ApiError("ההופעה לא נמצאה", 404);
    if (data.customer_id !== undefined) {
      const targetCustomer = this.customers.get(data.customer_id);
      if (!targetCustomer) throw new ApiError("הלקוח לא נמצא", 404);
      existing.customer_id = targetCustomer.id;
      existing.customer_name = targetCustomer.full_name;
      existing.customer_phone = targetCustomer.phone;
      existing.customer_organization = targetCustomer.organization;
    }
    if (data.product_key !== undefined && data.product_key !== null && !(data.product_key in cfg.products)) {
      throw new ApiError("סוג מוצר לא חוקי");
    }
    if (data.event_date !== undefined) existing.event_date = data.event_date;
    if ("event_time" in data && data.event_time !== undefined) existing.event_time = data.event_time;
    if (data.duration_minutes !== undefined) existing.duration_minutes = data.duration_minutes;
    if ("product_key" in data && data.product_key !== undefined) existing.product_key = data.product_key;
    if (data.location !== undefined) existing.location = data.location;
    if ("price_ils" in data && data.price_ils !== undefined) existing.price_ils = data.price_ils;
    if (data.status !== undefined) existing.status = data.status;
    if (data.notes !== undefined) existing.notes = data.notes;
    if (data.skip_automations !== undefined) existing.skip_automations = data.skip_automations;
    if (
      data.payment_reminders_enabled !== undefined ||
      data.payment_reminder_before_enabled !== undefined ||
      data.payment_reminder_after_enabled !== undefined
    ) {
      const curBefore = existing.payment_reminder_before_enabled ?? Boolean(existing.payment_reminders_enabled);
      const curAfter = existing.payment_reminder_after_enabled ?? Boolean(existing.payment_reminders_enabled);
      const nextBefore =
        data.payment_reminder_before_enabled ??
        (data.payment_reminders_enabled !== undefined ? data.payment_reminders_enabled : curBefore);
      const nextAfter =
        data.payment_reminder_after_enabled ??
        (data.payment_reminders_enabled !== undefined ? data.payment_reminders_enabled : curAfter);
      existing.payment_reminder_before_enabled = nextBefore;
      existing.payment_reminder_after_enabled = nextAfter;
      existing.payment_reminders_enabled = nextBefore || nextAfter;
    }
    existing.updated_at = nowIso(this.tz);
    return this.withCustomerInfo(existing);
  }

  async deletePerformance(performanceId: number): Promise<Performance> {
    const idx = this.performances.findIndex((p) => p.id === performanceId);
    if (idx === -1) throw new ApiError("ההופעה לא נמצאה", 404);
    const [removed] = this.performances.splice(idx, 1);
    return this.withCustomerInfo(removed!);
  }

  series: RecurringLessonSeries[] = [];
  sumitReceipts: Map<number, SumitReceiptRecord> = new Map();
  private nextSeriesId = 1;

  async adjustCustomerPrepaidCredits(
    customerId: number,
    delta: number,
  ): Promise<number> {
    const cust = this.customers.get(customerId);
    if (!cust) throw new ApiError("הלקוח לא נמצא", 404);
    cust.prepaid_lesson_credits = Math.max(0, (cust.prepaid_lesson_credits ?? 0) + delta);
    return cust.prepaid_lesson_credits;
  }

  async notify(
    customerId: number | null,
    kind: NotificationItem["kind"],
    text: string,
  ): Promise<void> {
    await this.notifyWithId(customerId, kind, text);
  }

  async notifyWithId(
    customerId: number | null,
    kind: NotificationItem["kind"],
    text: string,
  ): Promise<number> {
    const id = this.nextNotifId++;
    this.notifications.push({
      id,
      customer_id: customerId,
      kind,
      text,
      created_at: nowIso(this.tz),
      read: false,
    });
    return id;
  }

  async notifyOnceIfUnread(
    customerId: number | null,
    kind: NotificationItem["kind"],
    text: string,
  ): Promise<void> {
    const exists = this.notifications.some(
      (n) => !n.read && n.kind === kind && n.text === text,
    );
    if (!exists) {
      await this.notify(customerId, kind, text);
    }
  }

  async listRecurringSeries(customerId?: number): Promise<RecurringLessonSeries[]> {
    return this.series
      .filter((s) => (customerId === undefined ? true : s.customer_id === customerId))
      .map((s) => ({ ...s }));
  }

  async getRecurringSeries(seriesId: number): Promise<RecurringLessonSeries> {
    const found = this.series.find((s) => s.id === seriesId);
    if (!found) throw new ApiError("הסדרה לא נמצאה", 404);
    return { ...found };
  }

  async ensureSeriesHorizon(): Promise<Performance[]> {
    return [];
  }

  async createRecurringSeries(
    data: RecurringSeriesCreateData,
    cfg: RuntimeConfig,
  ): Promise<{ series: RecurringLessonSeries; performances: Performance[]; customer: Customer; settledReceipt: SumitReceiptRecord | null }> {
    const customer = this.customers.get(data.customer_id);
    if (!customer) throw new ApiError("הלקוח לא נמצא", 404);
    const weekday = data.weekday !== undefined ? data.weekday : isoWeekday(data.start_date);
    const beforeEnabled =
      data.payment_reminder_before_enabled ??
      (data.payment_reminders_enabled !== undefined ? data.payment_reminders_enabled : !customer.trusted_student);
    const afterEnabled =
      data.payment_reminder_after_enabled ??
      (data.payment_reminders_enabled !== undefined ? data.payment_reminders_enabled : true);
    const intervalWeeks = data.interval_weeks === 2 ? 2 : 1;
    const series: RecurringLessonSeries = {
      id: this.nextSeriesId++,
      customer_id: customer.id,
      customer_name: customer.full_name,
      product_key: data.product_key ?? null,
      weekday,
      interval_weeks: intervalWeeks,
      event_time: data.event_time ?? null,
      duration_minutes: data.duration_minutes ?? 45,
      location: data.location ?? "",
      price_ils: data.price_ils ?? null,
      start_date: data.start_date,
      end_date: data.end_date ?? null,
      notes: data.notes ?? "",
      payment_reminders_enabled: beforeEnabled || afterEnabled,
      payment_reminder_before_enabled: beforeEnabled,
      payment_reminder_after_enabled: afterEnabled,
      active: true,
      created_at: nowIso(this.tz),
      updated_at: null,
    };
    this.series.push(series);
    const created: Performance[] = [];
    let settledReceipt: SumitReceiptRecord | null = null;
    for (let i = 0; i < 4; i++) {
      const eventDate = shiftIsoDate(data.start_date, i * 7 * intervalWeeks);
      if (data.end_date && eventDate > data.end_date) break;
      const res = await this.createPerformance(
        {
          customer_id: customer.id,
          event_kind: "lesson",
          event_date: eventDate,
          event_time: series.event_time,
          duration_minutes: series.duration_minutes,
          product_key: series.product_key,
          location: series.location,
          price_ils: series.price_ils,
          notes: series.notes,
          payment_reminders_enabled: series.payment_reminders_enabled,
          payment_reminder_before_enabled: series.payment_reminder_before_enabled,
          payment_reminder_after_enabled: series.payment_reminder_after_enabled,
          ...(i === 0 && typeof data.settle_sumit_doc_id === "number"
            ? {
                settle_sumit_doc_id: data.settle_sumit_doc_id,
                settle_sumit_mode: data.settle_sumit_mode,
              }
            : {}),
        },
        cfg,
      );
      if (i === 0 && res.settledReceipt) {
        settledReceipt = res.settledReceipt;
      }
      const stored = this.performances.find((p) => p.id === res.performance.id)!;
      stored.series_id = series.id;
      stored.series_original_date = eventDate;
      created.push(this.withCustomerInfo(stored));
    }
    return {
      series: { ...series },
      performances: created,
      customer: { ...customer, products: [...customer.products] },
      settledReceipt,
    };
  }

  async updateRecurringSeriesFromDate(
    seriesId: number,
    fromDate: string,
    data: RecurringSeriesUpdateFromDateData,
  ): Promise<{
    series: RecurringLessonSeries;
    updatedPerformances: Performance[];
    previousSnapshots: Map<number, Performance>;
    removedPerformances: Performance[];
  }> {
    const found = this.series.find((s) => s.id === seriesId);
    if (!found) throw new ApiError("הסדרה לא נמצאה", 404);
    if (data.interval_weeks !== undefined) found.interval_weeks = data.interval_weeks;
    if (data.event_time !== undefined) found.event_time = data.event_time;
    if (data.duration_minutes !== undefined) found.duration_minutes = data.duration_minutes;
    if (data.location !== undefined) found.location = data.location;
    if (data.price_ils !== undefined) found.price_ils = data.price_ils;
    if (data.end_date !== undefined) found.end_date = data.end_date;
    if (data.notes !== undefined) found.notes = data.notes;
    if (
      data.payment_reminders_enabled !== undefined ||
      data.payment_reminder_before_enabled !== undefined ||
      data.payment_reminder_after_enabled !== undefined
    ) {
      const curBefore = found.payment_reminder_before_enabled ?? found.payment_reminders_enabled;
      const curAfter = found.payment_reminder_after_enabled ?? found.payment_reminders_enabled;
      const nextBefore =
        data.payment_reminder_before_enabled ??
        (data.payment_reminders_enabled !== undefined ? data.payment_reminders_enabled : curBefore);
      const nextAfter =
        data.payment_reminder_after_enabled ??
        (data.payment_reminders_enabled !== undefined ? data.payment_reminders_enabled : curAfter);
      found.payment_reminder_before_enabled = nextBefore;
      found.payment_reminder_after_enabled = nextAfter;
      found.payment_reminders_enabled = nextBefore || nextAfter;
    }
    const previousSnapshots = new Map<number, Performance>();
    const updatedPerformances: Performance[] = [];
    for (const p of this.performances) {
      if (
        p.series_id === seriesId &&
        p.event_date >= fromDate &&
        p.status === "scheduled" &&
        (p.payment_status ?? "unpaid") === "unpaid" &&
        !p.series_exception
      ) {
        previousSnapshots.set(p.id, { ...p });
        p.event_time = found.event_time;
        p.duration_minutes = found.duration_minutes;
        p.location = found.location;
        p.price_ils = found.price_ils;
        p.notes = found.notes;
        updatedPerformances.push(this.withCustomerInfo(p));
      }
    }
    return {
      series: { ...found },
      updatedPerformances,
      previousSnapshots,
      removedPerformances: [],
    };
  }

  async cancelRecurringSeriesFromDate(
    seriesId: number,
    fromDate: string,
  ): Promise<{
    series: RecurringLessonSeries;
    canceledPerformances: Performance[];
    refundedCredits: number;
  }> {
    const found = this.series.find((s) => s.id === seriesId);
    if (!found) throw new ApiError("הסדרה לא נמצאה", 404);
    found.active = false;
    found.end_date = shiftIsoDate(fromDate, -1);
    const canceledPerformances: Performance[] = [];
    for (const p of this.performances) {
      if (
        p.series_id === seriesId &&
        p.event_date >= fromDate &&
        p.status === "scheduled" &&
        (p.payment_status ?? "unpaid") === "unpaid"
      ) {
        canceledPerformances.push(this.withCustomerInfo(p));
      }
    }
    if (canceledPerformances.length > 0) {
      const deletedIds = new Set(canceledPerformances.map((p) => p.id));
      this.performances = this.performances.filter((p) => !deletedIds.has(p.id));
    }
    return { series: { ...found }, canceledPerformances, refundedCredits: 0 };
  }

  receiptPayments: Map<number, import("../src/shared/types.js").PerformancePaymentEntry[]> = new Map();

  async markPerformancePayment(
    performanceId: number,
    data: {
      payment_status: PaymentStatus;
      payment_source: PaymentSource;
      paid_at: string | null;
      paid_amount_ils?: number;
      sumit_doc_id?: number | null;
      sumit_doc_number?: number | null;
      sheet_consolidated_by_doc_id?: number | null;
      clear_payment_links?: boolean;
    },
  ): Promise<Performance> {
    const p = this.performances.find((x) => x.id === performanceId);
    if (!p) throw new ApiError("ההופעה לא נמצאה", 404);
    p.payment_status = data.payment_status;
    p.payment_source = data.payment_source;
    p.paid_at = data.paid_at;
    if (data.paid_amount_ils !== undefined) {
      p.paid_amount_ils = data.paid_amount_ils;
    } else if (data.payment_status === "unpaid") {
      p.paid_amount_ils = 0;
    }
    if (data.clear_payment_links || (data.payment_status !== "paid" && data.payment_status !== "partially_paid")) {
      p.sumit_doc_id = null;
      p.sumit_doc_number = null;
      p.sheet_consolidated_by_doc_id = null;
    } else {
      if (data.sumit_doc_id !== undefined) p.sumit_doc_id = data.sumit_doc_id;
      if (data.sumit_doc_number !== undefined) p.sumit_doc_number = data.sumit_doc_number;
      if (data.sheet_consolidated_by_doc_id !== undefined) {
        p.sheet_consolidated_by_doc_id = data.sheet_consolidated_by_doc_id;
      }
    }
    return this.withCustomerInfo(p);
  }

  async markInstallmentPayment(
    performanceId: number,
    installmentId: number,
    data: {
      payment_status: PaymentStatus;
      payment_source: PaymentSource;
      paid_at: string | null;
      sumit_doc_id?: number | null;
      sumit_doc_number?: number | null;
      clear_payment_links?: boolean;
    },
  ): Promise<Performance> {
    const p = this.performances.find((x) => x.id === performanceId);
    if (!p) throw new ApiError("ההופעה לא נמצאה", 404);
    const inst = (p.payment_installments ?? []).find((i) => i.id === installmentId);
    if (!inst) throw new ApiError("התשלום המפוצל לא נמצא", 404);
    inst.payment_status = data.payment_status;
    inst.payment_source = data.payment_source;
    inst.paid_at = data.paid_at;
    if (data.clear_payment_links || data.payment_status !== "paid") {
      inst.sumit_doc_id = null;
      inst.sumit_doc_number = null;
    } else {
      if (data.sumit_doc_id !== undefined) inst.sumit_doc_id = data.sumit_doc_id;
      if (data.sumit_doc_number !== undefined) inst.sumit_doc_number = data.sumit_doc_number;
    }
    return this.withCustomerInfo(p);
  }

  async clearInstallmentsForSumitDoc(
    performanceId: number,
    docId: number,
  ): Promise<{ clearedCount: number; performance: Performance }> {
    const p = this.performances.find((x) => x.id === performanceId);
    if (!p) throw new ApiError("ההופעה לא נמצאה", 404);
    let clearedCount = 0;
    for (const inst of p.payment_installments ?? []) {
      if (inst.sumit_doc_id === docId) {
        inst.payment_status = "unpaid";
        inst.payment_source = "none";
        inst.paid_at = null;
        inst.sumit_doc_id = null;
        inst.sumit_doc_number = null;
        clearedCount += 1;
      }
    }
    return { clearedCount, performance: this.withCustomerInfo(p) };
  }

  async markPerformancePaymentRequest(
    performanceId: number,
    data: {
      payment_request_doc_id: number | null;
      payment_request_doc_number: number | null;
      payment_request_issued_at: string | null;
    },
  ): Promise<Performance> {
    const p = this.performances.find((x) => x.id === performanceId);
    if (!p) throw new ApiError("ההופעה לא נמצאה", 404);
    p.payment_request_doc_id = data.payment_request_doc_id;
    p.payment_request_doc_number = data.payment_request_doc_number;
    p.payment_request_issued_at = data.payment_request_issued_at;
    return this.withCustomerInfo(p);
  }

  async recordPerformanceReceiptPayment(data: {
    performance_id: number;
    doc_id: number;
    doc_number: number | null;
    amount_ils: number;
    paid_at: string | null;
    payment_source: PaymentSource;
  }): Promise<void> {
    const list = this.receiptPayments.get(data.performance_id) ?? [];
    const idx = list.findIndex((e) => e.doc_id === data.doc_id);
    const entry = {
      doc_id: data.doc_id,
      doc_number: data.doc_number,
      amount_ils: data.amount_ils,
      paid_at: data.paid_at ?? "",
      payment_source: data.payment_source,
    };
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);
    this.receiptPayments.set(data.performance_id, list);
  }

  async deletePerformanceReceiptPayment(performanceId: number, docId: number): Promise<void> {
    const list = this.receiptPayments.get(performanceId);
    if (!list) return;
    const next = list.filter((e) => e.doc_id !== docId);
    if (next.length > 0) this.receiptPayments.set(performanceId, next);
    else this.receiptPayments.delete(performanceId);
  }

  async deleteAllPerformanceReceiptPayments(performanceId: number): Promise<void> {
    this.receiptPayments.delete(performanceId);
  }

  async listPerformanceReceiptPayments(
    performanceId: number,
  ): Promise<import("../src/shared/types.js").PerformancePaymentEntry[]> {
    return (this.receiptPayments.get(performanceId) ?? []).map((e) => ({ ...e }));
  }
  async markPerformancePaymentLinkSent(performanceId: number): Promise<Performance> {
    const p = this.performances.find((x) => x.id === performanceId);
    if (!p) throw new ApiError("ההופעה לא נמצאה", 404);
    p.payment_link_sent_at = nowIso(this.tz);
    return this.withCustomerInfo(p);
  }

  async markPerformanceReminderSent(
    performanceId: number,
    phase: "before" | "after",
  ): Promise<Performance> {
    const p = this.performances.find((x) => x.id === performanceId);
    if (!p) throw new ApiError("ההופעה לא נמצאה", 404);
    if (phase === "before") p.payment_reminder_before_sent_at = nowIso(this.tz);
    else p.payment_reminder_after_sent_at = nowIso(this.tz);
    return this.withCustomerInfo(p);
  }

  async dismissPerformanceReminder(performanceId: number): Promise<Performance> {
    const p = this.performances.find((x) => x.id === performanceId);
    if (!p) throw new ApiError("ההופעה לא נמצאה", 404);
    p.payment_reminder_dismissed_at = nowIso(this.tz);
    return this.withCustomerInfo(p);
  }

  async snoozePerformanceReminder(
    performanceId: number,
    untilIso: string | null,
  ): Promise<Performance> {
    const p = this.performances.find((x) => x.id === performanceId);
    if (!p) throw new ApiError("ההופעה לא נמצאה", 404);
    p.payment_reminder_snoozed_until = untilIso;
    return this.withCustomerInfo(p);
  }

  async updatePerformanceSheetSync(
    performanceId: number,
    sync: {
      sheet_synced_at: string | null;
      sheet_row_tab?: string | null;
      sheet_row_customer: string | null;
      sheet_row_date: string | null;
      sheet_row_title: string | null;
      sheet_consolidated_by_doc_id?: number | null;
    },
  ): Promise<void> {
    const p = this.performances.find((x) => x.id === performanceId);
    if (!p) return;
    p.sheet_synced_at = sync.sheet_synced_at;
    p.sheet_row_tab = sync.sheet_row_tab ?? null;
    p.sheet_row_customer = sync.sheet_row_customer;
    p.sheet_row_date = sync.sheet_row_date;
    p.sheet_row_title = sync.sheet_row_title;
    if (sync.sheet_consolidated_by_doc_id !== undefined) {
      p.sheet_consolidated_by_doc_id = sync.sheet_consolidated_by_doc_id;
    }
  }

  async updateInstallmentSheetSync(
    installmentId: number,
    sync: {
      sheet_synced_at: string | null;
      sheet_row_tab?: string | null;
      sheet_row_customer: string | null;
      sheet_row_date: string | null;
      sheet_row_title: string | null;
    },
  ): Promise<void> {
    for (const p of this.performances) {
      const inst = p.payment_installments?.find((i) => i.id === installmentId);
      if (inst) {
        inst.sheet_synced_at = sync.sheet_synced_at;
        inst.sheet_row_tab = sync.sheet_row_tab ?? null;
        inst.sheet_row_customer = sync.sheet_row_customer;
        inst.sheet_row_date = sync.sheet_row_date;
        inst.sheet_row_title = sync.sheet_row_title;
      }
    }
  }

  async listEventsDueForSheetSync(rollingWindowEndIso: string): Promise<Performance[]> {
    return this.performances
      .filter(
        (p) =>
          p.status !== "canceled" &&
          (p.payment_status ?? "unpaid") === "unpaid" &&
          !p.sheet_synced_at &&
          !p.sheet_consolidated_by_doc_id &&
          (!p.series_id || p.event_date <= rollingWindowEndIso),
      )
      .map((p) => this.withCustomerInfo(p));
  }

  async updatePerformanceGoogleSync(
    performanceId: number,
    sync: { google_event_id: string | null; google_synced_at: string | null },
  ): Promise<void> {
    const p = this.performances.find((x) => x.id === performanceId);
    if (!p) return;
    p.google_event_id = sync.google_event_id;
    p.google_synced_at = sync.google_synced_at;
  }

  async markCustomerPerformancesCalendarStale(customerId: number): Promise<number> {
    let count = 0;
    for (const p of this.performances) {
      if (p.customer_id === customerId && p.status !== "canceled" && p.google_event_id) {
        p.google_synced_at = null;
        count += 1;
      }
    }
    return count;
  }

  async markProductPerformancesCalendarStale(productKey: string): Promise<number> {
    let count = 0;
    for (const p of this.performances) {
      if (p.product_key === productKey && p.status !== "canceled" && p.google_event_id) {
        p.google_synced_at = null;
        count += 1;
      }
    }
    return count;
  }

  async listEventsDueForGoogleCalendarSync(): Promise<Performance[]> {
    return this.performances
      .filter(
        (p) =>
          (p.status !== "canceled" &&
            (!p.google_event_id ||
              !p.google_synced_at ||
              (p.updated_at !== null && p.updated_at > p.google_synced_at))) ||
          (p.status === "canceled" && Boolean(p.google_event_id)),
      )
      .sort((a, b) => a.event_date.localeCompare(b.event_date) || a.id - b.id)
      .map((p) => this.withCustomerInfo(p));
  }

  private calendarSyncTokens = new Map<string, string | null>();

  async findPerformanceByGoogleEventId(googleEventId: string): Promise<Performance | null> {
    const found = this.performances.find((p) => p.google_event_id === googleEventId);
    return found ? this.withCustomerInfo(found) : null;
  }

  async resetPerformanceBeforePaymentReminder(performanceId: number): Promise<void> {
    const p = this.performances.find((x) => x.id === performanceId);
    if (!p) return;
    p.payment_reminder_before_sent_at = null;
    p.payment_reminder_dismissed_at = null;
  }

  private readonly calendarWatchChannels = new Map<
    string,
    { channelId: string; resourceId: string; token: string; webhookUrl: string; expirationMs: number } | null
  >();

  async getGoogleCalendarSyncToken(calendarId: string): Promise<string | null> {
    return this.calendarSyncTokens.get(calendarId) ?? null;
  }

  async saveGoogleCalendarSyncToken(calendarId: string, syncToken: string | null): Promise<void> {
    this.calendarSyncTokens.set(calendarId, syncToken);
  }

  async getGoogleCalendarWatchChannel(calendarId: string) {
    return this.calendarWatchChannels.get(calendarId) ?? null;
  }

  async saveGoogleCalendarWatchChannel(
    calendarId: string,
    channel: { channelId: string; resourceId: string; token: string; webhookUrl: string; expirationMs: number } | null,
  ): Promise<void> {
    this.calendarWatchChannels.set(calendarId, channel);
  }

  async getCalendarLessonImport() {
    return null;
  }

  async getCalendarLessonImportByGoogleEventId() {
    return null;
  }

  async listCalendarLessonImports() {
    return [];
  }

  async listPendingCalendarLessonImports() {
    return [];
  }

  async upsertCalendarLessonImport(): Promise<never> {
    throw new Error("not implemented");
  }

  async updateCalendarLessonImportResolution(): Promise<never> {
    throw new Error("not implemented");
  }

  async getSumitReceipt(docId: number): Promise<SumitReceiptRecord | null> {
    const found = this.sumitReceipts.get(docId);
    return found ? { ...found, items: [...found.items] } : null;
  }

  async getSumitReceiptForUpdate(
    docId: number,
    _conn: PoolConnection,
  ): Promise<SumitReceiptRecord | null> {
    return this.getSumitReceipt(docId);
  }

  async listSumitReceipts(status?: SumitReceiptStatus): Promise<SumitReceiptRecord[]> {
    return Array.from(this.sumitReceipts.values())
      .filter((r) => (status ? r.status === status : true))
      .map((r) => ({ ...r, items: [...r.items] }));
  }

  async listPendingSumitReceipts(): Promise<SumitReceiptRecord[]> {
    return Array.from(this.sumitReceipts.values())
      .filter((r) => r.status === "pending_review" || r.status === "refund_notice")
      .map((r) => ({ ...r, items: [...r.items] }));
  }

  async getMaxSumitDocId(): Promise<number> {
    let max = 0;
    for (const [id, rec] of this.sumitReceipts.entries()) {
      if ((rec.source ?? "sumit") === "sumit" && id < MANUAL_RECEIPT_DOC_ID_BASE && id > max) {
        max = id;
      }
    }
    return max;
  }

  async setCustomerSumitId(customerId: number, sumitCustomerId: number | null): Promise<void> {
    const existing = this.customers.get(customerId);
    if (existing) {
      this.customers.set(customerId, { ...existing, sumit_customer_id: sumitCustomerId });
    }
  }

  async insertSumitReceipt(data: {
    doc_id: number;
    doc_number: number | null;
    doc_date: string;
    payment_date?: string | null;
    customer_name: string;
    customer_phone: string | null;
    customer_email: string | null;
    description: string;
    total_agorot: number;
    doc_type: number;
    is_credit: boolean;
    items: SumitReceiptItem[];
    source?: SumitReceiptRecord["source"];
    payment_method?: SumitReceiptRecord["payment_method"];
    status: SumitReceiptStatus;
    matched_customer_id: number | null;
    matched_performance_ids: number[];
    ai_suggestion: SumitAiSuggestion | null;
    resolution_note: string;
    resolution_action?: SumitReceiptRecord["resolution_action"];
    bundle_lesson_count?: number | null;
    sheet_synced_at: string | null;
    sheet_row_tab?: string | null;
    sheet_row_customer?: string | null;
    sheet_row_date?: string | null;
    sheet_row_title?: string | null;
    document_download_url?: string | null;
    document_payment_url?: string | null;
    resolved_at: string | null;
  }): Promise<SumitReceiptRecord> {
    const rec: SumitReceiptRecord = {
      ...data,
      payment_date: data.payment_date ?? null,
      source: data.source ?? (data.doc_id >= MANUAL_RECEIPT_DOC_ID_BASE ? "manual" : "sumit"),
      payment_method: data.payment_method ?? null,
      created_at: nowIso(this.tz),
    };
    this.sumitReceipts.set(rec.doc_id, rec);
    return { ...rec };
  }

  async insertManualReceipt(
    data: Omit<Parameters<InMemoryCrmStore["insertSumitReceipt"]>[0], "doc_id" | "source">,
  ): Promise<SumitReceiptRecord> {
    let maxManual = MANUAL_RECEIPT_DOC_ID_BASE;
    for (const id of this.sumitReceipts.keys()) {
      if (id >= MANUAL_RECEIPT_DOC_ID_BASE && id > maxManual) maxManual = id;
    }
    return this.insertSumitReceipt({
      ...data,
      doc_id: maxManual + 1,
      source: "manual",
    });
  }

  async deleteManualReceipt(docId: number): Promise<boolean> {
    const existing = this.sumitReceipts.get(docId);
    if (!existing || (existing.source ?? "sumit") !== "manual") return false;
    return this.sumitReceipts.delete(docId);
  }

  async listPerformancesBySumitDocId(docId: number): Promise<Performance[]> {
    return this.performances
      .filter(
        (p) =>
          p.sumit_doc_id === docId ||
          Boolean(this.receiptPayments.get(p.id)?.some((e) => e.doc_id === docId)),
      )
      .map((p) => this.withCustomerInfo(p));
  }

  async listPerformancesByPaymentRequestDocId(docId: number): Promise<Performance[]> {
    return this.performances
      .filter((p) => p.payment_request_doc_id === docId)
      .map((p) => this.withCustomerInfo(p));
  }

  async updateSumitReceiptResolution(
    docId: number,
    data: {
      status: SumitReceiptStatus;
      matched_customer_id?: number | null;
      matched_performance_ids?: number[];
      resolution_note?: string;
      resolution_action?: SumitReceiptRecord["resolution_action"];
      bundle_lesson_count?: number | null;
      sheet_synced_at?: string | null;
      sheet_row_tab?: string | null;
      sheet_row_customer?: string | null;
      sheet_row_date?: string | null;
      sheet_row_title?: string | null;
    },
  ): Promise<SumitReceiptRecord> {
    const rec = this.sumitReceipts.get(docId);
    if (!rec) throw new ApiError("הקבלה לא נמצאה", 404);
    rec.status = data.status;
    rec.matched_customer_id = data.matched_customer_id ?? null;
    rec.matched_performance_ids = data.matched_performance_ids ?? [];
    rec.resolution_note = data.resolution_note ?? "";
    rec.resolution_action = data.resolution_action ?? null;
    rec.bundle_lesson_count = data.bundle_lesson_count ?? null;
    if (data.sheet_synced_at !== undefined) rec.sheet_synced_at = data.sheet_synced_at;
    rec.sheet_row_tab = data.sheet_row_tab ?? null;
    rec.sheet_row_customer = data.sheet_row_customer ?? null;
    rec.sheet_row_date = data.sheet_row_date ?? null;
    rec.sheet_row_title = data.sheet_row_title ?? null;
    rec.resolved_at = nowIso(this.tz);
    return { ...rec };
  }

  async updateSumitReceiptSheetSync(
    docId: number,
    data: {
      sheet_synced_at?: string | null;
      resolution_note?: string;
      sheet_row_tab?: string | null;
      sheet_row_customer?: string | null;
      sheet_row_date?: string | null;
      sheet_row_title?: string | null;
    },
  ): Promise<SumitReceiptRecord | null> {
    const rec = this.sumitReceipts.get(docId);
    if (!rec) return null;
    if (data.sheet_synced_at !== undefined) rec.sheet_synced_at = data.sheet_synced_at;
    if (data.resolution_note !== undefined) rec.resolution_note = data.resolution_note;
    if (data.sheet_row_tab !== undefined) rec.sheet_row_tab = data.sheet_row_tab;
    if (data.sheet_row_customer !== undefined) rec.sheet_row_customer = data.sheet_row_customer;
    if (data.sheet_row_date !== undefined) rec.sheet_row_date = data.sheet_row_date;
    if (data.sheet_row_title !== undefined) rec.sheet_row_title = data.sheet_row_title;
    return { ...rec };
  }

  async resetSumitReceiptToPending(
    docId: number,
    data: { status: "pending_review" | "refund_notice"; resolution_note: string },
  ): Promise<SumitReceiptRecord> {
    const rec = this.sumitReceipts.get(docId);
    if (!rec) throw new ApiError("הקבלה לא נמצאה", 404);
    rec.status = data.status;
    rec.matched_customer_id = null;
    rec.matched_performance_ids = [];
    rec.resolution_note = data.resolution_note;
    rec.resolution_action = null;
    rec.bundle_lesson_count = null;
    rec.sheet_synced_at = null;
    rec.sheet_row_tab = null;
    rec.sheet_row_customer = null;
    rec.sheet_row_date = null;
    rec.sheet_row_title = null;
    rec.resolved_at = null;
    return { ...rec };
  }
}

function parseToolJson<T>(result: { content?: unknown; isError?: boolean }): T {
  expect(result.isError).not.toBe(true);
  const content = result.content as Array<{ type: string; text?: string }>;
  expect(Array.isArray(content)).toBe(true);
  const text = content.find((c) => c.type === "text")?.text;
  expect(text).toBeDefined();
  return JSON.parse(text!) as T;
}

function createTestHarness(
  extraRegistrars?: readonly McpRegistrar[],
  opts?: {
    sumitSync?: { budgetInternalUrl: string; internalSecret: string };
    incomeSheet?: import("../src/server/incomeSheet.js").IncomeSheetClient;
  },
) {
  const store = new InMemoryCrmStore();
  let followupRuns = 0;
  const scheduler = {
    async runNow(): Promise<void> {
      followupRuns += 1;
    },
  };
  const service = new CrmService({
    store,
    smtp: SIMULATED_SMTP,
    scheduler,
    ...(opts?.sumitSync ? { sumitSync: opts.sumitSync } : {}),
    ...(opts?.incomeSheet ? { incomeSheet: opts.incomeSheet } : {}),
  });
  const mcpHandler = createCrmMcpHandler(
    service,
    extraRegistrars ? [...MCP_REGISTRARS, ...extraRegistrars] : MCP_REGISTRARS,
  );
  const app = createApp({
    store: store as unknown as CrmStore,
    smtp: SIMULATED_SMTP,
    scheduler: scheduler as unknown as FollowupScheduler,
    service,
    mcpHandler,
  });

  const connectClient = async (): Promise<Client> => {
    const client = new Client({ name: "crm-test-client", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
      fetch: async (input, init) => app.fetch(new Request(input, init)),
    });
    await client.connect(transport);
    return client;
  };

  return {
    store,
    service,
    app,
    mcpHandler,
    connectClient,
    getFollowupRuns: () => followupRuns,
  };
}

describe("CRM MCP server", () => {
  it("exposes all expected tools and resources over Streamable HTTP", async () => {
    const harness = createTestHarness();
    const client = await harness.connectClient();
    try {
      const { tools } = await client.listTools();
      const toolNames = tools.map((t) => t.name).sort();
      expect(toolNames).toEqual([
        "add_customer_activity",
        "cancel_recurring_lesson_series_from_date",
        "create_customer",
        "create_manual_receipt",
        "create_performance",
        "create_product",
        "create_recurring_lesson_series",
        "create_status",
        "delete_customer",
        "delete_customer_activity",
        "delete_manual_receipt",
        "delete_performance",
        "delete_product",
        "delete_status",
        "get_crm_config",
        "get_customer",
        "get_customer_messages",
        "get_customer_timeline",
        "issue_sumit_document",
        "link_sumit_customer",
        "list_customers",
        "list_notifications",
        "list_payment_reminders",
        "list_performances",
        "list_recurring_lesson_series",
        "list_sumit_customers",
        "list_sumit_products",
        "list_sumit_receipts",
        "mark_notifications_read",
        "prepare_whatsapp_message",
        "preview_sumit_document",
        "reassign_sumit_receipt",
        "resolve_sumit_receipt",
        "run_followups",
        "send_customer_email",
        "sync_google_calendar",
        "unassign_sumit_receipt",
        "update_customer",
        "update_customer_activity",
        "update_event_payment_status",
        "update_performance",
        "update_recurring_lesson_series_from_date",
        "update_settings",
        "update_status",
        "upsert_product",
      ]);

      const deleteCustomerTool = tools.find((t) => t.name === "delete_customer");
      expect(deleteCustomerTool?.annotations?.destructiveHint).toBe(true);
      const listCustomersTool = tools.find((t) => t.name === "list_customers");
      expect(listCustomersTool?.annotations?.readOnlyHint).toBe(true);
      const previewSumitTool = tools.find((t) => t.name === "preview_sumit_document");
      expect(previewSumitTool?.annotations?.readOnlyHint).toBe(true);
      const issueSumitTool = tools.find((t) => t.name === "issue_sumit_document");
      expect(issueSumitTool?.annotations?.destructiveHint).toBe(true);
      expect(issueSumitTool?.annotations?.openWorldHint).toBe(true);

      const { resources } = await client.listResources();
      expect(resources.map((r) => r.uri).sort()).toEqual([
        "crm://config",
        "crm://customers",
        "crm://performances",
      ]);

      const cfgRes = await client.readResource({ uri: "crm://config" });
      const firstContent = cfgRes.contents[0];
      expect(firstContent && "text" in firstContent).toBe(true);
      const cfg = JSON.parse((firstContent as { text: string }).text) as {
        statuses: StatusConfig[];
        products: ProductConfig[];
        email_mode: string;
      };
      expect(cfg.email_mode).toBe("simulated");
      expect(cfg.statuses.map((s) => s.key)).toContain("new");
      expect(cfg.products.map((p) => p.key)).toContain("sing_along");
    } finally {
      await client.close();
      await harness.mcpHandler.close();
    }
  });

  it("supports full customer CRUD, search/filtering, pagination, WhatsApp, email, and message history", async () => {
    const harness = createTestHarness();
    const client = await harness.connectClient();
    try {
      // Create two customers
      const created1 = parseToolJson<{ customer: Customer }>(
        await client.callTool({
          name: "create_customer",
          arguments: {
            full_name: "  דנה כהן  ",
            id_number: "514937374",
            phone: "050-123-4567",
            email: "dana@example.com",
            organization: "מתנ״ס רעננה",
            city: "רעננה",
            status: "hot",
            products: ["sing_along", "band"],
            next_contact_date: "2026-12-20",
            notes: "מעוניינת במופע קיץ",
            tags: "VIP",
          },
        }),
      );
      expect(created1.customer.full_name).toBe("דנה כהן");
      expect(created1.customer.status).toBe("hot");
      expect(created1.customer.products).toEqual(["sing_along", "band"]);

      const created2 = parseToolJson<{ customer: Customer }>(
        await client.callTool({
          name: "create_customer",
          arguments: {
            full_name: "אבי לוי",
            phone: "052-999-8888",
            organization: "עיריית חיפה",
            city: "חיפה",
            products: ["duo"],
          },
        }),
      );
      expect(created2.customer.status).toBe("new");

      // List all with pagination
      const page1 = parseToolJson<{ total: number; returned: number; offset: number; customers: Customer[] }>(
        await client.callTool({
          name: "list_customers",
          arguments: { sort_by: "full_name", sort_dir: "asc", limit: 1, offset: 0 },
        }),
      );
      expect(page1.total).toBe(2);
      expect(page1.returned).toBe(1);
      expect(page1.customers[0]!.full_name).toBe("אבי לוי");

      // Search by query (phone digits without dashes) and filter by status/product
      const filtered = parseToolJson<{ total: number; customers: Customer[] }>(
        await client.callTool({
          name: "list_customers",
          arguments: { query: "0501234567", status: "hot", product: "band" },
        }),
      );
      expect(filtered.total).toBe(1);
      expect(filtered.customers[0]!.id).toBe(created1.customer.id);

      // Filter customers with no associated products
      const noProductsEmpty = parseToolJson<{ total: number; customers: Customer[] }>(
        await client.callTool({
          name: "list_customers",
          arguments: { product: "__none__" },
        }),
      );
      expect(noProductsEmpty.total).toBe(0);

      const createdNoProduct = parseToolJson<{ customer: Customer }>(
        await client.callTool({
          name: "create_customer",
          arguments: { full_name: "תמר מזרחי" },
        }),
      );
      expect(createdNoProduct.customer.products).toEqual([]);

      const noProducts = parseToolJson<{ total: number; customers: Customer[] }>(
        await client.callTool({
          name: "list_customers",
          arguments: { product: "__none__" },
        }),
      );
      expect(noProducts.total).toBe(1);
      expect(noProducts.customers[0]!.id).toBe(createdNoProduct.customer.id);
      expect(noProducts.customers[0]!.products).toEqual([]);

      await client.callTool({
        name: "delete_customer",
        arguments: { id: createdNoProduct.customer.id },
      });

      // Update customer fields and clear next_contact_date
      const updated = parseToolJson<{ customer: Customer }>(
        await client.callTool({
          name: "update_customer",
          arguments: {
            id: created1.customer.id,
            city: "הרצליה",
            next_contact_date: null,
            notes: "עודכן דרך MCP",
          },
        }),
      );
      expect(updated.customer.city).toBe("הרצליה");
      expect(updated.customer.next_contact_date).toBeNull();
      expect(updated.customer.notes).toBe("עודכן דרך MCP");
      expect(updated.customer.full_name).toBe("דנה כהן");

      // Prepare WhatsApp & send simulated offer email
      const wa = parseToolJson<{ url: string; text: string; customer: Customer }>(
        await client.callTool({
          name: "prepare_whatsapp_message",
          arguments: { id: created1.customer.id },
        }),
      );
      expect(wa.url).toMatch(/^https:\/\/wa\.me\/972501234567\?text=/);
      expect(wa.text).toContain("דנה");

      const email = parseToolJson<{ mode: string; subject: string; customer: Customer }>(
        await client.callTool({
          name: "send_customer_email",
          arguments: { id: created1.customer.id },
        }),
      );
      expect(email.mode).toBe("simulated");
      expect(email.customer.followup_due_at).toBeTruthy();

      // Retrieve messages via both get_customer(include_messages) and get_customer_messages
      // (prepare_whatsapp_message is read-only and does not record an unverified "opened" message)
      const withMsgs = parseToolJson<{ customer: Customer; messages: MessageLogEntry[] }>(
        await client.callTool({
          name: "get_customer",
          arguments: { id: created1.customer.id, include_messages: true },
        }),
      );
      expect(withMsgs.messages).toHaveLength(1);
      expect(withMsgs.messages[0]!.customer_id).toBe(created1.customer.id);

      const msgLog = parseToolJson<{ customer_id: number; messages: MessageLogEntry[] }>(
        await client.callTool({
          name: "get_customer_messages",
          arguments: { id: created1.customer.id },
        }),
      );
      expect(msgLog.messages.map((m) => m.channel)).toEqual(["email"]);

      // Read crm://customers resource reflects live state
      const customersRes = await client.readResource({ uri: "crm://customers" });
      const resPayload = JSON.parse((customersRes.contents[0] as { text: string }).text) as {
        total: number;
        customers: Customer[];
      };
      expect(resPayload.total).toBe(2);

      // Delete customer and verify not found
      const del = parseToolJson<{ ok: boolean; deleted_id: number }>(
        await client.callTool({
          name: "delete_customer",
          arguments: { id: created2.customer.id },
        }),
      );
      expect(del).toEqual({ ok: true, deleted_id: created2.customer.id });

      const missing = await client.callTool({
        name: "get_customer",
        arguments: { id: created2.customer.id },
      });
      expect(missing.isError).toBe(true);
    } finally {
      await client.close();
      await harness.mcpHandler.close();
    }
  });

  it("handles domain errors, configuration tools, notifications, and followups cleanly", async () => {
    const harness = createTestHarness();
    const client = await harness.connectClient();
    try {
      // Invalid status returns MCP tool error (isError: true)
      const badStatus = await client.callTool({
        name: "create_customer",
        arguments: { full_name: "בדיקה", status: "does_not_exist" },
      });
      expect(badStatus.isError).toBe(true);

      // Missing email when sending offer email returns MCP tool error
      const minimal = parseToolJson<{ customer: Customer }>(
        await client.callTool({
          name: "create_customer",
          arguments: { full_name: "ללא מייל" },
        }),
      );
      const noEmail = await client.callTool({
        name: "send_customer_email",
        arguments: { id: minimal.customer.id },
      });
      expect(noEmail.isError).toBe(true);

      // Status lifecycle
      const st = parseToolJson<{ status: StatusConfig }>(
        await client.callTool({
          name: "create_status",
          arguments: { label: "בטיפול משפטי" },
        }),
      );
      const stUpdated = parseToolJson<{ status: StatusConfig }>(
        await client.callTool({
          name: "update_status",
          arguments: { key: st.status.key, label: "ממתין לחוזה", sort_order: 2 },
        }),
      );
      expect(stUpdated.status.label).toBe("ממתין לחוזה");
      expect(stUpdated.status.sort_order).toBe(2);

      const stDeleted = parseToolJson<{ ok: boolean }>(
        await client.callTool({
          name: "delete_status",
          arguments: { key: st.status.key },
        }),
      );
      expect(stDeleted.ok).toBe(true);

      // Product lifecycle
      const prod = parseToolJson<{ product: ProductConfig }>(
        await client.callTool({
          name: "create_product",
          arguments: { title: "מופע פסח" },
        }),
      );
      const upserted = parseToolJson<{ product: ProductConfig }>(
        await client.callTool({
          name: "upsert_product",
          arguments: {
            key: prod.product.key,
            title: "מופע פסח מורחב",
            summary: "מופע חגיגי",
            videos: ["https://youtube.com/watch?v=abc"],
            pdf: "",
            email_subject: "מופע פסח",
            email_body: "היי {first_name}",
            sort_order: 5,
          },
        }),
      );
      expect(upserted.product.title).toBe("מופע פסח מורחב");
      parseToolJson<{ ok: boolean }>(
        await client.callTool({
          name: "delete_product",
          arguments: { key: prod.product.key },
        }),
      );

      // Cannot delete general product
      const delGeneral = await client.callTool({
        name: "delete_product",
        arguments: { key: "general" },
      });
      expect(delGeneral.isError).toBe(true);

      // Update settings
      const savedSettings = parseToolJson<{ settings: BusinessSettings }>(
        await client.callTool({
          name: "update_settings",
          arguments: { ...DEFAULT_SETTINGS, followup_days: 7 },
        }),
      );
      expect(savedSettings.settings.followup_days).toBe(7);

      // Notifications & followups
      const n1 = harness.store.addNotification(minimal.customer.id, "followup_manual", "תזכורת 1");
      harness.store.addNotification(minimal.customer.id, "followup_sent", "תזכורת 2");

      const notifs = parseToolJson<{ total: number; notifications: NotificationItem[] }>(
        await client.callTool({ name: "list_notifications", arguments: {} }),
      );
      expect(notifs.total).toBe(2);

      parseToolJson<{ ok: boolean }>(
        await client.callTool({ name: "mark_notifications_read", arguments: { id: n1.id } }),
      );
      const remaining = parseToolJson<{ total: number }>(
        await client.callTool({ name: "list_notifications", arguments: {} }),
      );
      expect(remaining.total).toBe(1);

      parseToolJson<{ ok: boolean }>(
        await client.callTool({ name: "mark_notifications_read", arguments: {} }),
      );
      const afterAll = parseToolJson<{ total: number }>(
        await client.callTool({ name: "list_notifications", arguments: {} }),
      );
      expect(afterAll.total).toBe(0);

      parseToolJson<{ ok: boolean }>(await client.callTool({ name: "run_followups", arguments: {} }));
      expect(harness.getFollowupRuns()).toBe(1);
    } finally {
      await client.close();
      await harness.mcpHandler.close();
    }
  });

  it("supports registering future CRM capabilities cleanly via McpRegistrar and serves 2025-11-25 clients", async () => {
    const customRegistrar: McpRegistrar = (server) => {
      server.registerTool(
        "future_crm_ping",
        {
          description: "Example future CRM capability",
          inputSchema: z.object({ note: z.string() }),
        },
        async ({ note }) => runTool("future_crm_ping", async () => ({ pong: note })),
      );
    };

    const harness = createTestHarness([customRegistrar]);
    const client = await harness.connectClient();
    try {
      const res = parseToolJson<{ pong: string }>(
        await client.callTool({ name: "future_crm_ping", arguments: { note: "hello" } }),
      );
      expect(res.pong).toBe("hello");

      // Verify raw 2025-11-25 Streamable HTTP initialize works over /mcp
      const initRes = await harness.app.request("/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "legacy-client", version: "1.0.0" },
          },
        }),
      });
      expect(initRes.status).toBe(200);
      const rawText = await initRes.text();
      expect(rawText).toContain("crm-mcp-server");
    } finally {
      await client.close();
      await harness.mcpHandler.close();
    }
  });

  it("supports customer timeline, activity CRUD, atomic next_contact_date updates, and read-only system logs via MCP", async () => {
    const harness = createTestHarness();
    const client = await harness.connectClient();
    try {
      const { customer } = parseToolJson<{ customer: Customer }>(
        await client.callTool({
          name: "create_customer",
          arguments: {
            full_name: "שרה ברק",
            role: "רכזת גיל שלישי",
            organization: "דיור מוגן אחוזת ראשונים",
            phone: "050-3334455",
            email: "sara@example.com",
          },
        }),
      );
      expect(customer.role).toBe("רכזת גיל שלישי");

      // Internal note + legacy "whatsapp opened" log do not count as verified contact or appear in timeline
      await harness.store.logMessage(customer.id, "whatsapp", "", "טקסט שנפתח בלבד", "opened");
      const noteRes = parseToolJson<{ activity: CustomerActivity; customer: Customer }>(
        await client.callTool({
          name: "add_customer_activity",
          arguments: {
            id: customer.id,
            kind: "note",
            content: "אוהבים שירים עבריים קלאסיים",
          },
        }),
      );
      expect(noteRes.activity.kind).toBe("note");

      let timeline = parseToolJson<CustomerTimelineResponse>(
        await client.callTool({ name: "get_customer_timeline", arguments: { id: customer.id } }),
      );
      expect(timeline.last_contact_at).toBeNull();
      expect(timeline.items.length).toBe(1);
      expect(timeline.items.some((i) => i.item_type === "message" && i.message.mode === "opened")).toBe(false);

      // Update status -> logs automatic status_change
      await client.callTool({
        name: "update_customer",
        arguments: { id: customer.id, status: "hot" },
      });

      // Log quote with amount + atomic next_contact_date update -> sets last_contact_at & logs next_contact_change
      const quoteRes = parseToolJson<{ activity: CustomerActivity; customer: Customer }>(
        await client.callTool({
          name: "add_customer_activity",
          arguments: {
            id: customer.id,
            kind: "quote",
            content: "הצעת מחיר לשירה בציבור",
            amount_ils: 3800,
            next_contact_date: "2027-01-15",
          },
        }),
      );
      expect(quoteRes.activity.amount_ils).toBe(3800);
      expect(quoteRes.customer.next_contact_date).toBe("2027-01-15");

      // Edit the quote activity
      const edited = parseToolJson<{ activity: CustomerActivity }>(
        await client.callTool({
          name: "update_customer_activity",
          arguments: {
            customer_id: customer.id,
            activity_id: quoteRes.activity.id,
            content: "הצעת מחיר מעודכנת כולל הגברה",
            amount_ils: 4100,
          },
        }),
      );
      expect(edited.activity.amount_ils).toBe(4100);
      expect(edited.activity.updated_at).toBeTruthy();

      // Send email -> also appears in unified timeline
      await client.callTool({ name: "send_customer_email", arguments: { id: customer.id } });

      timeline = parseToolJson<CustomerTimelineResponse>(
        await client.callTool({ name: "get_customer_timeline", arguments: { id: customer.id } }),
      );
      expect(timeline.last_contact_at).toBeTruthy();
      expect(timeline.items.some((i) => i.item_type === "message" && i.message.channel === "email")).toBe(true);
      expect(
        timeline.items.some((i) => i.item_type === "activity" && i.activity.kind === "status_change"),
      ).toBe(true);
      expect(
        timeline.items.some((i) => i.item_type === "activity" && i.activity.kind === "next_contact_change"),
      ).toBe(true);

      // System audit log cannot be edited or deleted
      const sysEntry = timeline.items.find(
        (i) => i.item_type === "activity" && i.activity.kind === "status_change",
      );
      expect(sysEntry?.item_type).toBe("activity");
      const badEdit = await client.callTool({
        name: "update_customer_activity",
        arguments: {
          customer_id: customer.id,
          activity_id: sysEntry!.item_type === "activity" ? sysEntry!.activity.id : 0,
          content: "ניסיון עריכה",
        },
      });
      expect(badEdit.isError).toBe(true);

      // Manual note can be deleted
      const delRes = parseToolJson<{ ok: boolean; deleted_activity_id: number }>(
        await client.callTool({
          name: "delete_customer_activity",
          arguments: { customer_id: customer.id, activity_id: noteRes.activity.id },
        }),
      );
      expect(delRes.ok).toBe(true);
    } finally {
      await client.close();
      await harness.mcpHandler.close();
    }
  });

  it("supports performance CRUD, atomic activate_customer, timeline cards, and crm://performances resource", async () => {
    const harness = createTestHarness();
    const client = await harness.connectClient();
    const { store } = harness;
    try {
      const cfg = await store.loadRuntimeConfig();
      const cust = await store.createCustomer(
        {
          full_name: "מרכז תרבות הרצליה",
          status: "interested",
          products: ["sing_along"],
          email: "culture@herzliya.example",
        },
        cfg,
      );
      await store.startTimer(cust.id, 3);

      const created = parseToolJson<{ performance: Performance; customer: Customer }>(
        await client.callTool({
          name: "create_performance",
          arguments: {
            customer_id: cust.id,
            event_date: "2027-03-10",
            event_time: "20:00",
            duration_minutes: 90,
            product_key: "sing_along",
            location: "מתנ״ס הרצליה",
            price_ils: 4200,
            notes: "כולל הגברה",
            activate_customer: true,
          },
        }),
      );
      expect(created.performance.id).toBeGreaterThan(0);
      expect(created.performance.status).toBe("scheduled");
      expect(created.performance.price_ils).toBe(4200);
      expect(created.customer.status).toBe("active");
      expect(created.customer.followup_due_at).toBeNull();

      const listed = parseToolJson<{ total: number; performances: Performance[] }>(
        await client.callTool({
          name: "list_performances",
          arguments: { from: "2027-03-01", to: "2027-03-31", customer_id: cust.id },
        }),
      );
      expect(listed.total).toBe(1);
      expect(listed.performances[0]?.location).toBe("מתנ״ס הרצליה");

      const updated = parseToolJson<{ performance: Performance }>(
        await client.callTool({
          name: "update_performance",
          arguments: {
            id: created.performance.id,
            status: "completed",
            price_ils: 4500,
          },
        }),
      );
      expect(updated.performance.status).toBe("completed");
      expect(updated.performance.price_ils).toBe(4500);

      const timeline = parseToolJson<CustomerTimelineResponse>(
        await client.callTool({ name: "get_customer_timeline", arguments: { id: cust.id } }),
      );
      expect(timeline.items.some((i) => i.item_type === "performance" && i.performance.id === created.performance.id)).toBe(true);

      const res = await client.readResource({ uri: "crm://performances" });
      const resJson = JSON.parse((res.contents[0] as { text: string }).text) as {
        total: number;
        performances: Performance[];
      };
      expect(resJson.total).toBe(1);
      expect(resJson.performances.some((p) => p.id === created.performance.id)).toBe(true);

      const del = parseToolJson<{ ok: boolean; deleted_performance_id: number }>(
        await client.callTool({
          name: "delete_performance",
          arguments: { id: created.performance.id },
        }),
      );
      expect(del.ok).toBe(true);
      expect(del.deleted_performance_id).toBe(created.performance.id);

      const afterDelete = parseToolJson<{ total: number; performances: Performance[] }>(
        await client.callTool({ name: "list_performances", arguments: {} }),
      );
      expect(afterDelete.total).toBe(0);
    } finally {
      await client.close();
      await harness.mcpHandler.close();
    }
  });

  it("supports recurring vocal lesson series, payment status, reminders, and Sumit receipts via MCP", async () => {
    const harness = createTestHarness();
    const { store } = harness;
    const client = await harness.connectClient();
    try {
      const cfg = await store.loadRuntimeConfig();
      const student = await store.createCustomer(
        {
          full_name: "נועה תלמידה",
          phone: "052-3334455",
          products: ["vocal_lesson"],
          payer_name: "מיכל אמא",
          payer_phone: "052-3334455",
        },
        cfg,
      );

      const createdSeries = parseToolJson<{
        series: { id: number };
        performances: Performance[];
      }>(
        await client.callTool({
          name: "create_recurring_lesson_series",
          arguments: {
            customer_id: student.id,
            product_key: "vocal_lesson",
            start_date: "2027-04-05",
            event_time: "17:00",
            duration_minutes: 45,
            price_ils: 200,
            location: "סטודיו",
          },
        }),
      );
      expect(createdSeries.series.id).toBeGreaterThan(0);
      expect(createdSeries.performances.length).toBeGreaterThan(0);

      const listedSeries = parseToolJson<{ total: number; series: Array<{ id: number }> }>(
        await client.callTool({
          name: "list_recurring_lesson_series",
          arguments: { customer_id: student.id },
        }),
      );
      expect(listedSeries.total).toBe(1);

      const firstLesson = createdSeries.performances[0]!;
      const paid = parseToolJson<{ performance: Performance }>(
        await client.callTool({
          name: "update_event_payment_status",
          arguments: {
            performance_id: firstLesson.id,
            payment_status: "paid",
            payment_source: "manual_cash",
          },
        }),
      );
      expect(paid.performance.payment_status).toBe("paid");
      expect(paid.performance.payment_source).toBe("manual_cash");

      const updatedSeries = parseToolJson<{
        series: { event_time: string | null; interval_weeks?: number };
      }>(
        await client.callTool({
          name: "update_recurring_lesson_series_from_date",
          arguments: {
            series_id: createdSeries.series.id,
            from_date: "2027-04-12",
            event_time: "18:30",
            interval_weeks: 2,
          },
        }),
      );
      expect(updatedSeries.series.event_time).toBe("18:30");
      expect(updatedSeries.series.interval_weeks).toBe(2);

      const biweeklySeries = parseToolJson<{
        series: { id: number; interval_weeks?: number };
        performances: Performance[];
      }>(
        await client.callTool({
          name: "create_recurring_lesson_series",
          arguments: {
            customer_id: student.id,
            product_key: "vocal_lesson",
            start_date: "2027-05-03",
            interval_weeks: 2,
            event_time: "19:00",
            duration_minutes: 45,
            price_ils: 200,
          },
        }),
      );
      expect(biweeklySeries.series.interval_weeks).toBe(2);
      expect(biweeklySeries.performances.map((p) => p.event_date)).toEqual([
        "2027-05-03",
        "2027-05-17",
        "2027-05-31",
        "2027-06-14",
      ]);

      const canceled = parseToolJson<{ canceledCount: number }>(
        await client.callTool({
          name: "cancel_recurring_lesson_series_from_date",
          arguments: {
            series_id: createdSeries.series.id,
            from_date: "2027-04-12",
          },
        }),
      );
      expect(canceled.canceledCount).toBeGreaterThanOrEqual(1);

      const reminders = parseToolJson<{ total: number }>(
        await client.callTool({ name: "list_payment_reminders", arguments: {} }),
      );
      expect(reminders.total).toBeGreaterThanOrEqual(0);

      const receipts = parseToolJson<{ total: number }>(
        await client.callTool({ name: "list_sumit_receipts", arguments: {} }),
      );
      expect(receipts.total).toBe(0);

      // Seed a pending Sumit receipt and two unpaid lessons, then resolve -> reassign -> unassign via MCP tools.
      const lessonA = await harness.store.createPerformance(
        {
          customer_id: student.id,
          event_kind: "lesson",
          product_key: "vocal_lesson",
          event_date: "2027-05-01",
          price_ils: 200,
        },
        await harness.store.loadRuntimeConfig(),
      );
      const lessonB = await harness.store.createPerformance(
        {
          customer_id: student.id,
          event_kind: "lesson",
          product_key: "vocal_lesson",
          event_date: "2027-05-08",
          price_ils: 200,
        },
        await harness.store.loadRuntimeConfig(),
      );
      await harness.store.insertSumitReceipt({
        doc_id: 4401,
        doc_number: 88,
        doc_date: "2027-05-02",
        customer_name: student.full_name,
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
        resolved_at: null,
      });

      const resolved = parseToolJson<{ receipt: SumitReceiptRecord }>(
        await client.callTool({
          name: "resolve_sumit_receipt",
          arguments: { doc_id: 4401, action: "match_events", performance_ids: [lessonA.performance.id] },
        }),
      );
      expect(resolved.receipt.status).toBe("approved");
      expect((await harness.store.getPerformance(lessonA.performance.id)).payment_status).toBe("paid");

      const reassigned = parseToolJson<{ receipt: SumitReceiptRecord }>(
        await client.callTool({
          name: "reassign_sumit_receipt",
          arguments: { doc_id: 4401, action: "match_events", performance_ids: [lessonB.performance.id] },
        }),
      );
      expect(reassigned.receipt.status).toBe("approved");
      expect(reassigned.receipt.matched_performance_ids).toEqual([lessonB.performance.id]);
      expect((await harness.store.getPerformance(lessonA.performance.id)).payment_status).toBe("unpaid");
      expect((await harness.store.getPerformance(lessonB.performance.id)).payment_status).toBe("paid");

      const unassigned = parseToolJson<{ receipt: SumitReceiptRecord }>(
        await client.callTool({
          name: "unassign_sumit_receipt",
          arguments: { doc_id: 4401 },
        }),
      );
      expect(unassigned.receipt.status).toBe("pending_review");
      expect(unassigned.receipt.matched_performance_ids).toEqual([]);
      expect((await harness.store.getPerformance(lessonB.performance.id)).payment_status).toBe("unpaid");
    } finally {
      await client.close();
      await harness.mcpHandler.close();
    }
  });

  it("settles pending Sumit receipts via create_performance (explicit, auto-matched, and opt-out) and recurring series", async () => {
    const harness = createTestHarness();
    const client = await harness.connectClient();
    try {
      const cfg = await harness.store.loadRuntimeConfig();
      const student = await harness.store.createCustomer(
        {
          full_name: "תמר אברהם",
          phone: "054-2223344",
          products: ["vocal_lesson"],
          lesson_default_price_ils: 180,
        },
        cfg,
      );

      // Insert a pending Sumit receipt before scheduling any lesson
      await harness.store.insertSumitReceipt({
        doc_id: 7701,
        doc_number: 301,
        doc_date: "2027-04-04",
        customer_name: "תמר אברהם",
        customer_phone: "054-2223344",
        customer_email: null,
        description: "שיעור פיתוח קול",
        total_agorot: 18000,
        doc_type: 405,
        is_credit: false,
        items: [{ name: "שיעור פיתוח קול", quantity: 1, total: 18000 }],
        status: "pending_review",
        matched_customer_id: student.id,
        matched_performance_ids: [],
        ai_suggestion: null,
        resolution_note: "",
        sheet_synced_at: null,
        resolved_at: null,
      });

      // Explicit opt-out (settle_sumit_doc_id: null) keeps receipt pending
      const skipped = parseToolJson<{
        performance: Performance;
        settled_receipt?: SumitReceiptRecord;
      }>(
        await client.callTool({
          name: "create_performance",
          arguments: {
            customer_id: student.id,
            event_kind: "lesson",
            product_key: "vocal_lesson",
            event_date: "2027-04-05",
            price_ils: 180,
            settle_sumit_doc_id: null,
          },
        }),
      );
      expect(skipped.performance.payment_status).toBe("unpaid");
      expect(skipped.settled_receipt).toBeUndefined();
      expect((await harness.store.getSumitReceipt(7701))?.status).toBe("pending_review");

      // Omitting settle_sumit_doc_id auto-settles the single unambiguous matching pending receipt
      const autoSettled = parseToolJson<{
        performance: Performance;
        settled_receipt?: SumitReceiptRecord;
      }>(
        await client.callTool({
          name: "create_performance",
          arguments: {
            customer_id: student.id,
            event_kind: "lesson",
            product_key: "vocal_lesson",
            event_date: "2027-04-06",
            price_ils: 180,
          },
        }),
      );
      expect(autoSettled.performance.payment_status).toBe("paid");
      expect(autoSettled.performance.payment_source).toBe("sumit");
      expect(autoSettled.performance.sumit_doc_id).toBe(7701);
      expect(autoSettled.settled_receipt?.status).toBe("auto_matched");
      expect(autoSettled.settled_receipt?.matched_performance_ids).toEqual([
        autoSettled.performance.id,
      ]);

      // Explicit settle_sumit_doc_id on create_recurring_lesson_series settles only the first lesson
      await harness.store.insertSumitReceipt({
        doc_id: 7702,
        doc_number: 302,
        doc_date: "2027-04-10",
        customer_name: "תמר אברהם",
        customer_phone: "054-2223344",
        customer_email: null,
        description: "שיעור פיתוח קול",
        total_agorot: 18000,
        doc_type: 405,
        is_credit: false,
        items: [{ name: "שיעור פיתוח קול", quantity: 1, total: 18000 }],
        status: "pending_review",
        matched_customer_id: student.id,
        matched_performance_ids: [],
        ai_suggestion: null,
        resolution_note: "",
        sheet_synced_at: null,
        resolved_at: null,
      });

      const seriesRes = parseToolJson<{
        performances: Performance[];
        settled_receipt?: SumitReceiptRecord;
      }>(
        await client.callTool({
          name: "create_recurring_lesson_series",
          arguments: {
            customer_id: student.id,
            product_key: "vocal_lesson",
            start_date: "2027-04-12",
            price_ils: 180,
            settle_sumit_doc_id: 7702,
          },
        }),
      );
      expect(seriesRes.performances[0]!.payment_status).toBe("paid");
      expect(seriesRes.performances[0]!.payment_source).toBe("sumit");
      expect(seriesRes.performances[0]!.sumit_doc_id).toBe(7702);
      expect(seriesRes.performances[1]!.payment_status).toBe("unpaid");
      expect(seriesRes.settled_receipt?.status).toBe("approved");
    } finally {
      await client.close();
      await harness.mcpHandler.close();
    }
  });

  it("supports create_manual_receipt (cash match_events & pending) and delete_manual_receipt via MCP", async () => {
    const harness = createTestHarness();
    const client = await harness.connectClient();
    try {
      const created = parseToolJson<{ customer: Customer }>(
        await client.callTool({
          name: "create_customer",
          arguments: { full_name: "אורי כהן", phone: "052-1112233", products: ["vocal_lesson"] },
        }),
      );
      const lesson = parseToolJson<{ performance: Performance }>(
        await client.callTool({
          name: "create_performance",
          arguments: {
            customer_id: created.customer.id,
            product_key: "vocal_lesson",
            event_date: "2027-05-03",
            price_ils: 200,
          },
        }),
      );

      const manualRes = parseToolJson<{ receipt: SumitReceiptRecord }>(
        await client.callTool({
          name: "create_manual_receipt",
          arguments: {
            doc_date: "2027-05-03",
            amount_ils: 200,
            customer_id: created.customer.id,
            doc_number: 501,
            payment_method: "cash",
            description: "שיעור פיתוח קול במזומן",
            action: "match_events",
            performance_ids: [lesson.performance.id],
          },
        }),
      );
      expect(manualRes.receipt.source).toBe("manual");
      expect(manualRes.receipt.payment_method).toBe("cash");
      expect(manualRes.receipt.doc_number).toBe(501);
      expect(manualRes.receipt.status).toBe("approved");
      expect(manualRes.receipt.doc_id).toBeGreaterThan(MANUAL_RECEIPT_DOC_ID_BASE);

      const paidLesson = await harness.store.getPerformance(lesson.performance.id);
      expect(paidLesson.payment_status).toBe("paid");
      expect(paidLesson.payment_source).toBe("manual_cash");
      expect(paidLesson.sumit_doc_id).toBe(manualRes.receipt.doc_id);
      expect(paidLesson.sumit_doc_number).toBe(501);

      const delRes = parseToolJson<{ deleted: boolean; doc_id: number }>(
        await client.callTool({
          name: "delete_manual_receipt",
          arguments: { doc_id: manualRes.receipt.doc_id },
        }),
      );
      expect(delRes.deleted).toBe(true);
      const revertedLesson = await harness.store.getPerformance(lesson.performance.id);
      expect(revertedLesson.payment_status).toBe("unpaid");
      expect(revertedLesson.sumit_doc_id).toBeNull();
    } finally {
      await client.close();
      await harness.mcpHandler.close();
    }
  });

  it("supports two-step preview_sumit_document -> issue_sumit_document with customer dedup guard and cross-year payment_date -> Income Sheet tab via MCP", async () => {
    const gatewayCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const appendedPaidRows: Array<{ tab: string; receivedText: string; grossAmount: number | null }> =
      [];
    const fakeSheet = {
      enabled: true,
      async ensureTab() {},
      async appendUnpaidRow() {},
      async appendPaidRow(row: { tab: string; receivedText: string; grossAmount: number | null }) {
        appendedPaidRows.push({
          tab: row.tab,
          receivedText: row.receivedText,
          grossAmount: row.grossAmount,
        });
      },
      async updateUnpaidRow() {
        return true;
      },
      async updatePaidRow() {
        return true;
      },
      async setPaymentRequestIssued() {
        return true;
      },
      async markRowPaid() {
        return false;
      },
      async revertRowToUnpaid() {
        return true;
      },
      async deleteMatchingRows() {
        return 0;
      },
    };

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/api/internal/sumit/customers")) {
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
                email: "gan@example.com",
                phone: "054-6694755",
                company_number: null,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/internal/sumit/documents")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        gatewayCalls.push({ url, body });
        const docType = Number(body.doc_type);
        const isPr = docType === 13;
        return new Response(
          JSON.stringify({
            doc_id: isPr ? 88001 : 88002,
            doc_number: isPr ? 1001 : 40012,
            customer_id: 777001,
            document_download_url: `https://app.sumit.co.il/download/${isPr ? "pr" : "rcpt"}`,
            document_payment_url: isPr ? "https://app.sumit.co.il/pay/pr" : null,
            calls_this_month: gatewayCalls.length + 1,
            monthly_limit: 240,
            budget_imported: !isPr,
            budget_held: false,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/internal/sumit/products")) {
        return new Response(
          JSON.stringify({
            configured: true,
            calls_this_month: 1,
            monthly_limit: 240,
            products: [{ name: "הופעה בגנים", business_id: 1, category_id: 2 }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch URL in test: ${url}`);
    });

    const harness = createTestHarness(undefined, {
      sumitSync: { budgetInternalUrl: "http://budget.internal:3000", internalSecret: "sec" },
      incomeSheet: fakeSheet as unknown as import("../src/server/incomeSheet.js").IncomeSheetClient,
    });
    const client = await harness.connectClient();
    try {
      const productsList = parseToolJson<{ configured: boolean; products: Array<{ name: string }> }>(
        await client.callTool({ name: "list_sumit_products", arguments: {} }),
      );
      expect(productsList.configured).toBe(true);
      expect(productsList.products[0]?.name).toBe("הופעה בגנים");

      const customersList = parseToolJson<{
        configured: boolean;
        customers: Array<{ id: number; name: string }>;
      }>(await client.callTool({ name: "list_sumit_customers", arguments: {} }));
      expect(customersList.configured).toBe(true);
      expect(customersList.customers[0]?.id).toBe(777001);

      const created = parseToolJson<{ customer: Customer }>(
        await client.callTool({
          name: "create_customer",
          arguments: {
            full_name: "אילנה לוי",
            organization: "גן אילן",
            phone: "054-6694755",
            email: "gan@example.com",
            products: ["vocal_lesson"],
          },
        }),
      );
      const l1 = parseToolJson<{ performance: Performance }>(
        await client.callTool({
          name: "create_performance",
          arguments: {
            customer_id: created.customer.id,
            product_key: "vocal_lesson",
            event_date: "2026-10-05",
            price_ils: 300,
          },
        }),
      );
      const l2 = parseToolJson<{ performance: Performance }>(
        await client.callTool({
          name: "create_performance",
          arguments: {
            customer_id: created.customer.id,
            product_key: "vocal_lesson",
            event_date: "2026-10-19",
            price_ils: 300,
          },
        }),
      );

      // Step 1: Preview detects existing Sumit customer with a different name ("גן אילן רמת גן")
      const unlinkedPreview = parseToolJson<{
        preview_token: string;
        total_ils: number;
        lines: Array<{ description: string; unit_price_ils: number }>;
        sumit_link: {
          status: string;
          suggested_matches: Array<{ customer: { id: number; name: string } }>;
        };
        delivery: { send_email: boolean; prepare_whatsapp: boolean };
      }>(
        await client.callTool({
          name: "preview_sumit_document",
          arguments: {
            document_type: "payment_request",
            customer_id: created.customer.id,
            month: "2026-10",
          },
        }),
      );
      expect(unlinkedPreview.total_ils).toBe(600);
      expect(unlinkedPreview.lines).toHaveLength(2);
      expect(unlinkedPreview.sumit_link.status).toBe("suggested_match");
      expect(unlinkedPreview.sumit_link.suggested_matches[0]?.customer.id).toBe(777001);

      // Issuing while unlinked with a suggested match is blocked (409) to prevent duplicate customer
      const dupBlocked = await client.callTool({
        name: "issue_sumit_document",
        arguments: {
          document_type: "payment_request",
          customer_id: created.customer.id,
          month: "2026-10",
          preview_token: unlinkedPreview.preview_token,
        },
      });
      expect(dupBlocked.isError).toBe(true);
      expect(gatewayCalls).toHaveLength(0);

      // Link CRM customer explicitly to existing Sumit customer #777001
      const linked = parseToolJson<{ customer: Customer }>(
        await client.callTool({
          name: "link_sumit_customer",
          arguments: {
            customer_id: created.customer.id,
            sumit_customer_id: 777001,
          },
        }),
      );
      expect(linked.customer.sumit_customer_id).toBe(777001);

      // Re-preview after linking
      const prPreview = parseToolJson<{
        preview_token: string;
        sumit_link: { status: string };
      }>(
        await client.callTool({
          name: "preview_sumit_document",
          arguments: {
            document_type: "payment_request",
            customer_id: created.customer.id,
            month: "2026-10",
          },
        }),
      );
      expect(prPreview.sumit_link.status).toBe("linked");

      // Rejects issue without matching preview_token
      const badIssue = await client.callTool({
        name: "issue_sumit_document",
        arguments: {
          document_type: "payment_request",
          customer_id: created.customer.id,
          month: "2026-10",
          preview_token: "wrong-token",
        },
      });
      expect(badIssue.isError).toBe(true);
      expect(gatewayCalls).toHaveLength(0);

      // Step 2: Issue payment request with valid preview_token -> uses exact Sumit CustomerID (SearchMode: 1)
      const prIssued = parseToolJson<{
        doc_id: number;
        doc_number: number | null;
        email_sent: boolean;
        whatsapp: { prepared: boolean; url: string | null };
      }>(
        await client.callTool({
          name: "issue_sumit_document",
          arguments: {
            document_type: "payment_request",
            customer_id: created.customer.id,
            month: "2026-10",
            preview_token: prPreview.preview_token,
            send_email: true,
            prepare_whatsapp: true,
          },
        }),
      );
      expect(prIssued.doc_id).toBe(88001);
      expect(prIssued.doc_number).toBe(1001);
      expect(prIssued.email_sent).toBe(true);
      expect(prIssued.whatsapp.prepared).toBe(true);
      expect(prIssued.whatsapp.url).toContain("https://wa.me/972546694755");
      expect(gatewayCalls).toHaveLength(1);
      expect(gatewayCalls[0]!.body.doc_type).toBe(13);
      const prDetails = (gatewayCalls[0]!.body.payload as Record<string, unknown>).Details as Record<
        string,
        unknown
      >;
      expect(prDetails.Customer).toEqual({ ID: 777001, SearchMode: 1 });

      // Verify both lessons are marked with payment_request_doc_id = 88001
      const afterPr1 = await harness.store.getPerformance(l1.performance.id);
      const afterPr2 = await harness.store.getPerformance(l2.performance.id);
      expect(afterPr1.payment_request_doc_id).toBe(88001);
      expect(afterPr2.payment_request_doc_id).toBe(88001);

      // Step 3: Preview & issue VAT-exempt receipt (Type=1) with cross-year payment_date ("2026-12-31")
      // Document issue date stays TODAY, while Sumit payment DueDate, budget-tracking date,
      // CRM paid_at, and Income Sheet tab ("2026") + Col A ("31/12/2026") all use payment_date!
      const rcptPreview = parseToolJson<{
        preview_token: string;
        document_date: string;
        payment_date: string | null;
        original_document_id: number | null;
        total_ils: number;
      }>(
        await client.callTool({
          name: "preview_sumit_document",
          arguments: {
            document_type: "receipt",
            customer_id: created.customer.id,
            month: "2026-10",
            payment_method: "bank_transfer",
            payment_date: "2026-12-31",
          },
        }),
      );
      expect(rcptPreview.original_document_id).toBe(88001);
      expect(rcptPreview.payment_date).toBe("2026-12-31");
      expect(rcptPreview.document_date).not.toBe("2026-12-31");
      expect(rcptPreview.total_ils).toBe(600);

      const rcptIssued = parseToolJson<{
        doc_id: number;
        doc_number: number | null;
        document_date: string;
        payment_date: string | null;
        budget_imported: boolean;
      }>(
        await client.callTool({
          name: "issue_sumit_document",
          arguments: {
            document_type: "receipt",
            customer_id: created.customer.id,
            month: "2026-10",
            payment_method: "bank_transfer",
            payment_date: "2026-12-31",
            preview_token: rcptPreview.preview_token,
          },
        }),
      );
      expect(rcptIssued.doc_id).toBe(88002);
      expect(rcptIssued.doc_number).toBe(40012);
      expect(rcptIssued.payment_date).toBe("2026-12-31");
      expect(rcptIssued.budget_imported).toBe(true);
      expect(gatewayCalls).toHaveLength(2);
      expect(gatewayCalls[1]!.body.doc_type).toBe(1);
      expect(gatewayCalls[1]!.body.date).toBe("2026-12-31");
      const rcptPayload = gatewayCalls[1]!.body.payload as Record<string, unknown>;
      expect(rcptPayload.OriginalDocumentID).toBe(88001);
      expect((rcptPayload.Details as Record<string, unknown>).Date).toBe(rcptPreview.document_date);
      expect(rcptPayload.Payments).toEqual([
        {
          Amount: 600,
          Type: 3,
          Details_BankTransfer: { DueDate: "2026-12-31" },
        },
      ]);

      // Income Sheet received 1 consolidated row in tab "2026" (payment year) with Col A = "31.12.26"
      expect(appendedPaidRows).toEqual([
        { tab: "2026", receivedText: "31.12.26", grossAmount: 600 },
      ]);

      // Both lessons are marked paid with paid_at = payment_date ("2026-12-31")
      const paid1 = await harness.store.getPerformance(l1.performance.id);
      const paid2 = await harness.store.getPerformance(l2.performance.id);
      expect(paid1.payment_status).toBe("paid");
      expect(paid1.paid_at).toBe("2026-12-31");
      expect(paid1.sumit_doc_id).toBe(88002);
      expect(paid2.payment_status).toBe("paid");
      expect(paid2.paid_at).toBe("2026-12-31");
      expect(paid2.sumit_doc_id).toBe(88002);
    } finally {
      fetchSpy.mockRestore();
      await client.close();
      await harness.mcpHandler.close();
    }
  });
});
