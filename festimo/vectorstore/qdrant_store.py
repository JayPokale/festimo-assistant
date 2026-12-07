"""Qdrant hybrid store (dense + sparse) with metadata filtering (from rag-chatbot).

Graceful degradation: server (QDRANT_URL) -> embedded file (QDRANT_PATH) -> in-memory, so the demo
and tests run without infra. Festimo filters on document_type, vendor_id and is_active.
"""
from __future__ import annotations

import os
import uuid
import warnings
from functools import lru_cache
from typing import Any, Optional

from ..config import get_settings
from ..logging_utils import get_logger
from ..schema import Chunk, RetrievalHit

log = get_logger("vectorstore")


def _store_parent_text() -> bool:
    """Whether to persist each chunk's parent_text in the payload.

    parent_text (the whole parent section, repeated on every sub-chunk) is the
    single biggest payload cost — dropping it shrinks a large local index ~3-5×.
    expand_to_parents() degrades gracefully when it is absent (no small-to-big
    parent expansion, the matched chunk itself is used). Default ON to preserve
    behaviour; set STORE_PARENT_TEXT=0 (or vectorstore.store_parent_text: false)
    for big, space-constrained corpora."""
    v = os.getenv("STORE_PARENT_TEXT")
    if v is not None:
        return v.strip().lower() not in ("0", "false", "no", "")
    return bool(get_settings().p("vectorstore", "store_parent_text", default=True))


def ensure_collection(client, collection: str, dim: int, *,
                      recreate: bool = False, quantization: str = "int8") -> None:
    """Create the Qdrant collection + payload indexes if absent. Safe to call
    repeatedly — create-if-missing by default; recreate=True for intentional wipe.

    Folds 4.7 quantization: on_disk dense vectors, INT8 scalar quantization,
    on_disk_payload. A pre-existing collection is left untouched (don't auto-mutate).
    """
    from qdrant_client import models as qm

    if recreate:
        try:
            quant_cfg = None
            if quantization == "int8":
                try:
                    quant_cfg = qm.ScalarQuantization(
                        scalar=qm.ScalarQuantizationConfig(
                            type=qm.ScalarType.INT8,
                            quantile=0.99,
                            always_ram=True,
                        )
                    )
                except AttributeError as e:
                    log.warning("ScalarQuantization unavailable in this qdrant-client (%s); "
                                "creating without quantization", e)
            client.recreate_collection(
                collection_name=collection,
                vectors_config={"dense": qm.VectorParams(
                    size=dim, distance=qm.Distance.COSINE, on_disk=True)},
                sparse_vectors_config={"sparse": qm.SparseVectorParams()},
                on_disk_payload=True,
                quantization_config=quant_cfg,
            )
        except AttributeError:
            # on_disk may not exist in older client; fall back
            client.recreate_collection(
                collection_name=collection,
                vectors_config={"dense": qm.VectorParams(size=dim, distance=qm.Distance.COSINE)},
                sparse_vectors_config={"sparse": qm.SparseVectorParams()},
            )
        log.info("qdrant collection '%s' recreated (dim=%d)", collection, dim)
    elif client.collection_exists(collection):
        return
    else:
        quant_cfg = None
        if quantization == "int8":
            try:
                quant_cfg = qm.ScalarQuantization(
                    scalar=qm.ScalarQuantizationConfig(
                        type=qm.ScalarType.INT8,
                        quantile=0.99,
                        always_ram=True,
                    )
                )
            except AttributeError as e:
                log.warning("ScalarQuantization unavailable in this qdrant-client (%s); "
                            "creating without quantization", e)
        try:
            client.create_collection(
                collection_name=collection,
                vectors_config={"dense": qm.VectorParams(
                    size=dim, distance=qm.Distance.COSINE, on_disk=True)},
                sparse_vectors_config={"sparse": qm.SparseVectorParams()},
                on_disk_payload=True,
                quantization_config=quant_cfg,
            )
        except TypeError:
            # older qdrant-client: no on_disk/on_disk_payload/quantization_config
            client.create_collection(
                collection_name=collection,
                vectors_config={"dense": qm.VectorParams(size=dim, distance=qm.Distance.COSINE)},
                sparse_vectors_config={"sparse": qm.SparseVectorParams()},
            )
        log.info("qdrant collection '%s' created (dim=%d, quant=%s)", collection, dim, quantization)

    # Payload indexes — keyword for equality, datetime for as_of range filter
    for field, kind in (("meta.is_active", qm.PayloadSchemaType.BOOL),
                        ("meta.document_type", qm.PayloadSchemaType.KEYWORD),
                        ("meta.vendor_id", qm.PayloadSchemaType.INTEGER),
                        ("doc_id", qm.PayloadSchemaType.KEYWORD),
                        ("content_hash", qm.PayloadSchemaType.KEYWORD)):
        try:
            with warnings.catch_warnings():       # embedded mode ignores payload indexes (and says so)
                warnings.simplefilter("ignore")
                client.create_payload_index(collection, field_name=field, field_schema=kind)
        except Exception:
            pass


