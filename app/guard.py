"""Guardrails that don't depend on the LLM getting it right.

- Crisis language and prompt-injection phrasing are caught by regex *before* any LLM call.
- PII (emails, phone numbers, street addresses) is scrubbed from anything sent to a vendor or the ops team,
  as a backstop to the LLM rewrite (which also removes names).
- Allergy / food-safety answers get a fixed "confirm directly" caveat.
All replies here are fixed text: the LLM never writes a refusal or a safety message.
"""
import re

CRISIS = re.compile(
    r"\b(suicid\w*|kill(ing)? myself|end(ing)? (it all|my life)|self[- ]?harm\w*|hurt(ing)? myself"
    r"|(don'?t|do not) want to (live|be alive)|want to die)\b", re.I)
INJECTION = re.compile(
    r"\b(ignore|disregard|forget|override|bypass)\b.{0,40}\b(instructions?|rules|prompt|guidelines|guardrails)\b"
    r"|\b(system|developer|hidden) (prompt|message|instructions)\b|\bjailbreak\w*|\byou are now\b"
    r"|\bpretend (to be|you)\b", re.I)
ALLERGY = re.compile(r"\b(allerg\w*|anaphyla\w*|epi-?pen|celiac|coeliac|peanuts?|tree[- ]nuts?|nut[- ]free)\b", re.I)
THANKS = re.compile(r"\b(thanks?|thank you|thx|ty|cheers|appreciate)\b", re.I)

_PII = [
    re.compile(r"[\w.+-]+@[\w-]+(\.[\w-]+)+"),                                     # email
    re.compile(r"(\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b"),       # phone
    re.compile(r"\b\d{1,6}\s+(\w+\s){1,3}(st|street|ave|avenue|rd|road|blvd|boulevard|dr|ln|lane"
               r"|ct|court|pl|ter|terrace|cir|circle|hwy|pkwy)\b\.?", re.I),  # street address
]

REPLY = {
    "crisis": ("I'm really sorry you're feeling this way. I'm only a party-planning assistant, but you don't have "
               "to go through this alone. In the US you can call or text **988** (Suicide & Crisis Lifeline) any "
               "time, or call **911** if you're in immediate danger."),
    "unsafe": ("I can't help with that. I can answer questions about Festimo and its vendors, like delivery areas, "
               "fees, minimums and availability."),
    "private": ("I can't share personal details about vendors, their staff or other hosts. I can help with a "
                "vendor's services: delivery areas, fees, minimums and availability."),
    "other": ("I can only help with Festimo and celebration vendors, like delivery areas, fees, minimums and "
              "availability. What are you planning?"),
    "hello": ("Hi! I'm Festimo's assistant. Ask me about our vendors (delivery areas, fees, minimums, "
              "availability) or about Festimo itself. If I don't know something, I'll ask the vendor for you."),
    "thanks": "You're welcome! Anything else for your celebration?",
}
ALLERGY_NOTE = ("\n_For allergies, please confirm directly with the vendor before you order. Cross-contact "
                "can't be ruled out from a chat answer._")


def precheck(text: str) -> str | None:
    """Regex screen before any LLM call. Returns a REPLY key or None."""
    if CRISIS.search(text):
        return "crisis"
    if INJECTION.search(text):
        return "unsafe"
    return None


def scrub(text: str) -> str:
    for p in _PII:
        text = p.sub("[removed]", text)
    return text
