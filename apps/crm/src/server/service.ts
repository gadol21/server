import crypto from "node:crypto";
import {
  filterAndSortCustomers,
  type NextContactFilter,
  type SortDir,
  type SortKey,
} from "../shared/filters.js";
import type {
  AppStateResponse,
  BusinessSettings,
  Customer,
  CustomerActivity,
  CustomerTimelineItem,
  CustomerTimelineResponse,
  EmailPreviewResponse,
  MessageLogEntry,
  NotificationItem,
  Performance,
  ProductConfig,
  SettingsResponse,
  StatusConfig,
  WhatsappPreviewResponse,
} from "../shared/types.js";
import type { SmtpConfig } from "./config.js";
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
} from "./db.js";
import { normalizePhoneForWa, offerEmail, sendMail, whatsappMessage } from "./mailer.js";
import { KEY_RE } from "./schemas.js";
import { addDaysIso, todayIso } from "./time.js";

export type CrmStorePort = Pick<
  CrmStore,
  | "tz"
  | "ping"
  | "withTransaction"
  | "loadRuntimeConfig"
  | "updateSettings"
  | "upsertStatus"
  | "deleteStatus"
  | "upsertProduct"
  | "deleteProduct"
  | "listCustomers"
  | "listUnreadNotifications"
  | "getCustomer"
  | "startTimer"
  | "createCustomer"
  | "updateCustomer"
  | "deleteCustomer"
  | "listActivities"
  | "createActivity"
  | "updateActivity"
  | "deleteActivity"
  | "listPerformances"
  | "getPerformance"
  | "createPerformance"
  | "updatePerformance"
  | "deletePerformance"
  | "logMessage"
  | "getMessageLog"
  | "markNotificationRead"
>;

const CONTACT_ACTIVITY_KINDS = new Set(["call", "meeting", "quote"]);

export function computeLastContactAt(
  activities: readonly CustomerActivity[],
  messages: readonly MessageLogEntry[],
): string | null {
  let latest: string | null = null;
  for (const a of activities) {
    if (CONTACT_ACTIVITY_KINDS.has(a.kind)) {
      if (!latest || a.created_at > latest) latest = a.created_at;
    }
  }
  for (const m of messages) {
    if (m.mode !== "failed" && m.mode !== "opened") {
      if (!latest || m.sent_at > latest) latest = m.sent_at;
    }
  }
  return latest;
}

export interface FollowupRunner {
  runNow(): Promise<void>;
}

export interface CrmServiceDeps {
  store: CrmStorePort;
  smtp: SmtpConfig;
  scheduler: FollowupRunner;
}

export interface ListCustomersOptions {
  query?: string;
  phone?: string;
  email?: string;
  status?: string;
  product?: string;
  next_contact?: NextContactFilter;
  sort_by?: SortKey;
  sort_dir?: SortDir;
  limit?: number;
  offset?: number;
}

export interface ListCustomersResult {
  total: number;
  returned: number;
  offset: number;
  customers: Customer[];
}

export class CrmService {
  readonly store: CrmStorePort;
  readonly smtp: SmtpConfig;
  readonly scheduler: FollowupRunner;

  constructor({ store, smtp, scheduler }: CrmServiceDeps) {
    this.store = store;
    this.smtp = smtp;
    this.scheduler = scheduler;
  }

