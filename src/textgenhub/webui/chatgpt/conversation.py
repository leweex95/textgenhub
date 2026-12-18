"""Persistent, explicitly addressed ChatGPT conversations.

Each operation is a short-lived Node/Puppeteer process. Handles and request
state live in TextGenHub's application data directory and survive restarts.
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

from ... import _ensure_node_deps


class Conversation:
    """A persistent ChatGPT conversation handle.

    Use ``create`` or ``attach`` once, persist ``handle``, then call
    ``submit`` and later ``status``/``retrieve`` from any process.
    """

    def __init__(self, handle: str, *, session: int = 0):
        if not handle:
            raise ValueError("handle is required")
        self.handle = handle
        self.session = session

    @classmethod
    def create(cls, *, session: int = 0) -> "Conversation":
        """Create a durable local handle; ChatGPT assigns its URL on first submission."""
        data = _run("create", "--session", str(session))
        return cls(data["handle"], session=session)

    @classmethod
    def attach(cls, conversation: str, *, session: int = 0) -> "Conversation":
        """Attach to an existing ChatGPT /c/ UUID or URL."""
        flag = "--url" if conversation.startswith(("https://", "http://")) else "--id"
        data = _run("attach", flag, conversation, "--session", str(session))
        return cls(data["handle"], session=session)

    def submit(self, prompt: str, request_id: str) -> dict[str, Any]:
        """Submit once and return immediately; response retrieval is separate."""
        if not prompt or not request_id:
            raise ValueError("prompt and request_id are required")
        return _run("submit", "--handle", self.handle, "--request-id", request_id, stdin=prompt)

    def status(self, request_id: str) -> dict[str, Any]:
        """Return pending, generating, or complete status for a request."""
        return _run("status", "--handle", self.handle, "--request-id", request_id)

    def retrieve(self, request_id: str) -> str:
        """Return a completed response, or raise if generation is unfinished."""
        return _run("retrieve", "--handle", self.handle, "--request-id", request_id)["response"]

    def disconnect(self) -> None:
        """Release the local handle without closing or deleting its conversation."""
        _run("disconnect", "--handle", self.handle)


def _run(*args: str, stdin: str | None = None) -> dict[str, Any]:
    script = Path(__file__).with_name("conversation_cli.js")
    _ensure_node_deps()
    result = subprocess.run(["node", str(script), *args], input=stdin, text=True,
                            capture_output=True, encoding="utf-8", cwd=script.parent)
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or "Persistent ChatGPT operation failed")
    try:
        return json.loads(result.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        raise RuntimeError("Persistent ChatGPT operation returned malformed output") from None
