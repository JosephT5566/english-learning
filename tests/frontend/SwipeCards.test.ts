import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SwipeCards from "$lib/components/SwipeCards.svelte";
import type { DueCard, ReviewContext } from "$lib/api/contracts";
import {
  toOwnedStudyCard,
  toPublicStudyCard,
  type StudyCard,
} from "$lib/review/presentation";

const card: DueCard = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  deck: {
    id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    title: "English",
    target_language: "en",
    explanation_language: "zh-TW",
    archived_at: null,
  },
  term: "resilient",
  meaning: "有復原力的",
  reading: null,
  pronunciation: "/rɪˈzɪliənt/",
  romanization: null,
  part_of_speech: "adjective",
  archived_at: null,
  version: 1,
  updated_at: "2026-09-10T00:00:00Z",
  target_language_definition: "able to recover quickly",
  example_sentence: "The service is resilient to retries.",
  example_translation: null,
  example_source: null,
  synonyms: ["robust"],
  antonyms: ["fragile"],
  part_of_speech_detail: null,
  note: null,
  supplementary_note: null,
  learned_on: "2026-09-01",
  created_at: "2026-09-01T00:00:00Z",
  tags: [
    { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", display_name: "backend" },
  ],
  review_state: {
    review_stage: 1,
    ease_factor: "2.50",
    interval_days: 0,
    last_reviewed_at: null,
    next_review_at: "2026-09-10T00:00:00Z",
    version: 7,
  },
};

