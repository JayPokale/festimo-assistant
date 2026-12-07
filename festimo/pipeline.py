"""Festimo pipeline, on rag-chatbot's node layout:

    SEC (security.scan_input) → chitchat → CLR (clarify) → condense → UND (understand) → route
      ├─ refuse      fixed text, nothing forwarded
      ├─ faq         semantic cache → hybrid search over FAQ + festimo.ai (Qdrant) → rerank → LLM pick
      │              └─ nothing answers it → ask the Festimo team (gap, answerer=ops)
      ├─ vendor_fact exact key → rule coverage (SQL) → learned answers (Qdrant + NLI / LLM judge)
      │              └─ miss → ask the vendor (gap): the self-learning loop
      └─ discovery   SQL over confirmed facts

answer_query_stream() yields rag-chatbot's SSE events (status → meta → token → final) while the
pipeline runs in a worker thread, so the UI shows each step live. Answers about vendors are rendered
from SQL rows; the LLM only reads (understand, pick, judge, extract) and never writes a fact.
"""
from __future__ import annotations

import queue
import threading
from datetime import date
from typing import Iterator

from pydantic import BaseModel

from .cache import get_cache
from .knowledge import gaps, geo, index, kb
from .llm.structured import LLMError, chat_json
from .logging_utils import get_logger
from .query import chitchat, clarify, security, understanding
from .query.condense import condense
from .query.router import Route, route
from .schema import Answer
from .store import db

log = get_logger("pipeline")

FAQ_PROMPT = """You are Festimo's assistant. Below are passages from Festimo's FAQ and website (festimo.ai).
Find the ONE passage that directly answers the host's question. It must answer this exact question, not just a
related topic. If none does, entry is null. Do not guess, do not combine passages, do not add facts.

Reply with ONLY JSON: {{"entry": <passage number or null>, "answer": "<warm, plain answer in at most 3 sentences, using only that passage; empty if entry is null>"}}

Passages:
{passages}"""


class FaqPick(BaseModel):
    entry: int | None = None
    answer: str = ""


MATCH_PROMPT = """A host asked a vendor-specific question. Below are answers this vendor already gave.
Does one of them answer the new question? Only say yes if it has the same meaning, not just the same topic.
Reply with ONLY JSON: {"match": <entry number or null>}"""


class Match(BaseModel):
    match: int | None = None


class Trace(list):
    """The "How I answered" trace. Each step is also pushed live to the stream."""

    def __init__(self, on_step=None):
        super().__init__()
        self._on_step = on_step

    def append(self, step) -> None:
        super().append(step)
        if self._on_step:
            self._on_step(step)

    def progress(self, stage: str, detail: str) -> None:
        """Live-only status before a slow step (an LLM call); not stored in the trace."""
        if self._on_step:
            self._on_step([stage, detail])


# ---------------------------------------------------------------- entry points

def answer_query_stream(query: str, chat_id: str) -> Iterator[dict]:
    text = query.strip()[:800]
    history = _history(chat_id)
    host = _store(chat_id, "host", text, {})
    yield {"type": "host", "message": host}
    events: "queue.Queue[object]" = queue.Queue()
    done = object()
    trace = Trace(lambda s: events.put({"type": "status", "stage": s[0], "detail": s[1]}))
    box: dict = {}

    def work() -> None:
        try:
            box["reply"] = _route(chat_id, text, history, trace)
        except LLMError as e:
            trace.append(["error", str(e)[:200]])
            box["reply"] = {"text": "I'm having trouble reaching my language model right now. Please try again "
                                    "in a moment.", "kind": "error"}
        except Exception as e:  # never leave the host without a reply
            log.exception("pipeline failed")
            trace.append(["error", type(e).__name__])
            box["reply"] = {"text": "Something went wrong on my side. Please try again.", "kind": "error"}
        finally:
            events.put(done)

    threading.Thread(target=work, daemon=True).start()
    while (ev := events.get()) is not done:
        yield ev
    reply = box["reply"]
    reply_text = reply.pop("text")
    yield {"type": "meta", "route": reply.get("route", ""), "kind": reply.get("kind", "")}
    yield {"type": "token", "text": reply_text}
    bot = _store(chat_id, "bot", reply_text, {**reply, "trace": list(trace)})
    yield {"type": "final", "message": bot}


