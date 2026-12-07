"""Knowledge-gap loop: ask the right human, take the answer, publish it, notify waiting hosts."""
import hashlib
import hmac
import smtplib
import threading
from email.message import EmailMessage

from .. import config
from ..llm.structured import LLMError
from ..store import db
from . import extract, geo, kb

OPEN = ("sent", "reminded", "clarifying", "in_review")
AWAITING = ("sent", "reminded", "clarifying")
OPEN_SQL = "('sent','reminded','clarifying','in_review')"
AWAITING_SQL = "('sent','reminded','clarifying')"


class LimitError(Exception):
    pass


class Forbidden(Exception):
    pass


class Conflict(Exception):
    pass


def token(gap_id: int, vendor_id: int | None) -> str:
    msg = f"{gap_id}:{vendor_id or 0}".encode()
    return hmac.new(config.SECRET.encode(), msg, hashlib.sha256).hexdigest()[:24]


def get(gid: int) -> dict | None:
    g = db.one("SELECT * FROM gaps WHERE id=?", gid)
    if g:
        for k in ("target", "scope", "extraction", "reasons"):
            g[k] = db.L(g[k])
    return g


def waiting(gid: int) -> int:
    return db.scalar("SELECT COUNT(*) FROM gap_subs WHERE gap_id=?", gid)


def who(g: dict) -> str:
    return kb.vendor(g["vendor_id"])["name"] if g["vendor_id"] else "the Festimo team"


def compose(attribute: str, target: dict, question: str) -> str:
    if attribute == "custom":
        return f"A host asked: “{question}”"
    tpl = kb.attrs()[attribute]["template"]
    return tpl.format(place=target.get("name", ""), date=target.get("name", ""))


def _vmsg(gid: int, direction: str, channel: str, body: str) -> None:
    db.run("INSERT INTO vmsgs(gap_id, direction, channel, body, created_at) VALUES(?,?,?,?,?)",
           gid, direction, channel, body, db.now())


# ---------------------------------------------------------------- opening a gap

def open_gap(chat_id: str, answerer: str, vendor: dict | None, attribute: str, target: dict,
             scope: dict, question: str) -> tuple[dict, bool]:
    """Returns (gap, created). Same open question → host joins it, vendor isn't pinged again."""
    key, vid, now = geo.scope_key(scope), (vendor or {}).get("id"), db.now()
    with db.lock:
        g = db.one(f"SELECT id FROM gaps WHERE answerer=? AND COALESCE(vendor_id,0)=? AND attribute=? "
                   f"AND scope_key=? AND status IN {OPEN_SQL}", answerer, vid or 0, attribute, key)
        if g:
            joined = db.scalar("SELECT COUNT(*) FROM gap_subs WHERE gap_id=? AND chat_id=?", g["id"], chat_id)
            if not joined:
                db.run("INSERT INTO gap_subs(gap_id, chat_id, created_at) VALUES(?,?,?)", g["id"], chat_id, now)
                db.event("dedup", f"Host joined open question #{g['id']}, no extra message to "
                                  f"{vendor['name'] if vendor else 'the team'}")
            return get(g["id"]), False
        day = now - 86400
        if db.scalar("SELECT COUNT(*) FROM gaps WHERE origin_chat=? AND created_at>?", chat_id, day) \
                >= config.HOST_DAILY_ASK_LIMIT:
            raise LimitError("host")
        if vid and db.scalar("SELECT COUNT(*) FROM gaps WHERE vendor_id=? AND created_at>?", vid, day) \
                >= config.VENDOR_DAILY_ASK_LIMIT:
            raise LimitError("vendor")
        gid = db.run(
            "INSERT INTO gaps(answerer, vendor_id, attribute, target, scope, scope_key, question, status, "
            "created_at, origin_chat) VALUES(?,?,?,?,?,?,?,'sent',?,?)",
            answerer, vid, attribute, db.J(target), db.J(scope), key, question, now, chat_id)
        tok = token(gid, vid)
        db.run("UPDATE gaps SET token=? WHERE id=?", tok, gid)
        db.run("INSERT INTO gap_subs(gap_id, chat_id, created_at) VALUES(?,?,?)", gid, chat_id, now)
        body = compose(attribute, target, question) if vendor else question
        _vmsg(gid, "out", "portal", body)
    db.event("ask", f"Asked {vendor['name'] if vendor else 'Festimo team'} (#{gid}): {body}")
    if vendor:
        _email(vendor, gid, tok, body)
    return get(gid), True


