import crypto from "node:crypto";
import type { Performance, RuntimeConfig } from "../shared/types.js";
import type { IncomeSheetConfig } from "./config.js";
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

interface ServiceAccountKey {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export interface SheetTabMeta {
  sheetId: number;
  title: string;
  rightToLeft: boolean;
}

export interface SheetRowLocator {
  /** 4-digit calendar year tab where this row currently lives (e.g. "2026"). */
  tab: string;
  customer: string;
  date: string; // D.M.YY
  title?: string | null;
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
  grossAmount?: number | null;
  netAmount?: number | null;
  customer?: string;
  title?: string;
  eventDate?: string;
}

export interface IncomeSheetClient {
  readonly enabled: boolean;
  appendUnpaidRow(row: SheetUnpaidRowInput): Promise<void>;
  appendPaidRow(row: SheetPaidRowInput): Promise<void>;
  updateUnpaidRow(locator: SheetRowLocator, next: SheetUnpaidRowInput): Promise<boolean>;
  markRowPaid(locator: SheetRowLocator, paid: SheetMarkPaidInput): Promise<boolean>;
  deleteMatchingRows(locators: readonly SheetRowLocator[]): Promise<number>;
}

export function buildSheetRowDescriptor(
  performance: Performance,
  cfg: RuntimeConfig,
): { customer: string; date: string; year: string | null; title: string; amount: number | null } {
  const customer = (performance.customer_payer_name || "").trim() || performance.customer_name.trim();
  const baseTitle = resolveEventTitle(performance, cfg);
  const title =
    performance.event_kind === "lesson"
      ? `${baseTitle} ${performance.customer_name}`.trim()
      : `${baseTitle}${performance.location ? ` – ${performance.location}` : ""}`.trim();
  return {
    customer,
    date: formatSheetDate(performance.event_date),
    year: extractSheetYear(performance.event_date),
    title,
    amount: performance.price_ils,
  };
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
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/**
 * Pure dynamic row lookup matching `(Col B: customer, Col I: event date)` with optional
 * `Col H: event title` tie-breaker. Returns 0-based row indices in the sheet (row 0 = header).
 */
export function findDynamicRowIndex(
  rows: ReadonlyArray<ReadonlyArray<unknown>>,
  locator: Pick<SheetRowLocator, "customer" | "date" | "title">,
  excludeIndices: ReadonlySet<number> = new Set(),
): number {
  const targetCustomer = normCell(locator.customer);
  const targetDate = normCell(locator.date);
  const targetTitle = locator.title ? normCell(locator.title) : "";

  const candidates: number[] = [];
  // Scan rows starting at index 1 (skip header row 0)
  for (let i = 1; i < rows.length; i += 1) {
    if (excludeIndices.has(i)) continue;
    const r = rows[i] ?? [];
    const colCustomer = normCell(r[1]);
    const colDate = normCell(r[8]);
    if (colCustomer === targetCustomer && colDate === targetDate) {
      candidates.push(i);
    }
  }
  if (candidates.length === 0) return -1;
  if (candidates.length === 1 || !targetTitle) return candidates[candidates.length - 1]!;

  // Disambiguate when the same customer has multiple events on the same date.
  const exactTitle = candidates.find((idx) => normCell(rows[idx]?.[7]) === targetTitle);
  if (exactTitle !== undefined) return exactTitle;

  const unpaidCandidate = candidates.find((idx) => normCell(rows[idx]?.[0]) === "טרם");
  return unpaidCandidate ?? candidates[candidates.length - 1]!;
}

function parseServiceAccount(raw: string): ServiceAccountKey {
  const trimmed = raw.trim();
  const jsonText = trimmed.startsWith("{")
    ? trimmed
    : Buffer.from(trimmed, "base64").toString("utf8");
  const parsed = JSON.parse(jsonText) as Partial<ServiceAccountKey>;
  if (!parsed.client_email || !parsed.private_key) {
    throw new Error("Invalid GOOGLE_SERVICE_ACCOUNT_JSON_B64: missing client_email or private_key");
  }
  return {
    client_email: parsed.client_email,
    private_key: parsed.private_key,
    token_uri: parsed.token_uri || "https://oauth2.googleapis.com/token",
  };
}

function base64Url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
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
  async markRowPaid(): Promise<boolean> {
    return false;
  }
  async deleteMatchingRows(): Promise<number> {
    return 0;
  }
}

export class GoogleIncomeSheetClient implements IncomeSheetClient {
  readonly enabled = true;
  private readonly cfg: IncomeSheetConfig;
  private readonly sa: ServiceAccountKey;
  private readonly fetchImpl: typeof fetch;
  private cachedToken: { token: string; expiresAtMs: number } | null = null;
  private sheetMetaCache: Map<string, SheetTabMeta> | null = null;
  private ensureTabInFlight = new Map<string, Promise<number>>();

