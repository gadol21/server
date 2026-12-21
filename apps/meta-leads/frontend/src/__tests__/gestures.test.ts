import { describe, expect, it } from "vitest";
import {
  PULL_LOCK_SLOP,
  classifyPullGesture,
  hasHorizontalScrollAncestor,
  type ScrollableElementLike,
} from "../gestures";

describe("classifyPullGesture", () => {
  it("stays pending until movement reaches the slop threshold", () => {
    expect(classifyPullGesture(0, 0)).toBe("pending");
    expect(classifyPullGesture(3, 5)).toBe("pending");
    expect(classifyPullGesture(-(PULL_LOCK_SLOP - 1), PULL_LOCK_SLOP - 1)).toBe("pending");
  });

  it("ignores horizontal, diagonal, and upward swipes so native scrolling wins", () => {
    expect(classifyPullGesture(12, 0)).toBe("ignore");
    expect(classifyPullGesture(-20, 0)).toBe("ignore");
    expect(classifyPullGesture(20, 4)).toBe("ignore");
    expect(classifyPullGesture(-15, 8)).toBe("ignore");
    expect(classifyPullGesture(10, 10)).toBe("ignore");
    expect(classifyPullGesture(10, 15)).toBe("ignore");
    expect(classifyPullGesture(0, -12)).toBe("ignore");
    expect(classifyPullGesture(2, -10)).toBe("ignore");
  });

  it("locks into pull-to-refresh only on predominantly downward drags", () => {
    expect(classifyPullGesture(0, PULL_LOCK_SLOP)).toBe("pull");
    expect(classifyPullGesture(2, 12)).toBe("pull");
    expect(classifyPullGesture(-4, 15)).toBe("pull");
  });
});

describe("hasHorizontalScrollAncestor", () => {
  const makeNode = (
    scrollWidth: number,
    clientWidth: number,
    parentElement: ScrollableElementLike | null = null,
    scrollable = false,
  ): ScrollableElementLike & { scrollable: boolean } => ({
    scrollWidth,
    clientWidth,
    parentElement,
    scrollable,
  });

  it("detects an overflowing horizontally scrollable ancestor", () => {
    const body = makeNode(1000, 400, null, true);
    const strip = makeNode(600, 360, body, true);
    const chip = makeNode(90, 90, strip, false);
    const label = makeNode(60, 60, chip, false);

    expect(
      hasHorizontalScrollAncestor(label, (el) => (el as typeof strip).scrollable, body),
    ).toBe(true);
  });

  it("ignores non-overflowing or non-scrollable ancestors and stops at body", () => {
    const body = makeNode(1000, 400, null, true);
    const nonOverflowingStrip = makeNode(361, 360, body, true);
    const hiddenOverflow = makeNode(600, 360, nonOverflowingStrip, false);
    const chip = makeNode(90, 90, hiddenOverflow, false);

    expect(
      hasHorizontalScrollAncestor(chip, (el) => (el as typeof body).scrollable, body),
    ).toBe(false);
    expect(hasHorizontalScrollAncestor(null, () => true, body)).toBe(false);
  });
});
