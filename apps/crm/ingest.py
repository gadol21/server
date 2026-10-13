"""מודול ייבוא חכם (Smart Ingestion Engine).

קורא טבלאות מ-xlsx / csv / docx / Google Sheets / Google Docs, מזהה אוטומטית
את משמעות העמודות, מנקה טלפונים ואימיילים, מסווג לקטגוריית מוצר ובונה "כרטיס ליד".
אין תלויות חיצוניות (ספרייה סטנדרטית בלבד). שמירה ב-DB ומניעת כפילויות: server.py.
"""
import csv
import io
import re
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from decimal import Decimal, InvalidOperation

MAX_BYTES = 10 * 1024 * 1024
MAX_UNZIPPED = 200 * 1024 * 1024
MAX_ROWS = 5000
PREVIEW_ROWS = 3


class IngestError(Exception):
    """שגיאה שאפשר להציג למשתמש כמו שהיא."""


# --------------------------------------------------------------------------
# הגדרות: שדות, כותרות נרדפות, כללי סיווג, ערי השרון. כאן עורכים כדי לכוונן.
# --------------------------------------------------------------------------
FIELD_LABELS = {
    "full_name": "שם איש קשר",
    "first_name": "שם פרטי",
    "last_name": "שם משפחה",
    "role": "תפקיד",
    "organization": "ארגון / מוסד",
    "phone": "טלפון",
    "email": "אימייל",
    "city": "עיר / יישוב",
    "notes": "הערות",
    "ignore": "התעלם",
}
SINGLE_FIELDS = ("full_name", "first_name", "last_name", "role", "organization", "city")
MULTI_FIELDS = ("phone", "email")

HEADER_SYNONYMS = {
    "full_name": ["שם מלא", "שם איש קשר", "איש קשר", "שם", "שם הלקוח", "לקוח", "רכזת", "רכז",
                  "מנהל", "מנהלת", "מנהל/ת", "שם הרכז", "שם הרכזת", "שם המנהל", "contact",
                  "contact name", "name", "full name"],
    "first_name": ["שם פרטי", "פרטי", "first name", "firstname"],
    "last_name": ["שם משפחה", "משפחה", "last name", "lastname", "surname"],
    "role": ["תפקיד", "תואר", "role", "title", "position"],
    "organization": ["שם המוסד", "מוסד", "שם הארגון", "ארגון", "גוף", "שם הגוף", "עירייה", "מתנ\"ס",
                     "בית ספר", "מועדון", "גן", "שם המועדון", "מוסד/ארגון", "מקום", "שם המקום",
                     "company", "organization", "institution"],
    "city": ["עיר", "עיר/יישוב", "יישוב", "ישוב", "אזור", "מועצה", "רשות", "city", "area", "region",
             "location"],
    "phone": ["טלפון", "נייד", "טל", "פלאפון", "סלולרי", "טלפון נייד", "מספר טלפון", "מס טלפון",
              "phone", "mobile", "cell", "tel"],
    "email": ["אימייל", "אי מייל", "דוא\"ל", "מייל", "כתובת מייל", "כתובת אימייל", "דואר אלקטרוני",
              "email", "e-mail", "mail"],
    "notes": ["הערות", "הערה", "רקע", "רקע קודם", "פירוט", "תיאור", "notes", "comments", "remarks"],
}

# סדר חשוב: ערך ראשון = שם מוצר (מפתח ב-config.json). מילה בשם הארגון שוקלת 3, בתפקיד 2, בשאר 1.
CATEGORY_RULES = [
    ("early_childhood", ["פעוטון", "גן", "גן ילדים", "גני ילדים", "גיל הרך", "גיל רך", "ספרייה",
                         "ספריה", "ספריות", "ספריית", "הורים וילדים", "מעון", "משפחתון"]),
    ("sing_along", ["דיור מוגן", "50+", "ותיק", "גיל שלישי", "גיל השלישי", "שירה בציבור",
                    "גמלאים", "בית אבות", "אזרחים ותיקים"]),
    ("adult_workshop", ["חוג", "מתנ\"ס", "מרכז קהילתי", "מרכז קהילה", "העשרה"]),
]
GENERAL_PRODUCT = "general"

