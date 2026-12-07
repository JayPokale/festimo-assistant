"""Cross-encoder reranker (bge-reranker-v2-m3), from rag-chatbot. High-precision second pass.

Graceful degradation: without the model (light mode), keep fusion order but trim to N.
rag-chatbot's GST section/authority boosts and score calibration are dropped.
"""
from __future__ import annotations

import os
import threading
from functools import lru_cache
from typing import Optional

from ..config import get_settings
from ..logging_utils import get_logger
from ..schema import RetrievalHit

_PREDICT_LOCK = threading.Lock()

log = get_logger("reranker")


@lru_cache
def _model():
    # sentence-transformers CrossEncoder: fast tokenizer, robust across
    # transformers versions (FlagReranker's slow-tokenizer path breaks on 5.x).
    # Device: AUTO by default — CUDA when available (CPU cross-encode is the dominant
    # query latency; on an H100 the GPU cuts the rerank stage from tens of seconds to
    # sub-second), CPU otherwise, and CPU is ALWAYS the fallback when the CUDA load
    # fails (small/full GPUs OOM — e.g. a 5.6GB laptop card or a co-tenant LLM holding
    # the H100). Force with RERANK_DEVICE=cpu|cuda; length with RERANK_MAX_LENGTH
    # (legal chunks are short, first ~256 tokens decide relevance).
    import os

    try:
        from sentence_transformers import CrossEncoder  # type: ignore
    except Exception as e:
        log.warning("reranker unavailable (sentence-transformers import failed: %s); "
                    "using fusion order only", e)
        return None
    model_name = get_settings().rerank_model
    maxlen = int(os.getenv("RERANK_MAX_LENGTH", "200"))
    device = os.getenv("RERANK_DEVICE", "").strip()
    if not device:
        try:
            import torch
            device = "cuda" if torch.cuda.is_available() else "cpu"
        except Exception:
            device = "cpu"
    # Try the configured device, then fall back to CPU. A silent None here (the old
    # behavior) collapses the pipeline to raw fusion order with NO section boost — the
    # quality cliff that hid behind a bare `except`. On this 5.6GB GPU a second process
    # (ingest / a parallel query) can exhaust VRAM and CUDA-OOM the load; CPU still works.
    for dev in [device] + (["cpu"] if device != "cpu" else []):
        try:
            return CrossEncoder(model_name, device=dev, max_length=maxlen)
        except Exception as e:
            log.warning("reranker load on %s failed (%s)%s", dev, e,
                        "; retrying on cpu" if dev != "cpu" else "; fusion order only")
    return None


def ready() -> bool:
    """True when the real cross-encoder loaded. Forces a lazy load — call
    only from health/startup checks, not the hot path."""
    return _model() is not None


def rerank(query: str, hits: list[RetrievalHit], top_n: Optional[int] = None,
           candidates: Optional[int] = None) -> list[RetrievalHit]:
    s = get_settings()
    top_n = top_n or s.p("retrieval", "rerank_top_n", default=5)
    if not hits:
        return []
    model = _model()
    if model is None:
        return hits[:top_n]
    # Only cross-encode the strongest `rerank_candidates` of the fused pool (CPU cost).
    cand = candidates or int(os.getenv("RERANK_CANDIDATES",
                                       str(s.p("retrieval", "rerank_candidates", default=12))))
    pool = hits[:cand]
    pairs = [(query, h.chunk.text) for h in pool]
    with _PREDICT_LOCK:
        scores = model.predict(pairs)
    rescored = [
        RetrievalHit(chunk=h.chunk, score=float(sc), source="rerank", origin=h.origin)
        for h, sc in zip(pool, scores)
    ]
    rescored.sort(key=lambda x: x.score, reverse=True)
    return rescored[:top_n]
