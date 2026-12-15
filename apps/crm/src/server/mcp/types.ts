import type { McpServer } from "@modelcontextprotocol/server";
import type { CrmService } from "../service.js";

/**
 * Modular registration function for a group of MCP tools, resources, or prompts.
 * Add new CRM capabilities by creating a registrar and adding it to MCP_REGISTRARS.
 */
export type McpRegistrar = (server: McpServer, service: CrmService) => void;
