"""Demo data. Vendors are FICTIONAL. FAQ is paraphrased from festimo.ai (Dec 2026)."""
from ..store import db
from . import kb

ATTRIBUTES = [
    # key, label, scope, yes/no?, ttl_days, question template
    ("delivers_to", "Delivery / travel area", "location", 1, 90,
     "Do you deliver or travel to {place}? If yes, is there any extra charge?"),
    ("available_on", "Availability", "date", 1, 7, "Are you available on {date}?"),
    ("min_order", "Minimum order", "none", 0, 60, "What is your minimum order or minimum spend?"),
    ("lead_time", "Booking notice", "none", 0, 60, "How much advance notice do you need for a booking?"),
    ("setup_fee", "Setup fee", "none", 0, 60, "Do you charge a setup or installation fee? If so, how much?"),
    ("max_guests", "Guest capacity", "none", 0, 120, "What's the largest event (number of guests) you can handle?"),
    ("custom", "Other question", "question", 1, 180, "{place}"),
]

VENDORS = [
    # name, category, base city, blurb, typical reply hours
    ("Sugar & Spark Bakery", "cakes", "san-jose", "Custom celebration cakes and cupcakes", 3),
    ("Bloom Room Events", "decor", "oakland", "Balloon installs, florals and backdrops", 5),
    ("Golden Hour Studio", "photography", "san-francisco", "Event photo and video", 8),
    ("Fiesta Table Catering", "catering", "palo-alto", "Family-style catering for 20 to 300 guests", 4),
    ("Bounce Bay Rentals", "rentals", "fremont", "Bounce houses, tables, chairs and tents", 2),
    ("DJ Nova Sound", "entertainment", "san-francisco", "DJ, MC and party lighting", 6),
]

# (vendor index, attribute, scope, value, age in days). "vendor_profile" = filled in by the vendor at onboarding.
FACTS = [
    (0, "delivers_to", {"type": "radius", "center": "san-jose", "miles": 10},
     {"answer": "yes", "note": "Free delivery within 10 miles of San Jose."}, 12),
    (0, "lead_time", {"type": "none"},
     {"answer": "info", "note": "Needs at least 5 days' notice for custom cakes, 2 days for cupcakes."}, 12),
    (0, "custom", {"type": "question", "text": "Do you make gluten-free cakes?"},
     {"answer": "conditional", "note": "Yes, a gluten-free sponge is available for $15 extra."}, 30),
    (1, "delivers_to", {"type": "radius", "center": "oakland", "miles": 25},
     {"answer": "conditional", "note": "Travels within 25 miles of Oakland; $50 travel fee beyond 15 miles."}, 20),
    (1, "setup_fee", {"type": "none"},
     {"answer": "info", "note": "$150 setup and teardown fee for balloon installs."}, 20),
    (2, "delivers_to", {"type": "county", "keys": ["san-francisco", "san-mateo", "marin"]},
     {"answer": "yes", "note": "No travel fee within San Francisco, San Mateo and Marin."}, 9),
    (2, "available_on", {"type": "date", "date": "2026-12-31"},
     {"answer": "no", "note": "Already booked on New Year's Eve."}, 2),
    (3, "delivers_to", {"type": "county", "keys": ["santa-clara", "san-mateo"]},
     {"answer": "conditional", "note": "Delivers across Santa Clara and San Mateo counties; $75 delivery fee on orders under $1,000."}, 15),
    (3, "min_order", {"type": "none"}, {"answer": "info", "note": "Minimum order is $500 (about 20 guests)."}, 15),
    (3, "max_guests", {"type": "none"}, {"answer": "info", "note": "Can cater events of up to 300 guests."}, 15),
    (4, "delivers_to", {"type": "radius", "center": "fremont", "miles": 20},
     {"answer": "conditional", "note": "Delivers within 20 miles of Fremont for a flat $40 fee."}, 25),
    (4, "setup_fee", {"type": "none"}, {"answer": "info", "note": "Setup is included in the rental price."}, 70),  # stale on purpose
    (5, "delivers_to", {"type": "all"},
     {"answer": "conditional", "note": "Plays anywhere in the Bay Area; $100 travel fee outside San Francisco."}, 6),
]

FAQ = [
    ("What is Festimo?",
     "Festimo is a celebration-planning platform. You describe a celebration idea, such as a birthday, baby shower, "
     "family reunion, engagement or anniversary, and it becomes a visual blueprint: the mood, the details, and the "
     "kind of help each part may need."),
    ("Is Festimo live? How do I get access?",
     "Festimo is still in development. You can join the early-access waitlist on festimo.ai. Personal plans and "
     "connected planning tools are being built now."),
    ("Which cities does Festimo serve?",
     "Festimo is starting with the San Francisco Bay Area. Interest from other cities is welcome: add your city when "
     "you join the waitlist."),
    ("How can my business join as a vendor?",
     "Celebration businesses (decor, food and catering, cakes, entertainment, photo and video, rentals, venues) can "
     "register pilot interest on festimo.ai/partners. The pilot starts with Bay Area businesses."),
    ("Is there a fee for vendors?",
     "Registering interest doesn't create an account or commit you to any fee. Pilot scope and commercial terms are "
     "shared before you take part."),
    ("Are the budgets in sample blueprints real quotes?",
     "No. Budgets in sample blueprints are approximate (USD) and are not vendor quotes. Final prices come from the "
     "vendor's own quote."),
    ("How long is my waitlist data kept?",
     "Waitlist details are kept for up to 24 months. See the privacy page on festimo.ai for details."),
    ("How does this assistant know vendor details?",
     "It answers from facts vendors have confirmed. When it doesn't know something, it asks the vendor by email or "
     "chat, then remembers the answer for everyone who asks next."),
]


def seed() -> None:
    db.drop_all()
    for a in ATTRIBUTES:
        db.run("INSERT INTO attributes(key, label, scope, yesno, ttl_days, template) VALUES(?,?,?,?,?,?)", *a)
    ids = []
    for name, cat, base, blurb, reply_h in VENDORS:
        email = "".join(c for c in name.lower() if c.isalnum()) + "@example.com"
        ids.append(db.run("INSERT INTO vendors(name, category, base, email, blurb, reply_h) VALUES(?,?,?,?,?,?)",
                          name, cat, base, email, blurb, reply_h))
    for vi, attr, scope, value, age in FACTS:
        kb.publish(ids[vi], attr, scope, {"conditions": [], **value}, "vendor_profile", age_days=age)
    for q, a in FAQ:
        db.run("INSERT INTO faq(q, a, source, created_at) VALUES(?,?,'site',?)", q, a, db.now())
    db.event("system", "Demo seeded: 6 fictional Bay Area vendors, 13 vendor facts, 8 FAQ entries")
