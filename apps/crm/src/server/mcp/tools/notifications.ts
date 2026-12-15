import { z } from "zod";
import { positiveIntIdSchema, runTool } from "../helpers.js";
import type { McpRegistrar } from "../types.js";

const emptyInputSchema = z.object({});

const markNotificationsReadInputSchema = z.object({
  id: positiveIntIdSchema
    .optional()
    .describe("Optional notification ID to mark read. Omit to mark all unread notifications as read."),
});

export const registerNotificationTools: McpRegistrar = (server, service) => {
  server.registerTool(
    "list_notifications",
    {
      title: "List Unread Notifications",
      description: "List unread CRM notifications (automated follow-ups sent, manual reminders, delivery errors).",
      inputSchema: emptyInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () =>
      runTool("list_notifications", async () => {
        const notifications = await service.listUnreadNotifications();
        return { total: notifications.length, notifications };
      }),
  );

  server.registerTool(
    "mark_notifications_read",
    {
      title: "Mark Notifications Read",
      description: "Mark a single notification as read by ID, or omit id to mark all unread notifications as read.",
      inputSchema: markNotificationsReadInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) =>
      runTool("mark_notifications_read", async () => {
        await service.markNotificationRead(id);
        return { ok: true, marked_id: id ?? "all" };
      }),
  );

  server.registerTool(
    "run_followups",
    {
      title: "Run Due Follow-Ups",
      description:
        "Immediately run the follow-up scheduler sweep to process any customers whose follow-up timer is currently due.",
      inputSchema: emptyInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async () =>
      runTool("run_followups", async () => {
        await service.runFollowupsNow();
        return { ok: true };
      }),
  );
};