SHARON_CITIES = [
    "הרצליה", "רמת השרון", "רעננה", "כפר סבא", "הוד השרון", "נתניה", "כפר יונה",
    "קדימה צורן", "צורן", "תל מונד", "אבן יהודה", "כוכב יאיר", "צור יצחק", "עמק חפר",
    "לב השרון", "חבצלת השרון", "דרום השרון", "חוף השרון", "פרדסיה", "בני ציון",
    "כפר שמריהו", "גליל ים", "רשפון", "שפיים", "יד חנה", "אלישמע", "בית ברל", "נווה ימין",
    "עין ורד", "כפר נטר", "ביתן אהרון", "אביחיל", "ארסוף",
]
# הערה: לא נכללו יישובים ששמם גם מילה רגילה (קדימה, בצרה, משמרת) כדי למנוע זיהוי שגוי בהערות.


# --------------------------------------------------------------------------
# ניקוי טקסט
# --------------------------------------------------------------------------
_QUOTES = re.compile(r"[\"'`´׳״“”‘’]")


def clean(value):
    return re.sub(r"\s+", " ", str(value if value is not None else "").replace("\xa0", " ")).strip()


def norm_header(s):
    s = _QUOTES.sub("", str(s or "")).lower()
    return re.sub(r"[\s/\\\-_.:;,()\[\]{}|*+]+", " ", s).strip()


def norm_text(s):
    s = _QUOTES.sub("", str(s or "")).lower()
    return re.sub(r"[\s/\\\-_.:;,()\[\]{}|]+", " ", s).strip()


_BLANK_MARKERS = {"", "-", "--", "—", "–", "n/a", "na", "אין", "לא ידוע", "לא קיים", "null", "none"}


def is_blank(value):
    return clean(value).lower() in _BLANK_MARKERS


# --------------------------------------------------------------------------
# טלפון ואימייל
# --------------------------------------------------------------------------
def _normalize_phone_digits(digits, had_plus):
    """מחזיר '+972…' למספר ישראלי תקין, '+<cc>…' למספר זר סביר, או None."""
    if digits.startswith("00"):
        digits, had_plus = digits[2:], True
    if had_plus or digits.startswith("972"):
        if digits.startswith("972"):
            national = digits[3:].lstrip("0")
        else:
            return "+" + digits if 8 <= len(digits) <= 15 else None
    elif digits.startswith("0"):
        national = digits[1:]
    else:
        national = digits  # אקסל מוחק אפס מוביל: 501234567
    if re.fullmatch(r"5\d{8}|7\d{8}|[23489]\d{7}", national):
        return "+972" + national
    return None


def parse_phone_cell(raw):
    """תא טלפון -> (רשימת מספרים תקינים בפורמט E.164, רשימת ערכים לא תקינים)."""
    s = re.sub(r"\.0+$", "", clean(raw))
    s = re.split(r"שלוחה|שלו'|ext\.?|\bx\b", s, flags=re.I)[0]
    valid, invalid = [], []
    for part in re.split(r"[/,;|\n]|\bאו\b", s):
        part = part.strip()
        if not re.search(r"\d", part):
            continue
        digits = re.sub(r"\D", "", part)
        phone = _normalize_phone_digits(digits, part.lstrip().startswith("+"))
        (valid if phone else invalid).append(phone or part)
    return list(dict.fromkeys(valid)), invalid


EMAIL_RE = re.compile(r"^[^@\s,;<>()\[\]\"]+@[^@\s,;<>()\[\]\"]+\.[^@\s,;<>()\[\]\"]{2,}$")


def parse_email_cell(raw):
    """תא אימייל -> (תקינים באותיות קטנות, לא תקינים)."""
    valid, invalid = [], []
    for token in re.split(r"[\s,;]+", clean(raw)):
        token = re.sub(r"^mailto:", "", token.strip("<>.,;"), flags=re.I)
        if is_blank(token):
            continue
        (valid if EMAIL_RE.match(token) else invalid).append(token.lower() if EMAIL_RE.match(token) else token)
    return list(dict.fromkeys(valid)), invalid


