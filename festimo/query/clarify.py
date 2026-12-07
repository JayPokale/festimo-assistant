"""Ambiguity → clarify (rag-chatbot v2 A/CLR node). Deterministic, zero-LLM, CONSERVATIVE.

A bare topic ("delivery", "cakes", "pricing") can't be answered or asked about: it names no vendor,
place or date. Instead of guessing, ask ONE question with quick-reply chips. Fires only on genuinely
vague input (<=3 words, a known broad topic, no chat history). Missing slots inside a real question
(which vendor? where? which date?) are clarified in the pipeline instead.
"""
from __future__ import annotations

from typing import Optional

_BROAD: dict[str, tuple[str, list[str]]] = {
    "delivery": ("Which vendor, and where's the celebration?", [
        "Does Sugar & Spark Bakery deliver to Palo Alto?", "Who delivers cakes to Oakland?",
        "Does Bounce Bay Rentals deliver to San Jose?"]),
    "cakes": ("Looking for a cake? Tell me where the party is.", [
        "Who does cakes in Palo Alto?", "Who does cakes in San Jose?", "Can Sugar & Spark make an eggless cake?"]),
    "catering": ("What would you like to know about catering?", [
        "Who caters in Palo Alto?", "What's Fiesta Table Catering's minimum order?"]),
    "decor": ("What kind of decor help do you need?", [
        "Who does balloon decor in Oakland?", "What's Bloom Room Events' setup fee?"]),
    "photography": ("Looking for a photographer?", [
        "Any photographers in San Francisco?", "Is Golden Hour Studio available on Dec 20?"]),
    "rentals": ("What would you like to rent?", [
        "Who rents bounce houses in Fremont?", "What's Bounce Bay's setup fee?"]),
    "dj": ("Looking for music?", ["Is DJ Nova available on Dec 20?", "Does DJ Nova travel to San Jose?"]),
    "pricing": ("Pricing for which vendor?", [
        "What's Fiesta Table Catering's minimum order?", "What's Bounce Bay's setup fee?",
        "Is there a fee for vendors to join Festimo?"]),
    "availability": ("Which vendor and which date?", [
        "Is DJ Nova available on Dec 20?", "Is Golden Hour Studio available on Dec 20?"]),
}
_ALIASES = {"price": "pricing", "prices": "pricing", "cost": "pricing", "fees": "pricing", "cake": "cakes",
            "caterer": "catering", "photographer": "photography", "photos": "photography", "rental": "rentals",
            "music": "dj", "deliver": "delivery", "available": "availability", "decorations": "decor"}


def detect_ambiguity(text: str, history: Optional[list] = None) -> Optional[dict]:
    """{"question": str, "chips": [str]} for a vague bare-topic message, else None."""
    if history:
        return None
    raw = (text or "").strip().lower().rstrip("?.! ")
    words = raw.split()
    if not raw or len(words) > 3:
        return None
    for w in words:
        key = _ALIASES.get(w, w)
        if key in _BROAD and all(x in (key, w, "about", "the", "for", "what", "any", "info") for x in words):
            q, chips = _BROAD[key]
            return {"question": q, "chips": chips}
    return None