def _email(vendor: dict, gid: int, tok: str, body: str) -> None:
    if not config.SMTP_HOST:
        return
    m = EmailMessage()
    m["Subject"] = "Quick question from a Festimo host"
    m["From"] = config.SMTP_FROM or config.SMTP_USER
    m["To"] = config.VENDOR_EMAIL_OVERRIDE or vendor["email"]
    if config.REPLY_DOMAIN:
        m["Reply-To"] = f"ask+{gid}.{tok}@{config.REPLY_DOMAIN}"
    # Link opens the answer page; answers are POSTed there (mail scanners prefetch GET links).
    m.set_content(f"Hi {vendor['name']},\n\n{body}\n\nAnswer in one click: {config.PUBLIC_URL}/v/{gid}/{tok}\n"
                  f"Or just reply to this email.\n\n- Festimo Assistant")

    def send():
        try:
            with smtplib.SMTP(config.SMTP_HOST, config.SMTP_PORT, timeout=20) as s:
                s.starttls()
                if config.SMTP_USER:
                    s.login(config.SMTP_USER, config.SMTP_PASS)
                s.send_message(m)
            db.event("email", f"Emailed {vendor['name']} question #{gid}")
        except Exception as e:  # noqa: BLE001 (demo: surface, don't crash)
            db.event("error", f"Email to {vendor['name']} failed: {e}")

    threading.Thread(target=send, daemon=True).start()


# ---------------------------------------------------------------- answers

def _check(gid: int, tok: str) -> dict:
    g = get(gid)
    if not g:
        raise KeyError(gid)
    if not hmac.compare_digest(tok or "", g["token"] or ""):
        raise Forbidden("bad token")
    if g["status"] not in AWAITING:
        raise Conflict(f"question #{gid} is already {g['status']}")
    return g


def button_value(g: dict, choice: str, amount: float | None) -> dict:
    if choice not in ("yes", "yes_extra", "no"):
        raise ValueError("choice must be yes | yes_extra | no")
    if choice == "yes_extra" and not (amount and amount > 0):
        raise ValueError("amount required for yes_extra")
    place, a = g["target"].get("name", ""), g["attribute"]
    extra = f"${amount:g}" if amount else ""
    notes = {
        "delivers_to": {"yes": "No extra charge.", "yes_extra": f"{extra} extra charge for {place}.", "no": ""},
        "available_on": {"yes": "", "yes_extra": f"{extra} surcharge on that date.", "no": ""},
    }.get(a, {"yes": "Yes.", "yes_extra": f"Yes, for an extra {extra}.", "no": "No."})
    conds = [{"type": "surcharge", "amount": amount, "unit": "USD", "text": f"{extra} extra charge"}] \
        if choice == "yes_extra" else []
    return {"answer": {"yes": "yes", "yes_extra": "conditional", "no": "no"}[choice],
            "conditions": conds, "note": notes[choice]}


def vendor_buttons(gid: int, tok: str, choice: str, amount: float | None = None) -> dict:
    g = _check(gid, tok)
    if not kb.attrs()[g["attribute"]]["yesno"]:
        raise ValueError("this question needs a written answer")
    value = button_value(g, choice, amount)
    label = {"yes": "Yes", "yes_extra": f"Yes, +${amount:g}" if amount else "", "no": "No"}[choice]
    _vmsg(gid, "in", "button", f"[{label}]")
    db.event("reply", f"{who(g)} tapped “{label}” on #{gid}")
    fid = kb.publish(g["vendor_id"], g["attribute"], g["scope"], value, "vendor_button", gid)
    db.run("UPDATE gaps SET reply=? WHERE id=?", f"[{label}]", gid)
    _after_publish(g, fid, "one-click answer")
    return {"status": "published", "fact_id": fid}


