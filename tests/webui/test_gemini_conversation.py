import subprocess
from unittest.mock import patch

import pytest

from textgenhub.webui.gemini import Conversation, ConversationError
from textgenhub.webui.gemini import conversation as transport


def test_handle_and_request_survive_new_client():
    with patch.object(transport, "_run") as run:
        run.return_value = {"handle": "h", "session": 3}
        client = Conversation.create(session=None)
        assert client.session == 3
        run.assert_called_once_with("create")
        resumed = Conversation(client.handle)
        run.return_value = {"state": "submitted"}
        resumed.submit("hello\nworld", "r1")
        run.assert_called_with("submit", "--handle", "h", "--request-id", "r1", stdin="hello\nworld")
        run.return_value = {"response": "answer"}
        assert resumed.retrieve("r1") == "answer"


def test_recovery_checks_original_prompt_and_never_submits():
    with patch.object(transport, "_run", return_value={"state": "submitted"}) as run:
        Conversation("h").recover_created("r1", "original", "0123456789abcdef")
        run.assert_called_once_with("recover-created", "--handle", "h", "--request-id", "r1",
                                    "--id", "0123456789abcdef", stdin="original")


def test_submit_timeout_is_uncertain():
    with patch.object(transport, "_ensure_node_deps"), \
            patch.object(transport.subprocess, "run", side_effect=subprocess.TimeoutExpired("node", 1)):
        with pytest.raises(ConversationError) as error:
            Conversation("h").submit("hello", "r1")
    assert error.value.state == "submission_outcome_uncertain"
