import { zipSync, strToU8 } from "fflate";
import iconv from "iconv-lite";
import { describe, expect, it } from "vitest";
import * as ingest from "../src/server/ingest.js";

function makeXlsx(sheets: Record<string, Array<Array<string | number | null>>>): Uint8Array {
  const shared: string[] = [];
  const sheetXml: Record<string, string> = {};

  const col = (i: number): string => String.fromCharCode(65 + i);

  for (const [name, rows] of Object.entries(sheets)) {
    const out: string[] = [];
    rows.forEach((row, rIdx) => {
      const r = rIdx + 1;
      const cells: string[] = [];
      row.forEach((v, cIdx) => {
        const ref = `${col(cIdx)}${r}`;
        if (v === null) return;
        if (typeof v === "number") {
          cells.push(`<c r="${ref}"><v>${v}</v></c>`);
        } else {
          shared.push(v);
          cells.push(`<c r="${ref}" t="s"><v>${shared.length - 1}</v></c>`);
        }
      });
      out.push(`<row r="${r}">${cells.join("")}</row>`);
    });
    sheetXml[name] =
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${out.join("")}</sheetData></worksheet>`;
  }

  const entries: Record<string, Uint8Array> = {};
  const sis = shared.map((s) => `<si><t>${s}</t></si>`).join("");
  entries["xl/sharedStrings.xml"] = strToU8(
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${sis}</sst>`,
  );
  const sheetNames = Object.keys(sheetXml);
  const wb = sheetNames
    .map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join("");
  entries["xl/workbook.xml"] = strToU8(
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${wb}</sheets></workbook>`,
  );
  const rels = sheetNames
    .map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`)
    .join("");
  entries["xl/_rels/workbook.xml.rels"] = strToU8(
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`,
  );
  sheetNames.forEach((name, i) => {
    entries[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml[name]!);
  });
  return zipSync(entries);
}

type DocxBlock = ["p", string] | ["table", string[][]];

function makeDocx(blocks: DocxBlock[]): Uint8Array {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const body = blocks.map(([kind, content]) => {
    if (kind === "p") {
      return `<w:p><w:r><w:t>${content}</w:t></w:r></w:p>`;
    }
    const rows = content
      .map(
        (row) =>
          `<w:tr>${row.map((c) => `<w:tc><w:p><w:r><w:t>${c}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`,
      )
      .join("");
    return `<w:tbl>${rows}</w:tbl>`;
  });
  return zipSync({
    "word/document.xml": strToU8(`<w:document xmlns:w="${w}"><w:body>${body.join("")}</w:body></w:document>`),
  });
}

const HEADERS = ["שם איש קשר", "מוסד", "נייד", 'דוא"ל', "יישוב", "הערות"];

describe("Phones", () => {
  it("normalizes Israeli and international formats", () => {
    const cases: Record<string, string[]> = {
      "050-123-4567": ["+972501234567"],
      "0501234567": ["+972501234567"],
      "+972 50 123 4567": ["+972501234567"],
      "972501234567": ["+972501234567"],
      "501234567": ["+972501234567"],
      "501234567.0": ["+972501234567"],
      "03-5551234": ["+97235551234"],
      "072-2223344": ["+972722223344"],
      "0501234567 / 052-7654321": ["+972501234567", "+972527654321"],
      "09-8765432 שלוחה 12": ["+97298765432"],
      "00 44 20 7946 0958": ["+442079460958"],
    };
    for (const [raw, want] of Object.entries(cases)) {
      expect(ingest.parsePhoneCell(raw)[0], raw).toEqual(want);
    }
  });

  it("handles invalid and blank phones", () => {
    expect(ingest.parsePhoneCell("12345")).toEqual([[], ["12345"]]);
    expect(ingest.parsePhoneCell("אין")).toEqual([[], []]);
  });

  it("matches phone keys across formats", () => {
    expect(ingest.phoneKey("050-1234567")).toBe(ingest.phoneKey("+972 (50) 123-4567"));
  });
});

describe("Emails", () => {
  it("cleans and validates emails", () => {
    expect(ingest.parseEmailCell(" Dana@Example.COM; x@y.co ")).toEqual([
      ["dana@example.com", "x@y.co"],
      [],
    ]);
    expect(ingest.parseEmailCell("mailto:a@b.com")).toEqual([["a@b.com"], []]);
    expect(ingest.parseEmailCell("not-an-email")).toEqual([[], ["not-an-email"]]);
    expect(ingest.parseEmailCell("אין")).toEqual([[], []]);
  });
});

