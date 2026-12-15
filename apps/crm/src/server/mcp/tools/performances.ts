import { z } from "zod";
import {
  createPerformanceSchema,
  listPerformancesQuerySchema,
  updatePerformanceSchema,
} from "../../schemas.js";
import { positiveIntIdSchema, runTool } from "../helpers.js";
import type { McpRegistrar } from "../types.js";

const updatePerformanceInputSchema = z.object({
  id: positiveIntIdSchema.describe("Numeric performance ID to update."),
  customer_id: updatePerformanceSchema.shape.customer_id,
  event_date: updatePerformanceSchema.shape.event_date,
  event_time: updatePerformanceSchema.shape.event_time,
  duration_minutes: updatePerformanceSchema.shape.duration_minutes,
  product_key: updatePerformanceSchema.shape.product_key,
  location: updatePerformanceSchema.shape.location,
  price_ils: updatePerformanceSchema.shape.price_ils,
  status: updatePerformanceSchema.shape.status,
  notes: updatePerformanceSchema.shape.notes,
  skip_automations: updatePerformanceSchema.shape.skip_automations,
});

const deletePerformanceInputSchema = z.object({
  id: positiveIntIdSchema.describe("Numeric performance ID to permanently delete."),
});

export const registerPerformanceTools: McpRegistrar = (server, service) => {
  server.registerTool(
    "list_performances",
    {
      title: "List Performances",
      description:
        "List scheduled, completed, or canceled performances ordered chronologically, optionally filtered by date range (from/to YYYY-MM-DD), customer_id, or status.",
      inputSchema: listPerformancesQuerySchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ from, to, customer_id, status }) =>
      runTool("list_performances", async () => {
        const performances = await service.listPerformances({
          from,
          to,
          customerId: customer_id,
          status,
        });
        return { total: performances.length, performances };
      }),
  );

  server.registerTool(
    "create_performance",
    {
      title: "Create Performance",
      description:
        "Schedule a new performance linked to an existing CRM customer (date required; time, location, price_ils, product_key, duration_minutes, and notes optional). Optionally set activate_customer=true to mark the customer 'active' and cancel pending quote follow-ups.",
      inputSchema: createPerformanceSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) =>
      runTool("create_performance", async () => {
        return service.createPerformance(args);
      }),
  );

  server.registerTool(
    "update_performance",
    {
      title: "Update Performance",
      description:
        "Update one or more fields on an existing performance (date, time, location, price_ils, product_key, duration_minutes, status, notes, customer_id, or skip_automations).",
      inputSchema: updatePerformanceInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id, ...fields }) =>
      runTool("update_performance", async () => {
        const parsed = updatePerformanceSchema.parse(fields);
        const performance = await service.updatePerformance(id, parsed);
        return { performance };
      }),
  );

  server.registerTool(
    "delete_performance",
    {
      title: "Delete Performance",
      description: "Permanently delete a scheduled, completed, or canceled performance record.",
      inputSchema: deletePerformanceInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ id }) =>
      runTool("delete_performance", async () => {
        await service.deletePerformance(id);
        return { ok: true, deleted_performance_id: id };
      }),
  );
};
