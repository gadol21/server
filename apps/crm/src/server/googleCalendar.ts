import type { Performance, RuntimeConfig } from "../shared/types.js";
import type { GoogleCalendarConfig } from "./config.js";
import {
  extractGoogleErrorDetail,
  GoogleServiceAccountTokenProvider,
  type ServiceAccountKey,
} from "./googleAuth.js";
import { resolveEventTitle } from "./messaging.js";
import { shiftIsoDate } from "./time.js";

const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events";
const CALENDAR_API_ROOT = "https://www.googleapis.com/calendar/v3";
const CALENDAR_BASE = `${CALENDAR_API_ROOT}/calendars`;

export interface GoogleCalendarEventInput {
  performanceId: number;
  eventKind: "performance" | "lesson";
  summary: string;
  location: string;
  description: string;
  /** YYYY-MM-DD */
  eventDate: string;
  /** HH:MM or null for all-day event */
  eventTime: string | null;
  durationMinutes: number;
  timeZone: string;
  colorId?: string;
}

export class GoogleCalendarSyncTokenExpiredError extends Error {
  constructor(message = "Google Calendar syncToken expired (HTTP 410)") {
    super(message);
    this.name = "GoogleCalendarSyncTokenExpiredError";
  }
}

export interface GoogleCalendarRemoteAttendee {
  email?: string;
  displayName?: string;
  self?: boolean;
}

export interface GoogleCalendarRemoteEvent {
  id: string;
  status: string;
  updated: string | null;
  created?: string | null;
  summary?: string;
  description?: string;
  location: string;
  colorId?: string | null;
  recurrence?: string[] | null;
  recurringEventId?: string | null;
  attendees?: GoogleCalendarRemoteAttendee[];
  start: { date?: string; dateTime?: string; timeZone?: string } | null;
  end: { date?: string; dateTime?: string; timeZone?: string } | null;
  crmPerformanceId: number | null;
}

export interface GoogleCalendarListChangesResult {
  items: GoogleCalendarRemoteEvent[];
  nextSyncToken: string | null;
}

export interface GoogleCalendarWatchInput {
  channelId: string;
  address: string;
  token: string;
  expirationMs: number;
}

export interface GoogleCalendarWatchResponse {
  channelId: string;
  resourceId: string;
  expirationMs: number;
}

export interface ParsedGoogleCalendarSchedule {
  event_date: string;
  event_time: string | null;
  duration_minutes: number;
}

export interface GoogleCalendarClient {
  readonly enabled: boolean;
  readonly calendarId: string;
  readonly webhookUrl: string | null;
  upsertEvent(existingEventId: string | null, input: GoogleCalendarEventInput): Promise<string>;
  deleteEvent(eventId: string): Promise<void>;
  listChanges(syncToken: string | null): Promise<GoogleCalendarListChangesResult>;
  watchEvents(input: GoogleCalendarWatchInput): Promise<GoogleCalendarWatchResponse>;
  stopChannel(channelId: string, resourceId: string): Promise<void>;
}

function wallClockPartsInTz(epochMs: number, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const map: Record<string, number> = {};
  for (const part of fmt.formatToParts(new Date(epochMs))) {
    if (part.type !== "literal") {
      map[part.type] = Number.parseInt(part.value, 10);
    }
  }
  return {
    year: map.year!,
    month: map.month!,
    day: map.day!,
    hour: map.hour!,
    minute: map.minute!,
    second: map.second!,
  };
}

function getTimezoneOffsetMs(epochMs: number, timeZone: string): number {
  const p = wallClockPartsInTz(epochMs, timeZone);
  const wallAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  // Floor epochMs to whole seconds so sub-second rounding never skews the offset.
  const wholeSecEpoch = Math.floor(epochMs / 1000) * 1000;
  return wallAsUtc - wholeSecEpoch;
}