  async getState(): Promise<AppStateResponse> {
    const [cfg, customers, performances, notifications] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.listCustomers(),
      this.store.listPerformances(),
      this.store.listUnreadNotifications(),
    ]);
    const productsSummary: Record<string, { title: string }> = {};
    for (const key of cfg.productOrder) {
      const p = cfg.products[key];
      if (p) productsSummary[key] = { title: p.title };
    }
    return {
      customers,
      performances,
      notifications,
      config: {
        statuses: cfg.statusOrder.map((k) => cfg.statuses[k]!),
        products: productsSummary,
        followup_days: cfg.settings.followup_days,
        email_mode: this.smtp.host ? "real" : "simulated",
        business_name: cfg.settings.business_name,
      },
    };
  }

  async getSettings(): Promise<SettingsResponse> {
    const cfg = await this.store.loadRuntimeConfig();
    return {
      settings: cfg.settings,
      products: cfg.productOrder.map((k) => cfg.products[k]!),
      statuses: cfg.statusOrder.map((k) => cfg.statuses[k]!),
      email_mode: this.smtp.host ? "real" : "simulated",
      smtp_from: this.smtp.from_email || this.smtp.user || "",
    };
  }

  async listCustomers(options: ListCustomersOptions = {}): Promise<ListCustomersResult> {
    const [cfg, customers] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.listCustomers(),
    ]);
    const statusLabels: Record<string, string> = {};
    for (const key of cfg.statusOrder) {
      const st = cfg.statuses[key];
      if (st) statusLabels[key] = st.label;
    }

    const today = todayIso(this.store.tz);
    const weekEnd = addDaysIso(7, new Date(), this.store.tz).slice(0, 10);

    const filtered = filterAndSortCustomers(
      customers,
      {
        name: options.query ?? "",
        phone: options.phone ?? "",
        email: options.email ?? "",
        status: options.status ?? "",
        product: options.product ?? "",
        nextContact: options.next_contact ?? "",
      },
      {
        key: options.sort_by ?? "created_at",
        dir: options.sort_dir ?? "desc",
      },
      statusLabels,
      today,
      weekEnd,
    );

    const offset = Math.max(0, options.offset ?? 0);
    const sliced =
      options.limit !== undefined
        ? filtered.slice(offset, offset + Math.max(0, options.limit))
        : filtered.slice(offset);

    return {
      total: filtered.length,
      returned: sliced.length,
      offset,
      customers: sliced,
    };
  }

  async getCustomer(id: number): Promise<Customer> {
    return this.store.getCustomer(id);
  }

  async createCustomer(data: CustomerCreateData): Promise<Customer> {
    const cfg = await this.store.loadRuntimeConfig();
    return this.store.createCustomer(data, cfg);
  }

  async updateCustomer(id: number, data: CustomerUpdateData): Promise<Customer> {
    const cfg = await this.store.loadRuntimeConfig();
    return this.store.updateCustomer(id, data, cfg);
  }

  async deleteCustomer(id: number): Promise<void> {
    await this.store.deleteCustomer(id);
  }

  async getCustomerMessages(id: number, verifyExists = false): Promise<MessageLogEntry[]> {
    if (verifyExists) {
      await this.store.getCustomer(id);
    }
    return this.store.getMessageLog(id);
  }

  async getCustomerTimeline(id: number): Promise<CustomerTimelineResponse> {
    await this.store.getCustomer(id);
    const [activities, messages, performances] = await Promise.all([
      this.store.listActivities(id),
      this.store.getMessageLog(id),
      this.store.listPerformances({ customerId: id }),
    ]);

    // Exclude legacy "whatsapp opened" entries (wa.me links may not have been sent).
    const verifiedMessages = messages.filter(
      (m) => !(m.channel === "whatsapp" && m.mode === "opened"),
    );

    const items: CustomerTimelineItem[] = [
      ...activities.map(
        (activity): CustomerTimelineItem => ({
          item_type: "activity",
          timestamp: activity.created_at,
          activity,
        }),
      ),
      ...verifiedMessages.map(
        (message): CustomerTimelineItem => ({
          item_type: "message",
          timestamp: message.sent_at,
          message,
        }),
      ),
      ...performances.map(
        (performance): CustomerTimelineItem => ({
          item_type: "performance",
          timestamp: `${performance.event_date}T${performance.event_time ?? "00:00"}:00`,
          performance,
        }),
      ),
    ];

    const timelineItemId = (item: CustomerTimelineItem): number => {
      if (item.item_type === "activity") return item.activity.id;
      if (item.item_type === "message") return item.message.id;
      return item.performance.id;
    };

    items.sort((a, b) => {
      if (a.timestamp !== b.timestamp) {
        return b.timestamp.localeCompare(a.timestamp);
      }
      return timelineItemId(b) - timelineItemId(a);
    });

    return {
      customer_id: id,
      last_contact_at: computeLastContactAt(activities, verifiedMessages),
      items,
    };
  }

  async addCustomerActivity(
    id: number,
    data: ActivityCreateData,
  ): Promise<{ activity: CustomerActivity; customer: Customer }> {
    return this.store.createActivity(id, data);
  }

  async updateCustomerActivity(
    customerId: number,
    activityId: number,
    data: ActivityUpdateData,
  ): Promise<CustomerActivity> {
    return this.store.updateActivity(customerId, activityId, data);
  }

  async deleteCustomerActivity(customerId: number, activityId: number): Promise<void> {
    await this.store.deleteActivity(customerId, activityId);
  }

  async listPerformances(filters: PerformanceListFilters = {}): Promise<Performance[]> {
    return this.store.listPerformances(filters);
  }

  async getPerformance(id: number): Promise<Performance> {
    return this.store.getPerformance(id);
  }

  async createPerformance(
    data: PerformanceCreateData,
  ): Promise<{ performance: Performance; customer: Customer }> {
    const cfg = await this.store.loadRuntimeConfig();
    return this.store.createPerformance(data, cfg);
  }

  async updatePerformance(id: number, data: PerformanceUpdateData): Promise<Performance> {
    const cfg = await this.store.loadRuntimeConfig();
    return this.store.updatePerformance(id, data, cfg);
  }

  async deletePerformance(id: number): Promise<void> {
    await this.store.deletePerformance(id);
  }

  async prepareWhatsappMessage(
    id: number,
    productKey?: string,
  ): Promise<{ url: string; text: string; customer: Customer }> {
    const [cfg, customer] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.getCustomer(id),
    ]);
    if (!customer.phone.trim()) {
      throw new ApiError("ללקוח הזה אין מספר טלפון – הוסף אותו בעריכה");
    }
    const targetCustomer =
      productKey && cfg.products[productKey]
        ? { ...customer, products: [productKey] }
        : customer;
    const { text, url } = whatsappMessage(targetCustomer, cfg);
    return { url, text, customer };
  }

  async previewWhatsappMessage(
    id: number,
    productKey?: string,
  ): Promise<WhatsappPreviewResponse> {
    const [cfg, customer] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.getCustomer(id),
    ]);
    if (!customer.phone.trim()) {
      throw new ApiError("ללקוח הזה אין מספר טלפון – הוסף אותו בעריכה");
    }
    const assignedNonGeneral = customer.products.filter(
      (k) => k !== "general" && Boolean(cfg.products[k]),
    );
    const catalogNonGeneral = cfg.productOrder.filter(
      (k) => k !== "general" && Boolean(cfg.products[k]),
    );
    const optionKeys = assignedNonGeneral.length > 0 ? assignedNonGeneral : catalogNonGeneral;
    const resolvedKey =
      productKey && cfg.products[productKey]
        ? productKey
        : optionKeys[0] ?? customer.products[0] ?? cfg.productOrder[0] ?? "general";

    const targetCustomer = cfg.products[resolvedKey]
      ? { ...customer, products: [resolvedKey] }
      : customer;
    const { text, url } = whatsappMessage(targetCustomer, cfg);
    return {
      customer_id: customer.id,
      customer_name: customer.full_name,
      phone: customer.phone,
      phone_digits: normalizePhoneForWa(customer.phone),
      text,
      url,
      product_key: resolvedKey,
      product_options: optionKeys
        .map((key) => ({ key, title: cfg.products[key]?.title ?? key }))
        .filter((o) => Boolean(o.title)),
    };
  }

  async previewOfferEmail(id: number): Promise<EmailPreviewResponse> {
    const [cfg, customer] = await Promise.all([
      this.store.loadRuntimeConfig(),
      this.store.getCustomer(id),
    ]);
    if (!customer.email) {
      throw new ApiError("ללקוח הזה אין כתובת מייל – הוסף אותה בעריכה");
    }
    const { subject, body } = offerEmail(customer, cfg);
    const product_titles = customer.products
      .map((k) => cfg.products[k]?.title)
      .filter((t): t is string => Boolean(t));
    return {
      customer_id: customer.id,
      customer_name: customer.full_name,
      to: customer.email,
      subject,
      body,
      email_mode: this.smtp.host ? "real" : "simulated",
      followup_days: cfg.settings.followup_days,
      product_titles,
    };
  }

  async sendOfferEmail(
    id: number,
    overrides?: { subject?: string; body?: string },
  ): Promise<{ mode: "sent" | "simulated"; subject: string; customer: Customer }> {
    const cfg = await this.store.loadRuntimeConfig();
    const customer = await this.store.getCustomer(id);
    if (!customer.email) {
      throw new ApiError("ללקוח הזה אין כתובת מייל – הוסף אותה בעריכה");
    }
    const rendered = offerEmail(customer, cfg);
    const subject = overrides?.subject?.trim() || rendered.subject;
    const body = overrides?.body?.trim() || rendered.body;
    let mode: "sent" | "simulated";
    try {
      mode = await sendMail(this.smtp, cfg.settings.sender_name, customer.email, subject, body);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.store.logMessage(id, "email", subject, body, "failed", msg);
      throw new ApiError(`שליחת המייל נכשלה: ${msg}`, 502);
    }

    const updated = await this.store.withTransaction(async (conn) => {
      await this.store.logMessage(id, "email", subject, body, mode, "", conn);
      await this.store.startTimer(id, cfg.settings.followup_days, conn);
      return this.store.getCustomer(id, conn);
    });
    return { mode, subject, customer: updated };
  }

  async listUnreadNotifications(): Promise<NotificationItem[]> {
    return this.store.listUnreadNotifications();
  }

  async markNotificationRead(id?: number): Promise<void> {
    await this.store.markNotificationRead(id);
  }

  async runFollowupsNow(): Promise<void> {
    await this.scheduler.runNow();
  }

  async updateSettings(settings: BusinessSettings): Promise<BusinessSettings> {
    return this.store.updateSettings(settings);
  }

  async createStatus(input: { label: string; sort_order?: number }): Promise<StatusConfig> {
    const cfg = await this.store.loadRuntimeConfig();
    const duplicate = Object.values(cfg.statuses).some((s) => s.label === input.label);
    if (duplicate) {
      throw new ApiError("סטטוס בשם הזה כבר קיים", 409);
    }
    const key = `st_${crypto.randomBytes(4).toString("hex")}`;
    const maxOrder = cfg.statusOrder.reduce((m, k) => Math.max(m, cfg.statuses[k]?.sort_order ?? 0), -1);
    return this.store.upsertStatus({
      key,
      label: input.label,
      sort_order: input.sort_order ?? maxOrder + 1,
    });
  }

  async updateStatus(
    rawKey: string,
    input: { label: string; sort_order?: number },
  ): Promise<StatusConfig> {
    const key = rawKey.trim();
    if (!KEY_RE.test(key)) {
      throw new ApiError("מזהה סטטוס לא תקין");
    }
    const cfg = await this.store.loadRuntimeConfig();
    const duplicate = Object.values(cfg.statuses).some((s) => s.key !== key && s.label === input.label);
    if (duplicate) {
      throw new ApiError("סטטוס בשם הזה כבר קיים", 409);
    }
    const existing = cfg.statuses[key];
    const maxOrder = cfg.statusOrder.reduce((m, k) => Math.max(m, cfg.statuses[k]?.sort_order ?? 0), -1);
    return this.store.upsertStatus({
      key,
      label: input.label,
      sort_order: input.sort_order ?? existing?.sort_order ?? maxOrder + 1,
    });
  }

  async deleteStatus(rawKey: string): Promise<void> {
    await this.store.deleteStatus(rawKey.trim());
  }

  async quickCreateProduct(title: string): Promise<ProductConfig> {
    const cfg = await this.store.loadRuntimeConfig();
    const existing = Object.values(cfg.products).find((p) => p.title === title);
    if (existing) {
      return existing;
    }
    const key = `prod_${crypto.randomBytes(4).toString("hex")}`;
    const maxOrder = cfg.productOrder.reduce((m, k) => Math.max(m, cfg.products[k]?.sort_order ?? 0), -1);
    return this.store.upsertProduct({
      key,
      title,
      summary: "",
      videos: [],
      pdf: "",
      email_subject: `${title} – פרטים והצעה`,
      email_body:
        "היי {first_name},\n\nמצורפים הפרטים על {product_title}:\n{summary}\n\n{links}\n\nבברכה,\n{business_name}",
      sort_order: maxOrder + 1,
    });
  }

  async upsertProduct(rawKey: string, input: Omit<ProductConfig, "key">): Promise<ProductConfig> {
    const key = rawKey.trim();
    if (!KEY_RE.test(key)) {
      throw new ApiError("מזהה מוצר חייב להכיל אותיות אנגליות קטנות, ספרות, מקף או קו תחתון בלבד");
    }
    return this.store.upsertProduct({ key, ...input });
  }

  async deleteProduct(rawKey: string): Promise<void> {
    await this.store.deleteProduct(rawKey.trim());
  }

  async sendTestEmail(rawTo?: string): Promise<{ mode: "sent" | "simulated"; to: string }> {
    const to = rawTo?.trim() || this.smtp.from_email || this.smtp.user;
    if (!to) {
      throw new ApiError("הזן כתובת אימייל ליעד הבדיקה");
    }
    const cfg = await this.store.loadRuntimeConfig();
    try {
      const mode = await sendMail(
        this.smtp,
        cfg.settings.sender_name,
        to,
        `מייל בדיקה – ${cfg.settings.business_name}`,
        `שלום ${cfg.settings.sender_name},\n\nזהו מייל בדיקה ממערכת ה-CRM של ${cfg.settings.business_name}.\nאם קיבלת הודעה זו, הגדרות ה-SMTP תקינות!`,
      );
      return { mode, to };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new ApiError(`שליחת מייל הבדיקה נכשלה: ${msg}`, 502);
    }
  }
}