describe("Categorize", () => {
  const check = (org: string, role: string, notes: string, want: string | null) => {
    expect(ingest.categorize(org, role, notes)[0], `${org} | ${role} | ${notes}`).toBe(want);
  };

  it("applies Hebrew keyword rules accurately", () => {
    check("פעוטון שושנים", "", "", "early_childhood");
    check("גני ילדים רעננה", "", "", "early_childhood");
    check("ספריית כפר סבא", "", "", "early_childhood");
    check("הגנים העירוניים", "", "", "early_childhood");
    check("דיור מוגן אבות ובנים", "", "", "sing_along");
    check("מועדון 50+ הוד השרון", "", "", "sing_along");
    check("מועדון לגיל השלישי", "", "", "sing_along");
    check('מתנ"ס רמת השרון', "", "", "adult_workshop");
    check("המרכז הקהילתי", "", "חוגי העשרה", "adult_workshop");
    check("ועד עובדים אלביט", "", "", null);
    check("גני תקווה", "", "", null);
    check("מגן דוד אדום", "", "", null);
  });

  it("weights organization higher than notes", () => {
    check('מתנ"ס כפר סבא', "", "מעוניינת בגיל הרך", "adult_workshop");
    check("פעוטון", "", "דיור מוגן", "early_childhood");
  });
});

describe("Cities", () => {
  it("identifies Sharon cities without false positives", () => {
    expect(ingest.findSharonCity("מתנס רעננה")).toBe("רעננה");
    expect(ingest.findSharonCity("גן בהרצליה")).toBe("הרצליה");
    expect(ingest.findSharonCity("אנחנו בצרה")).toBe("");
    expect(ingest.findSharonCity("קדימה לעבודה")).toBe("");
  });
});

