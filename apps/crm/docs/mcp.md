# CRM MCP Server

The CRM exposes a remote **Model Context Protocol (MCP)** server over **Streamable HTTP** on two endpoints backed by the same `CrmService` and tools:

- **`/mcp` (Cloudflare Access):** No internal authentication — protected at the edge by **Cloudflare Access** just like the web UI and `/api/*`. For non-browser MCP clients connecting through Cloudflare Access, create a Cloudflare Access **Service Token** and pass `CF-Access-Client-Id` / `CF-Access-Client-Secret` headers in your MCP client config.
- **`/oauth-mcp` (OAuth 2.1 + Google Sign-In):** Built-in OAuth 2.1 authorization server (Dynamic Client Registration, PKCE `S256`, Google sign-in restricted to an email allowlist, explicit Allow/Deny consent page, and HMAC-signed access/refresh tokens) for remote MCP clients that connect via OAuth (Meta Muse, Gemini, Claude.ai, ChatGPT, etc.).
- **Transport:** Streamable HTTP (stateless per-request via `@modelcontextprotocol/server`, supporting both MCP `2026-07-28` and `2025-11-25` clients).

## Enabling `/oauth-mcp` (OAuth 2.1)

When all five OAuth environment variables are unset, `/oauth-mcp` is disabled (`503`) and the app boots normally. To enable it:

