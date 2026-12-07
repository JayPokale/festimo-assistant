"""Knowledge base: vendors, structured vendor facts (bitemporal), FAQ, answer rendering, vendor edits.

Every write goes through publish / retract, which also keep the Qdrant index in sync (index.py)."""
import difflib
import re

from ..store import db
from . import geo

LEARNED_SOURCES = {"vendor_button", "vendor_text", "ops_review", "vendor_portal"}
_SPECIFICITY = {"city": 0, "place": 0, "date": 0, "none": 0, "question": 0, "radius": 1, "county": 2, "all": 3}


def attrs() -> dict[str, dict]:
    return {a["key"]: a for a in db.rows("SELECT * FROM attributes")}


def vendors() -> list[dict]:
    return db.rows("SELECT * FROM vendors ORDER BY id")


def vendor(vid: int) -> dict | None:
    return db.one("SELECT * FROM vendors WHERE id=?", vid)


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9 ]", "", s.lower().replace("&", "and")).strip()


def find_vendor(name: str | None) -> dict | None:
    if not name:
        return None
    q = _norm(name)
    vs = vendors()
    for v in vs:
        n = _norm(v["name"])
        if q == n or (len(q) >= 4 and (q in n or n in q)):
            return v
    by_name = {_norm(v["name"]): v for v in vs}
    close = difflib.get_close_matches(q, list(by_name), n=1, cutoff=0.6)
    return by_name[close[0]] if close else None


def _decode(f: dict) -> dict:
    f["scope"], f["value"] = db.L(f["scope"]), db.L(f["value"])
    return f


def fact(fid: int) -> dict:
    return _decode(db.one("SELECT * FROM facts WHERE id=?", fid))


def active_facts(vendor_id: int, attribute: str) -> list[dict]:
    return [_decode(f) for f in db.rows(
        "SELECT * FROM facts WHERE vendor_id=? AND attribute=? AND status='active'", vendor_id, attribute)]


def lookup(vendor_id: int, attribute: str, target: dict) -> dict | None:
    """Best active fact answering (vendor, attribute, target). Exact key, then rule coverage."""
    kind = attrs()[attribute]["scope"]
    cands = active_facts(vendor_id, attribute)
    if kind == "location":
        hits = [f for f in cands if geo.covers(f["scope"], target)]
    elif kind == "date":
        hits = [f for f in cands if f["scope"].get("date") == target["date"]]
    else:
        hits = cands
    hits.sort(key=lambda f: (_SPECIFICITY[f["scope"]["type"]], -f["valid_from"]))
    return hits[0] if hits else None


def is_stale(f: dict) -> bool:
    return f["expires_at"] < db.now()


def publish(vendor_id: int, attribute: str, scope: dict, value: dict, source: str,
            gap_id: int | None = None, age_days: float = 0) -> int:
    ts = db.now() - age_days * 86400
    key = geo.scope_key(scope)
    ttl = attrs()[attribute]["ttl_days"]
    with db.lock:
        old = [r["id"] for r in db.rows("SELECT id FROM facts WHERE vendor_id=? AND attribute=? "
                                        "AND scope_key=? AND status='active'", vendor_id, attribute, key)]
        db.run("UPDATE facts SET status='superseded', valid_to=? WHERE vendor_id=? AND attribute=? "
               "AND scope_key=? AND status='active'", ts, vendor_id, attribute, key)
        fid = db.run(
            "INSERT INTO facts(vendor_id, attribute, scope, scope_key, value, source, gap_id, status, "
            "valid_from, expires_at, prev_id) VALUES(?,?,?,?,?,?,?,'active',?,?,?)",
            vendor_id, attribute, db.J(scope), key, db.J(value), source, gap_id, ts, ts + ttl * 86400,
            old[-1] if old else None)
    from . import index

    index.on_fact_change(fid, removed=old)
    return fid


def versions(fid: int) -> int:
    """How many versions this detail has had (same vendor, topic and scope)."""
    f = db.one("SELECT vendor_id, attribute, scope_key FROM facts WHERE id=?", fid)
    return db.scalar("SELECT COUNT(*) FROM facts WHERE vendor_id=? AND attribute=? AND scope_key=?",
                     f["vendor_id"], f["attribute"], f["scope_key"]) if f else 0


def retract(fid: int, vendor_id: int) -> None:
    """Vendor withdraws a detail: closed in SQL (history kept), removed from the index."""
    f = db.one("SELECT * FROM facts WHERE id=? AND vendor_id=? AND status='active'", fid, vendor_id)
    if not f:
        raise KeyError(fid)
    db.run("UPDATE facts SET status='retracted', valid_to=? WHERE id=?", db.now(), fid)
    from . import index

    index.on_fact_change(removed=[fid])


def render(v: dict, attribute: str, f: dict, target: dict | None = None) -> str:
    """Deterministic answer text from a fact row; numbers come from the row, never regenerated."""
    val, scope = f["value"], f["scope"]
    name, note = f"**{v['name']}**", val.get("note") or ""
    no = val["answer"] == "no"
    if attribute == "delivers_to":
        if (target or {}).get("name"):
            where = f"to {target['name']}"
        else:                                   # no host place (vendor portal preview, index chunk)
            d = geo.describe_scope(scope)
            where = d if d.startswith(("anywhere", "within")) else f"to {d}"
        head = f"No, {name} doesn't deliver {where}." if no else f"Yes, {name} delivers {where}."
        if scope["type"] in ("radius", "county", "all") and not note:
            head += f" Their area: {geo.describe_scope(scope)}."
    elif attribute == "available_on":
        d = geo.fmt_date(scope["date"])
        head = f"No, {name} isn't available on {d}." if no else f"Yes, {name} is available on {d}."
    elif attribute == "custom":
        verdict = "" if note.lower().startswith(("yes", "no")) else \
            {"yes": "Yes. ", "conditional": "Yes, with a condition. ", "no": "No. "}.get(val["answer"], "")
        head = f"{verdict}{name} on {geo.describe_scope(scope)}:"
    else:
        head = f"{name}, {attrs()[attribute]['label'].lower()}:"
    return head + (f"\n{note}" if note else "")


def alternatives(v: dict, place: dict) -> list[tuple[dict, dict]]:
    """Other vendors in the same category with a confirmed yes for this place."""
    out = []
    for o in vendors():
        if o["id"] != v["id"] and o["category"] == v["category"]:
            f = lookup(o["id"], "delivers_to", place)
            if f and f["value"]["answer"] != "no":
                out.append((o, f))
    return out


def faq() -> list[dict]:
    return db.rows("SELECT * FROM faq ORDER BY id")