def handle(chat_id: str, text: str) -> tuple[dict, dict]:
    """Non-streaming: run the pipeline, return (host message, bot message)."""
    host = bot = None
    for ev in answer_query_stream(text, chat_id):
        if ev["type"] == "host":
            host = ev["message"]
        elif ev["type"] == "final":
            bot = ev["message"]
    return host, bot


def _store(chat_id: str, role: str, text: str, meta: dict) -> dict:
    mid = db.run("INSERT INTO messages(chat_id, role, text, meta, created_at) VALUES(?,?,?,?,?)",
                 chat_id, role, text, db.J(meta), db.now())
    return {"id": mid, "chat_id": chat_id, "role": role, "text": text, "meta": meta, "created_at": db.now()}


def _history(chat_id: str) -> list[dict]:
    rows = db.rows("SELECT role, text FROM messages WHERE chat_id=? ORDER BY id DESC LIMIT 6", chat_id)[::-1]
    return [{"role": "user" if m["role"] == "host" else "assistant", "content": m["text"]} for m in rows]


# ---------------------------------------------------------------- routing

def _route(chat_id: str, raw: str, history: list[dict], trace: list) -> dict:
    text, report = security.scan_input(raw)
    if report["crisis"]:
        return _refuse("crisis", "security: crisis language (regex, before any LLM call)", trace)
    if report["injection"]:
        return _refuse("unsafe", "security: prompt-injection phrasing (regex, before any LLM call)", trace)
    if report["pii"]:
        trace.append(["security", f"redacted {', '.join(report['pii']).lower()} before the LLM sees the message"])
    if chitchat.is_chitchat(text):
        trace.append(["chitchat", "small talk → fixed reply (no LLM)"])
        return {"text": chitchat.chitchat_reply(text), "kind": "chat", "route": Route.chitchat.value}
    if amb := clarify.detect_ambiguity(text, history):
        trace.append(["clarify", "bare topic → one question with options (no LLM)"])
        return {"text": amb["question"], "kind": "clarify", "route": Route.clarify.value,
                "actions": [{"label": c, "text": c} for c in amb["chips"]]}
    if history:
        _progress(trace, "condense", "checking whether this follows up on earlier messages…")
    standalone = condense(text, history)
    if standalone != text:
        trace.append(["condense", f"follow-up rewritten: “{standalone}”"])
    _progress(trace, "understand", "reading the question (LLM)…")
    u = understanding.understand(standalone, history)
    u.question = security.redact_pii(u.question)[0]
    trace.append(["understand", f"intent={u.intent} · vendor={u.vendor} · attribute={u.attribute} · "
                                f"location={u.location} · date={u.date}"])
    r = route(u)
    if r is Route.refuse:
        if u.intent == "other":
            trace.append(["guardrail", "off-topic → fixed reply"])
            return {"text": chitchat.REPLY["other"], "kind": "chat", "route": r.value}
        return _refuse(u.intent, f"intent={u.intent}", trace)
    if r is Route.chitchat:
        return {"text": chitchat.chitchat_reply(text), "kind": "chat", "route": r.value}
    if r is Route.faq:
        out = _faq(chat_id, u, standalone, trace)
    else:
        place = geo.resolve_place(u.location)
        if place:
            trace.append(["resolve place", _place_desc(place)])
        out = _discovery(u, place, trace) if r is Route.discovery else _vendor_fact(chat_id, u, place, trace)
    out.setdefault("route", r.value)
    if chitchat.ALLERGY.search(text) and out["kind"] in ("fact", "stale", "pending"):
        trace.append(["guardrail", "allergy question → 'confirm directly' caveat"])
        out["text"] += chitchat.ALLERGY_NOTE
    return out


