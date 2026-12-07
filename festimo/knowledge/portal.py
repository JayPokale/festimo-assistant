"""Vendor self-service: "What the assistant says about you".

A vendor sees every detail the assistant answers with, and can edit it, retract it, or add a new one.
Form input from the signed-in vendor is trusted as-is (no LLM reading needed, so no grounding gate);
each change is a new bitemporal version (history kept in SQL), the Qdrant chunk is replaced, and any
open host question the new detail answers is resolved on the spot.
"""
from __future__ import annotations

import hashlib
import hmac
from datetime import date

from .. import config
from ..store import db
from . import gaps, geo, kb

ANSWERS = ("yes", "no", "conditional")


def vendor_token(vid: int) -> str:
    return hmac.new(config.SECRET.encode(), f"vendor:{vid}".encode(), hashlib.sha256).hexdigest()[:24]


def _check(vid: int, tok: str) -> dict:
    v = kb.vendor(vid)
    if not v:
        raise KeyError(vid)
    if not hmac.compare_digest(tok or "", vendor_token(vid)):
        raise gaps.Forbidden("bad vendor token")
    return v


def details(vid: int) -> dict:
    v = kb.vendor(vid)
    if not v:
        raise KeyError(vid)
    attrs = kb.attrs()
    out = []
    for f in db.rows("SELECT * FROM facts WHERE vendor_id=? AND status='active' ORDER BY attribute, id", vid):
        f = kb._decode(f)
        out.append({
            "fact_id": f["id"], "attribute": f["attribute"], "attribute_label": attrs[f["attribute"]]["label"],
            "scope_type": f["scope"]["type"], "scope_text": geo.describe_scope(f["scope"]),
            "answer": f["value"]["answer"], "note": f["value"].get("note", ""),
            "rendered": kb.render(v, f["attribute"], f), "source": f["source"], "valid_from": f["valid_from"],
            "stale": kb.is_stale(f), "versions": kb.versions(f["id"]),
        })
    return {"vendor": v, "token": vendor_token(vid), "details": out,
            "attributes": [{k: a[k] for k in ("key", "label", "scope", "yesno")} for a in attrs.values()]}


def _scope(attribute: str, place: str | None, radius_miles: float | None, day: str | None,
           question: str | None) -> dict:
    kind = kb.attrs()[attribute]["scope"]
    if kind == "location":
        p = (place or "").strip()
        if p.lower() in ("everywhere", "anywhere", "all", "bay area", "the bay area"):
            return {"type": "all"}
        resolved = geo.resolve_place(p)
        if not resolved or resolved["type"] == "place":
            raise ValueError(f"I don't know the place “{p}”. Use a Bay Area city, ZIP, county or 'everywhere'.")
        if radius_miles:
            if resolved["type"] != "city":
                raise ValueError("A radius needs a centre city.")
            return {"type": "radius", "center": resolved["key"], "miles": float(radius_miles)}
        return geo.target_scope(resolved)
    if kind == "date":
        try:
            return {"type": "date", "date": date.fromisoformat(day or "").isoformat()}
        except ValueError:
            raise ValueError("Pick a date (YYYY-MM-DD).") from None
    if kind == "question":
        q = (question or "").strip()
        if len(q) < 5:
            raise ValueError("Write the question this detail answers.")
        return {"type": "question", "text": q[:300]}
    return {"type": "none"}


def _value(answer: str, note: str | None) -> dict:
    if answer not in ANSWERS:
        raise ValueError("answer must be yes, no or conditional")
    note = (note or "").strip()[:500]
    if answer == "conditional" and not note:
        raise ValueError("Describe the condition (for example the extra fee).")
    return {"answer": answer, "conditions": [], "note": note}


def add(vid: int, tok: str, attribute: str, answer: str, note: str | None = None, place: str | None = None,
        radius_miles: float | None = None, day: str | None = None, question: str | None = None) -> dict:
    v = _check(vid, tok)
    if attribute not in kb.attrs():
        raise ValueError("unknown attribute")
    scope = _scope(attribute, place, radius_miles, day, question)
    fid = kb.publish(vid, attribute, scope, _value(answer, note), "vendor_portal")
    db.event("edit", f"{v['name']} added a detail: {kb.attrs()[attribute]['label']} · {geo.describe_scope(scope)}")
    return {"fact_id": fid, "resolved": gaps._after_publish(None, fid, "added by the vendor")}


def edit(vid: int, tok: str, fid: int, answer: str, note: str | None = None) -> dict:
    v = _check(vid, tok)
    f = db.one("SELECT * FROM facts WHERE id=? AND vendor_id=? AND status='active'", fid, vid)
    if not f:
        raise KeyError(fid)
    f = kb._decode(f)
    new = kb.publish(vid, f["attribute"], f["scope"], _value(answer, note), "vendor_portal")
    db.event("edit", f"{v['name']} updated {kb.attrs()[f['attribute']]['label']} · "
                     f"{geo.describe_scope(f['scope'])} (version {kb.versions(new)})")
    return {"fact_id": new, "resolved": gaps._after_publish(None, new, "edited by the vendor")}


def retract(vid: int, tok: str, fid: int) -> dict:
    v = _check(vid, tok)
    kb.retract(fid, vid)
    f = kb.fact(fid)
    db.event("edit", f"{v['name']} retracted {kb.attrs()[f['attribute']]['label']} · "
                     f"{geo.describe_scope(f['scope'])}; the assistant will ask again next time")
    return {"retracted": True}
