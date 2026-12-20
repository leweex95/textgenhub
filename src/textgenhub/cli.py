#!/usr/bin/env python3
"""
Unified CLI for TextGenHub - routes to different LLM providers
"""
import sys
import argparse
import json
import os
import subprocess
import time
from pathlib import Path
from datetime import datetime
from textgenhub import _ensure_node_deps


def _get_default_chatgpt_user_data_dir() -> str:
    env_profile = os.environ.get("CHATGPT_PROFILE")
    if env_profile:
        return env_profile

    if os.name == "nt":
        user_profile = os.environ.get("USERPROFILE")
        if user_profile:
            return str(Path(user_profile) / "AppData" / "Local" / "chromium-chatgpt-sessions")

    home = os.environ.get("HOME") or str(Path.home())
    return str(Path(home) / ".config" / "chromium-chatgpt-sessions")


def _get_central_sessions_dir() -> str:
    if os.name == "nt":
        user_profile = os.environ.get("USERPROFILE")
        if user_profile:
            return str(Path(user_profile) / "AppData" / "Local" / "chromium-chatgpt-sessions")

    home = os.environ.get("HOME") or str(Path.home())
    return str(Path(home) / ".config" / "chromium-chatgpt-sessions")


def _get_sessions_file_path() -> Path:
    if os.name == "nt":
        local_app_data = os.environ.get("LOCALAPPDATA")
        if local_app_data:
            central_path = Path(local_app_data) / "textgenhub" / "sessions.json"
        else:
            user_profile = os.environ.get("USERPROFILE")
            if user_profile:
                central_path = Path(user_profile) / "AppData" / "Local" / "textgenhub" / "sessions.json"
            else:
                home = os.environ.get("HOME") or str(Path.home())
                central_path = Path(home) / ".local" / "share" / "textgenhub" / "sessions.json"
    else:
        home = os.environ.get("HOME") or str(Path.home())
        central_path = Path(home) / ".local" / "share" / "textgenhub" / "sessions.json"

    # Migration logic: if local sessions.json exists but central doesn't, migrate it
    local_path = Path("sessions.json")
    if local_path.exists() and not central_path.exists():
        try:
            central_path.parent.mkdir(parents=True, exist_ok=True)
            import shutil
            shutil.copy2(local_path, central_path)
            # Rename local to avoid confusion
            local_path.rename("sessions.json.migrated")
            print(f"[INFO] Migrated local sessions.json to {central_path}", file=sys.stderr)
        except Exception as e:
            print(f"[WARNING] Failed to migrate local sessions.json: {e}", file=sys.stderr)

    return central_path


def _bootstrap_sessions_json(sessions_path: Path) -> dict:
    sessions_path.parent.mkdir(parents=True, exist_ok=True)
    now = datetime.now().isoformat()
    data = {
        "sessions": [
            {
                "index": 0,
                "id": "chatgpt-session-bootstrap",
                "debugPort": 9222,
                "userDataDir": _get_central_sessions_dir(),
                "createdAt": now,
                "lastUsed": now,
                "loginStatus": "unknown",
                "provider": "chatgpt",
            }
        ],
        "default_session": 0,
        "metadata": {
            "created": now,
            "last_updated": now,
            "last_active_session_index": 0,
            "session_cursor": 0,
        },
    }
    sessions_path.write_text(json.dumps(data, indent=2), encoding="utf-8")
    return data


def log_info(message: str):
    """Log an info message"""
    print(f"[INFO] {message}", file=sys.stderr)


def log_error(message: str, error_message: str = None):
    """Log an error message"""
    print(f"[ERROR] {message}", file=sys.stderr)
    if error_message:
        print(f"[ERROR] Details: {error_message}", file=sys.stderr)


def categorize_error(error_message: str) -> str:
    """Categorize error based on error message content"""
    error_lower = error_message.lower()

    if "timeout" in error_lower:
        return "timeout"
    elif "login" in error_lower or "auth" in error_lower:
        return "authentication"
    elif "chrome" in error_lower or "browser" in error_lower:
        return "browser"
    elif "network" in error_lower or "connection" in error_lower:
        return "network"
    elif "json" in error_lower or "parse" in error_lower:
        return "parsing"
    elif "api key" in error_lower or "authentication failed" in error_lower:
        return "authentication"
    elif "rate limit" in error_lower:
        return "rate_limit"
    else:
        return "unknown"


