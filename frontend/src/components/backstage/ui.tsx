import type { ButtonHTMLAttributes, ReactNode } from "react";
import type { Vendor } from "@/lib/api";
import { LEARNED_SOURCES, sourceLabel, statusLabel } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Shared input look for backstage forms. */
export const FIELD =
  "w-full rounded-[10px] border border-bs-line bg-bs px-[11px] py-2 text-sm text-bs-text outline-none placeholder:text-bs-mute/80 focus:border-marigold";

export function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <h3 className="mb-2.5 mt-5 flex items-center gap-2 font-mono text-[10px] font-medium uppercase leading-none tracking-[0.14em] text-bs-mute after:h-px after:flex-1 after:bg-bs-line after:content-[''] first:mt-0.5">
      {children}
    </h3>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-4 italic text-bs-mute">{children}</p>;
}

const PILL: Record<string, string> = {
  sent: "bg-marigold/15 text-marigold",
  reminded: "bg-marigold/15 text-marigold",
  clarifying: "bg-sky/20 text-bs-info",
  stale: "bg-sky/20 text-bs-info",
  in_review: "bg-coral/20 text-bs-warn",
  answered: "bg-sage/20 text-bs-ok",
  auto_resolved: "bg-sage/20 text-bs-ok",
  active: "bg-sage/20 text-bs-ok",
  yes: "bg-sage/20 text-bs-ok",
  no: "bg-coral/20 text-bs-warn",
  conditional: "bg-marigold/15 text-marigold",
  info: "bg-sky/20 text-bs-info",
};

/** Status (gap / fact) or answer pill. */
export function Pill({ status, label }: { status: string; label?: string }) {
  return (
    <span
      className={cn(
        "inline-block whitespace-nowrap rounded-full px-[7px] py-1 font-mono text-[9.5px] font-medium uppercase leading-none tracking-[0.08em]",
        PILL[status] ?? "bg-bs-3 text-bs-mute",
      )}
    >
      {label ?? statusLabel(status)}
    </span>
  );
}

/** Where a fact came from; runtime-learned sources glow marigold. */
export function SourceTag({ source }: { source: string }) {
  return (
    <span
      className={cn(
        "inline-block whitespace-nowrap rounded-[5px] border px-1.5 py-1 font-mono text-[9px] font-medium uppercase leading-none tracking-[0.06em]",
        LEARNED_SOURCES.has(source) ? "border-marigold text-marigold" : "border-bs-line text-bs-mute",
      )}
    >
      {sourceLabel(source)}
    </span>
  );
}

type Tone = "default" | "yes" | "no" | "primary" | "danger" | "ghost";

const TONES: Record<Tone, string> = {
  default: "border-bs-line bg-bs-3 text-bs-text hover:border-bs-text",
  yes: "border-sage bg-bs-3 text-bs-ok hover:bg-sage hover:text-white",
  no: "border-coral/55 bg-bs-3 text-bs-warn hover:bg-coral hover:text-white",
  primary: "border-marigold bg-marigold text-ink hover:border-[#ffc34f] hover:bg-[#ffc34f]",
  danger: "border-coral bg-coral text-white hover:bg-coral/85",
  ghost: "border-transparent bg-transparent text-bs-mute hover:text-bs-text",
};

export function Btn({
  tone = "default",
  size = "md",
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone; size?: "sm" | "md" }) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        "inline-flex items-center justify-center gap-1.5 rounded-[10px] border font-semibold disabled:cursor-not-allowed disabled:opacity-50",
        size === "sm" ? "px-2.5 py-1 text-xs" : "px-3 py-[7px] text-[13px]",
        TONES[tone],
        className,
      )}
    />
  );
}

/** Vendor switcher shared by the inbox and the details tab. */
export function VendorPicker({
  vendors,
  value,
  onChange,
}: {
  vendors: Vendor[];
  value: number | null;
  onChange: (id: number) => void;
}) {
  return (
    <div role="group" aria-label="Vendor" className="flex flex-wrap gap-1.5">
      {vendors.map((v) => {
        const on = v.id === value;
        return (
          <button
            key={v.id}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(v.id)}
            className={cn(
              "relative rounded-full border px-3 py-1.5 text-[13px]",
              on
                ? "border-marigold bg-marigold font-semibold text-ink"
                : "border-bs-line bg-bs-2 text-bs-text hover:border-bs-mute",
            )}
          >
            {v.name}
            {v.open > 0 && (
              <span className="absolute -right-1 -top-[7px] min-w-[17px] animate-pop rounded-full bg-coral px-1 text-center font-mono text-[9.5px] font-medium leading-[17px] text-white">
                {v.open}
                <span className="sr-only"> open question{v.open === 1 ? "" : "s"}</span>
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** "Viewing as vendor" heading block. */
export function VendorHead({ vendor, eyebrow, meta }: { vendor: Vendor; eyebrow: string; meta?: ReactNode }) {
  return (
    <div className="mb-1 mt-4 flex flex-wrap items-end justify-between gap-2.5">
      <div>
        <span className="eyebrow text-marigold">{eyebrow}</span>
        <h3 className="mt-1 font-display text-[22px] leading-tight">{vendor.name}</h3>
      </div>
      {meta && <div className="font-mono text-[10.5px] leading-relaxed text-bs-mute">{meta}</div>}
    </div>
  );
}

/** Inline error under a form (400 `detail` text, validation). */
export function FormError({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <p role="alert" className="mt-2 rounded-lg bg-coral/10 px-2.5 py-1.5 text-[13px] text-bs-warn">
      {children}
    </p>
  );
}
