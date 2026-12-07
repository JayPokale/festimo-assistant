from festimo.knowledge import extract, gaps, geo, kb


def test_resolve_place_variants():
    assert geo.resolve_place("Palo Alto, CA")["key"] == "palo-alto"
    z = geo.resolve_place("party at 94301")
    assert z["key"] == "palo-alto" and "ZIP" in z["via"]
    assert geo.resolve_place("near Stanford")["key"] == "palo-alto"
    assert geo.resolve_place("Marin County") == {"type": "county", "key": "marin", "name": "Marin County"}
    assert geo.resolve_place("Seattle")["type"] == "place"
    assert geo.resolve_place("") is None


def test_distance_and_coverage():
    sj, pa, sv = (geo.city(k) for k in ("san-jose", "palo-alto", "sunnyvale"))
    assert 15 < geo.distance_mi(sj, pa) < 17
    radius = {"type": "radius", "center": "san-jose", "miles": 10}
    assert geo.covers(radius, sv) and not geo.covers(radius, pa)
    assert geo.covers({"type": "county", "keys": ["santa-clara"]}, pa)
    assert geo.covers({"type": "all"}, pa)
    assert not geo.covers({"type": "all"}, geo.resolve_place("Seattle"))


def _gap(place="Palo Alto"):
    p = geo.resolve_place(place)
    v = kb.find_vendor("Sugar & Spark")
    g, _ = gaps.open_gap("c1", "vendor", v, "delivers_to", p, geo.target_scope(p),
                         f"Do you deliver to {place}?")
    return g


def test_gate_accepts_grounded_region_answer():
    reply = "Yes we deliver anywhere in Santa Clara County, it's $25 extra outside San Jose."
    ex = extract.Extraction(answer="conditional", conditions=[{"type": "surcharge", "amount": 25}],
                            scope={"type": "county", "counties": ["Santa Clara County"]},
                            note="Delivers anywhere in Santa Clara County; $25 extra outside San Jose.",
                            quote="Yes we deliver anywhere in Santa Clara County")
    scope, reasons = extract.gate(reply, ex, _gap())
    assert reasons == [] and scope == {"type": "county", "keys": ["santa-clara"]}


def test_gate_rejects_invented_number_and_missing_quote():
    reply = "yes we can do that, small extra fee"
    ex = extract.Extraction(answer="conditional", conditions=[{"type": "surcharge", "amount": 30}],
                            note="Delivers for $30 extra.", quote="yes, for thirty dollars")
    _, reasons = extract.gate(reply, ex, _gap())
    assert any("30" in r for r in reasons)
    assert any("verbatim" in r for r in reasons)


def test_wider_scope_that_excludes_asked_place_falls_back_to_asked():
    reply = "No sorry, we only deliver in Alameda County."
    ex = extract.Extraction(answer="no", scope={"type": "county", "counties": ["Alameda County"]},
                            note="Only delivers in Alameda County.", quote="we only deliver in Alameda County")
    scope, reasons = extract.gate(reply, ex, _gap())
    assert reasons == [] and scope == {"type": "city", "key": "palo-alto"}
