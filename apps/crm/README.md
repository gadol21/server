# CRM להופעות, שירה וסדנאות מוזיקליות

מערכת קלה במסך אחד: לקוח חדש ב-20 שניות, וואטסאפ/מייל בלחיצה, ייבוא חכם מאקסל/וורד/Google Sheets, ומייל מעקב אוטומטי.

## ארכיטקטורה

אפליקציית Full-stack ב-TypeScript (Node 22, Hono + React + Vite) עם מסד נתונים **MySQL 8** (Oracle MySQL HeatWave בייצור, `docker-compose.yml` בפיתוח מקומי):

```
דפדפן / PWA (TypeScript + React + RTL) ⇄ שרת Node/Hono (REST + מתזמן מעקבים) ⇄ MySQL 8 (leads, message_log, notifications, settings, products)
                                          │
                                          ├── SMTP (Gmail / כל ספק) ← מיילים ומיילי מעקב
                                          └── wa.me ← נפתח בדפדפן, ההודעה מוכנה ואתה לוחץ "שלח"
```

- **סודות ותשתית** (`MYSQL_URL`, `SMTP_*`, `TZ`) מנוהלים ב-`.env` (ובייצור דרך הסוד `CRM_ENV` ב-GitHub Actions).
- **הגדרות עסק, מוצרים, קישורי YouTube/PDF ותבניות הודעה** נשמרים ב-MySQL (עם ערכי ברירת מחדל בהרצה ראשונה) וניתנים לעריכה ישירה מהממשק תחת **⚙️ הגדרות** בלי לפרוס מחדש.
- **מצב הדגמה:** כל עוד `SMTP_HOST` ריק, מיילים לא נשלחים בפועל אלא נרשמים בהיסטוריה וההתראות פועלות כרגיל.

## הרצה מקומית (פיתוח)

דרישות: Node.js 22+ ו-Docker (עבור MySQL 8.4).

```bash
cp .env.example .env
docker compose up -d mysql     # מרים MySQL מקומי התואם ל-MYSQL_URL ב-.env.example
npm install
npm run dev:server             # שרת API על http://localhost:3000
npm run dev                    # ממשק Vite על http://localhost:5173 (עם proxy ל-/api)
```

או הרצה מלאה ב-Docker (כולל build):

```bash
docker compose up --build      # נפתח ב-http://localhost:3000
```

### בדיקות ו-Typecheck

```bash
npm run typecheck
npm run build
npm test                       # עם MYSQL_URL מוגדר מריץ גם בדיקות אינטגרציה מול MySQL
```

## פריסה לשרת (Oracle Cloud VM + Cloudflare Tunnel)

הוראות ההתקנה החד-פעמיות ופריסה אוטומטית ב-GitHub Actions נמצאות ב-[deploy/README.md](deploy/README.md).

## ייבוא לקוחות מקובץ

כפתור **📥 ייבוא לקוחות** בראש המסך: גוררים קובץ Excel (xlsx) / CSV / Word (docx), או מדביקים קישור ל-Google Sheets / Docs (משותף כ"כל מי שיש לו את הקישור").
המערכת מזהה את העמודות, מנקה טלפונים ל-`+972…`, מסווגת לקטגוריה לפי שם הארגון, ומציגה 3 שורות לדוגמה עם המיפוי לפני יצירת הכרטיסים.
לקוח שכבר קיים (לפי טלפון או אימייל) מתעדכן בלי לדרוס סטטוס והיסטוריה, ומקבל תגית "עודכן מקובץ חיצוני". פירוט: [docs/ingestion-engine.md](docs/ingestion-engine.md).

## שרת MCP (Model Context Protocol)

המערכת חושפת שרת MCP (בפרוטוקול Streamable HTTP) בשני נתיבים על אותו שרת:
- `/mcp` — ללא אימות פנימי, מוגן ע"י Cloudflare Access כמו שאר האפליקציה.
- `/oauth-mcp` — מוגן ע"י OAuth 2.1 (התחברות עם Google + רשימת מיילים מורשים + PKCE + Dynamic Client Registration), מיועד ללקוחות AI מרחוק כגון Muse, Gemini, Claude.ai ו-ChatGPT.

השרת מאפשר לסוכני AI להוסיף, לחפש, לעדכן ולמחוק לקוחות, לקרוא היסטוריית הודעות, לשלוח הצעות/להכין קישורי וואטסאפ, ולנהל סטטוסים, מוצרים, הגדרות והתראות. פירוט מלא, הגדרת OAuth והוראות הרחבה לפיצ'רים עתידיים: [docs/mcp.md](docs/mcp.md).

## הערות חשובות

- **אבטחה:** לאפליקציה אין מערכת התחברות פנימית — בייצור היא מאזינה ל-`127.0.0.1:8086` בלבד ומוגנת ע"י **Cloudflare Access** (Zero Trust) מעל ה-`cloudflared` tunnel.
- **פרטיות:** יש במערכת פרטי לקוחות (מידע אישי). המסד נשמר ב-Oracle MySQL HeatWave ברשת הפרטית של ה-VCN (ללא גישה מהאינטרנט).
- **מיילי שיווק בישראל:** סעיף 30א לחוק התקשורת מחייב הסכמה מראש בדיוור פרסומי. מומלץ לשמור שורת הסרה בתבניות.
