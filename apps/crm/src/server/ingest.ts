/**
 * Smart Ingestion Engine (TypeScript port of ingest.py).
 *
 * Parses tables from xlsx / csv / docx / Google Sheets / Google Docs,
 * auto-detects column semantics, normalizes phones & emails, categorizes
 * customers into products, and builds customer cards.
 */
import { unzipSync } from "fflate";
import { XMLParser } from "fast-xml-parser";
import iconv from "iconv-lite";
import {
  FIELD_LABELS,
  type ImportCard,
  type ImportColumnDetail,
  type ImportField,
  type ImportSkippedRow,
} from "../shared/types.js";

export { FIELD_LABELS };

export const MAX_BYTES = 10 * 1024 * 1024;
export const MAX_UNZIPPED = 200 * 1024 * 1024;
export const MAX_ROWS = 5000;
export const PREVIEW_ROWS = 3;

export class IngestError extends Error {
  readonly code: number;

  constructor(message: string, code = 400) {
    super(message);
    this.name = "IngestError";
    this.code = code;
  }
}

export interface RawTable {
  name: string;
  rows: string[][];
}

export interface TableAnalysis {
  name: string;
  has_header: boolean;
  headers: string[];
  rows: string[][];
  fields: ImportField[];
  detail: ImportColumnDetail[];
  first_row_no: number;
}

const SINGLE_FIELDS = new Set<ImportField>([
  "full_name",
  "first_name",
  "last_name",
  "role",
  "organization",
  "city",
]);
const MULTI_FIELDS = new Set<ImportField>(["phone", "email"]);

export const HEADER_SYNONYMS: Record<Exclude<ImportField, "ignore">, string[]> = {
  full_name: [
    "שם מלא",
    "שם איש קשר",
    "איש קשר",
    "שם",
    "שם הלקוח",
    "לקוח",
    "רכזת",
    "רכז",
    "מנהל",
    "מנהלת",
    "מנהל/ת",
    "שם הרכז",
    "שם הרכזת",
    "שם המנהל",
    "contact",
    "contact name",
    "name",
    "full name",
  ],
  first_name: ["שם פרטי", "פרטי", "first name", "firstname"],
  last_name: ["שם משפחה", "משפחה", "last name", "lastname", "surname"],
  role: ["תפקיד", "תואר", "role", "title", "position"],
  organization: [
    "שם המוסד",
    "מוסד",
    "שם הארגון",
    "ארגון",
    "גוף",
    "שם הגוף",
    "עירייה",
    'מתנ"ס',
    "בית ספר",
    "מועדון",
    "גן",
    "שם המועדון",
    "מוסד/ארגון",
    "מקום",
    "שם המקום",
    "company",
    "organization",
    "institution",
  ],
  city: [
    "עיר",
    "עיר/יישוב",
    "יישוב",
    "ישוב",
    "אזור",
    "מועצה",
    "רשות",
    "city",
    "area",
    "region",
    "location",
  ],
  phone: [
    "טלפון",
    "נייד",
    "טל",
    "פלאפון",
    "סלולרי",
    "טלפון נייד",
    "מספר טלפון",
    "מס טלפון",
    "phone",
    "mobile",
    "cell",
    "tel",
  ],
  email: [
    "אימייל",
    "אי מייל",
    'דוא"ל',
    "מייל",
    "כתובת מייל",
    "כתובת אימייל",
    "דואר אלקטרוני",
    "email",
    "e-mail",
    "mail",
  ],
  notes: ["הערות", "הערה", "רקע", "רקע קודם", "פירוט", "תיאור", "notes", "comments", "remarks"],
};

export const CATEGORY_RULES: ReadonlyArray<[string, readonly string[]]> = [
  [
    "early_childhood",
    [
      "פעוטון",
      "גן",
      "גן ילדים",
      "גני ילדים",
      "גיל הרך",
      "גיל רך",
      "ספרייה",
      "ספריה",
      "ספריות",
      "ספריית",
      "הורים וילדים",
      "מעון",
      "משפחתון",
    ],
  ],
  [
    "sing_along",
    [
      "דיור מוגן",
      "50+",
      "ותיק",
      "גיל שלישי",
      "גיל השלישי",
      "שירה בציבור",
      "גמלאים",
      "בית אבות",
      "אזרחים ותיקים",
    ],
  ],
  ["adult_workshop", ["חוג", 'מתנ"ס', "מרכז קהילתי", "מרכז קהילה", "העשרה"]],
];

export const GENERAL_PRODUCT = "general";

export const SHARON_CITIES: readonly string[] = [
  "הרצליה",
  "רמת השרון",
  "רעננה",
  "כפר סבא",
  "הוד השרון",
  "נתניה",
  "כפר יונה",
  "קדימה צורן",
  "צורן",
  "תל מונד",
  "אבן יהודה",
  "כוכב יאיר",
  "צור יצחק",
  "עמק חפר",
  "לב השרון",
  "חבצלת השרון",
  "דרום השרון",
  "חוף השרון",
  "פרדסיה",
  "בני ציון",
  "כפר שמריהו",
  "גליל ים",
  "רשפון",
  "שפיים",
  "יד חנה",
  "אלישמע",
  "בית ברל",
  "נווה ימין",
  "עין ורד",
  "כפר נטר",
  "ביתן אהרון",
  "אביחיל",
  "ארסוף",
];

