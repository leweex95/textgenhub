"""Open an isolated Chrome profile for interactive Gemini qualification."""
import json
import os
from pathlib import Path
import socket
import subprocess


def main():
    base = Path(os.environ["LOCALAPPDATA"]) / "textgenhub" / "gemini-qualification"
    base.mkdir(parents=True, exist_ok=True)
    registry = base / "sessions.json"
    if registry.exists():
        session = json.loads(registry.read_text(encoding="utf-8"))["sessions"][0]
    else:
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        session = {"index": 0, "debugPort": port, "userDataDir": str(base / "profile")}
        registry.write_text(json.dumps({"sessions": [session]}), encoding="utf-8")
    chrome = next((p for p in (
        Path(os.environ.get("PROGRAMFILES", r"C:\Program Files")) / "Google/Chrome/Application/chrome.exe",
        Path(os.environ.get("PROGRAMFILES(X86)", r"C:\Program Files (x86)")) / "Google/Chrome/Application/chrome.exe",
    ) if p.is_file()), None)
    if chrome is None:
        raise SystemExit("Chrome executable not found")
    subprocess.Popen([str(chrome), f"--user-data-dir={session['userDataDir']}",
                      f"--remote-debugging-port={session['debugPort']}", "https://gemini.google.com/app"])
    print(f"Qualification profile opened. Session registry: {registry}")


if __name__ == "__main__":
    main()
