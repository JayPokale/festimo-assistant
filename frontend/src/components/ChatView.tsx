import { useMemo } from "react";
import { RefreshCw, X } from "lucide-react";
import type { Message } from "@/lib/api";
import type { Failed, LiveTurn } from "@/lib/session";
import { AnswerCard } from "@/components/AnswerCard";
import { UserMessage } from "@/components/UserMessage";
import { StreamingAnswer } from "@/components/StreamingAnswer";
import { ChatSkeleton } from "@/components/Skeleton";
import { Home } from "@/components/Home";

/** The conversation column: stored messages, the live turn, a failed send. */
export function ChatView({
  messages,
  loading,
  live,
  failed,
  busy,
  hostName,
  disabled,
  onSend,
  onDismissFailed,
}: {
  messages: Message[];
  loading: boolean;
  live: LiveTurn | null;
  failed: Failed | null;
  busy: boolean;
  hostName?: string;
  disabled?: boolean;
  onSend: (text: string) => void;
  onDismissFailed: () => void;
}) {
  // pending questions that a later `update` (same gap_id) already answered
  const answered = useMemo(() => {
    const s = new Set<number>();
    for (const m of messages) if (m.meta?.kind === "update" && m.meta.gap_id != null) s.add(m.meta.gap_id);
    return s;
  }, [messages]);

  if (loading && !messages.length) return <ChatSkeleton />;
  if (!messages.length && !live && !failed) return <Home hostName={hostName} onPick={onSend} disabled={disabled} />;

  return (
    <div role="log" aria-label="Conversation" aria-relevant="additions" className="flex flex-col gap-3.5">
      {messages.map((m) =>
        m.role === "host" ? (
          <UserMessage key={m.id} text={m.text} at={m.created_at} />
        ) : (
          <AnswerCard
            key={m.id}
            message={m}
            answered={m.meta?.kind === "pending" && m.meta.gap_id != null && answered.has(m.meta.gap_id)}
            busy={busy || !!disabled}
            onAction={onSend}
          />
        ),
      )}
      {live && !live.hostStored && <UserMessage text={live.text} pending />}
      {live && <StreamingAnswer live={live} />}
      {failed && (
        <div
          role="alert"
          className="flex max-w-[min(86%,640px)] flex-wrap items-center gap-3 self-start rounded-[4px_18px_18px_18px] border border-destructive/40 bg-coral-soft px-4 py-3 text-sm text-coral-fg"
        >
          <span className="min-w-0 flex-1">
            Couldn't get an answer: {failed.error}. Is the backend running?
          </span>
          <button
            type="button"
            onClick={() => onSend(failed.text)}
            disabled={busy || disabled}
            className="inline-flex items-center gap-1.5 rounded-lg border border-current/40 px-2.5 py-1 text-xs font-medium hover:bg-coral/10 disabled:opacity-50"
          >
            <RefreshCw aria-hidden="true" className="size-3" /> Try again
          </button>
          <button
            type="button"
            onClick={onDismissFailed}
            aria-label="Dismiss error"
            className="grid size-6 place-items-center rounded hover:bg-coral/10"
          >
            <X aria-hidden="true" className="size-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
