"""FastAPI service (rag-chatbot's api/main.py, extended with Festimo's routes).

Kept from rag-chatbot: CORS, per-IP rate limit, optional login gate (APP_PASSWORD), /health with
per-backend status, /metrics, /query + /query/stream (SSE with heartbeats, pipeline in a worker
thread), /feedback, and serving the built React app (frontend/dist). Added: customer chats stored
server-side (vendor answers arrive later), vendor inbox and self-service details, ops review, demo
controls. Run with ONE worker when Qdrant is embedded (single-writer file store).
"""
from __future__ import annotations

import hashlib
import hmac as _hmac
import json
import os
import queue
import re
import threading
import time as _time_mod
import uuid
from collections import deque
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import parse_qs

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .. import config, pipeline
from ..cache import get_cache
from ..knowledge import gaps, geo, index, kb, portal, seed
from ..logging_utils import get_logger
from ..store import db
from ..vectorstore import get_store

log = get_logger("api")
_FRONTEND_DIST = Path(__file__).resolve().parents[2] / "frontend" / "dist"


def _sla_loop() -> None:
    while True:
        _time_mod.sleep(30)
        try:
            gaps.sla_tick()
        except Exception as e:  # noqa: BLE001 (keep the loop alive)
            db.event("error", f"SLA tick failed: {e}")


def _warm_nli() -> None:
    """rag-chatbot: warm-load the NLI model off the request path (no-op in light mode)."""
    try:
        from ..llm.nli import warm
        log.info("NLI warm-load: %s", "ready" if warm() else "model absent (LLM judge used)")
    except Exception as e:  # pragma: no cover
        log.warning("NLI warm-load failed: %s", e)


@asynccontextmanager
async def lifespan(_app):
    from ..health import enforce_real_models
    from ..version import banner

    log.info(banner())
    enforce_real_models()                     # no-op unless REQUIRE_REAL_MODELS=true
    if (os.getenv("APP_ENV", "").lower() == "production" and _auth_enabled()
            and _auth_conf()[2] == config.SECRET == "dev-secret-change-me"):
        raise RuntimeError("refusing to start: set a strong APP_SECRET in production")
    log.info("sql store: %s", db.init())
    if os.getenv("FESTIMO_RESET", "").lower() in ("1", "true", "yes") or not db.scalar("SELECT COUNT(*) FROM vendors"):
        seed.seed()                           # ./demo.sh starts every run from fresh demo data
    get_store()                               # open the (single-writer) store in the main thread first
    index.rebuild()                           # SQL is the source of truth; vectors are derived
    threading.Thread(target=_warm_nli, name="nli-warm", daemon=True).start()
    threading.Thread(target=_sla_loop, name="sla", daemon=True).start()
    yield
    get_store().close()


app = FastAPI(title="Festimo Assistant", version="1.0.0", lifespan=lifespan)

_cors = os.getenv("CORS_ORIGINS", "*")
_origins = ["*"] if _cors.strip() == "*" else [o.strip() for o in _cors.split(",") if o.strip()]
app.add_middleware(CORSMiddleware, allow_origins=_origins, allow_credentials=_origins != ["*"],
                   allow_methods=["*"], allow_headers=["*"])

# --- rate limiting (rag-chatbot 4.1): in-memory per-IP window on the LLM-spending routes ---
_RATE_PER_MIN = int(os.getenv("RATE_LIMIT_PER_MIN", "60"))
_rate_hits: dict[str, deque] = {}


@app.middleware("http")
async def _rate_limit(request, call_next):
    p = request.url.path
    costly = p.startswith(("/query", "/feedback")) or (request.method == "POST" and p.endswith("/messages"))
    if _RATE_PER_MIN > 0 and costly:
        ip = request.client.host if request.client else "unknown"
        now = _time_mod.monotonic()
        dq = _rate_hits.setdefault(ip, deque())
        while dq and now - dq[0] > 60.0:
            dq.popleft()
        if len(dq) >= _RATE_PER_MIN:
            return JSONResponse({"detail": "rate limit exceeded, slow down"}, status_code=429)
        dq.append(now)
    return await call_next(request)