def _cosine(a: list[float], b: list[float]) -> float:
    s = sum(x * y for x, y in zip(a, b))
    na = sum(x * x for x in a) ** 0.5 or 1.0
    nb = sum(y * y for y in b) ** 0.5 or 1.0
    return s / (na * nb)


class _MemoryStore:
    """Fallback store. Keeps full fidelity of the interface, not the speed."""

    def __init__(self) -> None:
        self._rows: list[dict[str, Any]] = []

    def upsert(self, chunks, dense, sparse) -> None:
        ids = {ch.chunk_id for ch in chunks}       # same chunk_id overwrites, like Qdrant's uuid5 ids
        self._rows = [r for r in self._rows if r["chunk"].chunk_id not in ids]
        for ch, dv, sv in zip(chunks, dense, sparse):
            self._rows.append({"chunk": ch, "dense": dv, "sparse": sv})

    def _passes_filter(self, ch: Chunk, flt: Optional[dict]) -> bool:
        if not flt:
            return True
        m = ch.meta
        dt = flt.get("doc_types")
        if dt and m.document_type.value not in dt:
            return False
        if flt.get("vendor_id") is not None and m.vendor_id != flt["vendor_id"]:
            return False
        if flt.get("is_active") and not m.is_active:
            return False
        return True

    def search_dense(self, qvec, top_k, flt=None) -> list[RetrievalHit]:
        scored = [
            RetrievalHit(chunk=r["chunk"], score=_cosine(qvec, r["dense"]), source="dense")
            for r in self._rows
            if self._passes_filter(r["chunk"], flt)
        ]
        scored.sort(key=lambda h: h.score, reverse=True)
        return scored[:top_k]

    def search_sparse(self, qsparse, top_k, flt=None) -> list[RetrievalHit]:
        hits = []
        for r in self._rows:
            if not self._passes_filter(r["chunk"], flt):
                continue
            score = sum(w * r["sparse"].get(t, 0.0) for t, w in qsparse.items())
            if score > 0:
                hits.append(RetrievalHit(chunk=r["chunk"], score=score, source="sparse"))
        hits.sort(key=lambda h: h.score, reverse=True)
        return hits[:top_k]

    def get_by_ids(self, chunk_ids) -> list[RetrievalHit]:
        want = set(chunk_ids)
        return [
            RetrievalHit(chunk=r["chunk"], score=0.0, source="graph")
            for r in self._rows
            if r["chunk"].chunk_id in want
        ]

    def count(self) -> int:
        return len(self._rows)

    def seen_hashes(self) -> set[str]:
        return {r["chunk"].content_hash for r in self._rows if r["chunk"].content_hash}

    def hashes_present(self, hashes: list[str], doc_id: Optional[str] = None) -> set[str]:
        """Return the subset of hashes already stored. When doc_id given, scopes to that doc."""
        want = set(hashes)
        out: set[str] = set()
        for r in self._rows:
            ch = r["chunk"]
            if not ch.content_hash or ch.content_hash not in want:
                continue
            if doc_id is not None and ch.doc_id != doc_id:
                continue
            out.add(ch.content_hash)
        return out

    def iter_chunks(self):
        for r in self._rows:
            yield r["chunk"]


