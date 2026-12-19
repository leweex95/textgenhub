"""
Simple base provider for all text generation services.
"""
from pathlib import Path
import json
import subprocess
import warnings
from .. import _ensure_node_deps
from ..utils.scrape_response import extract_response_json


class BrowserRequestError(RuntimeError):
    """Content-free ChatGPT subprocess failure; no prompt, reply or path."""

    STAGES = frozenset({"session", "fresh_chat", "selection", "generation", "deletion", "completion", "unknown"})

    def __init__(self, message, *, stage="unknown", failure_class="unknown"):
        self.stage = stage if isinstance(stage, str) and stage in self.STAGES else "unknown"
        self.failure_class = failure_class if isinstance(failure_class, str) and failure_class in {
            "unknown", "timeout", "transport", "request_rejected", "malformed_response"
        } else "unknown"
        super().__init__(message)


def _chatgpt_failure(stdout, returncode):
    # Only use the small, allowlisted phase emitted by the CLI itself. Never
    # preserve raw exception text, stdout, URLs or browser response payloads.
    stage, category, reason = "unknown", "unknown", None
    if returncode == 3:
        stage, category = "session", "request_rejected"
    elif returncode == 2:
        category = "request_rejected"
    for line in stdout.splitlines():
        if not line.startswith('{"event":"error",'):
            continue
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if isinstance(event, dict) and event.get("event") == "error":
            stage = event.get("stage", "unknown")
            category = event.get("failure_class", "unknown")
            reason = event.get("selection_reason")
            break
    reasons = {"picker_missing", "model_menu_missing", "model_unavailable", "model_unverified",
               "effort_control_missing", "effort_unverified", "effort_unavailable", "unavailable", "ui_changed"}
    detail = f" ({reason})" if isinstance(reason, str) and reason in reasons else ""
    message = (f"ChatGPT model selection failed{detail}; check the picker and account access"
               if stage == "selection" else "Chat deletion or generation failed")
    return BrowserRequestError(message, stage=stage, failure_class=category)


SINGLE_ATTEMPT_TRANSPORT_GRACE_SECONDS = 120