// --------------------------------------------------------------------------
// Text cleaning
// --------------------------------------------------------------------------
const QUOTES_RE = /["'`´׳״“”‘’]/g;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function clean(value: unknown): string {
  return String(value ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normHeader(s: unknown): string {
  return String(s ?? "")
    .replace(QUOTES_RE, "")
    .toLowerCase()
    .replace(/[\s/\\\-_.:;,()[\]{}|*+]+/g, " ")
    .trim();
}

export function normText(s: unknown): string {
  return String(s ?? "")
    .replace(QUOTES_RE, "")
    .toLowerCase()
    .replace(/[\s/\\\-_.:;,()[\]{}|]+/g, " ")
    .trim();
}

const BLANK_MARKERS = new Set([
  "",
  "-",
  "--",
  "—",
  "–",
  "n/a",
  "na",
  "אין",
  "לא ידוע",
  "לא קיים",
  "null",
  "none",
]);

export function isBlank(value: unknown): boolean {
  return BLANK_MARKERS.has(clean(value).toLowerCase());
}

function uniqueStrings(items: string[]): string[] {
  return Array.from(new Set(items));
}

// --------------------------------------------------------------------------
// Phone and email
// --------------------------------------------------------------------------
function normalizePhoneDigits(digits: string, hadPlus: boolean): string | null {
  let d = digits;
  let plus = hadPlus;
  if (d.startsWith("00")) {
    d = d.slice(2);
    plus = true;
  }
  let national: string;
  if (plus || d.startsWith("972")) {
    if (d.startsWith("972")) {
      national = d.slice(3).replace(/^0+/, "");
    } else {
      return d.length >= 8 && d.length <= 15 ? `+${d}` : null;
    }
  } else if (d.startsWith("0")) {
    national = d.slice(1);
  } else {
    national = d; // Excel strips leading zero: 501234567
  }
  if (/^(?:5\d{8}|7\d{8}|[23489]\d{7})$/.test(national)) {
    return `+972${national}`;
  }
  return null;
}

export function parsePhoneCell(raw: unknown): [string[], string[]] {
  let s = clean(raw).replace(/\.0+$/, "");
  s = s.split(/שלוחה|שלו'|ext\.?|\bx\b/i)[0] ?? "";
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const rawPart of s.split(/[/,;|\n]|(?<![\p{L}\p{N}_])או(?![\p{L}\p{N}_])/u)) {
    const part = rawPart.trim();
    if (!/\d/.test(part)) continue;
    const digits = part.replace(/\D/g, "");
    const phone = normalizePhoneDigits(digits, part.trimStart().startsWith("+"));
    if (phone) valid.push(phone);
    else invalid.push(part);
  }
  return [uniqueStrings(valid), invalid];
}

const EMAIL_RE = /^[^@\s,;<>()[\]"]+@[^@\s,;<>()[\]"]+\.[^@\s,;<>()[\]"]{2,}$/;

export function parseEmailCell(raw: unknown): [string[], string[]] {
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const rawToken of clean(raw).split(/[\s,;]+/)) {
    const trimmed = rawToken.replace(/^[<>.,;]+|[<>.,;]+$/g, "").replace(/^mailto:/i, "");
    if (isBlank(trimmed)) continue;
    if (EMAIL_RE.test(trimmed)) valid.push(trimmed.toLowerCase());
    else invalid.push(trimmed);
  }
  return [uniqueStrings(valid), invalid];
}

export function phoneKey(raw: unknown): string {
  const [valid] = parsePhoneCell(raw);
  if (valid[0]) {
    return valid[0].replace(/\D/g, "");
  }
  return String(raw ?? "").replace(/\D/g, "");
}

export function emailKey(raw: unknown): string {
  const [valid] = parseEmailCell(raw);
  return valid[0] ?? "";
}

export function nameOrgKey(name: unknown, org: unknown): string {
  return `${normText(name)}|${normText(org)}`;
}

// --------------------------------------------------------------------------
// City and region
// --------------------------------------------------------------------------
function cityRegex(city: string): RegExp {
  const body = normText(city)
    .split(" ")
    .map(escapeRegex)
    .join("[\\s\\-]+");
  return new RegExp(`(?<![\\p{L}\\p{N}_])[בלמהו]?${body}(?![\\p{L}\\p{N}_])`, "u");
}

const SHARON_RES: ReadonlyArray<[string, RegExp]> = SHARON_CITIES.map((c) => [c, cityRegex(c)]);

export function findSharonCity(text: string): string {
  const t = normText(text);
  for (const [city, rx] of SHARON_RES) {
    if (rx.test(t)) return city;
  }
  return "";
}

// --------------------------------------------------------------------------
// Product categorization
// --------------------------------------------------------------------------
const FINALS: Record<string, string> = { ן: "נ", ם: "מ", ך: "כ", ף: "פ", ץ: "צ" };

function keywordRegex(kwRaw: string): RegExp {
  const kw = normText(kwRaw);
  const prefix = kw.length >= 5 ? "[והבלכשמ]{0,2}" : "[והבלכש]{0,1}";
  const body = kw
    .split(" ")
    .map(escapeRegex)
    .join("\\s+");
  const lastChar = kw.slice(-1);
  const finalReplacement = FINALS[lastChar];
  let tail: string;
  if (finalReplacement) {
    const bodyPlural = body.slice(0, -1) + finalReplacement;
    tail = `(?:${body}|${bodyPlural}(?:ים|ות))`;
  } else {
    tail = `${body}(?:ים|ות)?`;
  }
  return new RegExp(`(?<![\\p{L}\\p{N}_])${prefix}${tail}(?![\\p{L}\\p{N}_])`, "u");
}

const CATEGORY_RES: ReadonlyArray<[string, ReadonlyArray<[string, RegExp]>]> = CATEGORY_RULES.map(
  ([prod, kws]) => [prod, kws.map((kw) => [kw, keywordRegex(kw)] as [string, RegExp])],
);

export function categorize(org: string, role: string, other: string): [string | null, string[]] {
  const sources: ReadonlyArray<[string, number]> = [
    [normText(org), 3],
    [normText(role), 2],
    [normText(other), 1],
  ];
  const scores = new Map<string, number>();
  const hits = new Map<string, string[]>();

  for (const [prod, rules] of CATEGORY_RES) {
    for (const [kw, rx] of rules) {
      for (const [text, weight] of sources) {
        if (text && rx.test(text)) {
          scores.set(prod, (scores.get(prod) ?? 0) + weight);
          const list = hits.get(prod) ?? [];
          list.push(kw);
          hits.set(prod, list);
          break;
        }
      }
    }
  }

  if (scores.size === 0) return [null, []];
  const ranked = Array.from(scores.entries()).sort((a, b) => b[1] - a[1]);
  const top = ranked[0]!;
  if (ranked.length > 1 && top[1] === ranked[1]![1]) {
    const allHits: string[] = [];
    for (const list of hits.values()) allHits.push(...list);
    return [null, allHits];
  }
  return [top[0], hits.get(top[0]) ?? []];
}

// --------------------------------------------------------------------------
// File parsing (xlsx / docx / csv)
// --------------------------------------------------------------------------
function padTrim(rawRows: string[][], name: string): RawTable {
  const rows = rawRows.map((r) => r.map((c) => clean(c)));
  while (rows.length > 0 && !rows[rows.length - 1]!.some(Boolean)) {
    rows.pop();
  }
  let width = rows.reduce((max, r) => Math.max(max, r.length), 0);
  while (width > 0 && !rows.some((r) => r.length >= width && Boolean(r[width - 1]))) {
    width -= 1;
  }
  const normalized = rows
    .filter((r) => r.some(Boolean))
    .map((r) => {
      const out = r.slice(0, width);
      while (out.length < width) out.push("");
      return out;
    });
  return { name, rows: normalized.slice(0, MAX_ROWS + 20) };
}

function numText(v: string): string {
  const trimmed = v.trim();
  if (!trimmed) return "";
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return trimmed;
  if (Number.isInteger(n)) {
    return n.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 0 });
  }
  // Avoid scientific notation for Excel floats when reasonable.
  const s = n.toString();
  if (!/[eE]/.test(s)) return s;
  return n.toFixed(10).replace(/\.?0+$/, "");
}

