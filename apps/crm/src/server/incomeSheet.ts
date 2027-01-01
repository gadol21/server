import type { Performance, RuntimeConfig } from "../shared/types.js";
import type { IncomeSheetConfig } from "./config.js";
import {
  extractGoogleErrorDetail,
  GoogleServiceAccountTokenProvider,
  type ServiceAccountKey,
} from "./googleAuth.js";
import { resolveEventTitle } from "./messaging.js";
import { extractSheetYear, formatSheetDate } from "./time.js";

const SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets";
const SHEETS_BASE = "https://sheets.googleapis.com/v4/spreadsheets";
const YEAR_TAB_RE = /^\d{4}$/;

export const DEFAULT_INCOME_SHEET_HEADERS = [
  "התקבל לח' בתאריך",
  "שם הלקוח",
  "קבלה מנגן",
  "סכום ברוטו",
  "סכום נטו",
  "הנפקתי דרישת תשלום?",
  "הנפקתי קבלה?",
  "שם המופע",
  "תאריך המופע",
  "",
  "ברוטו",
  "נטו",
] as const;

export interface SheetTabMeta {
  sheetId: number;
  title: string;
  rightToLeft: boolean;
  rowCount: number;
}

export interface SheetRowLocator {
  /** 4-digit calendar year tab where this row currently lives (e.g. "2026"). */
  tab: string;
  customer: string;
  date: string; // D.M.YY
  title?: string | null;
  /** When true and title is provided, require an exact Col H match (used for split installments). */
  strictTitle?: boolean;
}

export interface SheetUnpaidRowInput {
  /** Target calendar year tab (e.g. "2026"). */
  tab: string;
  customer: string;
  grossAmount: number | null;
  netAmount: number | null;
  title: string;
  eventDate: string; // D.M.YY
  preservedColC?: string;
  preservedColF?: string;
  preservedColG?: string;
}

export interface SheetPaidRowInput {
  /** Target calendar year tab (year of receipt/payment, e.g. "2027"). */
  tab: string;
  receivedText: string; // D.M.YY or "שולם במזומן D.M.YY"
  customer: string;
  grossAmount: number | null;
  netAmount: number | null;
  receiptIssued: string; // "כן" | "להנפיק קבלה" | ""
  title: string;
  eventDate: string; // D.M.YY
  preservedColC?: string;
  preservedColF?: string;
}

export interface SheetMarkPaidInput {
  /** Target calendar year tab (year of receipt/payment). Row moves here if different from locator.tab. */
  targetTab: string;
  receivedText: string;
  receiptIssued: string;
  /** Optional Col F ("הנפקתי דרישת תשלום?") override; omitted preserves the existing cell. */
  paymentRequestIssued?: string;
  grossAmount?: number | null;
  netAmount?: number | null;
  customer?: string;
  title?: string;
  eventDate?: string;
}

export interface SheetPaidRowUpdateInput {
  /** New event date in D.M.YY format for Col I ("תאריך המופע"). */
  eventDate: string;
  /** Optional updated Col H ("שם המופע"); omitted preserves the existing cell. */
  title?: string;
  /** Optional updated Col B ("שם הלקוח"); omitted preserves the existing cell. */
  customer?: string;
}

export interface IncomeSheetClient {
  readonly enabled: boolean;
  appendUnpaidRow(row: SheetUnpaidRowInput): Promise<void>;
  appendPaidRow(row: SheetPaidRowInput): Promise<void>;
  updateUnpaidRow(locator: SheetRowLocator, next: SheetUnpaidRowInput): Promise<boolean>;
  updatePaidRow(locator: SheetRowLocator, next: SheetPaidRowUpdateInput): Promise<boolean>;
  setPaymentRequestIssued(locator: SheetRowLocator, issued: string): Promise<boolean>;
  markRowPaid(locator: SheetRowLocator, paid: SheetMarkPaidInput): Promise<boolean>;
  revertRowToUnpaid(locator: SheetRowLocator, next: SheetUnpaidRowInput): Promise<boolean>;
  deleteMatchingRows(locators: readonly SheetRowLocator[]): Promise<number>;
  deletePaidRow(
    locator: SheetRowLocator,
    opts: { receivedText: string; grossAmount?: number | null },
  ): Promise<boolean>;
}

export function buildSheetRowDescriptor(
  performance: Performance,
  cfg: RuntimeConfig,
): { customer: string; date: string; year: string | null; title: string; amount: number | null } {
  const customer = (performance.customer_payer_name || "").trim() || performance.customer_name.trim();
  const baseTitle = resolveEventTitle(performance, cfg);
  const customerName = performance.customer_name.trim();
  const location = (performance.location || "").trim();
  const titleWithCustomer =
    customerName && !baseTitle.includes(customerName)
      ? `${baseTitle} ${customerName}`.trim()
      : baseTitle;
  const title = location ? `${titleWithCustomer} – ${location}` : titleWithCustomer;
  return {
    customer,
    date: formatSheetDate(performance.event_date),
    year: extractSheetYear(performance.event_date),
    title,
    amount: performance.price_ils,
  };
}

export function buildInstallmentSheetTitle(
  baseTitle: string,
  inst: { label?: string | null },
  index: number,
  total: number,
): string {
  const label = (inst.label ?? "").trim();
  const suffix = label
    ? `(תשלום ${index + 1}/${total} – ${label})`
    : `(תשלום ${index + 1}/${total})`;
  return `${baseTitle} ${suffix}`.trim();
}

/**
 * Picks the best existing tab to clone headers, summary formulas (K1:M2), and column widths
 * from when dynamically creating a new calendar-year tab:
 * 1. Highest 4-digit numeric year tab (e.g. "2027" when creating "2028").
 * 2. Optional configured template tab fallback (if present).
 * 3. `null` (caller initializes standard headers and totals from scratch).
 */
export function pickTemplateYearTab(
  sheets: readonly SheetTabMeta[],
  preferredTemplateTab?: string,
): SheetTabMeta | null {
  const yearTabs = sheets
    .filter((s) => YEAR_TAB_RE.test(s.title))
    .sort((a, b) => Number.parseInt(b.title, 10) - Number.parseInt(a.title, 10));
  if (yearTabs.length > 0) return yearTabs[0]!;
  if (preferredTemplateTab) {
    const found = sheets.find((s) => s.title === preferredTemplateTab);
    if (found) return found;
  }
  return null;
}