def phone_key(raw):
    """מפתח כפילויות לטלפון (ספרות בפורמט בינלאומי), גם לערכים ישנים שהוקלדו בכל פורמט."""
    valid, _ = parse_phone_cell(raw)
    if valid:
        return re.sub(r"\D", "", valid[0])
    return re.sub(r"\D", "", str(raw or ""))


def email_key(raw):
    valid, _ = parse_email_cell(raw)
    return valid[0] if valid else ""


def name_org_key(name, org):
    return norm_text(name) + "|" + norm_text(org)


# --------------------------------------------------------------------------
# עיר ואזור
# --------------------------------------------------------------------------
def _city_regex(city):
    body = r"[\s\-]+".join(re.escape(p) for p in norm_text(city).split(" "))
    return re.compile(r"(?<!\w)[בלמהו]?" + body + r"(?!\w)")


_SHARON_RES = [(c, _city_regex(c)) for c in SHARON_CITIES]


def find_sharon_city(text):
    t = norm_text(text)
    for city, rx in _SHARON_RES:
        if rx.search(t):
            return city
    return ""


# --------------------------------------------------------------------------
# סיווג למוצר
# --------------------------------------------------------------------------
def _keyword_regex(kw):
    kw = norm_text(kw)
    prefix = "[והבלכשמ]{0,2}" if len(kw) >= 5 else "[והבלכש]{0,1}"
    body = r"\s+".join(re.escape(p) for p in kw.split(" "))
    finals = {"ן": "נ", "ם": "מ", "ך": "כ", "ף": "פ", "ץ": "צ"}
    if kw[-1] in finals:  # גן -> גנים, פעוטון -> פעוטונים
        body_plural = body[:-1] + finals[kw[-1]]
        tail = f"(?:{body}|{body_plural}(?:ים|ות))"
    else:
        tail = body + r"(?:ים|ות)?"
    return re.compile(r"(?<!\w)" + prefix + tail + r"(?!\w)")


_CATEGORY_RES = [(prod, [(kw, _keyword_regex(kw)) for kw in kws]) for prod, kws in CATEGORY_RULES]


def categorize(org, role, other):
    """-> (מפתח מוצר או None, רשימת מילות מפתח שזוהו). שוויון או היעדר התאמה = None (סיווג ידני)."""
    sources = [(norm_text(org), 3), (norm_text(role), 2), (norm_text(other), 1)]
    scores, hits = {}, {}
    for prod, rules in _CATEGORY_RES:
        for kw, rx in rules:
            for text, weight in sources:
                if text and rx.search(text):
                    scores[prod] = scores.get(prod, 0) + weight
                    hits.setdefault(prod, []).append(kw)
                    break
    if not scores:
        return None, []
    ranked = sorted(scores.items(), key=lambda kv: -kv[1])
    if len(ranked) > 1 and ranked[0][1] == ranked[1][1]:
        return None, sum(hits.values(), [])
    return ranked[0][0], hits[ranked[0][0]]


# --------------------------------------------------------------------------
# קריאת קבצים
# --------------------------------------------------------------------------
def _pad_trim(rows, name):
    rows = [[clean(c) for c in r] for r in rows]
    while rows and not any(rows[-1]):
        rows.pop()
    width = max((len(r) for r in rows), default=0)
    while width and not any(len(r) >= width and r[width - 1] for r in rows):
        width -= 1
    rows = [(r + [""] * width)[:width] for r in rows if any(r)]
    return {"name": name, "rows": rows[: MAX_ROWS + 20]}


def _num_text(v):
    try:
        d = Decimal(v)
    except InvalidOperation:
        return v
    return str(int(d)) if d == d.to_integral_value() else format(d.normalize(), "f")


def _col_index(ref):
    letters = re.match(r"[A-Za-z]+", ref).group(0).upper()
    n = 0
    for ch in letters:
        n = n * 26 + ord(ch) - 64
    return n - 1


def _iter_local(root, name):
    """כמו Element.iter, אבל לפי שם התגית בלבד (בלי namespace)."""
    return (el for el in root.iter() if el.tag == name or el.tag.endswith("}" + name))


