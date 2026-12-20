import asyncio
import json
from pathlib import Path
from unittest.mock import patch

import pytest

from textgenhub import endurance as e


def test_provider_selection_keeps_default_and_gemini_distinct():
    from textgenhub.webui import chatgpt, gemini

    try:
        e.select_provider("gemini")
        assert e.Conversation is gemini.Conversation
        assert e.ConversationError is gemini.ConversationError
        e.select_provider("chatgpt")
        assert e.Conversation is chatgpt.Conversation
    finally:
        e.select_provider("chatgpt")
def test_tested_commit_uses_repository_relative_pathspec(monkeypatch):
    root = Path(e.__file__).resolve().parents[2]

    def git(args, **kwargs):
        command = args[3:]
        if command == ["rev-parse", "--show-toplevel"]:
            return str(root)
        if command[0] == "ls-files":
            assert command[-1] == ":(top)src/textgenhub/endurance.py"
            return command[-1]
        if command[0] == "status":
            return ""
        if command == ["rev-parse", "HEAD"]:
            return "a" * 40
        raise AssertionError(command)

    monkeypatch.setattr(e.subprocess, "check_output", git)
    assert e.tested_commit() == "a" * 40


def test_verdict_requires_overnight_and_both_faults():
    data = dict(started=0, duration=28800, interval=900, testedCommit="a" * 40, lastRound=27900,
                scopeChecks=2, duplicateChecks=4, metrics=e.metrics(),
                coverageGaps=[], faultTypes=["client", "browser"],
                conversations=[{"requests": [{"phase": "verified"}] * 2} for _ in range(2)])
    data["metrics"].update(submitted=4, completed=4, retrievalSucceeded=4,
                           interruptionsDetected=2, interruptionsRecovered=2, duplicateSubmissions=0,
                           unintendedCreations=0, unintendedDeletions=0)
    assert e.verdict(data, 28800) == "pass"
    data["metrics"]["duplicateSubmissions"] = None
    assert e.verdict(data, 28800) == "incomplete"
    data["metrics"]["duplicateSubmissions"] = 0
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


def test_automatic_recovery_is_not_a_manual_intervention():
    data = {"metrics": e.metrics()}
    e.resume_evidence(data, automatic=True)
    e.resume_evidence(data, automatic=True)
    assert data["metrics"]["interruptionsDetected"] == 1
    assert data["metrics"]["manualInterventions"] == 0
    e.complete_process_recovery(data)
    assert data["metrics"]["interruptionsRecovered"] == 1
    e.resume_evidence(data, automatic=False)
    assert data["metrics"]["manualInterventions"] == 1


def test_supervisor_restarts_only_crashed_workers_from_checkpoint(tmp_path):
    checkpoint = tmp_path / "checkpoint.json"
    checkpoint.write_text("{}")
    with patch.object(e.subprocess, "run") as run:
        run.side_effect = [type("Result", (), {"returncode": 77})(), type("Result", (), {"returncode": 0})()]
        assert e.supervise(["--checkpoint", str(checkpoint), "--supervise"], checkpoint) == 0
        retry = run.call_args_list[1].args[0]
        assert "--resume" in retry and "--automatic-resume" in retry and "--supervise" not in retry
    with patch.object(e.subprocess, "run") as run:
        run.return_value.returncode = 2
        assert e.supervise(["--checkpoint", str(checkpoint), "--supervise"], checkpoint) == 2
        assert run.call_count == 1


def test_scope_and_duplicate_evidence_are_observed(tmp_path):
    class Fake:
        def __init__(self, handle):
            self.handle = handle
            self.checks = 0

        def verify(self, **kwargs):
            self.checks += 1
            return dict(verified=True, conversationId=self.handle,
                        visibleConversationIds=["a", "b"] + (["unexpected"] if self.checks > 1 else []))

        def wait(self, rid, **kwargs):
            return dict(state="completed", conversationId=self.handle)

        def retrieve(self, rid):
            return "TGH-" + rid

        @staticmethod
        def list():
            return {"conversations": [
                dict(handle=h, requests=[dict(requestId=r["id"], observedUserTurnCount=1, submissionCount=1)])
                for h, r in requests.items()]}

    clients = {h: Fake(h) for h in ("a", "b")}
    requests = {}

    async def send(handle, rid, prompt, interrupt):
        requests[handle] = dict(id=rid)
        return dict(conversationId=handle)

    import time
    data = dict(started=time.time(), duration=0.5, interval=900, session=0, metrics=e.metrics(),
                coverageGaps=[], conversations=[dict(handle=h, id=h, requests=[]) for h in clients])
    with patch.object(e, "Conversation", side_effect=lambda h: clients[h]) as conversation, patch.object(e, "submit", send):
        conversation.list.side_effect = Fake.list
        asyncio.run(e.run(tmp_path / "checkpoint.json", data))
    assert data["scopeChecks"] == 2
    assert data["metrics"]["unintendedCreations"] == 1
    assert data["metrics"]["unintendedDeletions"] == 0
    assert data["duplicateChecks"] == 2
    assert e.verdict(data, data["started"] + 0.1) == "fail"


