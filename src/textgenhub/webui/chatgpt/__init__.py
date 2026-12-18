from .chatgpt import ask, close, delete_chat
from .conversation import Conversation, ConversationError


class ChatGPT:
    """ChatGPT provider class"""

    def chat(self, prompt: str, *, delete_chat: bool | None = None, session: int | None = None) -> str:
        return ask(prompt, delete_chat=delete_chat, session=session)

    def close(self, session: int | None = None) -> None:
        return close(session)


    def delete_chat(self, conversation_id: str, session: int | None = None) -> None:
        return delete_chat(conversation_id, session)


__all__ = ["ask", "close", "delete_chat", "ChatGPT", "Conversation", "ConversationError"]
