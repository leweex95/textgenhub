from unittest.mock import patch
import pytest
from textgenhub.webui.gemini import Gemini, ask, ConversationError


def test_gemini_passes_prompt_and_shared_session():
    with patch("textgenhub.webui.gemini.gemini.Conversation") as transport:
        conversation = transport.create.return_value
        conversation.wait.return_value = {"state": "completed"}
        conversation.retrieve.return_value = "READY"
        assert Gemini(session=3, timeout=30).chat("hello\nworld") == "READY"
    transport.create.assert_called_once_with(session=3)
    prompt, request_id = conversation.submit.call_args.args
    assert prompt == "hello\nworld"
    conversation.retrieve.assert_called_once_with(request_id)


def test_gemini_failure_exposes_recovery_identity():
    with patch("textgenhub.webui.gemini.gemini.Conversation") as transport:
        conversation = transport.create.return_value
        conversation.handle = "handle"
        conversation.submit.side_effect = ConversationError("submission_outcome_uncertain", "interrupted")
        with pytest.raises(ConversationError) as error:
            ask("hello")
        assert error.value.handle == "handle"
        assert error.value.request_id == conversation.submit.call_args.args[1]


def test_gemini_rejects_invalid_input():
    with pytest.raises(ValueError):
        ask("")
    with pytest.raises(ValueError):
        ask("hello", session=-1)


def test_scoped_gemini_uses_shared_node_transport(monkeypatch, tmp_path):
    from textgenhub.webui.gemini import recover_scope

    monkeypatch.setenv("TEXTGENHUB_CONVERSATION_SCOPE_FILE", str(tmp_path / "scope.json"))
    with patch("textgenhub.webui.gemini.gemini._scoped_cli") as cli:
        cli.return_value = "READY"
        assert ask("hello", session=3) == "READY"
        cli.assert_called_once_with(["--prompt-stdin", "--raw", "--timeout", "120", "--session", "3"], "hello")
        cli.return_value = '{"state":"idle"}'
        assert recover_scope() == {"state": "idle"}
