"""Core data models (from rag-chatbot, re-typed for Festimo's knowledge).

rag-chatbot indexed statute chunks with bitemporal metadata. Festimo indexes four kinds of text into
the same Qdrant collection: curated FAQ entries, pages crawled from festimo.ai, one chunk per active
vendor detail (fact), and vendor profiles. Fact chunks are search keys only: the answer is always
rendered from the SQL row (meta.fact_id), so a price or a yes/no is never taken from the vector text.
"""
from __future__ import annotations

import hashlib
from enum import Enum
from typing import Optional

from pydantic import BaseModel, Field


class DocType(str, Enum):
    faq = "faq"          # curated Festimo FAQ (seeded, plus answers the Festimo team taught)
    site = "site"        # passages crawled from festimo.ai
    fact = "fact"        # one active vendor detail (delivery area, fee, free-form answer…)
    vendor = "vendor"    # vendor profile


class DocMeta(BaseModel):
    doc_id: str
    document_type: DocType
    title: str
    vendor_id: Optional[int] = None
    attribute: Optional[str] = None
    fact_id: Optional[int] = None
    faq_id: Optional[int] = None
    source: Optional[str] = None                 # seed | vendor_text | vendor_portal | ops | site …
    source_url: Optional[str] = None
    valid_from: Optional[float] = None           # epoch seconds (bitemporal, mirrors the SQL row)
    is_active: bool = True
    version: int = 1
    content_hash: Optional[str] = None


class Chunk(BaseModel):
    """Retrievable unit."""

    chunk_id: str
    doc_id: str
    text: str                                    # what is embedded and searched
    parent_text: Optional[str] = None            # wider context shown to the LLM (small-to-big)
    chunk_index: int = 0
    parent_section_path: Optional[str] = None    # "festimo.ai > Partners > Pilot scope"
    cross_refs: list[str] = Field(default_factory=list)
    content_hash: Optional[str] = None
    meta: DocMeta

    @staticmethod
    def make_id(doc_id: str, idx: int) -> str:
        return f"{doc_id}::chunk::{idx}"


class RetrievalHit(BaseModel):
    chunk: Chunk
    score: float
    source: str = "dense"                        # dense | sparse | hybrid | rerank
    origin: str = "primary"


class Answer(BaseModel):
    """What the semantic cache stores (FAQ answers only)."""

    query: str
    route: str
    text: str
    confidence: float = 1.0
    meta: dict = Field(default_factory=dict)


def content_hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]
