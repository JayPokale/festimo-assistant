import { useRef, useState, type KeyboardEvent } from "react";
import { Square } from "lucide-react";
import { useMediaQuery } from "@/lib/hooks";
import { cn } from "@/lib/utils";

const MAX_CHARS = 800;
export const COMPOSER_ID = "composer-input";

/** Message box: Enter sends, Shift+Enter breaks the line, grows with the text.
 *  While an answer streams, Send becomes Stop (stops waiting; the server still
 *  stores the answer and polling shows it). */
export function Composer({
  onSubmit,
  onStop,
  busy,
  disabled,
  autoFocus,
}: {
  onSubmit: (value: string) => void;
  onStop?: () => void;
  busy: boolean;
  /** offline / no customer yet: visible but can't send */
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const [value, setValue] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  const narrow = useMediaQuery("(max-width: 480px)");

  const autosize = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
    el.style.overflowY = el.scrollHeight > 160 ? "auto" : "hidden";
  };

  const send = () => {
    const v = value.trim();
    if (!v || busy || disabled) return;
    onSubmit(v);
    setValue("");
    if (ref.current) {
      ref.current.style.height = "auto";
      ref.current.style.overflowY = "hidden";
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  const canSend = !busy && !disabled && value.trim().length > 0;
  const nearLimit = value.length > MAX_CHARS * 0.9;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
      className={cn(
        "flex items-end gap-2 rounded-[26px] border-[1.5px] border-foreground bg-card py-[5px] pl-[18px] pr-[5px]",
        "shadow-[4px_4px_0_var(--color-foreground)] transition-[box-shadow,border-color] duration-150",
        "focus-within:border-brand focus-within:shadow-[4px_4px_0_var(--color-brand)]",
        disabled && "opacity-60",
      )}
    >
      <label htmlFor={COMPOSER_ID} className="sr-only">
        Message the assistant
      </label>
      <textarea
        id={COMPOSER_ID}
        ref={ref}
        rows={1}
        value={value}
        autoFocus={autoFocus}
        disabled={disabled}
        maxLength={MAX_CHARS}
        onChange={(e) => {
          setValue(e.target.value.slice(0, MAX_CHARS));
          autosize();
        }}
        onKeyDown={onKey}
        placeholder={
          disabled
            ? narrow ? "Waiting to connect…" : "Waiting for the assistant to come online…"
            : narrow ? "Ask about a vendor…" : "Ask about a vendor, a delivery area, a date…"
        }
        className="block max-h-[160px] min-h-10 min-w-0 flex-1 resize-none overflow-y-hidden bg-transparent py-2 text-[15px] leading-6 text-foreground outline-none placeholder:text-muted-foreground focus-visible:outline-none disabled:cursor-not-allowed"
      />
      {nearLimit && (
        <span
          aria-live="polite"
          className={cn(
            "self-center font-mono text-[10px]",
            value.length >= MAX_CHARS ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {value.length}/{MAX_CHARS}
        </span>
      )}
      {busy ? (
        <button
          type="button"
          onClick={onStop}
          title="Stop waiting for this answer"
          className="inline-flex h-10 shrink-0 items-center gap-2 rounded-full bg-foreground px-4 font-semibold text-background hover:bg-brand sm:px-[18px]"
        >
          <Square aria-hidden="true" className="size-3 fill-current" /> <span className="max-sm:sr-only">Stop</span>
        </button>
      ) : (
        <button
          type="submit"
          disabled={!canSend}
          className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-foreground px-4 font-semibold text-background hover:bg-brand disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-foreground sm:px-[18px]"
        >
          <span className="max-sm:sr-only">Send</span> <span aria-hidden="true">→</span>
        </button>
      )}
    </form>
  );
}
