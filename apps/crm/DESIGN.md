# Design System — Option 2: Crisp Calm Editorial

## Visual Direction

**Mode:** Operate (Daily CRM & Booking Desk)  
**Identity:** Crisp Calm Editorial — architectural clarity, quiet neutral surfaces, confident deep indigo accent reserved strictly for primary actions and active state, and disciplined dark-adapted semantic tones. Zero decorative clutter, zero side-tab stripes, zero harsh light pills floating in dark mode.

## Color Tokens

### Light Theme (`color-scheme: light`)
- `--bg` (Canvas): `#F6F8FB`
- `--card` (Elevated Surface): `#FFFFFF`
- `--surface-subtle` (Tabs / Chips / Footers): `#EEF2F7`
- `--surface-hover`: `#F3F6FA`
- `--ink` (Primary Text): `#111827` (`15.6:1` on `--card`)
- `--muted` (Secondary Text): `#4B5563` (`7.5:1` on `--card`)
- `--line` (Control & Input Borders): `#8C99AD` (`>= 3.0:1` WCAG 1.4.11 on `--card`)
- `--line-soft` (Quiet Structural Dividers): `#E2E8F0`
- `--accent` (Brand Primary): `#2643A8` (`8.9:1` with `#FFFFFF`)
- `--accent-hover`: `#1E358A`
- `--accent-soft`: `#EEF2FF` / `--accent-ink`: `#1E358A`
- `--wa`: `#166534` (`7.1:1` with `#FFFFFF`) / `--wa-hover`: `#14532D`
- `--mail`: `#1D4ED8` / `--mail-soft`: `#EFF6FF` / `--mail-ink`: `#1E40AF` / `--mail-border`: `#BFDBFE`
- `--danger`: `#B91C1C` / `--danger-soft`: `#FEF2F2` / `--danger-border`: `#FECACA`
- `--warn`: `#92400E` / `--warn-soft`: `#FEF3C7` / `--warn-border`: `#FDE68A`
- `--ok`: `#166534` / `--ok-soft`: `#DCFCE7` / `--ok-border`: `#BBF7D0`

### Dark Theme (`color-scheme: dark`)
- `--bg` (Canvas): `#0F131A`
- `--card` (Elevated Surface): `#171C26`
- `--surface-subtle` (Tabs / Chips / Footers): `#202735`
- `--surface-hover`: `#1D2432`
- `--ink` (Primary Text): `#F1F5F9` (`15.58:1` on `--card`)
- `--muted` (Secondary Text): `#A8B3C5` (`8.06:1` on `--card`)
- `--line` (Control & Input Borders): `#5D6B85` (`>= 3.0:1` WCAG 1.4.11 on `--card`)
- `--line-soft` (Quiet Structural Dividers): `#2A3242`
- `--accent` (Brand Primary): `#3B5BDB` (`5.67:1` with `#FFFFFF`)
- `--accent-hover`: `#4C6EF5`
- `--accent-soft`: `#1C2747` / `--accent-ink`: `#BFD0FF`
- `--wa`: `#15803D` (`5.02:1` with `#FFFFFF`) / `--wa-hover`: `#16A34A`
- `--mail`: `#60A5FA` / `--mail-soft`: `#1A2942` / `--mail-ink`: `#BFDBFE` / `--mail-border`: `#2D4670`
- `--danger`: `#FCA5A5` / `--danger-soft`: `#3A1B1E` / `--danger-border`: `#6B2B31`
- `--warn`: `#FDE68A` / `--warn-soft`: `#352814` / `--warn-border`: `#664C22`
- `--ok`: `#86EFAC` / `--ok-soft`: `#152E22` / `--ok-border`: `#24573D`

## Typography

- **Primary Family:** Self-hosted `"Heebo Variable"` (`@fontsource-variable/heebo`, full Hebrew + Latin WOFF2 subsets) with clean system Hebrew fallback (`"Assistant", "Segoe UI", Arial, sans-serif`).
- **Scale:** Fixed rem/px product UI scale (`12px` minimum for pills/meta, `13.5–14px` body & controls, `16px` mobile inputs to prevent iOS zoom, `18px` modal/drawer headings, `22–24px` workspace greeting heading).
- **Numerals:** `font-variant-numeric: tabular-nums` on all phone numbers, dates, counts, and `₪` currency amounts.

## Layout & Interaction Architecture

1. **Slim Single-Row Header (`Header.tsx`, `InboxSheet.tsx`):** Single-line business logo + truncated business name on narrow mobile, desktop section nav (`לקוחות ותלמידים` | `הופעות ושיעורים`), one unified **Inbox bell (`#headerInboxBtn`)** opening `InboxSheet` (consolidating pending Sumit receipts, Google Calendar imports, system notifications, and always-accessible manual receipt shortcuts), primary `+ לקוח / תלמיד חדש` button, and the full `"ניהול והגדרות"` menu (preserving `קבלות והתאמות`, `שיעורים מיומן Google`, Import, Settings, Notifications, Install PWA, and Help).
2. **Action-First Today Focus Queue & Quiet Directory (`App.tsx`, `FilterToolbar.tsx`, `CustomerTable.tsx`):**
   - Segmented workspace switcher with 4 views: **`להיום`**, **`כל הלקוחות`**, **`יתרות`**, and **`ארכיון`**.
   - On **`להיום`**: Quiet summary action chips (`לטיפול` → `InboxSheet`, `תזכורות למחר` → expandable embedded `PaymentRemindersStrip`) replace stacked banners. Each card states **one clear reason** (`תשלום פתוח`, `שיחה באיחור`, or `שיחה מתוכננת להיום`), shows the real pinned note (omitted when empty), and offers **2 tailored actions** (`סמן כשולם` + `תזכורת` + `⋯` for unpaid events; `וואטסאפ` + `דחה ▾` for calls).
   - On **`כל הלקוחות` / `ארכיון`**: Quiet Directory layout with search + one consolidated **`סינון ומיון`** popover and clean tap-to-open rows (static status pills, no inline `<select>` clutter). On **`יתרות`**, a direct **`קבלות / קבלה ידנית`** button sits beside the month navigator.
3. **Slim Read-First Customer 360° Drawer (`CustomerDrawer.tsx`, `CustomerActivityTimeline.tsx`):**
   - Compact 1-row sticky header (`Name + Status + 1/N nav + Close`). Contact buttons (`התקשר`, `וואטסאפ`, `מייל`) and the 1-line **`הצעד הבא`** strip (with a single `דחה ▾` menu) scroll with content so mobile retains maximum reading height.
   - Timeline filters are consolidated into 3 segmented options (`הכל`, `שיחות והערות`, `הודעות והופעות`).
4. **Quiet-by-Exception Calendar (`PerformancesView.tsx`):** Synced Google Calendar events stay quiet; only pending-sync events display a `ממתין ליומן` indicator.
5. **Fear-Free Outreach & Calm Settings (`WhatsappPreviewDialog.tsx`, `EmailPreviewDialog.tsx`, `CustomerEditDialog.tsx`, `SettingsView.tsx`):**
   - WhatsApp and Email always preview before sending; Quick Capture and full-page Settings remain unchanged.