function colIndex(ref: string): number {
  const m = /^[A-Za-z]+/.exec(ref);
  if (!m) return 0;
  let n = 0;
  for (const ch of m[0].toUpperCase()) {
    n = n * 26 + ch.charCodeAt(0) - 64;
  }
  return n - 1;
}

type OrderedXmlNode = Record<string, unknown>;

const xmlParser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: false,
  parseTagValue: false,
  parseAttributeValue: false,
  removeNSPrefix: true,
});

function parseXmlOrdered(bytes: Uint8Array): OrderedXmlNode[] {
  const text = new TextDecoder("utf-8").decode(bytes);
  const parsed = xmlParser.parse(text) as unknown;
  return Array.isArray(parsed) ? (parsed as OrderedXmlNode[]) : [];
}

function nodeTag(node: OrderedXmlNode): string | null {
  for (const key of Object.keys(node)) {
    if (key !== ":@" && key !== "#text") return key;
  }
  return null;
}

function nodeChildren(node: OrderedXmlNode, tag: string): OrderedXmlNode[] {
  const val = node[tag];
  return Array.isArray(val) ? (val as OrderedXmlNode[]) : [];
}

function nodeAttrs(node: OrderedXmlNode): Record<string, string> {
  const attrs = node[":@"];
  return attrs && typeof attrs === "object" ? (attrs as Record<string, string>) : {};
}

