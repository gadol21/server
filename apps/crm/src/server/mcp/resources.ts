import type { McpRegistrar } from "./types.js";

export const registerResources: McpRegistrar = (server, service) => {
  server.registerResource(
    "crm-config",
    "crm://config",
    {
      title: "CRM Configuration",
      description: "Current CRM statuses, products, business settings, and email delivery mode.",
      mimeType: "application/json",
    },
    async (uri) => {
      const settings = await service.getSettings();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(settings, null, 2),
          },
        ],
      };
    },
  );

  server.registerResource(
    "crm-customers",
    "crm://customers",
    {
      title: "CRM Customers",
      description: "Current list of all customers in the CRM.",
      mimeType: "application/json",
    },
    async (uri) => {
      const result = await service.listCustomers();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    },
  );

  server.registerResource(
    "crm-performances",
    "crm://performances",
    {
      title: "CRM Performances",
      description: "Scheduled, completed, and canceled performances in chronological order.",
      mimeType: "application/json",
    },
    async (uri) => {
      const performances = await service.listPerformances();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify({ total: performances.length, performances }, null, 2),
          },
        ],
      };
    },
  );
};
