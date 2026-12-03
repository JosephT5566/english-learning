import { describe, expect, it } from "vitest";
import { boldSegments, exampleSegments } from "$lib/review/presentation";
describe("context emphasis", () => {
  it("slices sorted, half-open code point offsets", () => {
    expect(
      boldSegments("📒 First, second.", [
        { start: 9, end: 15 },
        { start: 2, end: 7 },
      ]),
    ).toEqual([
      { text: "📒 ", bold: false },
      { text: "First", bold: true },
      { text: ", ", bold: false },
      { text: "second", bold: true },
      { text: ".", bold: false },
    ]);
  });
  it.each([
    [{ start: 0, end: 8 }],
    [{ start: 0.5, end: 2 }],
    [
      { start: 0, end: 3 },
      { start: 2, end: 4 },
    ],
  ])("preserves plain text for invalid ranges %j", (...spans) => {
    expect(boldSegments("hello", spans)).toEqual([
      { text: "hello", bold: false },
    ]);
  });
  it.each(["'", "’"])(
    "keeps %s between letters inside the word",
    (apostrophe) => {
      const text = `can${apostrophe}t you${apostrophe}can ${apostrophe}can${apostrophe} don't catch up café`;
      for (const term of ["can", "don't", "catch up", "café"]) {
        expect(
          exampleSegments(text, term)
            .filter((segment) => segment.bold)
            .map((segment) => segment.text),
        ).toEqual([term]);
      }
    },
  );
  it("matches literal whole terms ignoring case", () => {
    expect(
      exampleSegments("C++ and c++! XC++ c++x", "c++")
        .filter((s) => s.bold)
        .map((s) => s.text),
    ).toEqual(["C++", "c++"]);
    expect(exampleSegments("cathedral", "cat")).toEqual([
      { text: "cathedral", bold: false },
    ]);
  });
});
