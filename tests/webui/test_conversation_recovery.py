import pytest

from textgenhub.webui.chatgpt import Conversation, ConversationError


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
