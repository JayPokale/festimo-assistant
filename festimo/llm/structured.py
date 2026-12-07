"""Structured output on top of the rag-chatbot LLMClient.

The vLLM endpoint has no tool calling and no JSON mode (probed: ARCHITECTURE.md §0), so the schema
lives in the prompt, the reply is parsed and validated with Pydantic, and one repair retry is allowed.
A stubbed or failed call raises LLMError, so callers can tell "LLM down" from "no answer".
"""
from __future__ import annotations

import json
from typing import TypeVar

from pydantic import BaseModel, ValidationError

from .client import get_llm


class LLMError(RuntimeError):
    pass


M = TypeVar("M", bound=BaseModel)


def complete(prompt: str, system: str, max_tokens: int = 500, temperature: float = 0.0) -> str:
    llm = get_llm()
    if not llm.is_real:
        raise LLMError("no LLM configured (set LLM_BASE_URL / LLM_API_KEY)")
    out = llm.complete(prompt, system=system, temperature=temperature, max_tokens=max_tokens)
    if not out or out.lstrip().startswith("[STUB ANSWER"):
        raise LLMError("LLM unreachable")
    return out.strip()


def _parse(raw: str) -> dict:
    s = raw.strip().removeprefix("```json").removeprefix("```").removesuffix("```")
    start, end = s.find("{"), s.rfind("}")
    if start < 0 or end < start:
        raise ValueError("no JSON object in output")
    return json.loads(s[start : end + 1])


def chat_json(system: str, user: str, model: type[M], max_tokens: int = 500) -> M:
    prompt = user
    for _ in range(2):
        raw = complete(prompt, system, max_tokens=max_tokens)
        try:
            return model.model_validate(_parse(raw))
        except (ValueError, ValidationError) as e:
            prompt = (f"{user}\n\nYour previous reply was invalid ({str(e)[:300]}):\n{raw[:1500]}\n"
                      "Reply with ONLY the corrected JSON object.")
    raise LLMError("LLM returned invalid JSON twice")
