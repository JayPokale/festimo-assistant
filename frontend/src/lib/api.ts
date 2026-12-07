// API client + types mirroring docs/API.md (the Festimo backend contract).
// Times are epoch SECONDS (float). Text fields are Markdown.

// ------------------------------------------------------------------ chat types

export type Kind =
  | "fact" | "stale" | "pending" | "update" | "faq" | "discovery" | "clarify"
  | "limit" | "guard" | "chat" | "error";

/** vendor_profile (seed) | vendor_button | vendor_text | vendor_portal | ops_review
 *  | site (seeded FAQ) | ops (team-taught FAQ) */
export type Source = string;

export interface Provenance {
  source: Source;
  at: number | null;
  fact_id?: number;
  faq_id?: number;
  /** the festimo.ai page a FAQ answer came from */
  url?: string;
}

export interface MessageMeta {
  kind?: Kind;
  route?: string;
  trace?: [string, string][];
  actions?: { label: string; text: string }[];
  provenance?: Provenance;
  learned?: boolean;
  gap_id?: number;
  answerer?: "vendor" | "ops";
}

export interface Message {
  id: number;
  chat_id: string;
  role: "host" | "bot";
  text: string;
  created_at: number;
  meta: MessageMeta;
}

export interface ChatInfo {
  id: string;
  host_name: string;
  created_at: number;
}

export interface ChatSummary extends ChatInfo {
  title: string | null;
  last_at: number | null;
  messages: number;
}

// ------------------------------------------------------------------ stream types

export interface StreamStatus {
  stage: string;
  detail?: string;
}

export interface StreamMeta {
  route?: string;
  kind?: Kind;
}

type StreamEvent =
  | { type: "host"; message: Message }
  | ({ type: "status" } & StreamStatus)
  | ({ type: "meta" } & StreamMeta)
  | { type: "token"; text: string }
  | { type: "final"; message: Message }
  | { type: "error"; message: string };

export interface StreamHandlers {
  onHost?: (m: Message) => void;
  onStatus?: (s: StreamStatus) => void;
  onMeta?: (m: StreamMeta) => void;
  onToken?: (t: string) => void;
  onFinal?: (m: Message) => void;
  onError?: (msg: string) => void;
}

// ------------------------------------------------------------------ vendor types

/** sent | reminded | clarifying | in_review | answered | auto_resolved | rejected | expired */
export type GapStatus = string;

export interface ThreadMsg {
  direction: "in" | "out";
  channel: string;
  body: string;
  created_at: number;
}

export interface InboxItem {
  id: number;
  status: GapStatus;
  attribute: string;
  question: string;
  created_at: number;
  waiting: number;
  fact_id: number | null;
  reasons: string[] | null;
  yesno: boolean | number;
  /** present only while the question still awaits this vendor's reply */
  token: string | null;
  thread: ThreadMsg[];
}

export type Choice = "yes" | "yes_extra" | "no";

export interface AnswerBody {
  token: string;
  choice?: Choice;
  amount?: number;
  text?: string;
}

export interface AnswerResult {
  status: "published" | "clarifying" | "in_review" | string;
  fact_id?: number;
  [k: string]: unknown;
}

export type DetailAnswer = "yes" | "no" | "conditional" | "info";

export interface Detail {
  fact_id: number;
  attribute: string;
  attribute_label: string;
  scope_type: string;
  scope_text: string;
  answer: DetailAnswer;
  note: string;
  rendered: string;
  source: Source;
  valid_from: number;
  stale: boolean;
  versions: number;
}

export interface Attribute {
  key: string;
  label: string;
  scope: "location" | "date" | "none" | "question";
  yesno: number;
}

export interface DetailsResponse {
  /** shape not pinned down by the contract; name/id are read when present */
  vendor: { id?: number; name?: string; [k: string]: unknown } | string | null;
  token: string;
  details: Detail[];
  attributes: Attribute[];
}

