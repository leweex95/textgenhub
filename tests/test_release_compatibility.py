import importlib
from unittest.mock import patch

import pytest
import textgenhub


def test_v2_requires_explicit_provider_namespaces():
    assert set(textgenhub.__all__) == {"webui", "api", "local"}
    for name in ("chatgpt", "deepseek", "grok", "perplexity"):
        module = importlib.import_module(f"textgenhub.webui.{name}")
        assert callable(module.ask)
        assert not hasattr(textgenhub, name)
        with pytest.raises(ModuleNotFoundError):
            importlib.import_module(f"textgenhub.{name}")
    assert textgenhub.webui.deepseek is not textgenhub.api.deepseek
    assert callable(textgenhub.api.deepseek.ask)
    assert callable(textgenhub.local.ollama.ask)
    for name in ("ChatGPT", "DeepSeek", "Perplexity", "DeepSeekAPI", "Ollama", "ollama"):
        assert not hasattr(textgenhub, name)


def test_import_does_not_install_node_dependencies():
    with patch("subprocess.run", side_effect=AssertionError("unexpected subprocess")):
        importlib.reload(textgenhub)
        assert callable(textgenhub.api.deepseek.ask)
        assert callable(textgenhub.local.ollama.ask)
