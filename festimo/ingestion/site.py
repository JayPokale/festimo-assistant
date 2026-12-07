"""festimo.ai ingestion: crawl → parse → chunk → dedup → embed → Qdrant (rag-chatbot's ingestion flow).

    python -m festimo.ingestion.site --refresh   # crawl festimo.ai, save the snapshot, index it
    python -m festimo.ingestion.site             # index the saved snapshot only (offline)

The crawl is polite: same host only, robots.txt honoured, one request at a time with a delay, and an
identifying user agent. The snapshot (data/site/festimo_ai.json) is committed, so the demo starts
offline and the answers stay reproducible; re-run with --refresh when the site changes.
Chunking reuses rag-chatbot's semantic splitter (sentence windows without bge-m3) and its deduper.
"""
from __future__ import annotations

import argparse
import json
import re
import time
from pathlib import Path
from urllib import robotparser
from urllib.parse import urljoin, urlparse

from ..config import DATA_DIR
from ..logging_utils import get_logger
from ..schema import Chunk, DocMeta, DocType, content_hash

log = get_logger("site")

BASE = "https://www.festimo.ai/"
UA = "FestimoAssistantIngest/1.0 (+https://www.festimo.ai; first-party assistant knowledge base)"
SNAPSHOT = DATA_DIR / "site" / "festimo_ai.json"
_SKIP = re.compile(r"\.(png|jpe?g|svg|ico|webp|gif|css|js|json|xml|webmanifest|pdf)$|^/_astro/", re.I)
_DROP_TAGS = ("script", "style", "noscript", "svg", "form", "nav", "footer", "header", "button", "template")
MAX_TOKENS = 220            # small passages: answers to platform questions are a few sentences


def _norm_url(u: str) -> str:
    p = urlparse(u)
    path = p.path if p.path.endswith("/") or "." in p.path.rsplit("/", 1)[-1] else p.path + "/"
    return f"{p.scheme}://{p.netloc}{path}"


def parse(html: str, url: str) -> dict:
    """HTML → {url, title, description, sections: [{heading, text}]} grouped under h1–h3."""
    from bs4 import BeautifulSoup

    soup = BeautifulSoup(html, "html.parser")
    title = (soup.title.string or "").strip() if soup.title else url
    desc = soup.find("meta", attrs={"name": "description"})
    for t in soup(_DROP_TAGS):
        t.decompose()
    root = soup.find("main") or soup.body or soup
    sections: list[dict] = []
    cur = {"heading": title, "parts": []}
    for el in root.find_all(["h1", "h2", "h3", "h4", "p", "li", "dt", "dd", "blockquote", "figcaption", "td"]):
        if el.find_parent(["li", "td", "blockquote"]) and el.name in ("p",):
            continue                                      # nested text is read with its parent
        text = re.sub(r"\s+", " ", el.get_text(" ", strip=True)).strip()
        if not text:
            continue
        if el.name in ("h1", "h2", "h3"):
            if cur["parts"]:
                sections.append(cur)
            cur = {"heading": text, "parts": []}
        elif len(text) > 2 and text not in cur["parts"]:
            cur["parts"].append(text)
    if cur["parts"]:
        sections.append(cur)
    return {
        "url": url, "title": title,
        "description": (desc.get("content") or "").strip() if desc else "",
        "sections": [{"heading": s["heading"], "text": " ".join(s["parts"])} for s in sections],
    }


