import { describe, expect, it } from "vitest";
import { ALL_STAGE, DEFAULT_STAGE_ID, defaultStageFilter, resolveStageFilter } from "../views";
import type { Stage } from "../types";

const STAGES: Stage[] = [
  { id: "intake", name: "Intake", color: "blue" },
  { id: "qualified", name: "Qualified", color: "amber" },
  { id: "converted", name: "Converted", color: "green" },
];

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
