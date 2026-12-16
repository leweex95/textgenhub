import pytest
from pathlib import Path
from unittest.mock import patch, MagicMock
from textgenhub.core.provider import SimpleProvider

def _make_provider(name="chatgpt"):
    return SimpleProvider(name, f"{name}_cli.js", script_dir=Path("."))

def mock_popen(output=b'{"response": "ok"}', stdout_none=False):
    proc = MagicMock()
    proc.stdout = None if stdout_none else MagicMock()
    if not stdout_none:
        proc.stdout.read.return_value = output
    proc.wait.return_value = None
    proc.communicate.return_value = (output, None)
    proc.returncode = 0
    return patch("subprocess.Popen", return_value=MagicMock(__enter__=MagicMock(return_value=proc)))

def test_ask_success_and_errors():
    # 1. Standard success path
    with mock_popen(b'{"response": "hello"}'):
        assert _make_provider().ask("hi") == "hello"

    # 2. Validation & Parse errors
    with mock_popen(b"just logs"), pytest.raises(RuntimeError, match="did not produce JSON"):
        _make_provider().ask("hi")

    pretty_response = b'Browser log\n{\n  "response": "hello",\n  "html": ""\n}'
    with mock_popen(pretty_response):
        assert _make_provider().ask("hi") == "hello"

    with mock_popen(stdout_none=True), pytest.raises(RuntimeError, match="stdout is None"):
        _make_provider().ask("hi")

    # ponytail: ValueError is checked before Popen fires, but mock ensures isolation
    with mock_popen(), pytest.raises(ValueError, match="Prompt is required"):
        _make_provider("deepseek").ask(None)

    with mock_popen(b'{"error": "Timeout waiting for response"}'), pytest.raises(RuntimeError, match="Timeout waiting for response"):
        _make_provider("perplexity").ask("hi")

    # 3. Close flag shortcut
    with mock_popen(b""):
        assert _make_provider("chatgpt").ask(None, close=True) == ""

@pytest.mark.parametrize("name, expected_present, expected_absent", [
    ("chatgpt", ["--timeout", "--delete-chat"], ["--headless", "--keep-chat"]),
    ("deepseek", ["--headless"], []),
])
def test_provider_cli_flags(name, expected_present, expected_absent):
    with mock_popen() as m:
        _make_provider(name).ask("hi")
        cmd = m.call_args[0][0]
        for flag in expected_present:
            assert flag in cmd
        for flag in expected_absent:
            assert flag not in cmd


def test_persistent_chat_is_explicit_opt_out():
    with mock_popen() as m:
        assert _make_provider().ask("keep", delete_chat=False) == "ok"
        assert "--keep-chat" in m.call_args[0][0]
        assert "--delete-chat" not in m.call_args[0][0]
    with mock_popen(b"") as m:
        assert _make_provider().ask(None, close=True) == ""
        assert "--delete-chat" not in m.call_args[0][0]
        assert "--keep-chat" not in m.call_args[0][0]


def test_chat_deletion_flags_and_failure():
    with mock_popen() as m:
        proc = m.return_value.__enter__.return_value
        proc.returncode = 0
        assert _make_provider().ask("debug", delete_chat=True) == "ok"
        assert "--delete-chat" in m.call_args[0][0]
    with mock_popen(b'{"response": ""}') as m:
        m.return_value.__enter__.return_value.returncode = 0
        _make_provider().ask(None, delete_conversation="01234567-89ab-cdef-0123-456789abcdef")
        assert "--delete-conversation" in m.call_args[0][0]
    with mock_popen() as m:
        m.return_value.__enter__.return_value.returncode = 1
        with pytest.raises(RuntimeError, match="Chat deletion"):
            _make_provider().ask("debug", delete_chat=True)
    with pytest.raises(ValueError, match="only supported"):
        _make_provider("deepseek").ask("debug", delete_chat=True)

def test_chatgpt_long_utf8_prompt_uses_stdin_and_safe_error(capsys):
    prompt = "synthetic α" * 8000
    with mock_popen() as m:
        assert _make_provider().ask(prompt, delete_chat=True) == "ok"
        proc = m.return_value.__enter__.return_value
        assert "--prompt-stdin" in m.call_args[0][0]
        assert prompt not in m.call_args[0][0]
        proc.communicate.assert_called_once_with(input=prompt.encode("utf-8"))
    from textgenhub.core.provider import BrowserRequestError

    output = b'{"event":"prompt_sent","prompt":"SYNTHETIC_PRIVATE"}\n{"event":"error","stage":"generation","failure_class":"timeout","message":"SYNTHETIC_PRIVATE"}'
    with mock_popen(output) as m:
        m.return_value.__enter__.return_value.returncode = 1
        with pytest.raises(BrowserRequestError) as caught:
            _make_provider().ask(prompt, delete_chat=True)
        assert caught.value.stage == "generation"
        assert caught.value.failure_class == "timeout"
        assert "SYNTHETIC_PRIVATE" not in str(caught.value)
    assert "SYNTHETIC_PRIVATE" not in capsys.readouterr().out


def test_single_attempt_has_bounded_transport_and_never_replays():
    import subprocess
    from textgenhub.core.provider import BrowserRequestError, SINGLE_ATTEMPT_TRANSPORT_GRACE_SECONDS

    with mock_popen() as m:
        proc = m.return_value.__enter__.return_value
        assert _make_provider().ask("synthetic", timeout=90, max_trials=1) == "ok"
        proc.communicate.assert_called_once_with(input=b"synthetic",
                                                timeout=90 + SINGLE_ATTEMPT_TRANSPORT_GRACE_SECONDS)
        proc.kill.assert_not_called()
    with mock_popen() as m:
        proc = m.return_value.__enter__.return_value
        proc.communicate.side_effect = [
            subprocess.TimeoutExpired("synthetic", 210, output=b"PRIVATE"),
            (b"", None),
        ]
        with pytest.raises(BrowserRequestError) as caught:
            _make_provider().ask("synthetic", timeout=90, max_trials=1, delete_chat=True)
        assert caught.value.failure_class == "timeout"
        assert caught.value.stage == "unknown"
        assert "PRIVATE" not in str(caught.value)
        assert "do not replay" in str(caught.value)
        assert m.call_count == 1
        proc.kill.assert_called_once()
        assert proc.communicate.call_count == 2
