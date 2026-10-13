#!/usr/bin/env python3
"""CRM קל לעסק הופעות וסדנאות מוזיקליות.

שרת אחד, בלי תלויות חיצוניות (ספרייה סטנדרטית של Python בלבד):
  - REST API + קבצים סטטיים (public/)
  - SQLite לשמירת הנתונים (data/crm.db)
  - מתזמן רקע שבודק כל דקה אילו לידים צריכים מייל מעקב
"""
import json
import mimetypes
import os
import re
import secrets
import shutil
import smtplib
import sqlite3
import ssl
import sys
import threading
import time
from datetime import date, datetime, timedelta
from email.message import EmailMessage
from html import escape
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote, unquote, urlparse

import ingest

ROOT = Path(__file__).parent
PUBLIC = ROOT / "public"
DB_PATH = Path(os.environ.get("CRM_DB") or ROOT / "data" / "crm.db")  # CRM_DB: לבדיקות
CONFIG_PATH = ROOT / "config.json"

STATUSES = {
    "imported": "ליד חדש (יובא מקובץ)",
    "new": "פנייה ראשונית",
    "offer_sent": "נשלחה הצעה",
    "followup": "מעקב",
    "closed": "סגור",
    "irrelevant": "לא רלוונטי",
}
LEAD_FIELDS = ["full_name", "phone", "email", "organization", "status", "product",
               "contact_date", "event_date", "notes", "followup_due_at", "city", "region", "tags"]
NEW_STATUSES = ("new", "imported")  # עדיין לא נשלחו חומרים

_db_lock = threading.Lock()


# ---------------------------------------------------------------- config / db
def load_config():
    if not CONFIG_PATH.exists():
        shutil.copy(ROOT / "config.example.json", CONFIG_PATH)
    return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))


def db():
    DB_PATH.parent.mkdir(exist_ok=True)
    con = sqlite3.connect(DB_PATH)
    con.row_factory = sqlite3.Row
    return con


def init_db():
    with db() as con:
        con.executescript("""
        CREATE TABLE IF NOT EXISTS leads (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            full_name TEXT NOT NULL,
            phone TEXT NOT NULL,
            email TEXT DEFAULT '',
            organization TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'new',
            product TEXT NOT NULL,
            contact_date TEXT,
            event_date TEXT,
            notes TEXT DEFAULT '',
            followup_due_at TEXT,
            followup_sent_at TEXT,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS message_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            lead_id INTEGER NOT NULL,
            channel TEXT NOT NULL,      -- whatsapp | email | followup
            subject TEXT DEFAULT '',
            body TEXT DEFAULT '',
            mode TEXT NOT NULL,         -- sent | simulated | failed | opened
            error TEXT DEFAULT '',
            sent_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            lead_id INTEGER,
            kind TEXT NOT NULL,         -- followup_sent | followup_manual | error
            text TEXT NOT NULL,
            created_at TEXT NOT NULL,
            read INTEGER NOT NULL DEFAULT 0
        );
        """)
        have = {r["name"] for r in con.execute("PRAGMA table_info(leads)")}
        for col in ("city", "region", "tags", "source"):  # עמודות שנוספו עם מודול הייבוא
            if col not in have:
                con.execute(f"ALTER TABLE leads ADD COLUMN {col} TEXT DEFAULT ''")


def now_iso():
    return datetime.now().isoformat(timespec="seconds")


# ------------------------------------------------------------------ templates
def first_name(full_name):
    return (full_name or "").strip().split(" ")[0] or "שלום"


def build_links(product):
    lines = [f"🎬 סרטון: {v}" for v in product.get("videos", []) if v]
    if product.get("pdf"):
        lines.append(f"📄 קובץ PDF: {product['pdf']}")
    return "\n".join(lines)


def render(template, lead, cfg):
    product = cfg["products"].get(lead["product"]) or next(iter(cfg["products"].values()))
    values = {
        "first_name": first_name(lead["full_name"]),
        "full_name": lead["full_name"],
        "product_title": product["title"],
        "summary": product["summary"],
        "links": build_links(product),
        "business_name": cfg["business_name"],
        "sender_name": cfg["sender_name"],
    }
    return re.sub(r"\{(\w+)\}", lambda m: values.get(m.group(1), m.group(0)), template)


