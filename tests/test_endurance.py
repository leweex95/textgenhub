import asyncio
import json
import time
from unittest.mock import patch

from textgenhub import endurance as e


def test_verdict_requires_overnight_and_both_faults():
    data = dict(started=0, duration=28800, interval=900, testedCommit="a" * 40, lastRound=27900, metrics=e.metrics(),
                coverageGaps=[], faultTypes=["client", "browser"],
                conversations=[{"requests": [{"phase": "verified"}] * 2} for _ in range(2)])
    data["metrics"].update(submitted=4, completed=4, retrievalSucceeded=4,
                           interruptionsDetected=2, interruptionsRecovered=2)
    assert e.verdict(data, 28800) == "pass"
    data["lastRound"] = 0
    assert e.verdict(data, 28800) == "incomplete"
    data["lastRound"] = 27900
    data["testedCommit"] = None
    assert e.verdict(data, 28800) == "incomplete"
    data["testedCommit"] = "a" * 40
    data["duration"] = 60
    assert e.verdict(data, 28800) == "incomplete"
    data["duration"] = 28800
    data["metrics"]["duplicateSubmissions"] = 1
    assert e.verdict(data, 28800) == "fail"


def test_resume_reconciles_without_resubmitting(tmp_path):
    class Fake:
        def __init__(self, handle):
            self.handle = handle

        def wait(self, rid, **kwargs):
            return dict(state="completed", conversationId=self.handle)

        def retrieve(self, rid):
            return "TGH-" + rid

        @staticmethod
        def list():
            return {"conversations": []}

    data = dict(started=0, duration=1, interval=900, session=0, metrics=e.metrics(),
                coverageGaps=[], conversations=[
                    dict(handle="a", id="a", requests=[
                        dict(id="r", expected="TGH-r", phase="intent")])])
    with patch.object(e, "Conversation", Fake), patch.object(e, "submit", side_effect=AssertionError("replay")):
        asyncio.run(e.run(tmp_path / "checkpoint.json", data))
    assert data["metrics"]["submitted"] == 1
    assert data["metrics"]["retrievalSucceeded"] == 1
    assert json.loads((tmp_path / "checkpoint.json").read_text())["conversations"][0]["requests"][0]["phase"] == "verified"


def test_identity_mismatch_isolated_from_other_retrieval(tmp_path):
    class Fake:
        def __init__(self, handle):
            self.handle = handle

        def wait(self, rid, **kwargs):
            return dict(state="completed", conversationId="wrong" if self.handle == "a" else "b")

        def retrieve(self, rid):
            return "TGH-" + rid

        @staticmethod
        def list():
            return {"conversations": []}

    data = dict(started=0, duration=1, interval=900, session=0, metrics=e.metrics(), coverageGaps=[],
                conversations=[dict(handle=h, id=h, requests=[
                    dict(id=h, expected="TGH-" + h, phase="submitted")]) for h in ("a", "b")])
    with patch.object(e, "Conversation", Fake):
        asyncio.run(e.run(tmp_path / "checkpoint.json", data))
    assert data["metrics"]["identityViolations"] == 1
    assert data["metrics"]["retrievalSucceeded"] == 1
