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
      description: "Current list of all customers (leads) in the CRM.",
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
};