/** Converts a local wall-clock YYYY-MM-DD + HH:MM in `timeZone` to exact UTC epoch ms (DST-safe). */
export function localDateTimeToUtcMs(
  eventDate: string,
  eventTime: string,
  timeZone: string,
): number {
  const [y, m, d] = eventDate.split("-").map(Number);
  const [hh, mm] = eventTime.split(":").map(Number);
  const wallAsUtc = Date.UTC(y!, m! - 1, d!, hh!, mm!, 0);
  const off1 = getTimezoneOffsetMs(wallAsUtc, timeZone);
  const t1 = wallAsUtc - off1;
  const off2 = getTimezoneOffsetMs(t1, timeZone);
  return wallAsUtc - off2;
}

/**
 * Converts a CRM local timestamp (`YYYY-MM-DDTHH:MM:SS`) in `timeZone` to UTC epoch ms (DST-safe).
 * Returns `NaN` if the string cannot be parsed.
 */
export function localIsoToUtcMs(localIso: string, timeZone: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(localIso.trim());
  if (!m) return Number.NaN;
  const wallAsUtc = Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6] ?? "0"),
  );
  const off1 = getTimezoneOffsetMs(wallAsUtc, timeZone);
  const t1 = wallAsUtc - off1;
  const off2 = getTimezoneOffsetMs(t1, timeZone);
  return wallAsUtc - off2;
}

/**
 * Converts a pulled Google Calendar event's `start`/`end` into CRM's local schedule representation
 * in `timeZone` (`Asia/Jerusalem` / `TZ`), clamping timed durations to `[15, 720]` minutes.
 */
export function parseGoogleCalendarSchedule(
  event: Pick<GoogleCalendarRemoteEvent, "start" | "end">,
  timeZone: string,
  fallbackDurationMinutes: number,
): ParsedGoogleCalendarSchedule | null {
  const safeFallback = Math.min(720, Math.max(15, Math.round(fallbackDurationMinutes || 60)));
  const start = event.start;
  if (!start) return null;

  if (start.dateTime) {
    const startMs = Date.parse(start.dateTime);
    if (!Number.isFinite(startMs)) return null;
    const p = wallClockPartsInTz(startMs, timeZone);
    const event_date = `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
    const event_time = `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;

    let duration_minutes = safeFallback;
    if (event.end?.dateTime) {
      const endMs = Date.parse(event.end.dateTime);
      if (Number.isFinite(endMs) && endMs > startMs) {
        const diffMin = Math.round((endMs - startMs) / 60_000);
        duration_minutes = Math.min(720, Math.max(15, diffMin));
      }
    }
    return { event_date, event_time, duration_minutes };
  }

  if (start.date && /^\d{4}-\d{2}-\d{2}$/.test(start.date)) {
    return {
      event_date: start.date,
      event_time: null,
      duration_minutes: safeFallback,
    };
  }

  return null;
}

/** Formats an epoch timestamp as RFC3339 with the exact local UTC offset for `timeZone`. */
export function formatRfc3339InTz(epochMs: number, timeZone: string): string {
  const p = wallClockPartsInTz(epochMs, timeZone);
  const offsetMin = Math.round(getTimezoneOffsetMs(epochMs, timeZone) / 60_000);
  const sign = offsetMin >= 0 ? "+" : "-";
  const absMin = Math.abs(offsetMin);
  const offH = String(Math.floor(absMin / 60)).padStart(2, "0");
  const offM = String(absMin % 60).padStart(2, "0");
  const yyyy = String(p.year).padStart(4, "0");
  const mo = String(p.month).padStart(2, "0");
  const dd = String(p.day).padStart(2, "0");
  const hh = String(p.hour).padStart(2, "0");
  const mi = String(p.minute).padStart(2, "0");
  const ss = String(p.second).padStart(2, "0");
  return `${yyyy}-${mo}-${dd}T${hh}:${mi}:${ss}${sign}${offH}:${offM}`;
}