  constructor(cfg: IncomeSheetConfig, fetchImpl: typeof fetch = fetch) {
    this.cfg = cfg;
    this.sa = parseServiceAccount(cfg.serviceAccountRaw);
    this.fetchImpl = fetchImpl;
  }

  private async getAccessToken(): Promise<string> {
    const now = Date.now();
    if (this.cachedToken && this.cachedToken.expiresAtMs - 60_000 > now) {
      return this.cachedToken.token;
    }
    const iat = Math.floor(now / 1000);
    const exp = iat + 3600;
    const tokenUri = this.sa.token_uri || "https://oauth2.googleapis.com/token";
    const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const payload = base64Url(
      JSON.stringify({
        iss: this.sa.client_email,
        scope: SHEETS_SCOPE,
        aud: tokenUri,
        iat,
        exp,
      }),
    );
    const signingInput = `${header}.${payload}`;
    const signer = crypto.createSign("RSA-SHA256");
    signer.update(signingInput);
    const signature = base64Url(signer.sign(this.sa.private_key));
    const assertion = `${signingInput}.${signature}`;

    const resp = await this.fetchImpl(tokenUri, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const data = (await resp.json()) as { access_token?: string; expires_in?: number; error?: string };
    if (!resp.ok || !data.access_token) {
      throw new Error(`Google token exchange failed: ${data.error || resp.status}`);
    }
    this.cachedToken = {
      token: data.access_token,
      expiresAtMs: now + (data.expires_in ?? 3600) * 1000,
    };
    return data.access_token;
  }

  private async sheetsRequest<T>(pathSuffix: string, init: RequestInit = {}): Promise<T> {
    const token = await this.getAccessToken();
    const url = `${SHEETS_BASE}/${encodeURIComponent(this.cfg.sheetId)}${pathSuffix}`;
    const resp = await this.fetchImpl(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      throw new Error(`Google Sheets API HTTP ${resp.status}: ${body.slice(0, 300)}`);
    }
    return (await resp.json()) as T;
  }

  private async loadSheetMetadata(forceRefresh = false): Promise<Map<string, SheetTabMeta>> {
    if (this.sheetMetaCache && !forceRefresh) return this.sheetMetaCache;
    const meta = await this.sheetsRequest<{
      sheets?: Array<{
        properties?: { sheetId?: number; title?: string; rightToLeft?: boolean };
      }>;
    }>("?fields=sheets.properties(sheetId,title,rightToLeft)");
    const map = new Map<string, SheetTabMeta>();
    for (const s of meta.sheets ?? []) {
      const title = s.properties?.title;
      const sheetId = s.properties?.sheetId;
      if (title && sheetId !== undefined) {
        map.set(title, {
          sheetId,
          title,
          rightToLeft: Boolean(s.properties?.rightToLeft),
        });
      }
    }
    this.sheetMetaCache = map;
    return map;
  }

  private async getExistingSheetId(tabName: string): Promise<number | null> {
    const meta = await this.loadSheetMetadata(false);
    const cached = meta.get(tabName);
    if (cached) return cached.sheetId;
    // Refresh once in case the tab was added externally since startup.
    const refreshed = await this.loadSheetMetadata(true);
    return refreshed.get(tabName)?.sheetId ?? null;
  }

  private async ensureTab(tabName: string): Promise<number> {
    const cached = this.sheetMetaCache?.get(tabName);
    if (cached) return cached.sheetId;

    const existingPromise = this.ensureTabInFlight.get(tabName);
    if (existingPromise) return existingPromise;

    const task = this.ensureTabInternal(tabName).finally(() => {
      this.ensureTabInFlight.delete(tabName);
    });
    this.ensureTabInFlight.set(tabName, task);
    return task;
  }

  private async ensureTabInternal(tabName: string): Promise<number> {
    const meta = await this.loadSheetMetadata(true);
    const already = meta.get(tabName);
    if (already) return already.sheetId;

    const template = pickTemplateYearTab(Array.from(meta.values()), this.cfg.templateTabName);
    let newSheetId: number;
    try {
      const addRes = await this.sheetsRequest<{
        replies?: Array<{ addSheet?: { properties?: { sheetId?: number } } }>;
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
      const createdId = addRes.replies?.[0]?.addSheet?.properties?.sheetId;
      if (createdId === undefined) {
        throw new Error(`Failed to read sheetId for newly created tab "${tabName}"`);
      }
      newSheetId = createdId;
    } catch (err) {
      // Handle race where another process/user created the same year tab concurrently.
      const msg = err instanceof Error ? err.message : String(err);
      if (/already exists/i.test(msg)) {
        const refreshed = await this.loadSheetMetadata(true);
        const found = refreshed.get(tabName);
        if (found) return found.sheetId;
      }
      throw err;
    }

    const currencyFormatRequest = {
      repeatCell: {
        range: {
          sheetId: newSheetId,
          startRowIndex: 1,
          endRowIndex: 1000,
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

    meta.set(tabName, {
      sheetId: newSheetId,
      title: tabName,
      rightToLeft: Boolean(template?.rightToLeft),
    });
    return newSheetId;
  }

  private async readGrid(tabName: string): Promise<string[][]> {
    const range = encodeURIComponent(`${quoteTab(tabName)}!A1:I`);
    const data = await this.sheetsRequest<{ values?: string[][] }>(`/values/${range}`);
    return data.values ?? [];
  }

  private async formatStatusCell(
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
        ],
      }),
    });
  }

