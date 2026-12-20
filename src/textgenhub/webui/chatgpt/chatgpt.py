"""
ChatGPT provider (web UI automation) - thin wrapper over chatgpt-session CLI
"""
from pathlib import Path
from ...core.provider import SimpleProvider


def ask(
    prompt: str,
    headless: bool = True,
    remove_cache: bool = True,
    debug: bool = False,
    timeout: int = 120,
    typing_speed: float | None = None,
    session: int | None = None,
    close: bool = False,
    max_trials: int = 10,
    delete_chat: bool | None = None,
    model: str | None = None,
    effort: str | None = None,
    selection_failure: str = "error",
) -> str:
    """
    Send a prompt to ChatGPT and get a response using the new session-based module.

    Args:
        prompt (str): The prompt to send to ChatGPT
        headless (bool): Ignored by session-based module (kept for compatibility)
        remove_cache (bool): Ignored by session-based module (kept for compatibility)
        debug (bool): Whether to enable debug mode
        timeout (int): Timeout in seconds for the operation
        typing_speed (float | None): Typing speed in seconds per character (default: None for instant paste, > 0 for character-by-character typing)
        session (int | None): Specific session index to reuse (when using the session-based CLI)
        close (bool): Close the browser session after the request completes
        max_trials (int): Maximum number of retries on rate limit (default: 10)
        delete_chat (bool | None): Delete a fresh disposable chat after the response by default; False preserves a persistent conversation.
        model: Exact model label shown in the ChatGPT picker.
        effort: Exact power level shown in the picker.
        selection_failure: "error" prevents submission on selection failure, "warn" continues with the current UI selection.

    Returns:
        str: The response from ChatGPT
    """
    provider = SimpleProvider("chatgpt", "chatgpt_cli.js", script_dir=Path(__file__).parent)
    return provider.ask(
        prompt,
        headless=headless,
        remove_cache=remove_cache,
        debug=debug,
        timeout=timeout,
        typing_speed=typing_speed,
        session=session,
        close=close,
        max_trials=max_trials,
        delete_chat=delete_chat,
        model=model,
        effort=effort,
        selection_failure=selection_failure,
    )


def close(session: int | None = None) -> None:
    """
    Close the browser session for ChatGPT.

    Args:
        session (int | None): Specific session index to close (default: last used)
    """
    provider = SimpleProvider("chatgpt", "chatgpt_cli.js", script_dir=Path(__file__).parent)
    provider.ask(None, session=session, close=True)


def delete_chat(conversation_id: str, session: int | None = None) -> None:
    """Delete the explicitly identified ChatGPT conversation."""
    provider = SimpleProvider("chatgpt", "chatgpt_cli.js", script_dir=Path(__file__).parent)
    provider.ask(None, session=session, delete_conversation=conversation_id)