class SimpleProvider:
    """Simple base class for all text generation providers"""

    def __init__(self, provider_name: str, cli_script: str, script_dir: Path):
        self.provider_name = provider_name
        self.cli_script = script_dir / cli_script
        self.node_path = "node"

    def ask(
        self,
        prompt: str | None,
        headless: bool = True,
        remove_cache: bool = True,
        debug: bool = False,
        timeout: int = 120,
        typing_speed: float | None = None,
        session: int | None = None,
        close: bool = False,
        max_trials: int = 10,
        delete_chat: bool | None = None,
        delete_conversation: str | None = None,
        model: str | None = None,
        effort: str | None = None,
        selection_failure: str = "error",
    ) -> str:
        """
        Send a prompt to the provider and get a response.

        Args:
            prompt (str | None): The prompt to send (None allowed if close=True for ChatGPT)
            headless (bool): Whether to run browser in headless mode
            remove_cache (bool): Whether to remove browser cache
            debug (bool): Whether to enable debug mode
            timeout (int): Timeout in seconds for the operation
            typing_speed (float | None): Typing speed in seconds per character (default: None for instant paste, > 0 for character-by-character typing)
            session (int | None): Specific ChatGPT session index to reuse (session-based provider only)
            close (bool): Close the browser session after the request (session-based provider only)
            max_trials (int): Maximum number of retries on rate limit (default: 10)

        Returns:
            str: The response from the provider
        """
        for name, value in (("model", model), ("effort", effort)):
            if value is not None and (not isinstance(value, str) or not value.strip() or
                                      len(value) > 100 or any(c in value for c in "\r\n\0")):
                raise ValueError(f"{name} must be a nonempty label of at most 100 characters")
        if selection_failure not in ("error", "warn"):
            raise ValueError("selection_failure must be 'error' or 'warn'")
        if self.provider_name != "chatgpt" and (model is not None or effort is not None):
            raise ValueError("Model selection is only supported for ChatGPT")
        if delete_chat is None:
            delete_chat = self.provider_name == "chatgpt" and bool(prompt)
        if (delete_chat or delete_conversation is not None) and self.provider_name != "chatgpt":
            raise ValueError("Chat deletion is only supported for ChatGPT")
        if (delete_chat and not prompt) or (delete_conversation is not None and (prompt is not None or delete_chat)):
            raise ValueError("Use delete_chat with a prompt or delete_conversation without a prompt")
        # Build command differently for the new session-based ChatGPT CLI which
        # no longer accepts --headless or --remove-cache. For that provider,
        # only pass supported flags: --prompt, --timeout and optionally --debug.
        if self.provider_name == "chatgpt":
            cmd = [self.node_path, str(self.cli_script), "--timeout", str(timeout), "--max-trials", str(max_trials)]
            if prompt is not None:
                cmd.append("--prompt-stdin")
            if typing_speed is not None:
                cmd.extend(["--typing-speed", str(typing_speed)])
            if debug:
                # The Node.js CLI treats presence of --debug as true
                cmd.append("--debug")
            if session is not None:
                cmd.extend(["--session", str(session)])
            if close:
                cmd.append("--close")
            if prompt is not None:
                cmd.append("--delete-chat" if delete_chat else "--keep-chat")
            if delete_conversation is not None:
                cmd.extend(["--delete-conversation", delete_conversation])
            if model is not None:
                cmd.extend(["--model", model])
            if effort is not None:
                cmd.extend(["--effort", effort])
            if model is not None or effort is not None:
                cmd.extend(["--selection-failure", selection_failure])
        else:
            # Non-ChatGPT WebUI providers accept headless/remove-cache flags
            if prompt is None:
                raise ValueError(f"Prompt is required for provider: {self.provider_name}")

            cmd = [
                self.node_path,
                str(self.cli_script),
                "--prompt",
                prompt,
                "--headless",
                str(headless).lower(),
                "--remove-cache",
                str(remove_cache).lower(),
                "--timeout",
                str(timeout),
            ]
            if typing_speed is not None:
                cmd.extend(["--typing-speed", str(typing_speed)])
            if debug:
                # These provider CLIs accept an explicit debug value
                cmd.append("--debug")
                cmd.append("true")

        _ensure_node_deps()
        # ChatGPT prompts may exceed Windows command-line limits. Send UTF-8
        # through a pipe, never in argv; communicate drains stdout concurrently.
        if self.provider_name == "chatgpt":
            try:
                with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                      stderr=subprocess.STDOUT, cwd=self.cli_script.parent) as proc:
                    if proc.stdout is None:
                        raise BrowserRequestError("Subprocess stdout is None")
                    request_bytes = prompt.encode("utf-8") if prompt is not None else None
                    if max_trials == 1:
                        # Browser polling has its own generation deadline.
                        # Allow bounded startup/deletion overhead, then terminate
                        # only the CLI. Its durable uncertain journal must remain;
                        # this is not proof of remote cancellation or permission
                        # to retry. Do not print potentially private subprocess output.
                        try:
                            raw_bytes, _ = proc.communicate(
                                input=request_bytes, timeout=timeout + SINGLE_ATTEMPT_TRANSPORT_GRACE_SECONDS)
                        except subprocess.TimeoutExpired:
                            proc.kill()
                            try:
                                proc.communicate(timeout=5)
                            except subprocess.TimeoutExpired:
                                pass
                            raise BrowserRequestError(
                                "Single-attempt browser transport deadline exceeded; outcome uncertain; do not replay",
                                stage="unknown", failure_class="timeout") from None
                    else:
                        raw_bytes, _ = proc.communicate(input=request_bytes)
                    stdout_text = raw_bytes.decode("utf-8", errors="replace")
            except OSError:
                raise BrowserRequestError("Browser subprocess launch failed", stage="session",
                                          failure_class="transport") from None
            if debug:
                print(stdout_text)
            if proc.returncode != 0:
                raise _chatgpt_failure(stdout_text, proc.returncode)
            for line in stdout_text.splitlines():
                if line.startswith('{"event":"model_selection_warning"'):
                    warnings.warn("ChatGPT model selection failed; continuing with the current UI selection",
                                  RuntimeWarning, stacklevel=2)
        else:
            with subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, cwd=self.cli_script.parent) as proc:
                if proc.stdout is not None:
                    raw_bytes = proc.stdout.read()
                    try:
                        stdout_text = raw_bytes.decode("utf-8")
                    except UnicodeDecodeError as e:
                        print(f"UnicodeDecodeError at byte {e.start}, replacing invalid bytes")
                        stdout_text = raw_bytes.decode("utf-8", errors="replace")

                    for line in stdout_text.splitlines():
                        print(line)
                else:
                    raise RuntimeError("Subprocess stdout is None. Failed to capture output.")
                proc.wait()

        if prompt is None and close and delete_conversation is None:
            return ""

        try:
            return extract_response_json(stdout_text)
        except ValueError as e:
            if self.provider_name == "chatgpt":
                raise BrowserRequestError("ChatGPT script did not produce JSON response",
                                          stage="completion", failure_class="malformed_response") from None
            raise RuntimeError(f"{self.provider_name} script did not produce JSON response: {e}") from e