1. **Create a Google OAuth Web Client** in [Google Cloud Console → APIs & Services → Credentials](https://console.cloud.google.com/apis/credentials):
   - Consent screen: **External** (Testing mode is fine; add your allowed Gmail addresses as test users).
   - Authorized redirect URI: `https://<your-crm-domain>/oauth/google/callback`.
2. **Add the variables to `CRM_ENV`** (or `.env` locally):
   - `PUBLIC_URL=https://<your-crm-domain>` (no trailing slash, no `/oauth-mcp`; shared with Google Calendar push notifications; legacy `OAUTH_PUBLIC_URL` still works as a fallback)
   - `OAUTH_ALLOWED_EMAILS=you@gmail.com,partner@gmail.com`
   - `GOOGLE_CLIENT_ID=...`
   - `GOOGLE_CLIENT_SECRET=...`
   - `OAUTH_TOKEN_SECRET=<32+ random chars, e.g. from openssl rand -hex 32>` (rotating revokes all clients and tokens)
3. **Bypass Cloudflare Access only for the OAuth paths** (so OAuth clients can discover metadata, sign in, and call `/oauth-mcp` while `/`, `/api/*`, and `/mcp` remain gated by Cloudflare Access):
   - In Cloudflare Zero Trust → Access → Applications, add Bypass (Everyone) rules — or **Public path overrides** on your CRM Access app — for these **exact paths** (preferred over wildcards):
     - `/oauth-mcp`
     - `/oauth/register`
     - `/oauth/authorize`
     - `/oauth/google/callback`
     - `/oauth/approve`
     - `/oauth/token`
     - `/.well-known/oauth-protected-resource`
     - `/.well-known/oauth-protected-resource/oauth-mcp`
     - `/.well-known/oauth-authorization-server`
     - `/.well-known/openid-configuration`
   - *(As defense in depth, the CRM server also returns `404` JSON for any other path, method, casing, or encoded segment under `/oauth-mcp`, `/oauth`, or `/.well-known` so nothing under those prefixes can ever fall through to the SPA `index.html`.)*
4. **Connect your MCP client** (Muse, Gemini, Claude.ai, ChatGPT) to `https://<your-crm-domain>/oauth-mcp` using Streamable HTTP + OAuth.

Discovery & OAuth endpoints exposed when enabled:
- `GET /.well-known/oauth-protected-resource` and `GET /.well-known/oauth-protected-resource/oauth-mcp`
- `GET /.well-known/oauth-authorization-server` and `GET /.well-known/openid-configuration`
- `POST /oauth/register` (RFC 7591 Dynamic Client Registration)
- `GET /oauth/authorize`, `GET /oauth/google/callback`, `POST /oauth/approve`
- `POST /oauth/token` (`authorization_code` with PKCE `S256` and `refresh_token`)

## Exposed Tools

### Customers
| Tool | Description |
|---|---|
| `list_customers` | List and search customers with filters (`query`, `phone`, `email`, `status`, `product` — or `"__none__"` for customers with no associated products, `next_contact`), sorting (`sort_by`, `sort_dir`), and pagination (`limit`, `offset`). |
| `get_customer` | Get a single customer by numeric `id` (optional `include_messages: true`). |
| `create_customer` | Create a new customer (`full_name` required; all other fields optional). |
| `update_customer` | Partially modify an existing customer by `id`. Pass `null` or `""` for `next_contact_date` / `followup_due_at` to clear them. |
| `delete_customer` | Permanently delete a customer and their message log by `id`. |
| `get_customer_messages` | List communication history (WhatsApp, offer emails, follow-ups) for a customer. |
| `prepare_whatsapp_message` | Render the WhatsApp template + `wa.me` link for a customer (read-only; does not log as sent). |
| `send_customer_email` | Send the configured offer email (real SMTP or simulated), log it, and start the follow-up timer. |

### Customer Timeline & Activities
| Tool | Description |
|---|---|
| `get_customer_timeline` | Retrieve unified chronological timeline (manual notes/calls/meetings/quotes, automatic status/date audit entries, and messages) plus `last_contact_at`. |
| `add_customer_activity` | Log a manual activity (`note`, `call`, `meeting`, or `quote` with optional `amount_ils`) and optionally update `next_contact_date` atomically. |
| `update_customer_activity` | Edit a manual activity on a customer's timeline (system audit entries are read-only). |
| `delete_customer_activity` | Delete a manual activity from a customer's timeline (system audit entries are read-only). |

### Configuration (Statuses, Products, Settings)
| Tool | Description |
|---|---|
| `get_crm_config` | Return current valid status keys/labels, products, business settings, and email mode (`real` / `simulated`). |
| `create_status` / `update_status` / `delete_status` | Manage customer statuses. |
| `create_product` / `upsert_product` / `delete_product` | Quick-add, upsert, or delete products/services. |
| `update_settings` | Update business name, sender name, follow-up days, and message templates. |

### Notifications & Follow-Ups
| Tool | Description |
|---|---|
| `list_notifications` | List unread notifications. |
| `mark_notifications_read` | Mark one notification (by `id`) or all notifications as read. |
| `run_followups` | Trigger the follow-up scheduler sweep immediately. |

### Sumit Documents (Payment Requests & Receipts)
| Tool | Description |
|---|---|
| `list_sumit_products` | List cached Sumit income item names from `budget-tracking` (0 API calls unless `refresh: true`). |
| `list_sumit_customers` | List cached Sumit customers from `budget-tracking` (0 API calls unless `refresh: true`, up to 1,000 customers per call) to avoid duplicate Sumit customer cards. |
| `link_sumit_customer` | Persist the link between a CRM customer and an existing Sumit customer ID (or `null` to unlink) so future documents always use `SearchMode: 1` (exact ID). |
| `preview_sumit_document` | Read-only preview (0 API calls) of a Sumit payment request (`Type=13`) or VAT-exempt invoice/receipt (`Type=1`) for explicit `performance_ids` or a `month`/`from`/`to` filter. Document issue date is always today; receipts accept `payment_date` (which drives the Income Sheet first column and year tab). Returns `preview_token`, `sumit_link` (existing link or suggested Sumit matches), itemized lines, total, warnings, and delivery preview. |
| `issue_sumit_document` | Issue the Sumit document via `budget-tracking` (requires `preview_token` from `preview_sumit_document` + user confirmation), guards against duplicate Sumit customers (`sumit_customer_id` or `create_new_sumit_customer: true`), optionally sends via Sumit email (`send_email`), returns a ready-to-tap WhatsApp `wa.me` link (`prepare_whatsapp`), marks events & updates the Income Google Sheet (1 row per payment, placed in the year tab matching `payment_date`). |

## Exposed Resources

- `crm://config` (`application/json`) — Current statuses, products, business settings, and email delivery mode.
- `crm://customers` (`application/json`) — Current customer list.

## Extending MCP for Future CRM Features

Both the REST API (`src/server/app.ts`) and the MCP server (`src/server/mcp/`) share the same domain layer (`CrmService` in `src/server/service.ts`) and Zod validation schemas (`src/server/schemas.ts`).

When adding a new CRM feature:

1. Add any shared Zod schemas in `src/server/schemas.ts`.
2. Implement the business logic once in `CrmService` (`src/server/service.ts`) and wire it to any REST routes in `src/server/app.ts`.
3. Register the corresponding MCP tool(s) or resource(s):
   - Either add tools to an existing module in `src/server/mcp/tools/`, or
   - Create a new `McpRegistrar` module (e.g. `src/server/mcp/tools/events.ts`) using `runTool(...)` from `src/server/mcp/helpers.ts`, and append it to `MCP_REGISTRARS` in `src/server/mcp/index.ts`.
4. Add unit tests in `tests/mcp.test.ts` (and MySQL integration tests in `tests/server.test.ts` if database queries are involved).
