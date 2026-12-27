import { z } from "zod";
import { SUMIT_RECEIPT_STATUSES } from "../../../shared/types.js";
import {
  cancelRecurringSeriesFromDateSchema,
  createRecurringSeriesSchema,
  resolveSumitReceiptSchema,
  updatePaymentSchema,
  updateRecurringSeriesFromDateSchema,
} from "../../schemas.js";
import { positiveIntIdSchema, runTool } from "../helpers.js";
import type { McpRegistrar } from "../types.js";

const listRecurringSeriesInputSchema = z.object({
  customer_id: positiveIntIdSchema.optional().describe("Optional student customer ID to filter by."),
});

const updateSeriesFromDateInputSchema = z.object({
  series_id: positiveIntIdSchema.describe("Recurring lesson series ID."),
  from_date: updateRecurringSeriesFromDateSchema.shape.from_date,
  target_date: updateRecurringSeriesFromDateSchema.shape.target_date,
  product_key: updateRecurringSeriesFromDateSchema.shape.product_key,
  weekday: updateRecurringSeriesFromDateSchema.shape.weekday,
  event_time: updateRecurringSeriesFromDateSchema.shape.event_time,
  duration_minutes: updateRecurringSeriesFromDateSchema.shape.duration_minutes,
  location: updateRecurringSeriesFromDateSchema.shape.location,
  price_ils: updateRecurringSeriesFromDateSchema.shape.price_ils,
  end_date: updateRecurringSeriesFromDateSchema.shape.end_date,
  notes: updateRecurringSeriesFromDateSchema.shape.notes,
  payment_reminders_enabled: updateRecurringSeriesFromDateSchema.shape.payment_reminders_enabled,
  payment_reminder_before_enabled:
    updateRecurringSeriesFromDateSchema.shape.payment_reminder_before_enabled,
  payment_reminder_after_enabled:
    updateRecurringSeriesFromDateSchema.shape.payment_reminder_after_enabled,
});

const cancelSeriesFromDateInputSchema = z.object({
  series_id: positiveIntIdSchema.describe("Recurring lesson series ID."),
  from_date: cancelRecurringSeriesFromDateSchema.shape.from_date,
});

const updateEventPaymentInputSchema = z.object({
  performance_id: positiveIntIdSchema.describe("Numeric performance or vocal lesson ID."),
  payment_status: updatePaymentSchema.shape.payment_status,
  payment_source: updatePaymentSchema.shape.payment_source,
  paid_at: updatePaymentSchema.shape.paid_at,
});

const listSumitReceiptsInputSchema = z.object({
  status: z
    .enum(SUMIT_RECEIPT_STATUSES)
    .optional()
    .describe("Optional filter: 'pending_review', 'auto_matched', 'approved', 'appended_to_sheet', 'ignored', or 'refund_notice'."),
});

const resolveSumitReceiptInputSchema = z.object({
  doc_id: positiveIntIdSchema.describe("Sumit document ID to resolve."),
  action: resolveSumitReceiptSchema.shape.action,
  customer_id: resolveSumitReceiptSchema.shape.customer_id,
  performance_ids: resolveSumitReceiptSchema.shape.performance_ids,
  bundle_lesson_count: resolveSumitReceiptSchema.shape.bundle_lesson_count,
  sheet_title: resolveSumitReceiptSchema.shape.sheet_title,
  note: resolveSumitReceiptSchema.shape.note,
});