function collectByTag(nodes: OrderedXmlNode[], targetTag: string, out: OrderedXmlNode[] = []): OrderedXmlNode[] {
  for (const node of nodes) {
    const tag = nodeTag(node);
    if (!tag) continue;
    if (tag === targetTag) out.push(node);
    collectByTag(nodeChildren(node, tag), targetTag, out);
  }
  return out;
}

function directChildren(nodes: OrderedXmlNode[], targetTag: string): OrderedXmlNode[] {
  const out: OrderedXmlNode[] = [];
  for (const node of nodes) {
    if (nodeTag(node) === targetTag) out.push(node);
  }
  return out;
}

function textContent(nodes: OrderedXmlNode[]): string {
  let out = "";
  for (const node of nodes) {
    if ("#text" in node) {
      out += String(node["#text"] ?? "");
    } else {
      const tag = nodeTag(node);
      if (tag) out += textContent(nodeChildren(node, tag));
    }
  }
  return out;
}

function collectTText(nodes: OrderedXmlNode[]): string {
  const tNodes = collectByTag(nodes, "t");
  return tNodes.map((n) => textContent(nodeChildren(n, "t"))).join("");
}

function parseXlsx(files: Record<string, Uint8Array>): RawTable[] {
  const shared: string[] = [];
  const ssBytes = files["xl/sharedStrings.xml"];
  if (ssBytes) {
    const ssDoc = parseXmlOrdered(ssBytes);
    for (const si of collectByTag(ssDoc, "si")) {
      shared.push(collectTText(nodeChildren(si, "si")));
    }
  }

  const wbBytes = files["xl/workbook.xml"];
  const relsBytes = files["xl/_rels/workbook.xml.rels"];
  if (!wbBytes || !relsBytes) {
    throw new IngestError("קובץ Excel לא תקין");
  }

  const rels = new Map<string, string>();
  for (const rel of collectByTag(parseXmlOrdered(relsBytes), "Relationship")) {
    const attrs = nodeAttrs(rel);
    const id = attrs["@_Id"];
    const target = attrs["@_Target"];
    if (id && target) rels.set(id, target);
  }

  const tables: RawTable[] = [];
  for (const sheet of collectByTag(parseXmlOrdered(wbBytes), "sheet")) {
    const attrs = nodeAttrs(sheet);
    const state = attrs["@_state"];
    if (state === "hidden" || state === "veryHidden") continue;
    const rid = attrs["@_id"] ?? "";
    const target = rels.get(rid) ?? "";
    if (!target) continue;
    const path = target.startsWith("/") ? target.replace(/^\/+/, "") : `xl/${target}`;
    const sheetBytes = files[path];
    if (!sheetBytes) continue;

    const rows: string[][] = [];
    for (const rowNode of collectByTag(parseXmlOrdered(sheetBytes), "row")) {
      const cells = new Map<number, string>();
      let maxIdx = -1;
      const cNodes = directChildren(nodeChildren(rowNode, "row"), "c");
      for (let pos = 0; pos < cNodes.length; pos++) {
        const cNode = cNodes[pos]!;
        const cAttrs = nodeAttrs(cNode);
        const idx = cAttrs["@_r"] ? colIndex(cAttrs["@_r"]) : pos;
        const t = cAttrs["@_t"];
        const cKids = nodeChildren(cNode, "c");
        const vNode = directChildren(cKids, "v")[0];
        const vText = vNode ? textContent(nodeChildren(vNode, "v")) : null;

        let val: string;
        if (t === "inlineStr") {
          val = collectTText(cKids);
        } else if (vText === null) {
          val = "";
        } else if (t === "s") {
          const si = Number.parseInt(vText, 10);
          val = Number.isFinite(si) && si >= 0 && si < shared.length ? (shared[si] ?? "") : "";
        } else if (t === "b") {
          val = vText === "1" ? "כן" : "לא";
        } else if (t === "str" || t === "e") {
          val = t === "e" ? "" : vText;
        } else {
          val = numText(vText);
        }
        cells.set(idx, val);
        if (idx > maxIdx) maxIdx = idx;
      }
      const rowArr: string[] = [];
      for (let i = 0; i <= maxIdx; i++) {
        rowArr.push(cells.get(i) ?? "");
      }
      rows.push(rowArr);
    }

    tables.push(padTrim(rows, attrs["@_name"] || "גיליון"));
  }
  return tables;
}

function paraText(nodes: OrderedXmlNode[]): string {
  const out: string[] = [];
  const walk = (list: OrderedXmlNode[]): void => {
    for (const node of list) {
      const tag = nodeTag(node);
      if (!tag) continue;
      const kids = nodeChildren(node, tag);
      if (tag === "t") {
        out.push(textContent(kids));
      } else if (tag === "tab") {
        out.push("\t");
      } else if (tag === "br" || tag === "cr") {
        out.push("\n");
      } else {
        walk(kids);
      }
    }
  };
  walk(nodes);
  return out.join("");
}

