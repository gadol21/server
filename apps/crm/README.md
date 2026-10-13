# CRM להופעות, שירה וסדנאות מוזיקליות

מערכת קלה במסך אחד: ליד חדש ב-20 שניות, וואטסאפ/מייל בלחיצה, ומייל מעקב אוטומטי אחרי 4 ימים.

## הרצה

```
python server.py        (או לחיצה כפולה על run.bat)
```

נפתח ב-http://localhost:8080. אין התקנות: Python 3.9+ בלבד. בהרצה ראשונה נוצר `config.json` מתוך `config.example.json`.

**מצב הדגמה:** כל עוד לא הוגדר `smtp.host`, מיילים לא נשלחים בפועל. הם נרשמים בהיסטוריה וההתראות פועלות כרגיל, כך שאפשר לבדוק הכול בבטחה.

## ייבוא לקוחות מקובץ

כפתור **📥 ייבוא לקוחות** בראש המסך: גוררים קובץ Excel (xlsx) / CSV / Word (docx), או מדביקים קישור ל-Google Sheets / Docs (משותף כ"כל מי שיש לו את הקישור").
המערכת מזהה את העמודות, מנקה טלפונים ל-`+972…`, מסווגת לקטגוריה לפי שם הארגון, ומציגה 3 שורות לדוגמה עם המיפוי (אפשר לתקן בתפריטים) לפני שנוצרים הכרטיסים.
לקוח שכבר קיים (אותו טלפון או אימייל) מתעדכן בלי לדרוס סטטוס והיסטוריה, ומקבל תגית "עודכן מקובץ חיצוני". פירוט: [docs/ingestion-engine.md](docs/ingestion-engine.md).

בדיקות אוטומטיות למודול: `python tests/test_ingest.py`

### מה צריך להגדיר ב-`config.json`

| שדה | מה לעשות |
|---|---|
| `business_name`, `sender_name` | שם העסק ושמך – נכנסים להודעות |
| `products.*.videos / pdf` | להחליף את לינקי `example.com` בלינקים האמיתיים (YouTube / Drive) |
| `products.*.summary / email_body` | לערוך את הנוסח של כל מוצר |
| `whatsapp_template`, `followup_body` | נוסח הוואטסאפ ומייל המעקב |
| `followup_days` | ברירת מחדל 4 |
| `smtp` | לשליחה אמיתית. ב-Gmail: `smtp.gmail.com`, פורט 587, `starttls`, ו-**סיסמת אפליקציה** (App Password, לא הסיסמה הרגילה) |

משתנים בתבניות: `{first_name} {full_name} {product_title} {summary} {links} {business_name} {sender_name}`

## 1. ארכיטקטורה

מה שנבנה כאן: **אפליקציית Web ייעודית, שרת אחד וקובץ DB אחד.**

```
דפדפן (HTML/JS, RTL)  ⇄  server.py (REST + מתזמן רקע)  ⇄  SQLite (data/crm.db)
                                   │
                                   ├── SMTP (Gmail / כל ספק) ← מיילים ומיילי מעקב
                                   └── wa.me ← נפתח בדפדפן, ההודעה מוכנה ואתה לוחץ "שלח"
```

השוואה לחלופות:

| | אפליקציה ייעודית (נבנתה) | Airtable + Make | Notion + Make |
|---|---|---|---|
| עלות | ~0 (מחשב או שרת קטן ב-5$) | חינם עד 1,000 רשומות; Make חינם עד 1,000 פעולות בחודש | דומה |
| קנבן + כפתורי פעולה | מלא, בעברית | Interface Designer (בתשלום) | חלקי |
| מעקב 4 ימים | מובנה, בלי תלות בצד שלישי | תרחיש Make | תרחיש Make |
| גמישות | מלאה | בינונית | נמוכה |
| תחזוקה | עליך | כמעט אפס | כמעט אפס |

**המלצה:** להתחיל עם האפליקציה הזו על המחשב שלך. כשתרצה גישה מהטלפון מכל מקום, להעלות ל-VPS קטן או ל-Render/Railway עם HTTPS ואימות (חובה, ראה הערות בסוף). אם אתה מעדיף בלי קוד בכלל, ראה סעיף "גרסת Airtable + Make" למטה.

## 2. מבנה הנתונים

**leads**

| שדה | סוג | הערה |
|---|---|---|
| full_name, phone | טקסט | **שדות החובה היחידים** |
| email | טקסט | נדרש לשליחת מייל |
| organization | טקסט חופשי | מתנ"ס, ועד עובדים, לקוח פרטי… (יש הצעות בהשלמה) |
| status | new / offer_sent / followup / closed / irrelevant | פנייה ראשונית / נשלחה הצעה / מעקב / סגור / לא רלוונטי |
| product | מפתח מוצר | 5 הקטגוריות ב-config |
| contact_date, event_date | תאריך | contact_date מתמלא אוטומטית |
| notes | טקסט | |
| followup_due_at | זמן | מתי יישלח מעקב. מתמלא כשהסטטוס הופך ל"נשלחה הצעה" |
| followup_sent_at | זמן | מתמלא אחרי שהמעקב נשלח, ומונע שליחה כפולה |

**message_log**: lead_id, channel (whatsapp/email/followup), subject, body, mode (sent/simulated/failed/opened), error, sent_at.
**notifications**: lead_id, kind (followup_sent/followup_manual/error), text, read.

