import mysql, { type Pool, type PoolConnection, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import {
  isManualActivityKind,
  type ActivityKind,
  type BusinessSettings,
  type Customer,
  type CustomerActivity,
  type CustomerStatus,
  type ImportCard,
  type ImportCommitResponse,
  type ImportSkippedRow,
  type ManualActivityKind,
  type MessageChannel,
  type MessageLogEntry,
  type MessageMode,
  type NotificationItem,
  type NotificationKind,
  type Performance,
  type PerformanceStatus,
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
    role VARCHAR(120) NOT NULL DEFAULT '',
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
  `CREATE TABLE IF NOT EXISTS customer_activities (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    lead_id BIGINT NOT NULL,
    kind VARCHAR(32) NOT NULL,
    content TEXT NOT NULL,
    amount_ils DECIMAL(12, 2) NULL,
    metadata_json TEXT NOT NULL,
    created_at VARCHAR(32) NOT NULL,
    updated_at VARCHAR(32) NULL,
    INDEX idx_activities_lead_created (lead_id, created_at)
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
  `CREATE TABLE IF NOT EXISTS performances (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    lead_id BIGINT NOT NULL,
    product_key VARCHAR(64) NULL,
    event_date VARCHAR(20) NOT NULL,
    event_time VARCHAR(10) NULL,
    duration_minutes INT NOT NULL DEFAULT 60,
    location VARCHAR(255) NOT NULL DEFAULT '',
    price_ils DECIMAL(12, 2) NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'scheduled',
    notes TEXT NOT NULL,
    google_event_id VARCHAR(255) NULL,
    google_synced_at VARCHAR(32) NULL,
    reminder_sent_at VARCHAR(32) NULL,
    thank_you_sent_at VARCHAR(32) NULL,
    skip_automations TINYINT(1) NOT NULL DEFAULT 0,
    created_at VARCHAR(32) NOT NULL,
    updated_at VARCHAR(32) NULL,
    INDEX idx_performances_date (event_date, event_time),
    INDEX idx_performances_lead_date (lead_id, event_date),
    INDEX idx_performances_status_date (status, event_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

interface CustomerRow extends RowDataPacket {
  id: number;
  full_name: string;
  role?: string;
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

interface ActivityRow extends RowDataPacket {
  id: number;
  lead_id: number;
  kind: ActivityKind;
  content: string;
  amount_ils: string | number | null;
  metadata_json: string;
  created_at: string;
  updated_at: string | null;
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

interface PerformanceRow extends RowDataPacket {
  id: number;
  lead_id: number;
  customer_name: string;
  customer_organization: string;
  customer_phone: string;
  product_key: string | null;
  event_date: string;
  event_time: string | null;
  duration_minutes: number;
  location: string;
  price_ils: string | number | null;
  status: PerformanceStatus;
  notes: string;
  google_event_id: string | null;
  google_synced_at: string | null;
  reminder_sent_at: string | null;
  thank_you_sent_at: string | null;
  skip_automations: number;
  created_at: string;
  updated_at: string | null;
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

function parseMetadataJson(raw: string | undefined | null): Record<string, string | null> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const out: Record<string, string | null> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        out[k] = v === null || v === undefined ? null : String(v);
      }
      return out;
    }
  } catch {
    // ignore malformed JSON
  }
  return {};
}

function formatIsoDateDisplay(iso: string | null): string {
  if (!iso) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
}

/** Replaces legacy combined `band_duo` product key with separate `band` and `duo` keys (deduplicated). */
export function splitLegacyBandDuoProducts(products: readonly string[]): string[] {
  return Array.from(new Set(products.flatMap((key) => (key === "band_duo" ? ["band", "duo"] : [key]))));
}

function rowToCustomer(row: CustomerRow): Customer {
  return {
    id: Number(row.id),
    full_name: row.full_name,
    role: row.role ?? "",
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

function rowToActivity(row: ActivityRow): CustomerActivity {
  const amount =
    row.amount_ils === null || row.amount_ils === undefined || row.amount_ils === ""
      ? null
      : Number(row.amount_ils);
  return {
    id: Number(row.id),
    customer_id: Number(row.lead_id),
    kind: row.kind,
    content: row.content,
    amount_ils: Number.isFinite(amount) ? amount : null,
    metadata: parseMetadataJson(row.metadata_json),
    created_at: row.created_at,
    updated_at: row.updated_at ?? null,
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

function rowToPerformance(row: PerformanceRow): Performance {
  const price =
    row.price_ils === null || row.price_ils === undefined || row.price_ils === ""
      ? null
      : Number(row.price_ils);
  return {
    id: Number(row.id),
    customer_id: Number(row.lead_id),
    customer_name: row.customer_name ?? "",
    customer_organization: row.customer_organization ?? "",
    customer_phone: row.customer_phone ?? "",
    product_key: row.product_key ?? null,
    event_date: row.event_date,
    event_time: row.event_time ?? null,
    duration_minutes: Number(row.duration_minutes) || 60,
    location: row.location ?? "",
    price_ils: Number.isFinite(price) ? price : null,
    status: row.status,
    notes: row.notes ?? "",
    google_event_id: row.google_event_id ?? null,
    google_synced_at: row.google_synced_at ?? null,
    reminder_sent_at: row.reminder_sent_at ?? null,
    thank_you_sent_at: row.thank_you_sent_at ?? null,
    skip_automations: Boolean(row.skip_automations),
    created_at: row.created_at,
    updated_at: row.updated_at ?? null,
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
  for (const field of ["email", "phone", "role", "organization", "city", "region"] as const) {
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
  role?: string;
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
  role?: string;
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

export interface ActivityCreateData {
  kind?: ManualActivityKind;
  content: string;
  amount_ils?: number | null;
  next_contact_date?: string | null;
}

export interface ActivityUpdateData {
  kind?: ManualActivityKind;
  content?: string;
  amount_ils?: number | null;
}

export interface PerformanceListFilters {
  from?: string;
  to?: string;
  customerId?: number;
  status?: PerformanceStatus;
}

export interface PerformanceCreateData {
  customer_id: number;
  event_date: string;
  event_time?: string | null;
  duration_minutes?: number;
  product_key?: string | null;
  location?: string;
  price_ils?: number | null;
  status?: PerformanceStatus;
  notes?: string;
  skip_automations?: boolean;
  activate_customer?: boolean;
}

export interface PerformanceUpdateData {
  customer_id?: number;
  event_date?: string;
  event_time?: string | null;
  duration_minutes?: number;
  product_key?: string | null;
  location?: string;
  price_ils?: number | null;
  status?: PerformanceStatus;
  notes?: string;
  skip_automations?: boolean;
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
      ["role", "ALTER TABLE leads ADD COLUMN role VARCHAR(120) NOT NULL DEFAULT '' AFTER full_name"],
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
    const [perfRows] = await this.pool.query<Array<RowDataPacket & { id: number }>>(
      "SELECT id FROM performances WHERE product_key = ? LIMIT 1",
      [productKey],
    );
    if (perfRows.length > 0) {
      throw new ApiError("לא ניתן למחוק מופע שמשויך להופעות קיימות", 409);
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
          (full_name, role, id_number, phone, email, address, city, region, organization,
           status, products_json, next_contact_date,
           notes, tags, source, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)`,
        [
          data.full_name,
          data.role ?? "",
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

  private async insertActivityRow(
    customerId: number,
    kind: ActivityKind,
    content: string,
    amountIls: number | null,
    metadata: Record<string, string | null>,
    conn: PoolConnection,
  ): Promise<CustomerActivity> {
    const createdAt = nowIso(this.tz);
    const [res] = await conn.execute<ResultSetHeader>(
      `INSERT INTO customer_activities
        (lead_id, kind, content, amount_ils, metadata_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL)`,
      [customerId, kind, content, amountIls, JSON.stringify(metadata), createdAt],
    );
    return {
      id: Number(res.insertId),
      customer_id: customerId,
      kind,
      content,
      amount_ils: amountIls,
      metadata,
      created_at: createdAt,
      updated_at: null,
    };
  }

  private async logNextContactChangeIfChanged(
    customerId: number,
    prevDate: string | null,
    nextDate: string | null,
    conn: PoolConnection,
  ): Promise<void> {
    if (prevDate === nextDate) return;
    const content = nextDate
      ? `תאריך קשר הבא עודכן ל-${formatIsoDateDisplay(nextDate)}`
      : "תאריך קשר הבא נוקה";
    await this.insertActivityRow(
      customerId,
      "next_contact_change",
      content,
      null,
      { from: prevDate, to: nextDate },
      conn,
    );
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
      const previous = await this.getCustomer(customerId, conn);

      const updates: string[] = [];
      const values: Array<string | number | null> = [];
      const columnMap: Array<keyof Omit<CustomerUpdateData, "products" | "status">> = [
        "full_name",
        "role",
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
      let normalizedNextContact: string | null | undefined;
      for (const col of columnMap) {
        if (col in data && data[col] !== undefined) {
          updates.push(`${col} = ?`);
          const val = data[col] ?? null;
          const normalized =
            (col === "followup_due_at" || col === "next_contact_date") && val === "" ? null : val;
          values.push(normalized);
          if (col === "next_contact_date") {
            normalizedNextContact = normalized === null ? null : String(normalized);
          }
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

      if (validatedStatus !== undefined && validatedStatus !== previous.status) {
        const fromLabel = cfg.statuses[previous.status]?.label ?? previous.status;
        const toLabel = cfg.statuses[validatedStatus]?.label ?? validatedStatus;
        await this.insertActivityRow(
          customerId,
          "status_change",
          `סטטוס שונה מ-"${fromLabel}" ל-"${toLabel}"`,
          null,
          { from: previous.status, to: validatedStatus, from_label: fromLabel, to_label: toLabel },
          conn,
        );
      }
      if (normalizedNextContact !== undefined) {
        await this.logNextContactChangeIfChanged(
          customerId,
          previous.next_contact_date,
          normalizedNextContact,
          conn,
        );
      }

      return this.getCustomer(customerId, conn);
    });
  }

  async deleteCustomer(customerId: number): Promise<void> {
    await this.withTransaction(async (conn) => {
      await this.getCustomer(customerId, conn);
      await conn.execute("DELETE FROM leads WHERE id = ?", [customerId]);
      await conn.execute("DELETE FROM message_log WHERE lead_id = ?", [customerId]);
      await conn.execute("DELETE FROM customer_activities WHERE lead_id = ?", [customerId]);
      await conn.execute("DELETE FROM performances WHERE lead_id = ?", [customerId]);
    });
  }

  // ------------------------------------------------------------ performances
  async listPerformances(filters: PerformanceListFilters = {}): Promise<Performance[]> {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filters.from) {
      clauses.push("p.event_date >= ?");
      params.push(filters.from);
    }
    if (filters.to) {
      clauses.push("p.event_date <= ?");
      params.push(filters.to);
    }
    if (filters.customerId !== undefined) {
      clauses.push("p.lead_id = ?");
      params.push(filters.customerId);
    }
    if (filters.status) {
      clauses.push("p.status = ?");
      params.push(filters.status);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const [rows] = await this.pool.query<PerformanceRow[]>(
      `SELECT p.*,
              l.full_name AS customer_name,
              l.organization AS customer_organization,
              l.phone AS customer_phone
       FROM performances p
       INNER JOIN leads l ON l.id = p.lead_id
       ${whereSql}
       ORDER BY p.event_date ASC, COALESCE(p.event_time, '99:99') ASC, p.id ASC`,
      params,
    );
    return rows.map(rowToPerformance);
  }

  async getPerformance(performanceId: number, conn?: PoolConnection): Promise<Performance> {
    const q = conn ?? this.pool;
    const [rows] = await q.query<PerformanceRow[]>(
      `SELECT p.*,
              l.full_name AS customer_name,
              l.organization AS customer_organization,
              l.phone AS customer_phone
       FROM performances p
       INNER JOIN leads l ON l.id = p.lead_id
       WHERE p.id = ?`,
      [performanceId],
    );
    const row = rows[0];
    if (!row) throw new ApiError("ההופעה לא נמצאה", 404);
    return rowToPerformance(row);
  }

  async createPerformance(
    data: PerformanceCreateData,
    cfg: RuntimeConfig,
  ): Promise<{ performance: Performance; customer: Customer }> {
    const productKey = data.product_key ? data.product_key.trim() : null;
    if (productKey !== null && !(productKey in cfg.products)) {
      throw new ApiError("מופע לא קיים במערכת", 400);
    }

    return this.withTransaction(async (conn) => {
      const previous = await this.getCustomer(data.customer_id, conn);
      const createdAt = nowIso(this.tz);
      const [res] = await conn.execute<ResultSetHeader>(
        `INSERT INTO performances
          (lead_id, product_key, event_date, event_time, duration_minutes, location, price_ils,
           status, notes, skip_automations, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        [
          data.customer_id,
          productKey,
          data.event_date,
          data.event_time ?? null,
          data.duration_minutes ?? 60,
          data.location ?? "",
          data.price_ils ?? null,
          data.status ?? "scheduled",
          data.notes ?? "",
          data.skip_automations ? 1 : 0,
          createdAt,
        ],
      );
      const insertedId = Number(res.insertId);

      if (data.activate_customer) {
        if ("active" in cfg.statuses && previous.status !== "active") {
          const fromLabel = cfg.statuses[previous.status]?.label ?? previous.status;
          const toLabel = cfg.statuses.active?.label ?? "active";
          await conn.execute("UPDATE leads SET status = ? WHERE id = ?", ["active", data.customer_id]);
          await this.insertActivityRow(
            data.customer_id,
            "status_change",
            `סטטוס שונה מ-"${fromLabel}" ל-"${toLabel}"`,
            null,
            { from: previous.status, to: "active", from_label: fromLabel, to_label: toLabel },
            conn,
          );
        }
        if (previous.followup_due_at !== null) {
          await conn.execute("UPDATE leads SET followup_due_at = NULL WHERE id = ?", [data.customer_id]);
        }
      }

      const [performance, customer] = await Promise.all([
        this.getPerformance(insertedId, conn),
        this.getCustomer(data.customer_id, conn),
      ]);
      return { performance, customer };
    });
  }

  async updatePerformance(
    performanceId: number,
    data: PerformanceUpdateData,
    cfg: RuntimeConfig,
  ): Promise<Performance> {
    if (data.product_key !== undefined && data.product_key !== null) {
      if (!(data.product_key in cfg.products)) {
        throw new ApiError("מופע לא קיים במערכת", 400);
      }
    }

    return this.withTransaction(async (conn) => {
      await this.getPerformance(performanceId, conn);
      if (data.customer_id !== undefined) {
        await this.getCustomer(data.customer_id, conn);
      }

      const updates: string[] = [];
      const values: Array<string | number | null> = [];
      if (data.customer_id !== undefined) {
        updates.push("lead_id = ?");
        values.push(data.customer_id);
      }
      if (data.product_key !== undefined) {
        updates.push("product_key = ?");
        values.push(data.product_key);
      }
      if (data.event_date !== undefined) {
        updates.push("event_date = ?");
        values.push(data.event_date);
      }
      if (data.event_time !== undefined) {
        updates.push("event_time = ?");
        values.push(data.event_time);
      }
      if (data.duration_minutes !== undefined) {
        updates.push("duration_minutes = ?");
        values.push(data.duration_minutes);
      }
      if (data.location !== undefined) {
        updates.push("location = ?");
        values.push(data.location);
      }
      if (data.price_ils !== undefined) {
        updates.push("price_ils = ?");
        values.push(data.price_ils);
      }
      if (data.status !== undefined) {
        updates.push("status = ?");
        values.push(data.status);
      }
      if (data.notes !== undefined) {
        updates.push("notes = ?");
        values.push(data.notes);
      }
      if (data.skip_automations !== undefined) {
        updates.push("skip_automations = ?");
        values.push(data.skip_automations ? 1 : 0);
      }
      if (updates.length > 0) {
        updates.push("updated_at = ?");
        values.push(nowIso(this.tz));
        await conn.execute(`UPDATE performances SET ${updates.join(", ")} WHERE id = ?`, [
          ...values,
          performanceId,
        ]);
      }
      return this.getPerformance(performanceId, conn);
    });
  }

  async deletePerformance(performanceId: number): Promise<void> {
    await this.withTransaction(async (conn) => {
      await this.getPerformance(performanceId, conn);
      await conn.execute("DELETE FROM performances WHERE id = ?", [performanceId]);
    });
  }

  // -------------------------------------------------------------- activities
  async listActivities(customerId: number): Promise<CustomerActivity[]> {
    const [rows] = await this.pool.query<ActivityRow[]>(
      "SELECT * FROM customer_activities WHERE lead_id = ? ORDER BY created_at DESC, id DESC",
      [customerId],
    );
    return rows.map(rowToActivity);
  }

  async getActivity(
    customerId: number,
    activityId: number,
    conn?: PoolConnection,
  ): Promise<CustomerActivity> {
    const q = conn ?? this.pool;
    const [rows] = await q.query<ActivityRow[]>(
      "SELECT * FROM customer_activities WHERE id = ? AND lead_id = ?",
      [activityId, customerId],
    );
    const row = rows[0];
    if (!row) throw new ApiError("הפעילות לא נמצאה", 404);
    return rowToActivity(row);
  }

  async createActivity(
    customerId: number,
    data: ActivityCreateData,
  ): Promise<{ activity: CustomerActivity; customer: Customer }> {
    const kind: ManualActivityKind = data.kind ?? "note";
    const amountIls = kind === "quote" && data.amount_ils !== undefined ? data.amount_ils : null;

    return this.withTransaction(async (conn) => {
      const previous = await this.getCustomer(customerId, conn);
      const activity = await this.insertActivityRow(
        customerId,
        kind,
        data.content,
        amountIls,
        {},
        conn,
      );

      if (data.next_contact_date !== undefined) {
        const nextDate = data.next_contact_date === "" ? null : data.next_contact_date;
        if (nextDate !== previous.next_contact_date) {
          await conn.execute("UPDATE leads SET next_contact_date = ? WHERE id = ?", [nextDate, customerId]);
          await this.logNextContactChangeIfChanged(
            customerId,
            previous.next_contact_date,
            nextDate,
            conn,
          );
        }
      }

      return { activity, customer: await this.getCustomer(customerId, conn) };
    });
  }

  async updateActivity(
    customerId: number,
    activityId: number,
    data: ActivityUpdateData,
  ): Promise<CustomerActivity> {
    return this.withTransaction(async (conn) => {
      const existing = await this.getActivity(customerId, activityId, conn);
      if (!isManualActivityKind(existing.kind)) {
        throw new ApiError("לא ניתן לערוך רישום מערכת אוטומטי", 400);
      }

      const nextKind = data.kind ?? existing.kind;
      const nextContent = data.content ?? existing.content;
      const nextAmount =
        nextKind !== "quote"
          ? null
          : data.amount_ils !== undefined
            ? data.amount_ils
            : existing.amount_ils;
      const updatedAt = nowIso(this.tz);

      await conn.execute(
        `UPDATE customer_activities
         SET kind = ?, content = ?, amount_ils = ?, updated_at = ?
         WHERE id = ? AND lead_id = ?`,
        [nextKind, nextContent, nextAmount, updatedAt, activityId, customerId],
      );
      return this.getActivity(customerId, activityId, conn);
    });
  }

  async deleteActivity(customerId: number, activityId: number): Promise<void> {
    await this.withTransaction(async (conn) => {
      const existing = await this.getActivity(customerId, activityId, conn);
      if (!isManualActivityKind(existing.kind)) {
        throw new ApiError("לא ניתן למחוק רישום מערכת אוטומטי", 400);
      }
      await conn.execute("DELETE FROM customer_activities WHERE id = ? AND lead_id = ?", [
        activityId,
        customerId,
      ]);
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
            (full_name, role, id_number, phone, email, address, city, region, organization,
             status, products_json, notes, tags, source, created_at)
           VALUES (?, ?, '', ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            card.full_name,
            card.role,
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
