# AGENTS.md

## Overview

**This repository is production code.** It runs a live full-stack TypeScript CRM (Node 22, Hono, React, Vite, MySQL 8) managing real customer records, automated follow-up emails, and imports, deployed automatically via GitHub Actions. Treat every change as shipping directly to production users and live data.

## Core Engineering Principles

### 1. Production-Grade Reliability
- Validate all external inputs (HTTP payloads, query params, uploaded files, remote URLs, environment variables) at the boundary—use `zod` schemas where appropriate.
- Handle failure paths explicitly: return clear HTTP error responses via `ApiError`, clean up resources/connections, and never swallow errors silently.
- Protect customer PII and secrets (`MYSQL_URL`, `SMTP_*`); never hardcode credentials or expose sensitive internal error details to clients.
- Leave no temporary hacks, debug leftovers, or half-finished code paths.

### 2. Clean Code
- Keep functions, modules, and components small, focused, and easy to read.
- Maintain strict TypeScript hygiene: prefer precise types and discriminated unions over `any` or unsafe casts.
- Respect module boundaries: shared domain types in `src/shared/`, backend logic in `src/server/`, frontend UI in `src/client/`.
- Favor clarity and explicitness over cleverness. Keep comments focused on *why* (invariants, edge cases, external constraints), not *what*.

### 3. Code Reuse
- Inspect existing modules (`src/shared/types.ts`, `src/server/time.ts`, `src/server/ingest.ts`, `src/server/db.ts`, `src/client/api.ts`, `src/client/filters.ts`) before introducing new helpers.
- Extract shared logic and types instead of duplicating code across endpoints, UI views, or client/server layers.
- Keep a single source of truth for domain types, defaults, validation rules, and formatting helpers.

### 4. Use Reputable Libraries — Don't Reinvent the Wheel
- Prefer well-maintained, widely adopted, reputable libraries over hand-rolled implementations for non-trivial problems (parsing, compression, character encodings, validation, email, HTTP, date/time handling, sanitization, etc.).
- Reuse libraries already in `package.json` (`hono`, `zod`, `mysql2`, `nodemailer`, `fast-xml-parser`, `fflate`, `iconv-lite`) before adding new ones.
- When adding a new dependency, choose an actively maintained package with strong TypeScript support and a reasonable footprint.

### 5. Backwards-Compatible Changes
- **Database schema & data:** Production runs against a persistent MySQL database with live customer data. Schema changes in `src/server/db.ts` must be additive and idempotent (e.g., `CREATE TABLE IF NOT EXISTS`, checking `INFORMATION_SCHEMA.COLUMNS` before `ALTER TABLE`, backfilling safe defaults). Never make destructive schema changes (dropping/renaming tables or columns, tightening constraints on existing data) without a safe migration strategy.
- **Stored JSON & records:** Keep reading legacy shapes gracefully (e.g., `products_json`, `videos_json`, existing statuses, settings, and message history). Do not break or overwrite existing customer statuses, notes, or logs during updates or imports.
- **API & contracts:** Avoid breaking existing `/api/*` routes, request/response shapes, and query parameters. Prefer additive optional fields with sensible defaults.
- **Configuration & deployment:** Keep `.env` variables and defaults backwards compatible so existing production deployments (`CRM_ENV`) continue to boot cleanly without manual reconfiguration.

### 6. Good Logging & Observability
- Emit clear, structured-style logs with a consistent component prefix (e.g., `[crm]`, `[api]`, `[db]`, `[scheduler]`, `[mailer]`, `[import]`).
- Log important lifecycle events, background job runs, external integration outcomes (SMTP, remote fetches/imports), and every error or degraded-mode fallback with actionable context (operation, entity IDs, status, latency, error message/cause).
- Use appropriate log levels (`console.log` for normal operational events, `console.warn` for recoverable anomalies/fallbacks, `console.error` for failures) and avoid noisy logging inside tight loops.
- **Never log secrets or unnecessary PII:** Do not log `MYSQL_URL` credentials, SMTP passwords, tokens, or raw customer data dumps.

## Verification Before Finishing

Run the project checks locally after making changes:

```bash
npm run typecheck
npm run build
npm test
```

- Add or update unit/integration tests in `tests/` whenever changing business logic, ingestion/parsing, filtering, API behavior, or database operations.
- When MySQL is available locally (`MYSQL_URL` set), ensure database-backed tests in `tests/server.test.ts` pass as well.
