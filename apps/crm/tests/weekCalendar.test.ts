import { describe, expect, it } from "vitest";
import type { Performance } from "../src/shared/types.js";
import {
  buildWeekDays,
  fmtWeekRangeHebrew,
  formatDurationHebrew,
  formatMinutesToHHMM,
  formatTimeRange,
  isValidIsoDate,
  parseTimeToMinutes,
  shiftDaysIso,
  startOfWeekSundayIso,
} from "../src/client/dateUtils.js";
import {
  CALENDAR_EVENT_TONE_META,
  getCalendarEventTone,
  getCalendarEventToneClass,
} from "../src/client/performanceLabels.js";
import {
  computeInitialScrollHour,
  DEFAULT_WEEK_SCROLL_HOUR,
  layoutDayEvents,
  MIN_EVENT_VISUAL_MINUTES,
  offsetPxToSnappedTime,
} from "../src/client/weekCalendarUtils.js";

function makePerf(overrides: Partial<Performance> & { id: number }): Performance {
  return {
    customer_id: 1,
    customer_name: "נועה אלון",
    customer_organization: "",
    customer_phone: "050-1111111",
    product_key: "vocal_lesson",
    event_kind: "lesson",
    event_date: "2026-12-23",
    event_time: "16:00",
    duration_minutes: 45,
    location: "סטודיו",
    price_ils: 200,
    status: "scheduled",
    notes: "",
    google_event_id: null,
    google_synced_at: null,
    reminder_sent_at: null,
    thank_you_sent_at: null,
    skip_automations: false,
    payment_status: "unpaid",
    payment_source: "none",
    created_at: "2026-12-01T10:00:00",
    updated_at: null,
    ...overrides,
  };
}

describe("weekly calendar date & time utilities", () => {
  it("computes Israeli Sunday-start weeks and shifts days across month/year boundaries cleanly", () => {
    // 2026-12-26 is Saturday -> Sunday of that week is 2026-12-20
    expect(startOfWeekSundayIso("2026-12-26")).toBe("2026-12-20");
    // Sunday stays itself
    expect(startOfWeekSundayIso("2026-12-20")).toBe("2026-12-20");
    // Wednesday 2026-12-23 -> Sunday 2026-12-20
    expect(startOfWeekSundayIso("2026-12-23")).toBe("2026-12-20");

    // Cross-year week starting Sunday 2026-12-27 -> ends Saturday 2027-01-02
    const crossYear = buildWeekDays("2026-12-29");
    expect(crossYear).toHaveLength(7);
    expect(crossYear[0]?.iso).toBe("2026-12-27");
    expect(crossYear[0]?.weekdayShort).toBe("א׳");
    expect(crossYear[6]?.iso).toBe("2027-01-02");
    expect(crossYear[6]?.weekdayShort).toBe("ש׳");

    expect(shiftDaysIso("2026-12-27", 7)).toBe("2027-01-03");
    expect(shiftDaysIso("2027-01-03", -7)).toBe("2026-12-27");

    expect(isValidIsoDate("2026-12-26")).toBe(true);
    expect(isValidIsoDate("2026-02-30")).toBe(false);
    expect(isValidIsoDate("not-a-date")).toBe(false);
  });

  it("formats Hebrew week date ranges, time ranges, and durations", () => {
    const sameMonth = fmtWeekRangeHebrew("2026-12-20");
    expect(sameMonth).toContain("20");
    expect(sameMonth).toContain("26");
    expect(sameMonth).toContain("2026");

    expect(parseTimeToMinutes("00:00")).toBe(0);
    expect(parseTimeToMinutes("16:45")).toBe(16 * 60 + 45);
    expect(parseTimeToMinutes("23:59")).toBe(23 * 60 + 59);
    expect(parseTimeToMinutes("24:00")).toBeNull();
    expect(parseTimeToMinutes(null)).toBeNull();

    expect(formatMinutesToHHMM(0)).toBe("00:00");
    expect(formatMinutesToHHMM(16 * 60 + 45)).toBe("16:45");
    expect(formatMinutesToHHMM(24 * 60 + 15)).toBe("00:15");

    expect(formatTimeRange("16:00", 45)).toBe("16:00–16:45");
    expect(formatTimeRange("23:30", 45)).toBe("23:30–00:15");

    expect(formatDurationHebrew(45)).toBe("45 דק׳");
    expect(formatDurationHebrew(60)).toBe("שעה");
    expect(formatDurationHebrew(90)).toBe("שעה ו-30 דק׳");
    expect(formatDurationHebrew(120)).toBe("שעתיים");
    expect(formatDurationHebrew(195)).toBe("3 שעות ו-15 דק׳");
  });
});

