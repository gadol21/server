import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { loadDotEnv, loadEnvConfig } from "./config.js";
import { CrmStore } from "./db.js";
import { createGoogleCalendarClient } from "./googleCalendar.js";
import { createIncomeSheetClient } from "./incomeSheet.js";
import { createCrmMcpHandler } from "./mcp/index.js";
import { OAuthServer } from "./oauth.js";
import { FollowupScheduler } from "./scheduler.js";
import { CrmService } from "./service.js";
import { createReceiptAiCorrelator } from "./sumitCorrelator.js";
import { createYCloudClient } from "./ycloud.js";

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
  const incomeSheet = createIncomeSheetClient(env.incomeSheet);
  const googleCalendar = createGoogleCalendarClient(env.googleCalendar);
  const aiCorrelator = createReceiptAiCorrelator(env.gemini);
  const ycloud = createYCloudClient(env.ycloud);
  const service = new CrmService({
    store,
    smtp: env.smtp,
    scheduler,
    incomeSheet,
    googleCalendar,
    aiCorrelator,
    sumitSync: env.sumitSync,
    ycloud,
  });
  let lastSumitCachePullMs = 0;
  const SUMIT_CACHE_PULL_INTERVAL_MS = 5 * 60_000;
  scheduler.setSweepHook(async () => {
    await store.ensureSeriesHorizon();
    await service.syncDueEventsToIncomeSheet(true);
    await service.syncDueEventsToGoogleCalendar(true);
    try {
      await service.processDueWhatsappPaymentReminders();
    } catch (err) {
      console.warn(
        "[whatsapp] background payment reminder sweep failed:",
        err instanceof Error ? err.message : err,
      );
    }
    if (
      env.sumitSync.budgetInternalUrl &&
      Date.now() - lastSumitCachePullMs >= SUMIT_CACHE_PULL_INTERVAL_MS
    ) {
      lastSumitCachePullMs = Date.now();
      try {
        await service.pullCachedSumitReceipts(false);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("HTTP 401")) {
          await store.notifyOnceIfUnread(null, "error", msg).catch(() => {});
        } else {
          console.warn(`[sumit] background cache pull skipped: ${msg}`);
        }
      }
    }
  });
  const mcpHandler = createCrmMcpHandler(service);
  const oauth = env.oauth ? new OAuthServer(env.oauth) : null;
  const staticDir = resolveStaticDir();
  const app = createApp({
    store,
    smtp: env.smtp,
    scheduler,
    staticDir,
    service,
    mcpHandler,
    internalSumitSecret: env.sumitSync.internalSecret,
    oauth,
  });

  scheduler.start(60_000);

  const server = serve({
    fetch: app.fetch,
    hostname: env.host,
    port: env.port,
  });

  const mode = env.smtp.host ? `real (${env.smtp.host})` : "simulated";
  const oauthMode = oauth ? `/oauth-mcp (${oauth.config.allowedEmails.size} account(s))` : "off";
  console.log(
    `[crm] listening on http://${env.host}:${env.port} | mcp=/mcp | oauth-mcp=${oauthMode} | email=${mode} | whatsapp=${ycloud.mode} | sheet=${incomeSheet.enabled ? "on" : "off"} | calendar=${googleCalendar.enabled ? "on" : "off"} | ai=${env.gemini ? env.gemini.model : "off"} | tz=${env.tz}`,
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
