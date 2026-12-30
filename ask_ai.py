"""Quick Ask AI service: bounded general-purpose prompt plus streaming replies."""

from __future__ import annotations

import ai_settings
import ask_store
from llm_client import AiError, LlmClient

SYSTEM_PROMPT = (
    "You are a helpful assistant inside a local project board. "
    "Answer the user's question directly and concisely. "
    "Reply in the user's language. Use Markdown when it improves clarity. "
    "If something is uncertain, say what is uncertain instead of inventing facts."
)
TIMEOUT_SECONDS = 120.0
MAX_QUESTION_LENGTH = 20000


class AskService:
    def __init__(self, client=None):
        self.client = client or LlmClient()

    def load_profile(self) -> dict:
        try:
            profile = ai_settings.load_active_profile()
        except ValueError as exc:
            raise AiError("invalid_configuration", str(exc), 400) from exc
        if profile is None:
            raise AiError("unconfigured", "AI is not configured. Add a loopback endpoint in Settings → AI.", 400)
        return profile

    def prepare(self, directory, payload: dict) -> dict:
        if not isinstance(payload, dict):
            raise ValueError("Provide a JSON object with a question.")
        question = payload.get("question")
        if not isinstance(question, str):
            raise ValueError("Enter a question before sending.")
        question = question.strip()
        if not question:
            raise ValueError("Enter a question before sending.")
        if len(question) > MAX_QUESTION_LENGTH:
            raise ValueError(f"Questions are limited to {MAX_QUESTION_LENGTH} characters.")
        thread_id = payload.get("thread_id")
        if thread_id in (None, ""):
            thread_id = None
        if thread_id is not None and not isinstance(thread_id, str):
            raise ValueError("Conversation ID is invalid.")
        return ask_store.begin_turn(directory, question, thread_id)

    async def stream(self, profile: dict, messages: list[dict]):
        async for delta in self.client.stream_text(profile, SYSTEM_PROMPT, messages, timeout=TIMEOUT_SECONDS):
            if delta:
                yield delta