describe("weekly calendar layout engine", () => {
  it("separates untimed events and lays out back-to-back lessons in full-width single columns", () => {
    const layout = layoutDayEvents([
      makePerf({ id: 1, event_time: null, customer_name: "ללא שעה" }),
      makePerf({ id: 2, event_time: "16:00", duration_minutes: 45, customer_name: "נועה" }),
      makePerf({ id: 3, event_time: "16:45", duration_minutes: 45, customer_name: "יעל" }),
    ]);

    expect(layout.untimed.map((p) => p.id)).toEqual([1]);
    expect(layout.timed).toHaveLength(2);
    expect(layout.timed[0]).toMatchObject({
      startMinutes: 960,
      endMinutes: 1005,
      visualEndMinutes: 1005,
      durationMinutes: 45,
      column: 0,
      totalColumns: 1,
      timeRangeLabel: "16:00–16:45",
      durationLabel: "45 דק׳",
    });
    expect(layout.timed[1]).toMatchObject({
      startMinutes: 1005,
      endMinutes: 1050,
      visualEndMinutes: 1050,
      durationMinutes: 45,
      column: 0,
      totalColumns: 1,
      timeRangeLabel: "16:45–17:30",
      durationLabel: "45 דק׳",
    });
  });

  it("packs overlapping events into side-by-side columns and reuses freed lanes within a cluster", () => {
    const layout = layoutDayEvents([
      makePerf({ id: 10, event_time: "16:00", duration_minutes: 60 }), // 16:00–17:00
      makePerf({ id: 11, event_time: "16:30", duration_minutes: 90 }), // 16:30–18:00 (overlaps 10 & 12)
      makePerf({ id: 12, event_time: "17:00", duration_minutes: 45 }), // 17:00–17:45 (reuses col 0)
      makePerf({ id: 13, event_time: "19:00", duration_minutes: 60 }), // separate cluster
    ]);

    const byId = new Map(layout.timed.map((e) => [e.performance.id, e]));
    expect(byId.get(10)).toMatchObject({ column: 0, totalColumns: 2 });
    expect(byId.get(11)).toMatchObject({ column: 1, totalColumns: 2 });
    expect(byId.get(12)).toMatchObject({ column: 0, totalColumns: 2 });
    expect(byId.get(13)).toMatchObject({ column: 0, totalColumns: 1 });
  });

  it("clamps late-night events to 24:00 visually and enforces minimum height for short slots", () => {
    const layout = layoutDayEvents([
      makePerf({ id: 20, event_time: "09:00", duration_minutes: 15 }),
      makePerf({ id: 21, event_time: "23:30", duration_minutes: 60 }),
    ]);

    const shortEv = layout.timed.find((e) => e.performance.id === 20)!;
    expect(shortEv.visualEndMinutes - shortEv.startMinutes).toBe(MIN_EVENT_VISUAL_MINUTES);
    expect(shortEv.timeRangeLabel).toBe("09:00–09:15");

    const lateEv = layout.timed.find((e) => e.performance.id === 21)!;
    expect(lateEv.visualEndMinutes).toBe(1440);
    expect(lateEv.timeRangeLabel).toBe("23:30–00:30");
  });

  it("computes sensible initial scroll hour and snaps vertical offsets to 30-minute slots", () => {
    expect(computeInitialScrollHour([])).toBe(DEFAULT_WEEK_SCROLL_HOUR);
    expect(
      computeInitialScrollHour([makePerf({ id: 1, event_time: "14:00" })]),
    ).toBe(DEFAULT_WEEK_SCROLL_HOUR);
    expect(
      computeInitialScrollHour([makePerf({ id: 2, event_time: "06:30" })]),
    ).toBe(5);
    expect(
      computeInitialScrollHour([makePerf({ id: 3, event_time: "00:15" })]),
    ).toBe(0);

    expect(offsetPxToSnappedTime(0)).toBe("00:00");
    expect(offsetPxToSnappedTime(16 * 60 + 10)).toBe("16:00");
    expect(offsetPxToSnappedTime(16 * 60 + 35)).toBe("16:30");
    expect(offsetPxToSnappedTime(9999)).toBe("23:30");
  });
});

