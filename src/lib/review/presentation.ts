import type { components } from "$lib/api/generated";
import type {
  DueCard,
  ReviewContext,
  ReviewDecision,
} from "$lib/api/contracts";

export type StudyCard = Readonly<
  Pick<
    DueCard,
    | "id"
    | "term"
    | "meaning"
    | "pronunciation"
    | "reading"
    | "romanization"
    | "part_of_speech"
    | "part_of_speech_detail"
    | "target_language_definition"
    | "example_sentence"
    | "example_translation"
    | "synonyms"
    | "antonyms"
  > & {
    targetLanguage: DueCard["deck"]["target_language"];
    privateContext?: Pick<
      DueCard,
      "learned_on" | "tags" | "note" | "supplementary_note"
    >;
  }
>;

export type CardAnswer = Readonly<{ cardId: string; decision: ReviewDecision }>;

function contentFields(
  card: StudyCardContent,
): Omit<StudyCard, "targetLanguage" | "privateContext"> {
  return {
    id: card.id,
    term: card.term,
    meaning: card.meaning,
    pronunciation: card.pronunciation,
    reading: card.reading,
    romanization: card.romanization,
    part_of_speech: card.part_of_speech,
    part_of_speech_detail: card.part_of_speech_detail,
    target_language_definition: card.target_language_definition,
    example_sentence: card.example_sentence,
    example_translation: card.example_translation,
    synonyms: card.synonyms,
    antonyms: card.antonyms,
  };
}

type StudyCardContent = Omit<StudyCard, "targetLanguage" | "privateContext">;

export function toOwnedStudyCard(card: DueCard): StudyCard {
  return {
    ...contentFields(card),
    targetLanguage: card.deck.target_language,
    privateContext: {
      learned_on: card.learned_on,
      tags: card.tags,
      note: card.note,
      supplementary_note: card.supplementary_note,
    },
  };
}

export function toPublicStudyCard(
  card: components["schemas"]["PublicReviewCard"],
): StudyCard {
  return { ...contentFields(card), targetLanguage: card.target_language };
}

type Segment = { text: string; bold: boolean };
type Span = { start: number; end: number };
export type ContextLine = { speaker?: "A" | "B"; segments: Segment[] };

const plain = (text: string): Segment[] => [{ text, bold: false }];

// Provider ranges are half-open Unicode code point offsets, like Python slices.
export function boldSegments(text: string, spans: readonly Span[]): Segment[] {
  if (!spans.length) return plain(text);
  const chars = Array.from(text);
  const segments: Segment[] = [];
  let cursor = 0;
  for (const { start, end } of [...spans].sort((a, b) => a.start - b.start)) {
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < cursor ||
      end <= start ||
      end > chars.length
    )
      return plain(text);
    if (cursor < start)
      segments.push({ text: chars.slice(cursor, start).join(""), bold: false });
    segments.push({ text: chars.slice(start, end).join(""), bold: true });
    cursor = end;
  }
  if (cursor < chars.length)
    segments.push({ text: chars.slice(cursor).join(""), bold: false });
  return segments;
}

export function exampleSegments(text: string, term: string): Segment[] {
  if (!term.trim()) return plain(text);
  const literal = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // A boundary inside a contraction can fall on either side of its apostrophe.
  const afterApostrophe = String.raw`(?<=\p{L}['’])(?=\p{L})`;
  const beforeApostrophe = String.raw`(?<=\p{L})(?=['’]\p{L})`;
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}_])(?!${afterApostrophe})(${literal})(?!${beforeApostrophe})(?![\\p{L}\\p{M}\\p{N}_])`,
    "giu",
  );
  return text
    .split(pattern)
    .flatMap((part, index) =>
      part ? [{ text: part, bold: index % 2 === 1 }] : [],
    );
}

function hasText(value: unknown): value is string {
  return typeof value === "string" && !!value.trim();
}

function isPositiveInteger(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

export function creditLabel(
  credit?: components["schemas"]["Credit"] | null,
): string | null {
  if (!hasText(credit?.work_title)) return null;
  const { work_title, kind, year, season, episode } = credit;
  const title = `— ${work_title.trim()}`;
  if (kind === "tv") {
    const seasonLabel = isPositiveInteger(season) ? `S${season}` : "";
    const episodeLabel = isPositiveInteger(episode) ? `E${episode}` : "";
    if (seasonLabel || episodeLabel)
      return `${title} (${seasonLabel}${episodeLabel})`;
  }
  return isPositiveInteger(year) ? `${title} (${year})` : title;
}

type ContextFaces = {
  front: ContextLine[];
  savedExample: boolean;
  credit: string | null;
};

export function contextFaces(
  card: StudyCard,
  context?: ReviewContext,
): ContextFaces | null {
  const content = context?.content;
  const front: ContextLine[] = [];
  if (
    context?.card_id === card.id &&
    content &&
    typeof content === "object" &&
    Array.isArray(content.target_spans)
  ) {
    if (
      context.kind === "dialogue" &&
      !("sentences" in content) &&
      "turns" in content &&
      Array.isArray(content.turns) &&
      content.turns.length >= 2 &&
      content.turns.length <= 4 &&
      content.turns.every(
        (turn) => hasText(turn?.speaker) && hasText(turn.text),
      )
    ) {
      const speakers = new Set(
        content.turns.map((turn) => turn.speaker.trim()),
      );
      const firstSpeaker = content.turns[0].speaker.trim();
      if (speakers.size <= 2)
        content.turns.forEach((turn, i) =>
          front.push({
            speaker: turn.speaker.trim() === firstSpeaker ? "A" : "B",
            segments: boldSegments(
              turn.text,
              content.target_spans.filter((span) => span?.turn_index === i),
            ),
          }),
        );
    } else if (
      context.kind === "sentences" &&
      !("turns" in content) &&
      "sentences" in content &&
      Array.isArray(content.sentences) &&
      content.sentences.length >= 1 &&
      content.sentences.length <= 4 &&
      content.sentences.every(hasText)
    ) {
      content.sentences.forEach((text, i) =>
        front.push({
          segments: boldSegments(
            text,
            content.target_spans.filter((span) => span?.sentence_index === i),
          ),
        }),
      );
    }
    if (front.length)
      return {
        front,
        savedExample: false,
        credit:
          context.source === "generated" || context.source === "cached"
            ? creditLabel(content.credit)
            : null,
      };
  }
  if (!hasText(card.example_sentence)) return null;
  return {
    front: [{ segments: exampleSegments(card.example_sentence, card.term) }],
    savedExample: true,
    credit: null,
  };
}