def parse_xlsx(z):
    ns = "{*}"
    shared = []
    if "xl/sharedStrings.xml" in z.namelist():
        root = ET.fromstring(z.read("xl/sharedStrings.xml"))
        shared = ["".join(t.text or "" for t in _iter_local(si, "t")) for si in _iter_local(root, "si")]
    wb = ET.fromstring(z.read("xl/workbook.xml"))
    rels = {r.get("Id"): r.get("Target") for r in
            _iter_local(ET.fromstring(z.read("xl/_rels/workbook.xml.rels")), "Relationship")}
    rid_attr = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
    tables = []
    for sheet in _iter_local(wb, "sheet"):
        if sheet.get("state") in ("hidden", "veryHidden"):
            continue
        target = rels.get(sheet.get(rid_attr), "")
        path = target.lstrip("/") if target.startswith("/") else "xl/" + target
        if path not in z.namelist():
            continue
        rows = []
        for row in _iter_local(ET.fromstring(z.read(path)), "row"):
            cells = {}
            for pos, c in enumerate(row.findall(ns + "c")):
                idx = _col_index(c.get("r")) if c.get("r") else pos
                t, v = c.get("t"), c.find(ns + "v")
                if t == "inlineStr":
                    val = "".join(x.text or "" for x in _iter_local(c, "t"))
                elif v is None or v.text is None:
                    val = ""
                elif t == "s":
                    val = shared[int(v.text)] if int(v.text) < len(shared) else ""
                elif t == "b":
                    val = "כן" if v.text == "1" else "לא"
                elif t in ("str", "e"):
                    val = "" if t == "e" else v.text
                else:
                    val = _num_text(v.text)
                cells[idx] = val
            rows.append([cells.get(i, "") for i in range(max(cells, default=-1) + 1)])
        tables.append(_pad_trim(rows, sheet.get("name") or "גיליון"))
    return tables


_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def _para_text(p):
    out = []
    for el in p.iter():
        if el.tag == _W + "t":
            out.append(el.text or "")
        elif el.tag == _W + "tab":
            out.append("\t")
        elif el.tag in (_W + "br", _W + "cr"):
            out.append("\n")
    return "".join(out)


def parse_docx(z):
    """מחלץ טבלאות אמיתיות מגוף המסמך. אם אין, מחפש 'טבלאות טקסט' מופרדות בטאב או ב-|."""
    body = ET.fromstring(z.read("word/document.xml")).find(_W + "body")
    tables, last_heading, text_block = [], "", []

    def flush_text_block():
        if len(text_block) >= 2:
            rows = [re.split(r"\t|\s*\|\s*", line) for line in text_block]
            if max(len(r) for r in rows) >= 2:
                tables.append(_pad_trim(rows, f"טבלה טקסטואלית {len(tables) + 1}"))
        text_block.clear()

    for child in body:
        if child.tag == _W + "tbl":
            flush_text_block()
            rows = []
            for tr in child.findall(_W + "tr"):
                row = []
                for tc in tr.findall(_W + "tc"):
                    span = tc.find(f"{_W}tcPr/{_W}gridSpan")
                    row.append("\n".join(_para_text(p) for p in tc.findall(_W + "p")))
                    row += [""] * (int(span.get(_W + "val", "1")) - 1 if span is not None else 0)
                rows.append(row)
            tables.append(_pad_trim(rows, last_heading or f"טבלה {len(tables) + 1}"))
        elif child.tag == _W + "p":
            text = _para_text(child).strip()
            if "\t" in text or " | " in text:
                text_block.append(text)
            else:
                flush_text_block()
                if text:
                    last_heading = text[:60]
    flush_text_block()
    return [t for t in tables if t["rows"]]