def vendor_text(gid: int, tok: str, text: str, channel: str = "portal") -> dict:
    g = _check(gid, tok)
    text = text.strip()[:2000]
    if not text:
        raise ValueError("empty reply")
    v = kb.vendor(g["vendor_id"])
    _vmsg(gid, "in", channel, text)
    db.event("reply", f"{v['name']} replied to #{gid} via {channel}: “{text[:90]}”")
    try:
        ex = extract.extract(g, v, text)
    except LLMError:
        return _to_review(g, text, None, ["AI couldn't read the reply (LLM unavailable)"])
    if ex.answer == "unclear" and not g["clarified"]:
        follow = (f"Thanks! Just to make sure I pass on the right answer: "
                  f"{compose(g['attribute'], g['target'], g['question'])} A quick yes / no (plus any extra charge) is perfect.")
        _vmsg(gid, "out", channel, follow)
        db.run("UPDATE gaps SET status='clarifying', clarified=1, reply=?, extraction=? WHERE id=?",
               text, db.J(ex.model_dump()), gid)
        db.event("clarify", f"Reply to #{gid} was unclear, so asked {v['name']} one follow-up")
        return {"status": "clarifying", "extraction": ex.model_dump()}
    scope, reasons = extract.gate(text, ex, g)
    if reasons:
        return _to_review(g, text, ex, reasons)
    value = {"answer": ex.answer, "conditions": [c.model_dump() for c in ex.conditions],
             "note": ex.note, "quote": ex.quote}
    fid = kb.publish(g["vendor_id"], g["attribute"], scope, value, "vendor_text", gid)
    db.run("UPDATE gaps SET reply=?, extraction=? WHERE id=?", text, db.J(ex.model_dump()), gid)
    _after_publish(g, fid, "AI-read free-text reply")
    return {"status": "published", "fact_id": fid, "extraction": ex.model_dump()}


def _to_review(g: dict, text: str, ex, reasons: list[str]) -> dict:
    db.run("UPDATE gaps SET status='in_review', reply=?, extraction=?, reasons=? WHERE id=?",
           text, db.J(ex.model_dump() if ex else None), db.J(reasons), g["id"])
    db.event("review", f"#{g['id']} sent to ops review: {'; '.join(reasons)}")
    return {"status": "in_review", "reasons": reasons, "extraction": ex.model_dump() if ex else None}


def review(gid: int, action: str) -> dict:
    g = get(gid)
    if not g or g["status"] != "in_review":
        raise Conflict("not in review")
    if action == "reject":
        db.run("UPDATE gaps SET status='discarded', answered_at=? WHERE id=?", db.now(), gid)
        db.event("review", f"Ops rejected the reading of #{gid}")
        _notify(g, f"{who(g)} replied, but I couldn't confirm a clear answer. "
                   f"Best to ask them directly when you request a quote.", "update")
        return {"status": "discarded"}
    if action == "approve":
        ex = extract.Extraction.model_validate(g["extraction"] or {"answer": "unclear"})
        if ex.answer == "unclear":
            raise ValueError("nothing to approve, mark yes/no instead")
        scope, _ = extract.resolve_scope(ex, g)
        value = {"answer": ex.answer, "conditions": [c.model_dump() for c in ex.conditions],
                 "note": ex.note, "quote": ex.quote}
    else:
        scope, value = g["scope"], button_value(g, action, None)
    fid = kb.publish(g["vendor_id"], g["attribute"], scope, value, "ops_review", gid)
    _after_publish(g, fid, "approved by ops")
    return {"status": "published", "fact_id": fid}


def ops_answer(gid: int, text: str) -> dict:
    g = get(gid)
    text = text.strip()
    if not g or g["answerer"] != "ops" or g["status"] not in AWAITING:
        raise Conflict("not an open team question")
    if not text:
        raise ValueError("empty answer")
    faq_id = db.run("INSERT INTO faq(q, a, source, created_at) VALUES(?,?,'ops',?)", g["question"], text, db.now())
    from . import index
    from ..cache import get_cache

    index.on_faq_change(faq_id)
    get_cache().invalidate_all()          # cached FAQ answers may now be incomplete
    db.run("UPDATE gaps SET status='answered', answered_at=?, reply=? WHERE id=?", db.now(), text, gid)
    db.event("publish", f"Learned FAQ from Festimo team: “{g['question']}”")
    _notify(g, f"**From the Festimo team:** {text}", "update")
    return {"status": "answered"}


# ---------------------------------------------------------------- after publish

