"""Explicitly selected live smoke tests; never call providers in unit CI."""
import os

import pytest

from textgenhub import webui
from textgenhub.api import deepseek as deepseek_api
from textgenhub.local import ollama

PROVIDERS = {
    "chatgpt": webui.chatgpt.ask,
    "gemini": webui.gemini.ask,
    "deepseek": webui.deepseek.ask,
    "perplexity": webui.perplexity.ask,
    "grok": webui.grok.ask,
    "deepseek-api": deepseek_api.ask,
    "ollama": ollama.ask,
}


def selected_providers():
    names = [name.strip() for name in os.environ.get("TEXTGENHUB_LIVE_PROVIDERS", "").split(",") if name.strip()]
    unknown = set(names) - PROVIDERS.keys()
    if unknown:
        raise ValueError(f"Unknown live providers: {sorted(unknown)}")
    return names


@pytest.mark.integration
@pytest.mark.parametrize("provider", selected_providers() or [None])
def test_live_provider(provider):
    if provider is None:
        pytest.skip("Set TEXTGENHUB_LIVE_PROVIDERS to explicitly select live providers")
    options = {"max_tokens": 64} if provider == "deepseek-api" else {}
    if provider == "grok":
        # Grok documents that its response DOM requires non-headless mode.
        options = {"headless": False, "remove_cache": False}
    elif provider in {"deepseek", "perplexity"}:
        options = {"remove_cache": False}
    response = PROVIDERS[provider]("What is 5 + 0? Reply with only the digit.", **options)
    assert response.strip() == "5"
