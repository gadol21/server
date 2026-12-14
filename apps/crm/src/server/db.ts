import mysql, { type Pool, type PoolConnection, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import {
  type BusinessSettings,
  type ImportCard,
  type ImportCommitResponse,
  type ImportSkippedRow,
  type Lead,
  type LeadStatus,
  type MessageChannel,
  type MessageLogEntry,
  type MessageMode,
  type NotificationItem,
  type NotificationKind,
  type ProductConfig,
  type RuntimeConfig,
} from "../shared/types.js";
import { DEFAULT_PRODUCTS, DEFAULT_SETTINGS } from "./defaults.js";
import * as ingest from "./ingest.js";
import { addDaysIso, nowIso, todayIso, todayStamp } from "./time.js";

export class ApiError extends Error {
  readonly code: number;

  constructor(message: string, code = 400) {
    super(message);
    this.name = "ApiError";
    this.code = code;
  }
}

const SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS leads (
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
    source VARCHAR(255) NOT NULL DEFAULT '',
    INDEX idx_leads_followup (status, followup_sent_at, followup_due_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS message_log (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    lead_id BIGINT NOT NULL,
    channel VARCHAR(32) NOT NULL,
    subject VARCHAR(500) NOT NULL DEFAULT '',
    body TEXT NOT NULL,
    mode VARCHAR(32) NOT NULL,
    error TEXT NOT NULL,
    sent_at VARCHAR(32) NOT NULL,
    INDEX idx_message_log_lead (lead_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS notifications (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    lead_id BIGINT NULL,
    kind VARCHAR(32) NOT NULL,
    text TEXT NOT NULL,
    created_at VARCHAR(32) NOT NULL,
    is_read TINYINT(1) NOT NULL DEFAULT 0,
    INDEX idx_notifications_unread (is_read, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS app_settings (
    id TINYINT PRIMARY KEY,
    business_name VARCHAR(255) NOT NULL,
    sender_name VARCHAR(255) NOT NULL,
    followup_days INT NOT NULL DEFAULT 4,
    whatsapp_template TEXT NOT NULL,
    followup_subject VARCHAR(500) NOT NULL,
    followup_body TEXT NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS products (
    product_key VARCHAR(64) PRIMARY KEY,
    title VARCHAR(255) NOT NULL,
    summary TEXT NOT NULL,
    videos_json TEXT NOT NULL,
    pdf VARCHAR(1000) NOT NULL DEFAULT '',
    email_subject VARCHAR(500) NOT NULL,
    email_body TEXT NOT NULL,
    sort_order INT NOT NULL DEFAULT 0
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

interface LeadRow extends RowDataPacket {
  id: number;
  full_name: string;
  phone: string;
  email: string;
  organization: string;
  status: LeadStatus;
  product: string;
  contact_date: string | null;
  event_date: string | null;
  notes: string;
  followup_due_at: string | null;
  followup_sent_at: string | null;
  created_at: string;
  city: string;
  region: string;
  tags: string;
  source: string;
}

interface MessageLogRow extends RowDataPacket {
  id: number;
  lead_id: number;
  channel: MessageChannel;
  subject: string;
  body: string;
  mode: MessageMode;
  error: string;
  sent_at: string;
}

interface NotificationRow extends RowDataPacket {
  id: number;
  lead_id: number | null;
  kind: NotificationKind;
  text: string;
  created_at: string;
  is_read: number;
}

interface SettingsRow extends RowDataPacket {
  business_name: string;
  sender_name: string;
  followup_days: number;
  whatsapp_template: string;
  followup_subject: string;
  followup_body: string;
}

interface ProductRow extends RowDataPacket {
  product_key: string;
  title: string;
  summary: string;
  videos_json: string;
  pdf: string;
  email_subject: string;
  email_body: string;
  sort_order: number;
}

function rowToLead(row: LeadRow): Lead {
  return {
    id: Number(row.id),
    full_name: row.full_name,
    phone: row.phone,
    email: row.email,
    organization: row.organization,
    status: row.status,
    product: row.product,
    contact_date: row.contact_date,
    event_date: row.event_date,
    notes: row.notes,
    followup_due_at: row.followup_due_at,
    followup_sent_at: row.followup_sent_at,
    created_at: row.created_at,
    city: row.city,
    region: row.region,
    tags: row.tags,
    source: row.source,
  };
}

function rowToNotification(row: NotificationRow): NotificationItem {
  return {
    id: Number(row.id),
    lead_id: row.lead_id === null ? null : Number(row.lead_id),
    kind: row.kind,
    text: row.text,
    created_at: row.created_at,
    read: Boolean(row.is_read),
  };
}

function rowToMessageLog(row: MessageLogRow): MessageLogEntry {
  return {
    id: Number(row.id),
    lead_id: Number(row.lead_id),
    channel: row.channel,
    subject: row.subject,
    body: row.body,
    mode: row.mode,
    error: row.error,
    sent_at: row.sent_at,
  };
}

function rowToProduct(row: ProductRow): ProductConfig {
  let videos: string[] = [];
  try {
    const parsed = JSON.parse(row.videos_json) as unknown;
    if (Array.isArray(parsed)) {
      videos = parsed.map((v) => String(v)).filter(Boolean);
    }
  } catch {
    videos = [];
  }
  return {
    key: row.product_key,
    title: row.title,
    summary: row.summary,
    videos,
    pdf: row.pdf,
    email_subject: row.email_subject,
    email_body: row.email_body,
    sort_order: Number(row.sort_order),
  };
}

function splitTags(text: string): string[] {
  return (text || "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

export function mergeLeadChanges(lead: Lead, card: ImportCard, stamp: string): Partial<Lead> {
  const changes: Partial<Lead> = {};
  for (const field of ["email", "phone", "organization", "city", "region"] as const) {
    if (card[field] && !(lead[field] || "").trim()) {
      changes[field] = card[field];
    }
  }

  const existingNotes = lead.notes || "";
  const lines: string[] = card.notes ? [card.notes] : [];
  if (card.phone && lead.phone && ingest.phoneKey(card.phone) !== ingest.phoneKey(lead.phone)) {
    lines.push(`טלפון נוסף מהקובץ: ${card.phone}`);
  }
  if (card.email && lead.email && card.email !== ingest.emailKey(lead.email)) {
    lines.push(`אימייל נוסף מהקובץ: ${card.email}`);
  }
  if (
    card.full_name !== card.organization &&
    card.full_name &&
    ingest.normText(card.full_name) !== ingest.normText(lead.full_name)
  ) {
    lines.push(`איש קשר נוסף בקובץ: ${card.full_name}`);
  }
  if (
    card.organization &&
    lead.organization &&
    ingest.normText(card.organization) !== ingest.normText(lead.organization)
  ) {
    lines.push(`ארגון נוסף בקובץ: ${card.organization}`);
  }

  const newLines = lines.filter((line) => !existingNotes.includes(line));
  if (newLines.length > 0) {
    changes.notes = `${existingNotes ? `${existingNotes}\n` : ""}[ייבוא ${stamp}] ${newLines.join("\n")}`;
  }

  const tags = splitTags(lead.tags);
  const tag = `עודכן מקובץ חיצוני ${stamp}`;
  if (!tags.includes(tag)) {
    changes.tags = [...tags, tag].join(", ");
  }
  return changes;
}

export interface LeadCreateData {
  full_name: string;
  phone: string;
  email?: string;
  organization?: string;
  status?: LeadStatus;
  product?: string;
  contact_date?: string | null;
  event_date?: string | null;
  notes?: string;
  city?: string;
  region?: string;
  tags?: string;
}

export interface LeadUpdateData {
  full_name?: string;
  phone?: string;
  email?: string;
  organization?: string;
  status?: LeadStatus;
  product?: string;
  contact_date?: string | null;
  event_date?: string | null;
  notes?: string;
  followup_due_at?: string | null;
  city?: string;
  region?: string;
  tags?: string;
}

export class CrmStore {
  readonly pool: Pool;
  readonly tz: string;

  private constructor(pool: Pool, tz: string) {
    this.pool = pool;
    this.tz = tz;
  }

  static async connect(mysqlUrl: string, tz = "Asia/Jerusalem"): Promise<CrmStore> {
    const parsed = new URL(mysqlUrl);
    const dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));

    // Create database on first run (matching budget-tracking). If the account lacks
    // CREATE privilege and the database already exists, ignore the error.
    if (dbName) {
      const serverUrl = new URL(mysqlUrl);
      serverUrl.pathname = "/";
      let conn: mysql.Connection | undefined;
      try {
        conn = await mysql.createConnection({ uri: serverUrl.toString() });
        const escaped = dbName.replace(/`/g, "``");
        await conn.query(
          `CREATE DATABASE IF NOT EXISTS \`${escaped}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
        );
      } catch (err) {
        console.warn(`[db] skipping CREATE DATABASE ${dbName}:`, err instanceof Error ? err.message : err);
      } finally {
        if (conn) await conn.end().catch(() => {});
      }
    }

    // Small pool: the Always Free HeatWave instance is shared with budget-tracking and ai-app.
    const pool = mysql.createPool({
      uri: mysqlUrl,
      connectionLimit: 5,
      charset: "utf8mb4",
      dateStrings: true,
      enableKeepAlive: true,
      keepAliveInitialDelay: 10_000,
    });

    const store = new CrmStore(pool, tz);
    await store.initSchema();
    return store;
  }

  private async initSchema(): Promise<void> {
    for (const ddl of SCHEMA_STATEMENTS) {
      await this.pool.query(ddl);
    }

    // Seed default business settings if missing.
    const [settingsRows] = await this.pool.query<SettingsRow[]>(
      "SELECT business_name FROM app_settings WHERE id = 1",
    );
    if (settingsRows.length === 0) {
      await this.pool.execute(
        `INSERT INTO app_settings
          (id, business_name, sender_name, followup_days, whatsapp_template, followup_subject, followup_body)
         VALUES (1, ?, ?, ?, ?, ?, ?)`,
        [
          DEFAULT_SETTINGS.business_name,
          DEFAULT_SETTINGS.sender_name,
          DEFAULT_SETTINGS.followup_days,
          DEFAULT_SETTINGS.whatsapp_template,
          DEFAULT_SETTINGS.followup_subject,
          DEFAULT_SETTINGS.followup_body,
        ],
      );
    }

    // Seed default products if products table is empty.
    const [prodCount] = await this.pool.query<Array<RowDataPacket & { cnt: number }>>(
      "SELECT COUNT(*) AS cnt FROM products",
    );
    if ((prodCount[0]?.cnt ?? 0) === 0) {
      for (const p of DEFAULT_PRODUCTS) {
        await this.pool.execute(
          `INSERT INTO products
            (product_key, title, summary, videos_json, pdf, email_subject, email_body, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            p.key,
            p.title,
            p.summary,
            JSON.stringify(p.videos),
            p.pdf,
            p.email_subject,
            p.email_body,
            p.sort_order,
          ],
        );
      }
    }
  }

  async ping(): Promise<void> {
    await this.pool.query("SELECT 1");
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async withTransaction<T>(fn: (conn: PoolConnection) => Promise<T>): Promise<T> {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const res = await fn(conn);
      await conn.commit();
      return res;
    } catch (err) {
      await conn.rollback().catch(() => {});
      throw err;
    } finally {
      conn.release();
    }
  }

  // ------------------------------------------------------------------ config
  async loadRuntimeConfig(): Promise<RuntimeConfig> {
    const [settingsRows] = await this.pool.query<SettingsRow[]>(
      "SELECT business_name, sender_name, followup_days, whatsapp_template, followup_subject, followup_body FROM app_settings WHERE id = 1",
    );
    const sRow = settingsRows[0];
    const settings: BusinessSettings = sRow
      ? {
          business_name: sRow.business_name,
          sender_name: sRow.sender_name,
          followup_days: Number(sRow.followup_days),
          whatsapp_template: sRow.whatsapp_template,
          followup_subject: sRow.followup_subject,
          followup_body: sRow.followup_body,
        }
      : { ...DEFAULT_SETTINGS };

    const [prodRows] = await this.pool.query<ProductRow[]>(
      "SELECT product_key, title, summary, videos_json, pdf, email_subject, email_body, sort_order FROM products ORDER BY sort_order ASC, product_key ASC",
    );
    const products: Record<string, ProductConfig> = {};
    const productOrder: string[] = [];
    for (const row of prodRows) {
      const p = rowToProduct(row);
      products[p.key] = p;
      productOrder.push(p.key);
    }
    return { settings, products, productOrder };
  }

  async updateSettings(settings: BusinessSettings): Promise<BusinessSettings> {
    await this.pool.execute(
      `UPDATE app_settings
       SET business_name = ?, sender_name = ?, followup_days = ?,
           whatsapp_template = ?, followup_subject = ?, followup_body = ?
       WHERE id = 1`,
      [
        settings.business_name,
        settings.sender_name,
        settings.followup_days,
        settings.whatsapp_template,
        settings.followup_subject,
        settings.followup_body,
      ],
    );
    return settings;
  }

  async upsertProduct(product: ProductConfig): Promise<ProductConfig> {
    await this.pool.execute(
      `INSERT INTO products
        (product_key, title, summary, videos_json, pdf, email_subject, email_body, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
        title = VALUES(title),
        summary = VALUES(summary),
        videos_json = VALUES(videos_json),
        pdf = VALUES(pdf),
        email_subject = VALUES(email_subject),
        email_body = VALUES(email_body),
        sort_order = VALUES(sort_order)`,
      [
        product.key,
        product.title,
        product.summary,
        JSON.stringify(product.videos),
        product.pdf,
        product.email_subject,
        product.email_body,
        product.sort_order,
      ],
    );
    return product;
  }

  async deleteProduct(productKey: string): Promise<void> {
    if (productKey === ingest.GENERAL_PRODUCT) {
      throw new ApiError('לא ניתן למחוק את המוצר "כללי"', 400);
    }
    const [used] = await this.pool.query<Array<RowDataPacket & { cnt: number }>>(
      "SELECT COUNT(*) AS cnt FROM leads WHERE product = ?",
      [productKey],
    );
    if ((used[0]?.cnt ?? 0) > 0) {
      throw new ApiError("לא ניתן למחוק מוצר שמשויך ללידים קיימים", 409);
    }
    const [res] = await this.pool.execute<ResultSetHeader>("DELETE FROM products WHERE product_key = ?", [
      productKey,
    ]);
    if (res.affectedRows === 0) {
      throw new ApiError("המוצר לא נמצא", 404);
    }
  }

  // ------------------------------------------------------------------- leads
  async listLeads(): Promise<Lead[]> {
    const [rows] = await this.pool.query<LeadRow[]>("SELECT * FROM leads ORDER BY id DESC");
    return rows.map(rowToLead);
  }

  async listUnreadNotifications(): Promise<NotificationItem[]> {
    const [rows] = await this.pool.query<NotificationRow[]>(
      "SELECT * FROM notifications WHERE is_read = 0 ORDER BY id DESC",
    );
    return rows.map(rowToNotification);
  }

  async getLead(leadId: number, conn?: PoolConnection): Promise<Lead> {
    const q = conn ?? this.pool;
    const [rows] = await q.query<LeadRow[]>("SELECT * FROM leads WHERE id = ?", [leadId]);
    const row = rows[0];
    if (!row) throw new ApiError("הליד לא נמצא", 404);
    return rowToLead(row);
  }

  async startTimer(leadId: number, followupDays: number, conn?: PoolConnection): Promise<void> {
    const q = conn ?? this.pool;
    const due = addDaysIso(followupDays, new Date(), this.tz);
    await q.execute("UPDATE leads SET followup_due_at = ?, followup_sent_at = NULL WHERE id = ?", [
      due,
      leadId,
    ]);
  }

  async changeStatus(
    leadId: number,
    newStatus: LeadStatus,
    followupDays: number,
    conn?: PoolConnection,
  ): Promise<void> {
    const q = conn ?? this.pool;
    const current = await this.getLead(leadId, conn);
    await q.execute("UPDATE leads SET status = ? WHERE id = ?", [newStatus, leadId]);
    if (newStatus === "offer_sent" && current.status !== "offer_sent") {
      await this.startTimer(leadId, followupDays, conn);
    } else if (newStatus !== "offer_sent") {
      await q.execute("UPDATE leads SET followup_due_at = NULL WHERE id = ?", [leadId]);
    }
  }

  async createLead(data: LeadCreateData, cfg: RuntimeConfig): Promise<Lead> {
    const product = data.product || cfg.productOrder[0] || ingest.GENERAL_PRODUCT;
    if (!(product in cfg.products)) {
      throw new ApiError("סוג מוצר לא חוקי");
    }
    const contactDate = data.contact_date || todayIso(this.tz);
    const desiredStatus: LeadStatus = data.status ?? "new";

    return this.withTransaction(async (conn) => {
      const [res] = await conn.execute<ResultSetHeader>(
        `INSERT INTO leads
          (full_name, phone, email, organization, status, product, contact_date, event_date,
           notes, city, region, tags, source, created_at)
         VALUES (?, ?, ?, ?, 'new', ?, ?, ?, ?, ?, ?, ?, '', ?)`,
        [
          data.full_name,
          data.phone,
          data.email ?? "",
          data.organization ?? "",
          product,
          contactDate,
          data.event_date || null,
          data.notes ?? "",
          data.city ?? "",
          data.region ?? "",
          data.tags ?? "",
          nowIso(this.tz),
        ],
      );
      const id = Number(res.insertId);
      if (desiredStatus !== "new") {
        await this.changeStatus(id, desiredStatus, cfg.settings.followup_days, conn);
      }
      return this.getLead(id, conn);
    });
  }

  async updateLead(leadId: number, data: LeadUpdateData, cfg: RuntimeConfig): Promise<Lead> {
    if (data.product !== undefined && !(data.product in cfg.products)) {
      throw new ApiError("סוג מוצר לא חוקי");
    }
    return this.withTransaction(async (conn) => {
      await this.getLead(leadId, conn);

      const updates: string[] = [];
      const values: Array<string | number | null> = [];
      const columnMap: Array<keyof Omit<LeadUpdateData, "status">> = [
        "full_name",
        "phone",
        "email",
        "organization",
        "product",
        "contact_date",
        "event_date",
        "notes",
        "followup_due_at",
        "city",
        "region",
        "tags",
      ];
      for (const col of columnMap) {
        if (col in data && data[col] !== undefined) {
          updates.push(`${col} = ?`);
          const val = data[col] ?? null;
          values.push(
            (col === "followup_due_at" || col === "event_date" || col === "contact_date") && val === ""
              ? null
              : val,
          );
        }
      }
      if (updates.length > 0) {
        await conn.execute(`UPDATE leads SET ${updates.join(", ")} WHERE id = ?`, [...values, leadId]);
      }
      if (data.status !== undefined) {
        await this.changeStatus(leadId, data.status, cfg.settings.followup_days, conn);
      }
      return this.getLead(leadId, conn);
    });
  }

  async deleteLead(leadId: number): Promise<void> {
    await this.withTransaction(async (conn) => {
      await this.getLead(leadId, conn);
      await conn.execute("DELETE FROM leads WHERE id = ?", [leadId]);
      await conn.execute("DELETE FROM message_log WHERE lead_id = ?", [leadId]);
    });
  }

  async logMessage(
    leadId: number,
    channel: MessageChannel,
    subject: string,
    body: string,
    mode: MessageMode,
    error = "",
    conn?: PoolConnection,
  ): Promise<void> {
    const q = conn ?? this.pool;
    await q.execute(
      "INSERT INTO message_log (lead_id, channel, subject, body, mode, error, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [leadId, channel, subject, body, mode, error, nowIso(this.tz)],
    );
  }

  async getMessageLog(leadId: number): Promise<MessageLogEntry[]> {
    const [rows] = await this.pool.query<MessageLogRow[]>(
      "SELECT * FROM message_log WHERE lead_id = ? ORDER BY id DESC",
      [leadId],
    );
    return rows.map(rowToMessageLog);
  }

  async notify(
    leadId: number | null,
    kind: NotificationKind,
    text: string,
    conn?: PoolConnection,
  ): Promise<void> {
    const q = conn ?? this.pool;
    await q.execute(
      "INSERT INTO notifications (lead_id, kind, text, created_at, is_read) VALUES (?, ?, ?, ?, 0)",
      [leadId, kind, text, nowIso(this.tz)],
    );
  }

  async markNotificationRead(id?: number): Promise<void> {
    if (id !== undefined) {
      await this.pool.execute("UPDATE notifications SET is_read = 1 WHERE id = ?", [id]);
    } else {
      await this.pool.execute("UPDATE notifications SET is_read = 1");
    }
  }

  async listDueFollowups(): Promise<Lead[]> {
    const [rows] = await this.pool.query<LeadRow[]>(
      `SELECT * FROM leads
       WHERE status = 'offer_sent'
         AND followup_sent_at IS NULL
         AND followup_due_at IS NOT NULL
         AND followup_due_at <= ?`,
      [nowIso(this.tz)],
    );
    return rows.map(rowToLead);
  }

  async markFollowupComplete(leadId: number, conn?: PoolConnection): Promise<void> {
    const q = conn ?? this.pool;
    await q.execute("UPDATE leads SET followup_sent_at = ?, status = 'followup' WHERE id = ?", [
      nowIso(this.tz),
      leadId,
    ]);
  }

  async postponeFollowup(leadId: number, dueIso: string, conn?: PoolConnection): Promise<void> {
    const q = conn ?? this.pool;
    await q.execute("UPDATE leads SET followup_due_at = ? WHERE id = ?", [dueIso, leadId]);
  }

  // ------------------------------------------------------------------ import
  async commitImport(
    analyses: ingest.TableAnalysis[],
    source: string,
    cfg: RuntimeConfig,
  ): Promise<ImportCommitResponse> {
    const stamp = todayStamp(this.tz);
    const cards: ImportCard[] = [];
    const skipped: ImportSkippedRow[] = [];
    for (const analysis of analyses) {
      const [c, s] = ingest.buildCards(analysis);
      cards.push(...c);
      for (const item of s) {
        skipped.push({ ...item, table: analysis.name });
      }
    }

    const result: ImportCommitResponse = {
      created: 0,
      updated: 0,
      unchanged: 0,
      needs_review: 0,
      skipped,
      warnings: cards.filter((c) => c.warnings.length > 0).length,
      by_product: {},
    };

    return this.withTransaction(async (conn) => {
      const byPhone = new Map<string, number>();
      const byEmail = new Map<string, number>();
      const byName = new Map<string, number>();

      const index = (lead: Pick<Lead, "id" | "phone" | "email" | "full_name" | "organization">): void => {
        const pk = ingest.phoneKey(lead.phone);
        if (pk && !byPhone.has(pk)) byPhone.set(pk, lead.id);
        const ek = ingest.emailKey(lead.email);
        if (ek && !byEmail.has(ek)) byEmail.set(ek, lead.id);
        const nk = ingest.nameOrgKey(lead.full_name, lead.organization);
        if (!byName.has(nk)) byName.set(nk, lead.id);
      };

      const [existingRows] = await conn.query<LeadRow[]>("SELECT * FROM leads");
      for (const row of existingRows) {
        index(rowToLead(row));
      }

      for (const card of cards) {
        let foundId = card.phone ? byPhone.get(ingest.phoneKey(card.phone)) : undefined;
        if (!foundId && card.email) {
          foundId = byEmail.get(ingest.emailKey(card.email));
        }
        if (!foundId && !card.phone && !card.email) {
          foundId = byName.get(ingest.nameOrgKey(card.full_name, card.organization));
        }

        if (foundId !== undefined) {
          const lead = await this.getLead(foundId, conn);
          const changes = mergeLeadChanges(lead, card, stamp);
          const entries = Object.entries(changes).filter(
            (entry): entry is [string, string | number | null] => entry[1] !== undefined,
          );
          if (entries.length > 0) {
            const sets = entries.map(([k]) => `${k} = ?`).join(", ");
            const params: Array<string | number | null> = [...entries.map(([, v]) => v), foundId];
            await conn.execute(`UPDATE leads SET ${sets} WHERE id = ?`, params);
            index({ ...lead, ...changes });
            result.updated += 1;
          } else {
            result.unchanged += 1;
          }
          continue;
        }

        const productKey =
          card.product in cfg.products
            ? card.product
            : ingest.GENERAL_PRODUCT in cfg.products
              ? ingest.GENERAL_PRODUCT
              : (cfg.productOrder[0] ?? card.product);
        const tags = [`יובא מקובץ ${stamp}`, ...(card.needs_review ? ["דרוש סיווג ידני"] : [])];
        const [ins] = await conn.execute<ResultSetHeader>(
          `INSERT INTO leads
            (full_name, phone, email, organization, status, product, notes, city, region, tags, source, created_at)
           VALUES (?, ?, ?, ?, 'imported', ?, ?, ?, ?, ?, ?, ?)`,
          [
            card.full_name,
            card.phone,
            card.email,
            card.organization,
            productKey,
            card.notes,
            card.city,
            card.region,
            tags.join(", "),
            source,
            nowIso(this.tz),
          ],
        );
        index({
          id: Number(ins.insertId),
          phone: card.phone,
          email: card.email,
          full_name: card.full_name,
          organization: card.organization,
        });
        result.created += 1;
        if (card.needs_review) result.needs_review += 1;
        const title = cfg.products[productKey]?.title ?? productKey;
        result.by_product[title] = (result.by_product[title] ?? 0) + 1;
      }

      return result;
    });
  }
}
