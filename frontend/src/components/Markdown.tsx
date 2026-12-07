import { lazy, Suspense } from "react";
import { cn } from "@/lib/utils";

// The markdown pipeline (remark/micromark) is the heaviest part of the bundle;
// splitting it keeps the first paint light. Until the chunk lands (one tick on a
// warm cache) the raw text shows preformatted, so nothing flashes empty.
const Renderer = lazy(() => import("@/components/MarkdownRenderer"));

export function Markdown({ text, className }: { text: string; className?: string }) {
  return (
    <Suspense
      fallback={<div className={cn("prose-chat whitespace-pre-wrap", className)}>{text}</div>}
    >
      <Renderer text={text} className={className} />
    </Suspense>
  );
}
