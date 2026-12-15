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

const ratingNames = ["Forgot", "Hard", "Almost", "Knew it"];

function showQuestionButton() {
  return screen.getByRole("button", { name: "Show question" });
}

async function expectSwipeLocked(surface: HTMLElement) {
  const capture = vi.fn();
  Object.defineProperties(surface, {
    setPointerCapture: { value: capture, configurable: true },
    hasPointerCapture: { value: () => true, configurable: true },
    releasePointerCapture: { value: vi.fn(), configurable: true },
  });
  for (const [type, clientX] of [
    ["pointerdown", 0],
    ["pointermove", 300],
    ["pointerup", 300],
  ] as const) {
    const event = new MouseEvent(type, { bubbles: true, clientX });
    Object.defineProperty(event, "pointerId", { value: 1 });
    await fireEvent(surface, event);
  }
  expect(capture).not.toHaveBeenCalled();
}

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
    "flips both ways repeatedly with %j and only answers on the back",
    async (control) => {
      const onAnswer = vi.fn();
      const { container } = render(SwipeCards, {
        props: {
          wordList: [
            toOwnedStudyCard(card),
            { ...toOwnedStudyCard(card), id: "next", term: "next term" },
          ],
          onAnswer,
        },
      });
      const surface = container.querySelector<HTMLElement>(".swipe--card")!;

      async function expectLockedFront() {
        expect(surface).not.toHaveClass("is-back");
        for (const key of ["1", "2", "3", "4"]) {
          await fireEvent.keyDown(surface, { key });
        }
        await expectSwipeLocked(surface);
        expect(onAnswer).not.toHaveBeenCalled();
        for (const name of [...ratingNames, "Show question"]) {
          expect(
            screen.queryByRole("button", { name }),
          ).not.toBeInTheDocument();
        }
        expect(
          screen.getByRole("button", { name: "Reveal meaning" }),
        ).toBeEnabled();
        expect(surface).toHaveAccessibleName(`Question card for ${card.term}`);
        expect(surface).toHaveAttribute("aria-keyshortcuts", "Enter Space");
        expect(
          screen.getByText(/Reveal the answer with the Reveal meaning button/),
        ).toHaveClass("sr-only");
      }

      async function reveal() {
        if (control === "button") {
          await fireEvent.click(
            screen.getByRole("button", { name: "Reveal meaning" }),
          );
        } else {
          await fireEvent.keyDown(surface, { key: control });
        }
        expect(surface).toHaveFocus();
        expect(surface).toHaveAttribute("data-reveal", "css");
        expect(surface).toHaveAccessibleName(`Answer card for ${card.term}`);
        expect(
          screen.queryByRole("button", { name: "Reveal meaning" }),
        ).not.toBeInTheDocument();
        for (const name of ratingNames) {
          expect(screen.getByRole("button", { name })).toBeEnabled();
        }
      }

      surface.focus();
      await expectLockedFront();
      for (let count = 0; count < 2; count++) {
        await reveal();
        const back = surface.querySelector(".card-back h2")!;
        for (const key of ["Enter", " "]) {
          await fireEvent.keyDown(back, { key });
          expect(surface).toHaveAccessibleName(`Answer card for ${card.term}`);
        }
        if (control === "button") {
          const showQuestion = showQuestionButton();
          expect(showQuestion).toHaveAttribute("id", "show-question");
          expect(showQuestion).toBeEnabled();
          expect(container.querySelector(".swipe--buttons")).toContainElement(
            showQuestion,
          );
          for (const name of ratingNames) {
            const rating = screen.getByRole("button", { name });
            expect(
              rating.compareDocumentPosition(showQuestion) &
                Node.DOCUMENT_POSITION_FOLLOWING,
            ).toBeTruthy();
          }
          showQuestion.focus();
          await fireEvent.click(showQuestion);
        } else {
          await fireEvent.keyDown(surface, { key: control });
        }
        expect(surface).toHaveFocus();
        expect(surface).toHaveAttribute("data-reveal", "css");
        await expectLockedFront();
        expect(
          screen.getByText(`Question shown again for ${card.term}.`),
        ).toHaveAttribute("aria-live", "polite");
      }

      await reveal();
      await fireEvent.keyDown(surface, { key: "4" });
      await waitFor(() =>
        expect(onAnswer).toHaveBeenCalledExactlyOnceWith({
          cardId: card.id,
          decision: "yes",
        }),
      );
      await waitFor(() => expect(surface).toHaveAttribute("data-removed", "1"));
      await fireEvent.keyDown(surface, { key: "Enter" });
      await fireEvent.keyDown(surface, { key: " " });
      expect(surface).toHaveClass("is-back");
      expect(
        screen.queryByRole("button", { name: "Show question" }),
      ).not.toBeInTheDocument();
      expect(onAnswer).toHaveBeenCalledOnce();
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

it("allows flip-back while ratings are disabled", async () => {
  const onAnswer = vi.fn();
  render(SwipeCards, {
    wordList: [toOwnedStudyCard(card)],
    answerDisabled: true,
    onAnswer,
  });
  await fireEvent.click(screen.getByRole("button", { name: "Reveal meaning" }));
  for (const name of ratingNames) {
    expect(screen.getByRole("button", { name })).toBeDisabled();
  }
  const showQuestion = showQuestionButton();
  expect(showQuestion).toBeEnabled();
  await fireEvent.click(showQuestion);
  const question = screen.getByRole("group", {
    name: "Question card for resilient",
  });
  await fireEvent.keyDown(question, { key: "4" });
  await expectSwipeLocked(question);
  expect(onAnswer).not.toHaveBeenCalled();
});

it("closes the More Info modal on flip-back", async () => {
  const { container } = render(SwipeCards, {
    wordList: [
      toOwnedStudyCard({ ...card, supplementary_note: "Private explanation" }),
    ],
  });
  const dialog = container.querySelector("dialog")!;
  // jsdom lacks the native dialog methods.
  Object.defineProperties(dialog, {
    showModal: {
      value: () => {
        dialog.open = true;
      },
    },
    close: {
      value: () => {
        dialog.open = false;
      },
    },
  });
  await fireEvent.click(screen.getByRole("button", { name: "Reveal meaning" }));
  const showQuestion = showQuestionButton();
  await fireEvent.click(
    screen.getByRole("button", { name: "Open supplementary info" }),
  );
  try {
    expect(dialog).toHaveAttribute("open");
    expect(dialog).toHaveTextContent("Private explanation");
    await fireEvent.click(showQuestion);
    expect(dialog).not.toHaveAttribute("open");
  } finally {
    if (dialog.open) await fireEvent.click(dialog);
  }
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
const creditedDialogue = {
  ...dialogue,
  generated_on: "2026-12-03",
  content: {
    ...dialogue.content,
    credit: { work_title: "Friends", kind: "tv", season: 2, episode: 14 },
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
      contextState: "ready",
      contexts: { [card.id]: creditedDialogue },
    });
    expect(view.container.innerHTML).toBe(before);
    expect(view.container).not.toHaveTextContent("— Friends");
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
  it("shows credit below the scene and again in the dated attribution", () => {
    const { front, back } = scene(creditedDialogue, {}, "ready");
    const label = "— Friends (S2E14)";
    expect(front.textContent?.split(label)).toHaveLength(3);
    expect(front).toHaveTextContent(
      /Stay resilient\.\s*— Friends \(S2E14\)\s*AI-generated · 2026\/12\/3/,
    );
    const status = Array.from(front.children).find((element) =>
      element.textContent?.includes("AI-generated"),
    );
    expect(status).toHaveTextContent("AI-generated · 2026/12/3");
    expect(status).toHaveTextContent(label);
    expect(back).not.toHaveTextContent(label);
  });
  it("omits credit when the scene has no source credit", () => {
    const { front } = scene(
      { ...dialogue, generated_on: "2026-12-03" },
      {},
      "ready",
    );
    expect(front).toHaveTextContent("AI-generated · 2026/12/3");
    expect(front).not.toHaveTextContent("—");
  });
  it("omits credit when an invalid scene falls back to the saved example", () => {
    const { front } = scene(
      {
        ...creditedDialogue,
        content: { ...creditedDialogue.content, turns: [] },
      },
      {},
      "ready",
    );
    expect(front).toHaveTextContent(card.example_sentence!);
    expect(front).not.toHaveTextContent(/—|AI-generated/);
  });
  it("labels cached content with no generation date", () => {
    const { front } = scene({ ...dialogue, source: "cached" }, {}, "ready");
    expect(front).toHaveTextContent(/AI-generated$/);
  });
  it.each(["loading", "fallback"] as const)(
    "omits stale attribution while %s",
    (state) => {
      const { front } = scene(creditedDialogue, {}, state);
      expect(front).not.toHaveTextContent(/AI-generated|2026\/12\/3|—/);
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

it("keeps the first contextual scene through flip-back and another reveal", async () => {
  const { front, rerender } = scene(dialogue, {}, "ready");
  expect(front).toHaveTextContent("Ready?");
  await fireEvent.click(screen.getByRole("button", { name: "Reveal meaning" }));
  await fireEvent.click(showQuestionButton());
  await rerender({
    contexts: {
      [card.id]: {
        ...dialogue,
        content: {
          ...dialogue.content,
          turns: [
            { speaker: "C", text: "New scene" },
            dialogue.content.turns[1],
          ],
        },
      },
    },
  });
  for (const name of ["Reveal meaning", "Show question"]) {
    expect(front).toHaveTextContent("Ready?");
    expect(front).not.toHaveTextContent("New scene");
    await fireEvent.click(screen.getByRole("button", { name }));
  }
  expect(front).toHaveTextContent("Ready?");
  expect(front).not.toHaveTextContent("New scene");
});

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
    const onAnswer = vi.fn();
    const { container, rerender, unmount } = render(SwipeCards, {
      props: { wordList: [toOwnedStudyCard(card)], pageTurn, onAnswer },
    });
    return {
      container,
      onAnswer,
      rerender,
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
    "flips both ways without animation modules for %s",
    async (_, options, method) => {
      const { cardEl, revealButton } = setup(options);
      await fireEvent.click(revealButton);
      expect(screen.getByRole("button", { name: "Knew it" })).toBeEnabled();
      expect(cardEl).toHaveAttribute("data-reveal", method);
      await fireEvent.click(showQuestionButton());
      expect(cardEl).toHaveAttribute("data-reveal", method);
      expect(cardEl).not.toHaveClass("is-back");
      expect(
        screen.getByRole("button", { name: "Reveal meaning" }),
      ).toBeEnabled();
      expect(pageTurnMocks.playPageTurn).not.toHaveBeenCalled();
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
    const forwardOptions = pageTurnMocks.playPageTurn.mock.calls[0][2];
    expect(forwardOptions).toHaveProperty("direction", "forward");
    expect(forwardOptions).not.toHaveProperty("durationMs");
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

  async function revealBeforeReverseTurn() {
    const view = setup();
    await fireEvent.click(view.revealButton);
    await screen.findByRole("button", { name: "Knew it" });
    pageTurnMocks.playPageTurn.mockClear();
    pageTurnMocks.snapshotFace.mockClear();
    return { ...view, showQuestion: showQuestionButton() };
  }

  it("keeps the back visible and ignores all controls during one reverse turn", async () => {
    const { cardEl, front, onAnswer, showQuestion } =
      await revealBeforeReverseTurn();
    Object.defineProperties(cardEl, {
      clientWidth: { value: 320 },
      clientHeight: { value: 420 },
    });
    let finish = () => {};
    pageTurnMocks.playPageTurn.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    await fireEvent.click(showQuestion);
    await waitFor(() =>
      expect(pageTurnMocks.playPageTurn).toHaveBeenCalledOnce(),
    );
    const canvas = cardEl.querySelector("canvas");
    expect(canvas).toHaveAttribute("aria-hidden", "true");
    expect(pageTurnMocks.snapshotFace).toHaveBeenCalledExactlyOnceWith(front);
    expect(pageTurnMocks.snapshotFace).toHaveBeenCalledBefore(
      pageTurnMocks.playPageTurn,
    );
    expect(pageTurnMocks.playPageTurn).toHaveBeenCalledWith(
      canvas,
      await pageTurnMocks.snapshotFace.mock.results[0].value,
      expect.objectContaining({
        width: cardEl.clientWidth,
        height: cardEl.clientHeight,
        signal: expect.any(AbortSignal),
        direction: "reverse",
      }),
    );
    expect(cardEl).toHaveClass("is-back");
    expect(cardEl).toHaveAttribute("data-turning", "true");
    expect(showQuestion).toBeDisabled();
    await fireEvent.click(showQuestion);
    for (const name of [...ratingNames, "Reveal meaning"]) {
      const button = screen.queryByRole("button", { name });
      if (button) {
        expect(button).toBeDisabled();
        await fireEvent.click(button);
      }
    }
    for (const key of ["Enter", " ", "1", "2", "3", "4"]) {
      await fireEvent.keyDown(cardEl, { key });
    }
    await expectSwipeLocked(cardEl);
    expect(onAnswer).not.toHaveBeenCalled();
    expect(pageTurnMocks.playPageTurn).toHaveBeenCalledOnce();
    expect(pageTurnMocks.snapshotFace).toHaveBeenCalledOnce();

    finish();
    expect(
      await screen.findByRole("button", { name: "Reveal meaning" }),
    ).toBeEnabled();
    expect(cardEl).toHaveAttribute("data-reveal", "page-turn");
    expect(cardEl).not.toHaveAttribute("data-turning");
    expect(cardEl).not.toHaveClass("is-back");
    expect(canvas).not.toBeInTheDocument();
    expect(cardEl.querySelector("canvas")).toBeNull();
    for (const name of [...ratingNames, "Show question"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
    expect(cardEl).toHaveFocus();
  });

  it.each(["snapshotFace", "playPageTurn"] as const)(
    "flips back instantly when %s fails",
    async (step) => {
      const { cardEl, showQuestion } = await revealBeforeReverseTurn();
      pageTurnMocks[step].mockRejectedValueOnce(
        new Error("Reverse animation failed"),
      );
      await fireEvent.click(showQuestion);
      expect(
        await screen.findByRole("button", { name: "Reveal meaning" }),
      ).toBeEnabled();
      expect(pageTurnMocks[step]).toHaveBeenCalledOnce();
      expect(cardEl).toHaveAttribute("data-reveal", "instant");
      expect(cardEl).not.toHaveClass("is-back");
      expect(cardEl).not.toHaveAttribute("data-turning");
      expect(cardEl.querySelector("canvas")).toBeNull();
    },
  );

  it("flips back instantly if the front snapshot times out", async () => {
    const { cardEl, showQuestion } = await revealBeforeReverseTurn();
    vi.useFakeTimers();
    let finishSnapshot = () => {};
    pageTurnMocks.snapshotFace.mockReturnValueOnce(
      new Promise<HTMLCanvasElement>((resolve) => {
        finishSnapshot = () => resolve(document.createElement("canvas"));
      }),
    );
    try {
      await fireEvent.click(showQuestion);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(pageTurnMocks.snapshotFace).toHaveBeenCalledOnce();
      expect(pageTurnMocks.playPageTurn).not.toHaveBeenCalled();
      expect(cardEl).toHaveAttribute("data-reveal", "instant");
      expect(cardEl).not.toHaveAttribute("data-turning");
      expect(cardEl).not.toHaveClass("is-back");
      expect(cardEl.querySelector("canvas")).toBeNull();
      expect(
        screen.getByRole("button", { name: "Reveal meaning" }),
      ).toBeEnabled();
    } finally {
      finishSnapshot();
      vi.useRealTimers();
    }
  });

  it.each(["unmount", "top card replacement"] as const)(
    "aborts a running reverse turn on %s",
    async (change) => {
      const { cardEl, onAnswer, rerender, showQuestion, unmount } =
        await revealBeforeReverseTurn();
      pageTurnMocks.playPageTurn.mockImplementation(
        (_canvas, _snapshot, { signal }: { signal: AbortSignal }) =>
          new Promise<void>((_, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            });
          }),
      );
      await fireEvent.click(showQuestion);
      await waitFor(() =>
        expect(pageTurnMocks.playPageTurn).toHaveBeenCalledOnce(),
      );
      const signal = pageTurnMocks.playPageTurn.mock.calls[0][2].signal;
      expect(signal.aborted).toBe(false);
      if (change === "unmount") {
        unmount();
      } else {
        await rerender({
          wordList: [
            {
              ...toOwnedStudyCard(card),
              id: "replacement",
              term: "another term",
            },
          ],
        });
        const replacement = screen.getByRole("group", {
          name: "Question card for another term",
        });
        expect(replacement).not.toHaveClass("is-back");
        expect(replacement.querySelector("canvas")).toBeNull();
      }
      await waitFor(() => {
        expect(signal.aborted).toBe(true);
        expect(cardEl.querySelector("canvas")).toBeNull();
        if (change === "top card replacement") {
          expect(
            screen.getByRole("button", { name: "Reveal meaning" }),
          ).toBeEnabled();
        }
      });
      expect(onAnswer).not.toHaveBeenCalled();
      if (change === "top card replacement") {
        pageTurnMocks.playPageTurn.mockResolvedValue(undefined);
        const replacement = screen.getByRole("group", {
          name: "Question card for another term",
        });
        await fireEvent.click(
          screen.getByRole("button", { name: "Reveal meaning" }),
        );
        expect(
          await screen.findByRole("button", { name: "Show question" }),
        ).toBeEnabled();
        expect(replacement).toHaveClass("is-back");
        await fireEvent.click(
          screen.getByRole("button", { name: "Show question" }),
        );
        expect(
          await screen.findByRole("button", { name: "Reveal meaning" }),
        ).toBeEnabled();
        expect(replacement).not.toHaveClass("is-back");
      }
    },
  );

  it("keeps the revealed face when the same card is refreshed with a new object", async () => {
    const { cardEl, rerender } = await revealBeforeReverseTurn();
    await rerender({ wordList: [{ ...toOwnedStudyCard(card) }] });
    expect(cardEl).toHaveClass("is-back");
    expect(cardEl).toHaveAttribute("aria-keyshortcuts", "Enter Space 1 2 3 4");
    expect(screen.getByRole("button", { name: "Show question" })).toBeEnabled();
    await fireEvent.click(
      screen.getByRole("button", { name: "Show question" }),
    );
    expect(
      await screen.findByRole("button", { name: "Reveal meaning" }),
    ).toBeEnabled();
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

describe("AI example warning", () => {
  const name = "AI example warning";
  const message =
    "Couldn't create an AI example for this card. Showing your saved example instead.";
  const contextReasons = { [card.id]: "generation_failed" } as const;
  const props = { wordList: [toOwnedStudyCard(card)], contextReasons };

  it("puts only an icon in the final contextual front row and links the explanation", async () => {
    const guest = render(SwipeCards, props);
    expect(screen.queryByRole("button", { name })).toBeNull();
    guest.unmount();
    const { container } = render(SwipeCards, { ...props, contextual: true });
    const front = container.querySelector(".card-front")!;
    const button = screen.getByRole("button", { name });
    expect(front.lastElementChild?.contains(button)).toBe(true);
    expect(front).toHaveTextContent(card.example_sentence!);
    expect(front).not.toHaveTextContent(
      /AI-generated|Preparing a new scene|Couldn't create|Showing your saved/,
    );
    expect(front.lastElementChild?.textContent?.trim()).toBe("");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button.tabIndex).toBe(0);
    expect(button).not.toHaveAttribute("aria-describedby");
    await fireEvent.click(button);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent?.trim().replace(/\s+/g, " ")).toBe(message);
    expect(button).toHaveAccessibleDescription(message);
    expect(dialog.closest(".card-face")).toBeNull();
    expect(dialog.querySelector("button, a")).toBeNull();
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(dialog.id).not.toBe("");
    expect(button).toHaveAttribute("aria-controls", dialog.id);
    await fireEvent.click(button);
    expect(button).not.toHaveAttribute("aria-describedby");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await fireEvent.click(
      screen.getByRole("button", { name: "Reveal meaning" }),
    );
    expect(
      container.querySelector('.card-back [aria-label="AI example warning"]'),
    ).toBeNull();
    expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("stops pointerdown and click on both trigger and explanation without a swipe or rating", async () => {
    const onAnswer = vi.fn();
    render(SwipeCards, { ...props, contextual: true, onAnswer });
    const surface = screen.getByRole("group", {
      name: "Question card for resilient",
    });
    const button = screen.getByRole("button", { name });
    const bubbled = vi.fn();
    window.addEventListener("pointerdown", bubbled);
    window.addEventListener("click", bubbled);
    try {
      await fireEvent.pointerDown(button);
      await fireEvent.click(button);
      const dialog = await screen.findByRole("dialog");
      await fireEvent.pointerDown(dialog);
      await fireEvent.click(dialog);
      expect(bubbled).not.toHaveBeenCalled();
      expect(dialog).toBeInTheDocument();
    } finally {
      window.removeEventListener("pointerdown", bubbled);
      window.removeEventListener("click", bubbled);
    }
    await expectSwipeLocked(surface);
    for (const key of ["1", "2", "3", "4"])
      await fireEvent.keyDown(surface, { key });
    expect(surface).not.toHaveClass("is-back");
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("carries the reason onto the frozen front when loading ends after reveal", async () => {
    const { rerender } = scene(undefined, {}, "loading");
    expect(screen.queryByRole("button", { name })).toBeNull();
    await fireEvent.click(
      screen.getByRole("button", { name: "Reveal meaning" }),
    );
    const settled = { contextState: "fallback", contextReasons } as const;
    await rerender(settled);
    expect(screen.queryByRole("button", { name })).toBeNull();
    await fireEvent.click(showQuestionButton());
    await fireEvent.click(screen.getByRole("button", { name }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent?.trim().replace(/\s+/g, " ")).toBe(message);
  });
});
