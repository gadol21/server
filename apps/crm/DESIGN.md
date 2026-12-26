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

1. **Header (`Header.tsx`):** Clean single bar with business logo + full business name, clickable practice/demo-mode pill (opens plain-Hebrew guidance modal when in simulated mode), primary `+ לקוח חדש` button, and a single `"ניהול והגדרות"` dropdown/menu housing Import, Settings, and Quick Help (no `"בדוק מעקבים"` in the primary header). On mobile (`<= 840px`), only business name + labeled `"תפריט"` button remain in the header; primary `+ לקוח חדש` moves to the bottom thumb zone.
2. **Action-First Workspace (`App.tsx`, `FilterToolbar.tsx`, `CustomerTable.tsx`):**
   - Segmented workspace switcher with 3 views: **`להיום`** (overdue + due today, default when due > 0), **`כל הלקוחות`** (active pipeline excluding `irrelevant`), and **`ארכיון`** (`irrelevant` leads muted out of daily view).
   - Scannable 2-line agenda/pipeline rows showing Name + Role/Org/City + Status Pill, **pinned last-note preview**, show tags + scheduled auto-email badge, due-date badge + **1-click quick snooze (`+3 ימים`, `+שבוע`) with Toast Undo (`בטל`)**, and aligned WhatsApp / Email / Open Card actions.
3. **Read-First Customer 360° Drawer (`CustomerDrawer.tsx`):**
   - Unified **`הצעד הבא`** ribbon displaying both manual call reminder (with quick snooze) and automated follow-up email schedule (with 1-click cancel/reschedule).
   - Profile pane defaults to clean **Read-First** summary (unclipped phone & email with 1-click copy, show tags, pinned note, inline status selector) with an explicit **`ערוך פרטים`** mode for full editing (single clear Save/Cancel bar).
   - Timeline pane with `sessionStorage` draft autosave, `Ctrl+Enter`, and Prev/Next (`1 / N`) list stepping.
4. **Fear-Free Outreach (`WhatsappPreviewDialog.tsx`, `EmailPreviewDialog.tsx`):**
   - Both WhatsApp and Email open a calm Preview & Personalize dialog before launching/sending. WhatsApp lets the user choose which show to pitch when multiple shows are attached and edit the Hebrew message cleanly in `dir="rtl"`.
5. **Fast Capture & Full-Page Calm Settings (`CustomerEditDialog.tsx`, `SettingsView.tsx`):**
   - New customer dialog prioritizes a 4-field Quick Capture (`שם מלא`, `טלפון`, `מופעים`, `הערה / תזכורת`) with optional expandable details (`פרטים נוספים`) and non-blocking duplicate phone/email detection.
   - Settings opens as a dedicated full-page workspace (`?section=settings`) with a 5-section RTL sidebar (`כללי ותצוגה`, `תבניות הודעות`, `מייל ואוטומציה`, `מופעים ושיעורים`, `סטטוסים`), a single-template **Template Studio** with unified `+ הוסף שדה` insertion chips and side-by-side live WhatsApp/Email preview, a Master-Detail **מופעים ושיעורים** editor split into 3 clean sub-tabs (`פרטים ותשלום`, `מדיה ותקציר`, `מייל הצעה`), a 3-state theme preference (`מערכת` / `בהיר` / `כהה`), and guarded unsaved-changes navigation.
