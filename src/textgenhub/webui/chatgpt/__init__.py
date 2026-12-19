from .chatgpt import ask, close, delete_chat
from .conversation import Conversation, ConversationError


class ChatGPT:
    """ChatGPT provider class"""

    def chat(self, prompt: str, *, delete_chat: bool | None = None, session: int | None = None,
             model: str | None = None, effort: str | None = None, selection_failure: str = "error") -> str:
        return ask(prompt, delete_chat=delete_chat, session=session, model=model, effort=effort,
                   selection_failure=selection_failure)

    def close(self, session: int | None = None) -> None:
        return close(session)


    def delete_chat(self, conversation_id: str, session: int | None = None) -> None:
        return delete_chat(conversation_id, session)


__all__ = ["ask", "close", "delete_chat", "ChatGPT", "Conversation", "ConversationError"]
