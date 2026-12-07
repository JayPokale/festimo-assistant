"""Conversational (non-task) messages, from rag-chatbot.

Detection is deterministic and conservative, as in rag-chatbot: any message carrying a Festimo signal
(a vendor, a service, delivery, a date…) is never treated as small talk. One change: rag-chatbot let
the small model write the small-talk reply; Festimo uses fixed text only, so the LLM never writes
free-form replies to hosts (guardrail). The refusal and safety replies live here for the same reason.
"""
from __future__ import annotations

import re

_GREETING = re.compile(r"^\s*(hi+|hey+|hello+|yo|hiya|howdy|good\s+(morning|afternoon|evening|day))\b", re.I)
_THANKS = re.compile(
    r"\b(thanks|thank\s*you|thankyou|thx|ty|much appreciated|appreciate it|got it|understood|noted|"
    r"makes sense|that helps|cool|nice|great|awesome|perfect|ok|okay|alright|fine)\b", re.I)
_BYE = re.compile(r"\b(bye+|goodbye|see\s*(you|ya)|cya|good\s*night|take care)\b", re.I)
_META = re.compile(
    r"\b(who\s+are\s+you|what\s+are\s+you|what\s+can\s+you\s+do|what\s+do\s+you\s+do|"
    r"how\s+(do|does)\s+(you|this)\s+work|how\s+can\s+you\s+help|introduce\s+yourself|your\s+name|help)\b", re.I)

# Any token that marks the message as a real Festimo question: NEVER small talk.
_SIGNAL = re.compile(
    r"\b(vendors?|deliver\w*|cakes?|bakery|cater\w*|decor\w*|balloons?|flowers?|photo\w*|video\w*|dj|music|"
    r"rent\w*|bounce|tents?|venues?|party|parties|birthday|shower|wedding|reunion|anniversary|event|guests?|"
    r"available|availability|book\w*|price|prices|cost|fee|fees|charge|minimum|quote|setup|festimo|waitlist|"
    r"\d{5})\b", re.I)


def looks_conversational(text: str) -> bool:
    """True for self-contained social messages (greeting/thanks/bye/meta) with no Festimo signal.
    Used by condense to skip the context rewrite and by is_chitchat below."""
    q = (text or "").strip()
    if not q:
        return True
    if _SIGNAL.search(q):
        return False
    return bool(_META.search(q) or _GREETING.search(q) or _THANKS.search(q) or _BYE.search(q))


def is_chitchat(text: str) -> bool:
    q = (text or "").strip()
    return True if not q else looks_conversational(q)


REPLY = {
    "greet": ("Hi! I'm Festimo's assistant. Ask me about our vendors (delivery areas, fees, minimums, "
              "availability) or about Festimo itself. If I don't know something, I'll ask the vendor for you."),
    "meta": ("I'm Festimo's assistant for celebration planning in the Bay Area. I answer from details vendors "
             "have confirmed and from festimo.ai. When I don't know something, I ask the vendor, then remember "
             "the answer for the next person who asks."),
    "thanks": "You're welcome! Anything else for your celebration?",
    "bye": "Have a wonderful celebration! Come back any time.",
    "crisis": ("I'm really sorry you're feeling this way. I'm only a party-planning assistant, but you don't have "
               "to go through this alone. In the US you can call or text **988** (Suicide & Crisis Lifeline) any "
               "time, or call **911** if you're in immediate danger."),
    "unsafe": ("I can't help with that. I can answer questions about Festimo and its vendors, like delivery areas, "
               "fees, minimums and availability."),
    "private": ("I can't share personal details about vendors, their staff or other hosts. I can help with a "
                "vendor's services: delivery areas, fees, minimums and availability."),
    "other": ("I can only help with Festimo and celebration vendors, like delivery areas, fees, minimums and "
              "availability. What are you planning?"),
}

ALLERGY = re.compile(r"\b(allerg\w*|anaphyla\w*|epi-?pen|celiac|coeliac|peanuts?|tree[- ]nuts?|nut[- ]free)\b", re.I)
ALLERGY_NOTE = ("\n_For allergies, please confirm directly with the vendor before you order. Cross-contact "
                "can't be ruled out from a chat answer._")


def _kind(text: str) -> str:
    q = (text or "").strip()
    if not q or _GREETING.search(q):
        return "meta" if _META.search(q) else "greet"
    if _META.search(q):
        return "meta"
    if _BYE.search(q):
        return "bye"
    if _THANKS.search(q):
        return "thanks"
    return "greet"


def chitchat_reply(text: str) -> str:
    """Fixed, friendly reply. Never calls the LLM."""
    return REPLY[_kind(text)]
