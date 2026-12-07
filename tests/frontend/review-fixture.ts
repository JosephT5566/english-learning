import type { DueCard, ReviewContext } from "$lib/api/contracts";

export const card: DueCard = {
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

export function dialogueFor(
  card_id: string,
  credit?: NonNullable<ReviewContext["content"]>["credit"],
): ReviewContext {
  return {
    card_id,
    source: "cached",
    kind: "sentences",
    generated_on: "2026-12-03",
    fallback: null,
    content: {
      sentences: ["A new scene."],
      target_spans: [],
      ...(credit === undefined ? {} : { credit }),
    },
  };
}
