"""Knowledge index: SQL knowledge mirrored into Qdrant chunks, searched with rag-chatbot's retrieval.

SQL stays the source of truth. Every active vendor detail (fact), FAQ entry and vendor profile becomes
one chunk; festimo.ai passages come from the site ingester. When a vendor edits or retracts a detail,
or a newer answer supersedes it, the old chunk is deleted and the new one indexed, so search only ever
sees current knowledge. A fact chunk is a search key: answers are rendered from the SQL row it points
to (meta.fact_id), never from the chunk text.
"""
from __future__ import annotations

import re

from ..config import get_settings
from ..embeddings import get_embedder
from ..logging_utils import get_logger
from ..retrieval import hybrid_retrieve, rerank
from ..schema import Chunk, DocMeta, DocType, RetrievalHit, content_hash
from ..store import db
from ..vectorstore import active_filter, get_store
from . import geo

log = get_logger("index")


def _plain(md: str) -> str:
    return re.sub(r"[*_`]", "", md).strip()


def _upsert(chunks: list[Chunk]) -> None:
    if not chunks:
        return
    dense, sparse = get_embedder().encode([c.text for c in chunks])
    get_store().upsert(chunks, dense, sparse)


def _chunk(doc_id: str, kind: DocType, title: str, text: str, **meta) -> Chunk:
    h = content_hash(text)
    return Chunk(chunk_id=Chunk.make_id(doc_id, 0), doc_id=doc_id, text=text, content_hash=h,
                 meta=DocMeta(doc_id=doc_id, document_type=kind, title=title, content_hash=h, **meta))


# ---------------------------------------------------------------- what becomes a chunk

def fact_chunk(f: dict) -> Chunk:
    from . import kb

    v, a = kb.vendor(f["vendor_id"]), kb.attrs()[f["attribute"]]
    if f["attribute"] == "custom":
        question = f["scope"].get("text", "")
    else:
        question = a["template"].format(place=geo.describe_scope(f["scope"]),
                                        date=geo.fmt_date(f["scope"].get("date", "")) if f["scope"].get("date") else "")
    answer = _plain(kb.render(v, f["attribute"], f))
    text = f"{v['name']} ({v['category']}) · {a['label']}\nQ: {question}\nA: {answer}"
    return _chunk(f"fact:{f['id']}", DocType.fact, f"{v['name']}: {a['label']}", text,
                  vendor_id=v["id"], attribute=f["attribute"], fact_id=f["id"], source=f["source"],
                  valid_from=f["valid_from"], version=kb.versions(f["id"]))


def faq_chunk(row: dict) -> Chunk:
    return _chunk(f"faq:{row['id']}", DocType.faq, row["q"], f"Q: {row['q']}\nA: {row['a']}",
                  faq_id=row["id"], source=row["source"], valid_from=row["created_at"])


def vendor_chunk(v: dict) -> Chunk:
    text = (f"{v['name']}: {v['category']} vendor based in {geo.CITIES[v['base']][0]}, "
            f"{geo.COUNTIES[geo.CITIES[v['base']][1]]}. {v['blurb']}.")
    return _chunk(f"vendor:{v['id']}", DocType.vendor, v["name"], text, vendor_id=v["id"], source="profile")


# ---------------------------------------------------------------- keeping the index in sync

def on_fact_change(new_id: int | None = None, removed: list[int] = ()) -> None:
    """Called by kb.publish / edit / retract. Never breaks the write path."""
    from . import kb

    try:
        store = get_store()
        for fid in removed:
            store.delete_document(f"fact:{fid}")
        if new_id:
            _upsert([fact_chunk(kb.fact(new_id))])
    except Exception as e:  # pragma: no cover - store outage must not lose the SQL write
        log.warning("index update failed (%s); run a reindex", e)


def on_faq_change(faq_id: int) -> None:
    try:
        _upsert([faq_chunk(db.one("SELECT * FROM faq WHERE id=?", faq_id))])
    except Exception as e:  # pragma: no cover
        log.warning("faq index failed (%s)", e)


def rebuild(include_site: bool = True) -> int:
    """Wipe and rebuild the collection from SQL (+ the festimo.ai snapshot). Startup and demo reset."""
    from . import kb

    store = get_store()
    store.reset()
    chunks = [fact_chunk(kb._decode(f)) for f in db.rows("SELECT * FROM facts WHERE status='active'")]
    chunks += [faq_chunk(r) for r in db.rows("SELECT * FROM faq")]
    chunks += [vendor_chunk(v) for v in kb.vendors()]
    _upsert(chunks)
    n = len(chunks)
    if include_site:
        from ..ingestion.site import ingest_snapshot

        n += ingest_snapshot()
    log.info("knowledge index rebuilt: %d chunks (%s, embedder=%s)", n, store.backend,
             "bge-m3" if get_embedder().is_real else "hash")
    return n


# ---------------------------------------------------------------- search

def search(query: str, doc_types: list[str], vendor_id: int | None = None,
           trace: list | None = None) -> list[RetrievalHit]:
    """rag-chatbot retrieval: hybrid dense ⊕ sparse (RRF) → cross-encoder rerank.

    Without bge-m3 (light mode) the hash vectors only rank by shared words, so a wider slice goes to
    the LLM step instead of trusting that order. The corpus is small, so this stays cheap."""
    s = get_settings()
    flt = active_filter(doc_types, vendor_id)
    hits = hybrid_retrieve(query, flt, top_k=s.p("retrieval", "hybrid_top_k", default=30))
    real = get_embedder().is_real
    top_n = s.p("retrieval", "rerank_top_n", default=5) if real else s.p("retrieval", "light_top_n", default=12)
    out = rerank(query, hits, top_n=top_n)
    if trace is not None:
        where = f"vendor #{vendor_id} " if vendor_id else ""
        trace.append(["retrieve", f"hybrid search over {where}{'/'.join(doc_types)} chunks → "
                                  f"{len(hits)} candidates, kept {len(out)}"
                                  + ("" if real else " (light mode: lexical ranking)")])
    return out
