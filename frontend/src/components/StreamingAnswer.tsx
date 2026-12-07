import { Loader2 } from "lucide-react";
import type { LiveTurn } from "@/lib/session";
import { ActivityTrail } from "@/components/ActivityTrail";
import { Markdown } from "@/components/Markdown";

const BUBBLE = "w-fit max-w-[min(86%,640px)] self-start rounded-[4px_18px_18px_18px] border bg-card px-4 py-3 card-shadow";

function TypingDots() {
  return (
    <div className="flex w-fit gap-[5px] self-start rounded-[4px_18px_18px_18px] border bg-card px-4 py-3.5">
      <span className="sr-only">The assistant is working on it</span>
      {[0, 150, 300].map((d) => (
        <i
          key={d}
          aria-hidden="true"
          className="size-[7px] animate-bounce-dot rounded-full bg-muted-foreground"
          style={{ animationDelay: `${d}ms` }}
        />
      ))}
    </div>
  );
}

/** The in-flight answer as a visible PROCESS, not a fake final answer:
 *  typing dots -> the live pipeline (status events) -> the streaming draft under
 *  the current stage. The stored `final` message replaces all of it. */
export function StreamingAnswer({ live }: { live: LiveTurn }) {
  const { steps, draft, meta } = live;
  if (!draft) {
    if (!steps.length) return <TypingDots />;
    return (
      <div aria-busy="true" className={BUBBLE}>
        <p className="eyebrow mb-2.5 flex items-center gap-1.5 text-muted-foreground">
          <Loader2 className="size-3 animate-spin text-brand" aria-hidden="true" />
          Working it out
        </p>
        <ActivityTrail steps={steps} live />
      </div>
    );
  }
  const stage = steps[steps.length - 1];
  return (
    <div className={`streaming ${BUBBLE}`} aria-busy="true">
      {(stage || meta?.route) && (
        <p className="eyebrow mb-2 flex items-center gap-1.5 text-muted-foreground">
          <Loader2 className="size-3 animate-spin text-brand" aria-hidden="true" />
          {stage && <span className="shimmer-text">{stage.stage}</span>}
          {meta?.route && <span className="ml-auto pl-3">{meta.route.replace(/_/g, " ")}</span>}
        </p>
      )}
      <Markdown text={draft} className="text-[15px] leading-normal" />
    </div>
  );
}
