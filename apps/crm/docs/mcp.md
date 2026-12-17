# CRM MCP Server

The CRM exposes a remote **Model Context Protocol (MCP)** server over **Streamable HTTP** at:

- **Endpoint:** `/mcp` (same host/port as the CRM web app and REST API, e.g. `https://<your-crm-domain>/mcp` or `http://localhost:3000/mcp`)
- **Transport:** Streamable HTTP (stateless per-request via `@modelcontextprotocol/server`, supporting both MCP `2026-07-28` and `2025-11-25` clients)
- **Authentication:** None inside the app — protected at the edge by **Cloudflare Access** just like the web UI and `/api/*`. For non-browser MCP clients connecting through Cloudflare Access, create a Cloudflare Access **Service Token** and pass `CF-Access-Client-Id` / `CF-Access-Client-Secret` headers in your MCP client config.

## Exposed Tools

### Customers
| Tool | Description |
|---|---|
| `list_customers` | List and search customers with filters (`query`, `phone`, `email`, `status`, `product`, `next_contact`), sorting (`sort_by`, `sort_dir`), and pagination (`limit`, `offset`). |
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