def _covers(f: dict, og: dict) -> bool:
    """Does published fact f answer the open question og (same vendor + attribute)?"""
    kind = kb.attrs()[f["attribute"]]["scope"]
    if kind == "location":
        return geo.covers(f["scope"], og["target"])
    if kind == "date":
        return f["scope"].get("date") == og["scope"].get("date")
    if kind == "question":
        return f["scope_key"] == og["scope_key"]
    return True


def _after_publish(g: dict | None, fid: int, how: str) -> int:
    """Log, answer the gap that asked (if any), and answer every other open question the new fact
    covers: one county rule or one vendor edit can close several waiting questions. Returns how
    many other questions were resolved."""
    f = kb.fact(fid)
    v = kb.vendor(f["vendor_id"])
    label = kb.attrs()[f["attribute"]]["label"]
    db.event("publish", f"Learned fact #{fid}: {v['name']} · {label} · {geo.describe_scope(f['scope'])}: "
                        f"{f['value'].get('note', '')} ({how})")
    if g:
        _resolve(g, f)
    n = 0
    for o in db.rows(f"SELECT id FROM gaps WHERE vendor_id=? AND attribute=? AND id!=? "
                     f"AND status IN {AWAITING_SQL}", f["vendor_id"], f["attribute"], g["id"] if g else 0):
        og = get(o["id"])
        if _covers(f, og):
            _resolve(og, f)
            _vmsg(og["id"], "out", "portal", "No need to answer this one. Your earlier reply already covers it.")
            db.event("auto_resolve", f"#{og['id']} ({og['target'].get('name', '')}) answered by "
                                     f"{'the same rule' if g else 'an update ' + v['name'] + ' made'}, "
                                     f"no need to ask {v['name']}")
            n += 1
    return n


def _resolve(g: dict, f: dict) -> None:
    db.run("UPDATE gaps SET status='answered', answered_at=?, fact_id=? WHERE id=?", db.now(), f["id"], g["id"])
    v = kb.vendor(g["vendor_id"])
    _notify(g, kb.render(v, g["attribute"], f, g["target"]), "update",
            provenance={"source": f["source"], "at": f["valid_from"], "fact_id": f["id"]})


def _notify(g: dict, text: str, kind: str, **meta) -> None:
    subs = db.rows("SELECT chat_id FROM gap_subs WHERE gap_id=? AND notified_at IS NULL", g["id"])
    for s in subs:
        db.run("INSERT INTO messages(chat_id, role, text, meta, created_at) VALUES(?,?,?,?,?)",
               s["chat_id"], "bot", text, db.J({"kind": kind, "gap_id": g["id"], **meta}), db.now())
    db.run("UPDATE gap_subs SET notified_at=? WHERE gap_id=?", db.now(), g["id"])
    if subs:
        db.event("notify", f"Sent #{g['id']} answer to {len(subs)} waiting host{'s' * (len(subs) > 1)}")


# ---------------------------------------------------------------- SLA

def sla_tick() -> None:
    now = db.now()
    for r in db.rows("SELECT id FROM gaps WHERE status IN ('sent','clarifying') AND reminded_at IS NULL "
                     "AND created_at < ?", now - config.REMIND_AFTER_S):
        g = get(r["id"])
        _vmsg(g["id"], "out", "portal", f"Friendly reminder: {waiting(g['id'])} host(s) are waiting on this one.")
        db.run("UPDATE gaps SET status='reminded', reminded_at=? WHERE id=?", now, g["id"])
        db.event("remind", f"Reminded {who(g)} about #{g['id']}")
    for r in db.rows(f"SELECT id FROM gaps WHERE status IN {AWAITING_SQL} AND created_at < ?",
                     now - config.EXPIRE_AFTER_S):
        g = get(r["id"])
        db.run("UPDATE gaps SET status='expired' WHERE id=?", g["id"])
        text = f"{who(g)} hasn't replied about “{g['question']}”, so I can't confirm it."
        if g["attribute"] == "delivers_to" and g["vendor_id"] and g["target"]["type"] != "place":
            alts = kb.alternatives(kb.vendor(g["vendor_id"]), g["target"])
            if alts:
                text += " These are confirmed for " + g["target"]["name"] + ":\n" + "\n".join(
                    f"- **{o['name']}**: {f['value'].get('note', '')}" for o, f in alts)
        _notify(g, text, "update")
        db.event("expire", f"#{g['id']} expired with no reply from {who(g)}; hosts told")
