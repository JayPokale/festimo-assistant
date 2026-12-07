import { cn, formatTime } from "@/lib/utils";

/** The customer's (host's) message: coral bubble on the right. `pending` = sent,
 *  not yet stored by the server. Time shows on hover/focus. */
export function UserMessage({ text, at, pending }: { text: string; at?: number; pending?: boolean }) {
  const time = formatTime(at);
  return (
    <div className="group flex max-w-[min(86%,560px)] animate-rise flex-col items-end self-end">
      <p
        className={cn(
          "whitespace-pre-wrap break-words rounded-[18px_18px_4px_18px] bg-host px-[15px] py-2.5 text-[15px] leading-normal text-white shadow-[0_6px_16px_-10px_var(--color-coral)]",
          pending && "opacity-80",
        )}
      >
        <span className="sr-only">Customer: </span>
        {text}
      </p>
      {time && (
        <time className="mt-1 pr-1 text-[10px] text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100">
          {time}
        </time>
      )}
    </div>
  );
}