def crawl(base: str = BASE, max_pages: int = 40, delay: float = 0.8) -> list[dict]:
    import httpx

    rp = robotparser.RobotFileParser(urljoin(base, "/robots.txt"))
    try:
        rp.read()
    except Exception as e:  # pragma: no cover - network
        log.warning("robots.txt unreadable (%s); crawling the home page only", e)
        max_pages = 1
    host = urlparse(base).netloc
    queue, seen, pages = [_norm_url(base)], set(), []
    with httpx.Client(headers={"User-Agent": UA}, follow_redirects=True, timeout=20) as client:
        while queue and len(pages) < max_pages:
            url = queue.pop(0)
            if url in seen:
                continue
            seen.add(url)
            if not rp.can_fetch(UA, url):
                log.info("robots.txt disallows %s", url)
                continue
            try:
                r = client.get(url)
            except Exception as e:  # pragma: no cover - network
                log.warning("fetch failed %s: %s", url, e)
                continue
            if r.status_code != 200 or "text/html" not in r.headers.get("content-type", ""):
                continue
            page = parse(r.text, str(r.url))
            page["robots"] = _meta_robots(r.text)
            pages.append(page)
            log.info("fetched %s (%d sections)", url, len(page["sections"]))
            for href in re.findall(r'href="([^"#?]+)', r.text):
                nxt = urljoin(str(r.url), href)
                if urlparse(nxt).netloc == host and not _SKIP.search(urlparse(nxt).path):
                    nxt = _norm_url(nxt)
                    if nxt not in seen and nxt not in queue:
                        queue.append(nxt)
            time.sleep(delay)
    return pages


def _meta_robots(html: str) -> str:
    m = re.search(r'<meta name="robots" content="([^"]*)"', html)
    return m.group(1) if m else ""


def save(pages: list[dict]) -> Path:
    SNAPSHOT.parent.mkdir(parents=True, exist_ok=True)
    SNAPSHOT.write_text(json.dumps({"source": BASE, "fetched_at": time.strftime("%Y-%m-%d"),
                                    "pages": pages}, indent=1, ensure_ascii=False))
    return SNAPSHOT


def chunks_from(pages: list[dict]) -> list[Chunk]:
    from ..chunking.semantic import semantic_split
    from ..ingestion.dedup import Deduper

    out: list[Chunk] = []
    dedup = Deduper()                               # intra-page repeats (headers, repeated CTAs)
    for page in pages:
        path = urlparse(page["url"]).path or "/"
        doc_id = f"site:{path}"
        page_chunks: list[Chunk] = []
        for sec in page["sections"]:
            body = sec["text"]
            if len(body) < 40:
                continue
            for piece in semantic_split(body, MAX_TOKENS):
                text = f"{page['title']} › {sec['heading']}\n{piece}"
                h = content_hash(piece)
                i = len(page_chunks)
                page_chunks.append(Chunk(
                    chunk_id=Chunk.make_id(doc_id, i), doc_id=doc_id, text=text, chunk_index=i,
                    parent_text=body if len(body) < 2000 else None,
                    parent_section_path=f"festimo.ai{path} > {sec['heading']}", content_hash=h,
                    meta=DocMeta(doc_id=doc_id, document_type=DocType.site, title=page["title"],
                                 source="site", source_url=page["url"], content_hash=h)))
        out += dedup.filter_new(page_chunks)
    return out


def ingest_snapshot(path: Path = SNAPSHOT) -> int:
    if not path.exists():
        log.warning("no festimo.ai snapshot at %s; run: python -m festimo.ingestion.site --refresh", path)
        return 0
    pages = json.loads(path.read_text())["pages"]
    chunks = chunks_from(pages)
    if chunks:
        from ..embeddings import get_embedder
        from ..vectorstore import get_store

        dense, sparse = get_embedder().encode([c.text for c in chunks])
        get_store().upsert(chunks, dense, sparse)
    log.info("indexed %d festimo.ai passages from %d pages", len(chunks), len(pages))
    return len(chunks)


def main() -> None:  # pragma: no cover - CLI
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--refresh", action="store_true", help="crawl festimo.ai and overwrite the snapshot")
    ap.add_argument("--max-pages", type=int, default=40)
    a = ap.parse_args()
    if a.refresh:
        pages = crawl(max_pages=a.max_pages)
        print(f"saved {len(pages)} pages → {save(pages)}")
    print(f"chunks: {len(chunks_from(json.loads(SNAPSHOT.read_text())['pages']))}")


if __name__ == "__main__":  # pragma: no cover
    main()
