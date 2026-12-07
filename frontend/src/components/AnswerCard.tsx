import { memo } from "react";
import { ChevronRight, Check } from "lucide-react";
import type { Message } from "@/lib/api";
import { badgeFor, provenanceParts, type BadgeSpec, type BadgeTone } from "@/lib/format";
import { cn, formatTime, fullDate } from "@/lib/utils";
import { Markdown } from "@/components/Markdown";
import { CopyButton } from "@/components/CopyButton";
import { ActivityTrail } from "@/components/ActivityTrail";

const TONE: Record<BadgeTone, string> = {
  fact: "bg-sage-soft text-sage-fg",
  learned: "bg-marigold-soft text-marigold-fg",
  pending: "bg-coral-soft text-coral-fg",
  update: "bg-marigold text-ink",
  faq: "bg-sky-soft text-sky-fg",
  stale: "bg-sky-soft text-sky-fg",
  plain: "bg-plain-soft text-foreground-2",
  error: "bg-coral-soft text-coral-fg",
};

export function MessageBadge({ badge }: { badge: BadgeSpec }) {
  const Icon = badge.icon;
  return (
    <span
      className={cn(
        "mb-2 inline-flex items-center gap-1.5 rounded-full px-2 py-[5px] font-mono text-[9.5px] font-medium uppercase leading-none tracking-[0.1em]",
        TONE[badge.tone],
      )}
    >
      {badge.tone === "pending" ? (
        <span aria-hidden="true" className="size-1.5 animate-pulse-soft rounded-full bg-current" />
      ) : Icon ? (
        <Icon aria-hidden="true" className="size-3" />
      ) : null}
      {badge.label}
    </span>
  );
}

/** One bot message: badge (by meta.kind), Markdown body, provenance line,
 *  quick-reply chips, and the collapsible "How I answered" trace. */
export const AnswerCard = memo(function AnswerCard({
  message,
  answered,
  busy,
  onAction,
}: {
  message: Message;
  /** a later `update` with the same gap_id exists: show "Answered below" */
  answered: boolean;
  busy: boolean;
  onAction: (text: string) => void;
}) {
  const meta = message.meta ?? {};
  const badge = badgeFor(meta, answered);
  const p = meta.provenance;
  const prov = p ? provenanceParts(p) : null;
  const time = formatTime(message.created_at);

  return (
    <article
      className={cn(
        "group/answer relative w-fit min-w-[min(260px,80%)] max-w-[min(80%,640px)] animate-rise self-start rounded-[4px_18px_18px_18px] border bg-card px-4 py-3 card-shadow",
        meta.kind === "update" &&
          "animate-glow border-marigold shadow-[0_0_0_4px_var(--color-marigold-soft),0_10px_24px_-14px_#b9831e]",
        meta.kind === "error" && "border-coral/40",
      )}
    >
      {badge && <MessageBadge badge={badge} />}
      <Markdown text={message.text} className="text-[15px] leading-normal" />

      {prov && p && (
        <p className="mt-2 font-mono text-[10.5px] leading-[1.45] text-muted-foreground">
          <Check aria-hidden="true" className="mr-1 inline size-3 -translate-y-px text-sage-fg" strokeWidth={3} />
          {prov.url ? (
            <a
              href={prov.url}
              target="_blank"
              rel="noopener noreferrer"
              className="underline decoration-dotted underline-offset-2 hover:text-coral-fg"
            >
              {prov.who} · {prov.rest[0]}
            </a>
          ) : (
            prov.who
          )}
          {prov.rest.map((r, i) =>
            prov.url && i === 0 ? null : (
              <span key={i}>
                {" · "}
                {i === prov.timeIndex && p.at != null ? <time title={fullDate(p.at)}>{r}</time> : r}
              </span>
            ),
          )}
        </p>
      )}

      {meta.actions && meta.actions.length > 0 && (
        <div className="mt-2.5 flex flex-wrap gap-1.5" role="group" aria-label="Quick replies">
          {meta.actions.map((a, i) => (
            <button key={i} type="button" className="chip" disabled={busy} onClick={() => onAction(a.text)}>
              {a.label}
            </button>
          ))}
        </div>
      )}

      {meta.trace && meta.trace.length > 0 && (
        <details className="group/trace mt-2.5 border-t border-dashed pt-2">
          <summary className="eyebrow inline-flex list-none items-center gap-1 rounded text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden="true" className="size-3 transition-transform group-open/trace:rotate-90" />
            How I answered
          </summary>
          <ActivityTrail
            steps={meta.trace.map(([stage, detail]) => ({ stage, detail }))}
            className="mt-2.5"
          />
        </details>
      )}

      {/* time + copy sit beside the bubble, revealed on hover / keyboard focus */}
      <div className="absolute bottom-0 left-full ml-1 flex flex-col items-start gap-0.5 text-[10px] text-muted-foreground opacity-0 transition-opacity focus-within:opacity-100 group-hover/answer:opacity-100">
        <CopyButton text={message.text} label="Copy answer" />
        {time && (
          <time className="whitespace-nowrap pl-1" title={fullDate(message.created_at)}>
            {time}
          </time>
        )}
      </div>
    </article>
  );
});
