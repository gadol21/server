import { z } from "zod";
import { createActivitySchema, updateActivitySchema } from "../../schemas.js";
import { positiveIntIdSchema, runTool } from "../helpers.js";
import type { McpRegistrar } from "../types.js";

const timelineInputSchema = z.object({
  id: positiveIntIdSchema.describe("Numeric customer ID."),
});

const addActivityInputSchema = createActivitySchema.extend({
  id: positiveIntIdSchema.describe("Numeric customer ID."),
});

const updateActivityInputSchema = z.object({
  customer_id: positiveIntIdSchema.describe("Numeric customer ID."),
  activity_id: positiveIntIdSchema.describe("Numeric activity ID to modify (must be a manual activity)."),
  kind: updateActivitySchema.shape.kind,
  content: updateActivitySchema.shape.content,
  amount_ils: updateActivitySchema.shape.amount_ils,
});

const deleteActivityInputSchema = z.object({
  customer_id: positiveIntIdSchema.describe("Numeric customer ID."),
  activity_id: positiveIntIdSchema.describe("Numeric activity ID to delete (must be a manual activity)."),
});

export const registerActivityTools: McpRegistrar = (server, service) => {
  server.registerTool(
    "get_customer_timeline",
    {
      title: "Get Customer Timeline",
      description:
        "Retrieve a customer's unified chronological timeline (manual notes, calls, meetings, quotes, status/date audit entries, and WhatsApp/email messages) plus their computed last_contact_at timestamp.",
      inputSchema: timelineInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) =>
      runTool("get_customer_timeline", async () => {
        return service.getCustomerTimeline(id);
      }),
  );

  server.registerTool(
    "add_customer_activity",
    {
      title: "Add Customer Activity",
      description:
        "Log a manual activity (note, call, meeting, or quote with optional amount_ils) on a customer's timeline, optionally updating their next_contact_date in the same step.",
      inputSchema: addActivityInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ id, kind, content, amount_ils, next_contact_date }) =>
      runTool("add_customer_activity", async () => {
        return service.addCustomerActivity(id, {
          kind,
          content,
          amount_ils,
          next_contact_date,
        });
      }),
  );

  server.registerTool(
    "update_customer_activity",
    {
      title: "Update Customer Activity",
      description:
        "Edit an existing manual activity (note, call, meeting, or quote) on a customer's timeline. Automatic system audit logs cannot be edited.",
      inputSchema: updateActivityInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ customer_id, activity_id, kind, content, amount_ils }) =>
      runTool("update_customer_activity", async () => {
        const parsed = updateActivitySchema.parse({ kind, content, amount_ils });
        const activity = await service.updateCustomerActivity(customer_id, activity_id, parsed);
        return { activity };
      }),
  );

  server.registerTool(
    "delete_customer_activity",
    {
      title: "Delete Customer Activity",
      description:
        "Permanently delete a manual activity from a customer's timeline. Automatic system audit logs cannot be deleted.",
      inputSchema: deleteActivityInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ customer_id, activity_id }) =>
      runTool("delete_customer_activity", async () => {
        await service.deleteCustomerActivity(customer_id, activity_id);
        return { ok: true, deleted_activity_id: activity_id };
      }),
  );
};
