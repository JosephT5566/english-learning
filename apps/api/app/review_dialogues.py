"""Validate untrusted review generation output without provider or storage dependencies."""

import json
import re
import unicodedata
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Annotated, Literal, Self, TypedDict
from uuid import UUID

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    TypeAdapter,
    ValidationError,
    model_validator,
)


class RequestedCard(TypedDict):
    card_id: UUID
    term: str


class _Model(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")


_UNSAFE = re.compile(
    r"<\s*/?\s*[a-z][\w:-]*(?:\s[^<>]*)?\s*/?>|<!--|<!doctype\b"
    r"|\b(?:[a-z][a-z0-9+.-]*://|www\.)"
    r"|[\"”’]\s*(?:[-—–(]\s*)?from\s+\S"
    r"|(?:^|[\n\"'”’(—–-])\s*(?:from|in) (?:the |a )?"
    r"(?:film|movie|(?:tv )?show|series)\s+(?-i:[A-Z]|[\"'“‘])"
    r"|\bas said in (?:the |a )?(?:film|movie|(?:tv )?show|series)\b",
    re.IGNORECASE,
)


def _check_text(value: str) -> str:
    if not value.strip() or _UNSAFE.search(value):
        raise ValueError("blank or unsafe text")
    for char in value:
        if unicodedata.category(char) in {"Cc", "Cf", "Cs"}:
            raise ValueError("control character")
    return value


def _english(value: str) -> str:
    _check_text(value)
    names = [unicodedata.name(c, "") for c in value if c.isalpha()]
    if sum("LATIN" in name for name in names) * 2 <= len(names):
        raise ValueError("expected mainly Latin letters")
    return value


def _sentence(value: str) -> str:
    if not value.rstrip().rstrip("\"'”’)]").endswith((".", "?", "!", "…")):
        raise ValueError("missing terminal punctuation")
    return value


English = Annotated[str, Field(min_length=1, max_length=240), AfterValidator(_english)]


class Turn(_Model):
    speaker: Annotated[
        str, Field(min_length=1, max_length=20), AfterValidator(_check_text)
    ]
    text: English


class _Span(_Model):
    start: int
    end: int

    def in_bounds(self, index: int, lines: Sequence[str]) -> bool:
        return 0 <= index < len(lines) and 0 <= self.start < self.end <= len(
            lines[index]
        )


class TurnSpan(_Span):
    turn_index: int


class SentenceSpan(_Span):
    sentence_index: int


class Credit(_Model):
    work_title: Annotated[
        str, Field(min_length=1, max_length=120), AfterValidator(_check_text)
    ]
    kind: Literal["film", "tv"]
    year: int | None = Field(
        default=None, ge=1888, exclude_if=lambda value: value is None
    )
    season: int | None = Field(
        default=None, ge=1, exclude_if=lambda value: value is None
    )
    episode: int | None = Field(
        default=None, ge=1, exclude_if=lambda value: value is None
    )

    @model_validator(mode="after")
    def check_credit(self) -> Self:
        if self.year is not None and self.year > datetime.now(UTC).year + 1:
            raise ValueError("year exceeds next UTC year")
        if (self.season is None) != (self.episode is None):
            raise ValueError("season and episode must be supplied together")
        if self.kind == "film" and self.season is not None:
            raise ValueError("season and episode are only valid for TV")
        return self


class DialogueContent(_Model):
    turns: Annotated[list[Turn], Field(min_length=2, max_length=4)]
    target_spans: Annotated[list[TurnSpan], Field(min_length=1)]
    credit: Credit | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def check_content(self) -> Self:
        if sum(len(t.text) + len(t.speaker) for t in self.turns) > 1000:
            raise ValueError("English content exceeds 1000 characters")
        lines = [t.text for t in self.turns]
        if not all(s.in_bounds(s.turn_index, lines) for s in self.target_spans):
            raise ValueError("invalid turn span")
        return self


class SentencesContent(_Model):
    sentences: Annotated[
        list[Annotated[English, AfterValidator(_sentence)]],
        Field(min_length=1, max_length=4),
    ]
    target_spans: Annotated[list[SentenceSpan], Field(min_length=1)]
    credit: Credit | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def check_content(self) -> Self:
        if not all(
            s.in_bounds(s.sentence_index, self.sentences) for s in self.target_spans
        ):
            raise ValueError("invalid sentence span")
        return self


class DialogueItem(DialogueContent):
    card_id: UUID
    kind: Literal["dialogue"]


class SentencesItem(SentencesContent):
    card_id: UUID
    kind: Literal["sentences"]


type Item = Annotated[DialogueItem | SentencesItem, Field(discriminator="kind")]
type Failure = Literal[
    "invalid_envelope", "missing_item", "invalid_item", "target_missing"
]
_ITEM = TypeAdapter(Item)
_CARD_ID = TypeAdapter(UUID)


class _Envelope[T](_Model):
    items: list[T]


class GenerationBatch(_Envelope[Item]):
    items: Annotated[list[Item], Field(min_length=1, max_length=10)]


def _normalize(text: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", text).casefold().split())


def _matches_term(line: str, start: int, end: int, term: str) -> bool:
    # Normalization ignores outer whitespace; check the edges of the occurrence itself.
    while start < end and line[start].isspace():
        start += 1
    while end > start and line[end - 1].isspace():
        end -= 1
    return (
        (start == 0 or not line[start - 1].isalnum())
        and (end == len(line) or not line[end].isalnum())
        and _normalize(line[start:end]) == term
    )


def _find_span(lines: Sequence[str], term: str) -> tuple[int, int, int] | None:
    # Search original code-point slices: normalization can compose or expand characters.
    for index, line in enumerate(lines):
        if line.isascii() and term not in _normalize(line):
            continue
        for start, char in enumerate(line):
            if char.isspace():
                continue
            for end in range(start + 1, len(line) + 1):
                if _matches_term(line, start, end, term):
                    return index, start, end
    return None


def _match_target(item: Item, term: str) -> Item | Failure:
    term = _normalize(term)
    if not term:
        return "target_missing"
    if isinstance(item, DialogueItem):
        lines = [t.text for t in item.turns]
        spans = ((s.turn_index, s.start, s.end) for s in item.target_spans)
    else:
        lines = item.sentences
        spans = ((s.sentence_index, s.start, s.end) for s in item.target_spans)
    if all(
        _matches_term(lines[index], start, end, term) for index, start, end in spans
    ):
        return item
    match = _find_span(lines, term)
    if match is None:
        return "target_missing"
    index, start, end = match
    if isinstance(item, DialogueItem):
        item.target_spans = [TurnSpan(turn_index=index, start=start, end=end)]
    else:
        item.target_spans = [SentenceSpan(sentence_index=index, start=start, end=end)]
    return item


def _reject_constant(value: str):
    raise ValueError("non-JSON number")


def validate_batch(
    raw: str, cards: Sequence[RequestedCard]
) -> dict[UUID, Item | Failure]:
    """Return one result per requested UUID, in request order. First occurrence wins."""
    terms = {card["card_id"]: card["term"] for card in cards}
    try:
        envelope = _Envelope[object].model_validate(
            json.loads(raw, parse_constant=_reject_constant)
        )
    except (ValueError, RecursionError):
        return dict.fromkeys(terms, "invalid_envelope")

    results: dict[UUID, Item | Failure] = dict.fromkeys(terms, "missing_item")
    for entry in envelope.items:
        if not isinstance(entry, dict) or not isinstance(entry.get("card_id"), str):
            continue
        try:
            card_id = _CARD_ID.validate_python(entry["card_id"])
        except ValueError:
            continue
        if results.get(card_id) != "missing_item":
            continue
        item_data = {**entry, "card_id": card_id}
        item_data.pop("translation", None)
        raw_credit = item_data.pop("credit", None)
        if isinstance(raw_credit, dict):
            try:
                item_data["credit"] = Credit.model_validate(raw_credit)
            except ValidationError:
                pass
        try:
            item = _ITEM.validate_python(item_data)
        except ValidationError:
            results[card_id] = "invalid_item"
        else:
            results[card_id] = _match_target(item, terms[card_id])
    return results


def fallback_item(
    card_id: UUID, example_sentence: str | None, example_translation: str | None
) -> dict:
    return {
        "card_id": str(card_id),
        "source": "fallback_example" if example_sentence else "fallback_term",
        "kind": None,
        "content": None,
        "fallback": {
            "example_sentence": example_sentence,
            "example_translation": example_translation if example_sentence else None,
        },
    }