def _http(fn, *a, **kw):
    try:
        return fn(*a, **kw)
    except KeyError:
        raise HTTPException(404, "not found")
    except gaps.Forbidden as e:
        raise HTTPException(403, str(e))
    except gaps.Conflict as e:
        raise HTTPException(409, str(e))
    except gaps.LimitError as e:
        raise HTTPException(429, f"{e} limit reached")
    except ValueError as e:
        raise HTTPException(400, str(e))


# ---------------------------------------------------------------- health / metrics (rag-chatbot)

def _backends() -> dict:
    from ..health import model_status

    st = model_status()
    return {"sql": db.backend, "qdrant": get_store().backend, "redis": get_cache().backend,
            "embedder": "bge-m3" if st["embedder"] == "real" else "hash (light mode)",
            "reranker": _probe("reranker"), "nli": _probe("nli")}


def _probe(name: str) -> str:
    """Report a lazily loaded model without forcing the load on the request path."""
    try:
        if name == "reranker":
            from ..retrieval.reranker import _model
        else:
            from ..llm.nli import _model
        info = _model.cache_info()
        if not info.currsize:
            return "not loaded yet"
        return "ready" if _model() is not None else "absent (light mode)"
    except Exception:
        return "absent (light mode)"


@app.get("/health")
def health(deep: bool = False) -> dict:
    from ..health import model_status
    from ..version import build_info

    return {"status": "ok", "build": build_info(), "indexed_chunks": get_store().count(),
            "backends": _backends(), "models": model_status(deep=deep)}


@app.get("/metrics")
def metrics() -> dict:
    from ..obs import snapshot
    return snapshot()


# ---------------------------------------------------------------- chat (rag-chatbot query routes)

class QueryIn(BaseModel):
    query: str
    chat_id: str


def _validate(body: QueryIn) -> None:
    from ..config import get_settings
    max_chars = get_settings().p("api", "max_query_chars", default=800)
    if not body.query.strip():
        raise HTTPException(400, "empty message")
    if len(body.query) > max_chars:
        raise HTTPException(413, f"message too long (max {max_chars} chars)")
    if not db.one("SELECT id FROM chats WHERE id=?", body.chat_id):
        raise HTTPException(404, "chat not found")


def _record(msg: dict, t0: float) -> None:
    from ..obs import record
    meta = msg.get("meta") or {}
    record(meta.get("route") or meta.get("kind", "unknown"), (_time_mod.perf_counter() - t0) * 1000,
           meta.get("kind") == "pending", meta.get("kind") == "error")


@app.post("/query")
def query(body: QueryIn) -> dict:
    _validate(body)
    t0 = _time_mod.perf_counter()
    host, bot = pipeline.handle(body.chat_id, body.query)
    _record(bot, t0)
    return {"host": host, "bot": bot}