  /**
   * Deletes only columns A..I of the specified 0-based rows (shifting A..I cells up)
   * so the summary formulas in K1:M2 (`=SUM(D2:D)`, `=SUM(E2:E)`, `סה"כ`) are never deleted.
   */
  private async deleteRowIndicesInTab(sheetId: number, indices: Iterable<number>): Promise<number> {
    const sortedDesc = Array.from(new Set(indices))
      .filter((idx) => idx >= 1)
      .sort((a, b) => b - a);
    if (sortedDesc.length === 0) return 0;

    await this.sheetsRequest(":batchUpdate", {
      method: "POST",
      body: JSON.stringify({
        requests: sortedDesc.map((rowIdx) => ({
          deleteRange: {
            range: {
              sheetId,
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
    return sortedDesc.length;
  }

  private parseAppendedRowIndex(updatedRange: string | undefined, fallbackIdx: number): number {
    if (updatedRange) {
      const m = /!A(\d+)/.exec(updatedRange);
      if (m) return Number.parseInt(m[1]!, 10) - 1;
    }
    return fallbackIdx;
  }

  private async appendRowToTab(
    tabName: string,
    rowValues: Array<string | number>,
    isUnpaid: boolean,
  ): Promise<void> {
    const sheetId = await this.ensureTab(tabName);
    const existing = await this.readGrid(tabName);
    const nextRowOneBased = Math.max(2, existing.length + 1);
    const range = encodeURIComponent(
      `${quoteTab(tabName)}!A${nextRowOneBased}:I${nextRowOneBased}`,
    );
    const res = await this.sheetsRequest<{ updates?: { updatedRange?: string } }>(
      `/values/${range}:append?valueInputOption=USER_ENTERED&insertDataOption=OVERWRITE`,
      {
        method: "POST",
        body: JSON.stringify({ values: [rowValues] }),
      },
    );
    const rowIdx = this.parseAppendedRowIndex(res.updates?.updatedRange, nextRowOneBased - 1);
    await this.formatStatusCell(sheetId, rowIdx, isUnpaid);
  }

  async appendUnpaidRow(row: SheetUnpaidRowInput): Promise<void> {
    await this.appendRowToTab(
      row.tab,
      [
        "טרם",
        row.customer,
        row.preservedColC ?? "",
        row.grossAmount ?? "",
        row.netAmount ?? "",
        row.preservedColF ?? "",
        row.preservedColG ?? "",
        row.title,
        row.eventDate,
      ],
      true,
    );
  }

  async appendPaidRow(row: SheetPaidRowInput): Promise<void> {
    await this.appendRowToTab(
      row.tab,
      [
        row.receivedText,
        row.customer,
        row.preservedColC ?? "",
        row.grossAmount ?? "",
        row.netAmount ?? "",
        row.preservedColF ?? "",
        row.receiptIssued,
        row.title,
        row.eventDate,
      ],
      false,
    );
  }

  async updateUnpaidRow(locator: SheetRowLocator, next: SheetUnpaidRowInput): Promise<boolean> {
    if (locator.tab === next.tab) {
      const sheetId = await this.getExistingSheetId(locator.tab);
      if (sheetId === null) return false;
      const rows = await this.readGrid(locator.tab);
      const idx = findDynamicRowIndex(rows, locator);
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
              next.customer,
              existingRow[2] ?? "",
              next.grossAmount ?? "",
              next.netAmount ?? "",
              existingRow[5] ?? "",
              existingRow[6] ?? "",
              next.title,
              next.eventDate,
            ],
          ],
        }),
      });
      return true;
    }

    // Event was rescheduled across calendar years: move unpaid row to next.tab.
    const sourceSheetId = await this.getExistingSheetId(locator.tab);
    let sourceIdx = -1;
    let existingSourceRow: string[] = [];
    if (sourceSheetId !== null) {
      const sourceRows = await this.readGrid(locator.tab);
      sourceIdx = findDynamicRowIndex(sourceRows, locator);
      if (sourceIdx >= 1) {
        existingSourceRow = sourceRows[sourceIdx] ?? [];
      }
    }

    await this.ensureTab(next.tab);
    const destRows = await this.readGrid(next.tab);
    const destIdx = findDynamicRowIndex(destRows, locator);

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
              next.customer,
              existingDestRow[2] || existingSourceRow[2] || "",
              next.grossAmount ?? "",
              next.netAmount ?? "",
              existingDestRow[5] || existingSourceRow[5] || "",
              existingDestRow[6] || existingSourceRow[6] || "",
              next.title,
              next.eventDate,
            ],
          ],
        }),
      });
    } else if (sourceIdx >= 1) {
      await this.appendUnpaidRow({
        ...next,
        preservedColC: existingSourceRow[2] ?? "",
        preservedColF: existingSourceRow[5] ?? "",
        preservedColG: existingSourceRow[6] ?? "",
      });
    } else {
      return false;
    }

    if (sourceSheetId !== null && sourceIdx >= 1) {
      await this.deleteRowIndicesInTab(sourceSheetId, [sourceIdx]);
    }
    return true;
  }

  async markRowPaid(locator: SheetRowLocator, paid: SheetMarkPaidInput): Promise<boolean> {
    if (locator.tab === paid.targetTab) {
      const targetSheetId = await this.ensureTab(paid.targetTab);
      const rows = await this.readGrid(paid.targetTab);
      const idx = findDynamicRowIndex(rows, locator);
      if (idx < 1) return false;
      const rowNum = idx + 1;
      const existingRow = rows[idx] ?? [];
      const range = encodeURIComponent(`${quoteTab(paid.targetTab)}!A${rowNum}:I${rowNum}`);
      await this.sheetsRequest(`/values/${range}?valueInputOption=USER_ENTERED`, {
        method: "PUT",
        body: JSON.stringify({
          values: [
            [
              paid.receivedText,
              paid.customer ?? existingRow[1] ?? locator.customer,
              existingRow[2] ?? "",
              paid.grossAmount !== undefined && paid.grossAmount !== null
                ? paid.grossAmount
                : (existingRow[3] ?? ""),
              paid.netAmount !== undefined && paid.netAmount !== null
                ? paid.netAmount
                : (existingRow[4] ?? ""),
              existingRow[5] ?? "",
              paid.receiptIssued || (existingRow[6] ?? ""),
              existingRow[7] ?? paid.title ?? locator.title ?? "",
              existingRow[8] ?? paid.eventDate ?? locator.date,
            ],
          ],
        }),
      });
      await this.formatStatusCell(targetSheetId, idx, false);
      return true;
    }

    // Cross-year settlement: payment/receipt year differs from the unpaid row's tab.
    // Move the settled row into paid.targetTab (creating the tab if needed) and remove from locator.tab.
    const sourceSheetId = await this.getExistingSheetId(locator.tab);
    let sourceIdx = -1;
    let existingSourceRow: string[] = [];
    if (sourceSheetId !== null) {
      const sourceRows = await this.readGrid(locator.tab);
      sourceIdx = findDynamicRowIndex(sourceRows, locator);
      if (sourceIdx >= 1) {
        existingSourceRow = sourceRows[sourceIdx] ?? [];
      }
    }

    const targetSheetId = await this.ensureTab(paid.targetTab);
    const targetRows = await this.readGrid(paid.targetTab);
    const destIdx = findDynamicRowIndex(targetRows, locator);

    if (destIdx >= 1) {
      // User already copied/moved the unpaid row into the target year tab: mark it paid in place.
      const rowNum = destIdx + 1;
      const existingDestRow = targetRows[destIdx] ?? [];
      const range = encodeURIComponent(`${quoteTab(paid.targetTab)}!A${rowNum}:I${rowNum}`);
      await this.sheetsRequest(`/values/${range}?valueInputOption=USER_ENTERED`, {
        method: "PUT",
        body: JSON.stringify({
          values: [
            [
              paid.receivedText,
              paid.customer ?? existingDestRow[1] ?? existingSourceRow[1] ?? locator.customer,
              existingDestRow[2] || existingSourceRow[2] || "",
              paid.grossAmount !== undefined && paid.grossAmount !== null
                ? paid.grossAmount
                : (existingDestRow[3] ?? existingSourceRow[3] ?? ""),
              paid.netAmount !== undefined && paid.netAmount !== null
                ? paid.netAmount
                : (existingDestRow[4] ?? existingSourceRow[4] ?? ""),
              existingDestRow[5] || existingSourceRow[5] || "",
              paid.receiptIssued || existingDestRow[6] || existingSourceRow[6] || "",
              existingDestRow[7] || existingSourceRow[7] || paid.title || locator.title || "",
              existingDestRow[8] || existingSourceRow[8] || paid.eventDate || locator.date,
            ],
          ],
        }),
      });
      await this.formatStatusCell(targetSheetId, destIdx, false);
    } else if (sourceIdx >= 1) {
      const grossFallback =
        existingSourceRow[3] !== undefined && existingSourceRow[3] !== ""
          ? Number(existingSourceRow[3])
          : null;
      const netFallback =
        existingSourceRow[4] !== undefined && existingSourceRow[4] !== ""
          ? Number(existingSourceRow[4])
          : null;
      await this.appendPaidRow({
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
        eventDate: existingSourceRow[8] || paid.eventDate || locator.date,
        preservedColC: existingSourceRow[2] ?? "",
        preservedColF: existingSourceRow[5] ?? "",
      });
    } else {
      return false;
    }

    if (sourceSheetId !== null && sourceIdx >= 1) {
      await this.deleteRowIndicesInTab(sourceSheetId, [sourceIdx]);
    }
    return true;
  }

  async deleteMatchingRows(locators: readonly SheetRowLocator[]): Promise<number> {
    if (locators.length === 0) return 0;

    const byTab = new Map<string, SheetRowLocator[]>();
    for (const loc of locators) {
      const list = byTab.get(loc.tab) ?? [];
      list.push(loc);
      byTab.set(loc.tab, list);
    }

    let totalDeleted = 0;
    for (const [tabName, tabLocators] of byTab.entries()) {
      const sheetId = await this.getExistingSheetId(tabName);
      if (sheetId === null) continue;
      const rows = await this.readGrid(tabName);
      const matched = new Set<number>();
      for (const loc of tabLocators) {
        const idx = findDynamicRowIndex(rows, loc, matched);
        if (idx >= 1) matched.add(idx);
      }
      if (matched.size > 0) {
        totalDeleted += await this.deleteRowIndicesInTab(sheetId, matched);
      }
    }
    return totalDeleted;
  }
}

export function createIncomeSheetClient(cfg: IncomeSheetConfig | null): IncomeSheetClient {
  if (!cfg) return new NoopIncomeSheetClient();
  return new GoogleIncomeSheetClient(cfg);
}
