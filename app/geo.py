"""Offline Bay Area gazetteer: normalize places/ZIPs, distances, and fact-scope coverage.

Production would use a geocoder (ARCHITECTURE.md §2); a fixed table keeps the demo offline
and deterministic.
"""
import difflib
import math
import re
from datetime import date

COUNTIES = {
    "san-francisco": "San Francisco County", "alameda": "Alameda County",
    "santa-clara": "Santa Clara County", "san-mateo": "San Mateo County",
    "contra-costa": "Contra Costa County", "marin": "Marin County", "napa": "Napa County",
    "sonoma": "Sonoma County", "solano": "Solano County", "santa-cruz": "Santa Cruz County",
}

# slug: (name, county, lat, lng)
CITIES = {
    "san-francisco": ("San Francisco", "san-francisco", 37.7749, -122.4194),
    "oakland": ("Oakland", "alameda", 37.8044, -122.2712),
    "berkeley": ("Berkeley", "alameda", 37.8715, -122.2730),
    "alameda": ("Alameda", "alameda", 37.7652, -122.2416),
    "fremont": ("Fremont", "alameda", 37.5485, -121.9886),
    "hayward": ("Hayward", "alameda", 37.6688, -122.0808),
    "san-leandro": ("San Leandro", "alameda", 37.7249, -122.1561),
    "union-city": ("Union City", "alameda", 37.5934, -122.0438),
    "newark": ("Newark", "alameda", 37.5297, -122.0402),
    "pleasanton": ("Pleasanton", "alameda", 37.6624, -121.8747),
    "dublin": ("Dublin", "alameda", 37.7022, -121.9358),
    "livermore": ("Livermore", "alameda", 37.6819, -121.7680),
    "san-jose": ("San Jose", "santa-clara", 37.3382, -121.8863),
    "santa-clara": ("Santa Clara", "santa-clara", 37.3541, -121.9552),
    "sunnyvale": ("Sunnyvale", "santa-clara", 37.3688, -122.0363),
    "mountain-view": ("Mountain View", "santa-clara", 37.3861, -122.0839),
    "palo-alto": ("Palo Alto", "santa-clara", 37.4419, -122.1430),
    "los-altos": ("Los Altos", "santa-clara", 37.3852, -122.1141),
    "cupertino": ("Cupertino", "santa-clara", 37.3230, -122.0322),
    "milpitas": ("Milpitas", "santa-clara", 37.4323, -121.8996),
    "campbell": ("Campbell", "santa-clara", 37.2872, -121.9500),
    "los-gatos": ("Los Gatos", "santa-clara", 37.2358, -121.9624),
    "saratoga": ("Saratoga", "santa-clara", 37.2638, -122.0230),
    "morgan-hill": ("Morgan Hill", "santa-clara", 37.1305, -121.6544),
    "gilroy": ("Gilroy", "santa-clara", 37.0058, -121.5683),
    "redwood-city": ("Redwood City", "san-mateo", 37.4852, -122.2364),
    "menlo-park": ("Menlo Park", "san-mateo", 37.4530, -122.1817),
    "san-mateo": ("San Mateo", "san-mateo", 37.5630, -122.3255),
    "san-carlos": ("San Carlos", "san-mateo", 37.5072, -122.2605),
    "burlingame": ("Burlingame", "san-mateo", 37.5841, -122.3661),
    "daly-city": ("Daly City", "san-mateo", 37.6879, -122.4702),
    "south-san-francisco": ("South San Francisco", "san-mateo", 37.6547, -122.4077),
    "half-moon-bay": ("Half Moon Bay", "san-mateo", 37.4636, -122.4286),
    "walnut-creek": ("Walnut Creek", "contra-costa", 37.9101, -122.0652),
    "concord": ("Concord", "contra-costa", 37.9780, -122.0311),
    "richmond": ("Richmond", "contra-costa", 37.9358, -122.3477),
    "san-ramon": ("San Ramon", "contra-costa", 37.7799, -121.9780),
    "danville": ("Danville", "contra-costa", 37.8216, -121.9999),
    "lafayette": ("Lafayette", "contra-costa", 37.8858, -122.1180),
    "antioch": ("Antioch", "contra-costa", 38.0049, -121.8058),
    "san-rafael": ("San Rafael", "marin", 37.9735, -122.5311),
    "novato": ("Novato", "marin", 38.1074, -122.5697),
    "mill-valley": ("Mill Valley", "marin", 37.9060, -122.5450),
    "sausalito": ("Sausalito", "marin", 37.8591, -122.4853),
    "napa": ("Napa", "napa", 38.2975, -122.2869),
    "santa-rosa": ("Santa Rosa", "sonoma", 38.4404, -122.7141),
    "petaluma": ("Petaluma", "sonoma", 38.2324, -122.6367),
    "vallejo": ("Vallejo", "solano", 38.1041, -122.2566),
    "santa-cruz": ("Santa Cruz", "santa-cruz", 36.9741, -122.0308),
}

ALIASES = {"sf": "san-francisco", "san-fran": "san-francisco", "the-city": "san-francisco",
           "sj": "san-jose", "stanford": "palo-alto", "mv": "mountain-view"}