describe("SwipeCards", () => {
  it("displays a preserved legacy part-of-speech label instead of canonical other", () => {
    const importedCard: DueCard = {
      ...card,
      part_of_speech: "other",
      part_of_speech_detail: "vocabulary",
      note: "informal",
    };

    render(SwipeCards, {
      props: { wordList: [toOwnedStudyCard(importedCard)] },
    });

    expect(screen.getByText("vocabulary", { exact: true })).toBeInTheDocument();
    expect(
      screen.queryByText("other", { exact: true }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("informal", { exact: true })).toBeInTheDocument();
  });

  it("requires a flip before answering and emits only content-level answer fields", async () => {
    const onAnswer = vi.fn();
    render(SwipeCards, {
      props: { wordList: [toOwnedStudyCard(card)], onAnswer },
    });
    expect(
      screen.queryByRole("button", { name: "Knew it" }),
    ).not.toBeInTheDocument();
    await fireEvent.click(
      screen.getByRole("button", { name: "Reveal meaning" }),
    );
    const yes = screen.getByRole("button", { name: "Knew it" });
    expect(yes).toBeEnabled();
    await fireEvent.click(yes);

    await waitFor(() =>
      expect(onAnswer).toHaveBeenCalledWith({
        cardId: card.id,
        decision: "yes",
      }),
    );
    expect(
      screen.getByText("You have reviewed all cards."),
    ).toBeInTheDocument();
  });

  it.each(["button", "Enter", " "])(
    "reveals once using %j",
    async (control) => {
      const onAnswer = vi.fn();
      const { container } = render(SwipeCards, {
        props: { wordList: [toOwnedStudyCard(card)], onAnswer },
      });
      const surface = container.querySelector<HTMLElement>(".swipe--card")!;
      const ratings = ["Forgot", "Hard", "Almost", "Knew it"];
      surface.focus();
      for (const key of ["1", "2", "3", "4"]) {
        await fireEvent.keyDown(surface, { key });
      }
      expect(onAnswer).not.toHaveBeenCalled();
      for (const name of ratings) {
        expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
      }
      if (control === "button") {
        await fireEvent.click(
          screen.getByRole("button", { name: "Reveal meaning" }),
        );
      } else {
        await fireEvent.keyDown(surface, { key: control });
      }
      expect(surface).toHaveFocus();
      expect(surface).toHaveAttribute("data-reveal", "css");
      expect(
        screen.queryByRole("button", { name: "Reveal meaning" }),
      ).not.toBeInTheDocument();
      for (const name of ratings) {
        expect(screen.getByRole("button", { name })).toBeEnabled();
      }
      expect(await fireEvent.keyDown(surface, { key: "Enter" })).toBe(true);
      expect(await fireEvent.keyDown(surface, { key: " " })).toBe(true);
      expect(surface).toHaveAccessibleName(`Answer card for ${card.term}`);
    },
  );

  it("keeps the question visible when the card face is clicked", async () => {
    const { container } = render(SwipeCards, {
      props: { wordList: [toOwnedStudyCard(card)] },
    });
    const surface = container.querySelector(".swipe--card")!;
    await fireEvent.click(container.querySelector(".card-front h2")!);
    expect(surface).toHaveAccessibleName(`Question card for ${card.term}`);
  });

  it("supports a complete keyboard review path with explicit guidance", async () => {
    const onAnswer = vi.fn();
    render(SwipeCards, {
      props: { wordList: [toOwnedStudyCard(card)], onAnswer },
    });
    const reviewCard = screen.getByRole("group", {
      name: `Question card for ${card.term}`,
    });

    expect(
      screen.getByText(/Reveal the answer with the Reveal meaning button/),
    ).toHaveClass("sr-only");
    reviewCard.focus();
    await fireEvent.keyDown(reviewCard, { key: "Enter" });
    expect(
      screen.getByText(
        /Choose how well you remembered it with the rating buttons/,
      ),
    ).toHaveClass("sr-only");

    await fireEvent.keyDown(reviewCard, { key: "2" });
    await waitFor(() =>
      expect(onAnswer).toHaveBeenCalledWith({
        cardId: card.id,
        decision: "no_a_bit",
      }),
    );
  });
});

const publicContent: StudyCard = {
  id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  targetLanguage: "ja",
  term: "続く",
  meaning: "continue",
  pronunciation: null,
  reading: "つづく",
  romanization: "tsuzuku",
  part_of_speech: "verb",
  part_of_speech_detail: null,
  target_language_definition: "to continue",
  example_sentence: "雨が続く。",
  example_translation: "The rain continues.",
  synonyms: [],
  antonyms: [],
};

describe("content-only review", () => {
  it.each([
    { key: "1", decision: "no" },
    { key: "2", decision: "no_a_bit" },
    { key: "3", decision: "yes_a_bit" },
    { key: "4", decision: "yes" },
  ])(
    "grades a public card with shortcut $key after flipping",
    async ({ key, decision }) => {
      const onAnswer = vi.fn();
      const onComplete = vi.fn();
      render(SwipeCards, {
        props: { wordList: [publicContent], onAnswer, onComplete },
      });
      const reviewCard = screen.getByRole("group", {
        name: "Question card for 続く",
      });
      expect(screen.getByText("つづく")).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Open supplementary info" }),
      ).not.toBeInTheDocument();
      await fireEvent.keyDown(reviewCard, { key });
      expect(onAnswer).not.toHaveBeenCalled();
      expect(onComplete).not.toHaveBeenCalled();
      await fireEvent.keyDown(reviewCard, { key: " " });
      await fireEvent.keyDown(reviewCard, { key });
      expect(onAnswer).toHaveBeenCalledExactlyOnceWith({
        cardId: publicContent.id,
        decision,
      });
      expect(onComplete).toHaveBeenCalledTimes(1);
      await fireEvent.keyDown(reviewCard, { key });
      expect(onAnswer).toHaveBeenCalledTimes(1);
      expect(onComplete).toHaveBeenCalledTimes(1);
    },
  );

  it("completes without an answer callback and starts a fresh cycle on remount", async () => {
    const onComplete = vi.fn();
    for (let batch = 0; batch < 2; batch += 1) {
      const { unmount } = render(SwipeCards, {
        props: { wordList: [publicContent], onComplete },
      });
      await fireEvent.click(
        screen.getByRole("button", { name: "Reveal meaning" }),
      );
      const knewIt = screen.getByRole("button", { name: "Knew it" });
      await fireEvent.click(knewIt);
      await fireEvent.click(knewIt);
      expect(onComplete).toHaveBeenCalledTimes(batch + 1);
      expect(
        screen.getByText("You have reviewed all cards."),
      ).toBeInTheDocument();
      unmount();
    }
  });

  it.each([
    { distance: 300, decision: "yes" },
    { distance: -300, decision: "no" },
  ])(
    "requires a flip for a $decision pointer gesture and ignores duplicate release",
    async ({ distance, decision }) => {
      const onAnswer = vi.fn();
      const onComplete = vi.fn();
      render(SwipeCards, {
        props: { wordList: [publicContent], onAnswer, onComplete },
      });
      const reviewCard = screen.getByRole("group", {
        name: "Question card for 続く",
      });
      const capture = vi.fn();
      Object.defineProperties(reviewCard, {
        setPointerCapture: { value: capture },
        hasPointerCapture: { value: () => true },
        releasePointerCapture: { value: vi.fn() },
      });
      async function pointer(type: string, clientX: number, clientY = 0) {
        const event = new MouseEvent(type, {
          bubbles: true,
          clientX,
          clientY,
        });
        Object.defineProperty(event, "pointerId", { value: 1 });
        await fireEvent(reviewCard, event);
      }
      await pointer("pointerdown", 0);
      await pointer("pointermove", distance);
      await pointer("pointerup", distance);
      expect(onAnswer).not.toHaveBeenCalled();
      expect(onComplete).not.toHaveBeenCalled();
      await fireEvent.keyDown(reviewCard, { key: "Enter" });
      await waitFor(() => expect(reviewCard).toHaveFocus());
      const selection = window.getSelection()!;
      const range = document.createRange();
      range.selectNodeContents(reviewCard.querySelector(".card-back h2")!);
      selection.removeAllRanges();
      selection.addRange(range);
      expect(selection.toString()).toBe(publicContent.meaning);
      try {
        await pointer("pointerdown", 0);
        await pointer("pointermove", distance);
        await pointer("pointerup", distance);
        expect(capture).not.toHaveBeenCalled();
        expect(onAnswer).not.toHaveBeenCalled();
      } finally {
        selection.removeAllRanges();
      }

      await pointer("pointerdown", 0);
      await pointer("pointermove", 2, 20);
      await pointer("pointermove", distance, 20);
      await pointer("pointerup", distance, 20);
      expect(capture).not.toHaveBeenCalled();
      expect(onAnswer).not.toHaveBeenCalled();

      await pointer("pointerdown", 0);
      expect(capture).not.toHaveBeenCalled();
      await pointer("pointermove", distance);
      expect(capture).toHaveBeenCalledOnce();
      await pointer("pointerup", distance);
      await pointer("pointerup", distance);
      expect(onAnswer).toHaveBeenCalledExactlyOnceWith({
        cardId: publicContent.id,
        decision,
      });
      expect(onComplete).toHaveBeenCalledTimes(1);
    },
  );

  it("does not complete an empty stack", () => {
    const onComplete = vi.fn();
    render(SwipeCards, { props: { wordList: [], onComplete } });
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("completes only after the final card", async () => {
    const onComplete = vi.fn();
    render(SwipeCards, {
      props: {
        wordList: [
          publicContent,
          { ...publicContent, id: card.id, term: "second" },
        ],
        onComplete,
      },
    });
    await fireEvent.click(
      screen.getByRole("button", { name: "Reveal meaning" }),
    );
    await fireEvent.click(screen.getByRole("button", { name: "Knew it" }));
    expect(onComplete).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        screen.getByRole("group", { name: "Question card for second" }),
      ).toBeVisible(),
    );
    await waitFor(
      async () => {
        await fireEvent.click(
          screen.getByRole("button", { name: "Reveal meaning" }),
        );
        expect(screen.getByRole("button", { name: "Knew it" })).toBeEnabled();
      },
      { timeout: 2000 },
    );
    await fireEvent.click(screen.getByRole("button", { name: "Knew it" }));
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("preserves private metadata while excluding command and owner state", () => {
    const study = toOwnedStudyCard({
      ...card,
      note: "informal",
      supplementary_note: "Private explanation",
    });
    expect(study).not.toHaveProperty("review_state");
    expect(study).not.toHaveProperty("deck");
    expect(study).not.toHaveProperty("version");
    expect(study.privateContext).toEqual({
      learned_on: card.learned_on,
      tags: card.tags,
      note: "informal",
      supplementary_note: "Private explanation",
    });
    render(SwipeCards, { props: { wordList: [study] } });
    expect(screen.getByText("backend")).toBeInTheDocument();
    expect(
      screen.getAllByText(
        new Date(card.learned_on!).toLocaleDateString("zh-TW"),
      ),
    ).toHaveLength(2);
    expect(screen.getByText("informal")).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Open supplementary info",
        hidden: true,
      }),
    ).toBeInTheDocument();
  });
});