def normalize_phone(phone):
    """050-123-4567 -> 972501234567 (פורמט wa.me)."""
    digits = re.sub(r"\D", "", phone or "")
    if digits.startswith("00"):
        digits = digits[2:]
    if digits.startswith("0"):
        digits = "972" + digits[1:]
    return digits


def whatsapp_message(lead, cfg):
    text = render(cfg["whatsapp_template"], lead, cfg)
    url = f"https://wa.me/{normalize_phone(lead['phone'])}?text={quote(text)}"
    return text, url


def offer_email(lead, cfg):
    product = cfg["products"].get(lead["product"]) or next(iter(cfg["products"].values()))
    return (render(product["email_subject"], lead, cfg),
            render(product["email_body"], lead, cfg))


def followup_email(lead, cfg):
    return (render(cfg["followup_subject"], lead, cfg),
            render(cfg["followup_body"], lead, cfg))


# ----------------------------------------------------------------------- mail
def send_mail(cfg, to_email, subject, body):
    """מחזיר 'sent' או 'simulated' (כשלא הוגדר SMTP). זורק חריגה בכישלון."""
    smtp = cfg["smtp"]
    if not smtp.get("host"):
        return "simulated"

    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = f"{cfg['sender_name']} <{smtp['from_email'] or smtp['user']}>"
    msg["To"] = to_email
    if smtp.get("reply_to"):
        msg["Reply-To"] = smtp["reply_to"]
    msg.set_content(body)
    html_body = re.sub(r"(https?://\S+)", r'<a href="\1">\1</a>', escape(body)).replace("\n", "<br>")
    msg.add_alternative(f'<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px">{html_body}</div>',
                        subtype="html")

    ctx = ssl.create_default_context()
    if smtp.get("security") == "ssl":
        server = smtplib.SMTP_SSL(smtp["host"], smtp["port"], context=ctx, timeout=30)
    else:
        server = smtplib.SMTP(smtp["host"], smtp["port"], timeout=30)
        if smtp.get("security") == "starttls":
            server.starttls(context=ctx)
    with server:
        if smtp.get("user"):
            server.login(smtp["user"], smtp["password"])
        server.send_message(msg)
    return "sent"


# ------------------------------------------------------------------- lead ops
def log_message(con, lead_id, channel, subject, body, mode, error=""):
    con.execute("INSERT INTO message_log (lead_id, channel, subject, body, mode, error, sent_at) "
                "VALUES (?,?,?,?,?,?,?)", (lead_id, channel, subject, body, mode, error, now_iso()))


def notify(con, lead_id, kind, text):
    con.execute("INSERT INTO notifications (lead_id, kind, text, created_at) VALUES (?,?,?,?)",
                (lead_id, kind, text, now_iso()))


def start_timer(con, lead_id, cfg):
    due = (datetime.now() + timedelta(days=cfg["followup_days"])).isoformat(timespec="seconds")
    con.execute("UPDATE leads SET followup_due_at=?, followup_sent_at=NULL WHERE id=?", (due, lead_id))


def change_status(con, lead_id, new_status, cfg):
    """נקודה אחת לשינוי סטטוס – כאן מופעל/מבוטל טיימר המעקב."""
    old = con.execute("SELECT status FROM leads WHERE id=?", (lead_id,)).fetchone()["status"]
    con.execute("UPDATE leads SET status=? WHERE id=?", (new_status, lead_id))
    if new_status == "offer_sent" and old != "offer_sent":
        start_timer(con, lead_id, cfg)
    elif new_status != "offer_sent":
        con.execute("UPDATE leads SET followup_due_at=NULL WHERE id=?", (lead_id,))


