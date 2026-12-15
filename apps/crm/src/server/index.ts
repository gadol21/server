import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { loadDotEnv, loadEnvConfig } from "./config.js";
import { CrmStore } from "./db.js";
import { createCrmMcpHandler } from "./mcp/index.js";
import { FollowupScheduler } from "./scheduler.js";
import { CrmService } from "./service.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveStaticDir(): string {
  const compiled = path.resolve(__dirname, "../../public");
  if (fs.existsSync(compiled)) return compiled;
  return path.resolve(process.cwd(), "dist/public");
}

async function main(): Promise<void> {
  loadDotEnv();
  const env = loadEnvConfig();
  process.env.TZ = env.tz;

  const store = await CrmStore.connect(env.mysqlUrl, env.tz);
  const scheduler = new FollowupScheduler(store, env.smtp);
  const service = new CrmService({ store, smtp: env.smtp, scheduler });
  const mcpHandler = createCrmMcpHandler(service);
  const staticDir = resolveStaticDir();
  const app = createApp({ store, smtp: env.smtp, scheduler, staticDir, service, mcpHandler });

  scheduler.start(60_000);

  const server = serve({
    fetch: app.fetch,
    hostname: env.host,
    port: env.port,
  });

  const mode = env.smtp.host ? `real (${env.smtp.host})` : "simulated";
  console.log(
    `[crm] listening on http://${env.host}:${env.port} | mcp=/mcp | email=${mode} | tz=${env.tz}`,
  );

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[crm] received ${signal}, shutting down...`);
    scheduler.stop();
    server.close(() => {
      void mcpHandler
        .close()
        .catch((err) => {
          console.error("[crm] error closing mcp handler:", err);
        })
        .then(() => store.close())
        .then(() => process.exit(0))
        .catch((err) => {
          console.error("[crm] error closing db pool:", err);
          process.exit(1);
        });
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("[crm] fatal startup error:", err);
  process.exit(1);
});
