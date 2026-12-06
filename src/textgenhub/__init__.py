import subprocess
from pathlib import Path
import sys
import shutil


def _ensure_node_deps():
    root = Path(__file__).parent
    node_modules = root / "node_modules"

    # Install Node deps for core src/textgenhub
    if not any((parent / "node_modules" / "puppeteer" / "package.json").is_file() for parent in (root, *root.parents)):
        if not shutil.which("npm"):
            raise RuntimeError("npm is not installed or not in PATH")
        try:
            # On Windows, npm sometimes needs shell=True
            use_shell = sys.platform == "win32"
            cmd = "npm install" if use_shell else ["npm", "install"]
            subprocess.run(cmd, cwd=root, check=True, shell=use_shell)
        except subprocess.CalledProcessError as e:
            print(f"npm install failed: {e}", file=sys.stderr)
            raise


# Preserve v1.x provider imports while exposing the explicit v2 namespaces.
from . import webui, api, local
from .webui import chatgpt, deepseek, grok, perplexity, ChatGPT, DeepSeek, Perplexity
from .api.deepseek import DeepSeekAPI
from .local import ollama
from .local.ollama import Ollama

for _name in ("chatgpt", "deepseek", "grok", "perplexity"):
    _module = getattr(webui, _name)
    sys.modules[f"{__name__}.{_name}"] = _module
    _implementation = f"{_module.__name__}.{_name}"
    if _implementation in sys.modules:
        sys.modules[f"{__name__}.{_name}.{_name}"] = sys.modules[_implementation]

__all__ = [
    "webui", "api", "local", "chatgpt", "deepseek", "grok", "perplexity",
    "ChatGPT", "DeepSeek", "Perplexity", "DeepSeekAPI", "ollama", "Ollama",
]
