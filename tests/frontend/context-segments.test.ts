import { describe, expect, it } from "vitest";
import type { ReviewContext } from "$lib/api/contracts";
import {
  boldSegments,
  contextFaces,
  creditLabel,
  exampleSegments,
  toOwnedStudyCard,
} from "$lib/review/presentation";
import { card, dialogueFor } from "./review-fixture";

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

type Credit = NonNullable<ReviewContext["content"]>["credit"];

describe("creditLabel", () => {
  const tv = { work_title: "Friends", kind: "tv" } satisfies Credit;
  const film = {
    work_title: "The Devil Wears Prada",
    kind: "film",
  } satisfies Credit;

  it.each<{ name: string; credit: Credit; expected: string | null }>([
    {
      name: "TV season and episode",
      credit: { ...tv, season: 2, episode: 14 },
      expected: "— Friends (S2E14)",
    },
    {
      name: "film year",
      credit: { ...film, year: 2006 },
      expected: "— The Devil Wears Prada (2006)",
    },
    {
      name: "film without a year",
      credit: film,
      expected: "— The Devil Wears Prada",
    },
    {
      name: "TV season only",
      credit: { ...tv, season: 2 },
      expected: "— Friends (S2)",
    },
    {
      name: "TV episode only",
      credit: { ...tv, episode: 14 },
      expected: "— Friends (E14)",
    },
    {
      name: "TV year only",
      credit: { ...tv, year: 1994 },
      expected: "— Friends (1994)",
    },
    {
      name: "surrounding title whitespace",
      credit: { ...tv, work_title: "  Friends \t" },
      expected: "— Friends",
    },
    {
      name: "whitespace-only title",
      credit: { ...tv, work_title: " \t " },
      expected: null,
    },
    { name: "empty title", credit: { ...tv, work_title: "" }, expected: null },
    { name: "undefined credit", credit: undefined, expected: null },
    { name: "null credit", credit: null, expected: null },
    {
      name: "non-finite and non-positive numbers",
      credit: { ...tv, season: Infinity, episode: 0, year: -1 },
      expected: "— Friends",
    },
    {
      name: "fractional numbers",
      credit: { ...tv, season: 2.5, episode: 14.2, year: 2005.5 },
      expected: "— Friends",
    },
    {
      name: "invalid episode alongside a valid season",
      credit: { ...tv, season: 2, episode: NaN },
      expected: "— Friends (S2)",
    },
  ])("formats $name", ({ credit, expected }) => {
    expect(creditLabel(credit)).toBe(expected);
  });
});

describe("contextFaces credit", () => {
  const credit = {
    work_title: "Friends",
    kind: "tv",
    season: 2,
    episode: 14,
  } satisfies Credit;
  const studyCard = toOwnedStudyCard(card);
  const sentences = dialogueFor(card.id, credit);
  const dialogue: ReviewContext = {
    ...sentences,
    source: "generated",
    kind: "dialogue",
    content: {
      turns: [
        { speaker: "A", text: "Ready?" },
        { speaker: "B", text: "Stay resilient." },
      ],
      target_spans: [],
      credit,
    },
  };

  it.each([
    dialogue,
    { ...sentences, source: "generated" as const },
    sentences,
  ])("includes the credit for $source $kind", (context) => {
    expect(contextFaces(studyCard, context)).toMatchObject({
      savedExample: false,
      credit: "— Friends (S2E14)",
    });
  });

  it("returns null credit for a scene without credit", () => {
    expect(contextFaces(studyCard, dialogueFor(card.id))).toMatchObject({
      savedExample: false,
      credit: null,
    });
  });

  it("returns null credit for a saved-example fallback even with incoming credit", () => {
    expect(
      contextFaces(studyCard, {
        ...sentences,
        content: { sentences: [" "], target_spans: [], credit },
      }),
    ).toMatchObject({
      savedExample: true,
      credit: null,
    });
  });
});
