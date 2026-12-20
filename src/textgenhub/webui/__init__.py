"""
Web UI browser-automation providers.
Each sub-module automates the provider's website via Puppeteer.
"""
from . import chatgpt
from . import deepseek
from . import grok
from . import perplexity
from . import gemini

from .chatgpt import ChatGPT
from .deepseek import DeepSeek
from .perplexity import Perplexity
from .gemini import Gemini

__all__ = [
    "chatgpt",
    "deepseek",
    "grok",
    "perplexity",
    "gemini",
    "Gemini",
    "ChatGPT",
    "DeepSeek",
    "Perplexity",
]
