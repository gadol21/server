import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { mapWithConcurrency } from "../src/server/service.js";

describe("mapWithConcurrency", () => {
  it("returns empty array for empty input", async () => {
    const out = await mapWithConcurrency([], 4, async (x) => x);
    assert.deepEqual(out, []);
  });

  it("preserves order and caps in-flight concurrency", async () => {
    let active = 0;
    let maxActive = 0;
    const items = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

    const out = await mapWithConcurrency(items, 3, async (item) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, item % 2 === 0 ? 5 : 15));
      active -= 1;
      return item * 10;
    });

    assert.equal(maxActive, 3);
    assert.deepEqual(out, [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  });

  it("clamps non-positive concurrency to 1", async () => {
    let active = 0;
    let maxActive = 0;
    const out = await mapWithConcurrency([1, 2, 3], 0, async (item) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return item + 1;
    });
    assert.equal(maxActive, 1);
    assert.deepEqual(out, [2, 3, 4]);
  });
});