function normCell(v: unknown): string {
  return String(v ?? "")
    .replace(/[\u200e\u200f\ufeff\u202a-\u202e\u2066-\u2069]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/**
 * Canonicalizes Israeli / Google Sheets date cell strings (e.g. "06.04.2026", "6.4.2026",
 * "06/04/2026", "06.04.26", "2026-04-06") into `D.M.YY` ("6.4.26") so lookups match
 * even when Google Sheets auto-parses and reformats `USER_ENTERED` date cells.
 * Non-date text falls back to `normCell(v)`.
 */
export function normalizeSheetDateCell(v: unknown): string {
  const n = normCell(v);
  if (!n) return "";
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(n);
  if (iso) {
    const yy = iso[1]!.slice(-2);
    const m = Number.parseInt(iso[2]!, 10);
    const d = Number.parseInt(iso[3]!, 10);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${d}.${m}.${yy}`;
    }
  }
  const dmy = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})$/.exec(n);
  if (dmy) {
    const d = Number.parseInt(dmy[1]!, 10);
    const m = Number.parseInt(dmy[2]!, 10);
    const yr = dmy[3]!.length === 4 ? dmy[3]!.slice(-2) : dmy[3]!;
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${d}.${m}.${yr}`;
    }
  }
  return n;
}

/** Returns true if Col A indicates an unpaid row (`"טרם"` or blank `""`). */
export function isUnpaidStatusCell(v: unknown): boolean {
  const n = normCell(v);
  return n === "" || n === "טרם";
}

/**
 * Parses a numeric/currency cell value from Google Sheets (e.g. `"₪400.00"`, `"1,250"`, `400`)
 * into a finite number, or `null` if blank/unparseable.
 */
export function parseSheetNumberCell(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const cleaned = String(v ?? "")
    .replace(/[\u200e\u200f\ufeff\u202a-\u202e\u2066-\u2069₪$,\s]/g, "")
    .trim();
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

/**
 * Prevents accidental formula evaluation/injection when writing user-entered strings
 * with `valueInputOption=USER_ENTERED` (e.g. phone numbers or titles starting with `+`, `-`, `=`, `@`).
 */
export function sanitizeSheetText(value: string): string {
  const trimmed = value.trim();
  if (/^[=+\-@]/.test(trimmed)) {
    return `'${trimmed}`;
  }
  return value;
}

export interface FindDynamicRowOptions {
  /** Only match unpaid rows (Col A is `"טרם"` or blank) so settled rows are never touched. */
  unpaidOnly?: boolean;
  /** Only match settled/paid rows (Col A is neither `"טרם"` nor blank). */
  paidOnly?: boolean;
  /** Also allow matching a row whose Col A equals this exact paid text (for idempotent retries). */
  allowPaidText?: string;
}

/**
 * Pure dynamic row lookup matching `(Col B: customer, Col I: event date)` with optional
 * `Col H: event title` tie-breaker. Returns 0-based row indices in the sheet (row 0 = header).
 */
export function findDynamicRowIndex(
  rows: ReadonlyArray<ReadonlyArray<unknown>>,
  locator: Pick<SheetRowLocator, "customer" | "date" | "title" | "strictTitle">,
  excludeIndices: ReadonlySet<number> = new Set(),
  opts: FindDynamicRowOptions = {},
): number {
  const targetCustomer = normCell(locator.customer);
  const targetDate = normalizeSheetDateCell(locator.date);
  const targetTitle = locator.title ? normCell(locator.title) : "";
  const allowedPaidNorm = opts.allowPaidText ? normalizeSheetDateCell(opts.allowPaidText) : "";

  const unpaidCandidates: number[] = [];
  const fallbackPaidCandidates: number[] = [];
  const candidates: number[] = [];
  // Scan rows starting at index 1 (skip header row 0)
  for (let i = 1; i < rows.length; i += 1) {
    if (excludeIndices.has(i)) continue;
    const r = rows[i] ?? [];
    const colCustomer = normCell(r[1]);
    const colDate = normalizeSheetDateCell(r[8]);
    if (colCustomer !== targetCustomer || colDate !== targetDate) continue;
    if (locator.strictTitle && targetTitle && normCell(r[7]) !== targetTitle) {
      continue;
    }

    if (opts.unpaidOnly) {
      const colA = r[0];
      if (isUnpaidStatusCell(colA)) {
        unpaidCandidates.push(i);
      } else if (allowedPaidNorm && normalizeSheetDateCell(colA) === allowedPaidNorm) {
        fallbackPaidCandidates.push(i);
      }
      continue;
    }
    if (opts.paidOnly && isUnpaidStatusCell(r[0])) continue;
    candidates.push(i);
  }

  // Always prefer true unpaid rows over allowPaidText matches so same-date partial payments
  // never overwrite an earlier paid row instead of updating the remaining "טרם" row.
  const pool = opts.unpaidOnly
    ? unpaidCandidates.length > 0
      ? unpaidCandidates
      : fallbackPaidCandidates
    : candidates;

  if (pool.length === 0) return -1;
  if (pool.length === 1 || !targetTitle) return pool[pool.length - 1]!;

  // Disambiguate when the same customer has multiple events on the same date.
  const exactTitle = pool.find((idx) => normCell(rows[idx]?.[7]) === targetTitle);
  if (exactTitle !== undefined) return exactTitle;

  const unpaidCandidate = pool.find((idx) => normCell(rows[idx]?.[0]) === "טרם");
  return unpaidCandidate ?? pool[pool.length - 1]!;
}

function formatGoogleSheetsHttpError(status: number, body: string, serviceAccountEmail: string): string {
  const detail = extractGoogleErrorDetail(body);
  if (status === 403) {
    return `אין הרשאת עריכה לאקסל ההכנסות (HTTP 403). יש לשתף את הגיליון כ"עורך" (Editor) עם ${serviceAccountEmail}`;
  }
  if (status === 404) {
    return "אקסל ההכנסות לא נמצא ב-Google Sheets (HTTP 404). יש לבדוק את INCOME_SHEET_ID בהגדרות השרת";
  }
  if (status === 429) {
    return "חריגה זמנית ממכסת הקריאות של Google Sheets (HTTP 429) – יש לנסות שוב בעוד דקה";
  }
  if (status === 401) {
    return `אימות Google Sheets נכשל (HTTP 401) – יש לבדוק את GOOGLE_SERVICE_ACCOUNT_JSON_B64 (${detail || "unauthorized"})`;
  }
  return detail
    ? `שגיאת Google Sheets (HTTP ${status}): ${detail}`
    : `שגיאת Google Sheets (HTTP ${status})`;
}

function quoteTab(tabName: string): string {
  return `'${tabName.replace(/'/g, "''")}'`;
}

export class NoopIncomeSheetClient implements IncomeSheetClient {
  readonly enabled = false;
  async appendUnpaidRow(): Promise<void> {}
  async appendPaidRow(): Promise<void> {}
  async updateUnpaidRow(): Promise<boolean> {
    return false;
  }
  async updatePaidRow(): Promise<boolean> {
    return false;
  }
  async setPaymentRequestIssued(): Promise<boolean> {
    return false;
  }
  async markRowPaid(): Promise<boolean> {
    return false;
  }
  async revertRowToUnpaid(): Promise<boolean> {
    return false;
  }
  async deleteMatchingRows(): Promise<number> {
    return 0;
  }
  async deletePaidRow(): Promise<boolean> {
    return false;
  }
}

export class GoogleIncomeSheetClient implements IncomeSheetClient {
  readonly enabled = true;
  private readonly cfg: IncomeSheetConfig;
  private readonly sa: ServiceAccountKey;
  private readonly tokenProvider: GoogleServiceAccountTokenProvider;
  private readonly fetchImpl: typeof fetch;
  private sheetMetaCache: Map<string, SheetTabMeta> | null = null;
  private ensureTabInFlight = new Map<string, Promise<SheetTabMeta>>();
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(cfg: IncomeSheetConfig, fetchImpl: typeof fetch = fetch) {
    this.cfg = cfg;
    this.tokenProvider = new GoogleServiceAccountTokenProvider(
      cfg.serviceAccountRaw,
      SHEETS_SCOPE,
      fetchImpl,
    );
    this.sa = this.tokenProvider.serviceAccount;
    this.fetchImpl = fetchImpl;
  }

  /** Serializes all read-modify-write Sheet mutations so concurrent requests never overwrite each other. */
  private withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(fn, fn);
    this.writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private getAccessToken(): Promise<string> {
    return this.tokenProvider.getAccessToken();
  }

  private async sheetsRequest<T>(pathSuffix: string, init: RequestInit = {}): Promise<T> {
    const token = await this.getAccessToken();
    const url = `${SHEETS_BASE}/${encodeURIComponent(this.cfg.sheetId)}${pathSuffix}`;
    let resp: Response;
    try {
      resp = await this.fetchImpl(url, {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          ...(init.headers ?? {}),
        },
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new Error(
        `לא ניתן להתחבר ל-Google Sheets (שגיאת רשת או פסק זמן): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      throw new Error(formatGoogleSheetsHttpError(resp.status, body, this.sa.client_email));
    }
    return (await resp.json()) as T;
  }

  private async loadSheetMetadata(forceRefresh = false): Promise<Map<string, SheetTabMeta>> {
    if (this.sheetMetaCache && !forceRefresh) return this.sheetMetaCache;
    const meta = await this.sheetsRequest<{
      sheets?: Array<{
        properties?: {
          sheetId?: number;
          title?: string;
          rightToLeft?: boolean;
          gridProperties?: { rowCount?: number };
        };
      }>;
    }>("?fields=sheets.properties(sheetId,title,rightToLeft,gridProperties.rowCount)");
    const map = new Map<string, SheetTabMeta>();
    for (const s of meta.sheets ?? []) {
      const title = s.properties?.title;
      const sheetId = s.properties?.sheetId;
      if (title && sheetId !== undefined) {
        map.set(title, {
          sheetId,
          title,
          rightToLeft: Boolean(s.properties?.rightToLeft),
          rowCount: s.properties?.gridProperties?.rowCount ?? 1000,
        });
      }
    }
    this.sheetMetaCache = map;
    return map;
  }

  private async getExistingSheetMeta(tabName: string): Promise<SheetTabMeta | null> {
    const meta = await this.loadSheetMetadata(false);
    const cached = meta.get(tabName);
    if (cached) return cached;
    // Refresh once in case the tab was added externally since startup.
    const refreshed = await this.loadSheetMetadata(true);
    return refreshed.get(tabName) ?? null;
  }

  private async ensureTab(tabName: string): Promise<SheetTabMeta> {
    const cached = this.sheetMetaCache?.get(tabName);
    if (cached) return cached;

    const existingPromise = this.ensureTabInFlight.get(tabName);
    if (existingPromise) return existingPromise;

    const task = this.ensureTabInternal(tabName).finally(() => {
      this.ensureTabInFlight.delete(tabName);
    });
    this.ensureTabInFlight.set(tabName, task);
    return task;
  }

  private async ensureTabInternal(tabName: string): Promise<SheetTabMeta> {
    const meta = await this.loadSheetMetadata(true);
    const already = meta.get(tabName);
    if (already) return already;

    const template = pickTemplateYearTab(Array.from(meta.values()), this.cfg.templateTabName);
    let newSheetId: number;
    let newRowCount = 1000;
    try {
      const addRes = await this.sheetsRequest<{
        replies?: Array<{
          addSheet?: {
            properties?: { sheetId?: number; gridProperties?: { rowCount?: number } };
          };
        }>;
      }>(":batchUpdate", {
        method: "POST",
        body: JSON.stringify({
          requests: [
            {
              addSheet: {
                properties: {
                  title: tabName,
                  ...(template?.rightToLeft ? { rightToLeft: true } : {}),
                },
              },
            },
          ],
        }),
      });
      const createdProps = addRes.replies?.[0]?.addSheet?.properties;
      if (createdProps?.sheetId === undefined) {
        throw new Error(`יצירת הלשונית "${tabName}" ב-Google Sheets נכשלה (לא התקבל מזהה לשונית)`);
      }
      newSheetId = createdProps.sheetId;
      if (createdProps.gridProperties?.rowCount) {
        newRowCount = createdProps.gridProperties.rowCount;
      }
    } catch (err) {
      // Handle race where another process/user created the same year tab concurrently.
      const msg = err instanceof Error ? err.message : String(err);
      if (/already exists/i.test(msg)) {
        const refreshed = await this.loadSheetMetadata(true);
        const found = refreshed.get(tabName);
        if (found) return found;
      }
      throw err;
    }

    const currencyFormatRequest = {
      repeatCell: {
        range: {
          sheetId: newSheetId,
          startRowIndex: 1,
          endRowIndex: newRowCount,
          startColumnIndex: 3, // Col D (סכום ברוטו)
          endColumnIndex: 5, // Col E (סכום נטו)
        },
        cell: {
          userEnteredFormat: {
            numberFormat: {
              type: "CURRENCY",
              pattern: "[$ ₪]#,##0.00",
            },
          },
        },
        fields: "userEnteredFormat.numberFormat",
      },
    };

    if (template) {
      // Clone row 1 headers, K2:M2 totals box (=SUM(D2:D), =SUM(E2:E), סה"כ), and column widths.
      await this.sheetsRequest(":batchUpdate", {
        method: "POST",
        body: JSON.stringify({
          requests: [
            {
              copyPaste: {
                source: {
                  sheetId: template.sheetId,
                  startRowIndex: 0,
                  endRowIndex: 1,
                  startColumnIndex: 0,
                  endColumnIndex: 13,
                },
                destination: {
                  sheetId: newSheetId,
                  startRowIndex: 0,
                  endRowIndex: 1,
                  startColumnIndex: 0,
                  endColumnIndex: 13,
                },
                pasteType: "PASTE_NORMAL",
              },
            },
            {
              copyPaste: {
                source: {
                  sheetId: template.sheetId,
                  startRowIndex: 1,
                  endRowIndex: 2,
                  startColumnIndex: 10,
                  endColumnIndex: 13,
                },
                destination: {
                  sheetId: newSheetId,
                  startRowIndex: 1,
                  endRowIndex: 2,
                  startColumnIndex: 10,
                  endColumnIndex: 13,
                },
                pasteType: "PASTE_NORMAL",
              },
            },
            {
              copyPaste: {
                source: {
                  sheetId: template.sheetId,
                  startRowIndex: 0,
                  endRowIndex: 1,
                  startColumnIndex: 0,
                  endColumnIndex: 13,
                },
                destination: {
                  sheetId: newSheetId,
                  startRowIndex: 0,
                  endRowIndex: 1,
                  startColumnIndex: 0,
                  endColumnIndex: 13,
                },
                pasteType: "PASTE_COLUMN_WIDTHS",
              },
            },
            currencyFormatRequest,
          ],
        }),
      });
    } else {
      // No existing year tab to clone from: bootstrap standard headers + totals block directly.
      const range = encodeURIComponent(`${quoteTab(tabName)}!A1:M2`);
      await this.sheetsRequest(`/values/${range}?valueInputOption=USER_ENTERED`, {
        method: "PUT",
        body: JSON.stringify({
          values: [
            [...DEFAULT_INCOME_SHEET_HEADERS, ""],
            ["", "", "", "", "", "", "", "", "", "", "=SUM(D2:D)", "=SUM(E2:E)", 'סה"כ'],
          ],
        }),
      });
      await this.sheetsRequest(":batchUpdate", {
        method: "POST",
        body: JSON.stringify({
          requests: [
            {
              repeatCell: {
                range: {
                  sheetId: newSheetId,
                  startRowIndex: 0,
                  endRowIndex: 1,
                  startColumnIndex: 0,
                  endColumnIndex: 12,
                },
                cell: { userEnteredFormat: { textFormat: { bold: true } } },
                fields: "userEnteredFormat.textFormat.bold",
              },
            },
            {
              repeatCell: {
                range: {
                  sheetId: newSheetId,
                  startRowIndex: 1,
                  endRowIndex: 2,
                  startColumnIndex: 10,
                  endColumnIndex: 12,
                },
                cell: {
                  userEnteredFormat: {
                    numberFormat: { type: "CURRENCY", pattern: "[$ ₪]#,##0.00" },
                  },
                },
                fields: "userEnteredFormat.numberFormat",
              },
            },
            {
              repeatCell: {
                range: {
                  sheetId: newSheetId,
                  startRowIndex: 1,
                  endRowIndex: 2,
                  startColumnIndex: 12,
                  endColumnIndex: 13,
                },
                cell: { userEnteredFormat: { textFormat: { bold: true } } },
                fields: "userEnteredFormat.textFormat.bold",
              },
            },
            currencyFormatRequest,
          ],
        }),
      });
    }

    const createdMeta: SheetTabMeta = {
      sheetId: newSheetId,
      title: tabName,
      rightToLeft: Boolean(template?.rightToLeft),
      rowCount: newRowCount,
    };
    meta.set(tabName, createdMeta);
    return createdMeta;
  }

  private async ensureRowCapacity(tabMeta: SheetTabMeta, requiredRowOneBased: number): Promise<void> {
    if (requiredRowOneBased <= tabMeta.rowCount) return;
    const extraRows = Math.max(200, requiredRowOneBased - tabMeta.rowCount + 50);
    await this.sheetsRequest(":batchUpdate", {
      method: "POST",
      body: JSON.stringify({
        requests: [
          {
            appendDimension: {
              sheetId: tabMeta.sheetId,
              dimension: "ROWS",
              length: extraRows,
            },
          },
        ],
      }),
    });
    tabMeta.rowCount += extraRows;
  }

  private async readGrid(tabName: string): Promise<string[][]> {
    const range = encodeURIComponent(`${quoteTab(tabName)}!A1:I`);
    const data = await this.sheetsRequest<{ values?: string[][] }>(`/values/${range}`);
    return data.values ?? [];
  }

  private async readTotalsFormulas(tabName: string): Promise<[string, string] | null> {
    try {
      const range = encodeURIComponent(`${quoteTab(tabName)}!K2:L2`);
      const data = await this.sheetsRequest<{ values?: string[][] }>(
        `/values/${range}?valueRenderOption=FORMULA`,
      );
      const row = data.values?.[0];
      if (!row) return null;
      return [String(row[0] ?? ""), String(row[1] ?? "")];
    } catch {
      return null;
    }
  }

  private async formatRowCells(
    sheetId: number,
    rowIndexZeroBased: number,
    isUnpaid: boolean,
  ): Promise<void> {
    const bgColor = isUnpaid ? { red: 1, green: 0, blue: 0 } : { red: 1, green: 1, blue: 1 };
    await this.sheetsRequest(":batchUpdate", {
      method: "POST",
      body: JSON.stringify({
        requests: [
          {
            repeatCell: {
              range: {
                sheetId,
                startRowIndex: rowIndexZeroBased,
                endRowIndex: rowIndexZeroBased + 1,
                startColumnIndex: 0,
                endColumnIndex: 1,
              },
              cell: {
                userEnteredFormat: {
                  backgroundColor: bgColor,
                  textFormat: { bold: isUnpaid },
                },
              },
              fields: "userEnteredFormat(backgroundColor,textFormat.bold)",
            },
          },
          {
            repeatCell: {
              range: {
                sheetId,
                startRowIndex: rowIndexZeroBased,
                endRowIndex: rowIndexZeroBased + 1,
                startColumnIndex: 3,
                endColumnIndex: 5,
              },
              cell: {
                userEnteredFormat: {
                  numberFormat: {
                    type: "CURRENCY",
                    pattern: "[$ ₪]#,##0.00",
                  },
                },
              },
              fields: "userEnteredFormat.numberFormat",
            },
          },
        ],
      }),
    });
  }

  /**
   * Deletes only columns A..I of the specified 0-based rows (shifting A..I cells up)
   * so the summary formulas in K1:M2 (`=SUM(D2:D)`, `=SUM(E2:E)`, `סה"כ`) are never deleted.
   * When Row 2 (index 1) is deleted, snapshots K2:L2 formulas beforehand and restores them
   * if Google Sheets shifted or invalidated them.
   */
  private async deleteRowIndicesInTab(
    tabMeta: SheetTabMeta,
    indices: Iterable<number>,
  ): Promise<number> {
    const sortedDesc = Array.from(new Set(indices))
      .filter((idx) => idx >= 1)
      .sort((a, b) => b - a);
    if (sortedDesc.length === 0) return 0;

    const touchesRow2 = sortedDesc.includes(1);
    const beforeTotals = touchesRow2 ? await this.readTotalsFormulas(tabMeta.title) : null;

    await this.sheetsRequest(":batchUpdate", {
      method: "POST",
      body: JSON.stringify({
        requests: sortedDesc.map((rowIdx) => ({
          deleteRange: {
            range: {
              sheetId: tabMeta.sheetId,
              startRowIndex: rowIdx,
              endRowIndex: rowIdx + 1,
              startColumnIndex: 0,
              endColumnIndex: 9,
            },
            shiftDimension: "ROWS",
          },
        })),
      }),
    });

    if (beforeTotals && (beforeTotals[0].startsWith("=") || beforeTotals[1].startsWith("="))) {
      const afterTotals = await this.readTotalsFormulas(tabMeta.title);
      if (
        !afterTotals ||
        afterTotals[0] !== beforeTotals[0] ||
        afterTotals[1] !== beforeTotals[1]
      ) {
        const range = encodeURIComponent(`${quoteTab(tabMeta.title)}!K2:L2`);
        await this.sheetsRequest(`/values/${range}?valueInputOption=USER_ENTERED`, {
          method: "PUT",
          body: JSON.stringify({ values: [beforeTotals] }),
        });
      }
    }

    return sortedDesc.length;
  }

  private async appendRowToTabLocked(
    tabName: string,
    rowValues: Array<string | number>,
    isUnpaid: boolean,
  ): Promise<void> {
    const tabMeta = await this.ensureTab(tabName);
    const existing = await this.readGrid(tabName);
    const nextRowOneBased = Math.max(2, existing.length + 1);
    await this.ensureRowCapacity(tabMeta, nextRowOneBased);
    const range = encodeURIComponent(
      `${quoteTab(tabName)}!A${nextRowOneBased}:I${nextRowOneBased}`,
    );
    await this.sheetsRequest(`/values/${range}?valueInputOption=USER_ENTERED`, {
      method: "PUT",
      body: JSON.stringify({ values: [rowValues] }),
    });
    await this.formatRowCells(tabMeta.sheetId, nextRowOneBased - 1, isUnpaid);
  }

  private buildUnpaidRowValues(row: SheetUnpaidRowInput): Array<string | number> {
    return [
      "טרם",
      sanitizeSheetText(row.customer),
      row.preservedColC ?? "",
      row.grossAmount ?? "",
      row.netAmount ?? "",
      row.preservedColF ?? "",
      row.preservedColG ?? "",
      sanitizeSheetText(row.title),
      sanitizeSheetText(row.eventDate),
    ];
  }

  private buildPaidRowValues(row: SheetPaidRowInput): Array<string | number> {
    return [
      sanitizeSheetText(row.receivedText),
      sanitizeSheetText(row.customer),
      row.preservedColC ?? "",
      row.grossAmount ?? "",
      row.netAmount ?? "",
      row.preservedColF ?? "",
      sanitizeSheetText(row.receiptIssued),
      sanitizeSheetText(row.title),
      sanitizeSheetText(row.eventDate),
    ];
  }

  async appendUnpaidRow(row: SheetUnpaidRowInput): Promise<void> {
    return this.withWriteLock(() =>
      this.appendRowToTabLocked(row.tab, this.buildUnpaidRowValues(row), true),
    );
  }

  async appendPaidRow(row: SheetPaidRowInput): Promise<void> {
    return this.withWriteLock(() =>
      this.appendRowToTabLocked(row.tab, this.buildPaidRowValues(row), false),
    );
  }

  async updateUnpaidRow(locator: SheetRowLocator, next: SheetUnpaidRowInput): Promise<boolean> {
    return this.withWriteLock(async () => {
      if (locator.tab === next.tab) {
        const tabMeta = await this.getExistingSheetMeta(locator.tab);
        if (!tabMeta) return false;
        const rows = await this.readGrid(locator.tab);
        const idx = findDynamicRowIndex(rows, locator, new Set(), { unpaidOnly: true });
        if (idx < 1) return false;
        const rowNum = idx + 1;
        const existingRow = rows[idx] ?? [];
        const range = encodeURIComponent(`${quoteTab(locator.tab)}!A${rowNum}:I${rowNum}`);
        await this.sheetsRequest(`/values/${range}?valueInputOption=USER_ENTERED`, {
          method: "PUT",
          body: JSON.stringify({
            values: [
              [
                existingRow[0] || "טרם",
                sanitizeSheetText(next.customer),
                existingRow[2] ?? "",
                next.grossAmount ?? "",
                next.netAmount ?? "",
                existingRow[5] ?? "",
                existingRow[6] ?? "",
                sanitizeSheetText(next.title),
                sanitizeSheetText(next.eventDate),
              ],
            ],
          }),
        });
        return true;
      }

      // Event was rescheduled across calendar years: move unpaid row to next.tab.
      const sourceMeta = await this.getExistingSheetMeta(locator.tab);
      let sourceIdx = -1;
      let existingSourceRow: string[] = [];
      if (sourceMeta) {
        const sourceRows = await this.readGrid(locator.tab);
        sourceIdx = findDynamicRowIndex(sourceRows, locator, new Set(), { unpaidOnly: true });
        if (sourceIdx >= 1) {
          existingSourceRow = sourceRows[sourceIdx] ?? [];
        }
      }

      await this.ensureTab(next.tab);
      const destRows = await this.readGrid(next.tab);
      let destIdx = findDynamicRowIndex(destRows, locator, new Set(), { unpaidOnly: true });
      if (destIdx < 1) {
        destIdx = findDynamicRowIndex(
          destRows,
          { customer: next.customer, date: next.eventDate, title: next.title },
          new Set(),
          { unpaidOnly: true },
        );
      }

      if (destIdx >= 1) {
        const rowNum = destIdx + 1;
        const existingDestRow = destRows[destIdx] ?? [];
        const range = encodeURIComponent(`${quoteTab(next.tab)}!A${rowNum}:I${rowNum}`);
        await this.sheetsRequest(`/values/${range}?valueInputOption=USER_ENTERED`, {
          method: "PUT",
          body: JSON.stringify({
            values: [
              [
                existingDestRow[0] || existingSourceRow[0] || "טרם",
                sanitizeSheetText(next.customer),
                existingDestRow[2] || existingSourceRow[2] || "",
                next.grossAmount ?? "",
                next.netAmount ?? "",
                existingDestRow[5] || existingSourceRow[5] || "",
                existingDestRow[6] || existingSourceRow[6] || "",
                sanitizeSheetText(next.title),
                sanitizeSheetText(next.eventDate),
              ],
            ],
          }),
        });
      } else if (sourceIdx >= 1) {
        await this.appendRowToTabLocked(
          next.tab,
          this.buildUnpaidRowValues({
            ...next,
            preservedColC: existingSourceRow[2] ?? "",
            preservedColF: existingSourceRow[5] ?? "",
            preservedColG: existingSourceRow[6] ?? "",
          }),
          true,
        );
      } else {
        return false;
      }

      if (sourceMeta && sourceIdx >= 1) {
        await this.deleteRowIndicesInTab(sourceMeta, [sourceIdx]);
      }
      return true;
    });
  }

  /**
   * Updates Col I (event date) and optionally Col H (title) / Col B (customer) of an already-paid
   * row in place on `locator.tab` without modifying payment date (Col A), accounting amounts
   * (Col D/E), receipt status (Col G), formulas, or formatting.
   */
  async updatePaidRow(locator: SheetRowLocator, next: SheetPaidRowUpdateInput): Promise<boolean> {
    return this.withWriteLock(async () => {
      const tabMeta = await this.getExistingSheetMeta(locator.tab);
      if (!tabMeta) return false;
      const rows = await this.readGrid(locator.tab);
      const idx = findDynamicRowIndex(rows, locator, new Set(), { paidOnly: true });
      if (idx < 1) return false;
      const rowNum = idx + 1;

      if (next.title !== undefined) {
        const range = encodeURIComponent(`${quoteTab(locator.tab)}!H${rowNum}:I${rowNum}`);
        await this.sheetsRequest(`/values/${range}?valueInputOption=USER_ENTERED`, {
          method: "PUT",
          body: JSON.stringify({
            values: [[sanitizeSheetText(next.title), sanitizeSheetText(next.eventDate)]],
          }),
        });
      } else {
        const range = encodeURIComponent(`${quoteTab(locator.tab)}!I${rowNum}`);
        await this.sheetsRequest(`/values/${range}?valueInputOption=USER_ENTERED`, {
          method: "PUT",
          body: JSON.stringify({
            values: [[sanitizeSheetText(next.eventDate)]],
          }),
        });
      }

      if (next.customer !== undefined) {
        const range = encodeURIComponent(`${quoteTab(locator.tab)}!B${rowNum}`);
        await this.sheetsRequest(`/values/${range}?valueInputOption=USER_ENTERED`, {
          method: "PUT",
          body: JSON.stringify({
            values: [[sanitizeSheetText(next.customer)]],
          }),
        });
      }

      return true;
    });
  }

  /**
   * Updates only Col F ("הנפקתי דרישת תשלום?") on the matching row (preferring an unpaid row,
   * falling back to any matching row) without modifying payment status, amounts, formulas, or formatting.
   */
  async setPaymentRequestIssued(locator: SheetRowLocator, issued: string): Promise<boolean> {
    return this.withWriteLock(async () => {
      const tabMeta = await this.getExistingSheetMeta(locator.tab);
      if (!tabMeta) return false;
      const rows = await this.readGrid(locator.tab);
      let idx = findDynamicRowIndex(rows, locator, new Set(), { unpaidOnly: true });
      if (idx < 1) {
        idx = findDynamicRowIndex(rows, locator);
      }
      if (idx < 1) return false;
      const rowNum = idx + 1;
      const range = encodeURIComponent(`${quoteTab(locator.tab)}!F${rowNum}`);
      await this.sheetsRequest(`/values/${range}?valueInputOption=USER_ENTERED`, {
        method: "PUT",
        body: JSON.stringify({
          values: [[sanitizeSheetText(issued)]],
        }),
      });
      return true;
    });
  }

  async markRowPaid(locator: SheetRowLocator, paid: SheetMarkPaidInput): Promise<boolean> {
    return this.withWriteLock(async () => {
      if (locator.tab === paid.targetTab) {
        const targetMeta = await this.ensureTab(paid.targetTab);
        const rows = await this.readGrid(paid.targetTab);
        const idx = findDynamicRowIndex(rows, locator, new Set(), {
          unpaidOnly: true,
          allowPaidText: paid.receivedText,
        });
        if (idx < 1) return false;
        const rowNum = idx + 1;
        const existingRow = rows[idx] ?? [];
        const range = encodeURIComponent(`${quoteTab(paid.targetTab)}!A${rowNum}:I${rowNum}`);
        await this.sheetsRequest(`/values/${range}?valueInputOption=USER_ENTERED`, {
          method: "PUT",
          body: JSON.stringify({
            values: [
              [
                sanitizeSheetText(paid.receivedText),
                sanitizeSheetText(paid.customer ?? existingRow[1] ?? locator.customer),
                existingRow[2] ?? "",
                paid.grossAmount !== undefined && paid.grossAmount !== null
                  ? paid.grossAmount
                  : (existingRow[3] ?? ""),
                paid.netAmount !== undefined && paid.netAmount !== null
                  ? paid.netAmount
                  : (existingRow[4] ?? ""),
                paid.paymentRequestIssued || (existingRow[5] ?? ""),
                sanitizeSheetText(paid.receiptIssued || (existingRow[6] ?? "")),
                sanitizeSheetText(existingRow[7] ?? paid.title ?? locator.title ?? ""),
                sanitizeSheetText(paid.eventDate || existingRow[8] || locator.date),
              ],
            ],
          }),
        });
        await this.formatRowCells(targetMeta.sheetId, idx, false);
        return true;
      }

      // Cross-year settlement: payment/receipt year differs from the unpaid row's tab.
      // Write to paid.targetTab FIRST (never lose data), then delete from locator.tab.
      const sourceMeta = await this.getExistingSheetMeta(locator.tab);
      let sourceIdx = -1;
      let existingSourceRow: string[] = [];
      if (sourceMeta) {
        const sourceRows = await this.readGrid(locator.tab);
        sourceIdx = findDynamicRowIndex(sourceRows, locator, new Set(), { unpaidOnly: true });
        if (sourceIdx >= 1) {
          existingSourceRow = sourceRows[sourceIdx] ?? [];
        }
      }

      const targetMeta = await this.ensureTab(paid.targetTab);
      const targetRows = await this.readGrid(paid.targetTab);
      const destOpts: FindDynamicRowOptions = {
        unpaidOnly: true,
        allowPaidText: paid.receivedText,
      };
      let destIdx = findDynamicRowIndex(targetRows, locator, new Set(), destOpts);
      if (destIdx < 1 && paid.customer && normCell(paid.customer) !== normCell(locator.customer)) {
        destIdx = findDynamicRowIndex(
          targetRows,
          { customer: paid.customer, date: paid.eventDate ?? locator.date, title: paid.title ?? locator.title },
          new Set(),
          destOpts,
        );
      }

      if (destIdx >= 1) {
        // User already moved the unpaid row to the target year tab, or this is an idempotent retry.
        const rowNum = destIdx + 1;
        const existingDestRow = targetRows[destIdx] ?? [];
        const range = encodeURIComponent(`${quoteTab(paid.targetTab)}!A${rowNum}:I${rowNum}`);
        await this.sheetsRequest(`/values/${range}?valueInputOption=USER_ENTERED`, {
          method: "PUT",
          body: JSON.stringify({
            values: [
              [
                sanitizeSheetText(paid.receivedText),
                sanitizeSheetText(
                  paid.customer ?? existingDestRow[1] ?? existingSourceRow[1] ?? locator.customer,
                ),
                existingDestRow[2] || existingSourceRow[2] || "",
                paid.grossAmount !== undefined && paid.grossAmount !== null
                  ? paid.grossAmount
                  : (existingDestRow[3] ?? existingSourceRow[3] ?? ""),
                paid.netAmount !== undefined && paid.netAmount !== null
                  ? paid.netAmount
                  : (existingDestRow[4] ?? existingSourceRow[4] ?? ""),
                paid.paymentRequestIssued || existingDestRow[5] || existingSourceRow[5] || "",
                sanitizeSheetText(
                  paid.receiptIssued || existingDestRow[6] || existingSourceRow[6] || "",
                ),
                sanitizeSheetText(
                  existingDestRow[7] || existingSourceRow[7] || paid.title || locator.title || "",
                ),
                sanitizeSheetText(
                  paid.eventDate || existingDestRow[8] || existingSourceRow[8] || locator.date,
                ),
              ],
            ],
          }),
        });
        await this.formatRowCells(targetMeta.sheetId, destIdx, false);
      } else if (sourceIdx >= 1) {
        const grossFallback =
          existingSourceRow[3] !== undefined && existingSourceRow[3] !== ""
            ? Number(existingSourceRow[3])
            : null;
        const netFallback =
          existingSourceRow[4] !== undefined && existingSourceRow[4] !== ""
            ? Number(existingSourceRow[4])
            : null;
        await this.appendRowToTabLocked(
          paid.targetTab,
          this.buildPaidRowValues({
            tab: paid.targetTab,
            receivedText: paid.receivedText,
            customer: paid.customer ?? existingSourceRow[1] ?? locator.customer,
            grossAmount:
              paid.grossAmount !== undefined && paid.grossAmount !== null
                ? paid.grossAmount
                : Number.isFinite(grossFallback)
                  ? grossFallback
                  : null,
            netAmount:
              paid.netAmount !== undefined && paid.netAmount !== null
                ? paid.netAmount
                : Number.isFinite(netFallback)
                  ? netFallback
                  : null,
            receiptIssued: paid.receiptIssued || (existingSourceRow[6] ?? ""),
            title: existingSourceRow[7] || paid.title || locator.title || "",
            eventDate: paid.eventDate || existingSourceRow[8] || locator.date,
            preservedColC: existingSourceRow[2] ?? "",
            preservedColF: paid.paymentRequestIssued || (existingSourceRow[5] ?? ""),
          }),
          false,
        );
      } else {
        return false;
      }

      if (sourceMeta && sourceIdx >= 1) {
        await this.deleteRowIndicesInTab(sourceMeta, [sourceIdx]);
      }
      return true;
    });
  }

  /**
   * Reverts a previously settled row back to unpaid (`"טרם"` bold red, clearing Col G),
   * moving it back to the event date's year tab if it had settled into a different year.
   */
  async revertRowToUnpaid(locator: SheetRowLocator, next: SheetUnpaidRowInput): Promise<boolean> {
    return this.withWriteLock(async () => {
      const sourceMeta = await this.getExistingSheetMeta(locator.tab);
      if (!sourceMeta) return false;
      const sourceRows = await this.readGrid(locator.tab);
      const sourceIdx = findDynamicRowIndex(sourceRows, locator);
      if (sourceIdx < 1) return false;
      const existingRow = sourceRows[sourceIdx] ?? [];

      if (locator.tab === next.tab) {
        const rowNum = sourceIdx + 1;
        const range = encodeURIComponent(`${quoteTab(locator.tab)}!A${rowNum}:I${rowNum}`);
        await this.sheetsRequest(`/values/${range}?valueInputOption=USER_ENTERED`, {
          method: "PUT",
          body: JSON.stringify({
            values: [
              [
                "טרם",
                sanitizeSheetText(next.customer),
                existingRow[2] ?? "",
                next.grossAmount ?? "",
                next.netAmount ?? "",
                existingRow[5] ?? "",
                "",
                sanitizeSheetText(next.title),
                sanitizeSheetText(next.eventDate),
              ],
            ],
          }),
        });
        await this.formatRowCells(sourceMeta.sheetId, sourceIdx, true);
        return true;
      }

      // Row had moved to another year on settlement: recreate unpaid row in event year tab first, then delete from settled tab.
      await this.appendRowToTabLocked(
        next.tab,
        this.buildUnpaidRowValues({
          ...next,
          preservedColC: existingRow[2] ?? "",
          preservedColF: existingRow[5] ?? "",
          preservedColG: "",
        }),
        true,
      );
      await this.deleteRowIndicesInTab(sourceMeta, [sourceIdx]);
      return true;
    });
  }

  async deleteMatchingRows(locators: readonly SheetRowLocator[]): Promise<number> {
    if (locators.length === 0) return 0;

    return this.withWriteLock(async () => {
      const byTab = new Map<string, SheetRowLocator[]>();
      for (const loc of locators) {
        const list = byTab.get(loc.tab) ?? [];
        list.push(loc);
        byTab.set(loc.tab, list);
      }

      let totalDeleted = 0;
      for (const [tabName, tabLocators] of byTab.entries()) {
        const tabMeta = await this.getExistingSheetMeta(tabName);
        if (!tabMeta) continue;
        const rows = await this.readGrid(tabName);
        const matched = new Set<number>();
        for (const loc of tabLocators) {
          // NEVER delete an already-settled (paid) row!
          const idx = findDynamicRowIndex(rows, loc, matched, { unpaidOnly: true });
          if (idx >= 1) matched.add(idx);
        }
        if (matched.size > 0) {
          totalDeleted += await this.deleteRowIndicesInTab(tabMeta, matched);
        }
      }
      return totalDeleted;
    });
  }

  /**
   * Deletes a single previously settled paid row matching `(customer, eventDate, receivedText)` and
   * optional exact `title` (plus optional `grossAmount` to disambiguate same-date partial payments).
   * Requires a non-empty `receivedText` match on Col A so unpaid `"טרם"` rows or unrelated dates
   * are never deleted.
   */
  async deletePaidRow(
    locator: SheetRowLocator,
    opts: { receivedText: string; grossAmount?: number | null },
  ): Promise<boolean> {
    const targetReceived = normalizeSheetDateCell(opts.receivedText);
    if (!targetReceived || isUnpaidStatusCell(targetReceived)) return false;
    const targetAmount =
      opts.grossAmount !== undefined &&
      opts.grossAmount !== null &&
      Number.isFinite(opts.grossAmount)
        ? opts.grossAmount
        : null;

    return this.withWriteLock(async () => {
      const tabMeta = await this.getExistingSheetMeta(locator.tab);
      if (!tabMeta) return false;
      const rows = await this.readGrid(locator.tab);
      const targetCustomer = normCell(locator.customer);
      const targetDate = normalizeSheetDateCell(locator.date);
      const targetTitle = locator.title ? normCell(locator.title) : "";

      const byReceivedCustomerDate: number[] = [];
      const exactTitleCandidates: number[] = [];
      for (let i = 1; i < rows.length; i += 1) {
        const r = rows[i] ?? [];
        if (normalizeSheetDateCell(r[0]) !== targetReceived) continue;
        if (normCell(r[1]) !== targetCustomer) continue;
        if (normalizeSheetDateCell(r[8]) !== targetDate) continue;
        byReceivedCustomerDate.push(i);
        if (targetTitle && normCell(r[7]) === targetTitle) {
          exactTitleCandidates.push(i);
        }
      }

      let candidates =
        exactTitleCandidates.length > 0
          ? exactTitleCandidates
          : locator.strictTitle && targetTitle
            ? []
            : byReceivedCustomerDate.length === 1
              ? byReceivedCustomerDate
              : [];

      if (targetAmount !== null && candidates.length > 1) {
        const exactAmountCandidates = candidates.filter((idx) => {
          const parsed = parseSheetNumberCell(rows[idx]?.[3]);
          return parsed !== null && Math.abs(parsed - targetAmount) <= 0.01;
        });
        if (exactAmountCandidates.length > 0) {
          candidates = exactAmountCandidates;
        }
      }

      if (candidates.length === 0) return false;
      if (!targetTitle && candidates.length > 1) return false;

      const targetIdx = candidates[candidates.length - 1]!;
      await this.deleteRowIndicesInTab(tabMeta, [targetIdx]);
      return true;
    });
  }
}

export function createIncomeSheetClient(cfg: IncomeSheetConfig | null): IncomeSheetClient {
  if (!cfg) return new NoopIncomeSheetClient();
  return new GoogleIncomeSheetClient(cfg);
}
