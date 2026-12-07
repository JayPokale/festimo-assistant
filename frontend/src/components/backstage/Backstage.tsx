import { useRef, type KeyboardEvent } from "react";
import { FastForward, RotateCcw, X } from "lucide-react";
import type { BackstageApi, Tab } from "@/lib/backstage";
import { useNow, useTwoClick } from "@/lib/hooks";
import { cn } from "@/lib/utils";
import { RowsSkeleton } from "@/components/Skeleton";
import { StatsTiles } from "./StatsTiles";
import { VendorInbox } from "./VendorInbox";
import { VendorDetails } from "./VendorDetails";
import { Knowledge } from "./Knowledge";
import { GapsReview } from "./GapsReview";
import { ActivityLog } from "./ActivityLog";
import { Empty } from "./ui";

const TABS: { id: Tab; label: string }[] = [
  { id: "inbox", label: "Vendor inbox" },
  { id: "details", label: "Vendor details" },
  { id: "facts", label: "Knowledge" },
  { id: "gaps", label: "Gaps & review" },
  { id: "activity", label: "Activity" },
];

const GHOST =
  "inline-flex items-center gap-1.5 rounded-full border border-bs-line px-3 py-1.5 text-[13px] text-bs-text hover:border-marigold hover:text-marigold";

/** The rag-chatbot stack this demo runs on, from /api/state `backends`. */
const STACK_ORDER = ["sql", "qdrant", "redis", "embedder", "reranker", "nli"];
const STACK_NAME: Record<string, string> = {
  qdrant: "Qdrant", redis: "Redis", embedder: "embedder", reranker: "reranker", nli: "NLI",
};
const SQL_NAME: Record<string, string> = { sqlite: "SQLite", postgres: "Postgres", postgresql: "Postgres" };
const rank = (k: string) => {
  const i = STACK_ORDER.indexOf(k);
  return i < 0 ? STACK_ORDER.length : i;
};

/** "Qdrant embedded", "Redis memory", "SQLite": the component name plus its mode. */
function stackItem(k: string, v: unknown): string {
  const val = typeof v === "object" ? JSON.stringify(v) : String(v);
  if (k === "sql") return SQL_NAME[val.toLowerCase()] ?? val;
  const name = STACK_NAME[k] ?? k;
  return val.toLowerCase().includes(name.toLowerCase()) ? val : `${name} ${val}`;
}

function StackLine({ backends, chunks }: { backends?: Record<string, unknown>; chunks?: number }) {
  const entries = Object.entries(backends ?? {})
    .filter(([, v]) => v != null && v !== "" && v !== false)
    .sort(([a], [b]) => rank(a) - rank(b));
  if (!entries.length && chunks == null) return null;
  return (
    <p className="mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-1 font-mono text-[10px] leading-snug text-bs-mute">
      <span className="eyebrow mr-0.5 text-[9px] text-bs-mute/80">rag-chatbot stack</span>
      {entries.map(([k, v], i) => (
        <span key={k} title={`${k}: ${String(v)}`}>
          {i > 0 && <span aria-hidden="true">· </span>}
          {stackItem(k, v)}
        </span>
      ))}
      {chunks != null && (
        <span>
          {entries.length > 0 && <span aria-hidden="true">· </span>}
          {chunks.toLocaleString()} chunks
        </span>
      )}
    </p>
  );
}

function LiveDot({ online }: { online: boolean | null }) {
  return (
    <span
      role="status"
      className="mr-1 inline-flex items-center gap-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-bs-mute"
    >
      <i
        aria-hidden="true"
        className={cn(
          "size-[7px] rounded-full",
          online ? "animate-ping-dot bg-[#58c98c]" : online === false ? "bg-coral" : "bg-bs-mute",
        )}
      />
      {online ? "live" : online === false ? "offline" : "connecting"}
    </span>
  );
}