export function buildGoogleCalendarEventBody(input: GoogleCalendarEventInput): Record<string, unknown> {
  const hasTime = Boolean(input.eventTime && /^\d{2}:\d{2}$/.test(input.eventTime));
  let start: Record<string, string>;
  let end: Record<string, string>;

  if (hasTime && input.eventTime) {
    const startMs = localDateTimeToUtcMs(input.eventDate, input.eventTime, input.timeZone);
    const durationMin = Math.max(15, Math.round(input.durationMinutes || 60));
    const endMs = startMs + durationMin * 60_000;
    start = {
      dateTime: formatRfc3339InTz(startMs, input.timeZone),
      timeZone: input.timeZone,
    };
    end = {
      dateTime: formatRfc3339InTz(endMs, input.timeZone),
      timeZone: input.timeZone,
    };
  } else {
    start = { date: input.eventDate };
    end = { date: shiftIsoDate(input.eventDate, 1) };
  }

  return {
    summary: input.summary,
    location: input.location || undefined,
    description: input.description,
    status: "confirmed",
    start,
    end,
    ...(input.colorId ? { colorId: input.colorId } : {}),
    extendedProperties: {
      private: {
        crm_performance_id: String(input.performanceId),
        crm_event_kind: input.eventKind,
      },
    },
  };
}

export function buildCalendarEventInput(
  performance: Performance,
  cfg: RuntimeConfig,
  timeZone: string,
): GoogleCalendarEventInput {
  const eventKind = performance.event_kind === "lesson" ? "lesson" : "performance";
  const baseTitle = resolveEventTitle(performance, cfg);
  const customerName = performance.customer_name.trim();
  const customerOrg = (performance.customer_organization || "").trim();
  const customerLabel =
    customerOrg && customerOrg !== customerName ? `${customerName} (${customerOrg})` : customerName;
  const summary = customerLabel ? `${baseTitle} – ${customerLabel}` : baseTitle;

  const paidAmount = performance.paid_amount_ils ?? 0;
  const remainingAmount =
    performance.price_ils !== null && performance.price_ils !== undefined
      ? Math.max(0, Math.round((performance.price_ils - paidAmount) * 100) / 100)
      : null;
  const paymentStatusLabel =
    performance.payment_status === "paid"
      ? "שולם"
      : performance.payment_status === "partially_paid"
        ? remainingAmount !== null
          ? `שולם חלקית (שולם ₪${paidAmount.toLocaleString("he-IL")}, יתרה ₪${remainingAmount.toLocaleString("he-IL")})`
          : `שולם חלקית (שולם ₪${paidAmount.toLocaleString("he-IL")})`
        : "לא שולם";

  const lines: string[] = [
    `שירות: ${baseTitle}`,
    `לקוח: ${customerLabel}`,
  ];
  if (performance.customer_phone) {
    lines.push(`טלפון: ${performance.customer_phone}`);
  }
  if (performance.price_ils !== null && performance.price_ils !== undefined) {
    lines.push(`מחיר: ₪${performance.price_ils.toLocaleString("he-IL")}`);
  }
  lines.push(`תשלום: ${paymentStatusLabel}`);
  if (performance.notes && performance.notes.trim()) {
    lines.push(`הערות: ${performance.notes.trim()}`);
  }
  lines.push("", "סונכרן אוטומטית מה-CRM");

  return {
    performanceId: performance.id,
    eventKind,
    summary,
    location: (performance.location || "").trim(),
    description: lines.join("\n"),
    eventDate: performance.event_date,
    eventTime: performance.event_time,
    durationMinutes: performance.duration_minutes || 60,
    timeZone,
    // Google Calendar palette: "5" (Banana) for all synced CRM events.
    colorId: "5",
  };
}