describe("public content adapter", () => {
  it("projects approved content without private fields even when the source contains them", () => {
    const { targetLanguage, ...content } = publicContent;
    const study = toPublicStudyCard({
      ...content,
      target_language: targetLanguage,
      ...card,
    });
    expect(study.targetLanguage).toBe("ja");
    for (const key of [
      "deck",
      "review_state",
      "version",
      "note",
      "privateContext",
      "tags",
      "learned_on",
    ]) {
      expect(study).not.toHaveProperty(key);
    }
  });
});

it("keeps the revealed card viewable but blocks grading after session expiry", async () => {
  const onAnswer = vi.fn();
  const { container, rerender } = render(SwipeCards, {
    wordList: [toOwnedStudyCard(card)],
    onAnswer,
  });
  const surface = container.querySelector<HTMLElement>(".swipe--card")!;
  await fireEvent.click(screen.getByRole("button", { name: "Reveal meaning" }));
  const grade = screen.getByRole("button", { name: "Knew it" });
  expect(grade).toBeEnabled();
  await rerender({ answerDisabled: true });
  expect(grade).toBeDisabled();
  await fireEvent.keyDown(surface, { key: "4" });
  expect(onAnswer).not.toHaveBeenCalled();
  expect(surface).toHaveAccessibleName(`Answer card for ${card.term}`);
  expect(surface).not.toHaveAttribute("data-removed");
});

