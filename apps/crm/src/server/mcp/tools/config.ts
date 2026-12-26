import { z } from "zod";
import {
  KEY_RE,
  productSchema,
  quickProductSchema,
  settingsSchema,
  statusSchema,
  trimmedString,
} from "../../schemas.js";
import { runTool } from "../helpers.js";
import type { McpRegistrar } from "../types.js";

const emptyInputSchema = z.object({});

const keySchema = trimmedString
  .regex(KEY_RE, "Key must contain only lowercase ASCII letters, digits, hyphens, or underscores")
  .describe("Unique ASCII key (lowercase letters, digits, hyphens, underscores).");

const updateStatusInputSchema = statusSchema.extend({
  key: keySchema.describe("Status key to create or update."),
});

const deleteKeyInputSchema = z.object({
  key: trimmedString.min(1).describe("Key of the item to delete."),
});

const upsertProductInputSchema = productSchema.extend({
  key: keySchema.describe("Product key to create or update."),
});

export const registerConfigTools: McpRegistrar = (server, service) => {
  server.registerTool(
    "get_crm_config",
    {
      title: "Get CRM Configuration",
      description:
        "Get current CRM configuration: valid customer statuses (keys and labels), products (keys, titles, summaries, links, email templates), business settings, and email delivery mode.",
      inputSchema: emptyInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => runTool("get_crm_config", () => service.getSettings()),
  );

  server.registerTool(
    "create_status",
    {
      title: "Create Status",
      description: "Create a new customer status with a unique label.",
      inputSchema: statusSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) =>
      runTool("create_status", async () => {
        const status = await service.createStatus(args);
        return { status };
      }),
  );

  server.registerTool(
    "update_status",
    {
      title: "Update Status",
      description: "Rename or reorder a customer status by its key.",
      inputSchema: updateStatusInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ key, ...rest }) =>
      runTool("update_status", async () => {
        const status = await service.updateStatus(key, rest);
        return { status };
      }),
  );

  server.registerTool(
    "delete_status",
    {
      title: "Delete Status",
      description:
        "Delete a customer status by key. Fails if any customer currently uses this status or if it is the last status.",
      inputSchema: deleteKeyInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ key }) =>
      runTool("delete_status", async () => {
        await service.deleteStatus(key);
        return { ok: true, deleted_key: key };
      }),
  );

  server.registerTool(
    "create_product",
    {
      title: "Quick-Add Product",
      description:
        "Create a new product/service by title with default email templates (returns the existing product if one with the same title already exists).",
      inputSchema: quickProductSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ title }) =>
      runTool("create_product", async () => {
        const product = await service.quickCreateProduct(title);
        return { product };
      }),
  );

  server.registerTool(
    "upsert_product",
    {
      title: "Upsert Product",
      description:
        "Create or update a full product configuration (title, summary, videos, PDF, email templates, default payment link, and payment_links_by_duration map) by key.",
      inputSchema: upsertProductInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ key, ...rest }) =>
      runTool("upsert_product", async () => {
        const product = await service.upsertProduct(key, rest);
        return { product };
      }),
  );

  server.registerTool(
    "delete_product",
    {
      title: "Delete Product",
      description:
        "Delete a product by key. Fails if any customer is assigned this product or if the key is 'general'.",
      inputSchema: deleteKeyInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ key }) =>
      runTool("delete_product", async () => {
        await service.deleteProduct(key);
        return { ok: true, deleted_key: key };
      }),
  );

  server.registerTool(
    "update_settings",
    {
      title: "Update Business Settings",
      description:
        "Update CRM business settings including business name, sender name, follow-up days, WhatsApp template, and follow-up email template.",
      inputSchema: settingsSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      runTool("update_settings", async () => {
        const settings = await service.updateSettings(args);
        return { settings };
      }),
  );
};