## 3. תרשים האוטומציה

```mermaid
flowchart TD
    A[לחיצה על ✉️ מייל או גרירה ל'נשלחה הצעה'] --> B[change_status: status = offer_sent]
    B --> C[followup_due_at = עכשיו + 4 ימים<br/>followup_sent_at = ריק]
    C --> D{מתזמן רקע<br/>כל 60 שניות}
    D --> E{status עדיין offer_sent<br/>והגיע הזמן?}
    E -- לא: סגור / לא רלוונטי / נעשה ידנית --> F[הטיימר מתבטל<br/>followup_due_at = ריק]
    E -- כן --> G{יש מייל ללקוח?}
    G -- כן --> H[שליחת מייל מעקב]
    G -- לא --> I[התראה: 'לחזור בוואטסאפ/טלפון']
    H -- הצלחה --> J[status = followup<br/>followup_sent_at = עכשיו<br/>התראה 🔔 במסך הראשי]
    H -- כישלון --> K[התראת שגיאה<br/>ניסיון חוזר בעוד שעה]
    I --> J
```

כללים: מעקב נשלח **פעם אחת** בלבד. שליחה חוזרת של מייל הצעה מאפסת את הטיימר. שינוי סטטוס ל"סגור" או "לא רלוונטי" (או כל סטטוס אחר) מבטל אותו. הלוגיקה כולה ב-[server.py](server.py) בפונקציות `change_status` ו-`run_followups`.

## 4. קוד ונוסחאות עיקריים

**קישור וואטסאפ** (`server.py`, `normalize_phone` + `whatsapp_message`): הטלפון מומר ל-`0501234567` → `972501234567`, וההודעה עוברת URL-encoding:

```python
url = f"https://wa.me/{normalize_phone(phone)}?text={quote(text)}"
```

**מעקב אחרי 4 ימים** (`server.py`):

```python
due = datetime.now() + timedelta(days=cfg["followup_days"])
# מתזמן: status='offer_sent' AND followup_sent_at IS NULL AND followup_due_at <= עכשיו
```

### גרסת Airtable + Make (ללא קוד)

**Airtable, טבלת Leads:** שדות כמו בסעיף 2 (`Single select` לסטטוס ולמוצר). בנוסף:

- `Phone_Intl` (נוסחה):
  ```
  "972" & MID(SUBSTITUTE(SUBSTITUTE({Phone}, "-", ""), " ", ""), 2, 20)
  ```
- `WhatsApp_Link` (נוסחה, לפרסם כשדה URL עם כפתור בתצוגת Interface):
  ```
  "https://wa.me/" & {Phone_Intl} & "?text=" & ENCODE_URL_COMPONENT(
    "היי " & LEFT({Name}, FIND(" ", {Name} & " ") - 1) & "! תודה על הפנייה. הנה פרטים על " & {Product} & ": " & {Product Link}
  )
  ```
- `Followup_Due` (נוסחה): `IF({Status}="נשלחה הצעה", DATEADD({Offer_Sent_At}, 4, "days"))`
- שדה `Offer_Sent_At` (Date with time) ימולא על ידי אוטומציה של Airtable: "When record matches: Status = נשלחה הצעה" ← "Update record: Offer_Sent_At = NOW()".

**Make, תרחיש אחד לשליחת מייל מעקב** (מופעל כל שעה):

1. **Airtable → Search Records**, נוסחת סינון:
   ```
   AND({Status}="נשלחה הצעה", {Followup_Sent}=BLANK(), IS_BEFORE({Followup_Due}, NOW()))
   ```
2. **Iterator** על התוצאות.
3. **Gmail → Send an Email** (תבנית: "היי {{first name}}, רציתי לבדוק אם יצא לך להציץ בחומרים…").
4. **Airtable → Update Record**: `Status = מעקב`, `Followup_Sent = NOW()`.
5. **Slack / Telegram / מייל לעצמך**: התראה "נשלח מעקב ל{{Name}}".

תרחיש שני (אופציונלי): **Webhook** מכפתור "שלח מייל הצעה" ב-Airtable ← בחירת תבנית לפי `Product` (Router) ← Gmail ← עדכון סטטוס.

## הערות חשובות

- **וואטסאפ:** `wa.me` פותח שיחה עם הודעה מוכנה, ואתה לוחץ "שלח". זו הדרך הפשוטה והחינמית. שליחה אוטומטית לגמרי דורשת WhatsApp Business API / Green API / Twilio. החיבור יהיה פונקציה אחת שתחליף את `whatsapp_message`.
- **אבטחה:** השרת מאזין ל-`127.0.0.1` בלבד ואין בו אימות. לפני חשיפה לאינטרנט הוסף HTTPS ואימות (למשל Caddy/Cloudflare Access מלפנים). הקובץ `config.json` מכיל סיסמת SMTP והוא ב-`.gitignore`.
- **פרטיות:** יש במערכת פרטי לקוחות (מידע אישי). אם תפעיל אותה אונליין, גבה את `data/crm.db` ושמור אותו בצורה מוגנת.
- **מיילי שיווק בישראל:** סעיף 30א לחוק התקשורת מחייב הסכמה מראש בדיוור פרסומי. מייל מעקב לפונה שביקש הצעה הוא בדרך כלל עניין אחר, אבל מומלץ לשמור שורת "להסרה השב 'הסר'" בתבניות.