describe("calendar event color tones", () => {
  const now = new Date(2026, 11, 23, 18, 0, 0); // 2026-12-23 18:00 local
  const todayIso = "2026-12-23";

  it("maps all 4 lifecycle x payment combinations plus canceled and partial payments", () => {
    const completedUnpaid = makePerf({
      id: 1,
      event_date: "2026-12-20",
      status: "scheduled", // auto-resolves to completed because it's in the past
      payment_status: "unpaid",
    });
    const completedPartial = makePerf({
      id: 2,
      event_date: "2026-12-23",
      event_time: "16:00",
      duration_minutes: 45, // ended at 16:45 < 18:00
      status: "scheduled",
      payment_status: "partially_paid",
    });
    const scheduledUnpaid = makePerf({
      id: 3,
      event_date: "2026-12-25",
      status: "scheduled",
      payment_status: "unpaid",
    });
    const scheduledPaid = makePerf({
      id: 4,
      event_date: "2026-12-23",
      event_time: "19:00", // upcoming today
      status: "scheduled",
      payment_status: "paid",
    });
    const completedPaid = makePerf({
      id: 5,
      event_date: "2026-12-21",
      status: "completed",
      payment_status: "paid",
    });
    const canceled = makePerf({
      id: 6,
      event_date: "2026-12-21",
      status: "canceled",
      payment_status: "unpaid",
    });

    expect(getCalendarEventTone(completedUnpaid, now, todayIso)).toBe("completed-unpaid");
    expect(getCalendarEventToneClass(completedUnpaid, now, todayIso)).toBe(
      CALENDAR_EVENT_TONE_META["completed-unpaid"].toneClass,
    );
    expect(getCalendarEventTone(completedPartial, now, todayIso)).toBe("completed-unpaid");
    expect(getCalendarEventTone(scheduledUnpaid, now, todayIso)).toBe("scheduled-unpaid");
    expect(getCalendarEventToneClass(scheduledUnpaid, now, todayIso)).toBe(
      "perf-cal-tone-scheduled-unpaid",
    );
    expect(getCalendarEventTone(scheduledPaid, now, todayIso)).toBe("scheduled-paid");
    expect(getCalendarEventToneClass(scheduledPaid, now, todayIso)).toBe(
      "perf-cal-tone-scheduled-paid",
    );
    expect(getCalendarEventTone(completedPaid, now, todayIso)).toBe("completed-paid");
    expect(getCalendarEventToneClass(completedPaid, now, todayIso)).toBe(
      "perf-cal-tone-completed-paid",
    );
    expect(getCalendarEventTone(canceled, now, todayIso)).toBe("canceled");
    expect(getCalendarEventToneClass(canceled, now, todayIso)).toBe("perf-cal-tone-canceled");
  });
});

