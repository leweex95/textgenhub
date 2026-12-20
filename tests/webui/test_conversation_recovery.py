import pytest
import subprocess

from textgenhub.webui.chatgpt import Conversation, ConversationError
from textgenhub.webui.chatgpt import conversation as transport


def test_stalled_subprocess_is_bounded_and_submission_remains_uncertain(monkeypatch):
    calls = []
    monkeypatch.delenv("TEXTGENHUB_OPERATION_TIMEOUT_SECONDS", raising=False)
    monkeypatch.setattr(transport, "_ensure_node_deps", lambda **kwargs: None)

    def stall(*args, **kwargs):
        calls.append(kwargs["timeout"])
        raise subprocess.TimeoutExpired(args[0], kwargs["timeout"])

    monkeypatch.setattr(transport.subprocess, "run", stall)
    with pytest.raises(ConversationError) as error:
        Conversation("handle").submit("prompt", "request")
    assert error.value.state == "submission_outcome_uncertain"
    assert calls == [300]
    with pytest.raises(ConversationError) as error:
        Conversation("handle").status("request", operation_timeout=2)
    assert error.value.state == "service_unavailable"
    assert calls == [300, 2]


def test_wait_bounds_browser_operation_by_remaining_deadline(monkeypatch):
    observed = []

    def status(*args, **kwargs):
        observed.append(kwargs["operation_timeout"])
        return {"state": "completed"}

    client = Conversation("handle")
    monkeypatch.setattr(client, "status", status)
    assert client.wait("request", timeout=3)["state"] == "completed"
    assert 0 < observed[0] <= 3


def test_wait_recovers_outage_and_preserves_separate_retrieval(monkeypatch):
    states = iter(["service_unavailable", "generating", "generating", "completed"])
    sleeps = []
    client = Conversation("handle")
    monkeypatch.setattr(client, "status", lambda *a, **kw: {"state": next(states)})
    monkeypatch.setattr("textgenhub.webui.chatgpt.conversation.time.sleep", sleeps.append)
    assert client.wait("request", timeout=60, poll_interval=1)["state"] == "completed"
    assert sleeps == [1, 1, 1]


def test_wait_stops_on_authentication_or_bounded_outage(monkeypatch):
    client = Conversation("handle")
    monkeypatch.setattr(client, "status", lambda *a, **kw: {"state": "authentication_required"})
    assert client.wait("request")["state"] == "authentication_required"
    monkeypatch.setattr(client, "status", lambda *a, **kw: {"state": "service_unavailable"})
    monkeypatch.setattr("textgenhub.webui.chatgpt.conversation.time.sleep", lambda _: None)
    assert client.wait("request", max_outage_polls=2)["state"] == "service_unavailable"


def test_wait_allows_terminal_marker_to_hydrate_after_reconnect(monkeypatch):
    states = iter([{"state": "submission_outcome_uncertain", "reason": "completion_unverified"},
                   {"state": "completed"}])
    client = Conversation("handle")
    monkeypatch.setattr(client, "status", lambda *a, **kw: next(states))
    monkeypatch.setattr(transport.time, "sleep", lambda _: None)
    assert client.wait("request", timeout=60, poll_interval=1)["state"] == "completed"


def test_retrieve_reports_machine_readable_not_ready(monkeypatch):
    monkeypatch.setattr("textgenhub.webui.chatgpt.conversation._run",
                        lambda *a, **kw: {"state": "generating"})
    with pytest.raises(ConversationError) as error:
        Conversation("handle").retrieve("request")
    assert error.value.state == "generating"


def test_reconcile_never_submits(monkeypatch):
    calls = []
    monkeypatch.setattr("textgenhub.webui.chatgpt.conversation._run",
                        lambda *a, **kw: calls.append(a) or {"state": "generating"})
    assert Conversation("handle").reconcile("request")["state"] == "generating"
    assert calls[0][0] == "status"
    with pytest.raises(ValueError):
        Conversation("handle").status("request", stable_seconds=-1)


def test_wait_distinguishes_local_contention_from_provider_outage(monkeypatch):
    client = Conversation("handle")
    states = iter([{"state": "service_unavailable", "reason": "operation_lock_busy"}] * 6 + [{"state": "completed"}])
    monkeypatch.setattr(client, "status", lambda *a, **kw: next(states))
    monkeypatch.setattr(transport.time, "sleep", lambda _: None)
    assert client.wait("request", timeout=60, max_outage_polls=2)["state"] == "completed"
    monkeypatch.setattr(client, "status", lambda *a, **kw: {"state": "service_unavailable", "reason": "browser_lock_unowned"})
    assert client.wait("request")["reason"] == "browser_lock_unowned"