export const registerLessonsAndPaymentTools: McpRegistrar = (server, service) => {
  server.registerTool(
    "list_recurring_lesson_series",
    {
      title: "List Recurring Lesson Series",
      description:
        "List weekly repeating vocal lesson series (optionally filtered by student customer_id).",
      inputSchema: listRecurringSeriesInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ customer_id }) =>
      runTool("list_recurring_lesson_series", async () => {
        const series = await service.listRecurringSeries(customer_id);
        return { total: series.length, series };
      }),
  );

  server.registerTool(
    "create_recurring_lesson_series",
    {
      title: "Create Recurring Vocal Lesson Series",
      description:
        "Create a weekly repeating vocal lesson series for a student (rolling ~3 months materialized in calendar, 7-day rolling window synced to Income Google Sheet).",
      inputSchema: createRecurringSeriesSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) =>
      runTool("create_recurring_lesson_series", async () => {
        return service.createRecurringSeries(args);
      }),
  );

  server.registerTool(
    "update_recurring_lesson_series_from_date",
    {
      title: "Update Recurring Lesson Series (This Occurrence Onwards)",
      description:
        "Update a weekly vocal lesson series from a specific date onward (updates unmodified future unpaid lessons while preserving past, paid, and individually edited lessons).",
      inputSchema: updateSeriesFromDateInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ series_id, from_date, ...updates }) =>
      runTool("update_recurring_lesson_series_from_date", async () => {
        return service.updateRecurringSeriesFromDate(series_id, from_date, updates);
      }),
  );

  server.registerTool(
    "cancel_recurring_lesson_series_from_date",
    {
      title: "Cancel Recurring Lesson Series (This Occurrence Onwards)",
      description:
        "Cancel a weekly vocal lesson series starting from from_date onward and remove any unpaid synced rows from the Income Google Sheet.",
      inputSchema: cancelSeriesFromDateInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ series_id, from_date }) =>
      runTool("cancel_recurring_lesson_series_from_date", async () => {
        return service.cancelRecurringSeriesFromDate(series_id, from_date);
      }),
  );

  server.registerTool(
    "update_event_payment_status",
    {
      title: "Update Event Payment Status",
      description:
        "Mark a performance or vocal lesson as paid (manual / manual_cash / sumit / bundle), unpaid, or waived. Marking paid immediately stops payment reminders and updates the Income Google Sheet.",
      inputSchema: updateEventPaymentInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ performance_id, ...input }) =>
      runTool("update_event_payment_status", async () => {
        const performance = await service.updateEventPayment(performance_id, input);
        return { performance };
      }),
  );

  server.registerTool(
    "list_payment_reminders",
    {
      title: "List Payment Reminders",
      description:
        "List unpaid vocal lessons (or opted-in performances) currently needing a day-before or day-after payment reminder, with pre-rendered WhatsApp messages and links.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () =>
      runTool("list_payment_reminders", async () => {
        const reminders = await service.listPaymentReminders();
        return { total: reminders.length, reminders };
      }),
  );

  server.registerTool(
    "send_payment_link",
    {
      title: "Send Payment Link via WhatsApp (YCloud)",
      description:
        "Send a Meta-approved payment link template message via YCloud WhatsApp API for a scheduled lesson or performance and mark the payment link as sent.",
      inputSchema: z.object({
        performance_id: positiveIntIdSchema.describe("Numeric performance or vocal lesson ID."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ performance_id }) =>
      runTool("send_payment_link", async () => {
        return service.sendPaymentLinkViaYCloud(performance_id);
      }),
  );

  server.registerTool(
    "send_payment_reminder",
    {
      title: "Send Payment Reminder via WhatsApp (YCloud)",
      description:
        "Send a day-before ('before') or day-after ('after') payment reminder template message via YCloud WhatsApp API for an unpaid lesson or performance.",
      inputSchema: z.object({
        performance_id: positiveIntIdSchema.describe("Numeric performance or vocal lesson ID."),
        phase: z
          .enum(["before", "after"])
          .describe("Reminder phase: 'before' (day before event) or 'after' (day after event)."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ performance_id, phase }) =>
      runTool("send_payment_reminder", async () => {
        return service.sendPaymentReminderViaYCloud(performance_id, phase, { source: "manual" });
      }),
  );

  server.registerTool(
    "list_sumit_receipts",
    {
      title: "List Sumit Receipts",
      description:
        "List Sumit receipts received from budget-tracking's shared poller, including pending_review receipts with Gemini AI match suggestions.",
      inputSchema: listSumitReceiptsInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ status }) =>
      runTool("list_sumit_receipts", async () => {
        const receipts = await service.listSumitReceipts(status);
        return { total: receipts.length, receipts };
      }),
  );

  server.registerTool(
    "resolve_sumit_receipt",
    {
      title: "Resolve Sumit Receipt",
      description:
        "Approve or resolve a Sumit receipt: match_events (single or multi-lesson consolidated paid row), prepaid_bundle (mark upcoming lessons paid + add prepaid credits), append_sheet, or ignore.",
      inputSchema: resolveSumitReceiptInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ doc_id, ...input }) =>
      runTool("resolve_sumit_receipt", async () => {
        const receipt = await service.resolveSumitReceipt(doc_id, input);
        return { receipt };
      }),
  );
};