const dialogue = {
  card_id: card.id,
  kind: "dialogue",
  source: "generated",
  generated_on: null,
  fallback: null,
  content: {
    turns: [
      { speaker: "A", text: "Ready?" },
      { speaker: "B", text: "Stay resilient." },
    ],
    target_spans: [{ turn_index: 1, start: 5, end: 14 }],
  },
} satisfies ReviewContext;
function scene(
  context?: ReviewContext,
  overrides: Partial<StudyCard> = {},
  contextState: "ready" | "fallback" | "loading" = "fallback",
) {
  const view = render(SwipeCards, {
    contextual: true,
    contextState,
    wordList: [
      {
        ...toOwnedStudyCard(card),
        example_translation: "這個服務有韌性。",
        ...overrides,
      },
    ],
    contexts: context ? { [card.id]: context } : {},
  });
  return {
    ...view,
    front: view.container.querySelector(".card-front")!,
    back: view.container.querySelector(".card-back")!,
  };
}
describe("contextual faces", () => {
  it("keeps the default card DOM when contextual is false", async () => {
    const view = render(SwipeCards, { wordList: [toOwnedStudyCard(card)] });
    const before = view.container.innerHTML;
    expect(view.container.querySelector(".card-front h2")).toHaveTextContent(
      card.term,
    );
    expect(
      view.container.querySelector(".card-back .example"),
    ).toHaveTextContent(card.example_sentence!);
    await view.rerender({
      contextual: false,
      contexts: { [card.id]: dialogue },
    });
    expect(view.container.innerHTML).toBe(before);
  });
  it.each([
    { label: "without translation", content: dialogue.content },
    {
      label: "with stray translation",
      content: { ...dialogue.content, translation: "準備好了嗎？\n保持韌性。" },
    },
  ])(
    "flips a labelled dialogue $label to the saved answer",
    async ({ content }) => {
      const { front, back } = scene(
        {
          ...dialogue,
          content,
          generated_on: "2026-12-03",
        },
        {},
        "ready",
      );
      expect(front.querySelector("strong")).toHaveTextContent("resilient");
      expect(front.querySelector(".chips, .lesson-date")).toBeNull();
      expect(front).toHaveTextContent("AI-generated · 2026/12/3");
      expect(
        [...front.querySelectorAll(".bubble")].map((el) =>
          el.textContent?.trim(),
        ),
      ).toEqual(["A Ready?", "B Stay resilient."]);
      expect(
        screen.queryByRole("button", { name: "Knew it" }),
      ).not.toBeInTheDocument();
      await fireEvent.click(
        screen.getByRole("button", { name: "Reveal meaning" }),
      );
      expect(screen.getByRole("button", { name: "Knew it" })).toBeEnabled();
      expect(back.querySelector("h2")).toHaveTextContent(card.meaning);
      expect(back.querySelectorAll("h2")).toHaveLength(1);
      expect(back.querySelector("header")).toHaveTextContent(
        /^resilient\s*有復原力的$/,
      );
      expect(back.querySelector(".ipa")).toHaveTextContent(card.pronunciation!);
      expect(back.querySelector(".subtitle")).toHaveTextContent(
        card.target_language_definition!,
      );
      expect(back.querySelector(".example")).toHaveTextContent(
        card.example_sentence!,
      );
      expect(
        [...back.querySelectorAll(".chips .chip")].map((el) => el.textContent),
      ).toEqual(["adjective", "backend"]);
      const lessonDate = back.querySelector(".lesson-date");
      expect(lessonDate).not.toHaveClass("contextual-date");
      expect(lessonDate).toHaveTextContent(
        new Date(card.learned_on!).toLocaleDateString("zh-TW"),
      );
      expect(back.querySelector(".rows")).toHaveTextContent(
        /Syn.*robust.*Ant.*fragile/,
      );
      expect(back.querySelector(".bubble")).toBeNull();
      for (const translation of [
        "準備好了嗎？",
        "保持韌性。",
        "這個服務有韌性。",
      ]) {
        expect(back).not.toHaveTextContent(translation);
        expect(front).not.toHaveTextContent(translation);
      }
    },
  );
  it("labels cached content with no generation date", () => {
    const { front } = scene({ ...dialogue, source: "cached" }, {}, "ready");
    expect(front).toHaveTextContent(/AI-generated$/);
  });
  it.each(["loading", "fallback"] as const)(
    "omits stale attribution while %s",
    (state) => {
      const { front } = scene(
        { ...dialogue, generated_on: "2026-12-03" },
        {},
        state,
      );
      expect(front).not.toHaveTextContent(/AI-generated|2026\/12\/3/);
    },
  );
  it("keeps each speaker's first label throughout the dialogue", () => {
    const { front } = scene({
      ...dialogue,
      content: {
        turns: [
          { speaker: "Sam", text: "Ready?" },
          { speaker: "Sam", text: "Let's go." },
          { speaker: "Alex", text: "Okay." },
        ],
        target_spans: [],
      },
    });
    expect(
      [...front.querySelectorAll(".bubble span")].map((el) =>
        el.textContent.trim(),
      ),
    ).toEqual(["A", "A", "B"]);
  });
  it("renders sentence paragraphs and escapes markup", () => {
    const content = {
      sentences: ["Stay resilient.", "<img>"],
      target_spans: [{ sentence_index: 0, start: 5, end: 14 }],
      translation: "保持韌性。\n圖片",
    };
    const { front, back } = scene({ ...dialogue, kind: "sentences", content });
    expect(front.querySelector("strong")).toHaveTextContent("resilient");
    expect(front.querySelectorAll("p")[1]).toHaveTextContent("<img>");
    expect(front.querySelector("img, .bubble")).toBeNull();
    expect(back).not.toHaveTextContent(/保持韌性。|圖片/);
    expect(back.querySelector(".bubble")).toBeNull();
  });
  it.each([
    {
      ...dialogue,
      content: {
        ...dialogue.content,
        turns: ["Sam", "Alex", "Kim"].map((speaker) => ({
          speaker,
          text: "Hello.",
        })),
      },
    },
    {
      ...dialogue,
      kind: "sentences" as const,
      content: {
        sentences: Array(5).fill("Hello."),
        target_spans: [],
      },
    },
    ...(["dialogue", "sentences"] as const).map((kind) => ({
      ...dialogue,
      kind,
      content: { ...dialogue.content, sentences: ["Hello."] },
    })),
    undefined,
    { ...dialogue, kind: "unknown" } as unknown as ReviewContext,
    {
      ...dialogue,
      content: { turns: [null], target_spans: [] },
    } as unknown as ReviewContext,
  ])("uses the saved example for missing or malformed context", (context) => {
    const { front, back } = scene(context);
    expect(front.querySelector("strong")).toHaveTextContent("resilient");
    expect(front).toHaveTextContent(card.example_sentence!);
    expect(front).not.toHaveTextContent(
      "Using the example already on this card.",
    );
    expect(front.querySelector(".chips, .lesson-date")).toBeNull();
    expect(front).not.toHaveTextContent("AI-generated");
    expect(back).not.toHaveTextContent("這個服務有韌性。");
    expect(back.querySelector(".example")).toHaveTextContent(
      card.example_sentence!,
    );
    expect(back.querySelectorAll(".chips")).toHaveLength(2);
    expect(back).toHaveTextContent("robust");
  });
  it("shows the term without a saved example", () => {
    const { front, back } = scene(undefined, {
      example_sentence: null,
      example_translation: null,
    });
    expect(front.querySelector("h2")).toHaveTextContent(card.term);
    expect(front).not.toHaveTextContent("Using the example");
    expect(back.querySelector("h2")).toHaveTextContent(card.meaning);
  });
  it("keeps the saved example flippable during loading", async () => {
    const { front } = scene(undefined, {}, "loading");
    expect(front).toHaveTextContent("Preparing a new scene…");
    expect(front).not.toHaveTextContent(
      "You can flip the card while this loads.",
    );
    expect(front).not.toHaveTextContent("Using the example");
    await fireEvent.click(
      screen.getByRole("button", { name: "Reveal meaning" }),
    );
    expect(screen.getByRole("button", { name: "Knew it" })).toBeEnabled();
  });
  it("leaves an invalid target unbolded", () => {
    const { front } = scene({
      ...dialogue,
      kind: "sentences",
      content: {
        sentences: ["Stay resilient."],
        target_spans: [{ sentence_index: 0, start: -1, end: 14 }],
      },
    });
    expect(front).toHaveTextContent("Stay resilient.");
    expect(front.querySelector("strong")).toBeNull();
  });
});