def _progress(trace: list, stage: str, detail: str) -> None:
    if isinstance(trace, Trace):
        trace.progress(stage, detail)


def _refuse(reason: str, why: str, trace: list) -> dict:
    trace.append(["guardrail", f"{why} → fixed {reason} reply; nothing sent to vendors"])
    db.event("guard", f"Guardrail: {reason} message got a fixed reply, nothing forwarded")
    return {"text": chitchat.REPLY[reason], "kind": "guard", "route": Route.refuse.value}


def _place_desc(p: dict) -> str:
    if p["type"] == "city":
        return f"{p['name']} → {geo.COUNTIES[p['county']]}" + (f" (via {p['via']})" if p.get("via") else "")
    return f"{p['name']} ({p['type']})"


# ---------------------------------------------------------------- Festimo questions: FAQ + festimo.ai

def _faq(chat_id: str, u: understanding.Understanding, text: str, trace: list) -> dict:
    q = u.question or text
    cache, cache_meta = get_cache(), {"route": "faq", "kb": db.scalar("SELECT COUNT(*) FROM faq")}
    if hit := cache.get(q, cache_meta):
        trace.append(["cache", "semantic cache hit (same question answered before)"])
        return {"text": hit.text, "kind": "faq", **hit.meta}
    hits = index.search(q, ["faq", "site"], trace=trace)
    if hits:
        passages = "\n".join(
            f"[{i}] ({'FAQ' if h.chunk.meta.document_type.value == 'faq' else 'festimo.ai: ' + h.chunk.meta.title}) "
            f"{(h.chunk.parent_text or h.chunk.text)[:700]}" for i, h in enumerate(hits, 1))
        _progress(trace, "faq", "choosing the passage that answers it (LLM)…")
        pick = chat_json(FAQ_PROMPT.format(passages=passages), f"Host question: {q}", FaqPick, max_tokens=250)
    else:
        pick = FaqPick()
    if not pick.entry or not 0 < pick.entry <= len(hits) or not pick.answer.strip():
        trace.append(["faq", f"{len(hits)} passages checked, none answers it → ask Festimo team"])
        return _ask(chat_id, "ops", None, "custom", {"name": q}, {"type": "question", "text": q}, q, trace)
    m = hits[pick.entry - 1].chunk.meta
    learned = m.source == "ops"
    where = f"FAQ “{m.title}”" if m.document_type.value == "faq" else f"festimo.ai page “{m.title}”"
    trace.append(["faq", f"answered from passage {pick.entry}: {where}" + (" (taught by Festimo team)" if learned else "")])
    if learned:
        db.event("reuse", "Answered a platform question from an FAQ the team taught earlier")
    meta = {"learned": learned, "provenance": {"source": m.source or "site", "at": m.valid_from,
                                               "faq_id": m.faq_id, "url": m.source_url}}
    cache.put(q, cache_meta, Answer(query=q, route="faq", text=pick.answer.strip(), meta=meta))
    return {"text": pick.answer.strip(), "kind": "faq", **meta}


# ---------------------------------------------------------------- vendor facts