function formatGoogleCalendarHttpError(
  status: number,
  body: string,
  calendarId: string,
  serviceAccountEmail: string,
): string {
  const detail = extractGoogleErrorDetail(body);
  if (
    detail &&
    (/webhookUrlUnauthorized/i.test(detail) || /Unauthorized WebHook callback channel/i.test(detail))
  ) {
    return `כתובת ה-Webhook של Google Calendar אינה מאומתת (HTTP ${status}): יש לאמת את הדומיין ב-Google Search Console ולהוסיף אותו תחת APIs & Services → Domain verification בפרויקט ה-GCP (${detail})`;
  }
  if (status === 403) {
    return `אין הרשאת עריכה ליומן Google (${calendarId}, HTTP 403). יש לשתף את היומן בהרשאת "ביצוע שינויים באירועים" עם ${serviceAccountEmail} ולוודא ש-Google Calendar API מופעל`;
  }
  if (status === 404) {
    return `יומן Google (${calendarId}) לא נמצא (HTTP 404). יש לבדוק את GOOGLE_CALENDAR_ID ולוודא שהיומן שותף עם ${serviceAccountEmail}`;
  }
  if (status === 429) {
    return "חריגה זמנית ממכסת הקריאות של Google Calendar (HTTP 429) – יש לנסות שוב בעוד דקה";
  }
  if (status === 401) {
    return `אימות Google Calendar נכשל (HTTP 401) – יש לבדוק את GOOGLE_SERVICE_ACCOUNT_JSON_B64 (${detail || "unauthorized"})`;
  }
  return detail
    ? `שגיאת Google Calendar (HTTP ${status}): ${detail}`
    : `שגיאת Google Calendar (HTTP ${status})`;
}

export class NoopGoogleCalendarClient implements GoogleCalendarClient {
  readonly enabled = false;
  readonly calendarId = "";
  readonly webhookUrl = null;
  async upsertEvent(): Promise<string> {
    return "";
  }
  async deleteEvent(): Promise<void> {}
  async listChanges(): Promise<GoogleCalendarListChangesResult> {
    return { items: [], nextSyncToken: null };
  }
  async watchEvents(input: GoogleCalendarWatchInput): Promise<GoogleCalendarWatchResponse> {
    return { channelId: input.channelId, resourceId: "", expirationMs: input.expirationMs };
  }
  async stopChannel(): Promise<void> {}
}

export class GoogleCalendarApiClient implements GoogleCalendarClient {
  readonly enabled = true;
  readonly calendarId: string;
  readonly webhookUrl: string | null;
  private readonly sa: ServiceAccountKey;
  private readonly tokenProvider: GoogleServiceAccountTokenProvider;
  private readonly fetchImpl: typeof fetch;

  constructor(cfg: GoogleCalendarConfig, fetchImpl: typeof fetch = fetch) {
    this.calendarId = cfg.calendarId;
    this.webhookUrl = cfg.webhookUrl?.trim() || null;
    this.tokenProvider = new GoogleServiceAccountTokenProvider(
      cfg.serviceAccountRaw,
      CALENDAR_SCOPE,
      fetchImpl,
    );
    this.sa = this.tokenProvider.serviceAccount;
    this.fetchImpl = fetchImpl;
  }

  private eventsBaseUrl(): string {
    return `${CALENDAR_BASE}/${encodeURIComponent(this.calendarId)}/events`;
  }

