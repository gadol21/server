import type { SmtpConfig } from "./config.js";
import type { CrmStore } from "./db.js";
import { followupEmail, sendMail } from "./mailer.js";
import { addHoursIso } from "./time.js";

export class FollowupScheduler {
  private readonly store: CrmStore;
  private readonly smtp: SmtpConfig;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;

  constructor(store: CrmStore, smtp: SmtpConfig) {
    this.store = store;
    this.smtp = smtp;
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
    const dueLeads = await this.store.listDueFollowups();

    for (const lead of dueLeads) {
      if (!lead.email) {
        await this.store.withTransaction(async (conn) => {
          await this.store.notify(
            lead.id,
            "followup_manual",
            `עברו ${cfg.settings.followup_days} ימים מאז שנשלחה הצעה ל${lead.full_name} – אין מייל, כדאי לחזור בוואטסאפ/טלפון`,
            conn,
          );
          await this.store.markFollowupComplete(lead.id, conn);
        });
        continue;
      }

      const { subject, body } = followupEmail(lead, cfg);
      let mode: "sent" | "simulated";
      try {
        mode = await sendMail(this.smtp, cfg.settings.sender_name, lead.email, subject, body);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await this.store.withTransaction(async (conn) => {
          await this.store.logMessage(lead.id, "followup", subject, body, "failed", msg, conn);
          await this.store.notify(lead.id, "error", `שליחת מייל מעקב ל${lead.full_name} נכשלה: ${msg}`, conn);
          await this.store.postponeFollowup(lead.id, addHoursIso(1, new Date(), this.store.tz), conn);
        });
        continue;
      }

      const suffix = mode === "simulated" ? " (מצב הדגמה – לא נשלח בפועל)" : "";
      await this.store.withTransaction(async (conn) => {
        await this.store.logMessage(lead.id, "followup", subject, body, mode, "", conn);
        await this.store.markFollowupComplete(lead.id, conn);
        await this.store.notify(lead.id, "followup_sent", `נשלח מייל מעקב ל${lead.full_name}${suffix}`, conn);
      });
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
