import { describe, expect, it } from "vitest";

import { PAGE_TURN, pageTurnProgress } from "$lib/review/page-curl";

describe("page curl", () => {
  it("exports the approved page turn parameters", () => {
    expect(PAGE_TURN).toStrictEqual({
      durationMs: 1100,
      cameraDistanceFactor: 1.9,
      lag: 0.46,
      belly: 1.0,
      shadow: 0.38,
      highlight: 0.18,
    });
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
