import { createMcpHandler, McpServer, type McpHttpHandler } from "@modelcontextprotocol/server";
import type { CrmService } from "../service.js";
import { registerResources } from "./resources.js";
import { registerActivityTools } from "./tools/activities.js";
import { registerConfigTools } from "./tools/config.js";
import { registerCustomerTools } from "./tools/customers.js";
import { registerLessonsAndPaymentTools } from "./tools/lessonsAndPayments.js";
import { registerNotificationTools } from "./tools/notifications.js";
import { registerPerformanceTools } from "./tools/performances.js";
import type { McpRegistrar } from "./types.js";

export const MCP_SERVER_NAME = "crm-mcp-server";
export const MCP_SERVER_VERSION = "1.0.0";

const MCP_INSTRUCTIONS =
  "CRM server for managing customers & vocal students, booked performances & weekly recurring vocal lessons, payments & payment reminders, Sumit receipt matching, activity timelines, statuses, products, messaging history, notifications, and automated follow-ups. " +
  "Call get_crm_config before setting status or products on a customer, performance, or vocal lesson if you are unsure of the valid keys.";

/**
 * Central list of MCP capability registrars.
 * When adding new CRM features, add a registrar here (or add tools to an existing module)
 * backed by CrmService so REST and MCP stay in sync.
 */
export const MCP_REGISTRARS: readonly McpRegistrar[] = [
  registerCustomerTools,
  registerActivityTools,
  registerPerformanceTools,
  registerLessonsAndPaymentTools,
  registerConfigTools,
  registerNotificationTools,
  registerResources,
];

export function createCrmMcpServer(
  service: CrmService,
  registrars: readonly McpRegistrar[] = MCP_REGISTRARS,
): McpServer {
  const server = new McpServer(
    {
      name: MCP_SERVER_NAME,
      version: MCP_SERVER_VERSION,
    },
    {
      instructions: MCP_INSTRUCTIONS,
    },
  );

  for (const register of registrars) {
    register(server, service);
  }

  return server;
}

export function createCrmMcpHandler(
  service: CrmService,
  registrars: readonly McpRegistrar[] = MCP_REGISTRARS,
): McpHttpHandler {
  return createMcpHandler(() => createCrmMcpServer(service, registrars), {
    onerror: (err) => {
      console.error("[mcp] transport/protocol error:", err);
    },
  });
}

export type { McpRegistrar } from "./types.js";