export interface AddDetailBody {
  token: string;
  attribute: string;
  place?: string;
  radius_miles?: number;
  date?: string;
  question?: string;
  answer: Exclude<DetailAnswer, "info">;
  note?: string;
}

// ------------------------------------------------------------------ dashboard types

export interface Stats {
  answered_pct: number | null;
  known: number;
  asked: number;
  learned: number;
  open: number;
  saved: number;
}

export interface Vendor {
  id: number;
  name: string;
  category: string;
  base: string;
  base_name: string;
  email: string;
  blurb: string;
  reply_h: number;
  open: number;
}

export interface Fact {
  id: number;
  vendor: string;
  vendor_id: number;
  attribute: string;
  scope: string;
  scope_type: string;
  answer: string;
  note: string;
  source: Source;
  status: string;
  stale: boolean;
  at: number;
}

/** The AI's reading of a free-text vendor reply. Not specified by the contract;
 *  these are the fields the review card knows how to show. */
export interface Extraction {
  answer?: string;
  scope?: { type?: string; counties?: string[]; center?: string; radius_miles?: number } | null;
  note?: string;
  quote?: string;
  [k: string]: unknown;
}

export interface Gap {
  id: number;
  answerer: "vendor" | "ops";
  vendor_id: number | null;
  who: string;
  attribute: string;
  question: string;
  status: GapStatus;
  waiting: number;
  created_at: number;
  reply: string | null;
  extraction: Extraction | null;
  reasons: string[] | null;
  fact_id: number | null;
}

export interface FaqLearned {
  id: number;
  q: string;
  a: string;
  source: string;
  created_at: number;
}

export interface EventRow {
  id: number;
  kind: string;
  text: string;
  created_at: number;
}

export interface StateResponse {
  stats: Stats;
  vendors: Vendor[];
  facts: Fact[];
  gaps: Gap[];
  faq_learned: FaqLearned[];
  events: EventRow[];
  email_enabled: boolean;
  /** {sql, qdrant, redis, embedder, reranker, nli}: the rag-chatbot stack in use */
  backends?: Record<string, unknown>;
  indexed_chunks?: number;
}

export type ReviewAction = "approve" | "yes" | "no" | "reject";

export interface OpsResult {
  status?: string;
  fact_id?: number;
  [k: string]: unknown;
}

export interface Health {
  status: string;
  build?: unknown;
  indexed_chunks?: number;
  backends?: Record<string, unknown>;
  models?: unknown;
}

// ------------------------------------------------------------------ transport

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/** FastAPI errors: `{detail: "..."}` (ours, 400/404) or `{detail: [{msg}]}` (422). */
function detailOf(data: unknown, fallback: string): string {
  const d = (data as { detail?: unknown } | null)?.detail;
  if (typeof d === "string") return d;
  if (Array.isArray(d)) {
    return d.map((x) => (x as { msg?: string } | null)?.msg ?? String(x)).join("; ");
  }
  return fallback;
}

async function request<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const opts: RequestInit = { method: init.method ?? (init.body === undefined ? "GET" : "POST") };
  if (init.body !== undefined) {
    opts.headers = { "Content-Type": "application/json" };
    opts.body = JSON.stringify(init.body);
  }
  const r = await fetch(path, opts);
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new ApiError(r.status, detailOf(data, r.statusText || `HTTP ${r.status}`));
  return data as T;
}

const enc = encodeURIComponent;