@app.post("/query/stream")
def query_stream(body: QueryIn) -> StreamingResponse:
    """Server-sent events: host → status* → meta → token → final (see docs/API.md).

    rag-chatbot's pattern: the pipeline runs in a worker thread and an SSE comment (": ping") is sent
    whenever nothing happens for HEARTBEAT_S, so proxies don't kill a slow LLM call."""
    _validate(body)
    t0 = _time_mod.perf_counter()

    def _events():
        HEARTBEAT_S = 10.0
        q: "queue.Queue[object]" = queue.Queue()
        done = object()

        def _run() -> None:
            try:
                for ev in pipeline.answer_query_stream(body.query, body.chat_id):
                    q.put(ev)
            except Exception as e:  # pragma: no cover
                q.put({"type": "error", "message": str(e)})
            finally:
                q.put(done)

        threading.Thread(target=_run, daemon=True).start()
        while True:
            try:
                ev = q.get(timeout=HEARTBEAT_S)
            except queue.Empty:
                yield ": ping\n\n"
                continue
            if ev is done:
                break
            if ev.get("type") == "final":
                _record(ev["message"], t0)
            yield f"data: {json.dumps(ev)}\n\n"

    return StreamingResponse(_events(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


class FeedbackIn(BaseModel):
    query: str
    answer: str
    helpful: bool
    note: str | None = None


@app.post("/feedback")
def feedback(body: FeedbackIn) -> dict:
    from ..logging_utils import audit
    audit(body.query, {"feedback": body.helpful, "note": body.note, "answer": body.answer[:500]})
    return {"recorded": True}


# ---------------------------------------------------------------- customer chats (server-side)

class NewChat(BaseModel):
    host_name: str | None = None


class Say(BaseModel):
    text: str


def _msg(m: dict) -> dict:
    return {**m, "meta": db.L(m["meta"]) or {}}


@app.post("/api/chats")
def new_chat(body: NewChat):
    n = (db.scalar("SELECT COUNT(*) FROM chats") or 0) + 1
    cid, name = uuid.uuid4().hex[:12], (body.host_name or f"Guest {n}")[:40]
    now = db.now()
    db.run("INSERT INTO chats(id, host_name, created_at) VALUES(?,?,?)", cid, name, now)
    return {"id": cid, "host_name": name, "created_at": now}


@app.get("/api/chats")
def list_chats():
    out = []
    for c in db.rows("SELECT * FROM chats ORDER BY created_at DESC"):
        first = db.one("SELECT text FROM messages WHERE chat_id=? AND role='host' ORDER BY id LIMIT 1", c["id"])
        stats = db.one("SELECT COUNT(*) AS n, MAX(created_at) AS last_at FROM messages WHERE chat_id=?", c["id"])
        out.append({**c, "title": first["text"][:80] if first else None,
                    "last_at": stats["last_at"] or c["created_at"], "messages": stats["n"]})
    return out


@app.get("/api/chats/{cid}")
def get_chat(cid: str):
    c = db.one("SELECT * FROM chats WHERE id=?", cid)
    if not c:
        raise HTTPException(404, "chat not found")
    return c


@app.delete("/api/chats/{cid}")
def delete_chat(cid: str):
    removed = bool(db.one("SELECT id FROM chats WHERE id=?", cid))
    db.run("DELETE FROM messages WHERE chat_id=?", cid)
    db.run("DELETE FROM gap_subs WHERE chat_id=?", cid)
    db.run("DELETE FROM chats WHERE id=?", cid)
    return {"removed": removed}


@app.get("/api/chats/{cid}/messages")
def messages(cid: str, after: int = 0):
    return [_msg(m) for m in db.rows("SELECT * FROM messages WHERE chat_id=? AND id>? ORDER BY id", cid, after)]


@app.post("/api/chats/{cid}/messages")
def say(cid: str, body: Say):
    return query(QueryIn(query=body.text, chat_id=cid))


# ---------------------------------------------------------------- vendor side

class VendorAnswer(BaseModel):
    token: str
    choice: str | None = None  # yes | yes_extra | no
    amount: float | None = None
    text: str | None = None


@app.get("/api/vendors/{vid}/inbox")
def inbox(vid: int):
    out = []
    yesno = {k: a["yesno"] for k, a in kb.attrs().items()}
    for r in db.rows("SELECT id FROM gaps WHERE vendor_id=? ORDER BY id DESC LIMIT 30", vid):
        g = gaps.get(r["id"])
        out.append({
            "id": g["id"], "status": g["status"], "attribute": g["attribute"], "question": g["question"],
            "created_at": g["created_at"], "waiting": gaps.waiting(g["id"]), "fact_id": g["fact_id"],
            "reasons": g["reasons"], "yesno": bool(yesno[g["attribute"]]),
            "token": g["token"] if g["status"] in gaps.AWAITING else None,  # demo portal = logged-in vendor
            "thread": db.rows("SELECT direction, channel, body, created_at FROM vmsgs WHERE gap_id=? ORDER BY id",
                              g["id"]),
        })
    return out


@app.post("/api/gaps/{gid}/answer")
def answer(gid: int, body: VendorAnswer):
    if body.text:
        return _http(gaps.vendor_text, gid, body.token, body.text)
    return _http(gaps.vendor_buttons, gid, body.token, body.choice or "", body.amount)


@app.get("/v/{gid}/{tok}")
def email_link(gid: int, tok: str):
    """Email one-click link → vendor portal (no state change on GET)."""
    g = gaps.get(gid)
    if not g or not _hmac.compare_digest(g["token"] or "", tok):
        raise HTTPException(404, "link expired")
    return RedirectResponse(f"/?vendor={g['vendor_id']}&gap={gid}")


class InboundEmail(BaseModel):
    sender: str
    to: str
    text: str


@app.post("/api/webhooks/email")
def inbound_email(body: InboundEmail):
    """Provider inbound-parse → reply threaded by ask+<gap>.<token>@ address, sender must match vendor."""
    m = re.search(r"ask\+(\d+)\.([0-9a-f]+)@", body.to)
    if not m:
        raise HTTPException(400, "no reply token in recipient")
    g = gaps.get(int(m.group(1)))
    if not g or not g["vendor_id"]:
        raise HTTPException(404, "unknown question")
    allowed = {kb.vendor(g["vendor_id"])["email"].lower(), config.VENDOR_EMAIL_OVERRIDE.lower()} - {""}
    if not any(a in body.sender.lower() for a in allowed):
        raise HTTPException(403, "sender doesn't match vendor")
    text = re.split(r"\n(?:On .+ wrote:|>)", body.text, maxsplit=1)[0]  # drop quoted history
    return _http(gaps.vendor_text, g["id"], m.group(2), text, "email")


# ---- vendor self-service: "What the assistant says about you"

class DetailIn(BaseModel):
    token: str
    attribute: str
    answer: str
    note: str | None = None
    place: str | None = None
    radius_miles: float | None = None
    date: str | None = None
    question: str | None = None


class DetailEdit(BaseModel):
    token: str
    answer: str
    note: str | None = None


@app.get("/api/vendors/{vid}/details")
def vendor_details(vid: int):
    return _http(portal.details, vid)


@app.post("/api/vendors/{vid}/details")
def vendor_add_detail(vid: int, body: DetailIn):
    return _http(portal.add, vid, body.token, body.attribute, body.answer, body.note, body.place,
                 body.radius_miles, body.date, body.question)


@app.put("/api/vendors/{vid}/details/{fid}")
def vendor_edit_detail(vid: int, fid: int, body: DetailEdit):
    return _http(portal.edit, vid, body.token, fid, body.answer, body.note)


@app.delete("/api/vendors/{vid}/details/{fid}")
def vendor_retract_detail(vid: int, fid: int, token: str):
    return _http(portal.retract, vid, token, fid)


# ---------------------------------------------------------------- ops

class Review(BaseModel):
    action: str  # approve | yes | no | reject


class OpsAnswer(BaseModel):
    text: str


@app.post("/api/gaps/{gid}/review")
def review(gid: int, body: Review):
    return _http(gaps.review, gid, body.action)


@app.post("/api/gaps/{gid}/ops-answer")
def ops_answer(gid: int, body: OpsAnswer):
    return _http(gaps.ops_answer, gid, body.text)


# ---------------------------------------------------------------- dashboard state

@app.get("/api/state")
def state():
    attrs = kb.attrs()
    vendors = {v["id"]: v for v in kb.vendors()}
    facts = []
    for f in db.rows("SELECT * FROM facts ORDER BY id DESC LIMIT 200"):
        f = kb._decode(f)
        facts.append({"id": f["id"], "vendor": vendors[f["vendor_id"]]["name"], "vendor_id": f["vendor_id"],
                      "attribute": attrs[f["attribute"]]["label"], "scope": geo.describe_scope(f["scope"]),
                      "scope_type": f["scope"]["type"], "answer": f["value"]["answer"],
                      "note": f["value"].get("note", ""), "source": f["source"], "status": f["status"],
                      "stale": f["status"] == "active" and kb.is_stale(f), "at": f["valid_from"]})
    gap_rows = []
    for r in db.rows("SELECT id FROM gaps ORDER BY id DESC LIMIT 100"):
        g = gaps.get(r["id"])
        gap_rows.append({"id": g["id"], "answerer": g["answerer"], "vendor_id": g["vendor_id"],
                         "who": gaps.who(g), "attribute": attrs[g["attribute"]]["label"],
                         "question": g["question"], "status": g["status"], "waiting": gaps.waiting(g["id"]),
                         "created_at": g["created_at"], "reply": g["reply"], "extraction": g["extraction"],
                         "reasons": g["reasons"], "fact_id": g["fact_id"]})
    kinds = [(db.L(m["meta"]) or {}).get("kind") for m in db.rows("SELECT meta FROM messages WHERE role='bot'")]
    known = sum(k in ("fact", "faq", "discovery", "stale") for k in kinds)
    asked = sum(k == "pending" for k in kinds)
    learned_srcs = tuple(sorted(kb.LEARNED_SOURCES))
    marks = ",".join("?" * len(learned_srcs))

    def count(kind: str) -> int:
        return db.scalar("SELECT COUNT(*) FROM events WHERE kind=?", kind)

    return {
        "stats": {
            "answered_pct": round(100 * known / (known + asked)) if known + asked else None,
            "known": known, "asked": asked,
            "learned": db.scalar(f"SELECT COUNT(*) FROM facts WHERE status='active' AND source IN ({marks})",
                                 *learned_srcs)
                       + db.scalar("SELECT COUNT(*) FROM faq WHERE source='ops'"),
            "open": db.scalar(f"SELECT COUNT(*) FROM gaps WHERE status IN {gaps.OPEN_SQL}"),
            "saved": count("dedup") + count("reuse") + count("auto_resolve"),
        },
        "vendors": [{**v, "base_name": geo.CITIES[v["base"]][0],
                     "open": sum(1 for g in gap_rows if g["vendor_id"] == v["id"] and g["status"] in gaps.AWAITING)}
                    for v in vendors.values()],
        "facts": facts,
        "gaps": gap_rows,
        "faq_learned": db.rows("SELECT * FROM faq WHERE source='ops' ORDER BY id DESC"),
        "events": db.rows("SELECT * FROM events ORDER BY id DESC LIMIT 80"),
        "email_enabled": bool(config.SMTP_HOST),
        "backends": _backends(),
        "indexed_chunks": get_store().count(),
    }


# ---------------------------------------------------------------- demo controls

class Advance(BaseModel):
    hours: float = 24


@app.post("/api/demo/advance")
def advance(body: Advance):
    """Time travel: age open questions and facts, then run the SLA check (reminders / expiry)."""
    s = body.hours * 3600
    db.run("UPDATE gaps SET created_at=created_at-?, reminded_at=reminded_at-? "
           f"WHERE status IN {gaps.OPEN_SQL}", s, s)
    db.run("UPDATE facts SET valid_from=valid_from-?, expires_at=expires_at-?", s, s)
    gaps.sla_tick()
    db.event("system", f"⏩ Advanced the clock by {body.hours:g}h")
    return {"ok": True}


@app.post("/api/demo/reset")
def reset():
    seed.seed()
    get_cache().invalidate_all()
    index.rebuild()
    return {"ok": True}


# ---------------------------------------------------------------- optional login gate (rag-chatbot)
# Off unless APP_PASSWORD is set. Vendor links, vendor answers and the inbound-email webhook stay open:
# they carry their own HMAC tokens.

_COOKIE = "festimo_session"
_OPEN_PREFIXES = ("/login", "/logout", "/health", "/favicon", "/assets", "/v/", "/api/webhooks/")


def _auth_conf() -> tuple[str, str, str]:
    return os.getenv("APP_USERNAME", "admin"), os.getenv("APP_PASSWORD", ""), config.SECRET


def _auth_enabled() -> bool:
    return bool(_auth_conf()[1])


def _expected_token() -> str:
    user, pw, secret = _auth_conf()
    return _hmac.new(secret.encode(), f"{user}:{pw}".encode(), hashlib.sha256).hexdigest()


def _is_open(request: Request) -> bool:
    p = request.url.path
    return p.startswith(_OPEN_PREFIXES) or bool(re.fullmatch(r"/api/gaps/\d+/answer", p))


@app.middleware("http")
async def _auth_gate(request: Request, call_next):
    if _auth_enabled() and not _is_open(request) and \
            not _hmac.compare_digest(request.cookies.get(_COOKIE, ""), _expected_token()):
        if request.method == "GET" and not request.url.path.startswith(("/api", "/query")):
            return HTMLResponse(_LOGIN_HTML.replace("__ERR__", ""))
        return JSONResponse({"detail": "login required"}, status_code=401)
    return await call_next(request)


_LOGIN_HTML = """<!doctype html><html><head><meta charset=utf-8>
<meta name=viewport content="width=device-width,initial-scale=1"><title>Festimo Assistant — Sign in</title>
<style>body{font-family:system-ui,sans-serif;background:#f4ece0;color:#1c1915;display:flex;min-height:100vh;
align-items:center;justify-content:center;margin:0}.card{background:#fffdf9;padding:2rem;border-radius:16px;
width:320px;border:1px solid #e2d5c1}h1{font-size:1.2rem;margin:0 0 1rem}input{width:100%;padding:.6rem;
margin:.35rem 0;border:1px solid #e2d5c1;border-radius:8px;box-sizing:border-box}button{width:100%;padding:.6rem;
margin-top:.75rem;border:0;border-radius:8px;background:#1c1915;color:#f4ece0;font-weight:600;cursor:pointer}
.err{color:#c9461f;font-size:.85rem;min-height:1rem}</style></head><body><form class=card method=post action=/login>
<h1>Festimo Assistant</h1><div class=err>__ERR__</div><input name=username placeholder=Username autocomplete=username>
<input name=password type=password placeholder=Password autocomplete=current-password><button>Sign in</button>
</form></body></html>"""


@app.post("/login")
async def login(request: Request) -> Response:
    form = parse_qs((await request.body()).decode())
    username, password = (form.get("username") or [""])[0], (form.get("password") or [""])[0]
    user, pw, _ = _auth_conf()
    if _hmac.compare_digest(username, user) and pw and _hmac.compare_digest(password, pw):
        resp = RedirectResponse("/", status_code=303)
        resp.set_cookie(_COOKIE, _expected_token(), httponly=True, samesite="lax")
        return resp
    return HTMLResponse(_LOGIN_HTML.replace("__ERR__", "Invalid username or password"), status_code=401)


@app.get("/logout")
def logout() -> Response:
    resp = RedirectResponse("/", status_code=303)
    resp.delete_cookie(_COOKIE)
    return resp


# ---------------------------------------------------------------- static frontend (mounted last)

if _FRONTEND_DIST.is_dir():
    app.mount("/assets", StaticFiles(directory=_FRONTEND_DIST / "assets"), name="assets")

    @app.get("/{path:path}")
    def _spa(path: str) -> FileResponse:
        target = _FRONTEND_DIST / path
        if path and target.is_file():
            return FileResponse(target)
        return FileResponse(_FRONTEND_DIST / "index.html")
else:
    @app.get("/")
    def _no_frontend() -> HTMLResponse:
        return HTMLResponse("<h1>Festimo Assistant API</h1><p>The UI isn't built yet: run "
                            "<code>cd frontend && npm install && npm run build</code>, or use <code>./demo.sh</code>. "
                            "API docs: <a href='/docs'>/docs</a>.</p>")