def _vendor_fact(chat_id: str, u: understanding.Understanding, place: dict | None, trace: list) -> dict:
    v = kb.find_vendor(u.vendor)
    if not v:
        opts = [x for x in kb.vendors() if not u.category or x["category"] == u.category] or kb.vendors()
        trace.append(["resolve vendor", f"“{u.vendor}” not found → clarify"])
        return {"text": "Which vendor do you mean?", "kind": "clarify",
                "actions": [{"label": x["name"], "text": f"I mean {x['name']}"} for x in opts[:6]]}
    trace.append(["resolve vendor", f"{v['name']} (#{v['id']}, {v['category']})"])
    attr = u.attribute or "custom"
    a = kb.attrs()[attr]
    question = u.question or f"{a['label']}?"

    if a["scope"] == "location":
        if not place:
            return {"text": "Where's the celebration? A city or ZIP code works.", "kind": "clarify",
                    "actions": [{"label": c, "text": c} for c in ("Palo Alto", "San Jose", "Oakland")]}
        target, scope = place, geo.target_scope(place)
    elif a["scope"] == "date":
        try:
            target = {"date": date.fromisoformat(u.date or "").isoformat(), "name": geo.fmt_date(u.date)}
        except ValueError:
            return {"text": "Which date are you planning for?", "kind": "clarify"}
        scope = {"type": "date", "date": target["date"]}
    elif attr == "custom":
        target, scope = {"name": question, "text": question}, {"type": "question", "text": question}
    else:
        target, scope = {"name": ""}, {"type": "none"}

    f = _match_learned(v, question, trace) if attr == "custom" else kb.lookup(v["id"], attr, target)
    if not f:
        trace.append(["fact lookup", f"MISS: no fact for ({v['name']}, {attr}, {geo.describe_scope(scope)})"])
        return _ask(chat_id, "vendor", v, attr, target, scope, question, trace)

    learned = f["source"] in kb.LEARNED_SOURCES
    trace.append(["fact lookup", f"HIT: fact #{f['id']} · scope {geo.describe_scope(f['scope'])} · "
                                 f"source {f['source']}" + (" (learned)" if learned else "")])
    if learned:
        db.event("reuse", f"Answered from learned fact #{f['id']}, no need to ask {v['name']} again")
    out = {"text": kb.render(v, f["attribute"], f, target if f["attribute"] == attr else None),
           "kind": "fact", "learned": learned,
           "provenance": {"source": f["source"], "at": f["valid_from"], "fact_id": f["id"]}}
    if kb.is_stale(f):
        trace.append(["freshness", f"fact older than {kb.attrs()[f['attribute']]['ttl_days']}-day TTL → re-verify"])
        try:
            gaps.open_gap(chat_id, "vendor", v, f["attribute"], target, f["scope"] if attr == "custom" else scope,
                          question)
            out["text"] += "\n_This was confirmed a while ago, so I've asked them to re-confirm. I'll update you here._"
            out["kind"] = "stale"
        except gaps.LimitError:
            pass
    return out


def _match_learned(v: dict, question: str, trace: list) -> dict | None:
    """Has this vendor already answered a question with the same meaning? Hybrid search over the
    vendor's fact chunks, then NLI both ways (ML mode) or an LLM judge (light mode)."""
    hits = [h for h in index.search(question, ["fact"], vendor_id=v["id"], trace=trace) if h.chunk.meta.fact_id]
    if not hits:
        return None
    from .llm import nli

    if nli._model() is not None:
        t = 0.8
        for h in hits:
            known = h.chunk.text.split("\nQ: ", 1)[-1].split("\nA: ", 1)[0]
            if nli.entailment(known, question) >= t and nli.entailment(question, known) >= t:
                trace.append(["semantic match", f"NLI: same question as fact #{h.chunk.meta.fact_id}"])
                return kb.fact(h.chunk.meta.fact_id)
        trace.append(["semantic match", f"NLI: none of {len(hits)} known answers means the same"])
        return None
    listing = "\n".join(f"[{i}] {h.chunk.text}" for i, h in enumerate(hits, 1))
    _progress(trace, "semantic match", f"asking the LLM judge about {len(hits)} known answers…")
    m = chat_json(MATCH_PROMPT, f"New question: {question}\n\nKnown answers:\n{listing}", Match, max_tokens=30)
    trace.append(["semantic match", f"LLM judge over {len(hits)} known answers → "
                                    + (f"entry {m.match}" if m.match else "no equivalent")])
    if m.match and 0 < m.match <= len(hits):
        f = kb.fact(hits[m.match - 1].chunk.meta.fact_id)
        return f if f["status"] == "active" else None
    return None


