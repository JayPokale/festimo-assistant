# Festimo Assistant HTTP API

One FastAPI process (`festimo.api.main:app`) serves the API and the built React app (`frontend/dist`).
Times are epoch seconds (float). Text fields are Markdown (`**bold**`, `_italic_`, `- lists`).

## Types

```ts
type Kind = "fact" | "stale" | "pending" | "update" | "faq" | "discovery" | "clarify"
          | "limit" | "guard" | "chat" | "error";

interface Message {
  id: number; chat_id: string; role: "host" | "bot"; text: string; created_at: number;
  meta: {
    kind?: Kind;
    route?: string;                                  // chitchat | refuse | clarify | faq | vendor_fact | discovery
    trace?: [string, string][];                      // "How I answered": [step, detail]
    actions?: { label: string; text: string }[];     // quick-reply chips; clicking sends `text`
    provenance?: { source: string; at: number | null; fact_id?: number; faq_id?: number; url?: string };  // url: festimo.ai page the answer came from
    learned?: boolean;                               // answered from knowledge learned at runtime
    gap_id?: number;                                 // pending/update: the open question
    answerer?: "vendor" | "ops";
  };
}
// source: vendor_profile (seed) | vendor_button | vendor_text | vendor_portal | ops_review | site (seeded FAQ) | ops (team-taught FAQ)
```

`kind` drives the badge: fact (learned ? "Learned answer" : "Verified fact"), stale ("Re-checking"),
pending (answerer=ops ? "Asked Festimo team" : "Asked the vendor"), update ("New answer"), faq
(learned ? "Learned FAQ" : "Festimo FAQ"), discovery ("Vendor search"), clarify ("Quick question"),
limit / guard ("Guardrail"), error ("Offline"), chat (no badge).

A `pending` message is answered later by an `update` message with the same `meta.gap_id`
(pushed into the chat by the server, picked up by polling).

## Chats

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/api/chats` | `{host_name?}` | `{id, host_name, created_at}` |
| GET | `/api/chats` | | `[{id, host_name, created_at, title, last_at, messages}]` newest first. `title` = first host message (or null) |
| GET | `/api/chats/{cid}` | | `{id, host_name, created_at}` |
| DELETE | `/api/chats/{cid}` | | `{removed: bool}` |
| GET | `/api/chats/{cid}/messages?after=<id>` | | `Message[]` with id > after, oldest first. Poll this (~1.5 s) to receive `update` messages |
| POST | `/api/chats/{cid}/messages` | `{text}` | `{host: Message, bot: Message}` (non-streaming) |
| POST | `/query/stream` | `{query, chat_id}` | Server-sent events, see below |

### `/query/stream` events

Each event is `data: <json>\n\n`. Lines starting with `:` are heartbeats; ignore them.

```jsonc
{"type": "host",   "message": Message}                        // the stored host message
{"type": "status", "stage": "understand", "detail": "intent=vendor_fact · vendor=…"}  // live, one per pipeline step
{"type": "meta",   "route": "vendor_fact", "kind": "pending"}
{"type": "token",  "text": "I don't have that confirmed yet…"}   // answer text (may arrive in one piece)
{"type": "final",  "message": Message}                        // the stored bot message (authoritative)
{"type": "error",  "message": "…"}
```

Status stages: `security`, `condense`, `understand`, `guardrail`, `clarify`, `resolve place`,
`resolve vendor`, `retrieve`, `rerank`, `faq`, `fact lookup`, `semantic match`, `freshness`, `gap`,
`discovery`, `cache`, `error`.

## Vendor side

`token` proves the caller is that vendor (the demo portal acts as the logged-in vendor and gets it from
the GET endpoints).

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/vendors/{vid}/inbox` | | `[{id, status, attribute, question, created_at, waiting, fact_id, reasons, yesno, token, thread: [{direction, channel, body, created_at}]}]` |
| POST | `/api/gaps/{gid}/answer` | `{token, choice?: "yes"\|"yes_extra"\|"no", amount?, text?}` | `{status: "published"\|"clarifying"\|"in_review", …}`. `text` = free-text reply; otherwise one-click |
| GET | `/api/vendors/{vid}/details` | | `{vendor, token, details: Detail[], attributes: Attribute[]}` |
| POST | `/api/vendors/{vid}/details` | `{token, attribute, place?, radius_miles?, date?, question?, answer, note?}` | `{fact_id, resolved: number}` add a detail (supersedes the same scope) |
| PUT | `/api/vendors/{vid}/details/{fid}` | `{token, answer, note?}` | `{fact_id}` new version, same scope |
| DELETE | `/api/vendors/{vid}/details/{fid}?token=…` | | `{retracted: true}` |

```ts
interface Detail {
  fact_id: number; attribute: string; attribute_label: string; scope_type: string;
  scope_text: string;            // "Santa Clara County", "within 10 mi of San Jose", "Dec 20, 2026", the question…
  answer: "yes" | "no" | "conditional" | "info"; note: string;
  rendered: string;              // exactly what hosts are told (Markdown)
  source: string; valid_from: number; stale: boolean; versions: number;
}
interface Attribute { key: string; label: string; scope: "location" | "date" | "none" | "question"; yesno: number }
```

Add-detail rules: `attribute` with scope `location` needs `place` (city, ZIP, county name, or
`everywhere`), optional `radius_miles` (then `place` is the centre city). Scope `date` needs `date`
(YYYY-MM-DD). `custom` needs `question`. `answer` is yes / no / conditional; `note` is the text hosts see
(fees, conditions). Errors are `400 {detail}`.

## Festimo team (ops)

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/api/gaps/{gid}/review` | `{action: "approve"\|"yes"\|"no"\|"reject"}` | result |
| POST | `/api/gaps/{gid}/ops-answer` | `{text}` | result (becomes a FAQ entry) |

## Dashboard + demo

| Method | Path | Returns |
|---|---|---|
| GET | `/api/state` | `{stats: {answered_pct, known, asked, learned, open, saved}, vendors: [{id, name, category, base, base_name, email, blurb, reply_h, open}], facts: [{id, vendor, vendor_id, attribute, scope, scope_type, answer, note, source, status, stale, at}], gaps: [{id, answerer, vendor_id, who, attribute, question, status, waiting, created_at, reply, extraction, reasons, fact_id}], faq_learned: [{id, q, a, source, created_at}], events: [{id, kind, text, created_at}], email_enabled, backends: {sql, qdrant, redis, embedder, reranker, nli}, indexed_chunks}` |
| POST | `/api/demo/advance` | `{hours}` → `{ok}` ages open questions + facts, runs SLA (reminders / expiry) |
| POST | `/api/demo/reset` | `{ok}` restores demo data |
| GET | `/health` | `{status, build, indexed_chunks, backends, models}` |
| GET | `/metrics` | per-route counts and latency |

Gap `status`: sent, reminded, clarifying, in_review, answered, auto_resolved, rejected, expired.
Event `kind`: ask, dedup, reply, publish, reuse, review, clarify, auto_resolve, notify, remind, expire,
email, error, system, guard, edit.
