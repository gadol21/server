import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { createCalendarLessonExtractor } from "./calendarLessonAgent.js";
import { loadDotEnv, loadEnvConfig } from "./config.js";
import { CrmStore } from "./db.js";
import { createGoogleCalendarClient } from "./googleCalendar.js";
import { createIncomeSheetClient } from "./incomeSheet.js";
import { createCrmMcpHandler } from "./mcp/index.js";
import { OAuthServer } from "./oauth.js";
import { PushManager } from "./push.js";
import { FollowupScheduler } from "./scheduler.js";
import { CrmService } from "./service.js";
import { createReceiptAiCorrelator } from "./sumitCorrelator.js";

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
  const pushManager = new PushManager({ store, env: env.push });
  try {
    await pushManager.init();
  } catch (err) {
    console.error("[push] initialization failed (continuing with push disabled):", err);
  }
  const scheduler = new FollowupScheduler(store, env.smtp);
  scheduler.setNotificationHook(async (event) => {
    if (pushManager.enabled) {
      await pushManager.handleRealtimeEvent(event);
    }
  });
  const incomeSheet = createIncomeSheetClient(env.incomeSheet);
  const googleCalendar = createGoogleCalendarClient(env.googleCalendar);
  const aiCorrelator = createReceiptAiCorrelator(env.gemini);
  const calendarLessonExtractor = createCalendarLessonExtractor(env.gemini);
  const service = new CrmService({
    store,
    smtp: env.smtp,
    scheduler,
    incomeSheet,
    googleCalendar,
    aiCorrelator,
    calendarLessonExtractor,
    sumitSync: env.sumitSync,
    pushEnabled: pushManager.enabled,
    notificationSink: async (event) => {
      if (pushManager.enabled) {
        await pushManager.handleRealtimeEvent({
          kind: event.kind,
          title: event.title,
          body: event.body,
          actionUrl: event.actionUrl,
          tag: event.tag,
          dedupeKey: event.dedupeKey,
        });
      }
    },
  });
  let lastSumitCachePullMs = 0;
  const SUMIT_CACHE_PULL_INTERVAL_MS = 5 * 60_000;
  scheduler.setSweepHook(async () => {
    await store.ensureSeriesHorizon();
    await store.autoCompletePastPerformances();
    await service.syncDueEventsToIncomeSheet(true);
    await service.syncDueEventsToGoogleCalendar(true);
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
          if (pushManager.enabled) {
            await pushManager.handleRealtimeEvent({
              kind: "error",
              title: "שגיאת חיבור ל-Sumit",
              body: msg,
              actionUrl: "/?sumitReview=1",
              tag: "crm-sumit-auth-error",
            });
          }
        } else {
          console.warn(`[sumit] background cache pull skipped: ${msg}`);
        }
      }
    }
    if (pushManager.enabled) {
      await pushManager.runScheduledChecks();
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
    pushManager: pushManager.enabled ? pushManager : null,
  });

  scheduler.start(60_000);
  void store.autoCompletePastPerformances().catch((err) => {
    console.warn(
      "[db] initial auto-complete past events failed:",
      err instanceof Error ? err.message : err,
    );
  });

  const server = serve({
    fetch: app.fetch,
    hostname: env.host,
    port: env.port,
  });

  if (googleCalendar.enabled && googleCalendar.webhookUrl) {
    void service.ensureGoogleCalendarWatchChannel().catch((err) => {
      console.warn(
        "[calendar] initial watch registration failed:",
        err instanceof Error ? err.message : err,
      );
    });
  }

  const mode = env.smtp.host ? `real (${env.smtp.host})` : "simulated";
  const oauthMode = oauth ? `/oauth-mcp (${oauth.config.allowedEmails.size} account(s))` : "off";
  const calendarMode = googleCalendar.enabled
    ? googleCalendar.webhookUrl
      ? "on (push+1h)"
      : "on (poll)"
    : "off";
  console.log(
    `[crm] listening on http://${env.host}:${env.port} | mcp=/mcp | oauth-mcp=${oauthMode} | email=${mode} | push=${pushManager.enabled ? "on" : "off"} | sheet=${incomeSheet.enabled ? "on" : "off"} | calendar=${calendarMode} | ai=${env.gemini ? env.gemini.model : "off"} | tz=${env.tz}`,
  );

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[crm] received ${signal}, shutting down...`);
    scheduler.stop();
    service.close();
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
