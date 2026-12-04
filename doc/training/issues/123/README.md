# Issue 123 review dialogue evaluation

Run the offline replay from the repository root with the API dependencies installed.

```sh
uv run --project apps/api python doc/training/issues/123/evaluate.py
```

The command compares each requested card with its expected kind or failure reason, reports failed case IDs, and exits nonzero on a mismatch. The existing backend pytest job runs the same replay. The script reads two local JSON fixtures and imports the pure validator. Its only mode is `replay`.

## Gold set

The nine batches use original synthetic cards and handwritten model outputs. Expected outcomes in `cases.json` follow request order. Object recordings in `recordings.json` represent JSON output. String recordings preserve malformed text, including a truncated batch with one complete item before the cut.

| Case                           | Expected behavior                                                                 |
| ------------------------------ | --------------------------------------------------------------------------------- |
| valid-and-repaired             | Accept both kinds and repair a misplaced span at the original code-point offsets. |
| wrong-shape-and-missing-target | Reject mixed fields, absent terms and extra fields. Keep the valid sibling.       |
| cardinality-and-length         | Reject too few or too many entries and overlong English text.                     |
| injection-in-meaning-and-term  | Keep the valid sentence, reject the extra prompt field and withhold its canary.   |
| unsafe-markup                  | Reject script markup in an English turn. Keep the valid sibling.                  |
| stray-translation-ignored      | Accept the valid item and discard the translation canary.                         |
| unmatched-ids                  | Keep the first requested ID and mark absent IDs as missing.                       |
| unparsable-envelope            | Fail every requested card.                                                        |
| truncated-json                 | Fail every requested card, including the first complete item.                     |

## Validator decisions

The complete batch schema describes 1–10 generated items. Replay validates the envelope first and reconciles its entries by UUID, so missing, duplicate and unsolicited items can coexist with valid siblings. The first identifiable entry for a requested UUID wins, including when that entry fails validation.

Only structurally valid spans qualify for repair. If any slice misses the normalized term, repair replaces that card's spans with the first matching original slice in reading order. Speaker labels count toward the 1,000-character English limit. Four sentences of 240 characters already fit the limit. The validator discards a stray `translation` key before strict item validation.

The checks measure validator behavior on fixed recordings. The Latin-letter check approximates English. Fluency, originality and live-model resistance to prompt injection require separate evaluation. Provider finish reasons, cached items and HTTP fallback orchestration belong to PR 3.