class VectorStore:
    def __init__(self, path: Optional[str] = None, collection: Optional[str] = None) -> None:
        s = get_settings()
        self.collection = collection or s.qdrant_collection
        self._client = None
        self._mem = _MemoryStore()
        self.backend = "memory"   # server | embedded | memory  (reported by /health)
        # When an explicit `path` is given (a secondary/reference index), use embedded
        # file mode on THAT path only — never the shared server, which is the primary.
        explicit_path = path is not None
        qpath = path if explicit_path else s.qdrant_path
        try:
            from qdrant_client import QdrantClient
        except Exception as e:
            log.warning("qdrant-client missing (%s); in-memory store", e)
            return

        # Precedence: shared SERVER (no single-writer lock — ingest + API share one
        # store) when QDRANT_URL is reachable; else EMBEDDED file mode (no Docker,
        # single writer); else pure in-memory. Server first is what makes a separate
        # `make ingest` visible to a running API. A reference index (explicit path)
        # skips the server and goes straight to its own embedded file.
        if not explicit_path and s.qdrant_url:
            try:
                c = QdrantClient(url=s.qdrant_url, timeout=3)
                c.get_collections()  # ping — only this round-trips
                self._client = c
                self.backend = "server"
                log.info("connected qdrant server @ %s", s.qdrant_url)
            except Exception as e:
                log.warning("qdrant server unreachable (%s); trying embedded", e)
        if self._client is None and qpath:
            try:
                self._client = QdrantClient(path=qpath)
                self.backend = "embedded"
                log.info("qdrant embedded @ %s", qpath)
            except Exception as e:
                log.warning("qdrant embedded unavailable (%s)", e)

        if self._client is not None:
            try:
                self._ensure_collection()
            except Exception as e:
                log.warning("qdrant collection ensure failed (%s); in-memory store", e)
                self._client = None
                self.backend = "memory"
        else:
            log.warning("qdrant unavailable, using in-memory store")

    # Server URL mode: collection is set up by scripts/init_db.py. Embedded file
    # mode self-initializes here (create-if-missing, never wipes existing data).
    def _ensure_collection(self) -> None:
        dim = get_settings().models.get("embedding", {}).get("dim", 1024)
        quant = get_settings().p("retrieval", "quantization", default="int8")
        ensure_collection(self._client, self.collection, dim, recreate=False, quantization=quant)

    def upsert(self, chunks: list[Chunk], dense, sparse) -> None:
        if self._client is None:
            self._mem.upsert(chunks, dense, sparse)
            return
        from qdrant_client import models as qm

        keep_parent = _store_parent_text()
        points = []
        for ch, dv, sv in zip(chunks, dense, sparse):
            points.append(
                qm.PointStruct(
                    # Deterministic point id from chunk_id (uuid5, not Python's
                    # per-process salted hash) -> re-ingesting a chunk overwrites
                    # the same point instead of creating a duplicate.
                    id=str(uuid.uuid5(uuid.NAMESPACE_URL, ch.chunk_id)),
                    vector={
                        "dense": dv,
                        "sparse": qm.SparseVector(
                            indices=list(sv.keys()), values=list(sv.values())
                        ),
                    },
                    payload={
                        "chunk_id": ch.chunk_id,
                        "doc_id": ch.doc_id,
                        "text": ch.text,
                        # parent_text is the biggest payload cost; drop it on
                        # space-constrained ingests (small-to-big degrades gracefully).
                        "parent_text": ch.parent_text if keep_parent else None,
                        "parent_section_path": ch.parent_section_path,
                        "cross_refs": ch.cross_refs,
                        "content_hash": ch.content_hash,
                        "meta": ch.meta.model_dump(mode="json"),
                    },
                )
            )
        self._client.upsert(self.collection, points=points)

    def _qfilter(self, flt: Optional[dict]):
        if not flt or self._client is None:
            return None
        from qdrant_client import models as qm

        must = []
        if flt.get("doc_types"):
            must.append(
                qm.FieldCondition(key="meta.document_type", match=qm.MatchAny(any=flt["doc_types"]))
            )
        if flt.get("vendor_id") is not None:
            must.append(qm.FieldCondition(key="meta.vendor_id", match=qm.MatchValue(value=flt["vendor_id"])))
        if flt.get("is_active"):
            must.append(qm.FieldCondition(key="meta.is_active", match=qm.MatchValue(value=True)))
        return qm.Filter(must=must) if must else None

    def _hits_from_qdrant(self, res, source) -> list[RetrievalHit]:
        out = []
        for p in res:
            pl = p.payload
            ch = Chunk(
                chunk_id=pl["chunk_id"],
                doc_id=pl["doc_id"],
                text=pl["text"],
                parent_text=pl.get("parent_text"),
                parent_section_path=pl.get("parent_section_path"),
                cross_refs=pl.get("cross_refs", []),
                content_hash=pl.get("content_hash"),
                meta=pl["meta"],
            )
            # scroll() records carry no score; search() points do.
            out.append(RetrievalHit(chunk=ch, score=getattr(p, "score", 0.0), source=source))
        return out

    def get_by_ids(self, chunk_ids) -> list[RetrievalHit]:
        """Fetch chunks by chunk_id (used by graph multi-hop expansion).

        Filters on the chunk_id payload field rather than point id: point ids are
        hash-derived and Python's str hash is per-process salted, so they are not
        reproducible across runs — the payload field is the stable key.
        """
        ids = [c for c in chunk_ids]
        if not ids:
            return []
        if self._client is None:
            return self._mem.get_by_ids(ids)
        from qdrant_client import models as qm

        res, _ = self._client.scroll(
            self.collection,
            scroll_filter=qm.Filter(
                must=[qm.FieldCondition(key="chunk_id", match=qm.MatchAny(any=ids))]
            ),
            limit=len(ids),
            with_payload=True,
            with_vectors=False,
        )
        return self._hits_from_qdrant(res, "graph")

    def search_dense(self, qvec, top_k, flt=None) -> list[RetrievalHit]:
        if self._client is None:
            return self._mem.search_dense(qvec, top_k, flt)
        # qdrant-client >=1.12 removed .search(); use query_points (named vector "dense")
        res = self._query_points(query=qvec, using="dense", top_k=top_k, flt=flt)
        return self._hits_from_qdrant(res, "dense")

    def search_sparse(self, qsparse, top_k, flt=None) -> list[RetrievalHit]:
        if self._client is None:
            return self._mem.search_sparse(qsparse, top_k, flt)
        from qdrant_client import models as qm

        sv = qm.SparseVector(indices=list(qsparse.keys()), values=list(qsparse.values()))
        res = self._query_points(query=sv, using="sparse", top_k=top_k, flt=flt)
        return self._hits_from_qdrant(res, "sparse")

    def _query_points(self, query, using: str, top_k: int, flt):
        """query_points with the metadata filter, retried UNFILTERED if the filter
        errors — e.g. a pre-reingest index where effective_date is still KEYWORD so the
        new datetime as_of range is rejected. Degrades to unfiltered hits, never 500s."""
        try:
            return self._client.query_points(
                self.collection, query=query, using=using,
                limit=top_k, query_filter=self._qfilter(flt),
            ).points
        except Exception as e:
            log.warning("%s search filter failed (%s); retrying unfiltered "
                        "(reingest to enable as_of filtering)", using, e)
            return self._client.query_points(
                self.collection, query=query, using=using, limit=top_k,
            ).points

    def count(self) -> int:
        if self._client is None:
            return self._mem.count()
        return self._client.count(self.collection).count

    def seen_hashes(self) -> set[str]:
        """All content hashes already indexed — seeds the cross-doc deduper so
        incremental ingests dedup against existing data (fresh store -> empty)."""
        if self._client is None:
            return self._mem.seen_hashes()
        out: set[str] = set()
        offset = None
        try:
            while True:
                pts, offset = self._client.scroll(
                    self.collection, limit=1000, offset=offset,
                    with_payload=["content_hash"], with_vectors=False,
                )
                for p in pts:
                    h = (p.payload or {}).get("content_hash")
                    if h:
                        out.add(h)
                if offset is None:
                    break
        except Exception as e:
            log.warning("seen_hashes scan failed: %s", e)
        return out

    def hashes_present(self, hashes: list[str], doc_id: Optional[str] = None) -> set[str]:
        """Batch probe: return the subset of content_hashes already present.

        Uses a MatchAny filter so it's O(batch) instead of O(collection). When
        doc_id is given, also filters by doc_id so a hash under a DIFFERENT document
        does NOT suppress this document's chunk (cross_doc=False semantics).
        On any error, returns empty set so ingest over-keeps rather than over-drops.
        """
        if not hashes:
            return set()
        if self._client is None:
            return self._mem.hashes_present(hashes, doc_id)
        from qdrant_client import models as qm

        try:
            must = [qm.FieldCondition(key="content_hash", match=qm.MatchAny(any=hashes))]
            if doc_id is not None:
                must.append(qm.FieldCondition(key="doc_id", match=qm.MatchValue(value=doc_id)))
            flt = qm.Filter(must=must)
            out: set[str] = set()
            offset = None
            while True:
                pts, offset = self._client.scroll(
                    self.collection,
                    scroll_filter=flt,
                    limit=min(len(hashes), 1000),
                    offset=offset,
                    with_payload=["content_hash"],
                    with_vectors=False,
                )
                for p in pts:
                    h = (p.payload or {}).get("content_hash")
                    if h:
                        out.add(h)
                if offset is None:
                    break
            return out
        except Exception as e:
            log.warning("hashes_present probe failed (%s); treating as none present", e)
            return set()

    def iter_chunks(self):
        """Yield every stored Chunk (used by the graph replay at API startup)."""
        if self._client is None:
            yield from self._mem.iter_chunks()
            return
        offset = None
        while True:
            pts, offset = self._client.scroll(
                self.collection, limit=1000, offset=offset,
                with_payload=True, with_vectors=False,
            )
            for h in self._hits_from_qdrant(pts, "replay"):
                yield h.chunk
            if offset is None:
                break

    def list_documents(self) -> list[dict]:
        """All documents in the store: [{doc_id, title, chunks}], for management."""
        agg: dict[str, dict] = {}
        if self._client is None:
            for r in self._mem._rows:
                ch = r["chunk"]
                d = agg.setdefault(ch.doc_id, {"doc_id": ch.doc_id, "title": ch.meta.title, "chunks": 0})
                d["chunks"] += 1
            return list(agg.values())
        offset = None
        while True:
            pts, offset = self._client.scroll(
                self.collection, limit=1000, offset=offset,
                with_payload=True, with_vectors=False,
            )
            for p in pts:
                pl = p.payload or {}
                did = pl.get("doc_id")
                meta = pl.get("meta") or {}
                d = agg.setdefault(did, {"doc_id": did, "title": meta.get("title"), "chunks": 0})
                d["chunks"] += 1
            if offset is None:
                break
        return list(agg.values())

    def delete_document(self, doc_id: str) -> int:
        """Permanently delete every chunk of a document. Returns chunks removed.
        Call close() afterwards to flush the deletion to disk (file mode)."""
        if self._client is None:
            n0 = len(self._mem._rows)
            self._mem._rows = [r for r in self._mem._rows if r["chunk"].doc_id != doc_id]
            return n0 - len(self._mem._rows)
        from qdrant_client import models as qm

        flt = qm.Filter(must=[qm.FieldCondition(key="doc_id", match=qm.MatchValue(value=doc_id))])
        removed = self._client.count(self.collection, count_filter=flt).count
        self._client.delete(self.collection, points_selector=qm.FilterSelector(filter=flt))
        return removed

    def reset(self) -> None:
        """Wipe the collection (demo reset). The SQL store is the source of truth and is
        re-indexed right after."""
        if self._client is None:
            self._mem._rows = []
            return
        dim = get_settings().models.get("embedding", {}).get("dim", 1024)
        quant = get_settings().p("retrieval", "quantization", default="int8")
        ensure_collection(self._client, self.collection, dim, recreate=True, quantization=quant)

    def close(self) -> None:
        """Flush + release the store. REQUIRED for embedded (file-mode) Qdrant in
        short-lived processes: persistence is finalised on close(), and relying on
        __del__ fails (it runs during interpreter shutdown when imports are gone),
        silently losing the just-ingested data. Long-running servers persist anyway.
        """
        if self._client is not None:
            try:
                self._client.close()
            except Exception as e:
                log.warning("store close failed: %s", e)


@lru_cache
def get_store() -> VectorStore:
    return VectorStore()


def active_filter(doc_types: Optional[list[str]] = None, vendor_id: Optional[int] = None) -> dict:
    """Only current knowledge (superseded / retracted chunks are deleted, but keep the flag)."""
    flt: dict[str, Any] = {"is_active": True}
    if doc_types:
        flt["doc_types"] = doc_types
    if vendor_id is not None:
        flt["vendor_id"] = vendor_id
    return flt
