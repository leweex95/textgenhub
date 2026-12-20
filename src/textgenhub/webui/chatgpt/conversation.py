"""Persistent, explicitly addressed ChatGPT conversations.

Each operation is a short-lived Node/Puppeteer process. Handles and request
state live in TextGenHub's application data directory and survive restarts.
"""
from __future__ import annotations

import json
import os
import subprocess
import time
from pathlib import Path
from typing import Any

from ... import _ensure_node_deps


class ConversationError(RuntimeError):
    """A persistent conversation operation failed with a machine-readable state."""

    def __init__(self, state: str, message: str, *, operation: str = 'unknown', error_kind: str = 'Error', reason: str = 'unspecified', retry_at: int | None = None):
        super().__init__(message)
        self.state = state
        self.operation = operation
        self.error_kind = error_kind
        self.reason = reason
        self.retry_at = retry_at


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

    @staticmethod
    def list() -> dict[str, Any]:
        """Inspect registered handles and request metadata without opening a browser."""
        return _run("list")

    @staticmethod
    def health() -> dict[str, Any]:
        """Return content-free local registry health counts."""
        return _run("health")

    def verify(self, *, include_visible: bool = False) -> dict[str, Any]:
        """Verify the addressed live conversation without submitting a prompt."""
        return _run("verify", "--handle", self.handle, *(["--include-visible"] if include_visible else []))

    @staticmethod
    def clear_restriction(*, session: int = 0, provider_available: bool = False) -> dict[str, Any]:
        """Clear a recorded restriction after the operator confirms provider availability."""
        if not provider_available:
            raise ValueError("Confirm provider availability before clearing a restriction")
        return _run("restriction-clear", "--session", str(session), "--confirm-provider-available")

    def clear_chat_block(self, *, chat_available: bool = False) -> dict[str, Any]:
        """Clear a provider chat hold after independently confirming availability."""
        if not chat_available:
            raise ValueError("Confirm chat availability before clearing a hold")
        return _run("chat-block-clear", "--handle", self.handle, "--confirm-chat-available")

    def submit(self, prompt: str, request_id: str) -> dict[str, Any]:
        """Submit once and return immediately; response retrieval is separate."""
        if not prompt or not request_id:
            raise ValueError("prompt and request_id are required")
        return _run("submit", "--handle", self.handle, "--request-id", request_id, stdin=prompt)

    def confirm_unsubmitted(self, prompt: str, request_id: str) -> bool:
        """Check the exact conversation and journal before retrying an unrecorded submission."""
        result = _run("confirm-unsubmitted", "--handle", self.handle, "--request-id", request_id, stdin=prompt)
        return result.get("confirmedUnsubmitted") is True

    def status(self, request_id: str, *, stable_seconds: float = 10,
               stall_seconds: float = 120, operation_timeout: float | None = None) -> dict[str, Any]:
        """Inspect the exact conversation and reconcile the saved request."""
        if not 0 <= stable_seconds <= 86400 or not 0 <= stall_seconds <= 86400:
            raise ValueError("Monitoring durations must be between 0 and 86400 seconds")
        return _run("status", "--handle", self.handle, "--request-id", request_id,
                    "--stable-ms", str(int(stable_seconds * 1000)),
                    "--stall-ms", str(int(stall_seconds * 1000)),
                    **({"timeout_seconds": operation_timeout} if operation_timeout is not None else {}))

    def reconcile(self, request_id: str, **monitoring: float) -> dict[str, Any]:
        """Reconcile a prior request without submitting or replaying it."""
        return self.status(request_id, **monitoring)

    def wait(self, request_id: str, *, timeout: float = 86400, poll_interval: float = 5,
             stable_seconds: float = 10, stall_seconds: float = 120,
             max_outage_polls: int = 5) -> dict[str, Any]:
        """Poll across reconnects; return the last state on timeout or a terminal condition."""
        if timeout <= 0 or poll_interval <= 0 or max_outage_polls < 1:
            raise ValueError("Timeout, poll interval and outage limit must be positive")
        deadline = time.monotonic() + timeout
        outages = 0
        unverified_since = None
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return {"state": "service_unavailable", "timedOut": True}
            try:
                status = self.status(request_id, stable_seconds=stable_seconds, stall_seconds=stall_seconds,
                                     operation_timeout=min(remaining, _operation_timeout()))
            except ConversationError as exc:
                if exc.state != "service_unavailable":
                    raise
                status = {"state": exc.state, "reason": ("operation_lock_busy" if str(exc) == "operation_lock_busy"
                                                       else "browser_operation_timeout")}
            state = status["state"]
            if status.get("reason") == "browser_lock_unowned":
                return status  # An unowned uncertain submission requires explicit disposition.
            if status.get("reason") == "provider_chat_open_block" and status.get("requiresConfirmation"):
                return status
            if status.get("reason") == "operation_lock_busy":
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return {**status, "timedOut": True}
                time.sleep(min(max(poll_interval, status.get("retryAfterMs", 2000) / 1000), remaining))
                continue
            if status.get("reason") in ("conversation_identity_unknown", "history_changed", "legacy_request_unverifiable", "duplicate_user_turn", "identity_mismatch"):
                return status
            if status.get("reason") == "completion_unverified":
                # A reconnected UI may hydrate the terminal marker after its text.
                unverified_since = unverified_since if unverified_since is not None else time.monotonic()
                if time.monotonic() - unverified_since >= 60:
                    return status
            else:
                unverified_since = None
            if state == "service_unavailable" or (
                    state == "conversation_unavailable" and status.get("permanent") is False):
                outages += 1
                if outages >= max_outage_polls:
                    return status
            else:
                outages = 0
                if state not in ("submitted", "generating", "submission_outcome_uncertain"):
                    return status
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return {**status, "timedOut": True}
            delay = max(poll_interval, status.get("retryAfterMs", 0) / 1000)
            time.sleep(min(delay, remaining))

    def retrieve(self, request_id: str) -> str:
        """Return a completed response, or raise if generation is unfinished."""
        result = _run("retrieve", "--handle", self.handle, "--request-id", request_id)
        if "response" not in result:
            raise ConversationError(result.get("state", "failed"), "Response is not available")
        return result["response"]

    def disconnect(self) -> None:
        """Release the local handle without closing or deleting its conversation."""
        _run("disconnect", "--handle", self.handle)


