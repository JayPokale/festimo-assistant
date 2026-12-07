import { cn } from "@/lib/utils";

/** The Festimo four-point star (also the favicon). */
export function Sparkle({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className={className}>
      <path
        d="M16 1.5c1.1 8.6 5.4 12.9 14 14-8.6 1.1-12.9 5.4-14 14-1.1-8.6-5.4-12.9-14-14 8.6-1.1 12.9-5.4 14-14Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function Wordmark({ className, tag = true }: { className?: string; tag?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <Sparkle className="size-[18px] shrink-0 animate-spin-slow text-coral" />
      <span className="font-display text-[26px] leading-none tracking-[-0.01em]">festimo</span>
      {tag && (
        <span className="rounded-full border border-coral px-2 py-1 max-sm:hidden font-mono text-[10px] font-medium uppercase leading-none tracking-[0.12em] text-coral-fg">
          assistant
        </span>
      )}
    </span>
  );
}
