import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { PanelLeft, PanelRight, UserPlus, ArrowLeft, ArrowDown, WifiOff, RefreshCw } from "lucide-react";
import { useChats } from "@/lib/chats";
import { useChatSession } from "@/lib/session";
import { useBackstage } from "@/lib/backstage";
import { useMediaQuery } from "@/lib/hooks";
import { SUGGESTIONS } from "@/lib/format";
import { cn, errorText, store } from "@/lib/utils";
import { logAttribution } from "@/lib/appMeta";
import { Sidebar } from "@/components/Sidebar";
import { ChatView } from "@/components/ChatView";
import { ChatSkeleton } from "@/components/Skeleton";
import { Composer, COMPOSER_ID } from "@/components/Composer";
import { About } from "@/components/About";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Toast } from "@/components/Toast";
import { ThemeMenu } from "@/components/ThemeMenu";
import { Wordmark } from "@/components/Brand";
import { Backstage } from "@/components/backstage/Backstage";

const SIDEBAR_KEY = "festimo-sidebar-collapsed";
const BACKSTAGE_KEY = "festimo-backstage-collapsed";

const ICON_BTN =
  "grid size-9 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground active:scale-95";
const PILL_BTN =
  "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border bg-transparent px-3 text-[13px] text-foreground-2 hover:border-foreground hover:text-foreground active:scale-[0.98]";

type PendingDelete = { ids: string[]; label: string };

const focusComposer = () => requestAnimationFrame(() => document.getElementById(COMPOSER_ID)?.focus());