def _operation_timeout() -> float:
    value = float(os.environ.get("TEXTGENHUB_OPERATION_TIMEOUT_SECONDS", "300"))
    if not 0 < value <= 3600:
        raise ValueError("Operation timeout must be between 0 and 3600 seconds")
    return value


def _run(*args: str, stdin: str | None = None, timeout_seconds: float | None = None) -> dict[str, Any]:
    script = Path(__file__).with_name("conversation_cli.js")
    timeout = _operation_timeout() if timeout_seconds is None else min(timeout_seconds, _operation_timeout())
    if timeout <= 0:
        raise ValueError("Operation timeout must be positive")
    try:
        _ensure_node_deps(timeout=timeout)
    except subprocess.TimeoutExpired:
        raise ConversationError("service_unavailable", "Node dependency setup timed out") from None
    try:
        result = subprocess.run(["node", str(script), *args], input=stdin, text=True,
                                capture_output=True, encoding="utf-8", cwd=script.parent, timeout=timeout)
    except subprocess.TimeoutExpired:
        state = "submission_outcome_uncertain" if args and args[0] == "submit" else "service_unavailable"
        raise ConversationError(state, "Browser operation timed out; reconcile before retrying") from None
    if result.returncode:
        try:
            error = json.loads(result.stderr.strip().splitlines()[-1])
        except (ValueError, IndexError):
            error = {}
        raise ConversationError(error.get("state", "failed"), error.get("error", "Persistent ChatGPT operation failed"),
                                operation=error.get("operation", "unknown"), error_kind=error.get("errorKind", "Error"), reason=error.get("reason", "unspecified"), retry_at=error.get("retryAt"))
    try:
        return json.loads(result.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        raise RuntimeError("Persistent ChatGPT operation returned malformed output") from None