function parseDocx(files: Record<string, Uint8Array>): RawTable[] {
  const docBytes = files["word/document.xml"];
  if (!docBytes) throw new IngestError("קובץ Word לא תקין");
  const doc = parseXmlOrdered(docBytes);
  const bodyNode = collectByTag(doc, "body")[0];
  if (!bodyNode) return [];

  const tables: RawTable[] = [];
  let lastHeading = "";
  const textBlock: string[] = [];

  const flushTextBlock = (): void => {
    if (textBlock.length >= 2) {
      const rows = textBlock.map((line) => line.split(/\t|\s*\|\s*/));
      const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
      if (maxCols >= 2) {
        tables.push(padTrim(rows, `טבלה טקסטואלית ${tables.length + 1}`));
      }
    }
    textBlock.length = 0;
  };

  for (const child of nodeChildren(bodyNode, "body")) {
    const tag = nodeTag(child);
    if (tag === "tbl") {
      flushTextBlock();
      const rows: string[][] = [];
      for (const tr of directChildren(nodeChildren(child, "tbl"), "tr")) {
        const row: string[] = [];
        for (const tc of directChildren(nodeChildren(tr, "tr"), "tc")) {
          const tcKids = nodeChildren(tc, "tc");
          const tcPr = directChildren(tcKids, "tcPr")[0];
          const spanNode = tcPr ? directChildren(nodeChildren(tcPr, "tcPr"), "gridSpan")[0] : undefined;
          const spanVal = spanNode ? Number.parseInt(nodeAttrs(spanNode)["@_val"] ?? "1", 10) : 1;
          const cellText = directChildren(tcKids, "p")
            .map((p) => paraText(nodeChildren(p, "p")))
            .join("\n");
          row.push(cellText);
          for (let s = 1; s < (Number.isFinite(spanVal) ? spanVal : 1); s++) {
            row.push("");
          }
        }
        rows.push(row);
      }
      tables.push(padTrim(rows, lastHeading || `טבלה ${tables.length + 1}`));
    } else if (tag === "p") {
      const text = paraText(nodeChildren(child, "p")).trim();
      if (text.includes("\t") || text.includes(" | ")) {
        textBlock.push(text);
      } else {
        flushTextBlock();
        if (text) lastHeading = text.slice(0, 60);
      }
    }
  }
  flushTextBlock();
  return tables.filter((t) => t.rows.length > 0);
}

function decodeText(data: Uint8Array): string {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (buf.length >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff))) {
    return iconv.decode(buf, "utf-16");
  }
  try {
    const utf8 = new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return utf8.replace(/^\uFEFF/, "");
  } catch {
    return iconv.decode(buf, "win1255");
  }
}

function parseCsvRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field === "") {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function parseCsv(data: Uint8Array, filename = ""): RawTable {
  const text = decodeText(data);
  const sample = text.split(/\r?\n/).slice(0, 5).join("\n");
  const candidates = [",", ";", "\t", "|"];
  let delim = ",";
  let bestCount = -1;
  for (const c of candidates) {
    const count = sample.split(c).length - 1;
    if (count > bestCount) {
      bestCount = count;
      delim = c;
    }
  }
  const rows = parseCsvRows(text, delim);
  const baseName = filename.includes(".") ? filename.slice(0, filename.lastIndexOf(".")) : filename;
  return padTrim(rows, baseName || "קובץ CSV");
}

function hasPrefix(data: Uint8Array, prefix: readonly number[]): boolean {
  if (data.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (data[i] !== prefix[i]) return false;
  }
  return true;
}

export function parseAny(data: Uint8Array, filename = ""): RawTable[] {
  if (data.length > MAX_BYTES) {
    throw new IngestError("הקובץ גדול מדי (מעל 10MB)", 413);
  }

  let tables: RawTable[];
  if (hasPrefix(data, [0x50, 0x4b, 0x03, 0x04])) {
    let totalUnzipped = 0;
    let files: Record<string, Uint8Array>;
    try {
      files = unzipSync(data, {
        filter(file) {
          totalUnzipped += file.originalSize;
          if (totalUnzipped > MAX_UNZIPPED) {
            throw new IngestError("הקובץ גדול מדי אחרי פריסה");
          }
          return true;
        },
      });
    } catch (err) {
      if (err instanceof IngestError) throw err;
      throw new IngestError("הקובץ פגום");
    }

    if ("xl/workbook.xml" in files) {
      tables = parseXlsx(files);
    } else if ("word/document.xml" in files) {
      tables = parseDocx(files);
    } else {
      throw new IngestError("סוג הקובץ לא נתמך. נתמכים: xlsx, csv, docx");
    }
  } else if (hasPrefix(data, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    throw new IngestError("זה קובץ בפורמט ישן (xls/doc). פתח באקסל/וורד ושמור בשם חדש כ-xlsx או csv");
  } else if (hasPrefix(data, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    throw new IngestError("קובצי PDF לא נתמכים. נתמכים: xlsx, csv, docx");
  } else {
    tables = [parseCsv(data, filename)];
  }

  tables = tables.filter((t) => t.rows.length >= 1);
  if (tables.length === 0) {
    throw new IngestError("לא נמצאו טבלאות עם נתונים בקובץ");
  }
  return tables;
}

// --------------------------------------------------------------------------
// Google Sheets / Docs
// --------------------------------------------------------------------------
function isAllowedGoogleHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    h === "google.com" ||
    h.endsWith(".google.com") ||
    h === "googleusercontent.com" ||
    h.endsWith(".googleusercontent.com")
  );
}

export function googleExportUrl(link: string): [string, string] {
  let u: URL;
  try {
    u = new URL(link.trim());
  } catch {
    throw new IngestError("הקישור חייב להיות של Google Docs / Sheets / Drive");
  }
  if (
    (u.protocol !== "http:" && u.protocol !== "https:") ||
    (u.hostname !== "docs.google.com" && u.hostname !== "drive.google.com")
  ) {
    throw new IngestError("הקישור חייב להיות של Google Docs / Sheets / Drive");
  }
  const m = /\/(spreadsheets|document|file)\/d\/([A-Za-z0-9_-]+)/.exec(u.pathname);
  if (!m) {
    throw new IngestError("לא זוהה מזהה מסמך בקישור");
  }
  const kind = m[1]!;
  const docId = m[2]!;
  if (kind === "spreadsheets") {
    const gid = /gid=(\d+)/.exec(`${u.search}&${u.hash}`);
    const extra = gid ? `&gid=${gid[1]}` : "";
    return [`https://docs.google.com/spreadsheets/d/${docId}/export?format=csv${extra}`, "Google Sheets"];
  }
  if (kind === "document") {
    return [`https://docs.google.com/document/d/${docId}/export?format=docx`, "Google Docs"];
  }
  return [`https://drive.google.com/uc?export=download&id=${docId}`, "Google Drive"];
}

async function httpGetGoogle(initialUrl: string): Promise<Uint8Array> {
  let currentUrl = initialUrl;
  for (let redirects = 0; redirects < 10; redirects++) {
    let resp: Response;
    try {
      resp = await fetch(currentUrl, {
        headers: { "User-Agent": "Mozilla/5.0 CRM-Importer" },
        redirect: "manual",
        signal: AbortSignal.timeout(25_000),
      });
    } catch (err) {
      throw new IngestError(`לא ניתן להתחבר לגוגל: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get("location");
      if (!location) throw new IngestError(`שגיאת הורדה מגוגל (${resp.status})`);
      const nextUrl = new URL(location, currentUrl);
      if (!isAllowedGoogleHost(nextUrl.hostname)) {
        throw new IngestError("הקישור הפנה לאתר שאינו של גוגל");
      }
      currentUrl = nextUrl.toString();
      continue;
    }

    if (resp.status === 401 || resp.status === 403 || resp.status === 404) {
      throw new IngestError("אין גישה למסמך. ב-Google: שיתוף ← 'כל מי שיש לו את הקישור' ← צופה");
    }
    if (!resp.ok) {
      throw new IngestError(`שגיאת הורדה מגוגל (${resp.status})`);
    }

    const reader = resp.body?.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_BYTES) {
          await reader.cancel();
          throw new IngestError("המסמך גדול מדי (מעל 10MB)");
        }
        chunks.push(value);
      }
    }
    const data = Buffer.concat(chunks);
    const head = data.subarray(0, 64).toString("latin1").trimStart().toLowerCase();
    if (head.startsWith("<!doctype html") || head.startsWith("<html")) {
      throw new IngestError("המסמך לא פתוח לצפייה. ב-Google: שיתוף ← 'כל מי שיש לו את הקישור' ← צופה");
    }
    return data;
  }
  throw new IngestError("יותר מדי הפניות מגוגל");
}

export async function fetchGoogle(link: string): Promise<[RawTable[], string]> {
  const [url, label] = googleExportUrl(link);
  const data = await httpGetGoogle(url);
  return [parseAny(data, label), label];
}

// --------------------------------------------------------------------------
// Column auto-mapping
// --------------------------------------------------------------------------
const SYN: Record<Exclude<ImportField, "ignore">, string[]> = Object.fromEntries(
  (Object.entries(HEADER_SYNONYMS) as Array<[Exclude<ImportField, "ignore">, string[]]>).map(
    ([f, syns]) => [f, syns.map(normHeader)],
  ),
) as Record<Exclude<ImportField, "ignore">, string[]>;

const ALL_SYN_FIELDS = Object.keys(HEADER_SYNONYMS) as Array<Exclude<ImportField, "ignore">>;
const SCORED_FIELDS = ALL_SYN_FIELDS.filter((f) => f !== "notes");

export function headerScore(header: string, field: Exclude<ImportField, "ignore">): number {
  const h = normHeader(header);
  if (!h) return 0;
  let best = 0;
  for (const syn of SYN[field]) {
    if (h === syn) return 100;
    if (` ${h} `.includes(` ${syn} `)) {
      best = Math.max(best, 60 + Math.min(syn.length, 15) + (MULTI_FIELDS.has(field) ? 10 : 0));
    } else if (h.length >= 3 && ` ${syn} `.includes(` ${h} `)) {
      best = Math.max(best, 55);
    }
  }
  return best;
}

interface ColumnStats {
  n: number;
  phone: number;
  email: number;
  digits: number;
}

function columnStats(values: string[]): ColumnStats {
  const sample = values.filter((v) => !isBlank(v)).slice(0, 200);
  const n = sample.length;
  if (n === 0) return { n: 0, phone: 0, email: 0, digits: 0 };
  let phone = 0;
  let email = 0;
  let digits = 0;
  for (const v of sample) {
    if (parsePhoneCell(v)[0].length > 0) phone += 1;
    if (parseEmailCell(v)[0].length > 0) email += 1;
    if (/\d/.test(v)) digits += 1;
  }
  return { n, phone: phone / n, email: email / n, digits: digits / n };
}

function scoreField(field: Exclude<ImportField, "ignore">, header: string, stats: ColumnStats): number {
  let s = headerScore(header, field);
  if (field === "phone") {
    if (stats.phone >= 0.6) s = Math.max(s, 80);
    else if (stats.n > 0 && stats.phone < 0.3) s = Math.trunc(s * 0.4);
  } else if (field === "email") {
    if (stats.email >= 0.6) s = Math.max(s, 85);
    else if (stats.n > 0 && stats.email < 0.3) s = Math.trunc(s * 0.4);
  } else {
    if (stats.phone > 0.5 || stats.email > 0.5) s = 0;
    else if (stats.digits > 0.6 && s < 100) s = Math.trunc(s * 0.5);
  }
  return s;
}

const NAME_LIKE_RE = /^[א-תA-Za-z][א-תA-Za-z'" .-]{1,40}$/;

export function detectHeaderRow(rows: string[][]): number {
  let bestHits = 0;
  let bestIdx = -1;
  const limit = Math.min(rows.length, 10);
  for (let i = 0; i < limit; i++) {
    const cells = rows[i]!.filter(Boolean);
    if (cells.length < 2) continue;
    let hits = 0;
    for (const c of cells) {
      if (c.split(/\s+/).length <= 4) {
        const best = ALL_SYN_FIELDS.reduce((m, f) => Math.max(m, headerScore(c, f)), 0);
        if (best >= 60) hits += 1;
      }
    }
    if (hits > bestHits) {
      bestHits = hits;
      bestIdx = i;
    }
  }
  return bestHits >= 2 ? bestIdx : -1;
}

export function autoMap(headers: string[], columns: string[][]): [ImportField[], ImportColumnDetail[]] {
  const stats = columns.map(columnStats);
  const cands: Array<{ score: number; col: number; field: Exclude<ImportField, "ignore"> }> = [];
  for (let i = 0; i < headers.length; i++) {
    for (const f of SCORED_FIELDS) {
      cands.push({ score: scoreField(f, headers[i]!, stats[i]!), col: i, field: f });
    }
  }
  cands.sort((a, b) => b.score - a.score || b.col - a.col || b.field.localeCompare(a.field));

  const fields: Array<ImportField | null> = new Array(headers.length).fill(null);
  const reasons: string[] = new Array(headers.length).fill("");
  const scores: number[] = new Array(headers.length).fill(0);
  const taken = new Set<ImportField>();

  for (const { score, col, field } of cands) {
    if (score < 55 || fields[col] !== null || (SINGLE_FIELDS.has(field) && taken.has(field))) {
      continue;
    }
    if (MULTI_FIELDS.has(field) && score < 60) continue;
    fields[col] = field;
    scores[col] = score;
    reasons[col] = headerScore(headers[col]!, field) >= 55 ? "כותרת" : "תוכן העמודה";
    taken.add(field);
  }

  for (let i = 0; i < headers.length; i++) {
    if (fields[i] !== null) continue;
    const hasData = (stats[i]?.n ?? 0) > 0;
    if (headerScore(headers[i]!, "notes") >= 60) {
      fields[i] = "notes";
      reasons[i] = "כותרת";
      scores[i] = 90;
    } else if (hasData) {
      fields[i] = "notes";
      reasons[i] = "לא זוהה ← הערות";
    } else {
      fields[i] = "ignore";
      reasons[i] = "עמודה ריקה";
    }
  }

  const finalFields = fields as ImportField[];
  if (!finalFields.includes("full_name") && !finalFields.includes("first_name")) {
    for (let i = 0; i < columns.length; i++) {
      const vals = columns[i]!.filter((v) => !isBlank(v)).slice(0, 200);
      if (finalFields[i] === "notes" && vals.length > 0) {
        const nameLike = vals.filter((v) => NAME_LIKE_RE.test(v) && v.split(/\s+/).length <= 4).length;
        if (nameLike / vals.length >= 0.7) {
          finalFields[i] = "full_name";
          reasons[i] = "ניחוש לפי תוכן";
          scores[i] = 40;
          break;
        }
      }
    }
  }

  const detail: ImportColumnDetail[] = finalFields.map((field, i) => ({
    field,
    reason: reasons[i] ?? "",
    score: scores[i] ?? 0,
  }));
  return [finalFields, detail];
}

export function analyzeTable(table: RawTable): TableAnalysis {
  const rows = table.rows;
  const h = detectHeaderRow(rows);
  const width = rows[0]?.length ?? 0;
  const headers = h >= 0 ? rows[h]! : Array.from({ length: width }, (_, i) => `עמודה ${i + 1}`);
  const data = (h >= 0 ? rows.slice(h + 1) : rows)
    .filter((r) => r.some(Boolean))
    .slice(0, MAX_ROWS);
  const columns = Array.from({ length: width }, (_, i) => data.map((r) => r[i] ?? ""));
  const [fields, detail] = autoMap(headers, columns);
  return {
    name: table.name,
    has_header: h >= 0,
    headers,
    rows: data,
    fields,
    detail,
    first_row_no: h >= 0 ? h + 2 : 1,
  };
}

// --------------------------------------------------------------------------
// Row -> Customer card
// --------------------------------------------------------------------------
function isNotesHeader(h: string): boolean {
  return headerScore(h, "notes") >= 60;
}

export function buildCard(
  row: string[],
  headers: string[],
  fields: ImportField[],
  rowNo: number,
): [ImportCard, null] | [null, string] {
  const vals = (field: ImportField): Array<[string, string]> => {
    const out: Array<[string, string]> = [];
    for (let i = 0; i < fields.length; i++) {
      if (fields[i] === field && i < row.length && !isBlank(row[i])) {
        out.push([headers[i] ?? "", clean(row[i])]);
      }
    }
    return out;
  };

  const warnings: string[] = [];
  const extra: string[] = [];

  let phones: string[] = [];
  const badPhones: string[] = [];
  for (const [, v] of vals("phone")) {
    const [ok, bad] = parsePhoneCell(v);
    phones.push(...ok);
    badPhones.push(...bad);
  }
  phones = uniqueStrings(phones);

  let emails: string[] = [];
  const badEmails: string[] = [];
  for (const [, v] of vals("email")) {
    const [ok, bad] = parseEmailCell(v);
    emails.push(...ok);
    badEmails.push(...bad);
  }
  emails = uniqueStrings(emails);

  for (const p of phones.slice(1)) extra.push(`טלפון נוסף: ${p}`);
  for (const e of emails.slice(1)) extra.push(`אימייל נוסף: ${e}`);
  for (const b of badPhones) {
    warnings.push(`טלפון לא תקין: ${b}`);
    extra.push(`טלפון (לא תקין בקובץ): ${b}`);
  }
  for (const b of badEmails) {
    warnings.push(`אימייל לא תקין: ${b}`);
    extra.push(`אימייל (לא תקין בקובץ): ${b}`);
  }

  const first = vals("first_name")
    .map(([, v]) => v)
    .join(" ");
  const last = vals("last_name")
    .map(([, v]) => v)
    .join(" ");
  let name = `${first} ${last}`.trim() || (vals("full_name")[0]?.[1] ?? "");
  if (name.includes("@") || name.replace(/\D/g, "").length >= 7) {
    warnings.push(`השם נראה כמו טלפון/מייל: ${name}`);
    name = "";
  }

  const org = vals("organization")[0]?.[1] ?? "";
  const role = vals("role")[0]?.[1] ?? "";
  if (!name && org) {
    name = org;
    warnings.push("אין שם איש קשר. נשמר שם הארגון");
  }
  if (!name) {
    return [null, "אין שם איש קשר או ארגון"];
  }

  const notesVals = vals("notes");
  const notes: string[] = [];
  if (role) notes.push(`תפקיד: ${role}`);
  for (const [h, v] of notesVals) {
    notes.push(isNotesHeader(h) ? v : `${h}: ${v}`);
  }
  notes.push(...extra);

  let city = vals("city")[0]?.[1] ?? "";
  const freeText = [org, role, ...notesVals.map(([, v]) => v)].join(" ");
  if (!city) {
    city = findSharonCity(freeText);
  }
  const region = city && findSharonCity(city) ? "שרון והסביבה" : city ? "אחר" : "";

  const [product, hits] = categorize(
    org,
    role,
    notesVals.map(([, v]) => v).join(" "),
  );

  return [
    {
      row: rowNo,
      full_name: name,
      organization: org,
      phone: phones[0] ?? "",
      email: emails[0] ?? "",
      city,
      region,
      notes: notes.join("\n"),
      product: product ?? GENERAL_PRODUCT,
      needs_review: product === null,
      matched: hits,
      warnings,
    },
    null,
  ];
}

export function buildCards(
  analysis: TableAnalysis,
  fields?: ImportField[],
): [ImportCard[], ImportSkippedRow[]] {
  const activeFields = fields ?? analysis.fields;
  const cards: ImportCard[] = [];
  const skipped: ImportSkippedRow[] = [];
  for (let i = 0; i < analysis.rows.length; i++) {
    const [card, reason] = buildCard(
      analysis.rows[i]!,
      analysis.headers,
      activeFields,
      analysis.first_row_no + i,
    );
    if (card) cards.push(card);
    else skipped.push({ row: analysis.first_row_no + i, reason });
  }
  return [cards, skipped];
}
