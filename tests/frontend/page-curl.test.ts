import { describe, expect, it } from "vitest";

import {
  PAGE_TURN,
  pageTurnProgress,
  pageTurnVertexDelay,
} from "$lib/review/page-curl";

describe("page curl", () => {
  it("exports the approved page turn parameters", () => {
    expect(PAGE_TURN).toStrictEqual({
      durationMs: 1100,
      cameraDistanceFactor: 1.9,
      lag: 0.46,
      lagWeightX: 0.6,
      lagWeightY: 0.4,
      belly: 1.0,
      shadow: 0.38,
      highlight: 0.18,
    });
  });

  it("peels from the top-right corner toward the bottom-left", () => {
    const topRight = pageTurnVertexDelay(1, 0);
    const bottomRight = pageTurnVertexDelay(1, 1);
    const topLeft = pageTurnVertexDelay(0, 0);
    const midLeft = pageTurnVertexDelay(0, 0.5);
    const bottomLeft = pageTurnVertexDelay(0, 1);

    expect(topRight).toBe(0);
    expect(bottomRight).toBeGreaterThan(topRight);
    expect(topLeft).toBeGreaterThan(bottomRight);
    expect(midLeft).toBeGreaterThan(topLeft);
    expect(bottomLeft).toBeGreaterThan(midLeft);
    expect(bottomLeft).toBe(PAGE_TURN.lag);
  });

  it.each([
    [0.25, 0.2],
    [0.75, 0.8],
  ])("weights the delay at (%s, %s)", (nx, nyFromTop) => {
    const expected = ((1 - nx) * 0.6 + nyFromTop * 0.4) * PAGE_TURN.lag;
    expect(pageTurnVertexDelay(nx, nyFromTop)).toBeCloseTo(expected, 12);
  });

  it("clamps normalized coordinates to the sheet", () => {
    expect(pageTurnVertexDelay(1.2, -0.2)).toBe(0);
    expect(pageTurnVertexDelay(-0.2, 1.2)).toBe(PAGE_TURN.lag);
  });

  it.each([
    ["forward", 0, 1],
    ["reverse", 1, 0],
  ] as const)(
    "clamps %s progress at both endpoints",
    (direction, start, end) => {
      expect(pageTurnProgress(0, direction)).toBe(start);
      expect(pageTurnProgress(1, direction)).toBe(end);
      expect(pageTurnProgress(-0.25, direction)).toBe(start);
      expect(pageTurnProgress(1.25, direction)).toBe(end);
    },
  );

  it("eases out quickly with increasing forward and decreasing reverse progress", () => {
    expect(pageTurnProgress(0.25, "forward")).toBeGreaterThan(0.5);
    let previousForward = pageTurnProgress(0, "forward");
    let previousReverse = pageTurnProgress(0, "reverse");
    for (const t of [0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
      const forward = pageTurnProgress(t, "forward");
      const reverse = pageTurnProgress(t, "reverse");
      expect(forward).toBeCloseTo(1 - (1 - t) ** 3, 12);
      expect(reverse).toBeCloseTo(1 - forward, 12);
      expect(forward).toBeGreaterThan(previousForward);
      expect(reverse).toBeLessThan(previousReverse);
      previousForward = forward;
      previousReverse = reverse;
    }
  });
});