def get_error_message(error_type: str) -> dict:
    """Get error message details for a given error type"""
    error_messages = {
        "timeout": {
            "title": "Operation Timeout",
            "description": "The operation took too long to complete.",
            "recovery": "Try increasing the timeout with --timeout parameter or check your internet connection."
        },
        "authentication": {
            "title": "Authentication Error",
            "description": "Failed to authenticate with the service.",
            "recovery": "Check your credentials and ensure you have access to the service."
        },
        "browser": {
            "title": "Browser Error",
            "description": "Issue with browser automation.",
            "recovery": "Ensure Chrome is installed and try restarting the application."
        },
        "network": {
            "title": "Network Error",
            "description": "Network connectivity issue.",
            "recovery": "Check your internet connection and try again."
        },
        "parsing": {
            "title": "Data Parsing Error",
            "description": "Failed to parse response data.",
            "recovery": "This might be a temporary issue. Try again or contact support."
        },
        "rate_limit": {
            "title": "Rate Limit Exceeded",
            "description": "The API rate limit was exceeded.",
            "recovery": "Wait a moment and try again, or check your API plan limits."
        },
        "unknown": {
            "title": "Unknown Error",
            "description": "An unexpected error occurred.",
            "recovery": "Check the error details and try again. If the problem persists, contact support."
        }
    }

    return error_messages.get(error_type, error_messages["unknown"])


def run_webui_provider(
    provider: str,
    prompt: str | None,
    headless: bool = True,
    output_format: str = "json",
    timeout: int = 120,
    typing_speed: float | None = None,
    session_index: int | None = None,
    close: bool = False,
    max_trials: int = 10,
    delete_chat: bool | None = None,
    delete_conversation: str | None = None,
    model: str | None = None,
    effort: str | None = None,
    selection_failure: str = "error",
):
    """Run using the headless browser method for any provider"""
    provider_map = {"chatgpt": "chatgpt", "deepseek": "deepseek", "perplexity": "perplexity", "grok": "grok"}

    if provider not in provider_map:
        raise ValueError(f"Unknown provider: {provider}")

    root = Path(__file__).parent
    # All web UI provider scripts now live under webui/<name>/
    script_name = f"{provider_map[provider]}_cli.js"
    script = root / "webui" / provider_map[provider] / script_name

    if not script.exists():
        raise FileNotFoundError(f"Script not found: {script}")

    cmd = [
        "node",
        str(script),
    ]

    if prompt is not None:
        cmd.extend(["--prompt", prompt])

    # Only add provider-specific flags (not for the new chatgpt session-based module)
    if provider != "chatgpt":
        if prompt is None:
            raise ValueError(f"Prompt is required for provider: {provider}")

        if headless:
            cmd.append("--headless")

        # Add output format flag for providers that support it
        if output_format == "html":
            cmd.extend(["--output-format", "html"])

        # Add typing speed if specified
        if typing_speed is not None:
            cmd.extend(["--typing-speed", str(typing_speed)])

        # Force disable debug output for clean CLI output
        cmd.extend(["--debug", "false"])
    else:
        # For the new chatgpt (session-based module), only use supported flags
        cmd.extend(["--timeout", str(timeout)])
        cmd.extend(["--max-trials", str(max_trials)])
        if output_format == "html":
            cmd.append("--html")
        elif output_format == "raw":
            cmd.append("--raw")
        # Add typing speed if specified
        if typing_speed is not None:
            cmd.extend(["--typing-speed", str(typing_speed)])
        if session_index is not None:
            cmd.extend(["--session", str(session_index)])
        if close:
            cmd.append("--close")
        if prompt is not None:
            cmd.append("--keep-chat" if delete_chat is False else "--delete-chat")
        if delete_conversation is not None:
            cmd.extend(["--delete-conversation", delete_conversation])
        if model is not None:
            cmd.extend(["--model", model])
        if effort is not None:
            cmd.extend(["--effort", effort])
        if model is not None or effort is not None:
            cmd.extend(["--selection-failure", selection_failure])

    _ensure_node_deps()
    result = subprocess.run(cmd, capture_output=True, text=True, cwd=root, encoding="utf-8", errors="replace")
    for line in result.stderr.splitlines():
        if line.startswith('{"event":"model_selection_warning"'):
            print(line, file=sys.stderr)
    if result.returncode != 0:
        raise Exception(f"{provider.capitalize()} method failed:\n{result.stderr}")

    # Try to extract JSON from stdout, ignoring debug output
    stdout_content = (result.stdout or "").strip()

    # Special handling for raw format in chatgpt with --raw flag
    if provider == "chatgpt" and output_format == "raw":
        # In raw mode, filter out JSON log lines and keep only plain text response
        lines = stdout_content.split("\n")
        response_lines = []
        for line in lines:
            line = line.strip()
            if line and not line.startswith("{"):
                # This is not a JSON line, it's part of the response
                response_lines.append(line)
        response_text = "\n".join(response_lines)
        return response_text, ""

    # Use extract_response_json from utils for consistent handling
    try:
        from textgenhub.utils.scrape_response import extract_response_json

        response_text = extract_response_json(stdout_content)
        return response_text, ""
    except ValueError:
        # Fallback to old logic
        # Find the last JSON object in the output
        json_start = stdout_content.rfind("{")
        json_end = stdout_content.rfind("}") + 1

        if json_start >= 0 and json_end > json_start:
            json_str = stdout_content[json_start:json_end]
            try:
                output_data = json.loads(json_str)
                # Handle nested JSON from Node.js scripts
                if isinstance(output_data, dict) and "response" in output_data:
                    response_text = output_data.get("response", "")
                    html_content = output_data.get("html", "")
                else:
                    response_text = str(output_data)
                    html_content = ""
                return response_text, html_content
            except json.JSONDecodeError:
                pass

        # Fallback: return the entire stdout if no JSON found
        return stdout_content, ""