ZIPS = {
    "94301": "palo-alto", "94303": "palo-alto", "94304": "palo-alto", "94306": "palo-alto",
    "94040": "mountain-view", "94041": "mountain-view", "94043": "mountain-view",
    "94085": "sunnyvale", "94086": "sunnyvale", "94087": "sunnyvale", "94089": "sunnyvale",
    "94022": "los-altos", "94024": "los-altos", "95014": "cupertino", "95035": "milpitas",
    "95050": "santa-clara", "95051": "santa-clara", "95054": "santa-clara", "94025": "menlo-park",
    "94061": "redwood-city", "94062": "redwood-city", "94063": "redwood-city", "94065": "redwood-city",
    "94401": "san-mateo", "94402": "san-mateo", "94403": "san-mateo",
    "94536": "fremont", "94538": "fremont", "94539": "fremont", "94555": "fremont",
    "94541": "hayward", "94542": "hayward", "94544": "hayward", "94545": "hayward",
    "94595": "walnut-creek", "94596": "walnut-creek", "94597": "walnut-creek", "94598": "walnut-creek",
    "95008": "campbell", "95030": "los-gatos", "95032": "los-gatos", "95070": "saratoga",
}
ZIP_PREFIX = {"941": "san-francisco", "946": "oakland", "947": "berkeley", "951": "san-jose"}


def slugify(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower().replace("&", "and")).strip("-")


def city(slug: str, via: str | None = None) -> dict:
    name, county, lat, lng = CITIES[slug]
    return {"type": "city", "key": slug, "name": name, "county": county, "lat": lat, "lng": lng, "via": via}


def county_key(text: str) -> str | None:
    s = slugify(re.sub(r"\bcounty\b", "", text, flags=re.I))
    return s if s in COUNTIES else None


def resolve_place(text: str | None) -> dict | None:
    """Free text ("Palo Alto, CA", "94301", "near Stanford", "Marin County") -> place dict."""
    if not text or not text.strip():
        return None
    raw = text.strip()
    if m := re.search(r"\b(9[45]\d{3})\b", raw):
        z = m.group(1)
        if slug := ZIPS.get(z) or ZIP_PREFIX.get(z[:3]):
            return city(slug, via=f"ZIP {z}")
    if "county" in raw.lower() and (ck := county_key(raw)):
        return {"type": "county", "key": ck, "name": COUNTIES[ck]}
    cleaned = re.sub(r"\b(bay area|city of|near|around|in|the|ca|california|usa|area)\b", " ", raw.lower())
    s = slugify(cleaned)
    s = ALIASES.get(s, s)
    if s in CITIES:
        return city(s)
    if close := difflib.get_close_matches(s, list(CITIES), n=1, cutoff=0.85):
        return city(close[0], via=f"fuzzy “{raw}”")
    return {"type": "place", "key": s or slugify(raw), "name": raw.title()}


def distance_mi(a: dict, b: dict) -> float:
    lat1, lng1, lat2, lng2 = map(math.radians, (a["lat"], a["lng"], b["lat"], b["lng"]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lng2 - lng1) / 2) ** 2
    return 3958.8 * 2 * math.asin(math.sqrt(h))


def target_scope(place: dict) -> dict:
    if place["type"] == "city":
        return {"type": "city", "key": place["key"]}
    if place["type"] == "county":
        return {"type": "county", "keys": [place["key"]]}
    return {"type": "place", "key": place["key"], "name": place["name"]}


def covers(scope: dict, place: dict) -> bool:
    """Does a fact with this location scope answer a question about this place?"""
    t = scope["type"]
    if t == "all":
        return place["type"] in ("city", "county")  # "anywhere in the Bay Area"
    if place["type"] == "city":
        if t == "city":
            return scope["key"] == place["key"]
        if t == "county":
            return place["county"] in scope["keys"]
        if t == "radius":
            return scope["center"] in CITIES and distance_mi(city(scope["center"]), place) <= scope["miles"]
    if place["type"] == "county":
        return t == "county" and place["key"] in scope["keys"]
    if place["type"] == "place":
        return t == "place" and scope["key"] == place["key"]
    return False


def scope_key(scope: dict) -> str:
    t = scope["type"]
    if t in ("city", "place"):
        return f"{t}:{scope['key']}"
    if t == "county":
        return "county:" + "+".join(sorted(scope["keys"]))
    if t == "radius":
        return f"radius:{scope['center']}:{scope['miles']:g}"
    if t == "date":
        return f"date:{scope['date']}"
    if t == "question":
        return "q:" + slugify(scope["text"])[:80]
    return t  # all / none


def describe_scope(scope: dict) -> str:
    t = scope["type"]
    if t == "city":
        return CITIES[scope["key"]][0]
    if t == "place":
        return scope.get("name") or scope["key"]
    if t == "county":
        names = [COUNTIES[k] for k in scope["keys"]]
        return "anywhere in " + (names[0] if len(names) == 1 else ", ".join(names[:-1]) + " & " + names[-1])
    if t == "radius":
        return f"within {scope['miles']:g} miles of {CITIES[scope['center']][0]}"
    if t == "all":
        return "anywhere in the Bay Area"
    if t == "date":
        return fmt_date(scope["date"])
    if t == "question":
        return f"“{scope['text']}”"
    return "all bookings"


def fmt_date(iso: str) -> str:
    try:
        d = date.fromisoformat(iso)
    except (TypeError, ValueError):
        return str(iso)
    return f"{d:%a, %b} {d.day}, {d.year}"
