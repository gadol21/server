import io
import sys
import unittest
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))
import ingest  # noqa: E402


def make_xlsx(sheets):
    """בונה xlsx במבנה של אקסל: sharedStrings + תאי מספר. sheets = {שם: [[ערכים]]}"""
    shared, sheet_xml = [], {}

    def col(i):
        return chr(65 + i)

    for name, rows in sheets.items():
        out = []
        for r, row in enumerate(rows, 1):
            cells = []
            for c, v in enumerate(row):
                ref = f"{col(c)}{r}"
                if v is None:
                    continue
                if isinstance(v, (int, float)):
                    cells.append(f'<c r="{ref}"><v>{v}</v></c>')
                else:
                    shared.append(v)
                    cells.append(f'<c r="{ref}" t="s"><v>{len(shared) - 1}</v></c>')
            out.append(f'<row r="{r}">{"".join(cells)}</row>')
        sheet_xml[name] = ('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
                           f'<sheetData>{"".join(out)}</sheetData></worksheet>')
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        sis = "".join(f"<si><t>{s}</t></si>" for s in shared)
        z.writestr("xl/sharedStrings.xml", f'<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">{sis}</sst>')
        wb = "".join(f'<sheet name="{n}" sheetId="{i}" r:id="rId{i}"/>' for i, n in enumerate(sheet_xml, 1))
        z.writestr("xl/workbook.xml", '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                   f'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>{wb}</sheets></workbook>')
        rels = "".join(f'<Relationship Id="rId{i}" Target="worksheets/sheet{i}.xml"/>' for i in range(1, len(sheet_xml) + 1))
        z.writestr("xl/_rels/workbook.xml.rels", f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{rels}</Relationships>')
        for i, xml in enumerate(sheet_xml.values(), 1):
            z.writestr(f"xl/worksheets/sheet{i}.xml", xml)
    return buf.getvalue()


def make_docx(blocks):
    """blocks: ('p', טקסט) או ('table', [[תאים]])"""
    w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    body = []
    for kind, content in blocks:
        if kind == "p":
            body.append(f"<w:p><w:r><w:t>{content}</w:t></w:r></w:p>")
        else:
            rows = ""
            for row in content:
                tcs = "".join(f"<w:tc><w:p><w:r><w:t>{c}</w:t></w:r></w:p></w:tc>" for c in row)
                rows += f"<w:tr>{tcs}</w:tr>"
            body.append(f"<w:tbl>{rows}</w:tbl>")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("word/document.xml", f'<w:document xmlns:w="{w}"><w:body>{"".join(body)}</w:body></w:document>')
    return buf.getvalue()


HEADERS = ["שם איש קשר", "מוסד", "נייד", "דוא\"ל", "יישוב", "הערות"]


class Phones(unittest.TestCase):
    def test_formats(self):
        cases = {
            "050-123-4567": ["+972501234567"], "0501234567": ["+972501234567"],
            "+972 50 123 4567": ["+972501234567"], "972501234567": ["+972501234567"],
            "501234567": ["+972501234567"], "501234567.0": ["+972501234567"],
            "03-5551234": ["+9723555123" + "4"], "072-2223344": ["+972722223344"],
            "0501234567 / 052-7654321": ["+972501234567", "+972527654321"],
            "09-8765432 שלוחה 12": ["+97298765432"], "00 44 20 7946 0958": ["+442079460958"],
        }
        for raw, want in cases.items():
            self.assertEqual(ingest.parse_phone_cell(raw)[0], want, raw)

    def test_invalid(self):
        self.assertEqual(ingest.parse_phone_cell("12345"), ([], ["12345"]))
        self.assertEqual(ingest.parse_phone_cell("אין"), ([], []))

    def test_keys_match_across_formats(self):
        self.assertEqual(ingest.phone_key("050-1234567"), ingest.phone_key("+972 (50) 123-4567"))


class Emails(unittest.TestCase):
    def test_cleaning(self):
        self.assertEqual(ingest.parse_email_cell(" Dana@Example.COM; x@y.co "), (["dana@example.com", "x@y.co"], []))
        self.assertEqual(ingest.parse_email_cell("mailto:a@b.com"), (["a@b.com"], []))
        self.assertEqual(ingest.parse_email_cell("not-an-email"), ([], ["not-an-email"]))
        self.assertEqual(ingest.parse_email_cell("אין"), ([], []))


class Categorize(unittest.TestCase):
    def check(self, org, role, notes, want):
        self.assertEqual(ingest.categorize(org, role, notes)[0], want, (org, role, notes))

    def test_rules(self):
        self.check("פעוטון שושנים", "", "", "early_childhood")
        self.check("גני ילדים רעננה", "", "", "early_childhood")
        self.check("ספריית כפר סבא", "", "", "early_childhood")
        self.check("הגנים העירוניים", "", "", "early_childhood")
        self.check("דיור מוגן אבות ובנים", "", "", "sing_along")
        self.check("מועדון 50+ הוד השרון", "", "", "sing_along")
        self.check("מועדון לגיל השלישי", "", "", "sing_along")
        self.check("מתנ\"ס רמת השרון", "", "", "adult_workshop")
        self.check("המרכז הקהילתי", "", "חוגי העשרה", "adult_workshop")
        self.check("ועד עובדים אלביט", "", "", None)
        self.check("גני תקווה", "", "", None)          # שם יישוב, לא "גן"
        self.check("מגן דוד אדום", "", "", None)

    def test_weights_and_ties(self):
        self.check("מתנ\"ס כפר סבא", "", "מעוניינת בגיל הרך", "adult_workshop")  # שם הארגון שוקל יותר
        self.check("פעוטון", "", "דיור מוגן", "early_childhood")


class Cities(unittest.TestCase):
    def test_sharon(self):
        self.assertEqual(ingest.find_sharon_city("מתנס רעננה"), "רעננה")
        self.assertEqual(ingest.find_sharon_city("גן בהרצליה"), "הרצליה")
        self.assertEqual(ingest.find_sharon_city("אנחנו בצרה"), "")
        self.assertEqual(ingest.find_sharon_city("קדימה לעבודה"), "")


class Files(unittest.TestCase):
    def rows(self):
        return [
            ["רשימת לקוחות 2026"],
            HEADERS,
            ["דנה כהן", "פעוטון שושנים", 501234567, "dana@example.com", "רעננה", "ביקשה הצעה"],
            ["יוסי לוי", "דיור מוגן אבות ובנים", "052-7654321", "yossi@example", "חיפה", None],
            ["", "ועד עובדים אלביט", "03-5551234", "", "", "להתקשר ב-ינואר"],
        ]

    def test_xlsx_roundtrip(self):
        tables = ingest.parse_any(make_xlsx({"גיליון1": self.rows()}))
        self.assertEqual(len(tables), 1)
        a = ingest.analyze_table(tables[0])
        self.assertTrue(a["has_header"])
        self.assertEqual(a["headers"], HEADERS)
        self.assertEqual(a["fields"], ["full_name", "organization", "phone", "email", "city", "notes"])
        cards, skipped = ingest.build_cards(a)
        self.assertEqual(len(cards), 3)
        dana, yossi, vaad = cards
        self.assertEqual((dana["phone"], dana["product"], dana["region"]), ("+972501234567", "early_childhood", "שרון והסביבה"))
        self.assertEqual(yossi["product"], "sing_along")
        self.assertEqual(yossi["email"], "")
        self.assertTrue(any("אימייל לא תקין" in w for w in yossi["warnings"]))
        self.assertEqual(yossi["region"], "אחר")
        self.assertEqual((vaad["full_name"], vaad["product"], vaad["needs_review"]), ("ועד עובדים אלביט", "general", True))

    def test_header_variants_and_content_sniffing(self):
        rows = [["רכזת", "מתנס / מועדון", "טלפון איש קשר", "מייל", "כתובת"],
                ["שרה מזרחי", "מרכז קהילתי", "050-1111111", "s@x.org", "הרצל 5"]]
        a = ingest.analyze_table(ingest.parse_any(make_xlsx({"a": rows}))[0])
        self.assertEqual(a["fields"][:4], ["full_name", "organization", "phone", "email"])
        self.assertEqual(a["fields"][4], "notes")

    def test_headerless_table_uses_content(self):
        rows = [["דנה כהן", "0501234567", "d@x.com"], ["רן ברק", "0527654321", "r@x.com"]]
        a = ingest.analyze_table(ingest.parse_any(make_xlsx({"a": rows}))[0])
        self.assertFalse(a["has_header"])
        self.assertEqual(a["fields"], ["full_name", "phone", "email"])

    def test_split_name_columns(self):
        rows = [["שם פרטי", "שם משפחה", "טלפון"], ["דנה", "כהן", "0501234567"]]
        a = ingest.analyze_table(ingest.parse_any(make_xlsx({"a": rows}))[0])
        self.assertEqual(ingest.build_cards(a)[0][0]["full_name"], "דנה כהן")

    def test_multiple_phones_and_skips(self):
        rows = [["שם", "נייד", "טלפון נוסף"], ["דנה", "0501234567", "0527654321"], ["", "", ""], ["x", "", ""]]
        a = ingest.analyze_table(ingest.parse_any(make_xlsx({"a": rows}))[0])
        cards, _ = ingest.build_cards(a)
        self.assertEqual(cards[0]["phone"], "+972501234567")
        self.assertIn("+972527654321", cards[0]["notes"])

    def test_csv_encodings_and_delimiters(self):
        text = "שם;טלפון;ארגון\nדנה כהן;0501234567;גן שקד\n"
        for enc in ("utf-8-sig", "cp1255", "utf-16"):
            tables = ingest.parse_any(text.encode(enc), "leads.csv")
            a = ingest.analyze_table(tables[0])
            self.assertEqual(ingest.build_cards(a)[0][0]["product"], "early_childhood", enc)

    def test_multiple_sheets(self):
        tables = ingest.parse_any(make_xlsx({"א": self.rows(), "ב": [["שם", "טלפון"], ["רן", "0521112222"]]}))
        self.assertEqual([t["name"] for t in tables], ["א", "ב"])

    def test_docx_tables_and_text_tables(self):
        doc = make_docx([("p", "מתנסים"), ("table", [HEADERS, ["דנה", "מתנס רעננה", "0501234567", "d@x.com", "רעננה", ""]]),
                         ("p", "רשימה נוספת"), ("p", "שם\tטלפון"), ("p", "רן\t0521112222")])
        tables = ingest.parse_any(doc)
        self.assertEqual([t["name"] for t in tables], ["מתנסים", "טבלה טקסטואלית 2"])
        a = ingest.analyze_table(tables[0])
        self.assertEqual(ingest.build_cards(a)[0][0]["product"], "adult_workshop")

    def test_rejects(self):
        with self.assertRaises(ingest.IngestError):
            ingest.parse_any(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"0" * 20)
        with self.assertRaises(ingest.IngestError):
            ingest.parse_any(b"")


class Google(unittest.TestCase):
    def test_urls(self):
        url, _ = ingest.google_export_url("https://docs.google.com/spreadsheets/d/AbC_123/edit#gid=77")
        self.assertEqual(url, "https://docs.google.com/spreadsheets/d/AbC_123/export?format=csv&gid=77")
        url, _ = ingest.google_export_url("https://docs.google.com/document/d/DOCID/edit?usp=sharing")
        self.assertEqual(url, "https://docs.google.com/document/d/DOCID/export?format=docx")
        for bad in ("https://evil.example.com/spreadsheets/d/x", "file:///etc/passwd", "https://docs.google.com/"):
            with self.assertRaises(ingest.IngestError):
                ingest.google_export_url(bad)


if __name__ == "__main__":
    unittest.main()
