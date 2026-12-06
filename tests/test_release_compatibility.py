import importlib
from unittest.mock import patch

import textgenhub


def test_legacy_and_v2_imports_are_identical():
    for name in ("chatgpt", "deepseek", "grok", "perplexity"):
        legacy = importlib.import_module(f"textgenhub.{name}")
        current = importlib.import_module(f"textgenhub.webui.{name}")
        assert legacy is current
        assert getattr(textgenhub, name) is current
        assert importlib.import_module(f"textgenhub.{name}.{name}") is importlib.import_module(
            f"textgenhub.webui.{name}.{name}"
        )
    assert textgenhub.deepseek is not textgenhub.api.deepseek


def test_import_does_not_install_node_dependencies():
    with patch("subprocess.run", side_effect=AssertionError("unexpected subprocess")):
        importlib.reload(textgenhub)
        assert callable(textgenhub.api.deepseek.ask)
        assert callable(textgenhub.local.ollama.ask)