def _decode_text(data):
    if data[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return data.decode("utf-16")
    for enc in ("utf-8-sig", "cp1255"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            pass
    return data.decode("latin-1")


def parse_csv(data, filename=""):
    text = _decode_text(data)
    sample = "\n".join(text.splitlines()[:5])
    delim = max(",;\t|", key=sample.count)
    rows = list(csv.reader(io.StringIO(text), delimiter=delim))
    return _pad_trim(rows, filename.rsplit(".", 1)[0] or "קובץ CSV")


def parse_any(data, filename=""):
    """מזהה את סוג הקובץ לפי התוכן (לא לפי הסיומת) ומחזיר רשימת טבלאות [{name, rows}]."""
    if len(data) > MAX_BYTES:
        raise IngestError("הקובץ גדול מדי (מעל 10MB)")
    if data[:4] == b"PK\x03\x04":
        try:
            z = zipfile.ZipFile(io.BytesIO(data))
        except zipfile.BadZipFile:
            raise IngestError("הקובץ פגום")
        if sum(i.file_size for i in z.infolist()) > MAX_UNZIPPED:
            raise IngestError("הקובץ גדול מדי אחרי פריסה")
        names = set(z.namelist())
        if "xl/workbook.xml" in names:
            tables = parse_xlsx(z)
        elif "word/document.xml" in names:
            tables = parse_docx(z)
        else:
            raise IngestError("סוג הקובץ לא נתמך. נתמכים: xlsx, csv, docx")
    elif data[:8] == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1":
        raise IngestError("זה קובץ בפורמט ישן (xls/doc). פתח באקסל/וורד ושמור בשם חדש כ-xlsx או csv")
    elif data[:5] == b"%PDF-":
        raise IngestError("קובצי PDF לא נתמכים. נתמכים: xlsx, csv, docx")
    else:
        tables = [parse_csv(data, filename)]
    tables = [t for t in tables if len(t["rows"]) >= 1]
    if not tables:
        raise IngestError("לא נמצאו טבלאות עם נתונים בקובץ")
    return tables


# --------------------------------------------------------------------------
# Google Sheets / Docs (קישור שמשותף כ"כל מי שיש לו קישור")
# --------------------------------------------------------------------------
class _GoogleOnlyRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        host = urllib.parse.urlparse(newurl).hostname or ""
        if not host.endswith(("google.com", "googleusercontent.com")):
            raise IngestError("הקישור הפנה לאתר שאינו של גוגל")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _http_get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 CRM-Importer"})
    try:
        with urllib.request.build_opener(_GoogleOnlyRedirects).open(req, timeout=25) as resp:
            data = resp.read(MAX_BYTES + 1)
    except urllib.error.HTTPError as err:
        if err.code in (401, 403, 404):
            raise IngestError("אין גישה למסמך. ב-Google: שיתוף ← 'כל מי שיש לו את הקישור' ← צופה")
        raise IngestError(f"שגיאת הורדה מגוגל ({err.code})")
    except (urllib.error.URLError, TimeoutError) as err:
        raise IngestError(f"לא ניתן להתחבר לגוגל: {err}")
    if len(data) > MAX_BYTES:
        raise IngestError("המסמך גדול מדי (מעל 10MB)")
    if data.lstrip()[:15].lower().startswith((b"<!doctype html", b"<html")):
        raise IngestError("המסמך לא פתוח לצפייה. ב-Google: שיתוף ← 'כל מי שיש לו את הקישור' ← צופה")
    return data


def google_export_url(link):
    """קישור Sheets / Docs / קובץ ב-Drive -> (כתובת הורדה, שם תצוגה)."""
    u = urllib.parse.urlparse(link.strip())
    if u.scheme not in ("http", "https") or u.hostname not in ("docs.google.com", "drive.google.com"):
        raise IngestError("הקישור חייב להיות של Google Docs / Sheets / Drive")
    m = re.search(r"/(spreadsheets|document|file)/d/([A-Za-z0-9_-]+)", u.path)
    if not m:
        raise IngestError("לא זוהה מזהה מסמך בקישור")
    kind, doc_id = m.groups()
    if kind == "spreadsheets":
        gid = re.search(r"gid=(\d+)", u.query + "&" + u.fragment)
        extra = f"&gid={gid.group(1)}" if gid else ""
        return f"https://docs.google.com/spreadsheets/d/{doc_id}/export?format=csv{extra}", "Google Sheets"
    if kind == "document":
        return f"https://docs.google.com/document/d/{doc_id}/export?format=docx", "Google Docs"
    return f"https://drive.google.com/uc?export=download&id={doc_id}", "Google Drive"


def fetch_google(link):
    url, label = google_export_url(link)
    return parse_any(_http_get(url), label), label


# --------------------------------------------------------------------------
# מיפוי עמודות
# --------------------------------------------------------------------------
_SYN = {f: [norm_header(s) for s in syns] for f, syns in HEADER_SYNONYMS.items()}
_SCORED_FIELDS = [f for f in HEADER_SYNONYMS if f != "notes"]


def header_score(header, field):
    h = norm_header(header)
    if not h:
        return 0
    best = 0
    for syn in _SYN[field]:
        if h == syn:
            return 100
        if f" {syn} " in f" {h} ":
            best = max(best, 60 + min(len(syn), 15) + (10 if field in MULTI_FIELDS else 0))
        elif len(h) >= 3 and f" {h} " in f" {syn} ":
            best = max(best, 55)
    return best


def _column_stats(values):
    sample = [v for v in values if not is_blank(v)][:200]
    n = len(sample)
    if not n:
        return {"n": 0, "phone": 0, "email": 0, "digits": 0}
    return {
        "n": n,
        "phone": sum(1 for v in sample if parse_phone_cell(v)[0]) / n,
        "email": sum(1 for v in sample if parse_email_cell(v)[0]) / n,
        "digits": sum(1 for v in sample if re.search(r"\d", v)) / n,
    }


def _score(field, header, stats):
    s = header_score(header, field)
    if field == "phone":
        if stats["phone"] >= 0.6:
            s = max(s, 80)
        elif stats["n"] and stats["phone"] < 0.3:
            s = int(s * 0.4)
    elif field == "email":
        if stats["email"] >= 0.6:
            s = max(s, 85)
        elif stats["n"] and stats["email"] < 0.3:
            s = int(s * 0.4)
    else:
        if stats["phone"] > 0.5 or stats["email"] > 0.5:
            s = 0
        elif stats["digits"] > 0.6 and s < 100:
            s = int(s * 0.5)
    return s


_NAME_LIKE = re.compile(r"^[א-תA-Za-z][א-תA-Za-z'\" .\-]{1,40}$")


def detect_header_row(rows):
    best_hits, best_idx = 0, -1
    for i, row in enumerate(rows[:10]):
        cells = [c for c in row if c]
        if len(cells) < 2:
            continue
        hits = sum(1 for c in cells if len(c.split()) <= 4 and max(header_score(c, f) for f in HEADER_SYNONYMS) >= 60)
        if hits > best_hits:
            best_hits, best_idx = hits, i
    return best_idx if best_hits >= 2 else -1


def auto_map(headers, columns):
    """-> רשימת שדות לפי עמודה, ופירוט ההחלטה לכל עמודה."""
    stats = [_column_stats(col) for col in columns]
    cands = sorted(((_score(f, headers[i], stats[i]), i, f)
                    for i in range(len(headers)) for f in _SCORED_FIELDS), reverse=True)
    fields, reasons, scores = [None] * len(headers), [""] * len(headers), [0] * len(headers)
    taken = set()
    for sc, col, field in cands:
        if sc < 55 or fields[col] or (field in SINGLE_FIELDS and field in taken):
            continue
        if field in MULTI_FIELDS and sc < 60:
            continue
        fields[col], scores[col] = field, sc
        reasons[col] = "כותרת" if header_score(headers[col], field) >= 55 else "תוכן העמודה"
        taken.add(field)
    for i, h in enumerate(headers):
        if fields[i]:
            continue
        has_data = stats[i]["n"] > 0
        if header_score(h, "notes") >= 60:
            fields[i], reasons[i], scores[i] = "notes", "כותרת", 90
        elif has_data:
            fields[i], reasons[i] = "notes", "לא זוהה ← הערות"
        else:
            fields[i], reasons[i] = "ignore", "עמודה ריקה"
    if not ({"full_name", "first_name"} & set(fields)):
        for i, col in enumerate(columns):
            vals = [v for v in col if not is_blank(v)][:200]
            if fields[i] == "notes" and vals and sum(
                    1 for v in vals if _NAME_LIKE.match(v) and len(v.split()) <= 4) / len(vals) >= 0.7:
                fields[i], reasons[i], scores[i] = "full_name", "ניחוש לפי תוכן", 40
                break
    return fields, [{"field": f, "reason": r, "score": s} for f, r, s in zip(fields, reasons, scores)]


def analyze_table(table):
    rows = table["rows"]
    h = detect_header_row(rows)
    width = len(rows[0]) if rows else 0
    headers = rows[h] if h >= 0 else [f"עמודה {i + 1}" for i in range(width)]
    data = rows[h + 1:] if h >= 0 else rows
    data = [r for r in data if any(r)][:MAX_ROWS]
    columns = [[r[i] if i < len(r) else "" for r in data] for i in range(width)]
    fields, detail = auto_map(headers, columns)
    return {
        "name": table["name"], "has_header": h >= 0, "headers": headers, "rows": data,
        "fields": fields, "detail": detail, "first_row_no": (h + 2) if h >= 0 else 1,
    }


# --------------------------------------------------------------------------
# שורה -> כרטיס ליד
# --------------------------------------------------------------------------
def _is_notes_header(h):
    return header_score(h, "notes") >= 60


def build_card(row, headers, fields, row_no):
    """-> (card, None) או (None, סיבת דילוג)."""
    def vals(field):
        return [(headers[i], clean(row[i])) for i, f in enumerate(fields)
                if f == field and i < len(row) and not is_blank(row[i])]

    warnings, extra = [], []
    phones, bad_phones = [], []
    for _, v in vals("phone"):
        ok, bad = parse_phone_cell(v)
        phones += ok
        bad_phones += bad
    phones = list(dict.fromkeys(phones))
    emails, bad_emails = [], []
    for _, v in vals("email"):
        ok, bad = parse_email_cell(v)
        emails += ok
        bad_emails += bad
    emails = list(dict.fromkeys(emails))
    extra += [f"טלפון נוסף: {p}" for p in phones[1:]] + [f"אימייל נוסף: {e}" for e in emails[1:]]
    for b in bad_phones:
        warnings.append(f"טלפון לא תקין: {b}")
        extra.append(f"טלפון (לא תקין בקובץ): {b}")
    for b in bad_emails:
        warnings.append(f"אימייל לא תקין: {b}")
        extra.append(f"אימייל (לא תקין בקובץ): {b}")

    first = " ".join(v for _, v in vals("first_name"))
    last = " ".join(v for _, v in vals("last_name"))
    name = f"{first} {last}".strip() or next((v for _, v in vals("full_name")), "")
    if "@" in name or len(re.sub(r"\D", "", name)) >= 7:
        warnings.append(f"השם נראה כמו טלפון/מייל: {name}")
        name = ""
    org = next((v for _, v in vals("organization")), "")
    role = next((v for _, v in vals("role")), "")
    if not name and org:
        name = org
        warnings.append("אין שם איש קשר. נשמר שם הארגון")
    if not name:
        return None, "אין שם איש קשר או ארגון"

    notes_vals = [(h, v) for h, v in vals("notes")]
    notes = [f"תפקיד: {role}"] if role else []
    notes += [v if _is_notes_header(h) else f"{h}: {v}" for h, v in notes_vals]
    notes += extra

    city = next((v for _, v in vals("city")), "")
    free_text = " ".join([org, role] + [v for _, v in notes_vals])
    if not city:
        city = find_sharon_city(free_text)
    region = "שרון והסביבה" if city and find_sharon_city(city) else ("אחר" if city else "")

    product, hits = categorize(org, role, " ".join(v for _, v in notes_vals))
    return {
        "row": row_no, "full_name": name, "organization": org, "phone": phones[0] if phones else "",
        "email": emails[0] if emails else "", "city": city, "region": region,
        "notes": "\n".join(notes), "product": product or GENERAL_PRODUCT,
        "needs_review": product is None, "matched": hits, "warnings": warnings,
    }, None


def build_cards(analysis, fields=None):
    fields = fields or analysis["fields"]
    cards, skipped = [], []
    for i, row in enumerate(analysis["rows"]):
        card, reason = build_card(row, analysis["headers"], fields, analysis["first_row_no"] + i)
        if card:
            cards.append(card)
        else:
            skipped.append({"row": analysis["first_row_no"] + i, "reason": reason})
    return cards, skipped