  private async requestUrl(url: string, init: RequestInit = {}): Promise<Response> {
    const token = await this.tokenProvider.getAccessToken();
    try {
      return await this.fetchImpl(url, {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          ...(init.headers ?? {}),
        },
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new Error(
        `לא ניתן להתחבר ל-Google Calendar (שגיאת רשת או פסק זמן): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async requestRaw(pathSuffix: string, init: RequestInit = {}): Promise<Response> {
    return this.requestUrl(`${this.eventsBaseUrl()}${pathSuffix}`, init);
  }

  private async findExistingEventIdByPerformanceId(performanceId: number): Promise<string | null> {
    const params = new URLSearchParams({
      privateExtendedProperty: `crm_performance_id=${performanceId}`,
      maxResults: "1",
      showDeleted: "false",
    });
    const resp = await this.requestRaw(`?${params.toString()}`, { method: "GET" });
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      throw new Error(
        formatGoogleCalendarHttpError(resp.status, body, this.calendarId, this.sa.client_email),
      );
    }
    const data = (await resp.json().catch(() => ({}))) as {
      items?: Array<{ id?: string; status?: string }>;
    };
    const found = (data.items ?? []).find((item) => item.id && item.status !== "cancelled");
    return found?.id ?? null;
  }

  private async createEvent(body: Record<string, unknown>): Promise<string> {
    const resp = await this.requestRaw("", {
      method: "POST",
      body: JSON.stringify(body),
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      throw new Error(
        formatGoogleCalendarHttpError(resp.status, text, this.calendarId, this.sa.client_email),
      );
    }
    const created = (await resp.json().catch(() => ({}))) as { id?: string };
    if (!created.id) {
      throw new Error("Google Calendar החזיר תגובה ללא מזהה אירוע");
    }
    return created.id;
  }

  async upsertEvent(existingEventId: string | null, input: GoogleCalendarEventInput): Promise<string> {
    const body = buildGoogleCalendarEventBody(input);
    let targetEventId = existingEventId?.trim() || null;

    // Deduplicate against Google Calendar when our DB has no saved event ID yet
    // (protects against retries after partial network failures).
    if (!targetEventId) {
      targetEventId = await this.findExistingEventIdByPerformanceId(input.performanceId);
    }

    if (targetEventId) {
      const resp = await this.requestRaw(`/${encodeURIComponent(targetEventId)}`, {
        method: "PUT",
        body: JSON.stringify(body),
      });
      if (resp.ok) {
        const updated = (await resp.json().catch(() => ({}))) as { id?: string };
        return updated.id || targetEventId;
      }
      // If the event was manually deleted/purged in Google Calendar, self-heal by recreating it.
      if (resp.status !== 404 && resp.status !== 410) {
        const text = await resp.text().catch(() => "");
        throw new Error(
          formatGoogleCalendarHttpError(resp.status, text, this.calendarId, this.sa.client_email),
        );
      }
    }

    return this.createEvent(body);
  }

  async deleteEvent(eventId: string): Promise<void> {
    const cleanId = eventId.trim();
    if (!cleanId) return;
    const resp = await this.requestRaw(`/${encodeURIComponent(cleanId)}`, {
      method: "DELETE",
    });
    // 204/200 = deleted; 404/410 = already deleted (idempotent).
    if (resp.ok || resp.status === 404 || resp.status === 410) {
      return;
    }
    const text = await resp.text().catch(() => "");
    throw new Error(
      formatGoogleCalendarHttpError(resp.status, text, this.calendarId, this.sa.client_email),
    );
  }

  async listChanges(syncToken: string | null): Promise<GoogleCalendarListChangesResult> {
    const items: GoogleCalendarRemoteEvent[] = [];
    let pageToken: string | undefined;
    let nextSyncToken: string | null = null;
    // Cap page iterations as a defensive guard against malformed pagination loops.
    const MAX_PAGES = 50;

    for (let page = 0; page < MAX_PAGES; page += 1) {
      const params = new URLSearchParams({
        showDeleted: "true",
        singleEvents: "false",
        maxResults: "250",
      });
      if (syncToken) {
        params.set("syncToken", syncToken);
      }
      if (pageToken) {
        params.set("pageToken", pageToken);
      }

      const resp = await this.requestRaw(`?${params.toString()}`, { method: "GET" });
      if (resp.status === 410 && syncToken) {
        throw new GoogleCalendarSyncTokenExpiredError();
      }
      if (!resp.ok) {
        const text = await resp.text().catch(() => "");
        throw new Error(
          formatGoogleCalendarHttpError(resp.status, text, this.calendarId, this.sa.client_email),
        );
      }

      const data = (await resp.json().catch(() => ({}))) as {
        items?: Array<{
          id?: string;
          status?: string;
          updated?: string;
          created?: string;
          summary?: string;
          description?: string;
          location?: string;
          colorId?: string;
          recurrence?: string[];
          recurringEventId?: string;
          attendees?: Array<{ email?: string; displayName?: string; self?: boolean }>;
          start?: { date?: string; dateTime?: string; timeZone?: string };
          end?: { date?: string; dateTime?: string; timeZone?: string };
          extendedProperties?: { private?: Record<string, string> };
        }>;
        nextPageToken?: string;
        nextSyncToken?: string;
      };

      for (const raw of data.items ?? []) {
        if (!raw.id) continue;
        const rawPerfId = raw.extendedProperties?.private?.crm_performance_id;
        const parsedPerfId = rawPerfId ? Number.parseInt(rawPerfId, 10) : Number.NaN;
        const attendees = Array.isArray(raw.attendees)
          ? raw.attendees
              .filter((a) => !a.self && (a.email || a.displayName))
              .slice(0, 10)
              .map((a) => ({
                ...(a.email ? { email: a.email.trim().slice(0, 255) } : {}),
                ...(a.displayName ? { displayName: a.displayName.trim().slice(0, 255) } : {}),
              }))
          : undefined;
        items.push({
          id: raw.id,
          status: raw.status ?? "confirmed",
          updated: raw.updated ?? null,
          created: raw.created ?? null,
          summary: (raw.summary ?? "").trim().slice(0, 500),
          description: (raw.description ?? "").trim().slice(0, 5000),
          location: (raw.location ?? "").trim().slice(0, 255),
          colorId: raw.colorId ?? null,
          recurrence: Array.isArray(raw.recurrence) && raw.recurrence.length > 0 ? raw.recurrence : null,
          recurringEventId: raw.recurringEventId ? raw.recurringEventId.trim() : null,
          ...(attendees && attendees.length > 0 ? { attendees } : {}),
          start: raw.start ?? null,
          end: raw.end ?? null,
          crmPerformanceId: Number.isInteger(parsedPerfId) && parsedPerfId > 0 ? parsedPerfId : null,
        });
      }

      if (data.nextSyncToken) {
        nextSyncToken = data.nextSyncToken;
      }
      if (!data.nextPageToken) {
        break;
      }
      pageToken = data.nextPageToken;
    }

    return { items, nextSyncToken };
  }

  async watchEvents(input: GoogleCalendarWatchInput): Promise<GoogleCalendarWatchResponse> {
    const resp = await this.requestRaw("/watch", {
      method: "POST",
      body: JSON.stringify({
        id: input.channelId,
        type: "web_hook",
        address: input.address,
        token: input.token,
        expiration: String(Math.floor(input.expirationMs)),
      }),
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      throw new Error(
        formatGoogleCalendarHttpError(resp.status, text, this.calendarId, this.sa.client_email),
      );
    }
    const data = (await resp.json().catch(() => ({}))) as {
      id?: string;
      resourceId?: string;
      expiration?: string | number;
    };
    const resourceId = data.resourceId?.trim();
    if (!resourceId) {
      throw new Error("Google Calendar watch החזיר תגובה ללא resourceId");
    }
    const parsedExp =
      data.expiration !== undefined && data.expiration !== null
        ? Number(data.expiration)
        : Number.NaN;
    const expirationMs = Number.isFinite(parsedExp) && parsedExp > 0 ? parsedExp : input.expirationMs;
    return {
      channelId: data.id?.trim() || input.channelId,
      resourceId,
      expirationMs,
    };
  }

  async stopChannel(channelId: string, resourceId: string): Promise<void> {
    const cleanId = channelId.trim();
    const cleanResourceId = resourceId.trim();
    if (!cleanId || !cleanResourceId) return;
    const resp = await this.requestUrl(`${CALENDAR_API_ROOT}/channels/stop`, {
      method: "POST",
      body: JSON.stringify({
        id: cleanId,
        resourceId: cleanResourceId,
      }),
    });
    // 204/200 = stopped; 404/410 = already expired or stopped (idempotent).
    if (resp.ok || resp.status === 404 || resp.status === 410) {
      return;
    }
    const text = await resp.text().catch(() => "");
    throw new Error(
      formatGoogleCalendarHttpError(resp.status, text, this.calendarId, this.sa.client_email),
    );
  }
}

export function createGoogleCalendarClient(
  cfg: GoogleCalendarConfig | null,
  fetchImpl?: typeof fetch,
): GoogleCalendarClient {
  if (!cfg) return new NoopGoogleCalendarClient();
  try {
    return new GoogleCalendarApiClient(cfg, fetchImpl);
  } catch (err) {
    console.error("[calendar] disabled due to invalid configuration:", err);
    return new NoopGoogleCalendarClient();
  }
}
