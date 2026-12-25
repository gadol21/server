import crypto from "node:crypto";
import type { Performance, RuntimeConfig } from "../shared/types.js";
import type { IncomeSheetConfig } from "./config.js";
import { resolveEventTitle } from "./messaging.js";
import { formatSheetDate } from "./time.js";

const SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets";
const SHEETS_BASE = "https://sheets.googleapis.com/v4/spreadsheets";

interface ServiceAccountKey {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export interface SheetRowLocator {
  customer: string;
  date: string; // D.M.YY
  title?: string | null;
}

export interface SheetUnpaidRowInput {
  customer: string;
  grossAmount: number | null;
  netAmount: number | null;
  title: string;
  eventDate: string; // D.M.YY
}

export interface SheetPaidRowInput {
  receivedText: string; // D.M.YY or "שולם במזומן D.M.YY"
  customer: string;
  grossAmount: number | null;
  netAmount: number | null;
  receiptIssued: string; // "כן" | "להנפיק קבלה" | ""
  title: string;
  eventDate: string; // D.M.YY
}

export interface IncomeSheetClient {
  readonly enabled: boolean;
  appendUnpaidRow(row: SheetUnpaidRowInput): Promise<void>;
  appendPaidRow(row: SheetPaidRowInput): Promise<void>;
  updateUnpaidRow(locator: SheetRowLocator, next: SheetUnpaidRowInput): Promise<boolean>;
  markRowPaid(
    locator: SheetRowLocator,
    paid: {
      receivedText: string;
      receiptIssued: string;
      grossAmount?: number | null;
      netAmount?: number | null;
      customer?: string;
    },
  ): Promise<boolean>;
  deleteMatchingRows(locators: readonly SheetRowLocator[]): Promise<number>;
}

export function buildSheetRowDescriptor(
  performance: Performance,
  cfg: RuntimeConfig,
): { customer: string; date: string; title: string; amount: number | null } {
  const customer = (performance.customer_payer_name || "").trim() || performance.customer_name.trim();
  const baseTitle = resolveEventTitle(performance, cfg);
  const title =
    performance.event_kind === "lesson"
      ? `${baseTitle} ${performance.customer_name}`.trim()
      : `${baseTitle}${performance.location ? ` – ${performance.location}` : ""}`.trim();
  return {
    customer,
    date: formatSheetDate(performance.event_date),
    title,
    amount: performance.price_ils,
  };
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
  locator: SheetRowLocator,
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
  private cachedToken: { token: string; expiresAtMs: number } | null = null;
  private cachedSheetId: number | null = null;

  constructor(cfg: IncomeSheetConfig) {
    this.cfg = cfg;
    this.sa = parseServiceAccount(cfg.serviceAccountRaw);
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

    const resp = await fetch(tokenUri, {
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
    const resp = await fetch(url, {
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

  private async getSheetNumericId(): Promise<number> {
    if (this.cachedSheetId !== null) return this.cachedSheetId;
    const meta = await this.sheetsRequest<{
      sheets?: Array<{ properties?: { sheetId?: number; title?: string } }>;
    }>("?fields=sheets.properties(sheetId,title)");
    const found = meta.sheets?.find((s) => s.properties?.title === this.cfg.tabName);
    if (found?.properties?.sheetId === undefined) {
      throw new Error(`Tab "${this.cfg.tabName}" not found in Income Google Sheet`);
    }
    this.cachedSheetId = found.properties.sheetId;
    return this.cachedSheetId;
  }

  private async readGrid(): Promise<string[][]> {
    const range = encodeURIComponent(`${quoteTab(this.cfg.tabName)}!A1:I`);
    const data = await this.sheetsRequest<{ values?: string[][] }>(`/values/${range}`);
    return data.values ?? [];
  }

  private async formatStatusCell(rowIndexZeroBased: number, isUnpaid: boolean): Promise<void> {
    const sheetId = await this.getSheetNumericId();
    const bgColor = isUnpaid
      ? { red: 1, green: 0, blue: 0 }
      : { red: 1, green: 1, blue: 1 };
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

  private parseAppendedRowIndex(updatedRange: string | undefined, fallbackLen: number): number {
    if (updatedRange) {
      const m = /!A(\d+)/.exec(updatedRange);
      if (m) return Number.parseInt(m[1]!, 10) - 1;
    }
    return fallbackLen;
  }

  async appendUnpaidRow(row: SheetUnpaidRowInput): Promise<void> {
    const existing = await this.readGrid();
    const values = [
      [
        "טרם",
        row.customer,
        "",
        row.grossAmount ?? "",
        row.netAmount ?? "",
        "",
        "",
        row.title,
        row.eventDate,
      ],
    ];
    const range = encodeURIComponent(`${quoteTab(this.cfg.tabName)}!A:I`);
    const res = await this.sheetsRequest<{ updates?: { updatedRange?: string } }>(
      `/values/${range}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
      {
        method: "POST",
        body: JSON.stringify({ values }),
      },
    );
    const rowIdx = this.parseAppendedRowIndex(res.updates?.updatedRange, existing.length);
    await this.formatStatusCell(rowIdx, true);
  }

  async appendPaidRow(row: SheetPaidRowInput): Promise<void> {
    const existing = await this.readGrid();
    const values = [
      [
        row.receivedText,
        row.customer,
        "",
        row.grossAmount ?? "",
        row.netAmount ?? "",
        "",
        row.receiptIssued,
        row.title,
        row.eventDate,
      ],
    ];
    const range = encodeURIComponent(`${quoteTab(this.cfg.tabName)}!A:I`);
    const res = await this.sheetsRequest<{ updates?: { updatedRange?: string } }>(
      `/values/${range}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
      {
        method: "POST",
        body: JSON.stringify({ values }),
      },
    );
    const rowIdx = this.parseAppendedRowIndex(res.updates?.updatedRange, existing.length);
    await this.formatStatusCell(rowIdx, false);
  }

  async updateUnpaidRow(locator: SheetRowLocator, next: SheetUnpaidRowInput): Promise<boolean> {
    const rows = await this.readGrid();
    const idx = findDynamicRowIndex(rows, locator);
    if (idx < 0) return false;
    const rowNum = idx + 1;
    const existingRow = rows[idx] ?? [];
    const range = encodeURIComponent(`${quoteTab(this.cfg.tabName)}!A${rowNum}:I${rowNum}`);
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

  async markRowPaid(
    locator: SheetRowLocator,
    paid: {
      receivedText: string;
      receiptIssued: string;
      grossAmount?: number | null;
      netAmount?: number | null;
      customer?: string;
    },
  ): Promise<boolean> {
    const rows = await this.readGrid();
    const idx = findDynamicRowIndex(rows, locator);
    if (idx < 0) return false;
    const rowNum = idx + 1;
    const existingRow = rows[idx] ?? [];
    const range = encodeURIComponent(`${quoteTab(this.cfg.tabName)}!A${rowNum}:I${rowNum}`);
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
            existingRow[7] ?? locator.title ?? "",
            existingRow[8] ?? locator.date,
          ],
        ],
      }),
    });
    await this.formatStatusCell(idx, false);
    return true;
  }

  async deleteMatchingRows(locators: readonly SheetRowLocator[]): Promise<number> {
    if (locators.length === 0) return 0;
    const rows = await this.readGrid();
    const matched = new Set<number>();
    for (const loc of locators) {
      const idx = findDynamicRowIndex(rows, loc, matched);
      if (idx >= 1) matched.add(idx);
    }
    if (matched.size === 0) return 0;

    const sheetId = await this.getSheetNumericId();
    // Delete from bottom to top so earlier row indices don't shift.
    const sortedDesc = Array.from(matched).sort((a, b) => b - a);
    await this.sheetsRequest(":batchUpdate", {
      method: "POST",
      body: JSON.stringify({
        requests: sortedDesc.map((rowIdx) => ({
          deleteDimension: {
            range: {
              sheetId,
              dimension: "ROWS",
              startIndex: rowIdx,
              endIndex: rowIdx + 1,
            },
          },
        })),
      }),
    });
    return sortedDesc.length;
  }
}

export function createIncomeSheetClient(cfg: IncomeSheetConfig | null): IncomeSheetClient {
  if (!cfg) return new NoopIncomeSheetClient();
  return new GoogleIncomeSheetClient(cfg);
}
