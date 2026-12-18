from textgenhub.webui.chatgpt import Conversation


def test_python_interface_separates_submission_from_retrieval(monkeypatch):
    calls = []

    def fake_run(*args, stdin=None):
        calls.append((args, stdin))
        if args[0] == "create":
            return {"handle": "durable-handle"}
        if args[0] == "submit":
            return {"requestId": "request-1", "status": "submitted"}
        if args[0] == "status":
            return {"requestId": "request-1", "status": "complete"}
        if args[0] == "retrieve":
            return {"response": "answer"}
        return {"disconnected": True}

    monkeypatch.setattr("textgenhub.webui.chatgpt.conversation._run", fake_run)
    first_process = Conversation.create(session=1)
    assert first_process.handle == "durable-handle"
    result = first_process.submit("question", "request-1")
    assert result["status"] == "submitted"

    # A new Python object models a caller process restarted with its saved handle.
    restarted_process = Conversation("durable-handle", session=1)
    assert restarted_process.status("request-1")["status"] == "complete"
    assert restarted_process.retrieve("request-1") == "answer"
    assert calls[1][1] == "question"
    assert calls[1][0][0] == "submit"
    assert calls[2][0][0] == "status"
    assert calls[3][0][0] == "retrieve"
    restarted_process.disconnect()


def test_attach_selects_id_or_url_interface(monkeypatch):
    calls = []
    monkeypatch.setattr("textgenhub.webui.chatgpt.conversation._run", lambda *args, **kwargs: calls.append(args) or {"handle": "h"})
    Conversation.attach("01234567-89ab-cdef-0123-456789abcdef")
    Conversation.attach("https://chatgpt.com/c/01234567-89ab-cdef-0123-456789abcdef")
    assert calls[0][:3] == ("attach", "--id", "01234567-89ab-cdef-0123-456789abcdef")
    assert calls[1][:3] == ("attach", "--url", "https://chatgpt.com/c/01234567-89ab-cdef-0123-456789abcdef")
