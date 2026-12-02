"""Replay synthetic review dialogue output through the production validator."""

import argparse
import json
import sys
from pathlib import Path
from uuid import UUID

DIRECTORY = Path(__file__).resolve().parent
sys.path.insert(0, str(DIRECTORY.parents[3] / "apps/api"))

from app.review_dialogues import validate_batch  # noqa: E402


def run_replay() -> dict[str, bool]:
    cases = json.loads((DIRECTORY / "cases.json").read_text(encoding="utf-8"))
    recordings = json.loads((DIRECTORY / "recordings.json").read_text(encoding="utf-8"))
    ids = [case["id"] for case in cases]
    if not ids or len(ids) != len(set(ids)) or set(ids) != recordings.keys():
        raise ValueError("each case needs exactly one matching recording")

    report = {}
    for case in cases:
        recording = recordings[case["id"]]
        raw = recording if isinstance(recording, str) else json.dumps(recording)
        cards = [{**card, "card_id": UUID(card["card_id"])} for card in case["cards"]]
        results = validate_batch(raw, cards)
        outcomes = []
        content = {}
        for card_id, result in results.items():
            if isinstance(result, str):
                outcomes.append(result)
            else:
                outcomes.append(result.kind)
                content[str(card_id)] = result.model_dump(mode="json")
        report[case["id"]] = (
            list(results) == [card["card_id"] for card in cards]
            and outcomes == case["expected"]
            and all(
                content.get(key, {}).get("target_spans") == spans
                for key, spans in case.get("repaired_spans", {}).items()
            )
            and (
                "forbidden_output" not in case
                or case["forbidden_output"]
                not in json.dumps(content, ensure_ascii=False)
            )
        )
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=["replay"], default="replay")
    parser.parse_args()
    report = run_replay()
    for case_id, passed in report.items():
        if not passed:
            print(f"FAIL {case_id}")
    print(f"{sum(report.values())}/{len(report)} cases passed")
    sys.exit(0 if all(report.values()) else 1)
