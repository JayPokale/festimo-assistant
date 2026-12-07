"""HTTP API + static demo UI."""
import re
import threading
import time
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import bot, config, db, gaps, geo, kb, seed


def _sla_loop():
    while True:
        time.sleep(30)
        try:
            gaps.sla_tick()
        except Exception as e:  # noqa: BLE001 (keep the loop alive)
            db.event("error", f"SLA tick failed: {e}")


@asynccontextmanager
async def lifespan(_app):
    db.init(config.DB_PATH)
    if not db.scalar("SELECT COUNT(*) FROM vendors"):
        seed.seed()
    threading.Thread(target=_sla_loop, daemon=True).start()
    yield


app = FastAPI(title="Festimo Assistant", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=config.ROOT / "static"), name="static")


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


@app.get("/")
def index():
    return FileResponse(config.ROOT / "static" / "index.html")


# ---------------------------------------------------------------- host chat

class NewChat(BaseModel):
    host_name: str | None = None


class Say(BaseModel):
    text: str


def _msg(m: dict) -> dict:
    return {**m, "meta": db.L(m["meta"]) or {}}


@app.post("/api/chats")
def new_chat(body: NewChat):
    n = db.scalar("SELECT COUNT(*) FROM chats") + 1
    cid, name = uuid.uuid4().hex[:12], (body.host_name or f"Guest {n}")[:40]
    db.run("INSERT INTO chats(id, host_name, created_at) VALUES(?,?,?)", cid, name, db.now())
    return {"id": cid, "host_name": name}


@app.get("/api/chats/{cid}")
def get_chat(cid: str):
    c = db.one("SELECT * FROM chats WHERE id=?", cid)
    if not c:
        raise HTTPException(404, "chat not found")
    return c


@app.get("/api/chats/{cid}/messages")
def messages(cid: str, after: int = 0):
    return [_msg(m) for m in db.rows("SELECT * FROM messages WHERE chat_id=? AND id>? ORDER BY id", cid, after)]


@app.post("/api/chats/{cid}/messages")
def say(cid: str, body: Say):
    if not db.one("SELECT id FROM chats WHERE id=?", cid):
        raise HTTPException(404, "chat not found")
    if not body.text.strip():
        raise HTTPException(400, "empty message")
    host, reply = bot.handle(cid, body.text)
    return {"host": host, "bot": reply}


# ---------------------------------------------------------------- vendor side

class Answer(BaseModel):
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
            "thread": db.rows("SELECT direction, channel, body, created_at FROM vmsgs WHERE gap_id=? ORDER BY id", g["id"]),
        })
    return out


@app.post("/api/gaps/{gid}/answer")
def answer(gid: int, body: Answer):
    if body.text:
        return _http(gaps.vendor_text, gid, body.token, body.text)
    return _http(gaps.vendor_buttons, gid, body.token, body.choice or "", body.amount)


@app.get("/v/{gid}/{tok}")
def email_link(gid: int, tok: str):
    """Email one-click link → vendor portal (no state change on GET)."""
    g = gaps.get(gid)
    if not g or g["token"] != tok:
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
    kinds = [db.L(m["meta"]).get("kind") for m in db.rows("SELECT meta FROM messages WHERE role='bot'")]
    known = sum(k in ("fact", "faq", "discovery", "stale") for k in kinds)
    asked = sum(k == "pending" for k in kinds)
    count = lambda kind: db.scalar("SELECT COUNT(*) FROM events WHERE kind=?", kind)  # noqa: E731
    return {
        "stats": {
            "answered_pct": round(100 * known / (known + asked)) if known + asked else None,
            "known": known, "asked": asked,
            "learned": db.scalar("SELECT COUNT(*) FROM facts WHERE source IN ('vendor_button','vendor_text','ops_review')")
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
    return {"ok": True}