def run_followups():
    """רץ ברקע: שולח מייל מעקב לכל ליד שהטיימר שלו הגיע ושהסטטוס שלו עדיין 'נשלחה הצעה'."""
    cfg = load_config()
    with _db_lock, db() as con:
        due = con.execute(
            "SELECT * FROM leads WHERE status='offer_sent' AND followup_sent_at IS NULL "
            "AND followup_due_at IS NOT NULL AND followup_due_at <= ?", (now_iso(),)).fetchall()
        for lead in due:
            lead = dict(lead)
            if not lead["email"]:
                notify(con, lead["id"], "followup_manual",
                       f"עברו {cfg['followup_days']} ימים מאז שנשלחה הצעה ל{lead['full_name']} – אין מייל, "
                       f"כדאי לחזור בוואטסאפ/טלפון")
                con.execute("UPDATE leads SET followup_sent_at=?, status='followup' WHERE id=?",
                            (now_iso(), lead["id"]))
                continue
            subject, body = followup_email(lead, cfg)
            try:
                mode = send_mail(cfg, lead["email"], subject, body)
            except Exception as exc:  # נסה שוב בעוד שעה, והתרע פעם אחת
                log_message(con, lead["id"], "followup", subject, body, "failed", str(exc))
                notify(con, lead["id"], "error", f"שליחת מייל מעקב ל{lead['full_name']} נכשלה: {exc}")
                con.execute("UPDATE leads SET followup_due_at=? WHERE id=?",
                            ((datetime.now() + timedelta(hours=1)).isoformat(timespec="seconds"), lead["id"]))
                continue
            log_message(con, lead["id"], "followup", subject, body, mode)
            con.execute("UPDATE leads SET followup_sent_at=?, status='followup' WHERE id=?",
                        (now_iso(), lead["id"]))
            suffix = " (מצב הדגמה – לא נשלח בפועל)" if mode == "simulated" else ""
            notify(con, lead["id"], "followup_sent", f"נשלח מייל מעקב ל{lead['full_name']}{suffix}")


def scheduler_loop():
    while True:
        try:
            run_followups()
        except Exception as exc:
            print("scheduler error:", exc, file=sys.stderr)
        time.sleep(60)


# ----------------------------------------------------------------------- HTTP
# ------------------------------------------------------------------ ייבוא
_imports = {}  # import_id -> {"tables": [analysis...], "source": str, "ts": float}
_imports_lock = threading.Lock()


def register_import(tables, source, cfg):
    analyses = [ingest.analyze_table(t) for t in tables]
    with _imports_lock:
        for key in [k for k, v in _imports.items() if time.time() - v["ts"] > 3600]:
            del _imports[key]
        import_id = secrets.token_hex(8)
        _imports[import_id] = {"tables": analyses, "source": source, "ts": time.time()}
    return {"import_id": import_id, "source": source, "field_labels": ingest.FIELD_LABELS,
            "tables": [describe_table(i, t, cfg) for i, t in enumerate(analyses)]}


def get_import(import_id):
    with _imports_lock:
        session = _imports.get(import_id)
    if not session:
        raise ApiError("הייבוא פג תוקף. העלה את הקובץ מחדש", 404)
    return session


def describe_table(idx, analysis, cfg):
    cards, skipped = ingest.build_cards(analysis)
    products = cfg["products"]
    preview = [{**c, "product_title": products.get(c["product"], {}).get("title", c["product"])}
               for c in cards[:ingest.PREVIEW_ROWS]]
    return {
        "index": idx, "name": analysis["name"], "has_header": analysis["has_header"],
        "headers": analysis["headers"], "fields": analysis["fields"], "detail": analysis["detail"],
        "row_count": len(analysis["rows"]), "valid_count": len(cards), "skipped": skipped[:5],
        "skipped_count": len(skipped), "needs_review": sum(c["needs_review"] for c in cards),
        "warning_count": sum(bool(c["warnings"]) for c in cards), "preview": preview,
    }


def _split_tags(text):
    return [t.strip() for t in (text or "").split(",") if t.strip()]