export default function App() {
  // ---------------------------------------------------------------- notifications
  const [toast, setToast] = useState<{ id: number; msg: string } | null>(null);
  const notify = useCallback((msg: string) => setToast({ id: Date.now() + Math.random(), msg }), []);
  const dismissToast = useCallback(() => setToast(null), []);

  // ---------------------------------------------------------------- data
  const chats = useChats();
  const { create: createChat, refresh: refreshChats } = chats;
  const bs = useBackstage(notify);
  const { refresh: refreshBackstage, guide, resetData, acknowledge } = bs;
  const session = useChatSession(chats.active?.id ?? null, {
    onUpdate: () => notify("📬 An answer just came in for this customer"),
    onMissing: () => void createChat().catch(() => undefined), // deleted elsewhere / demo reset
  });
  const { send } = session;

  // ---------------------------------------------------------------- layout state
  const wide = useMediaQuery("(min-width: 1024px)");
  const mdUp = useMediaQuery("(min-width: 768px)");
  const [view, setView] = useState<"chat" | "about">("chat");
  const [mobileSidebar, setMobileSidebar] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    const saved = store.get(SIDEBAR_KEY);
    return saved ? saved === "1" : !window.matchMedia("(min-width: 1536px)").matches;
  });
  const [backCollapsed, setBackCollapsed] = useState(() => store.get(BACKSTAGE_KEY) === "1");
  // deep links into the backstage (?vendor= from the email link, ?tab=) open it on narrow screens too
  const [drawer, setDrawer] = useState(() => /[?&](vendor|tab)=/.test(window.location.search));
  const [online, setOnline] = useState(() => navigator.onLine);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const backstageVisible = wide ? !backCollapsed : drawer;

  useEffect(() => logAttribution(), []);

  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);

  // the "look here" dot on the Backstage button clears once the backstage is in view
  useEffect(() => {
    if (backstageVisible && bs.attention) acknowledge();
  }, [backstageVisible, bs.attention, acknowledge]);

  const toggleSidebar = useCallback(() => {
    if (window.matchMedia("(min-width: 768px)").matches) {
      setSidebarCollapsed((v) => {
        store.set(SIDEBAR_KEY, v ? "0" : "1");
        return !v;
      });
    } else {
      setMobileSidebar((v) => !v);
    }
  }, []);

  const toggleBackstage = useCallback(() => {
    if (wide) {
      setBackCollapsed((v) => {
        store.set(BACKSTAGE_KEY, v ? "0" : "1");
        return !v;
      });
    } else {
      setDrawer((v) => !v);
    }
  }, [wide]);

  // ---------------------------------------------------------------- actions

  /** Ask as the current customer, then refresh the backstage and steer it
   *  to where the question went (the vendor's inbox, or the team's queue). */
  const ask = useCallback(
    async (text: string) => {
      setView("chat");
      const final = await send(text);
      void refreshChats();
      await refreshBackstage(true);
      if (final) guide(final.meta);
    },
    [send, refreshChats, refreshBackstage, guide],
  );

  const newCustomer = useCallback(async () => {
    try {
      const c = await createChat();
      setView("chat");
      setMobileSidebar(false);
      notify(`Now chatting as ${c.host_name}. Ask something another customer already asked`);
      focusComposer();
    } catch (e) {
      notify(errorText(e));
    }
  }, [createChat, notify]);

  const resetDemo = useCallback(async () => {
    try {
      await resetData();
      await createChat();
      await refreshBackstage(true);
      notify("Demo data reset");
    } catch (e) {
      notify(errorText(e));
    }
  }, [resetData, createChat, refreshBackstage, notify]);

  const requestDelete = useCallback(
    (ids: string[]) => {
      if (!ids.length) return;
      const label =
        ids.length === 1 ? (chats.chats.find((c) => c.id === ids[0])?.host_name ?? "this customer") : `${ids.length} customers`;
      setPendingDelete({ ids, label });
    },
    [chats.chats],
  );

  const confirmDelete = useCallback(() => {
    if (!pendingDelete) return;
    const { ids } = pendingDelete;
    setPendingDelete(null);
    void chats.remove(ids).then(() => notify(ids.length === 1 ? "Customer deleted" : `${ids.length} customers deleted`));
  }, [pendingDelete, chats, notify]);
  const cancelDelete = useCallback(() => setPendingDelete(null), []);

  // ---------------------------------------------------------------- scrolling
  // Stick to the bottom only while the reader is already there; scrolling up
  // keeps their place and shows a "jump to latest" button.
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const lastTop = useRef(0);
  const [stick, setStick] = useState(true);
  const prevCount = useRef(0);

  // Only an upward scroll by the reader unsticks; programmatic (smooth) scrolls
  // move down and must not, even while they pass through intermediate positions.
  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 96;
    const up = el.scrollTop < lastTop.current - 2;
    lastTop.current = el.scrollTop;
    if (near && !stickRef.current) {
      stickRef.current = true;
      setStick(true);
    } else if (!near && up && stickRef.current) {
      stickRef.current = false;
      setStick(false);
    }
  }, []);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const el = scrollRef.current;
    el?.scrollTo({ top: el.scrollHeight, behavior });
    stickRef.current = true;
    setStick(true);
  }, []);

  useEffect(() => {
    const first = prevCount.current === 0;
    prevCount.current = session.messages.length;
    if (stickRef.current) scrollToBottom(session.busy || first ? "auto" : "smooth");
  }, [session.messages, session.live, session.failed, session.busy, scrollToBottom]);

  useEffect(() => {
    prevCount.current = 0;
    scrollToBottom("auto");
  }, [chats.active?.id, view, scrollToBottom]);

  // content that grows after the scroll (lazy Markdown, web fonts, a streaming
  // draft) keeps the view pinned to the newest message while stuck
  useEffect(() => {
    const el = scrollRef.current;
    const content = contentRef.current;
    if (!el || !content || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (stickRef.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(content);
    return () => ro.disconnect();
  }, [view]);

  // ---------------------------------------------------------------- keyboard
  // Ctrl/Cmd+B new customer, Ctrl/Cmd+/ focus the composer, Esc closes overlays.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (pendingDelete) return; // the dialog handles its own Esc
        if (drawer && !wide) setDrawer(false);
        else if (mobileSidebar) setMobileSidebar(false);
        else if (view === "about") setView("chat");
        return;
      }
      if (/^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement)?.tagName ?? "")) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "b") {
        e.preventDefault();
        void newCustomer();
      } else if (mod && e.key === "/") {
        e.preventDefault();
        setView("chat");
        focusComposer();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [pendingDelete, drawer, wide, mobileSidebar, view, newCustomer]);

  // the drawer takes focus when it opens (narrow screens)
  const drawerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (drawer && !wide) drawerRef.current?.focus();
  }, [drawer, wide]);

  // ---------------------------------------------------------------- render
  const hostName = chats.active?.host_name;
  const offline = chats.status === "offline";
  const canSend = online && !!chats.active && !offline;
  const hasMessages = session.messages.length > 0 || !!session.live;
  const waiting = bs.counts.inbox + bs.counts.review;

  const backstage = (
    <Backstage bs={bs} onReset={resetDemo} onClose={wide ? undefined : () => setDrawer(false)} />
  );

  let chatBody;
  if (offline) {
    chatBody = (
      <div className="mx-auto mt-6 max-w-md rounded-2xl border bg-card p-5 text-center card-shadow" role="status">
        <WifiOff className="mx-auto mb-2 size-5 text-coral" aria-hidden="true" />
        <p className="font-display text-lg">The assistant is offline</p>
        <p className="mt-1 text-sm text-muted-foreground">
          Start the backend (<code className="font-mono text-xs">uvicorn festimo.api.main:app --port 8000</code>).
          This page reconnects by itself.
        </p>
        <button type="button" onClick={() => void chats.connect()} className={cn(PILL_BTN, "mx-auto mt-4")}>
          <RefreshCw className="size-3.5" aria-hidden="true" /> Try now
        </button>
      </div>
    );
  } else if (!chats.active) {
    chatBody = <ChatSkeleton />;
  } else {
    chatBody = (
      <ChatView
        messages={session.messages}
        loading={session.loading}
        live={session.live}
        failed={session.failed}
        busy={session.busy}
        hostName={hostName}
        disabled={!canSend}
        onSend={ask}
        onDismissFailed={session.dismissFailed}
      />
    );
  }

  return (
    <div className="flex h-dvh overflow-hidden">
      {/* mobile customers overlay */}
      <AnimatePresence>
        {mobileSidebar && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="fixed inset-0 z-40 bg-black/50 md:hidden"
            onClick={() => setMobileSidebar(false)}
          />
        )}
      </AnimatePresence>
      <div
        className={cn(
          "z-50 max-md:fixed max-md:inset-y-0 max-md:left-0",
          "md:overflow-hidden md:transition-[width] md:duration-200 md:ease-out",
          sidebarCollapsed ? "md:w-0" : "md:w-64",
        )}
      >
        <Sidebar
          chats={chats.chats}
          activeId={chats.active?.id ?? null}
          open={mobileSidebar}
          onNew={() => void newCustomer()}
          onSelect={(id) => {
            void chats.select(id);
            setView("chat");
            setMobileSidebar(false);
          }}
          onDelete={(id) => requestDelete([id])}
          onDeleteMany={requestDelete}
          onAbout={() => {
            setView("about");
            setMobileSidebar(false);
          }}
        />
      </div>

      {/* ============ FRONT OF HOUSE: the customer ============ */}
      <main className="paper relative flex min-w-0 flex-[46_1_0%] flex-col" aria-label="Customer chat">
        <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 pt-4 sm:px-7">
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              type="button"
              onClick={toggleSidebar}
              className={cn(ICON_BTN, "-ml-2")}
              aria-label={(mdUp ? !sidebarCollapsed : mobileSidebar) ? "Hide customers" : "Show customers"}
              aria-expanded={mdUp ? !sidebarCollapsed : mobileSidebar}
            >
              <PanelLeft className="size-[18px]" />
            </button>
            <Wordmark />
          </div>
          <div className="flex items-center gap-1.5">
            <span className="eyebrow hidden text-muted-foreground 2xl:inline">Chatting as</span>
            <span
              className="max-w-[9rem] truncate rounded-full border bg-card px-3 py-1 text-sm font-semibold"
              title="The customer you are chatting as"
            >
              <span className="sr-only">Chatting as </span>
              {hostName ?? "…"}
            </span>
            <button
              type="button"
              onClick={() => void newCustomer()}
              className={PILL_BTN}
              title="Start a second customer to show answers being reused"
            >
              <UserPlus className="size-3.5" aria-hidden="true" />
              <span className="max-sm:sr-only">New customer</span>
            </button>
            <ThemeMenu />
            <button
              type="button"
              onClick={toggleBackstage}
              aria-expanded={backstageVisible}
              aria-label={backstageVisible ? "Hide backstage" : "Show backstage"}
              title={backstageVisible ? "Hide backstage" : "Show backstage"}
              className={cn(ICON_BTN, "relative")}
            >
              <PanelRight className="size-[18px]" />
              {!backstageVisible && (bs.attention || waiting > 0) && (
                <span
                  aria-hidden="true"
                  className={cn(
                    "absolute right-0.5 top-0.5 min-w-4 rounded-full bg-coral px-1 font-mono text-[9px] leading-4 text-white",
                    bs.attention && "animate-ping-dot",
                  )}
                >
                  {waiting || ""}
                </span>
              )}
            </button>
          </div>
        </header>

        <AnimatePresence>
          {!online && (
            <motion.div
              role="status"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              className="mx-4 mt-3 overflow-hidden rounded-xl bg-marigold-soft text-xs text-marigold-fg sm:mx-7"
            >
              <div className="flex items-center justify-center gap-2 px-4 py-1.5">
                <WifiOff className="size-3.5" aria-hidden="true" /> You're offline. Sending is paused until the
                connection returns.
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {view === "chat" ? (
          <div className={cn("px-4 pb-1 short:hidden sm:px-7", hasMessages ? "pt-3" : "pt-5")}>
            <span className="eyebrow text-muted-foreground">Front of house</span>
            {/* the tagline shrinks once a conversation needs the room */}
            <h1
              className={cn(
                "font-display leading-[1.12] tracking-[-0.01em] transition-[font-size] duration-300",
                hasMessages ? "mt-1.5 text-[clamp(19px,1.7vw,24px)]" : "mt-2 text-[clamp(24px,2.6vw,34px)]",
              )}
            >
              Doesn't know? It{" "}
              <em className="bg-[linear-gradient(transparent_62%,var(--color-marigold-soft)_62%)] not-italic text-coral">
                asks the vendor
              </em>
              ,<br className="max-sm:hidden" /> then never has to ask again.
            </h1>
          </div>
        ) : (
          <div className="px-4 pt-4 sm:px-7">
            <button
              type="button"
              onClick={() => setView("chat")}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="size-4" aria-hidden="true" /> Back to chat
            </button>
          </div>
        )}

        <div
          ref={scrollRef}
          onScroll={onScroll}
          className="min-h-0 flex-1 overflow-y-auto"
        >
          {view === "about" ? (
            <About />
          ) : (
            <div ref={contentRef} className="px-4 py-4 sm:px-7">
              {chatBody}
            </div>
          )}
        </div>

        {/* jump to latest: appears when the reader scrolled up */}
        <AnimatePresence>
          {view === "chat" && hasMessages && !stick && (
            <motion.button
              type="button"
              initial={{ opacity: 0, y: 8, scale: 0.9, x: "-50%" }}
              animate={{ opacity: 1, y: 0, scale: 1, x: "-50%" }}
              exit={{ opacity: 0, y: 8, scale: 0.9, x: "-50%" }}
              transition={{ type: "spring", stiffness: 400, damping: 28 }}
              onClick={() => scrollToBottom("smooth")}
              aria-label="Scroll to latest message"
              className="absolute bottom-40 left-1/2 z-10 grid size-9 place-items-center rounded-full border bg-card text-muted-foreground pop-shadow hover:text-foreground"
            >
              <ArrowDown className="size-4" />
            </motion.button>
          )}
        </AnimatePresence>

        {view === "chat" && (
          <div className="border-t border-border/50 bg-[linear-gradient(transparent,var(--bg)_30%)] px-4 pb-4 pt-2.5 sm:px-7 sm:pb-5">
            {hasMessages && (
              <div
                role="group"
                aria-label="Suggested questions"
                className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-2.5 [scrollbar-width:none] sm:-mx-7 sm:px-7"
              >
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s.text}
                    type="button"
                    className="chip shrink-0 whitespace-nowrap text-[12.5px]"
                    disabled={!canSend || session.busy}
                    onClick={() => void ask(s.text)}
                  >
                    {s.text}
                  </button>
                ))}
              </div>
            )}
            <Composer
              onSubmit={(v) => void ask(v)}
              onStop={session.stop}
              busy={session.busy}
              disabled={!canSend}
              autoFocus={wide}
            />
            <p className="mt-2 text-center text-[11px] text-muted-foreground">
              Vendors, customers and facts are fictional demo data ·{" "}
              <button type="button" onClick={() => setView("about")} className="underline hover:text-foreground">
                About
              </button>
            </p>
          </div>
        )}
      </main>

      {/* ============ BACKSTAGE: what the system knows, asks, learns ============ */}
      {wide ? (
        !backCollapsed && (
          <div id="backstage" className="curtain relative z-10 flex min-h-0 min-w-0 flex-[54_1_0%] flex-col">
            {backstage}
          </div>
        )
      ) : (
        <AnimatePresence>
          {drawer && (
            <>
              <motion.div
                key="scrim"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
                className="fixed inset-0 z-40 bg-black/55"
                onClick={() => setDrawer(false)}
              />
              <motion.div
                key="drawer"
                id="backstage"
                ref={drawerRef}
                role="dialog"
                aria-modal="true"
                aria-label="Backstage"
                tabIndex={-1}
                initial={{ x: "100%" }}
                animate={{ x: 0 }}
                exit={{ x: "100%" }}
                transition={{ type: "spring", stiffness: 380, damping: 38 }}
                className="fixed inset-y-0 right-0 z-50 flex w-full flex-col outline-none sm:w-[min(92vw,640px)] sm:shadow-[-20px_0_60px_-20px_#000]"
              >
                {backstage}
              </motion.div>
            </>
          )}
        </AnimatePresence>
      )}

      <ConfirmDialog
        open={!!pendingDelete}
        title={pendingDelete && pendingDelete.ids.length > 1 ? "Delete customers?" : "Delete customer?"}
        message={
          pendingDelete ? `${pendingDelete.label} and their conversation will be removed. This can't be undone.` : ""
        }
        confirmLabel="Delete"
        onConfirm={confirmDelete}
        onCancel={cancelDelete}
      />

      <div aria-live="polite" role="status" className="sr-only">
        {toast?.msg}
      </div>
      <AnimatePresence>
        {toast && <Toast key={toast.id} message={toast.msg} onDismiss={dismissToast} />}
      </AnimatePresence>
    </div>
  );
}
