import { z } from "zod";
import {
  createPerformanceSchema,
  listPerformancesQuerySchema,
  updatePerformanceSchema,
} from "../../schemas.js";
import { positiveIntIdSchema, runTool } from "../helpers.js";
import type { McpRegistrar } from "../types.js";

const updatePerformanceInputSchema = z.object({
  id: positiveIntIdSchema.describe("Numeric performance or vocal lesson ID to update."),
  customer_id: updatePerformanceSchema.shape.customer_id,
  event_date: updatePerformanceSchema.shape.event_date,
  event_time: updatePerformanceSchema.shape.event_time,
  duration_minutes: updatePerformanceSchema.shape.duration_minutes,
  product_key: updatePerformanceSchema.shape.product_key,
  event_kind: updatePerformanceSchema.shape.event_kind,
  location: updatePerformanceSchema.shape.location,
  price_ils: updatePerformanceSchema.shape.price_ils,
  status: updatePerformanceSchema.shape.status,
  notes: updatePerformanceSchema.shape.notes,
  skip_automations: updatePerformanceSchema.shape.skip_automations,
  payment_reminders_enabled: updatePerformanceSchema.shape.payment_reminders_enabled,
  payment_reminder_before_enabled: updatePerformanceSchema.shape.payment_reminder_before_enabled,
  payment_reminder_after_enabled: updatePerformanceSchema.shape.payment_reminder_after_enabled,
  payment_terms: updatePerformanceSchema.shape.payment_terms,
  payment_due_date: updatePerformanceSchema.shape.payment_due_date,
  payment_installments: updatePerformanceSchema.shape.payment_installments,
  payment_status: updatePerformanceSchema.shape.payment_status,
  payment_source: updatePerformanceSchema.shape.payment_source,
  paid_at: updatePerformanceSchema.shape.paid_at,
});

const deletePerformanceInputSchema = z.object({
  id: positiveIntIdSchema.describe("Numeric performance or vocal lesson ID to permanently delete."),
});

export const registerPerformanceTools: McpRegistrar = (server, service) => {
  server.registerTool(
    "list_performances",
    {
      title: "List Performances & Vocal Lessons",
      description:
        "List scheduled, completed, or canceled performances and vocal lessons ordered chronologically, optionally filtered by date range (from/to YYYY-MM-DD), customer_id, status, event_kind ('performance' | 'lesson'), or payment_status ('unpaid' | 'paid' | 'waived').",
      inputSchema: listPerformancesQuerySchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ from, to, customer_id, status, event_kind, payment_status }) =>
      runTool("list_performances", async () => {
        const performances = await service.listPerformances({
          from,
          to,
          customerId: customer_id,
          status,
          eventKind: event_kind,
          paymentStatus: payment_status,
        });
        return { total: performances.length, performances };
      }),
  );

  server.registerTool(
    "create_performance",
    {
      title: "Create Performance",
      description:
        "Schedule a new performance or vocal lesson linked to an existing CRM customer (date required; time, location, price_ils, product_key, duration_minutes, and notes optional). Optionally set activate_customer=true to mark the customer 'active' and cancel pending quote follow-ups. For lessons, pass settle_sumit_doc_id to settle a specific pending Sumit receipt (or null to skip; omit to auto-settle a single unambiguous matching pending receipt).",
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

  server.registerTool(
    "sync_google_calendar",
    {
      title: "Two-Way Sync Performances & Vocal Lessons with Google Calendar",
      description:
        "Performs two-way sync with the configured Google Calendar (GOOGLE_CALENDAR_ID): pulls schedule/location moves and deletions from Google Calendar first, then pushes unsynced/modified/canceled CRM performances and vocal lessons. Pass force=true to re-push upcoming active events (and include_past=true to also include historical events).",
      inputSchema: z.object({
        force: z
          .boolean()
          .optional()
          .describe(
            "When true, pulls Google Calendar changes first and then re-upserts upcoming active CRM events (today onward) to refresh metadata/colors.",
          ),
        include_past: z
          .boolean()
          .optional()
          .describe(
            "Only used when force=true: when true, also re-upserts past historical events instead of upcoming only.",
          ),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ force, include_past }) =>
      runTool("sync_google_calendar", async () => {
        return service.syncGoogleCalendarNow({
          force: Boolean(force),
          include_past: Boolean(include_past),
        });
      }),
  );
};
