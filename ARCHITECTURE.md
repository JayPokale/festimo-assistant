# Festimo Assistant: Architecture

A chatbot for hosts (customers) and vendors on [festimo.ai](https://festimo.ai). Its main feature is a
**self-learning knowledge loop**. When the bot doesn't know a vendor-specific fact (*"Does X deliver to
Palo Alto?"*), it asks the vendor by email or chat. It then stores the answer as a structured fact
(*yes / no / yes + $25 surcharge*) and answers the next similar question instantly, without asking again.

Built on the [rag-chatbot](https://github.com/JayPokale/rag-chatbot) (GST RAG) codebase: the `festimo/` package *is*
rag-chatbot's package with the GST-only parts removed and the Festimo knowledge loop added. §10 maps every module.
**Working demo:** see [README.md](README.md). It implements this design, with the demo simplifications listed there.

---

## 0. Context and constraints

**Business (from festimo.ai, Dec 2026).** Festimo is a celebration-planning marketplace and is still pre-launch.
- **Hosts** plan events such as birthdays, baby showers, reunions, engagements and anniversaries.
- **Vendors** cover decor, catering, cakes, entertainment, photo/video, rentals and venues.
- **Planned flows:** storefront → inquiry → quote → booking → payment, with add-ons. None are live yet.
- **Location:** Bay Area first.
- **Today:** a waitlist form and a vendor pilot-interest form (name, email, service, city, portfolio).

**LLM: self-hosted vLLM `qwen-122b`** (root `Qwen3-122B`, 262k context). Probed 2026-12-07:

| Capability | Status | Design consequence |
| --- | --- | --- |
| `/v1/chat/completions` | ✅ | Primary LLM |
| Reasoning | **On by default.** Content starts with `Thinking Process:` | Pass `chat_template_kwargs: {enable_thinking: false}` on every latency-sensitive call |
| Tool calling (`tools`, `tool_choice`) | ❌ 400: server lacks `--enable-auto-tool-choice` / `--tool-call-parser` | **Deterministic orchestration.** The LLM classifies, extracts and writes. Code decides actions. No agent loop. |
| Structured output (`json_schema`, `json_object`) | ❌ 500 | Prompt-JSON + few-shot → Pydantic validate → 1 repair retry |
| `/v1/embeddings` | ❌ 404 | Local `BAAI/bge-m3` + `bge-reranker-v2-m3` (same as rag-chatbot) |

> Optional ask to the server admin: restart vLLM with `--enable-auto-tool-choice --tool-call-parser <qwen-compatible>`
> and fix the guided-decoding backend. That gives stricter JSON. The design does **not** depend on it.

---

## 1. Core idea: three kinds of knowledge

| Kind | Example question | Store | Lookup | LLM in the answer path? |
| --- | --- | --- | --- | --- |
| **Static docs** | "Is there a fee to join as a vendor?" | Qdrant `docs` | Hybrid RAG (reused) | yes |
| **Vendor facts** (structured) | "Does Sweet Treats deliver to Palo Alto? Extra charge?" | Postgres `vendor_facts` | **Exact key / rule lookup** | render only |
| **Learned Q&A** (free-form) | "Can Sweet Treats do an eggless cake?" | Postgres + Qdrant `learned_qa` | Semantic search + entailment check | yes |

Vendor facts work like the GST bot's **rate table**: a table lookup, not semantic retrieval. It is exact,
can't be hallucinated, and updates instantly.

A miss creates a **knowledge gap**. The bot asks the right human, and the answer becomes a fact.

---

## 2. System overview

```mermaid
flowchart LR
  subgraph Clients
    H["Host chat widget<br/>festimo.ai (React, reused)"]
    V["Vendor<br/>email · SMS/WhatsApp · portal"]
    A["Ops console<br/>review queue · fact editor · gaps"]
  end

  subgraph APP["FastAPI app"]
    CHAT["Chat API (SSE)"]
    ORCH["Orchestrator<br/>deterministic router"]
    FACT["Fact service"]
    GAP["Gap service<br/>tickets · dedup · limits"]
    IN["Inbound service<br/>webhooks · magic links"]
    EXT["Reply extractor"]
  end

  W["Worker (Arq)<br/>send · remind · expire<br/>notify · re-verify · embed"]

  subgraph Stores
    PG[("Postgres<br/>vendors · facts · gaps<br/>messages · chats")]
    QD[("Qdrant<br/>docs · learned_qa")]
    RD[("Redis<br/>job queue · rate limits")]
  end

  LLM["vLLM qwen-122b"]
  EMB["bge-m3 + reranker<br/>(local)"]
  ESP["Email provider<br/>outbound + inbound parse"]
  TW["Twilio SMS / WhatsApp"]
  GEO["Geocoder"]

  H <--> CHAT --> ORCH
  ORCH --> FACT --> PG
  ORCH --> GAP --> PG
  ORCH --> QD
  ORCH --> LLM
  ORCH --> GEO
  QD --- EMB
  GAP --> RD --> W
  W --> ESP --> V
  W --> TW --> V
  V --> ESP --> IN
  V --> TW --> IN
  V -->|"one-click link"| IN
  IN --> EXT --> LLM
  EXT --> FACT
  EXT -->|"low confidence"| A
  A --> FACT
  W -->|"answer ready"| H
```

**Processes:** `api` (FastAPI), `worker` (Arq on Redis), `postgres`, `qdrant`, `redis`. The LLM is remote. Embedder and reranker run in-process (CPU is fine for this corpus size).

---

## 3. Online query flow (host asks)

```mermaid
flowchart TD
  Q(["Host message + chat history"]) --> SEC["Security gate (reused)<br/>injection strip · PII redaction"]
  SEC --> CND["Condense (reused)<br/>'what about Mountain View?' → standalone"]
  CND --> UND["Understand: 1 LLM call → JSON<br/>intent · vendor mention · attribute · location · date · guests"]
  UND --> RES["Resolve entities, no LLM<br/>vendor name → vendor_id (catalog + fuzzy)<br/>place/zip → geo (city · county · lat/lng)<br/>date → ISO"]
  RES --> R{"Router"}

  R -->|"chitchat"| CC["Direct reply"]
  R -->|"missing vendor/date"| CL["Clarify (reused)<br/>quick-reply chips"]
  R -->|"platform / FAQ"| RAG["Hybrid RAG over docs (reused)"]
  R -->|"vendor fact"| FL["Fact lookup<br/>key → rule coverage → learned_qa"]
  R -->|"vendor discovery<br/>'who delivers cakes to Palo Alto?'"| DISC["SQL over confirmed facts"]

  RAG --> G1{"Confidence gate"}
  G1 -->|"pass"| GEN["Grounded answer (streamed)"]
  G1 -->|"fail"| GAPO["Gap → answerer = Festimo ops"]

  FL -->|"hit, fresh"| ANS["Answer + provenance<br/>'Confirmed by vendor on 3 Dec: yes, +$25'"]
  FL -->|"hit, stale"| STALE["Answer with caveat<br/>+ re-verify in background"]
  FL -->|"miss"| GAPV["Gap → answerer = vendor"]

  GAPV --> WAIT["Tell host: 'Asked them, usually replies in ~N h.<br/>I'll message you here + by email.'<br/>+ alternatives with confirmed facts"]
  GAPO --> WAIT
  DISC --> ANS
  CC & CL & GEN & ANS & STALE & WAIT --> OUT["Output scan (reused)"] --> DONE(["Streamed reply"])
```

Notes:
- The **Understand** call maps free phrasing onto a **fixed attribute taxonomy** (§6), so
  *"can you bring the cake to 94301"* and *"do you deliver to Palo Alto"* produce the same key.
- Vendor-fact answers are mostly **templated** from the fact row. The LLM only smooths wording, and numbers are never regenerated.
- Hosts must be identifiable for async follow-up. Logged-in users are covered. An anonymous widget asks for an email once, before it opens a gap.

---

## 4. Knowledge-gap loop (async): the core feature

```mermaid
sequenceDiagram
  autonumber
  actor Host
  participant Bot as Orchestrator
  participant Gap as Gap service
  participant W as Worker
  actor Vendor
  participant In as Inbound + Extractor
  actor Ops as Ops reviewer
  participant F as Fact store

  Host->>Bot: Does Sweet Treats deliver to Palo Alto?
  Bot->>F: lookup (v42, delivers_to, city palo-alto)
  F-->>Bot: miss (no rule covers it)
  Bot->>Gap: open gap for key
  alt open gap with same key exists
    Gap-->>Bot: attach Host as subscriber (no new message)
  else new gap
    Gap->>Gap: limits · askable? · PII-free rewrite
    Gap->>W: enqueue send
    W->>Vendor: email/SMS with buttons Yes · Yes + extra $ · No · Other
  end
  Bot-->>Host: Not confirmed yet. Asked them, usually replies in ~6 h.
  alt one-click button
    Vendor->>In: signed link → answer = yes, surcharge 25
    In->>F: publish (confidence 1.0)
  else free-text reply
    Vendor->>In: "yes but $25 extra beyond 10 miles"
    In->>In: match token · verify sender · strip quotes
    In->>In: LLM extract → JSON → Pydantic → grounding checks
    alt checks pass
      In->>F: publish
    else uncertain
      In->>Ops: review queue
      Ops->>F: approve / edit
    end
  end
  F->>F: close old version · upsert learned_qa · bust cache
  F->>W: notify subscribers
  W-->>Host: Update: Sweet Treats delivers to Palo Alto, +$25 (confirmed today)
```

### 4.1 Steps in detail

1. **Canonical key.** A gap is keyed by `(vendor_id, attribute, scope_key)`, for example `(v42, delivers_to, city:palo-alto-ca)`.
   A partial unique index on open gaps per key gives dedup for free.
2. **Before asking, check coverage.** A broader fact may already answer it, for example *"we deliver all of
   Santa Clara County"* or *"within 20 mi of San Jose"*. Rules are evaluated in code (geo distance or containment).
3. **Guardrails before sending:**
   - The attribute is `askable` (taxonomy flag). Arbitrary chatter is never forwarded.
   - Host limit: ≤ 5 open asks per day. Vendor limit: ≤ 3 messages per day. Anything beyond goes into a **daily digest** with numbered questions.
   - Quiet hours in the vendor's timezone.
   - The question is rewritten **neutral and PII-free** (*"A host asked: do you deliver to Palo Alto, CA?"*).
4. **Outreach message:** template + LLM-written question + **one-click answers**:
   `[Yes] [Yes, extra charge: $__] [No] [Other / reply]`.
   - Links carry an HMAC token bound to `(gap_id, vendor_id)`. They expire after 14 days and are single-use.
   - Email `Reply-To: ask+<token>@reply.festimo.ai`, so free-text replies thread back. `In-Reply-To` is the fallback.
   - Button answers are fully structured, so most replies **never need LLM parsing**.
5. **Host is told immediately:**
   - The fact isn't confirmed yet.
   - The vendor's median response time (from `vendors.response_stats`).
   - How they'll be notified.
   - **Alternatives:** other vendors in the same category with a confirmed fact for that scope.
6. **Inbound free text** arrives by email webhook or SMS webhook:
   1. Match the gap by token, then by `In-Reply-To`. If neither matches, use the vendor's open gaps list, and the extractor maps answers to questions for digests.
   2. **Verify the sender.** The from-address or phone must equal the vendor record, and the email must pass SPF/DKIM. Otherwise send it to review.
   3. Strip quoted history and signatures, then run the reused PII/injection scan.
   4. **The extractor** (LLM, temp 0, reasoning allowed since this path is async) produces JSON validated by Pydantic. Schema below.
7. **Auto-publish gate.** A fact publishes without review only if all of these hold:
   - `answer ≠ unclear`
   - `verbatim_quote` is a substring of the cleaned reply (grounding)
   - every money or distance value in the JSON also appears in the reply (regex cross-check)
   - `scope_generalization`, if present, is backed by the quote

   Otherwise it goes to the **ops review queue**. An `unclear` answer triggers **one** clarifying follow-up to the vendor, then review.
8. **Publish** is a bitemporal insert: the previous active row gets `valid_to = now()`. Then the `learned_qa` embedding is upserted, the vendor's cache entries are invalidated, and an `answered` event fires.
9. **Notify subscribers.** The update is pushed into their chat thread (live SSE if online, or a stored message on next open) and sent by email.
10. **SLA.** No reply after 24 h sends **one** reminder. After 72 h the gap is `expired`: subscribers get *"vendor didn't confirm"* plus alternatives, and ops is pinged if a host has an active inquiry.
11. **Profile completion (big win).** After any delivery answer, the bot offers the vendor a one-page form: *"Tell us your full delivery area once"* (radius, counties, fee rules).
    One answer then covers hundreds of future questions, which turns reactive asks into a complete profile.

### 4.2 Extractor output schema

```jsonc
{
  "answer": "yes | no | conditional | unclear",
  "conditions": [
    { "type": "surcharge | min_order | lead_time | distance_limit | date_limit | other",
      "amount": 25, "unit": "USD | miles | days | guests", "text": "$25 beyond 10 miles" }
  ],
  "scope_generalization": {          // null if the vendor only answered the exact question
    "type": "radius | region | zip_list | everywhere",
    "center": "San Jose, CA", "radius_miles": 20, "regions": ["santa-clara-county-ca"]
  },
  "valid_until": "2027-06-30 | null",
  "verbatim_quote": "yes we do, $25 extra past 10 miles"
}
```

### 4.3 Gap state machine

```mermaid
stateDiagram-v2
  [*] --> detected
  detected --> covered: broader fact already answers
  detected --> attached: open gap with same key
  detected --> rejected: not askable / rate-limited
  detected --> queued
  queued --> sent: worker (or batched into digest)
  sent --> reminded: 24 h no reply
  reminded --> expired: 72 h no reply
  sent --> answered
  reminded --> answered
  answered --> clarifying: extractor says unclear (once)
  clarifying --> answered
  answered --> in_review: checks fail / unclear twice
  answered --> published: button OR checks pass
  in_review --> published: ops approves/edits
  in_review --> discarded: ops rejects
  published --> [*]: subscribers notified
  expired --> [*]: subscribers told + alternatives
```

---

## 5. Matching "similar questions next time"

Cheapest layer first. Each layer only runs if the previous one missed.

1. **Canonical key match** (most traffic). Normalization does the work:
   - The LLM maps phrasing to a taxonomy attribute.
   - The geocoder maps "Palo Alto", "94301" and "near Stanford" to the same place id.
   - Dates become ISO.
2. **Rule coverage.** Facts store **scopes, not just points**, so *"Mountain View?"* is answered from
   *"within 20 mi of San Jose"* by a distance calculation, with no ask. Conditions compute too: *"+$2/mile beyond 10 mi"* → fee for the host's address.
3. **Semantic `learned_qa`** handles off-taxonomy questions:
   1. bge-m3 search filtered by `vendor_id` → top-5.
   2. An entailment check: *"does this stored answer answer this question?"* Use rag-chatbot's local NLI (DeBERTa) or a short LLM judge.
   3. Reuse only above threshold. Otherwise ask.
4. **Attribute discovery.** When off-taxonomy gaps cluster (≥ N similar gaps across vendors), the ops console proposes a
   new taxonomy attribute. Once approved, it becomes a structured key and is asked at vendor onboarding.

---

## 6. Data model (Postgres)

```sql
vendors(id, name, category, base_geo, email, phone, channel_pref, timezone,
        response_stats jsonb, muted bool)

attributes(key PK, label, value_type, ttl_days, askable bool, question_template)
-- seed: delivers_to(90d) · delivery_fee(30d) · setup_fee · travel_fee · min_order
--       lead_time_days · max_guests · dietary_options · available_on(date-scoped, 1d) · custom

vendor_facts(id, vendor_id, attribute, scope jsonb,      -- {type: point|radius|region|zip_list|all, ...}
             value jsonb,                                -- {answer, conditions[]}
             source,                                     -- vendor_button|vendor_text|vendor_portal|ops|import
             source_message_id, confidence,
             status,                                     -- active|superseded|rejected
             valid_from, valid_to, expires_at, created_by, created_at)
-- bitemporal, same pattern as rag-chatbot rates/db.py

gaps(id, vendor_id NULL, answerer,                       -- vendor|ops
     attribute, scope jsonb, scope_key, question_text,
     status, asked_at, reminded_at, expires_at, answer_fact_id)
-- UNIQUE (vendor_id, attribute, scope_key) WHERE status IN ('queued','sent','reminded','clarifying')

gap_subscribers(gap_id, user_id, chat_id, notify_email, notified_at)

messages(id, gap_id, direction, channel, provider_msg_id, sender, recipient,
         body_raw, body_clean, auth_result jsonb, received_at)   -- audit trail

learned_qa(id, vendor_id, question, answer, fact_id, qdrant_point_id)

chats, chat_messages, feedback, users                     -- reused from rag-chatbot
```

Every published fact links back to the raw message, so the record shows who said it, when, and in what words.

---

## 7. LLM calls (qwen-122b)

| Call | Path | Thinking | Output | Notes |
| --- | --- | --- | --- | --- |
| Understand | sync | off | JSON (intent, attribute, entities) | few-shot over taxonomy, repair retry |
| Compose vendor question | async | off | text | neutral, PII-free, ≤ 2 sentences |
| Extract vendor reply | async | **on** (stripped) | JSON (§4.2) | temp 0, accuracy > latency |
| Entailment judge | sync | off | `{entails: bool, score}` | or local NLI, zero LLM cost |
| Grounded answer | sync, streamed | off | text | RAG route; fact route is mostly templated |

Client: reuse `gst_rag/llm/client.py`. It already handles the `enable_thinking` toggle, `<think>` stripping and fallbacks.
Configure it with `LLM_BASE_URL=http://47.29.24.146:8002/v1`, `LLM_MODEL=qwen-122b` and `LLM_API_KEY` (in `.env`, never committed).

---

## 8. Trust, safety, abuse

- **Vendor replies are untrusted text.** The extractor emits schema only, and the reply text is never treated as instructions. The verbatim-quote grounding check and the regex value cross-check are required for auto-publish.
- **Sender authentication.**
  - Email: registered address + SPF/DKIM pass.
  - SMS: registered phone.
  - Magic links: HMAC, bound to gap + vendor, single-use, expiring.
- **Host-side guardrails** (`app/guard.py`, demo-implemented).
  - Regex pre-check *before any LLM call*: crisis language gets a fixed reply with the 988 lifeline; prompt-injection phrasing gets a fixed refusal.
  - The understand step classifies `unsafe` (harmful, illegal, medical/legal/financial advice, rule-changing) and `private` (personal details about people, other hosts' data) ahead of every other intent. Both get fixed refusals and are never forwarded to a vendor.
  - Small talk and off-topic get fixed text. The LLM never writes free-form replies to hosts.
  - Allergy questions get a "confirm directly with the vendor" caveat.
- **Privacy.** Host PII never goes to vendors. Questions are rewritten neutrally by the LLM (which removes names), then a regex scrub removes emails, phone numbers and street addresses as a backstop.
- **Spam control.** Askable-attribute whitelist, per-host and per-vendor limits, digest batching, dedup by key, and an ops mute switch.
- **Honesty.**
  - Answers always carry provenance and date.
  - With no fact, the bot says "not confirmed".
  - Prices are labelled *"per vendor on <date>; final price in their quote"*.
- **Vendor control.** A portal page, *"What Festimo's assistant says about you"*, lets the vendor edit, retract or extend facts. Each edit creates a new fact version.
- **Freshness.** Each attribute has a `ttl_days`. Stale facts are answered with a caveat and queued for re-verification. A monthly re-verification digest goes to each vendor.

---

## 9. API surface

```
POST /chat/stream               host chat (SSE)                    ← rag-chatbot /query/stream
GET|PUT|DELETE /chats           chat sync                           ← reused
POST /feedback                  👍/👎                               ← reused
GET  /v/answer/{token}          one-click answer page (vendor)
POST /v/answer/{token}          submit structured answer
POST /webhooks/email/inbound    provider inbound-parse
POST /webhooks/sms/inbound      Twilio
GET  /admin/review              uncertain answers queue
POST /admin/facts/{id}          approve / edit / reject
GET  /admin/gaps                open gaps, SLA, top unanswered attributes
GET  /vendor/facts              vendor portal: view/edit own facts
```

---

## 10. Reuse map from rag-chatbot (as implemented)

| rag-chatbot module | In Festimo | Change |
| --- | --- | --- |
| `config.py`, `configs/*.yaml` | `festimo/config.py`, `configs/` | Festimo stores + loop settings; GST knobs removed |
| `llm/client.py` | same | burst retries for the self-hosted vLLM (drops connections under load); thinking off for qwen-122b |
| — | `llm/structured.py` | new: prompt-JSON → Pydantic → one repair retry (endpoint has no JSON mode / tools) |
| `llm/nli.py` | same | used to decide "same question?" for learned answers (both directions) instead of answer verification |
| `query/security.py` | same | US PII (email, phone, street) instead of GSTIN/PAN/Aadhaar; crisis check; injection now refuses |
| `query/chitchat.py` | same | Festimo signal words; fixed replies only (the LLM never writes free text to hosts) |
| `query/condense.py` | same | prompt + self-contained cues for vendor questions |
| `query/clarify.py` | same | bare topics ("delivery", "cakes") → chips |
| `query/router.py` | same | routes: refuse, chitchat, clarify, faq, vendor_fact, discovery |
| `query/understanding.py` | rewritten | LLM JSON: intent, vendor, topic, place, date, neutral question |
| `embeddings/embedder.py` | same | bge-m3 dense + sparse, hash fallback (light mode) |
| `vectorstore/qdrant_store.py` | same | server → embedded → memory; vendor filter; in-place replace; reset |
| `retrieval/hybrid.py`, `reranker.py` | same | HyDE, reference index and GST boosts removed |
| `chunking/semantic.py`, `ingestion/dedup.py` | same | used by the festimo.ai ingester |
| `ingestion/crawler.py` | `ingestion/site.py` | rewritten for HTML: robots.txt-aware crawl of festimo.ai → snapshot → chunks |
| `cache/semantic_cache.py` | same | FAQ answers only; RediSearch KNN with scan fallback |
| `rates/db.py` (bitemporal, Postgres → fallback) | `store/db.py` | same pattern for vendors, facts, gaps, chats: Postgres → SQLite |
| `schema.py` | same | DocType = faq, site, fact, vendor; DocMeta carries vendor_id / fact_id |
| `api/main.py` | same | kept CORS, rate limit, login gate, health, metrics, SSE + heartbeat, SPA; added chats, vendor, ops routes |
| `obs.py`, `health.py`, `logging_utils.py`, `version.py` | same | renamed env prefixes |
| `frontend/` (React + Vite + Tailwind) | same | chat kept; GST citations/document viewer removed; Backstage panel added |
| `docker/docker-compose.yml` | same | Qdrant + Postgres + Redis (Neo4j removed); app profile |
| — | `knowledge/*`, `pipeline.py` | new: the gap loop, facts, geo, extraction gate, vendor self-service, index sync |

**Dropped as GST-specific:** legal splitter, citation resolver/graph (Neo4j), case law, GST compute engine, rates
text-to-SQL, POL gate, OCR, HyDE, CRAG loop, debate, the eval golden set (GST questions).

## 11. Phased rollout (fits Festimo's pre-launch state)

| Phase | Scope |
| --- | --- |
| **0: now** | FAQ and waitlist bot over site content. Gap loop with **Festimo ops as the answerer** (email or Slack). This proves the loop before vendors exist. |
| **1: vendor pilot (Bay Area)** | Vendor catalog from the partner form. Email outreach with one-click buttons. Structured facts for delivery and fees. Review queue for everything free-text. Subscriber notifications. |
| **2** | Free-text auto-publish gate. SMS/WhatsApp. Radius and region rules. `learned_qa`. Profile-completion form. TTL re-verification. |
| **3** | Vendor portal inbox (in-app chat). Availability and quotes wired to the booking system. Attribute discovery. |

**Metrics:**
- % of questions answered from facts, which should grow over time
- gap rate
- vendor response rate and time
- auto-publish precision (weekly sampled audit)
- vendor messages per 100 host chats, which should fall

---

## 12. Open questions for Festimo

1. Vendor channels: email only, or also SMS/WhatsApp? Will vendors have a portal or account?
2. Who reviews uncertain answers, and what is their capacity?
3. May the bot quote vendor surcharges to hosts, or only say *"extra charges may apply"*?
4. What response-time promise can we make to hosts?
5. Must hosts be logged in, or is email capture in an anonymous widget acceptable?
6. Should confirmed facts also appear on vendor storefronts?
