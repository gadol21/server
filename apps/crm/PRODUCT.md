# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Primary User:** Solo / small live-music & events business owner (e.g., "נורית אגמי – מוזיקה חיה לאירועים") working daily in Hebrew (RTL) from desktop and mobile phones between rehearsals and performances. Often non-technical; values calm clarity, low cognitive load, and confidence before sending real client messages.
- **Secondary Context:** Occasional bulk lead imports from Excel, CSV, Word, or Google Sheets/Docs and quick phone-call logging on the go.

## Product Purpose

Help a live-music & events performer keep every incoming inquiry moving from first contact to booked event — never missing a follow-up call, sending tailored WhatsApp/email show offers with confidence, and remembering the last conversation in seconds.

## Positioning

Unlike sprawling enterprise spreadsheet CRMs, this is an **Action-First Daily Booking Desk**: it opens directly onto today's and overdue calls with the last conversation note visible, lets you snooze or message in one or two calm taps, and separates active pipeline work from archived/irrelevant leads.

## Operating Context

- Daily morning triage on desktop (`1440×900` / `1280×800`) and one-handed mobile phone usage (`390×844`) between events.
- Dual outreach channels: WhatsApp (`wa.me` personalized messages) and Email (SMTP live mode or safe practice/demo mode with automated follow-up scheduling).
- Full Hebrew RTL interface with Israeli phone numbers (`05X-XXXXXXX`), Israeli date format (`DD/MM/YYYY`), and `₪` (ILS) quotes.

## Capabilities and Constraints

- Full-stack TypeScript CRM (React 19, Vite, Hono, MySQL 8, MCP server); all existing `/api/*` endpoints, database tables, and stored JSON shapes must remain 100% backwards-compatible.
- Supports Light and Dark modes (following OS `prefers-color-scheme` by default with an optional override in Settings).
- Domain terminology uses authentic live-music language (`מופעים וסדנאות`, `תזכורת לשיחה הבאה`, `מייל מעקב אוטומטי`) while preserving internal `product_key` / `products` API compatibility.
- Internal import fallback product (`general` / `כללי – נדרש סיווג ידני`) is a triage state, not a regular customer show option.

## Brand Commitments

- Calm, trustworthy, non-intimidating Hebrew voice: plain everyday language, zero developer/ops jargon (`SMTP`, cron triggers) exposed on primary surfaces.
- Reassurance at high-stakes moments: preview before sending WhatsApp or Email, undo on quick changes, explicit confirmation with exact affected counts before deletion.

## Product Principles

1. **Action-First Over Database-First:** Lead with today's actionable follow-ups and pre-call context rather than an unfiltered spreadsheet of all records.
2. **Low Cognitive Load:** Keep every decision point to `<= 4` clear options, separate active work from archive, and disclose secondary/admin tools progressively.
3. **Read-First, Edit-Explicit:** Open customer cards cleanly for scanning and call logging; enter edit mode deliberately with one clear save model.
4. **Fear-Free Outreach:** Never send or silently bypass CRM tracking without letting the user preview and personalize first.
5. **Thumb-Ready Mobile & Accessible Everywhere:** Enforce `>= 44×44px` touch targets, thumb-zone primary creation on mobile, full keyboard support, and WCAG AA contrast in both Light and Dark themes.

## Accessibility & Inclusion

- WCAG 2.1 AA minimum (`>= 4.5:1` text contrast, `>= 3:1` UI component/border contrast) in both Light and Dark color schemes.
- Full RTL Hebrew layout (`dir="rtl"`), logical CSS properties, keyboard-operable modals/tabs/menus, polite `aria-live` status updates, and `prefers-reduced-motion` support.