export const api = {
  // chats (one chat = one customer / host)
  createChat: (host_name?: string) =>
    request<ChatInfo>("/api/chats", { body: host_name ? { host_name } : {} }),
  listChats: () => request<ChatSummary[]>("/api/chats"),
  getChat: (cid: string) => request<ChatInfo>(`/api/chats/${enc(cid)}`),
  deleteChat: (cid: string) => request<{ removed: boolean }>(`/api/chats/${enc(cid)}`, { method: "DELETE" }),
  messages: (cid: string, after = 0) =>
    request<Message[]>(`/api/chats/${enc(cid)}/messages?after=${after}`),

  // vendor side
  inbox: (vid: number) => request<InboxItem[]>(`/api/vendors/${vid}/inbox`),
  answer: (gid: number, body: AnswerBody) =>
    request<AnswerResult>(`/api/gaps/${gid}/answer`, { body }),
  details: (vid: number) => request<DetailsResponse>(`/api/vendors/${vid}/details`),
  addDetail: (vid: number, body: AddDetailBody) =>
    request<{ fact_id: number; resolved: number }>(`/api/vendors/${vid}/details`, { body }),
  updateDetail: (vid: number, fid: number, body: { token: string; answer: DetailAnswer; note?: string }) =>
    request<{ fact_id: number }>(`/api/vendors/${vid}/details/${fid}`, { method: "PUT", body }),
  retractDetail: (vid: number, fid: number, token: string) =>
    request<{ retracted: boolean }>(`/api/vendors/${vid}/details/${fid}?token=${enc(token)}`, {
      method: "DELETE",
    }),

  // Festimo team (ops)
  review: (gid: number, action: ReviewAction) =>
    request<OpsResult>(`/api/gaps/${gid}/review`, { body: { action } }),
  opsAnswer: (gid: number, text: string) =>
    request<OpsResult>(`/api/gaps/${gid}/ops-answer`, { body: { text } }),

  // dashboard + demo controls
  state: () => request<StateResponse>("/api/state"),
  advance: (hours = 24) => request<{ ok: boolean }>("/api/demo/advance", { body: { hours } }),
  reset: () => request<{ ok: boolean }>("/api/demo/reset", { body: {} }),
  health: () => request<Health>("/health"),
};

// ------------------------------------------------------------------ SSE

function isAbort(e: unknown): boolean {
  return (e as Error | null)?.name === "AbortError";
}

/** POST /query/stream and dispatch its SSE events
 *  (host -> status* -> meta -> token* -> final, or error).
 *  Pass `signal` to stop listening; an abort resolves quietly (no onError).
 *  The server keeps going and stores the answer, which polling then picks up. */
export async function streamQuery(
  query: string,
  chatId: string,
  h: StreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  let r: Response;
  try {
    r = await fetch("/query/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, chat_id: chatId }),
      signal,
    });
  } catch (e) {
    if (isAbort(e)) return;
    throw e;
  }
  if (!r.ok || !r.body) {
    const data = await r.json().catch(() => null);
    throw new ApiError(r.status, detailOf(data, `HTTP ${r.status}`));
  }

  const dispatch = (block: string) => {
    // `:` lines are heartbeats; a block may carry several `data:` lines
    const data = block
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).replace(/^ /, ""))
      .join("\n");
    if (!data) return;
    let ev: StreamEvent;
    try {
      ev = JSON.parse(data) as StreamEvent;
    } catch {
      return;
    }
    switch (ev.type) {
      case "host":
        h.onHost?.(ev.message);
        break;
      case "status":
        h.onStatus?.({ stage: ev.stage, detail: ev.detail });
        break;
      case "meta":
        h.onMeta?.({ route: ev.route, kind: ev.kind });
        break;
      case "token":
        h.onToken?.(ev.text);
        break;
      case "final":
        h.onFinal?.(ev.message);
        break;
      case "error":
        h.onError?.(ev.message);
        break;
    }
  };

  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    let done: boolean, value: Uint8Array | undefined;
    try {
      ({ done, value } = await reader.read());
    } catch (e) {
      if (isAbort(e)) return;
      throw e;
    }
    if (done) break;
    buf += dec.decode(value, { stream: true }).replace(/\r\n?/g, "\n");
    const blocks = buf.split("\n\n");
    buf = blocks.pop() ?? ""; // keep the trailing partial block
    blocks.forEach(dispatch);
  }
  buf += dec.decode();
  if (buf.trim()) dispatch(buf);
}
