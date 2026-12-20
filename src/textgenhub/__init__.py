import subprocess
from pathlib import Path
import sys
import shutil


def _ensure_node_deps(*, timeout=None):
    root = Path(__file__).parent

    # Install Node deps for core src/textgenhub
    if not any((parent / "node_modules" / "puppeteer" / "package.json").is_file() for parent in (root, *root.parents)):
        if not shutil.which("npm"):
            raise RuntimeError("npm is not installed or not in PATH")
        try:
            # On Windows, npm sometimes needs shell=True
            use_shell = sys.platform == "win32"
            cmd = "npm install" if use_shell else ["npm", "install"]
            subprocess.run(cmd, cwd=root, check=True, shell=use_shell, timeout=timeout)
        except subprocess.CalledProcessError as e:
            print(f"npm install failed: {e}", file=sys.stderr)
            raise


# v2 public entry points are provider namespaces, not flat aliases.
from . import webui, api, local

__all__ = ["webui", "api", "local"]
