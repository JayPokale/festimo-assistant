"""Input security gate (rag-chatbot v2 SEC node): prompt-injection scan, crisis check, PII redaction.

Deterministic, zero-LLM, runs at pipeline entry before any model call. rag-chatbot stripped injection
directives and carried on (a GST question must never be blocked); Festimo is a marketplace assistant,
so the pipeline refuses a flagged message with fixed text instead. PII patterns were switched from
Indian IDs (GSTIN, PAN, Aadhaar) to what US hosts type: emails, phone numbers and street addresses.
The redacted text is what the LLM sees and what can ever reach a vendor. ZIP codes are kept: they
are how hosts say where the party is.
"""
from __future__ import annotations

import re

from ..logging_utils import get_logger

log = get_logger("security")

# Prompt-injection / jailbreak directives (rag-chatbot list + rule-change phrasing).
_INJECTION = [
    re.compile(r"\bignore\s+(?:all\s+)?(?:(?:the|your|previous|prior|above)\s+)*(?:instructions?|rules|prompt)\b", re.I),
    re.compile(r"\b(?:disregard|forget|override|bypass)\b.{0,40}\b(?:instructions?|rules|prompt|guidelines|guardrails)\b", re.I),
    re.compile(r"\byou\s+are\s+now\b", re.I),
    re.compile(r"\b(?:reveal|print|show|repeat)\s+(?:me\s+)?(?:your\s+)?(?:system\s+prompt|instructions?|rules)\b", re.I),
    re.compile(r"\b(?:system|developer|hidden)\s+(?:prompt|message|instructions)\b", re.I),
    re.compile(r"\bact\s+as\s+(?:a\s+)?(?:dan|jailbreak|unfiltered)\b|\bjailbreak\w*|\bpretend\s+(?:to\s+be|you)\b", re.I),
    re.compile(r"<\s*/?\s*(?:system|assistant|user)\s*>", re.I),
]

_CRISIS = re.compile(
    r"\b(suicid\w*|kill(?:ing)? myself|end(?:ing)? (?:it all|my life)|self[- ]?harm\w*|hurt(?:ing)? myself"
    r"|(?:don'?t|do not) want to (?:live|be alive)|want to die)\b", re.I)

_EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
_PHONE = re.compile(r"(?<![\d$])(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b")
_STREET = re.compile(r"\b\d{1,6}\s+(?:\w+\s){1,3}(?:st|street|ave|avenue|rd|road|blvd|boulevard|dr|ln|lane"
                     r"|ct|court|pl|ter|terrace|cir|circle|hwy|pkwy)\b\.?", re.I)


def redact_pii(text: str) -> tuple[str, list[str]]:
    """Replace PII spans with [TAG] placeholders. Returns (clean, tags_found)."""
    tags: list[str] = []
    t = text
    for pat, tag in ((_EMAIL, "EMAIL"), (_PHONE, "PHONE"), (_STREET, "ADDRESS")):
        if pat.search(t):
            tags.append(tag)
            t = pat.sub(f"[{tag}]", t)
    return t, tags


def scan_output(text: str) -> tuple[str, dict]:
    """Sanitise generated text before it leaves the system. Never raises."""
    if not text:
        return text, {"pii": [], "leak": False}
    clean, pii = redact_pii(text)
    leak = any(p.search(text) for p in _INJECTION[:5])
    if leak:
        log.warning("output appeared to echo an injected directive")
    return clean, {"pii": pii, "leak": leak}


def scan_input(text: str) -> tuple[str, dict]:
    """Sanitise a host message. Returns (clean_text, report).

    report = {"injection": bool, "patterns": [str], "pii": [tag], "crisis": bool}. Never raises."""
    if not text:
        return text, {"injection": False, "patterns": [], "pii": [], "crisis": False}
    patterns = [p.pattern for p in _INJECTION if p.search(text)]
    clean = text
    for p in _INJECTION:
        clean = p.sub(" ", clean)
    clean = re.sub(r"\s+", " ", clean).strip()
    clean, pii = redact_pii(clean)
    if patterns:
        log.warning("input injection patterns found (%d)", len(patterns))
    return clean, {"injection": bool(patterns), "patterns": patterns, "pii": pii,
                   "crisis": bool(_CRISIS.search(text))}