/** Backstage: what the assistant knows, asks and learns, live. Always dark. */
export function Backstage({
  bs,
  onReset,
  onClose,
}: {
  bs: BackstageApi;
  onReset: () => Promise<void>;
  /** present when shown as a drawer (narrow screens) */
  onClose?: () => void;
}) {
  const now = useNow(30_000);
  const reset = useTwoClick(3000);
  const tabRefs = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});
  const { state, tab } = bs;

  const badge: Partial<Record<Tab, number>> = { inbox: bs.counts.inbox, gaps: bs.counts.review };

  const onTabKey = (e: KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.id === tab);
    let next = -1;
    if (e.key === "ArrowRight") next = (i + 1) % TABS.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = TABS.length - 1;
    if (next < 0) return;
    e.preventDefault();
    bs.setTab(TABS[next].id);
    tabRefs.current[TABS[next].id]?.focus();
  };

  let pane;
  if (!state) {
    pane = bs.online === false ? (
      <Empty>Can't reach the Festimo backend. Retrying every couple of seconds…</Empty>
    ) : (
      <RowsSkeleton />
    );
  } else if (tab === "inbox") {
    pane = (
      <VendorInbox
        state={state}
        vendorId={bs.vendorId}
        setVendorId={bs.setVendorId}
        items={bs.vendorId != null ? bs.inbox[bs.vendorId] : undefined}
        drafts={bs.drafts}
        setDraft={bs.setDraft}
        onAnswer={bs.answer}
        now={now}
      />
    );
  } else if (tab === "details") {
    pane = (
      <VendorDetails
        state={state}
        vendorId={bs.vendorId}
        setVendorId={bs.setVendorId}
        data={bs.vendorId != null ? bs.details[bs.vendorId] : undefined}
        drafts={bs.drafts}
        setDraft={bs.setDraft}
        clearDrafts={bs.clearDrafts}
        onAdd={bs.addDetail}
        onUpdate={bs.updateDetail}
        onRetract={bs.retractDetail}
        now={now}
      />
    );
  } else if (tab === "facts") {
    pane = <Knowledge state={state} fresh={bs.fresh} now={now} />;
  } else if (tab === "gaps") {
    pane = (
      <GapsReview
        state={state}
        drafts={bs.drafts}
        setDraft={bs.setDraft}
        onReview={bs.review}
        onOpsAnswer={bs.opsAnswer}
        now={now}
      />
    );
  } else {
    pane = <ActivityLog events={state.events} seen={bs.seenEvents} now={now} />;
  }

  return (
    <section
      ref={bs.rootRef}
      aria-label="Backstage"
      className="backstage backstage-grid relative flex h-full min-h-0 flex-col text-bs-text"
    >
      <header className="px-4 pt-5 sm:px-[26px]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <span className="eyebrow text-marigold">Backstage</span>
            <p className="mt-1.5 font-display text-xl leading-tight">What the assistant knows, asks &amp; learns, live</p>
          </div>
          <div className="flex items-center gap-2">
            <LiveDot online={bs.online} />
            <button
              type="button"
              onClick={() => void bs.advance()}
              title="Simulate time passing: reminders, expiry, stale facts"
              className={GHOST}
            >
              <FastForward className="size-3.5" aria-hidden="true" /> +24h
            </button>
            <button
              type="button"
              onClick={() => reset.click(() => void onReset())}
              title="Reset demo data"
              className={cn(GHOST, reset.armed && "border-coral bg-coral/15 text-bs-warn hover:border-coral hover:text-bs-warn")}
            >
              <RotateCcw className="size-3.5" aria-hidden="true" />
              <span aria-live="polite">{reset.armed ? "Sure? click again" : "Reset"}</span>
            </button>
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                aria-label="Close backstage"
                className="grid size-8 place-items-center rounded-full border border-bs-line text-bs-text hover:border-marigold hover:text-marigold"
              >
                <X className="size-4" />
              </button>
            )}
          </div>
        </div>
        <StackLine backends={state?.backends} chunks={state?.indexed_chunks} />
      </header>

      <div className="px-4 pt-4 sm:px-[26px]">
        <StatsTiles stats={bs.stats} />
      </div>

      <div
        role="tablist"
        aria-label="Backstage views"
        onKeyDown={onTabKey}
        className="mt-3.5 flex gap-0.5 overflow-x-auto border-b border-bs-line px-4 [scrollbar-width:none] sm:px-[26px]"
      >
        {TABS.map((t) => {
          const on = t.id === tab;
          const n = badge[t.id] ?? 0;
          return (
            <button
              key={t.id}
              ref={(el) => {
                tabRefs.current[t.id] = el;
              }}
              type="button"
              role="tab"
              id={`tab-${t.id}`}
              aria-selected={on}
              aria-controls={on ? `pane-${t.id}` : undefined}
              tabIndex={on ? 0 : -1}
              onClick={() => bs.setTab(t.id)}
              className={cn(
                "-mb-px inline-flex items-center whitespace-nowrap border-b-2 px-3 pb-3 pt-2.5 font-mono text-[11px] font-medium uppercase leading-none tracking-[0.08em]",
                on ? "border-marigold text-bs-text" : "border-transparent text-bs-mute hover:text-bs-text",
              )}
            >
              {t.label}
              {n > 0 && (
                <b className="ml-1.5 inline-grid h-[18px] min-w-[18px] place-items-center rounded-full bg-coral px-[5px] text-[9.5px] text-white">
                  {n}
                  <span className="sr-only"> waiting</span>
                </b>
              )}
            </button>
          );
        })}
      </div>

      <div
        key={tab}
        role="tabpanel"
        id={`pane-${tab}`}
        aria-labelledby={`tab-${tab}`}
        tabIndex={0}
        className="min-h-0 flex-1 animate-fade-in overflow-y-auto px-4 pb-7 pt-4 sm:px-[26px]"
      >
        {pane}
      </div>
    </section>
  );
}
