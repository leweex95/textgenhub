"""Google Gemini web UI provider using durable browser conversations."""
from uuid import uuid4
import json
import os
from pathlib import Path
import subprocess

from ... import _ensure_node_deps
from .conversation import Conversation, ConversationError


def ask(prompt: str, *, session: int | None = None, timeout: int = 120) -> str:
    if not isinstance(prompt, str) or not prompt.strip():
        raise ValueError("prompt must be nonempty")
    if session is not None and (type(session) is not int or session < 0):
        raise ValueError("session must be a nonnegative integer")
    if timeout <= 0:
        raise ValueError("timeout must be positive")
    if os.environ.get("TEXTGENHUB_CONVERSATION_SCOPE_FILE"):
        args = ["--prompt-stdin", "--raw", "--timeout", str(timeout)]
        if session is not None:
            args.extend(["--session", str(session)])
        return _scoped_cli(args, prompt)
    conversation = Conversation.create(session=session)
    request_id = str(uuid4())
    try:
        conversation.submit(prompt, request_id)
        status = conversation.wait(request_id, timeout=timeout)
        if status["state"] != "completed":
            raise ConversationError(status["state"], "Gemini response unavailable")
        return conversation.retrieve(request_id)
    except Exception as error:
        # Preserve the identifiers needed to reconcile an interrupted ask.
        error.handle = conversation.handle
        error.request_id = request_id
        raise


def recover_scope() -> dict:
    """Reconcile the pending scoped request and return its response when complete."""
    return json.loads(_scoped_cli(["--recover-scope"], ""))


def _scoped_cli(args: list[str], prompt: str) -> str:
    _ensure_node_deps()
    script = Path(__file__).with_name("gemini_cli.js")
    result = subprocess.run(["node", str(script), *args], input=prompt, text=True,
                            encoding="utf-8", capture_output=True, cwd=script.parent)
    if result.returncode:
        try:
            detail = json.loads(result.stderr.strip().splitlines()[-1])
        except (ValueError, IndexError):
            detail = {}
        error = ConversationError(detail.get("state", "service_unavailable"),
                                  detail.get("error", "Scoped Gemini operation failed"))
        error.handle = detail.get("handle")
        error.request_id = detail.get("requestId")
        raise error
    return result.stdout.rstrip("\r\n")