def main():
    parser = argparse.ArgumentParser(description="TextGenHub CLI - Unified interface for LLM providers", prog="textgenhub")
    subparsers = parser.add_subparsers(dest="provider", help="LLM provider")

    # Sessions subcommand (ChatGPT only)
    sessions_parser = subparsers.add_parser("sessions", help="Manage ChatGPT browser sessions")
    sessions_subparsers = sessions_parser.add_subparsers(dest="action", help="sessions action")
    sessions_subparsers.add_parser("list", help="List available sessions")
    sessions_subparsers.add_parser("path", help="Show the path to the central sessions.json file")
    init_parser = sessions_subparsers.add_parser("init", help="Create a new session (opens browser for login)")
    init_parser.add_argument("--index", type=int, help="Specific session index to create or regenerate")

    conversation_parser = subparsers.add_parser("conversation", help="Manage persistent, explicitly addressed ChatGPT conversations")
    conversation_subparsers = conversation_parser.add_subparsers(dest="conversation_action", required=True)
    for action in ("list", "health"):
        conversation_subparsers.add_parser(action, help=f"Inspect persistent conversation {action}")
    clear_restriction = conversation_subparsers.add_parser("clear-restriction", help="Clear a restriction after confirming provider availability")
    clear_restriction.add_argument("--session", type=int, default=0)
    clear_restriction.add_argument("--confirm-provider-available", action="store_true", required=True)
    clear_chat = conversation_subparsers.add_parser("clear-chat-block", help="Clear a chat hold after confirming availability")
    clear_chat.add_argument("--handle", required=True)
    clear_chat.add_argument("--confirm-chat-available", action="store_true", required=True)
    create_conversation = conversation_subparsers.add_parser("create", help="Create a persistent conversation handle")
    create_conversation.add_argument("--session", type=int, default=0)
    attach_conversation = conversation_subparsers.add_parser("attach", help="Attach to a ChatGPT conversation URL or UUID")
    attach_conversation.add_argument("target")
    attach_conversation.add_argument("--session", type=int, default=0)
    submit_conversation = conversation_subparsers.add_parser("submit", help="Submit one prompt using a unique request ID")
    submit_conversation.add_argument("--handle", required=True)
    submit_conversation.add_argument("--request-id", required=True)
    submit_conversation.add_argument("--prompt", required=True)
    for action in ("status", "retrieve", "disconnect", "reconcile", "wait"):
        op = conversation_subparsers.add_parser(action)
        op.add_argument("--handle", required=True)
        if action != "disconnect":
            op.add_argument("--request-id", required=True)
        if action in ("status", "reconcile", "wait"):
            op.add_argument("--stable-seconds", type=float, default=10)
            op.add_argument("--stall-seconds", type=float, default=120)
        if action == "wait":
            op.add_argument("--timeout", type=float, default=86400)
            op.add_argument("--poll-interval", type=float, default=5)

    # ChatGPT subcommand
    chatgpt_parser = subparsers.add_parser("chatgpt", help="ChatGPT via OpenAI")
    chatgpt_parser.add_argument("--prompt", required=False, help="Prompt to send to ChatGPT (uses rotating questions if not provided)")
    chatgpt_parser.add_argument("--timeout", type=int, default=120, help="Timeout in seconds (extension mode only)")
    chatgpt_parser.add_argument("--max-trials", type=int, default=10, help="Maximum number of retries on rate limit (default: 10)")
    chatgpt_parser.add_argument("--headless", action="store_true", default=True, help="Run headless")
    chatgpt_parser.add_argument("--output-format", choices=["json", "html", "raw"], default="json", help="Output format (default: json)")
    chatgpt_parser.add_argument("--typing-speed", type=float, default=None, help="Typing speed in seconds per character (default: None for instant paste, > 0 for character-by-character typing)")
    chatgpt_parser.add_argument("--session", type=int, help="Explicit session index to use")
    chatgpt_parser.add_argument("--model", help="Exact ChatGPT model picker label")
    chatgpt_parser.add_argument("--effort", help="Exact Power level, such as High")
    chatgpt_parser.add_argument("--selection-failure", choices=["error", "warn"], default="error",
                                help="Stop before submission or warn and continue if selection fails")
    chatgpt_parser.add_argument("--close", action="store_true", help="Close browser session after completion")

    deletion_group = chatgpt_parser.add_mutually_exclusive_group()
    deletion_group.add_argument("--delete-chat", action="store_true", default=None, help="Use and delete a fresh disposable conversation (default)")
    deletion_group.add_argument("--keep-chat", dest="delete_chat", action="store_false", help="Keep and resume a persistent conversation")
    chatgpt_parser.set_defaults(delete_chat=None)

    gemini_parser = subparsers.add_parser("gemini", help="Gemini via a shared browser session")
    gemini_parser.add_argument("--prompt", required=True, help="Message to send")
    gemini_parser.add_argument("--session", type=int, help="Existing browser session index")
    gemini_parser.add_argument("--timeout", type=int, default=120, help="Response timeout in seconds")
    gemini_parser.add_argument("--output-format", choices=["json", "raw"], default="json")
    deletion_group.add_argument("--delete-conversation", metavar="ID", help="Delete an explicit conversation ID without a prompt")

    # DeepSeek subcommand
    deepseek_parser = subparsers.add_parser("deepseek", help="DeepSeek Chat")
    deepseek_parser.add_argument("--prompt", required=True, help="Message to send")
    deepseek_parser.add_argument("--headless", action="store_true", default=True, help="Run headless")
    deepseek_parser.add_argument("--output-format", choices=["json", "html"], default="json", help="Output format (default: json)")
    deepseek_parser.add_argument("--typing-speed", type=float, default=None, help="Typing speed in seconds per character (default: None for instant paste, > 0 for character-by-character typing)")

    # Perplexity subcommand
    perplexity_parser = subparsers.add_parser("perplexity", help="Perplexity AI")
    perplexity_parser.add_argument("--prompt", required=True, help="Message to send")
    perplexity_parser.add_argument("--headless", action="store_true", default=True, help="Run headless")
    perplexity_parser.add_argument("--output-format", choices=["json", "html"], default="json", help="Output format (default: json)")
    perplexity_parser.add_argument("--typing-speed", type=float, default=None, help="Typing speed in seconds per character (default: None for instant paste, > 0 for character-by-character typing)")

    # Grok subcommand
    grok_parser = subparsers.add_parser("grok", help="Grok (X.com)")
    grok_parser.add_argument("--prompt", required=True, help="Message to send")
    grok_parser.add_argument("--headless", action="store_true", default=True, help="Run headless")
    grok_parser.add_argument("--output-format", choices=["json", "html"], default="json", help="Output format (default: json)")
    grok_parser.add_argument("--typing-speed", type=float, default=None, help="Typing speed in seconds per character (default: None for instant paste, > 0 for character-by-character typing)")

    # Ollama subcommand
    ollama_parser = subparsers.add_parser("ollama", help="Ollama locally-hosted LLM")
    ollama_parser.add_argument("--prompt", required=True, help="Prompt to send to Ollama")
    ollama_parser.add_argument("--model", type=str, default=None, help="Ollama model name (default: $OLLAMA_MODEL or llama3)")
    ollama_parser.add_argument("--host", type=str, default=None, help="Ollama host (default: $OLLAMA_HOST or localhost)")
    ollama_parser.add_argument("--port", type=int, default=None, help="Ollama port (default: $OLLAMA_PORT or 11434)")
    ollama_parser.add_argument("--system-prompt", type=str, default=None, help="Optional system prompt")
    ollama_parser.add_argument("--timeout", type=int, default=120, help="Timeout in seconds")
    ollama_parser.add_argument("--output-format", choices=["json", "raw"], default="json", help="Output format")

    # DeepSeek API subcommand
    deepseek_api_parser = subparsers.add_parser("deepseek-api", help="DeepSeek LLM via official API key")
    deepseek_api_parser.add_argument("--prompt", required=True, help="Prompt to send to DeepSeek API")
    deepseek_api_parser.add_argument("--api-key", type=str, default=None, help="DeepSeek API key (default: $DEEPSEEK_API_KEY)")
    deepseek_api_parser.add_argument("--model", type=str, default=None, help="DeepSeek model (default: $DEEPSEEK_MODEL or deepseek-flash)")
    deepseek_api_parser.add_argument("--system-prompt", type=str, default=None, help="Optional system prompt")
    deepseek_api_parser.add_argument("--temperature", type=float, default=None, help="Sampling temperature")
    deepseek_api_parser.add_argument("--max-tokens", type=int, default=None, help="Max output tokens")
    deepseek_api_parser.add_argument("--timeout", type=int, default=120, help="Timeout in seconds")
    deepseek_api_parser.add_argument("--output-format", choices=["json", "raw"], default="json", help="Output format")

    args = parser.parse_args()

    if not args.provider:
        parser.print_help()
        sys.exit(1)

    try:
        timestamp = datetime.now().isoformat()

        if args.provider == "sessions":
            sessions_path = _get_sessions_file_path()

            if args.action == "path":
                print(str(sessions_path))
                sys.exit(0)

            if args.action == "list":
                print("=" * 60, file=sys.stderr)
                print(f"CENTRAL SESSIONS FILE: {sessions_path}", file=sys.stderr)
                print("=" * 60 + "\n", file=sys.stderr)
                if not sessions_path.exists():
                    sessions_data = _bootstrap_sessions_json(sessions_path)
                else:
                    sessions_data = json.loads(sessions_path.read_text(encoding="utf-8"))
                sessions = sessions_data.get("sessions", [])
                if not sessions:
                    print("No sessions found. Create one with: poetry run textgenhub sessions init", file=sys.stderr)
                    sys.exit(1)

                for session in sessions:
                    idx = session.get("index")
                    debug_port = session.get("debugPort")
                    user_data_dir = session.get("userDataDir")
                    last_used = session.get("lastUsed")
                    login_status = session.get("loginStatus")
                    conv_id = session.get("lastConversationId")
                    print(f"{idx}\tport={debug_port}\tlogin={login_status}\tlastUsed={last_used}\tconv={conv_id}\tprofile={user_data_dir}")

                sys.exit(0)

            if args.action == "init":
                root = Path(__file__).parent
                script = root / "webui" / "chatgpt" / "init_session.js"
                if not script.exists():
                    raise FileNotFoundError(f"Script not found: {script}")

                cmd = ["node", str(script)]
                if hasattr(args, 'index') and args.index is not None:
                    cmd.extend(["--index", str(args.index)])
                _ensure_node_deps()
                result = subprocess.run(cmd, text=True, cwd=root, encoding="utf-8", errors="replace")
                sys.exit(result.returncode)

            sessions_parser.print_help()
            sys.exit(1)

        if args.provider == "conversation":
            from textgenhub.webui.chatgpt import Conversation
            if args.conversation_action in ("list", "health"):
                print(json.dumps(getattr(Conversation, args.conversation_action)()))
            elif args.conversation_action == "clear-restriction":
                print(json.dumps(Conversation.clear_restriction(session=args.session, provider_available=args.confirm_provider_available)))
            elif args.conversation_action == "clear-chat-block":
                print(json.dumps(Conversation(args.handle).clear_chat_block(chat_available=args.confirm_chat_available)))
            elif args.conversation_action == "create":
                client = Conversation.create(session=args.session)
                print(json.dumps({"handle": client.handle}))
            elif args.conversation_action == "attach":
                client = Conversation.attach(args.target, session=args.session)
                print(json.dumps({"handle": client.handle}))
            else:
                client = Conversation(args.handle)
                if args.conversation_action == "submit":
                    result = client.submit(args.prompt, args.request_id)
                    print(json.dumps(result))
                elif args.conversation_action == "status":
                    print(json.dumps(client.status(args.request_id)))
                elif args.conversation_action == "retrieve":
                    print(client.retrieve(args.request_id))
                elif args.conversation_action in ("status", "reconcile", "wait"):
                    options = dict(stable_seconds=args.stable_seconds, stall_seconds=args.stall_seconds)
                    if args.conversation_action == "wait":
                        options.update(timeout=args.timeout, poll_interval=args.poll_interval)
                    print(json.dumps(getattr(client, args.conversation_action)(args.request_id, **options)))
                else:
                    client.disconnect()
                    print(json.dumps({"handle": client.handle, "disconnected": True}))
            sys.exit(0)

        if args.provider == "gemini":
            from textgenhub.webui.gemini import ask as gemini_ask

            response_text = gemini_ask(args.prompt, session=args.session, timeout=args.timeout)
            if args.output_format == "raw":
                print(response_text)
            else:
                print(json.dumps({"provider": "gemini", "method": "browser", "timestamp": timestamp,
                                  "prompt": args.prompt, "response": response_text}, ensure_ascii=False, indent=2))

        elif args.provider == "chatgpt":
            if args.delete_chat and not args.prompt:
                chatgpt_parser.error("--delete-chat requires --prompt")
            if args.delete_conversation is not None and args.prompt is not None:
                chatgpt_parser.error("--delete-conversation cannot be combined with --prompt")
            # Use provided prompt or rotating question from JSON
            if args.prompt is not None:
                actual_prompt = args.prompt
                print(f"[ChatGPT] Using provided prompt: {actual_prompt[:60]}...", file=sys.stderr)
            elif args.delete_conversation is not None:
                actual_prompt = None
            elif args.close:
                actual_prompt = None
                print("[ChatGPT] Closing session...", file=sys.stderr)
            else:
                # Load questions from JSON file and cycle through them
                questions_file = Path(__file__).parent / "questions.json"
                if questions_file.exists():
                    try:
                        with open(questions_file, "r", encoding="utf-8") as f:
                            questions = json.load(f)
                        if not questions:
                            raise ValueError("questions.json is empty")
                        # Use a simple rotation based on current time

                        question_index = int(time.time()) % len(questions)
                        actual_prompt = questions[question_index]
                        print(f"[ChatGPT] Using rotating question {question_index + 1}/{len(questions)}: {actual_prompt[:60]}...", file=sys.stderr)
                    except Exception as e:
                        print(f"[ChatGPT] Failed to load questions.json ({e})", file=sys.stderr)
                        print("[ChatGPT] Please ensure questions.json exists and contains valid questions", file=sys.stderr)
                        sys.exit(1)
                else:
                    print("[ChatGPT] questions.json not found", file=sys.stderr)
                    print("[ChatGPT] Please create questions.json with sophisticated prompts about visiting Ukraine during the war", file=sys.stderr)
                    sys.exit(1)

            # Default to new user-data-persisting browser provider
            response_text, html_content = run_webui_provider(
                "chatgpt",
                actual_prompt,
                args.headless,
                args.output_format,
                args.timeout,
                args.typing_speed,
                session_index=args.session,
                close=args.close,
                max_trials=args.max_trials,
                delete_chat=args.delete_chat,
                delete_conversation=args.delete_conversation,
                model=args.model,
                effort=args.effort,
                selection_failure=args.selection_failure,
            )
            method = "headless"

            if args.output_format == "html":
                # For HTML format, use response_text if it contains HTML, otherwise use html_content
                output_html = response_text if response_text.startswith("<") else html_content
                print(output_html)
            elif args.output_format == "raw":
                # For raw format, just print the response text without any formatting
                print(response_text)
            else:
                # JSON output with metadata
                result = {"provider": "chatgpt", "method": method, "timestamp": timestamp, "prompt": actual_prompt, "response": response_text, "html": html_content}
                print(json.dumps(result, indent=2))

        elif args.provider == "deepseek":
            print("[DeepSeek] Using headless browser method...", file=sys.stderr)
            response_text, html_content = run_webui_provider("deepseek", args.prompt, args.headless, args.output_format, timeout=120, typing_speed=args.typing_speed)

            if args.output_format == "html":
                print(html_content)
            else:
                result = {"provider": "deepseek", "method": "headless", "timestamp": timestamp, "prompt": args.prompt, "response": response_text, "html": html_content}
                print(json.dumps(result, indent=2))

        elif args.provider == "perplexity":
            print("[Perplexity] Using headless browser method...", file=sys.stderr)
            response_text, html_content = run_webui_provider("perplexity", args.prompt, args.headless, args.output_format, timeout=120, typing_speed=args.typing_speed)

            if args.output_format == "html":
                print(html_content)
            else:
                result = {"provider": "perplexity", "method": "headless", "timestamp": timestamp, "prompt": args.prompt, "response": response_text, "html": html_content}
                print(json.dumps(result, indent=2))

        elif args.provider == "grok":
            print("[Grok] Using headless browser method...", file=sys.stderr)
            response_text, html_content = run_webui_provider("grok", args.prompt, args.headless, args.output_format, timeout=120, typing_speed=args.typing_speed)

            if args.output_format == "html":
                print(html_content)
            else:
                result = {"provider": "grok", "method": "headless", "timestamp": timestamp, "prompt": args.prompt, "response": response_text, "html": html_content}
                print(json.dumps(result, indent=2))

        elif args.provider == "ollama":
            from textgenhub.local.ollama import ask as ollama_ask

            print("[Ollama] Sending prompt to local Ollama instance...", file=sys.stderr)
            response_text = ollama_ask(
                args.prompt,
                model=args.model,
                host=args.host,
                port=args.port,
                timeout=args.timeout,
                system_prompt=args.system_prompt,
            )
            if args.output_format == "raw":
                print(response_text)
            else:
                result = {
                    "provider": "ollama",
                    "method": "api",
                    "timestamp": timestamp,
                    "prompt": args.prompt,
                    "response": response_text,
                    "html": "",
                }
                print(json.dumps(result, indent=2))

        elif args.provider == "deepseek-api":
            from textgenhub.api.deepseek import ask as deepseek_api_ask

            print("[DeepSeek API] Sending prompt via DeepSeek API...", file=sys.stderr)
            response_text = deepseek_api_ask(
                args.prompt,
                api_key=args.api_key,
                model=args.model,
                timeout=args.timeout,
                system_prompt=args.system_prompt,
                temperature=args.temperature,
                max_tokens=args.max_tokens,
            )
            if args.output_format == "raw":
                print(response_text)
            else:
                result = {
                    "provider": "deepseek-api",
                    "method": "api",
                    "timestamp": timestamp,
                    "prompt": args.prompt,
                    "response": response_text,
                    "html": "",
                }
                print(json.dumps(result, indent=2))

    except Exception as e:
        if getattr(args, "provider", None) == "conversation" and hasattr(e, "state"):
            print(json.dumps({"state": e.state, "error": str(e)}), file=sys.stderr)
            sys.exit(1)
        # Categorize and handle error
        error_type = categorize_error(str(e))
        error_info = get_error_message(error_type)

        log_error(f"Operation failed: {error_type}", error_message=str(e))

        print(f"\n❌ {error_info['title']}", file=sys.stderr)
        print(f"{error_info['description']}", file=sys.stderr)
        print(f"Recovery: {error_info['recovery']}\n", file=sys.stderr)

        sys.exit(1)

    # Success
    sys.exit(0)


if __name__ == "__main__":
    main()