@pytest.mark.parametrize("state", ["service_unavailable", "conversation_unavailable"])
def test_scope_retries_transient_browser_startup(tmp_path, state):
    import time

    calls = []

    class Fake:
        def __init__(self, handle):
            self.handle = handle

        def verify(self, **kwargs):
            calls.append(self.handle)
            if len(calls) <= 2:
                raise e.ConversationError(state, "starting")
            return dict(verified=True, conversationId=self.handle, visibleConversationIds=["a", "b"])

        def wait(self, *args, **kwargs):
            raise e.ConversationError("failed", "no request")

    async def no_delay(_):
        pass

    async def no_submit(*args):
        raise RuntimeError("stop after scope verification")

    data = dict(started=time.time(), duration=1, interval=900, session=0, metrics=e.metrics(), coverageGaps=[],
                conversations=[dict(handle=h, id=h, requests=[]) for h in ("a", "b")])
    with patch.object(e, "Conversation", Fake), patch.object(e, "submit", no_submit), patch.object(e.asyncio, "sleep", no_delay):
        asyncio.run(e.run(tmp_path / "checkpoint.json", data))
    assert data["scopeRecoveryAttempts"] == 1
    assert data["scopeChecks"] == 1
    assert not data["coverageGaps"]


def test_lost_acknowledgement_is_reconciled_without_replay(tmp_path):
    import time

    sent = {}

    class Fake:
        def __init__(self, handle):
            self.handle = handle

        def verify(self, **kwargs):
            return dict(verified=True, conversationId=self.handle, visibleConversationIds=["a", "b"])

        def wait(self, rid, **kwargs):
            return dict(state="completed", conversationId=self.handle)

        def retrieve(self, rid):
            return "TGH-" + rid

        @staticmethod
        def list():
            return dict(conversations=[dict(handle=h, requests=[dict(requestId=r, observedUserTurnCount=1)])
                                       for h, r in sent.items()])

    async def lost_ack(handle, rid, *args):
        assert handle not in sent
        sent[handle] = rid
        raise RuntimeError("acknowledgement lost")

    data = dict(started=time.time(), duration=0.1, interval=900, session=0, metrics=e.metrics(), coverageGaps=[],
                conversations=[dict(handle=h, id=h, requests=[]) for h in ("a", "b")])
    with patch.object(e, "Conversation", Fake), patch.object(e, "submit", lost_ack):
        asyncio.run(e.run(tmp_path / "checkpoint.json", data))
    assert len(sent) == 2
    assert data["metrics"]["retrievalSucceeded"] == 2
    assert data["metrics"]["interruptionsRecovered"] == 2


def test_retry_requires_live_absence_confirmation(tmp_path):
    import time

    attempts, confirmed = {}, []

    class Fake:
        def __init__(self, handle):
            self.handle = handle

        def confirm_unsubmitted(self, prompt, rid):
            confirmed.append(self.handle)
            return True

        def verify(self, **kwargs):
            return dict(verified=True, conversationId=self.handle, visibleConversationIds=["a", "b"])

        def wait(self, rid, **kwargs):
            return dict(state="completed", conversationId=self.handle)

        def retrieve(self, rid):
            return "TGH-" + rid

        @staticmethod
        def list():
            return dict(conversations=[dict(handle=h, requests=[dict(requestId=r, observedUserTurnCount=1)])
                                       for h, (r, _) in attempts.items()])

    async def send(handle, rid, *args):
        prior = attempts.get(handle, (rid, 0))[1]
        attempts[handle] = (rid, prior + 1)
        if not prior:
            raise e.ConversationError("service_unavailable", "before submission")
        return dict(conversationId=handle)

    async def no_delay(_):
        pass

    data = dict(started=time.time(), duration=0.1, interval=900, session=0, metrics=e.metrics(), coverageGaps=[],
                faultTypes=[], conversations=[dict(handle=h, id=h, requests=[]) for h in ("a", "b")])
    with patch.object(e, "Conversation", Fake), patch.object(e, "submit", send), patch.object(e.asyncio, "sleep", no_delay):
        asyncio.run(e.run(tmp_path / "checkpoint.json", data))
    assert sorted(confirmed) == ["a", "b"]
    assert all(count == 2 for _, count in attempts.values())
    assert data["metrics"]["retrievalSucceeded"] == 2


