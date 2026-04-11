"""
Adaptador mínimo: envuelve un chat model de LangChain (Gemini, OpenAI, Anthropic, …) con la
interfaz que browser-use espera (model, provider, name, ainvoke).
"""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from typing import Any, TypeVar

from browser_use.llm.messages import AssistantMessage, BaseMessage, SystemMessage, UserMessage
from browser_use.llm.views import ChatInvokeCompletion
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage as LCSystemMessage
from pydantic import BaseModel

logger = logging.getLogger(__name__)

T = TypeVar("T", bound=BaseModel)


@dataclass
class LangChainBrowserUseLLM:
    """
    Wrapper sobre BaseChatModel (LangChain) compatible con browser-use Agent.
    """

    _lc: Any = field(repr=False)
    _provider_slug: str = "google"
    _verified_api_keys: bool = False

    @property
    def model(self) -> str:
        return str(getattr(self._lc, "model_name", None) or getattr(self._lc, "model", "unknown"))

    @property
    def model_name(self) -> str:
        """browser-use (p. ej. cloud_events) usa model_name además del Protocol base."""
        return str(self.model)

    @property
    def provider(self) -> str:
        return self._provider_slug

    @property
    def name(self) -> str:
        return str(self.model)

    def _to_langchain_messages(self, messages: list[BaseMessage]) -> list[Any]:
        out: list[Any] = []
        for m in messages:
            if isinstance(m, SystemMessage):
                out.append(LCSystemMessage(content=m.text))
            elif isinstance(m, UserMessage):
                if isinstance(m.content, str):
                    out.append(HumanMessage(content=m.content))
                else:
                    parts: list[dict[str, Any]] = []
                    for part in m.content:
                        if part.type == "text":
                            parts.append({"type": "text", "text": part.text})
                        elif part.type == "image_url":
                            parts.append(
                                {
                                    "type": "image_url",
                                    "image_url": {"url": part.image_url.url},
                                }
                            )
                    out.append(HumanMessage(content=parts))
            elif isinstance(m, AssistantMessage):
                if m.tool_calls:
                    tool_calls = []
                    for tc in m.tool_calls:
                        try:
                            args = json.loads(tc.function.arguments or "{}")
                        except json.JSONDecodeError:
                            args = {"raw": tc.function.arguments}
                        tool_calls.append(
                            {
                                "name": tc.function.name,
                                "args": args,
                                "id": tc.id,
                            }
                        )
                    out.append(
                        AIMessage(content=m.text or "", tool_calls=tool_calls)
                    )
                else:
                    out.append(AIMessage(content=m.text or ""))
            else:
                logger.warning("Tipo de mensaje no contemplado: %s", type(m))
        return out

    async def ainvoke(
        self,
        messages: list[BaseMessage],
        output_format: type[T] | None = None,
        **kwargs: Any,
    ) -> ChatInvokeCompletion[T] | ChatInvokeCompletion[str]:
        lc_messages = self._to_langchain_messages(messages)

        if output_format is None:
            resp = await self._lc.ainvoke(lc_messages)
            text = resp.content if isinstance(resp.content, str) else str(resp.content)
            return ChatInvokeCompletion(completion=text, usage=None, stop_reason=None)

        structured = self._lc.with_structured_output(output_format)
        result = await structured.ainvoke(lc_messages)
        return ChatInvokeCompletion(completion=result, usage=None, stop_reason=None)
