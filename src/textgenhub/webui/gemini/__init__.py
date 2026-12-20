from .gemini import ask, recover_scope
from .conversation import Conversation, ConversationError


class Gemini:
    def __init__(self, *, session: int | None = None, timeout: int = 120):
        self.session = session
        self.timeout = timeout

    def chat(self, prompt: str) -> str:
        return ask(prompt, session=self.session, timeout=self.timeout)


__all__ = ["ask", "recover_scope", "Gemini", "Conversation", "ConversationError"]