def _ask(chat_id: str, answerer: str, v: dict | None, attr: str, target: dict, scope: dict,
         question: str, trace: list) -> dict:
    name = v["name"] if v else "the Festimo team"
    try:
        g, created = gaps.open_gap(chat_id, answerer, v, attr, target, scope, question)
    except gaps.LimitError as e:
        trace.append(["guardrail", f"{e} daily ask limit reached"])
        return {"text": f"I can't confirm that yet, and I've already sent several questions to {name} today. "
                        "Please check back later, or ask them directly when you request a quote.", "kind": "limit"}
    n = gaps.waiting(g["id"])
    trace.append(["gap", f"#{g['id']} " + ("opened, message sent" if created else f"already open → joined ({n} waiting)")])
    hours = f"~{v['reply_h']:g}h" if v else "a few hours"
    if created:
        text = (f"I don't have that confirmed yet, so I've asked **{name}** directly. They usually reply "
                f"within {hours}. I'll post the answer right here.")
    else:
        text = (f"Another host asked **{name}** the same thing a little while ago, so I've added you to that "
                f"question. You'll get the answer here as soon as they reply.")
    if v and attr == "delivers_to" and target.get("type") in ("city", "county"):
        alts = kb.alternatives(v, target)
        if alts:
            text += f"\n\nMeanwhile, these {v['category']} vendors are confirmed for {target['name']}:\n" + "\n".join(
                f"- **{o['name']}**: {f['value'].get('note', '')}" for o, f in alts)
    return {"text": text, "kind": "pending", "gap_id": g["id"], "answerer": answerer}


def _discovery(u: understanding.Understanding, place: dict | None, trace: list) -> dict:
    cands = [v for v in kb.vendors() if not u.category or v["category"] == u.category]
    if not cands:
        return {"text": f"I don't have any {u.category} vendors yet. Festimo's vendor pilot is just starting "
                        "in the Bay Area.", "kind": "discovery"}
    label = u.category or "vendor"
    when = None
    if u.attribute == "available_on" and u.date:
        when = {"date": u.date, "name": geo.fmt_date(u.date)}
    if not place and not when:
        trace.append(["discovery", f"{len(cands)} {label} vendors"])
        return {"text": f"Here are our {label} vendors:\n" + "\n".join(
            f"- **{v['name']}** ({v['category']}, {geo.CITIES[v['base']][0]}): {v['blurb']}" for v in cands),
            "kind": "discovery"}
    attr, target = ("available_on", when) if when else ("delivers_to", place)
    yes, no, unknown = [], [], []
    for v in cands:
        f = kb.lookup(v["id"], attr, target)
        (unknown if not f else no if f["value"]["answer"] == "no" else yes).append((v, f))
    trace.append(["discovery", f"{attr} @ {target['name']}: {len(yes)} confirmed · {len(no)} no · {len(unknown)} unknown"])
    lines = [f"For **{target['name']}**:"]
    lines += [f"- ✓ **{v['name']}**: {f['value'].get('note', '')}" for v, f in yes]
    lines += [f"- ✗ **{v['name']}**: {f['value'].get('note', '')}" for v, f in no]
    if not yes:
        lines.append(f"- No {label} vendor has confirmed this yet.")
    if unknown:
        lines.append("\nNot confirmed yet: " + ", ".join(v["name"] for v, _ in unknown) + ". Tap one and I'll ask them.")
    ask = (lambda v: f"Is {v['name']} available on {target['name']}?") if when else \
          (lambda v: f"Does {v['name']} deliver to {target['name']}?")
    return {"text": "\n".join(lines), "kind": "discovery",
            "actions": [{"label": f"Ask {v['name']}", "text": ask(v)} for v, _ in unknown[:3]]}
