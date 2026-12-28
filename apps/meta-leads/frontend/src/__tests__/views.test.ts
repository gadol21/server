import { describe, expect, it } from "vitest";
import {
  ALL_STAGE,
  DEFAULT_STAGE_ID,
  crmNewCustomerUrl,
  defaultStageFilter,
  leadView,
  normalizeIsraeliPhone,
  resolveStageFilter,
} from "../views";
import type { Lead, Stage } from "../types";

const STAGES: Stage[] = [
  { id: "intake", name: "Intake", color: "blue" },
  { id: "qualified", name: "Qualified", color: "amber" },
  { id: "converted", name: "Converted", color: "green" },
];

const SAMPLE_LEAD: Lead = {
  id: "lead-42",
  title: "נועה כהן",
  created_time: "2026-12-20T10:00:00Z",
  received_at: "2026-12-20T10:00:05Z",
  source: "webhook",
  platform: "ig",
  form_name: "שיעורי פיתוח קול",
  campaign_name: "חורף 2026",
  fields: [
    { name: "full_name", label: "Full name", value: "נועה כהן" },
    { name: "phone_number", label: "Phone number", value: "+972521234567" },
    { name: "email", label: "Email", value: "noa@example.com" },
    { name: "city", label: "City", value: "תל אביב" },
    { name: "experience", label: "ניסיון קודם", value: "שרה במקהלה" },
  ],
};

describe("stage filter defaults", () => {
  it("defaults to intake when present, falling back to first stage or all", () => {
    expect(defaultStageFilter(STAGES)).toBe(DEFAULT_STAGE_ID);
    expect(defaultStageFilter([STAGES[1]!, STAGES[0]!])).toBe(DEFAULT_STAGE_ID);
    expect(defaultStageFilter([{ id: "new_lead", name: "New", color: "blue" }])).toBe("new_lead");
    expect(defaultStageFilter([])).toBe(ALL_STAGE);
  });

  it("resolves missing or unknown stage params to the default stage while preserving explicit all", () => {
    expect(resolveStageFilter(null, STAGES)).toBe(DEFAULT_STAGE_ID);
    expect(resolveStageFilter(undefined, STAGES)).toBe(DEFAULT_STAGE_ID);
    expect(resolveStageFilter("", STAGES)).toBe(DEFAULT_STAGE_ID);
    expect(resolveStageFilter("deleted-stage", STAGES)).toBe(DEFAULT_STAGE_ID);
    expect(resolveStageFilter(ALL_STAGE, STAGES)).toBe(ALL_STAGE);
    expect(resolveStageFilter("qualified", STAGES)).toBe("qualified");
  });
});

describe("normalizeIsraeliPhone", () => {
  it("converts +972, 00972, and 972 Israeli numbers to local 0-prefixed format", () => {
    expect(normalizeIsraeliPhone("+972541234567")).toBe("0541234567");
    expect(normalizeIsraeliPhone("+972 54-123-4567")).toBe("0541234567");
    expect(normalizeIsraeliPhone("+972 (0)54-123-4567")).toBe("0541234567");
    expect(normalizeIsraeliPhone("00972541234567")).toBe("0541234567");
    expect(normalizeIsraeliPhone("972541234567")).toBe("0541234567");
    expect(normalizeIsraeliPhone("+97231234567")).toBe("031234567");
  });

  it("leaves already-local and non-Israeli numbers unchanged", () => {
    expect(normalizeIsraeliPhone("050-1112222")).toBe("050-1112222");
    expect(normalizeIsraeliPhone("0541234567")).toBe("0541234567");
    expect(normalizeIsraeliPhone("+1 555-123-4567")).toBe("+1 555-123-4567");
    expect(normalizeIsraeliPhone("+972 54")).toBe("+972 54");
    expect(normalizeIsraeliPhone("")).toBe("");
  });
});

describe("crmNewCustomerUrl & leadView CRM button", () => {
  it("builds a prefilled CRM new-customer URL marked as vocal student with normalized Israeli phone", () => {
    const href = crmNewCustomerUrl("https://crm.example.com/", SAMPLE_LEAD);
    expect(href).not.toBeNull();
    const parsed = new URL(href!);
    expect(parsed.origin).toBe("https://crm.example.com");
    expect(parsed.searchParams.get("action")).toBe("new-customer");
    expect(parsed.searchParams.get("vocal_student")).toBe("1");
    expect(parsed.searchParams.get("full_name")).toBe("נועה כהן");
    expect(parsed.searchParams.get("phone")).toBe("0521234567");
    expect(parsed.searchParams.get("email")).toBe("noa@example.com");
    expect(parsed.searchParams.get("city")).toBe("תל אביב");
    const notes = parsed.searchParams.get("notes") ?? "";
    expect(notes).toContain("ליד מ-Instagram");
    expect(notes).toContain("שיעורי פיתוח קול");
    expect(notes).toContain("חורף 2026");
    expect(notes).toContain("ניסיון קודם: שרה במקהלה");
    // Structured fields should not be duplicated inside notes
    expect(notes).not.toContain("+972521234567");
    expect(notes).not.toContain("0521234567");
    expect(notes).not.toContain("noa@example.com");
  });

  it("combines first_name and last_name and avoids using phone/email/fallback title as full_name", () => {
    const splitNameLead: Lead = {
      ...SAMPLE_LEAD,
      title: "דני לוי",
      fields: [
        { name: "first_name", label: "First name", value: "דני" },
        { name: "last_name", label: "Last name", value: "לוי" },
        { name: "work_phone_number", label: "Work phone", value: "050-1112222" },
      ],
    };
    const u1 = new URL(crmNewCustomerUrl("https://crm.example.com", splitNameLead)!);
    expect(u1.searchParams.get("full_name")).toBe("דני לוי");
    expect(u1.searchParams.get("phone")).toBe("050-1112222");

    const phoneOnlyLead: Lead = {
      ...SAMPLE_LEAD,
      title: "+972541112222",
      fields: [{ name: "phone_number", label: "Phone", value: "+972541112222" }],
    };
    const u2 = new URL(crmNewCustomerUrl("https://crm.example.com", phoneOnlyLead)!);
    expect(u2.searchParams.get("full_name")).toBeNull();
    expect(u2.searchParams.get("phone")).toBe("0541112222");
  });

  it("rejects empty or non-http(s) CRM URLs", () => {
    expect(crmNewCustomerUrl(null, SAMPLE_LEAD)).toBeNull();
    expect(crmNewCustomerUrl("", SAMPLE_LEAD)).toBeNull();
    expect(crmNewCustomerUrl("javascript:alert(1)", SAMPLE_LEAD)).toBeNull();
    expect(crmNewCustomerUrl("not a url", SAMPLE_LEAD)).toBeNull();
  });

  it("renders Add to CRM button in leadView only when a valid CRM URL is provided", () => {
    const withCrm = leadView(SAMPLE_LEAD, [], STAGES, false, 10, "https://crm.example.com");
    expect(withCrm).toContain('id="add-to-crm-btn"');
    expect(withCrm).toContain('target="_blank" rel="noopener noreferrer"');
    expect(withCrm).toContain("action=new-customer");
    expect(withCrm).toContain("vocal_student=1");
    expect(withCrm).toContain("phone=0521234567");

    const withoutCrm = leadView(SAMPLE_LEAD, [], STAGES, false, 10, null);
    expect(withoutCrm).not.toContain('id="add-to-crm-btn"');
  });
});
