import { z } from "zod";
import { SUMIT_RECEIPT_STATUSES } from "../../../shared/types.js";
import {
  cancelRecurringSeriesFromDateSchema,
  createManualReceiptSchema,
  createRecurringSeriesSchema,
  issueSumitDocumentSchema,
  previewSumitDocumentSchema,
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

  server.registerTool(
    "list_sumit_products",
    {
      title: "List Sumit Income Items",
      description:
        "List cached Sumit income item (product) names from budget-tracking (0 Sumit API calls by default). Useful when checking how CRM products map to Sumit items.",
      inputSchema: z.object({
        refresh: z
          .boolean()
          .optional()
          .default(false)
          .describe("Set true to refresh the list live from Sumit (spends 1 monthly API call)."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ refresh }) =>
      runTool("list_sumit_products", async () => service.listSumitProducts(Boolean(refresh))),
  );

  server.registerTool(
    "list_sumit_customers",
    {
      title: "List Sumit Customers",
      description:
        "List cached Sumit customers from budget-tracking (0 Sumit API calls by default; pass refresh=true to fetch up to 1,000 customers per call from Sumit). Use this when a CRM customer is not yet linked to Sumit (sumit_customer_id is null) to verify whether they already exist in Sumit under a different name before issuing a document.",
      inputSchema: z.object({
        refresh: z
          .boolean()
          .optional()
          .default(false)
          .describe("Set true to refresh the customer list live from Sumit (spends 1 monthly API call per 1,000 customers)."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ refresh }) =>
      runTool("list_sumit_customers", async () => service.listSumitCustomers(Boolean(refresh))),
  );

  server.registerTool(
    "link_sumit_customer",
    {
      title: "Link CRM Customer to Sumit Customer",
      description:
        "Persist the link between a CRM customer and an existing Sumit customer ID (or pass null to unlink). Once linked, all future Sumit documents for this customer use that exact Sumit ID (SearchMode=None) so duplicate Sumit customers can never be created.",
      inputSchema: z.object({
        customer_id: positiveIntIdSchema.describe("Numeric CRM customer ID."),
        sumit_customer_id: z
          .coerce
          .number()
          .int()
          .positive()
          .nullable()
          .describe("Existing Sumit customer ID to link, or null to clear the link."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ customer_id, sumit_customer_id }) =>
      runTool("link_sumit_customer", async () => {
        const customer = await service.linkCustomerToSumit(customer_id, sumit_customer_id);
        return { customer };
      }),
  );

  server.registerTool(
    "preview_sumit_document",
    {
      title: "Preview Sumit Payment Request or Receipt",
      description:
        "Build a complete read-only preview of a Sumit payment request (דרישת תשלום, Type=13) or VAT-exempt invoice/receipt (חשבון/קבלה, Type=1) without calling Sumit (0 API calls). Document issue date is ALWAYS today; for receipts, pass payment_date (YYYY-MM-DD) when the payment occurred on a different date (payment_date drives the Income Sheet first column, year tab, and CRM paid_at). Supports either explicit performance_ids OR smart filters like month ('YYYY-MM') or from/to date ranges. Check sumit_link in the response: if status is 'suggested_match', ask the user whether to link an existing Sumit customer (pass sumit_customer_id) or create a new one (create_new_sumit_customer=true) to avoid duplicates. ALWAYS call this tool first, show the itemized breakdown, dates, customer link status, total amount, warnings, and delivery channels (send_email and/or prepare_whatsapp) to the user, and ask for explicit confirmation before calling issue_sumit_document with the returned preview_token.",
      inputSchema: previewSumitDocumentSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) =>
      runTool("preview_sumit_document", async () => service.previewSumitDocument(input)),
  );

  const issueSumitDocumentMcpSchema = issueSumitDocumentSchema.extend({
    preview_token: z
      .string()
      .trim()
      .min(1, "preview_token is required — call preview_sumit_document first and get user approval")
      .describe(
        "Required preview_token returned by preview_sumit_document after the user has reviewed and approved the preview.",
      ),
  });

  server.registerTool(
    "issue_sumit_document",
    {
      title: "Issue Sumit Payment Request or Receipt",
      description:
        "Issue a real accounting document in Sumit — either a payment request (דרישת תשלום, Type=13) or a VAT-exempt invoice/receipt (חשבון/קבלה, Type=1) — through budget-tracking's quota-guarded gateway (spends 1 Sumit API call). Document date is always today; for receipts, payment_date sets the payment date in Sumit, CRM, budget-tracking, and the Income Google Sheet (first column + matching year tab, 1 consolidated row per payment). Refuses with 409 if similar unlinked Sumit customers exist unless sumit_customer_id is chosen or create_new_sumit_customer=true. Requires preview_token from preview_sumit_document. ONLY invoke after presenting the preview to the user and confirming approval + delivery channels (send_email and/or prepare_whatsapp). When prepare_whatsapp is true, share the returned whatsapp.url and whatsapp.text so the user can send it in one tap.",
      inputSchema: issueSumitDocumentMcpSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (input) =>
      runTool("issue_sumit_document", async () =>
        service.issueSumitDocument(input, { requirePreviewToken: true }),
      ),
  );
};