def commit_import(analyses, source, cfg):
    """יוצר כרטיסים חדשים או ממזג לקיימים (לפי טלפון, אחר כך אימייל). לא דורס סטטוס, מוצר או היסטוריה."""
    stamp = date.today().strftime("%d/%m/%Y")
    cards, skipped = [], []
    for a in analyses:
        c, s = ingest.build_cards(a)
        cards += c
        skipped += [{**x, "table": a["name"]} for x in s]
    result = {"created": 0, "updated": 0, "unchanged": 0, "needs_review": 0, "skipped": skipped,
              "warnings": sum(bool(c["warnings"]) for c in cards), "by_product": {}}

    with _db_lock, db() as con:
        by_phone, by_email, by_name = {}, {}, {}

        def index(lead):
            if ingest.phone_key(lead["phone"]):
                by_phone.setdefault(ingest.phone_key(lead["phone"]), lead["id"])
            if ingest.email_key(lead["email"]):
                by_email.setdefault(ingest.email_key(lead["email"]), lead["id"])
            by_name.setdefault(ingest.name_org_key(lead["full_name"], lead["organization"]), lead["id"])

        for row in con.execute("SELECT * FROM leads"):
            index(dict(row))

        for c in cards:
            found = by_phone.get(ingest.phone_key(c["phone"])) if c["phone"] else None
            found = found or (by_email.get(ingest.email_key(c["email"])) if c["email"] else None)
            if not found and not c["phone"] and not c["email"]:
                found = by_name.get(ingest.name_org_key(c["full_name"], c["organization"]))
            if found:
                lead = dict(con.execute("SELECT * FROM leads WHERE id=?", (found,)).fetchone())
                changes = merge_changes(lead, c, stamp)
                if changes:
                    sets = ", ".join(f"{k}=?" for k in changes)
                    con.execute(f"UPDATE leads SET {sets} WHERE id=?", [*changes.values(), found])
                    lead.update(changes)
                    index(lead)
                result["updated" if changes else "unchanged"] += 1
                continue
            tags = [f"יובא מקובץ {stamp}"] + (["דרוש סיווג ידני"] if c["needs_review"] else [])
            cur = con.execute(
                "INSERT INTO leads (full_name, phone, email, organization, status, product, notes, city, "
                "region, tags, source, created_at) VALUES (?,?,?,?,'imported',?,?,?,?,?,?,?)",
                (c["full_name"], c["phone"], c["email"], c["organization"], c["product"], c["notes"],
                 c["city"], c["region"], ", ".join(tags), source, now_iso()))
            index({**c, "id": cur.lastrowid})
            result["created"] += 1
            result["needs_review"] += c["needs_review"]
            title = cfg["products"].get(c["product"], {}).get("title", c["product"])
            result["by_product"][title] = result["by_product"].get(title, 0) + 1
    return result


def merge_changes(lead, card, stamp):
    """מה לעדכן בליד קיים: ממלא רק שדות ריקים, מוסיף הערות/טלפון/מייל נוספים, ומוסיף תגית עדכון."""
    changes = {k: card[k] for k in ("email", "phone", "organization", "city", "region")
               if card[k] and not (lead[k] or "").strip()}
    existing_notes = lead["notes"] or ""
    lines = [card["notes"]] if card["notes"] else []
    if card["phone"] and lead["phone"] and ingest.phone_key(card["phone"]) != ingest.phone_key(lead["phone"]):
        lines.append(f"טלפון נוסף מהקובץ: {card['phone']}")
    if card["email"] and lead["email"] and card["email"] != ingest.email_key(lead["email"]):
        lines.append(f"אימייל נוסף מהקובץ: {card['email']}")
    if card["full_name"] != card["organization"] and card["full_name"] and \
            ingest.norm_text(card["full_name"]) != ingest.norm_text(lead["full_name"]):
        lines.append(f"איש קשר נוסף בקובץ: {card['full_name']}")
    if card["organization"] and lead["organization"] and \
            ingest.norm_text(card["organization"]) != ingest.norm_text(lead["organization"]):
        lines.append(f"ארגון נוסף בקובץ: {card['organization']}")
    lines = [x for x in lines if x not in existing_notes]
    if lines:
        changes["notes"] = (existing_notes + "\n" if existing_notes else "") + f"[ייבוא {stamp}] " + "\n".join(lines)
    tags, tag = _split_tags(lead["tags"]), f"עודכן מקובץ חיצוני {stamp}"
    if tag not in tags:
        changes["tags"] = ", ".join(tags + [tag])
    return changes


class ApiError(Exception):
    def __init__(self, message, code=400):
        super().__init__(message)
        self.code = code


def clean_lead_payload(data, cfg, partial=False):
    out = {}
    for key in LEAD_FIELDS:
        if key in data:
            val = data[key]
            out[key] = val.strip() if isinstance(val, str) else val
    if "followup_due_at" in out and not out["followup_due_at"]:
        out["followup_due_at"] = None
    if not partial:
        if not out.get("full_name") or not out.get("phone"):
            raise ApiError("שם וטלפון הם שדות חובה")
    if "status" in out and out["status"] not in STATUSES:
        raise ApiError("סטטוס לא חוקי")
    if "product" in out and out["product"] not in cfg["products"]:
        raise ApiError("סוג מוצר לא חוקי")
    return out


