"""Exercise the offline replay in the existing backend CI job."""

import importlib.util
import socket
from pathlib import Path

import pytest


def test_offline_gold_set(monkeypatch):
    def forbid_network(*args, **kwargs):
        pytest.fail("offline replay attempted a network connection")

    monkeypatch.setattr(socket.socket, "connect", forbid_network)
    path = Path(__file__).resolve().parents[4] / "doc/training/issues/123/evaluate.py"
    spec = importlib.util.spec_from_file_location("issue123_evaluate", path)
    evaluator = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(evaluator)
    report = evaluator.run_replay()
    assert {
        "valid-and-repaired",
        "wrong-shape-and-missing-target",
        "cardinality-and-length",
        "injection-in-meaning-and-term",
        "unsafe-markup",
        "unmatched-ids",
        "unparsable-envelope",
        "truncated-json",
    } <= report.keys()
    assert all(report.values()), [name for name, passed in report.items() if not passed]
