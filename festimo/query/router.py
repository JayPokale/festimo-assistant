"""Route classifier (rag-chatbot pattern: one enum, cheap deterministic rules first).

rag-chatbot routed GST questions to provision | rate | multi_hop | procedural | computation. Festimo
routes to the knowledge source that can answer: the FAQ + festimo.ai index, a vendor's facts, or a
vendor search. Unsafe / private / off-topic messages get fixed replies and never reach a vendor.
"""
from __future__ import annotations

from enum import Enum

from .understanding import Understanding


class Route(str, Enum):
    chitchat = "chitchat"        # greeting / thanks / meta -> fixed reply, no LLM
    refuse = "refuse"            # crisis / injection / unsafe / private / off-topic -> fixed reply
    clarify = "clarify"          # bare topic -> one question with quick-reply chips
    faq = "faq"                  # about Festimo -> FAQ + festimo.ai passages (hybrid RAG) -> else ask the team
    vendor_fact = "vendor_fact"  # one vendor -> facts (exact key, rule coverage, learned answers) -> else ask vendor
    discovery = "discovery"      # find vendors -> SQL over confirmed facts


def route(u: Understanding) -> Route:
    if u.intent in ("unsafe", "private", "other"):
        return Route.refuse
    if u.intent == "chitchat":
        return Route.chitchat
    if u.intent == "platform":
        return Route.faq
    if u.intent == "vendor_discovery":
        return Route.discovery
    return Route.vendor_fact
