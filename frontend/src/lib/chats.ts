import { useCallback, useEffect, useRef, useState } from "react";
import { api, type ChatInfo, type ChatSummary } from "@/lib/api";
import { store } from "@/lib/utils";

// One chat = one customer ("host"). The server owns the list (GET /api/chats);
// the browser only remembers which one is active, in localStorage (same key the
// static demo used) and in the URL (?c=<id>) so a link reopens that customer.

const KEY = "festimo.chat";
const LIST_POLL_MS = 5_000;
const RETRY_MS = 5_000;

function idFromUrl(): string {
  try {
    return new URLSearchParams(window.location.search).get("c") || "";
  } catch {
    return "";
  }
}

function writeUrl(id: string, push: boolean): void {
  try {
    const u = new URL(window.location.href);
    if (u.searchParams.get("c") === id) return;
    u.searchParams.set("c", id);
    if (push) window.history.pushState({ c: id }, "", u);
    else window.history.replaceState({ c: id }, "", u);
  } catch {
    /* non-fatal */
  }
}

export type ConnStatus = "connecting" | "ready" | "offline";

export function useChats() {
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [active, setActive] = useState<ChatInfo | null>(null);
  const [status, setStatus] = useState<ConnStatus>("connecting");
  const sig = useRef("");
  const creating = useRef<Promise<ChatInfo> | null>(null);

  const applyList = useCallback((list: ChatSummary[]) => {
    const s = JSON.stringify(list);
    if (s === sig.current) return; // unchanged: keep identity, no re-render
    sig.current = s;
    setChats(list);
  }, []);

  const refresh = useCallback(async () => {
    try {
      applyList(await api.listChats());
    } catch {
      /* the backstage poll surfaces "offline" */
    }
  }, [applyList]);

  const activate = useCallback((c: ChatInfo, push = true) => {
    setActive((prev) => (prev && prev.id === c.id && prev.host_name === c.host_name ? prev : c));
    store.set(KEY, c.id);
    writeUrl(c.id, push);
  }, []);

  /** New customer. Concurrent calls share one request (e.g. a 404 seen by two polls). */
  const create = useCallback((): Promise<ChatInfo> => {
    if (!creating.current) {
      creating.current = api
        .createChat()
        .then((c) => {
          activate(c);
          setStatus("ready");
          void refresh();
          return c;
        })
        .finally(() => {
          creating.current = null;
        });
    }
    return creating.current;
  }, [activate, refresh]);

  const select = useCallback(
    async (id: string) => {
      const known = chats.find((c) => c.id === id);
      if (known) return activate(known);
      try {
        activate(await api.getChat(id));
      } catch {
        void refresh();
      }
    },
    [chats, activate, refresh],
  );

  /** Delete customers. If the active one goes, fall back to the newest left (or a new one). */
  const remove = useCallback(
    async (ids: string[]) => {
      await Promise.allSettled(ids.map((id) => api.deleteChat(id)));
      let list: ChatSummary[] = [];
      try {
        list = await api.listChats();
        applyList(list);
      } catch {
        /* keep the stale list */
      }
      if (active && ids.includes(active.id)) {
        const next = list.find((c) => !ids.includes(c.id));
        if (next) activate(next);
        else await create();
      }
    },
    [active, activate, applyList, create],
  );

  /** Resume the customer from the URL / last visit, else start a new one. */
  const connect = useCallback(
    async (quiet = false) => {
      if (!quiet) setStatus("connecting");
      const want = idFromUrl() || store.get(KEY);
      let c: ChatInfo | null = null;
      if (want) {
        try {
          c = await api.getChat(want);
        } catch {
          c = null; // stale id after a reset, or backend down (createChat tells which)
        }
      }
      try {
        c ??= await api.createChat();
        activate(c, false);
        setStatus("ready");
        void refresh();
      } catch {
        setStatus("offline");
      }
    },
    [activate, refresh],
  );

  // connect once (StrictMode runs mount effects twice in dev)
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void connect();
  }, [connect]);

  // backend not up yet: keep retrying quietly so the demo connects by itself
  useEffect(() => {
    if (status !== "offline") return;
    const t = setInterval(() => void connect(true), RETRY_MS);
    return () => clearInterval(t);
  }, [status, connect]);

  // back/forward between customers
  useEffect(() => {
    const onPop = () => {
      const id = idFromUrl();
      if (id) void select(id);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [select]);

  // light poll of the customer list (titles, last activity, message counts)
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, LIST_POLL_MS);
    return () => clearInterval(t);
  }, [refresh]);

  return { chats, active, status, connect, create, select, remove, refresh };
}
