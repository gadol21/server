import { resolveCustomerContact } from "../shared/contact.js";
import type { SmtpConfig } from "./config.js";
import type { CrmStore } from "./db.js";
import { followupEmail, sendMail } from "./mailer.js";
import type { PushRealtimeEvent } from "./push.js";
import { addHoursIso } from "./time.js";

export class FollowupScheduler {
  private readonly store: CrmStore;
  private readonly smtp: SmtpConfig;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private onSweepHook: (() => Promise<void>) | null = null;
  private onNotificationHook: ((event: PushRealtimeEvent) => Promise<void> | void) | null = null;

  constructor(store: CrmStore, smtp: SmtpConfig) {
    this.store = store;
    this.smtp = smtp;
  }

  setSweepHook(hook: () => Promise<void>): void {
    this.onSweepHook = hook;
  }

  setNotificationHook(hook: (event: PushRealtimeEvent) => Promise<void> | void): void {
    this.onNotificationHook = hook;
  }

  private async emitNotification(event: PushRealtimeEvent): Promise<void> {
    if (!this.onNotificationHook) return;
    try {
      await this.onNotificationHook(event);
    } catch (err) {
      console.warn(
        "[scheduler] notification hook failed:",
        err instanceof Error ? err.message : err,
      );
    }
  }

  /** Runs a single follow-up sweep, coalescing concurrent triggers so emails are never double-sent. */
  async runNow(): Promise<void> {
    if (this.running) {
      return this.running;
    }
    this.running = this.executeSweep().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async executeSweep(): Promise<void> {
    const cfg = await this.store.loadRuntimeConfig();
    const dueCustomers = await this.store.listDueFollowups();

    for (const customer of dueCustomers) {
      const contact = resolveCustomerContact(customer);
      if (!contact.email) {
        const text = `עברו ${cfg.settings.followup_days} ימים מאז שנשלחה הצעה ל${contact.name} – אין מייל, כדאי לחזור בוואטסאפ/טלפון`;
        await this.store.withTransaction(async (conn) => {
          await this.store.notify(customer.id, "followup_manual", text, conn);
          await this.store.markFollowupComplete(customer.id, conn);
        });
        await this.emitNotification({
          kind: "followup_manual",
          title: `תזכורת מעקב ידני: ${contact.name}`,
          body: text,
          actionUrl: `/?customer=${customer.id}`,
          tag: `crm-followup-manual-${customer.id}`,
          dedupeKey: `followup_manual:${customer.id}:${customer.followup_due_at ?? ""}`,
        });
        continue;
      }

      const { subject, body } = followupEmail(customer, cfg);
      let mode: "sent" | "simulated";
      try {
        mode = await sendMail(this.smtp, cfg.settings.sender_name, contact.email, subject, body);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const text = `שליחת מייל מעקב ל${contact.name} נכשלה: ${msg}`;
        await this.store.withTransaction(async (conn) => {
          await this.store.logMessage(customer.id, "followup", subject, body, "failed", msg, conn);
          await this.store.notify(customer.id, "error", text, conn);
          await this.store.postponeFollowup(customer.id, addHoursIso(1, new Date(), this.store.tz), conn);
        });
        await this.emitNotification({
          kind: "error",
          title: `שליחת מייל מעקב נכשלה (${contact.name})`,
          body: text,
          actionUrl: `/?customer=${customer.id}`,
          tag: `crm-followup-error-${customer.id}`,
        });
        continue;
      }

      const suffix = mode === "simulated" ? " (מצב הדגמה – לא נשלח בפועל)" : "";
      await this.store.withTransaction(async (conn) => {
        await this.store.logMessage(customer.id, "followup", subject, body, mode, "", conn);
        await this.store.markFollowupComplete(customer.id, conn);
        await this.store.notify(customer.id, "followup_sent", `נשלח מייל מעקב ל${contact.name}${suffix}`, conn);
      });
    }

    if (this.onSweepHook) {
      try {
        await this.onSweepHook();
      } catch (err) {
        console.warn("[scheduler] maintenance sweep failed:", err instanceof Error ? err.message : err);
      }
    }
  }

  start(intervalMs = 60_000): void {
    if (this.timer) return;
    // Initial check shortly after startup, then every 60s.
    this.timer = setInterval(() => {
      void this.runNow().catch((err) => {
        console.error("[scheduler] error:", err);
      });
    }, intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
