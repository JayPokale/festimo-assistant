import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, streamQuery, type Message, type StreamMeta, type StreamStatus } from "@/lib/api";
import { errorText } from "@/lib/utils";

const POLL_MS = 1500;

/** The in-flight exchange while /query/stream runs. Ephemeral: the server stores
 *  the real host + bot messages, which replace this when they arrive. */
export interface LiveTurn {
  text: string;
  hostStored: boolean;
  steps: StreamStatus[];
  draft: string;
  meta: StreamMeta | null;
}

export interface Failed {
  text: string;
  error: string;
}

function pushStep(steps: StreamStatus[], s: StreamStatus): StreamStatus[] {
  const last = steps[steps.length - 1];
  if (last && last.stage === s.stage) return [...steps.slice(0, -1), s];
  return [...steps, s];
}

/** Messages of the active customer: initial load, live streaming of new answers,
 *  and a 1.5 s poll (`?after=<lastId>`) that brings in `update` messages pushed
 *  by the server when a vendor or the Festimo team answers later. */
export function useChatSession(
  chatId: string | null,
  cb: { onUpdate?: () => void; onMissing?: () => void },
) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState<LiveTurn | null>(null);
  const [failed, setFailed] = useState<Failed | null>(null);

  const cid = useRef(chatId);
  const ids = useRef(new Set<number>());
  const lastId = useRef(0);
  const busyRef = useRef(false);
  const polling = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const cbRef = useRef(cb);
  useEffect(() => {
    cbRef.current = cb;
  });

  /** Add messages not seen yet. Only polls/loads advance `lastId`: messages that
   *  arrive via the stream are re-fetched by the next poll (deduped), so an
   *  `update` stored in between can never be skipped. */
  const merge = useCallback((list: Message[], opts: { advance: boolean; notify: boolean }) => {
    if (opts.advance) for (const m of list) lastId.current = Math.max(lastId.current, m.id);
    const fresh = list.filter((m) => !ids.current.has(m.id));
    if (!fresh.length) return;
    fresh.forEach((m) => ids.current.add(m.id));
    setMessages((prev) => [...prev, ...fresh].sort((a, b) => a.id - b.id));
    if (opts.notify && fresh.some((m) => m.meta?.kind === "update")) cbRef.current.onUpdate?.();
  }, []);

  // switch customer: drop everything, abort a stream for the old one, load history
  useEffect(() => {
    cid.current = chatId;
    ids.current = new Set();
    lastId.current = 0;
    abortRef.current?.abort();
    abortRef.current = null;
    busyRef.current = false;
    setBusy(false);
    setMessages([]);
    setLive(null);
    setFailed(null);
    if (!chatId) return;
    let alive = true;
    setLoading(true);
    api
      .messages(chatId, 0)
      .then((list) => {
        if (alive && cid.current === chatId) merge(list, { advance: true, notify: false });
      })
      .catch((e) => {
        if (alive && e instanceof ApiError && e.status === 404) cbRef.current.onMissing?.();
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [chatId, merge]);

  // poll for new messages (vendor/ops answers arrive as `update`); paused while streaming
  useEffect(() => {
    const t = setInterval(async () => {
      const id = cid.current;
      if (!id || busyRef.current || polling.current || document.visibilityState === "hidden") return;
      polling.current = true;
      try {
        const list = await api.messages(id, lastId.current);
        if (cid.current === id) merge(list, { advance: true, notify: true });
      } catch (e) {
        if (cid.current === id && e instanceof ApiError && e.status === 404) cbRef.current.onMissing?.();
      } finally {
        polling.current = false;
      }
    }, POLL_MS);
    return () => clearInterval(t);
  }, [merge]);

  /** Ask a question. Resolves with the stored bot message (or null on failure/stop). */
  const send = useCallback(
    async (raw: string): Promise<Message | null> => {
      const text = raw.trim();
      const id = cid.current;
      if (!text || !id || busyRef.current) return null;
      busyRef.current = true;
      setBusy(true);
      setFailed(null);
      setLive({ text, hostStored: false, steps: [], draft: "", meta: null });

      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const mine = () => cid.current === id && abortRef.current === ctrl;
      const out: { final: Message | null; error: string | null } = { final: null, error: null };

      // token flushes coalesced per animation frame: one render per frame, not per chunk
      let draft = "";
      let raf = 0;
      const flush = () => {
        raf = 0;
        if (mine()) setLive((l) => (l ? { ...l, draft } : l));
      };

      try {
        await streamQuery(
          text,
          id,
          {
            onHost: (m) => {
              if (!mine()) return;
              merge([m], { advance: false, notify: false });
              setLive((l) => (l ? { ...l, hostStored: true } : l));
            },
            onStatus: (s) => {
              if (mine()) setLive((l) => (l ? { ...l, steps: pushStep(l.steps, s) } : l));
            },
            onMeta: (m) => {
              if (mine()) setLive((l) => (l ? { ...l, meta: m } : l));
            },
            onToken: (t) => {
              draft += t;
              if (!raf) raf = requestAnimationFrame(flush);
            },
            onFinal: (m) => {
              out.final = m;
              if (mine()) merge([m], { advance: false, notify: false });
            },
            onError: (msg) => {
              out.error = msg;
            },
          },
          ctrl.signal,
        );
        if (!out.final && !out.error && !ctrl.signal.aborted) out.error = "the answer stream ended early";
      } catch (e) {
        out.error = errorText(e);
      } finally {
        if (raf) cancelAnimationFrame(raf);
        if (abortRef.current === ctrl) {
          abortRef.current = null;
          busyRef.current = false;
          setBusy(false);
          setLive(null);
        }
      }
      if (!out.final && out.error && cid.current === id && !ctrl.signal.aborted) {
        setFailed({ text, error: out.error });
      }
      return out.final;
    },
    [merge],
  );

  /** Stop waiting for the live answer. The server still stores it; the poll shows it. */
  const stop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    busyRef.current = false;
    setBusy(false);
    setLive(null);
  }, []);

  const dismissFailed = useCallback(() => setFailed(null), []);

  return { messages, loading, busy, live, failed, send, stop, dismissFailed };
}
