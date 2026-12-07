"""Client for the self-hosted vLLM endpoint.

Probed limits (see ARCHITECTURE.md §0): no tool calling, no json_schema/json_object,
reasoning on by default. So: thinking off per call, JSON via prompt, Pydantic-validated,
one repair retry.
"""
import json
import re
import time
from typing import TypeVar

import httpx
from pydantic import BaseModel, ValidationError

from . import config


class LLMError(Exception):
    pass


_http = httpx.Client(timeout=60)
M = TypeVar("M", bound=BaseModel)
_THINK = re.compile(r"<think>.*?</think>", re.S)


def chat(messages: list[dict], max_tokens: int = 500, temperature: float = 0.2) -> str:
    body = {
        "model": config.LLM_MODEL,
        "messages": messages,
        "max_tokens": max_tokens,
        "temperature": temperature,
        "chat_template_kwargs": {"enable_thinking": False},
    }
    err: Exception | None = None
    for delay in (0, 0.5, 1, 2, 3.5):  # endpoint drops requests in short bursts ("server disconnected")
        time.sleep(delay)
        try:
            r = _http.post(f"{config.LLM_BASE_URL}/chat/completions",
                           headers={"Authorization": f"Bearer {config.LLM_API_KEY}"}, json=body)
            if r.status_code >= 500:
                err = httpx.HTTPStatusError(f"HTTP {r.status_code}", request=r.request, response=r)
                continue
            r.raise_for_status()
            text = r.json()["choices"][0]["message"]["content"] or ""
            return _THINK.sub("", text).strip()
        except httpx.TransportError as e:
            err = e
        except (httpx.HTTPError, KeyError, ValueError) as e:
            raise LLMError(f"LLM call failed: {e}") from e
    raise LLMError(f"LLM call failed after retries: {err}")


def _parse(raw: str) -> dict:
    s = raw.strip().removeprefix("```json").removeprefix("```").removesuffix("```")
    start, end = s.find("{"), s.rfind("}")
    if start < 0 or end < start:
        raise ValueError("no JSON object in output")
    return json.loads(s[start : end + 1])


def chat_json(system: str, user: str, model: type[M], max_tokens: int = 500) -> M:
    msgs = [{"role": "system", "content": system}, {"role": "user", "content": user}]
    for _ in range(2):
        raw = chat(msgs, max_tokens=max_tokens, temperature=0)
        try:
            return model.model_validate(_parse(raw))
        except (ValueError, ValidationError) as e:
            msgs += [
                {"role": "assistant", "content": raw},
                {"role": "user", "content": f"Invalid ({str(e)[:300]}). Reply with ONLY the corrected JSON object."},
            ]
    raise LLMError("LLM returned invalid JSON twice")
