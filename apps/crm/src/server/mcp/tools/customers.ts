import { z } from "zod";
import { NO_PRODUCT_FILTER } from "../../../shared/filters.js";
import { createCustomerSchema, trimmedString, updateCustomerSchema } from "../../schemas.js";
import { positiveIntIdSchema, runTool } from "../helpers.js";
import type { McpRegistrar } from "../types.js";

const listCustomersInputSchema = z.object({
  query: trimmedString
    .optional()
    .describe(
      "Free-text search across customer name, role, organization, ID number, city, address, email, phone, notes, and tags.",
    ),
  phone: trimmedString
    .optional()
    .describe("Filter by phone number (matches digits regardless of formatting, e.g. 0501234567)."),
  email: trimmedString.optional().describe("Filter by email substring (case-insensitive)."),
  status: trimmedString
    .optional()
    .describe("Filter by exact status key (e.g. 'new', 'hot', 'active'). Call get_crm_config for valid keys."),
  product: trimmedString
    .optional()
    .describe(
      `Filter by assigned product key (e.g. 'sing_along', 'band'), or '${NO_PRODUCT_FILTER}' to list customers with no associated products. Call get_crm_config for valid keys.`,
    ),
  next_contact: z
    .enum(["overdue_today", "today", "week", "scheduled", "none"])
    .optional()
    .describe("Filter by next contact date bucket."),
  sort_by: z
    .enum(["full_name", "next_contact_date", "status", "created_at"])
    .default("created_at")
    .describe("Field to sort results by."),
  sort_dir: z.enum(["asc", "desc"]).default("desc").describe("Sort direction."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(500)
    .default(100)
    .describe("Maximum number of customers to return (1-500, default 100)."),
  offset: z
    .number()
    .int()
    .min(0)
    .default(0)
    .describe("Number of matching customers to skip for pagination (default 0)."),
});

const getCustomerInputSchema = z.object({
  id: positiveIntIdSchema.describe("Numeric customer ID."),
  include_messages: z
    .boolean()
    .default(false)
    .describe("If true, also include the customer's communication history."),
});

const updateCustomerInputSchema = updateCustomerSchema.extend({
  id: positiveIntIdSchema.describe("Numeric customer ID to modify."),
});

const customerIdInputSchema = z.object({
  id: positiveIntIdSchema.describe("Numeric customer ID."),
});

export const registerCustomerTools: McpRegistrar = (server, service) => {
  server.registerTool(
    "list_customers",
    {
      title: "List Customers",
      description:
        "List and search CRM customers with optional filters (query, phone, email, status, product, next_contact), sorting, and pagination.",
      inputSchema: listCustomersInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      runTool("list_customers", async () => {
        const result = await service.listCustomers({
          query: args.query,
          phone: args.phone,
          email: args.email,
          status: args.status,
          product: args.product,
          next_contact: args.next_contact,
          sort_by: args.sort_by,
          sort_dir: args.sort_dir,
          limit: args.limit,
          offset: args.offset,
        });
        return result;
      }),
  );

  server.registerTool(
    "get_customer",
    {
      title: "Get Customer",
      description:
        "Fetch full details for a single CRM customer by numeric ID, optionally including their message history.",
      inputSchema: getCustomerInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id, include_messages }) =>
      runTool("get_customer", async () => {
        const customer = await service.getCustomer(id);
        if (!include_messages) {
          return { customer };
        }
        const messages = await service.getCustomerMessages(id);
        return { customer, messages };
      }),
  );

  server.registerTool(
    "create_customer",
    {
      title: "Create Customer",
      description:
        "Add a new customer to the CRM. Requires full_name; all other fields are optional. Call get_crm_config first if you need valid status or product keys.",
      inputSchema: createCustomerSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) =>
      runTool("create_customer", async () => {
        const customer = await service.createCustomer(args);
        return { customer };
      }),
  );

  server.registerTool(
    "update_customer",
    {
      title: "Update Customer",
      description:
        "Modify an existing CRM customer by numeric ID. Only provided fields are updated; omitted fields stay unchanged. Pass null or empty string for next_contact_date or followup_due_at to clear them.",
      inputSchema: updateCustomerInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id, ...changes }) =>
      runTool("update_customer", async () => {
        const customer = await service.updateCustomer(id, changes);
        return { customer };
      }),
  );

  server.registerTool(
    "delete_customer",
    {
      title: "Delete Customer",
      description: "Permanently delete a CRM customer and their message log by numeric ID.",
      inputSchema: customerIdInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ id }) =>
      runTool("delete_customer", async () => {
        await service.deleteCustomer(id);
        return { ok: true, deleted_id: id };
      }),
  );

  server.registerTool(
    "get_customer_messages",
    {
      title: "Get Customer Messages",
      description: "Retrieve the logged communication history (WhatsApp, offer emails, follow-ups) for a customer.",
      inputSchema: customerIdInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) =>
      runTool("get_customer_messages", async () => {
        const messages = await service.getCustomerMessages(id, true);
        return { customer_id: id, messages };
      }),
  );

  server.registerTool(
    "prepare_whatsapp_message",
    {
      title: "Prepare WhatsApp Message",
      description:
        "Render the configured WhatsApp message and generate a wa.me URL for a customer without recording it as sent. Requires the customer to have a phone number.",
      inputSchema: customerIdInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) =>
      runTool("prepare_whatsapp_message", async () => {
        const { url, text, customer } = await service.prepareWhatsappMessage(id);
        return { url, text, customer };
      }),
  );

  server.registerTool(
    "send_customer_email",
    {
      title: "Send Offer Email",
      description:
        "Send the configured offer email to a customer (real SMTP or simulated mode), record it in their history, and start the automated follow-up timer. Requires the customer to have an email address.",
      inputSchema: customerIdInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ id }) =>
      runTool("send_customer_email", async () => {
        const { mode, subject, customer } = await service.sendOfferEmail(id);
        return { mode, subject, customer };
      }),
  );
};