it.each(["fallback", "ready"] as const)(
  "keeps the flipped example when loading settles to %s",
  async (state) => {
    const other = { ...toOwnedStudyCard(card), id: "other" };
    const { container, rerender } = render(SwipeCards, {
      contextual: true,
      wordList: [toOwnedStudyCard(card), other],
      contexts: { other: { ...dialogue, card_id: "other" } },
      contextState: { [card.id]: "loading", other: "ready" },
    });
    const fronts = container.querySelectorAll(".card-front");
    expect(fronts[0]).toHaveTextContent("Preparing a new scene");
    expect(fronts[0]).not.toHaveTextContent("AI-generated");
    expect(fronts[1]).toHaveTextContent("AI-generated");
    await fireEvent.click(
      screen.getByRole("button", { name: "Reveal meaning" }),
    );
    await rerender({ contexts: { [card.id]: dialogue }, contextState: state });
    expect(fronts[0]).toHaveTextContent(card.example_sentence!);
    expect(fronts[0]).not.toHaveTextContent("Preparing a new scene");
    expect(fronts[0]).not.toHaveTextContent("AI-generated");
  },
);

const pageTurnMocks = vi.hoisted(() => ({
  loadRasterizer: vi.fn(),
  loadRenderer: vi.fn(),
  snapshotFace: vi.fn(),
  playPageTurn: vi.fn(),
}));