def get_lead(con, lead_id):
    row = con.execute("SELECT * FROM leads WHERE id=?", (lead_id,)).fetchone()
    if not row:
        raise ApiError("הליד לא נמצא", 404)
    return dict(row)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):  # שקט
        pass

    # ---- helpers
    def send_json(self, payload, code=200):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        if not length:
            return {}
        try:
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except ValueError:
            raise ApiError("JSON לא תקין")

    def read_raw(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length > ingest.MAX_BYTES:
            raise ApiError("הקובץ גדול מדי (מעל 10MB)", 413)
        return self.rfile.read(length)

    def serve_static(self, path):
        rel = "index.html" if path in ("", "/") else path.lstrip("/")
        file = (PUBLIC / rel).resolve()
        if PUBLIC.resolve() not in file.parents or not file.is_file():
            self.send_error(404)
            return
        body = file.read_bytes()
        ctype = mimetypes.guess_type(file.name)[0] or "application/octet-stream"
        self.send_response(200)
        self.send_header("Content-Type", f"{ctype}; charset=utf-8" if ctype.startswith("text") or ctype.endswith("javascript") else ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)

    def dispatch(self, method):
        path = urlparse(self.path).path
        if not path.startswith("/api/"):
            if method == "GET":
                return self.serve_static(path)
            return self.send_error(405)
        try:
            if method == "POST" and path == "/api/run-followups":  # כפתור "בדוק מעקבים עכשיו"
                run_followups()  # לוקח את הנעילה בעצמו
                return self.send_json({"ok": True})
            if path.startswith("/api/import/"):  # רשת/פענוח קבצים: מחוץ לנעילת ה-DB
                return self.send_json(self.import_route(method, path))
            with _db_lock:
                result = self.route(method, path)
            self.send_json(result)
        except (ApiError, ingest.IngestError) as err:
            self.send_json({"error": str(err)}, getattr(err, "code", 400))
        except Exception as exc:
            self.send_json({"error": f"שגיאת שרת: {exc}"}, 500)

    do_GET = lambda self: self.dispatch("GET")
    do_POST = lambda self: self.dispatch("POST")
    do_PUT = lambda self: self.dispatch("PUT")
    do_DELETE = lambda self: self.dispatch("DELETE")

    # ---- ייבוא: שלב 1 פענוח + מיפוי אוטומטי, שלב 2 תצוגה מקדימה/תיקון מיפוי, שלב 3 אישור
    def import_route(self, method, path):
        if method != "POST":
            raise ApiError("נתיב לא נמצא", 404)
        cfg = load_config()
        if path == "/api/import/file":
            name = unquote(self.headers.get("X-Filename", "")) or "קובץ"
            return register_import(ingest.parse_any(self.read_raw(), name), name, cfg)
        data = self.read_json()
        if path == "/api/import/url":
            tables, label = ingest.fetch_google(str(data.get("url", "")))
            return register_import(tables, label, cfg)
        session = get_import(data.get("import_id"))
        overrides = {int(k): v for k, v in (data.get("fields") or {}).items()}
        for idx, fields in overrides.items():
            if idx >= len(session["tables"]) or len(fields) != len(session["tables"][idx]["fields"]) \
                    or any(f not in ingest.FIELD_LABELS for f in fields):
                raise ApiError("מיפוי לא תקין")
            session["tables"][idx]["fields"] = fields
        if path == "/api/import/preview":
            return {"tables": [describe_table(i, t, cfg) for i, t in enumerate(session["tables"])]}
        if path == "/api/import/commit":
            chosen = [i for i in data.get("tables", []) if 0 <= i < len(session["tables"])]
            if not chosen:
                raise ApiError("לא נבחרה טבלה לייבוא")
            return commit_import([session["tables"][i] for i in chosen], session["source"], cfg)
        raise ApiError("נתיב לא נמצא", 404)

    # ---- routes
    def route(self, method, path):
        cfg = load_config()
        parts = path.strip("/").split("/")  # ['api', 'leads', '3', 'email']

        if parts == ["api", "state"] and method == "GET":
            with db() as con:
                leads = [dict(r) for r in con.execute("SELECT * FROM leads ORDER BY id DESC")]
                notes = [dict(r) for r in con.execute(
                    "SELECT * FROM notifications WHERE read=0 ORDER BY id DESC")]
            return {
                "leads": leads, "notifications": notes,
                "config": {
                    "statuses": STATUSES,
                    "products": {k: {"title": v["title"]} for k, v in cfg["products"].items()},
                    "followup_days": cfg["followup_days"],
                    "email_mode": "real" if cfg["smtp"].get("host") else "simulated",
                    "business_name": cfg["business_name"],
                },
            }

        if parts == ["api", "leads"] and method == "POST":
            data = clean_lead_payload(self.read_json(), cfg)
            data.setdefault("product", next(iter(cfg["products"])))
            data.setdefault("contact_date", date.today().isoformat())
            status = data.pop("status", "new")
            data.pop("followup_due_at", None)
            with db() as con:
                cols = list(data)
                cur = con.execute(
                    f"INSERT INTO leads ({','.join(cols)}, status, created_at) "
                    f"VALUES ({','.join('?' * len(cols))}, 'new', ?)",
                    [data[c] for c in cols] + [now_iso()])
                if status != "new":
                    change_status(con, cur.lastrowid, status, cfg)
                return get_lead(con, cur.lastrowid)

        if len(parts) >= 3 and parts[:2] == ["api", "leads"] and parts[2].isdigit():
            lead_id = int(parts[2])
            action = parts[3] if len(parts) > 3 else None

            if action is None and method == "PUT":
                data = clean_lead_payload(self.read_json(), cfg, partial=True)
                new_status = data.pop("status", None)
                with db() as con:
                    get_lead(con, lead_id)
                    if data:
                        sets = ", ".join(f"{k}=?" for k in data)
                        con.execute(f"UPDATE leads SET {sets} WHERE id=?", [*data.values(), lead_id])
                    if new_status:
                        change_status(con, lead_id, new_status, cfg)
                    return get_lead(con, lead_id)

            if action is None and method == "DELETE":
                with db() as con:
                    get_lead(con, lead_id)
                    con.execute("DELETE FROM leads WHERE id=?", (lead_id,))
                    con.execute("DELETE FROM message_log WHERE lead_id=?", (lead_id,))
                return {"ok": True}

            if action == "whatsapp" and method == "POST":
                with db() as con:
                    lead = get_lead(con, lead_id)
                    text, url = whatsapp_message(lead, cfg)
                    log_message(con, lead_id, "whatsapp", "", text, "opened")
                    if lead["status"] in NEW_STATUSES:
                        change_status(con, lead_id, "offer_sent", cfg)
                    return {"url": url, "lead": get_lead(con, lead_id)}

            if action == "email" and method == "POST":
                with db() as con:
                    lead = get_lead(con, lead_id)
                    if not lead["email"]:
                        raise ApiError("לליד הזה אין כתובת מייל – הוסף אותה בעריכה")
                    subject, body = offer_email(lead, cfg)
                    try:
                        mode = send_mail(cfg, lead["email"], subject, body)
                    except Exception as exc:
                        log_message(con, lead_id, "email", subject, body, "failed", str(exc))
                        con.commit()
                        raise ApiError(f"שליחת המייל נכשלה: {exc}", 502)
                    log_message(con, lead_id, "email", subject, body, mode)
                    if lead["status"] in (*NEW_STATUSES, "followup"):
                        change_status(con, lead_id, "offer_sent", cfg)
                    else:
                        start_timer(con, lead_id, cfg)  # שליחה חוזרת מאפסת את הטיימר
                    return {"mode": mode, "lead": get_lead(con, lead_id)}

            if action == "log" and method == "GET":
                with db() as con:
                    rows = con.execute("SELECT * FROM message_log WHERE lead_id=? ORDER BY id DESC",
                                       (lead_id,)).fetchall()
                return [dict(r) for r in rows]

        if parts == ["api", "notifications", "read"] and method == "POST":
            data = self.read_json()
            with db() as con:
                if data.get("id"):
                    con.execute("UPDATE notifications SET read=1 WHERE id=?", (data["id"],))
                else:
                    con.execute("UPDATE notifications SET read=1")
            return {"ok": True}

        raise ApiError("נתיב לא נמצא", 404)


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    cfg = load_config()
    init_db()
    threading.Thread(target=scheduler_loop, daemon=True).start()
    host = "127.0.0.1"  # מקומי בלבד. לפריסה באינטרנט – הוסף אימות/HTTPS לפני שינוי.
    server = ThreadingHTTPServer((host, int(os.environ.get("CRM_PORT") or cfg["port"])), Handler)
    mode = "אמיתי (SMTP)" if cfg["smtp"].get("host") else "הדגמה (מיילים לא נשלחים, רק נרשמים)"
    print(f"CRM רץ על http://localhost:{server.server_address[1]}  |  מצב מייל: {mode}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
