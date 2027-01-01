import { z } from "zod";
import { SUMIT_RECEIPT_STATUSES } from "../../../shared/types.js";
import {
  cancelRecurringSeriesFromDateSchema,
  createManualReceiptSchema,
  createRecurringSeriesSchema,
  resolveSumitReceiptSchema,
  unassignSumitReceiptSchema,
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
  interval_weeks: updateRecurringSeriesFromDateSchema.shape.interval_weeks,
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
  payment_terms: updateRecurringSeriesFromDateSchema.shape.payment_terms,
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
  partial_payment: resolveSumitReceiptSchema.shape.partial_payment,
  installment_id: resolveSumitReceiptSchema.shape.installment_id,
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
        "List repeating recurring event/lesson series (weekly or biweekly, optionally filtered by customer_id).",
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
      title: "Create Recurring Event / Lesson Series",
      description:
        "Create a repeating recurring series (interval_weeks: 1 = weekly, 2 = biweekly / every two weeks; rolling ~3 months materialized in calendar, 7-day rolling window synced to Income Google Sheet).",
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
      title: "Update Recurring Series (This Occurrence Onwards)",
      description:
        "Update a weekly or biweekly recurring series from a specific date onward (updates unmodified future unpaid occurrences — including switching interval_weeks between 1 and 2 — while preserving past, paid, and individually edited occurrences).",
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
      title: "Delete Recurring Series (This Occurrence Onwards)",
      description:
        "End a weekly or biweekly recurring series before from_date, permanently delete all future unpaid or bundle-paid occurrences from from_date onward (refunding bundle credits and preserving paid/completed history), and remove them from the Income Google Sheet and Google Calendar.",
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
        "Mark a performance or vocal lesson as paid (manual / manual_cash / sumit / bundle) or unpaid. Marking paid immediately stops payment reminders and updates the Income Google Sheet.",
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

  server.registerTool(
    "unassign_sumit_receipt",
    {
      title: "Unassign Sumit Receipt",
      description:
        "Move a previously matched/resolved Sumit receipt from history back to pending_review (or refund_notice for credit notes), reverting any linked lessons back to unpaid, adjusting prepaid bundle credits, and updating the Income Google Sheet.",
      inputSchema: z.object({
        doc_id: positiveIntIdSchema.describe("Resolved Sumit document ID to move back to unassigned."),
        note: unassignSumitReceiptSchema.shape.note,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ doc_id, note }) =>
      runTool("unassign_sumit_receipt", async () => {
        const receipt = await service.unassignSumitReceipt(doc_id, { note });
        return { receipt };
      }),
  );

  server.registerTool(
    "reassign_sumit_receipt",
    {
      title: "Reassign Sumit Receipt",
      description:
        "Reassign a previously resolved Sumit receipt from history to a different lesson/event, prepaid bundle, Income Sheet row, or ignore. Reverts the previous assignment and applies the new one.",
      inputSchema: resolveSumitReceiptInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ doc_id, ...input }) =>
      runTool("reassign_sumit_receipt", async () => {
        const receipt = await service.reassignSumitReceipt(doc_id, input);
        return { receipt };
      }),
  );

  server.registerTool(
    "create_manual_receipt",
    {
      title: "Create Manual Receipt",
      description:
        "Document a manual/physical receipt (for example, cash payment with a paper receipt book not issued through Sumit). Optionally assign it immediately to unpaid lessons/performances (match_events), a prepaid bundle (prepaid_bundle), a new Income Sheet row (append_sheet), or save it as pending_review (pending).",
      inputSchema: createManualReceiptSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input) =>
      runTool("create_manual_receipt", async () => {
        const receipt = await service.createManualReceipt(input);
        return { receipt };
      }),
  );

  server.registerTool(
    "delete_manual_receipt",
    {
      title: "Delete Manual Receipt",
      description:
        "Delete a manually recorded receipt (source='manual'). If currently assigned, reverts linked lessons, prepaid credits, and the Income Sheet row first. Rejects Sumit-synced receipts.",
      inputSchema: z.object({
        doc_id: positiveIntIdSchema.describe("Manual receipt doc_id to delete."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ doc_id }) =>
      runTool("delete_manual_receipt", async () => service.deleteManualReceipt(doc_id)),
  );
};
