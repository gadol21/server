import mysql, { type Pool, type PoolConnection, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import {
  type BusinessSettings,
  type Customer,
  type CustomerStatus,
  type ImportCard,
  type ImportCommitResponse,
  type ImportSkippedRow,
  type MessageChannel,
  type MessageLogEntry,
  type MessageMode,
  type NotificationItem,
  type NotificationKind,
  type ProductConfig,
  type RuntimeConfig,
  type StatusConfig,
} from "../shared/types.js";
import { DEFAULT_PRODUCTS, DEFAULT_SETTINGS, DEFAULT_STATUSES } from "./defaults.js";
import * as ingest from "./ingest.js";
import { addDaysIso, nowIso, todayStamp } from "./time.js";

export class ApiError extends Error {
  readonly code: number;

  constructor(message: string, code = 400) {
    super(message);
    this.name = "ApiError";
    this.code = code;
  }
}

// Physical MySQL table `leads` and foreign-key columns `lead_id` are kept as-is
// for non-destructive backwards compatibility with the live production database and safe rollbacks.
const SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS leads (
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
    notes TEXT NOT NULL,
    followup_due_at VARCHAR(32) NULL,
    followup_sent_at VARCHAR(32) NULL,
    created_at VARCHAR(32) NOT NULL,
    tags VARCHAR(500) NOT NULL DEFAULT '',
    source VARCHAR(255) NOT NULL DEFAULT '',
    INDEX idx_leads_followup (followup_sent_at, followup_due_at),
    INDEX idx_leads_next_contact (next_contact_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS statuses (
    status_key VARCHAR(64) PRIMARY KEY,
    label VARCHAR(120) NOT NULL,
    sort_order INT NOT NULL DEFAULT 0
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

interface CustomerRow extends RowDataPacket {
  id: number;
  full_name: string;
  id_number?: string;
  phone: string;
  email: string;
  address?: string;
  city: string;
  region: string;
  organization: string;
  status: CustomerStatus;
  products_json?: string;
  next_contact_date?: string | null;
  notes: string;
  followup_due_at: string | null;
  followup_sent_at: string | null;
  created_at: string;
  tags: string;
  source: string;
}

interface StatusRow extends RowDataPacket {
  status_key: string;
  label: string;
  sort_order: number;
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

function parseProductsJson(raw: string | undefined | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return Array.from(new Set(parsed.map((v) => String(v).trim()).filter(Boolean)));
    }
  } catch {
    // ignore malformed JSON
  }
  return [];
}

/** Replaces legacy combined `band_duo` product key with separate `band` and `duo` keys (deduplicated). */
export function splitLegacyBandDuoProducts(products: readonly string[]): string[] {
  return Array.from(new Set(products.flatMap((key) => (key === "band_duo" ? ["band", "duo"] : [key]))));
}

function rowToCustomer(row: CustomerRow): Customer {
  return {
    id: Number(row.id),
    full_name: row.full_name,
    id_number: row.id_number ?? "",
    phone: row.phone,
    email: row.email,
    address: row.address ?? "",
    city: row.city,
    region: row.region,
    organization: row.organization,
    status: row.status,
    products: parseProductsJson(row.products_json),
    next_contact_date: row.next_contact_date ?? null,
    notes: row.notes,
    followup_due_at: row.followup_due_at,
    followup_sent_at: row.followup_sent_at,
    created_at: row.created_at,
    tags: row.tags,
    source: row.source,
  };
}

function rowToStatus(row: StatusRow): StatusConfig {
  return {
    key: row.status_key,
    label: row.label,
    sort_order: Number(row.sort_order),
  };
}

function rowToNotification(row: NotificationRow): NotificationItem {
  return {
    id: Number(row.id),
    customer_id: row.lead_id === null ? null : Number(row.lead_id),
    kind: row.kind,
    text: row.text,
    created_at: row.created_at,
    read: Boolean(row.is_read),
  };
}

function rowToMessageLog(row: MessageLogRow): MessageLogEntry {
  return {
    id: Number(row.id),
    customer_id: Number(row.lead_id),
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

export function mergeCustomerChanges(customer: Customer, card: ImportCard, stamp: string): Partial<Customer> {
  const changes: Partial<Customer> = {};
  for (const field of ["email", "phone", "organization", "city", "region"] as const) {
    if (card[field] && !(customer[field] || "").trim()) {
      changes[field] = card[field];
    }
  }

  const existingNotes = customer.notes || "";
  const lines: string[] = card.notes ? [card.notes] : [];
  if (card.phone && customer.phone && ingest.phoneKey(card.phone) !== ingest.phoneKey(customer.phone)) {
    lines.push(`טלפון נוסף מהקובץ: ${card.phone}`);
  }
  if (card.email && customer.email && card.email !== ingest.emailKey(customer.email)) {
    lines.push(`אימייל נוסף מהקובץ: ${card.email}`);
  }
  if (
    card.full_name !== card.organization &&
    card.full_name &&
    ingest.normText(card.full_name) !== ingest.normText(customer.full_name)
  ) {
    lines.push(`איש קשר נוסף בקובץ: ${card.full_name}`);
  }
  if (
    card.organization &&
    customer.organization &&
    ingest.normText(card.organization) !== ingest.normText(customer.organization)
  ) {
    lines.push(`ארגון נוסף בקובץ: ${card.organization}`);
  }

  const newLines = lines.filter((line) => !existingNotes.includes(line));
  if (newLines.length > 0) {
    changes.notes = `${existingNotes ? `${existingNotes}\n` : ""}[ייבוא ${stamp}] ${newLines.join("\n")}`;
  }

  const tags = splitTags(customer.tags);
  const tag = `עודכן מקובץ חיצוני ${stamp}`;
  if (!tags.includes(tag)) {
    changes.tags = [...tags, tag].join(", ");
  }
  return changes;
}

export interface CustomerCreateData {
  full_name: string;
  id_number?: string;
  phone?: string;
  email?: string;
  address?: string;
  city?: string;
  region?: string;
  organization?: string;
  status?: CustomerStatus;
  products?: string[];
  next_contact_date?: string | null;
  notes?: string;
  tags?: string;
}

export interface CustomerUpdateData {
  full_name?: string;
  id_number?: string;
  phone?: string;
  email?: string;
  address?: string;
  city?: string;
  region?: string;
  organization?: string;
  status?: CustomerStatus;
  products?: string[];
  next_contact_date?: string | null;
  notes?: string;
  followup_due_at?: string | null;
  tags?: string;
}

function defaultStatusKey(cfg: RuntimeConfig): string {
  if ("new" in cfg.statuses) return "new";
  return cfg.statusOrder[0] ?? "";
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

  private async ensureCustomerColumns(): Promise<void> {
    const [cols] = await this.pool.query<Array<RowDataPacket & { COLUMN_NAME: string }>>(
      `SELECT COLUMN_NAME
       FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads'`,
    );
    const existing = new Set(cols.map((c) => c.COLUMN_NAME.toLowerCase()));

    const additions: Array<[string, string]> = [
      ["id_number", "ALTER TABLE leads ADD COLUMN id_number VARCHAR(64) NOT NULL DEFAULT '' AFTER full_name"],
      ["address", "ALTER TABLE leads ADD COLUMN address VARCHAR(255) NOT NULL DEFAULT '' AFTER email"],
      ["next_contact_date", "ALTER TABLE leads ADD COLUMN next_contact_date VARCHAR(20) NULL"],
    ];
    for (const [col, sql] of additions) {
      if (!existing.has(col)) {
        await this.pool.query(sql);
      }
    }
    if (!existing.has("products_json")) {
      await this.pool.query("ALTER TABLE leads ADD COLUMN products_json TEXT NULL");
      await this.pool.query("UPDATE leads SET products_json = '[]' WHERE products_json IS NULL");
      await this.pool.query("ALTER TABLE leads MODIFY COLUMN products_json TEXT NOT NULL");
    }
    if (existing.has("product")) {
      await this.pool.query("ALTER TABLE leads MODIFY COLUMN product VARCHAR(64) NOT NULL DEFAULT ''");
    }
    await this.pool.query("ALTER TABLE leads MODIFY COLUMN status VARCHAR(64) NOT NULL DEFAULT 'new'");
  }

  /**
   * Idempotently splits the legacy combined `band_duo` product into separate `band`
   * ("הופעת להקה") and `duo` ("הופעת דואו") products and migrates any customer assignments.
   */
  private async migrateSplitBandDuoProduct(): Promise<void> {
    const [probe] = await this.pool.query<Array<RowDataPacket & { product_key: string }>>(
      "SELECT product_key FROM products WHERE product_key = 'band_duo'",
    );
    if (probe.length === 0) return;

    const bandDefault = DEFAULT_PRODUCTS.find((p) => p.key === "band");
    const duoDefault = DEFAULT_PRODUCTS.find((p) => p.key === "duo");
    if (!bandDefault || !duoDefault) return;

    const updatedCustomers = await this.withTransaction(async (conn) => {
      const [rows] = await conn.query<ProductRow[]>(
        `SELECT product_key, title, summary, videos_json, pdf, email_subject, email_body, sort_order
         FROM products
         WHERE product_key = 'band_duo'
         FOR UPDATE`,
      );
      const legacyRow = rows[0];
      if (!legacyRow) return 0;

      const legacy = rowToProduct(legacyRow);
      const [existingNew] = await conn.query<Array<RowDataPacket & { product_key: string }>>(
        "SELECT product_key FROM products WHERE product_key IN ('band', 'duo')",
      );
      const existingKeys = new Set(existingNew.map((r) => r.product_key));

      if (!existingKeys.has("duo")) {
        await conn.execute(
          "UPDATE products SET sort_order = sort_order + 1 WHERE sort_order > ? AND product_key NOT IN ('band', 'duo')",
          [legacy.sort_order],
        );
      }

      const hasDefaultVideos =
        legacy.videos.length === 1 && legacy.videos[0] === "https://example.com/video-band";
      const hasDefaultPdf = legacy.pdf === "https://example.com/band-duo.pdf";

      const toInsert: ProductConfig[] = [];
      if (!existingKeys.has("band")) {
        toInsert.push({
          ...bandDefault,
          videos: hasDefaultVideos ? bandDefault.videos : legacy.videos,
          pdf: hasDefaultPdf ? bandDefault.pdf : legacy.pdf,
          sort_order: legacy.sort_order,
        });
      }
      if (!existingKeys.has("duo")) {
        toInsert.push({
          ...duoDefault,
          videos: hasDefaultVideos ? duoDefault.videos : legacy.videos,
          pdf: hasDefaultPdf ? duoDefault.pdf : legacy.pdf,
          sort_order: legacy.sort_order + 1,
        });
      }

      for (const p of toInsert) {
        await conn.execute(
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

      const [customerRows] = await conn.query<Array<RowDataPacket & { id: number; products_json: string }>>(
        "SELECT id, products_json FROM leads WHERE products_json LIKE '%band_duo%'",
      );
      let migratedCount = 0;
      for (const row of customerRows) {
        const current = parseProductsJson(row.products_json);
        if (!current.includes("band_duo")) continue;
        const migrated = splitLegacyBandDuoProducts(current);
        await conn.execute("UPDATE leads SET products_json = ? WHERE id = ?", [
          JSON.stringify(migrated),
          row.id,
        ]);
        migratedCount += 1;
      }

      await conn.execute("DELETE FROM products WHERE product_key = 'band_duo'");
      return migratedCount;
    });

    console.log(
      `[db] split legacy product band_duo into band and duo (migrated ${updatedCustomers} customer${updatedCustomers === 1 ? "" : "s"})`,
    );
  }

  private async initSchema(): Promise<void> {
    for (const ddl of SCHEMA_STATEMENTS) {
      await this.pool.query(ddl);
    }
    await this.ensureCustomerColumns();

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

    // Seed default statuses if statuses table is empty.
    const [statusCount] = await this.pool.query<Array<RowDataPacket & { cnt: number }>>(
      "SELECT COUNT(*) AS cnt FROM statuses",
    );
    if ((statusCount[0]?.cnt ?? 0) === 0) {
      for (const s of DEFAULT_STATUSES) {
        await this.pool.execute(
          `INSERT INTO statuses (status_key, label, sort_order) VALUES (?, ?, ?)`,
          [s.key, s.label, s.sort_order],
        );
      }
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
    } else {
      await this.migrateSplitBandDuoProduct();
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

    const [statusRows] = await this.pool.query<StatusRow[]>(
      "SELECT status_key, label, sort_order FROM statuses ORDER BY sort_order ASC, status_key ASC",
    );
    const statuses: Record<string, StatusConfig> = {};
    const statusOrder: string[] = [];
    for (const row of statusRows) {
      const s = rowToStatus(row);
      statuses[s.key] = s;
      statusOrder.push(s.key);
    }

    return { settings, products, productOrder, statuses, statusOrder };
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

  async upsertStatus(status: StatusConfig): Promise<StatusConfig> {
    await this.pool.execute(
      `INSERT INTO statuses (status_key, label, sort_order)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE
         label = VALUES(label),
         sort_order = VALUES(sort_order)`,
      [status.key, status.label, status.sort_order],
    );
    return status;
  }

  async deleteStatus(statusKey: string): Promise<void> {
    const [totalRows] = await this.pool.query<Array<RowDataPacket & { cnt: number }>>(
      "SELECT COUNT(*) AS cnt FROM statuses",
    );
    if ((totalRows[0]?.cnt ?? 0) <= 1) {
      throw new ApiError("חייב להישאר לפחות סטטוס אחד במערכת", 400);
    }
    const [used] = await this.pool.query<Array<RowDataPacket & { cnt: number }>>(
      "SELECT COUNT(*) AS cnt FROM leads WHERE status = ?",
      [statusKey],
    );
    if ((used[0]?.cnt ?? 0) > 0) {
      throw new ApiError("לא ניתן למחוק סטטוס שמשויך ללקוחות קיימים", 409);
    }
    const [res] = await this.pool.execute<ResultSetHeader>("DELETE FROM statuses WHERE status_key = ?", [
      statusKey,
    ]);
    if (res.affectedRows === 0) {
      throw new ApiError("הסטטוס לא נמצא", 404);
    }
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
    const [customerRows] = await this.pool.query<Array<RowDataPacket & { products_json: string }>>(
      "SELECT products_json FROM leads",
    );
    const inUse = customerRows.some((row) => parseProductsJson(row.products_json).includes(productKey));
    if (inUse) {
      throw new ApiError("לא ניתן למחוק מוצר שמשויך ללקוחות קיימים", 409);
    }
    const [res] = await this.pool.execute<ResultSetHeader>("DELETE FROM products WHERE product_key = ?", [
      productKey,
    ]);
    if (res.affectedRows === 0) {
      throw new ApiError("המוצר לא נמצא", 404);
    }
  }

  // --------------------------------------------------------------- customers
  async listCustomers(): Promise<Customer[]> {
    const [rows] = await this.pool.query<CustomerRow[]>("SELECT * FROM leads ORDER BY id DESC");
    return rows.map(rowToCustomer);
  }

  async listUnreadNotifications(): Promise<NotificationItem[]> {
    const [rows] = await this.pool.query<NotificationRow[]>(
      "SELECT * FROM notifications WHERE is_read = 0 ORDER BY id DESC",
    );
    return rows.map(rowToNotification);
  }

  async getCustomer(customerId: number, conn?: PoolConnection): Promise<Customer> {
    const q = conn ?? this.pool;
    const [rows] = await q.query<CustomerRow[]>("SELECT * FROM leads WHERE id = ?", [customerId]);
    const row = rows[0];
    if (!row) throw new ApiError("הלקוח לא נמצא", 404);
    return rowToCustomer(row);
  }

  async startTimer(customerId: number, followupDays: number, conn?: PoolConnection): Promise<void> {
    const q = conn ?? this.pool;
    const due = addDaysIso(followupDays, new Date(), this.tz);
    await q.execute("UPDATE leads SET followup_due_at = ?, followup_sent_at = NULL WHERE id = ?", [
      due,
      customerId,
    ]);
  }

  private validateProducts(products: string[] | undefined, cfg: RuntimeConfig): string[] {
    const list = Array.from(new Set((products ?? []).map((p) => p.trim()).filter(Boolean)));
    for (const p of list) {
      if (!(p in cfg.products)) {
        throw new ApiError("סוג מוצר לא חוקי");
      }
    }
    return list;
  }

  private validateStatus(status: string | undefined, cfg: RuntimeConfig): string {
    const chosen = (status ?? "").trim() || defaultStatusKey(cfg);
    if (chosen && !(chosen in cfg.statuses)) {
      throw new ApiError("סטטוס לא חוקי");
    }
    return chosen;
  }

  async createCustomer(data: CustomerCreateData, cfg: RuntimeConfig): Promise<Customer> {
    const products = this.validateProducts(data.products, cfg);
    const status = this.validateStatus(data.status, cfg);

    return this.withTransaction(async (conn) => {
      const [res] = await conn.execute<ResultSetHeader>(
        `INSERT INTO leads
          (full_name, id_number, phone, email, address, city, region, organization,
           status, products_json, next_contact_date,
           notes, tags, source, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)`,
        [
          data.full_name,
          data.id_number ?? "",
          data.phone ?? "",
          data.email ?? "",
          data.address ?? "",
          data.city ?? "",
          data.region ?? "",
          data.organization ?? "",
          status,
          JSON.stringify(products),
          data.next_contact_date || null,
          data.notes ?? "",
          data.tags ?? "",
          nowIso(this.tz),
        ],
      );
      const id = Number(res.insertId);
      return this.getCustomer(id, conn);
    });
  }

  async updateCustomer(customerId: number, data: CustomerUpdateData, cfg: RuntimeConfig): Promise<Customer> {
    let validatedProducts: string[] | undefined;
    if (data.products !== undefined) {
      validatedProducts = this.validateProducts(data.products, cfg);
    }
    let validatedStatus: string | undefined;
    if (data.status !== undefined) {
      validatedStatus = this.validateStatus(data.status, cfg);
    }

    return this.withTransaction(async (conn) => {
      await this.getCustomer(customerId, conn);

      const updates: string[] = [];
      const values: Array<string | number | null> = [];
      const columnMap: Array<keyof Omit<CustomerUpdateData, "products" | "status">> = [
        "full_name",
        "id_number",
        "phone",
        "email",
        "address",
        "city",
        "region",
        "organization",
        "next_contact_date",
        "notes",
        "followup_due_at",
        "tags",
      ];
      for (const col of columnMap) {
        if (col in data && data[col] !== undefined) {
          updates.push(`${col} = ?`);
          const val = data[col] ?? null;
          values.push(
            (col === "followup_due_at" || col === "next_contact_date") && val === "" ? null : val,
          );
        }
      }
      if (validatedProducts !== undefined) {
        updates.push("products_json = ?");
        values.push(JSON.stringify(validatedProducts));
      }
      if (validatedStatus !== undefined) {
        updates.push("status = ?");
        values.push(validatedStatus);
      }
      if (updates.length > 0) {
        await conn.execute(`UPDATE leads SET ${updates.join(", ")} WHERE id = ?`, [...values, customerId]);
      }
      return this.getCustomer(customerId, conn);
    });
  }

  async deleteCustomer(customerId: number): Promise<void> {
    await this.withTransaction(async (conn) => {
      await this.getCustomer(customerId, conn);
      await conn.execute("DELETE FROM leads WHERE id = ?", [customerId]);
      await conn.execute("DELETE FROM message_log WHERE lead_id = ?", [customerId]);
    });
  }

  async logMessage(
    customerId: number,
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
      [customerId, channel, subject, body, mode, error, nowIso(this.tz)],
    );
  }

  async getMessageLog(customerId: number): Promise<MessageLogEntry[]> {
    const [rows] = await this.pool.query<MessageLogRow[]>(
      "SELECT * FROM message_log WHERE lead_id = ? ORDER BY id DESC",
      [customerId],
    );
    return rows.map(rowToMessageLog);
  }

  async notify(
    customerId: number | null,
    kind: NotificationKind,
    text: string,
    conn?: PoolConnection,
  ): Promise<void> {
    const q = conn ?? this.pool;
    await q.execute(
      "INSERT INTO notifications (lead_id, kind, text, created_at, is_read) VALUES (?, ?, ?, ?, 0)",
      [customerId, kind, text, nowIso(this.tz)],
    );
  }

  async markNotificationRead(id?: number): Promise<void> {
    if (id !== undefined) {
      await this.pool.execute("UPDATE notifications SET is_read = 1 WHERE id = ?", [id]);
    } else {
      await this.pool.execute("UPDATE notifications SET is_read = 1");
    }
  }

  async listDueFollowups(): Promise<Customer[]> {
    const [rows] = await this.pool.query<CustomerRow[]>(
      `SELECT * FROM leads
       WHERE followup_sent_at IS NULL
         AND followup_due_at IS NOT NULL
         AND followup_due_at <= ?`,
      [nowIso(this.tz)],
    );
    return rows.map(rowToCustomer);
  }

  async markFollowupComplete(customerId: number, conn?: PoolConnection): Promise<void> {
    const q = conn ?? this.pool;
    await q.execute("UPDATE leads SET followup_sent_at = ? WHERE id = ?", [nowIso(this.tz), customerId]);
  }

  async postponeFollowup(customerId: number, dueIso: string, conn?: PoolConnection): Promise<void> {
    const q = conn ?? this.pool;
    await q.execute("UPDATE leads SET followup_due_at = ? WHERE id = ?", [dueIso, customerId]);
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

    const importStatus = defaultStatusKey(cfg);

    return this.withTransaction(async (conn) => {
      const byPhone = new Map<string, number>();
      const byEmail = new Map<string, number>();
      const byName = new Map<string, number>();

      const index = (customer: Pick<Customer, "id" | "phone" | "email" | "full_name" | "organization">): void => {
        const pk = ingest.phoneKey(customer.phone);
        if (pk && !byPhone.has(pk)) byPhone.set(pk, customer.id);
        const ek = ingest.emailKey(customer.email);
        if (ek && !byEmail.has(ek)) byEmail.set(ek, customer.id);
        const nk = ingest.nameOrgKey(customer.full_name, customer.organization);
        if (!byName.has(nk)) byName.set(nk, customer.id);
      };

      const [existingRows] = await conn.query<CustomerRow[]>("SELECT * FROM leads");
      for (const row of existingRows) {
        index(rowToCustomer(row));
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
          const customer = await this.getCustomer(foundId, conn);
          const changes = mergeCustomerChanges(customer, card, stamp);
          const entries = Object.entries(changes).filter(
            (entry): entry is [string, string | number | null] => entry[1] !== undefined,
          );
          if (entries.length > 0) {
            const sets = entries.map(([k]) => `${k} = ?`).join(", ");
            const params: Array<string | number | null> = [...entries.map(([, v]) => v), foundId];
            await conn.execute(`UPDATE leads SET ${sets} WHERE id = ?`, params);
            index({ ...customer, ...changes });
            result.updated += 1;
          } else {
            result.unchanged += 1;
          }
          continue;
        }

        const matchedProduct = !card.needs_review && card.product in cfg.products ? card.product : null;
        const products = matchedProduct ? [matchedProduct] : [];
        const tags = [`יובא מקובץ ${stamp}`, ...(card.needs_review ? ["דרוש סיווג ידני"] : [])];
        const [ins] = await conn.execute<ResultSetHeader>(
          `INSERT INTO leads
            (full_name, id_number, phone, email, address, city, region, organization,
             status, products_json, notes, tags, source, created_at)
           VALUES (?, '', ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            card.full_name,
            card.phone,
            card.email,
            card.city,
            card.region,
            card.organization,
            importStatus,
            JSON.stringify(products),
            card.notes,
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
        const title = matchedProduct ? (cfg.products[matchedProduct]?.title ?? matchedProduct) : "ללא מוצר";
        result.by_product[title] = (result.by_product[title] ?? 0) + 1;
      }

      return result;
    });
  }
}