vi.mock("$lib/review/rasterize", () => {
  pageTurnMocks.loadRasterizer();
  return { snapshotFace: pageTurnMocks.snapshotFace };
});

vi.mock("$lib/review/page-curl", () => {
  pageTurnMocks.loadRenderer();
  return { playPageTurn: pageTurnMocks.playPageTurn };
});

describe("SwipeCards page turn", () => {
  function setup({ pageTurn = true, reduced = false, webgl = true } = {}) {
    vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: reduced }));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => (webgl ? Object.create(null) : null),
    );
    const { container, unmount } = render(SwipeCards, {
      props: { wordList: [toOwnedStudyCard(card)], pageTurn },
    });
    return {
      container,
      unmount,
      front: container.querySelector(".card-front"),
      cardEl: screen.getByRole("group", {
        name: "Question card for resilient",
      }),
      revealButton: screen.getByRole("button", { name: "Reveal meaning" }),
    };
  }

  beforeEach(() => {
    vi.resetModules();
    vi.resetAllMocks();
    pageTurnMocks.snapshotFace.mockResolvedValue(
      document.createElement("canvas"),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    ["reduced motion", { reduced: true }, "instant"],
    ["WebGL unavailable", { webgl: false }, "instant"],
    ["guest review", { pageTurn: false }, "css"],
  ] as const)(
    "reveals without animation modules for %s",
    async (_, options, method) => {
      const { cardEl, revealButton } = setup(options);
      await fireEvent.click(revealButton);
      expect(screen.getByRole("button", { name: "Knew it" })).toBeEnabled();
      expect(cardEl).toHaveAttribute("data-reveal", method);
      expect(pageTurnMocks.loadRasterizer).not.toHaveBeenCalled();
      expect(pageTurnMocks.loadRenderer).not.toHaveBeenCalled();
    },
  );

  it("locks ratings and ignores repeat reveal until the page turn finishes", async () => {
    let finish = () => {};
    const promise = new Promise<void>((resolve) => {
      finish = resolve;
    });
    pageTurnMocks.playPageTurn.mockReturnValue(promise);
    const { cardEl, front, revealButton } = setup();
    const firstReveal = fireEvent.click(revealButton);
    await fireEvent.click(revealButton);
    await fireEvent.keyDown(cardEl, { key: "Enter" });
    await fireEvent.keyDown(cardEl, { key: " " });
    await firstReveal;
    await waitFor(() =>
      expect(pageTurnMocks.playPageTurn).toHaveBeenCalledOnce(),
    );
    expect(pageTurnMocks.snapshotFace).toHaveBeenCalledExactlyOnceWith(front);
    expect(pageTurnMocks.snapshotFace).toHaveBeenCalledBefore(
      pageTurnMocks.playPageTurn,
    );
    expect(cardEl).toHaveAttribute("data-turning", "true");
    expect(cardEl).toHaveClass("is-back");
    expect(cardEl.querySelector("canvas")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(revealButton).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "Knew it" }),
    ).not.toBeInTheDocument();

    finish();
    expect(
      await screen.findByRole("button", { name: "Knew it" }),
    ).toBeEnabled();
    expect(cardEl).toHaveAttribute("data-reveal", "page-turn");
    expect(cardEl).not.toHaveAttribute("data-turning");
    expect(cardEl.querySelector("canvas")).toBeNull();
    expect(cardEl).toHaveFocus();
  });

  it("does not pull focus back when the user moved elsewhere during the turn", async () => {
    let finish = () => {};
    pageTurnMocks.playPageTurn.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    const { cardEl, revealButton } = setup();
    const outside = document.createElement("button");
    document.body.append(outside);
    await fireEvent.click(revealButton);
    await waitFor(() =>
      expect(pageTurnMocks.playPageTurn).toHaveBeenCalledOnce(),
    );
    outside.focus();
    finish();
    await screen.findByRole("button", { name: "Knew it" });
    expect(cardEl).toHaveAttribute("data-reveal", "page-turn");
    expect(outside).toHaveFocus();
    outside.remove();
  });

  it("aborts the running turn on unmount", async () => {
    pageTurnMocks.playPageTurn.mockImplementation(
      (_canvas, _snapshot, options: { signal: AbortSignal }) =>
        new Promise<void>((_, reject) => {
          options.signal.addEventListener("abort", () =>
            reject(options.signal.reason),
          );
        }),
    );
    const { revealButton, unmount } = setup();
    await fireEvent.click(revealButton);
    await waitFor(() =>
      expect(pageTurnMocks.playPageTurn).toHaveBeenCalledOnce(),
    );
    const signal = pageTurnMocks.playPageTurn.mock.calls[0][2].signal;
    expect(signal.aborted).toBe(false);
    unmount();
    expect(signal.aborted).toBe(true);
  });

  it.each(["snapshotFace", "playPageTurn"] as const)(
    "reveals instantly when %s rejects",
    async (step) => {
      pageTurnMocks[step].mockRejectedValue(new Error("Animation failed"));
      const { cardEl, revealButton } = setup();
      await fireEvent.click(revealButton);
      expect(
        await screen.findByRole("button", { name: "Knew it" }),
      ).toBeEnabled();
      expect(pageTurnMocks[step]).toHaveBeenCalledOnce();
      expect(cardEl).toHaveAttribute("data-reveal", "instant");
      expect(cardEl).not.toHaveAttribute("data-turning");
      expect(cardEl.querySelector("canvas")).toBeNull();
    },
  );
});