describe("Files", () => {
  const sampleRows = (): Array<Array<string | number | null>> => [
    ["רשימת לקוחות 2026"],
    HEADERS,
    ["דנה כהן", "פעוטון שושנים", 501234567, "dana@example.com", "רעננה", "ביקשה הצעה"],
    ["יוסי לוי", "דיור מוגן אבות ובנים", "052-7654321", "yossi@example", "חיפה", null],
    ["", "ועד עובדים אלביט", "03-5551234", "", "", "להתקשר ב-ינואר"],
  ];

  it("roundtrips xlsx files with header detection and card building", () => {
    const tables = ingest.parseAny(makeXlsx({ גיליון1: sampleRows() }));
    expect(tables).toHaveLength(1);
    const a = ingest.analyzeTable(tables[0]!);
    expect(a.has_header).toBe(true);
    expect(a.headers).toEqual(HEADERS);
    expect(a.fields).toEqual(["full_name", "organization", "phone", "email", "city", "notes"]);
    const [cards] = ingest.buildCards(a);
    expect(cards).toHaveLength(3);
    const [dana, yossi, vaad] = cards;
    expect([dana!.phone, dana!.product, dana!.region]).toEqual([
      "+972501234567",
      "early_childhood",
      "שרון והסביבה",
    ]);
    expect(yossi!.product).toBe("sing_along");
    expect(yossi!.email).toBe("");
    expect(yossi!.warnings.some((w) => w.includes("אימייל לא תקין"))).toBe(true);
    expect(yossi!.region).toBe("אחר");
    expect([vaad!.full_name, vaad!.product, vaad!.needs_review]).toEqual([
      "ועד עובדים אלביט",
      "general",
      true,
    ]);
  });

  it("handles header variants and content sniffing", () => {
    const rows = [
      ["רכזת", "מתנס / מועדון", "טלפון איש קשר", "מייל", "כתובת"],
      ["שרה מזרחי", "מרכז קהילתי", "050-1111111", "s@x.org", "הרצל 5"],
    ];
    const a = ingest.analyzeTable(ingest.parseAny(makeXlsx({ a: rows }))[0]!);
    expect(a.fields.slice(0, 4)).toEqual(["full_name", "organization", "phone", "email"]);
    expect(a.fields[4]).toBe("notes");
  });

  it("maps headerless tables by content", () => {
    const rows = [
      ["דנה כהן", "0501234567", "d@x.com"],
      ["רן ברק", "0527654321", "r@x.com"],
    ];
    const a = ingest.analyzeTable(ingest.parseAny(makeXlsx({ a: rows }))[0]!);
    expect(a.has_header).toBe(false);
    expect(a.fields).toEqual(["full_name", "phone", "email"]);
  });

  it("merges split first/last name columns", () => {
    const rows = [
      ["שם פרטי", "שם משפחה", "טלפון"],
      ["דנה", "כהן", "0501234567"],
    ];
    const a = ingest.analyzeTable(ingest.parseAny(makeXlsx({ a: rows }))[0]!);
    expect(ingest.buildCards(a)[0][0]!.full_name).toBe("דנה כהן");
  });

  it("preserves multiple phones in notes", () => {
    const rows = [
      ["שם", "נייד", "טלפון נוסף"],
      ["דנה", "0501234567", "0527654321"],
      ["", "", ""],
      ["x", "", ""],
    ];
    const a = ingest.analyzeTable(ingest.parseAny(makeXlsx({ a: rows }))[0]!);
    const [cards] = ingest.buildCards(a);
    expect(cards[0]!.phone).toBe("+972501234567");
    expect(cards[0]!.notes).toContain("+972527654321");
  });

  it("decodes CSV in UTF-8 BOM, Windows-1255, and UTF-16", () => {
    const text = "שם;טלפון;ארגון\nדנה כהן;0501234567;גן שקד\n";
    const encodings: Array<{ name: string; bytes: Uint8Array }> = [
      { name: "utf-8-sig", bytes: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, "utf8")]) },
      { name: "cp1255", bytes: iconv.encode(text, "win1255") },
      { name: "utf-16", bytes: iconv.encode(text, "utf16") },
    ];
    for (const { name, bytes } of encodings) {
      const tables = ingest.parseAny(bytes, "customers.csv");
      const a = ingest.analyzeTable(tables[0]!);
      expect(ingest.buildCards(a)[0][0]!.product, name).toBe("early_childhood");
    }
  });

  it("reads multiple xlsx sheets", () => {
    const tables = ingest.parseAny(
      makeXlsx({
        א: sampleRows(),
        ב: [
          ["שם", "טלפון"],
          ["רן", "0521112222"],
        ],
      }),
    );
    expect(tables.map((t) => t.name)).toEqual(["א", "ב"]);
  });

  it("extracts docx tables and tab-delimited text tables", () => {
    const doc = makeDocx([
      ["p", "מתנסים"],
      ["table", [HEADERS, ["דנה", "מתנס רעננה", "0501234567", "d@x.com", "רעננה", ""]]],
      ["p", "רשימה נוספת"],
      ["p", "שם\tטלפון"],
      ["p", "רן\t0521112222"],
    ]);
    const tables = ingest.parseAny(doc);
    expect(tables.map((t) => t.name)).toEqual(["מתנסים", "טבלה טקסטואלית 2"]);
    const a = ingest.analyzeTable(tables[0]!);
    expect(ingest.buildCards(a)[0][0]!.product).toBe("adult_workshop");
  });

  it("rejects legacy binary Office files and empty files", () => {
    const legacy = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...new Array(20).fill(48)]);
    expect(() => ingest.parseAny(legacy)).toThrow(ingest.IngestError);
    expect(() => ingest.parseAny(new Uint8Array())).toThrow(ingest.IngestError);
  });
});

describe("Google", () => {
  it("converts valid Google URLs and rejects invalid ones", () => {
    expect(ingest.googleExportUrl("https://docs.google.com/spreadsheets/d/AbC_123/edit#gid=77")[0]).toBe(
      "https://docs.google.com/spreadsheets/d/AbC_123/export?format=csv&gid=77",
    );
    expect(ingest.googleExportUrl("https://docs.google.com/document/d/DOCID/edit?usp=sharing")[0]).toBe(
      "https://docs.google.com/document/d/DOCID/export?format=docx",
    );
    for (const bad of [
      "https://evil.example.com/spreadsheets/d/x",
      "file:///etc/passwd",
      "https://docs.google.com/",
    ]) {
      expect(() => ingest.googleExportUrl(bad)).toThrow(ingest.IngestError);
    }
  });
});