def test_resume_reconciles_without_resubmitting(tmp_path):
    checks = []

    class Fake:
        def __init__(self, handle):
            self.handle = handle

        def wait(self, rid, **kwargs):
            checks.append(rid)
            if len(checks) == 1:
                return dict(state="submission_outcome_uncertain", reason="completion_unverified")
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
    async def no_delay(_):
        pass

    with patch.object(e, "Conversation", Fake), patch.object(e, "submit", side_effect=AssertionError("replay")), \
            patch.object(e.asyncio, "sleep", no_delay):
        asyncio.run(e.run(tmp_path / "checkpoint.json", data))
    assert checks == ["r", "r"]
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

def test_scope_serializes_shared_browser_navigation(tmp_path):
    import threading
    import time
    active = 0
    peak = 0
    lock = threading.Lock()

    class Fake:
        def __init__(self, handle):
            self.handle = handle

        def verify(self, **kwargs):
            nonlocal active, peak
            with lock:
                active += 1
                peak = max(peak, active)
            time.sleep(0.02)
            with lock:
                active -= 1
            return dict(verified=True, conversationId=self.handle, visibleConversationIds=["a", "b"])

    class StopTest(BaseException):
        pass

    async def stop_submission(*args):
        raise StopTest()

    data = dict(started=time.time(), duration=1, interval=900, session=0, metrics=e.metrics(), coverageGaps=[],
                conversations=[dict(handle=h, id=h, requests=[]) for h in ("a", "b")])
    with patch.object(e, "Conversation", Fake), patch.object(e, "submit", stop_submission), pytest.raises(StopTest):
        asyncio.run(e.run(tmp_path / "checkpoint.json", data))
    assert peak == 1
    assert data["scopeChecks"] == 1

def test_submissions_serialize_shared_profile_but_retrieval_is_independent(tmp_path):
    import time
    active = 0
    peak = 0
    requests = {}

    class Fake:
        def __init__(self, handle):
            self.handle = handle

        def verify(self, **kwargs):
            return dict(verified=True, conversationId=self.handle, visibleConversationIds=["a", "b"])

        def wait(self, rid, **kwargs):
            return dict(state="completed", conversationId=self.handle)

        def retrieve(self, rid):
            return "TGH-" + rid

        @staticmethod
        def list():
            return dict(conversations=[dict(handle=h, requests=[dict(requestId=r, observedUserTurnCount=1,
                        submissionCount=1)]) for h, r in requests.items()])

    async def send(handle, rid, prompt, interrupt):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0.01)
        active -= 1
        requests[handle] = rid
        return dict(conversationId=handle)

    data = dict(started=time.time(), duration=0.2, interval=900, session=0, metrics=e.metrics(), coverageGaps=[],
                conversations=[dict(handle=h, id=h, requests=[]) for h in ("a", "b")])
    with patch.object(e, "Conversation", Fake), patch.object(e, "submit", send):
        asyncio.run(e.run(tmp_path / "checkpoint.json", data))
    assert peak == 1
    assert data["metrics"]["retrievalSucceeded"] == 2

def test_worker_reports_error_without_exposing_prompt(capsys):
    class Fake:
        def __init__(self, handle):
            pass

        def submit(self, prompt, request):
            raise e.ConversationError("service_unavailable", "private prompt")

    with patch.object(e, "Conversation", Fake):
        asyncio.run(e.worker("handle", "request", "private prompt"))
    result = json.loads(capsys.readouterr().out)
    assert result["workerError"] == "service_unavailable"
    assert "private" not in json.dumps(result)
