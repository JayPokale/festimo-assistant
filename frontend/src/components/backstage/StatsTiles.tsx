import { memo, useEffect, useRef, useState } from "react";
import type { Stats } from "@/lib/api";
import { cn } from "@/lib/utils";

const TILES: { key: keyof Stats; label: string }[] = [
  { key: "answered_pct", label: "Answered from memory" },
  { key: "learned", label: "Facts learned from humans" },
  { key: "open", label: "Questions out to humans" },
  { key: "saved", label: "Vendor pings avoided" },
];

const EMPTY = "–";

function value(stats: Stats | null, key: keyof Stats): string {
  const v = stats?.[key];
  if (v == null) return EMPTY;
  return key === "answered_pct" ? `${v}%` : String(v);
}

/** One number; it "bumps" when it changes (not on first load). */
function Tile({ label, val, delay }: { label: string; val: string; delay: number }) {
  const prev = useRef(val);
  const [bump, setBump] = useState(0);
  useEffect(() => {
    if (prev.current === val) return;
    if (prev.current !== EMPTY) setBump((b) => b + 1);
    prev.current = val;
  }, [val]);

  return (
    <div
      className="flex animate-rise flex-col-reverse rounded-xl border border-bs-line bg-bs-2 px-3.5 py-3"
      style={{ animationDelay: `${delay}ms` }}
    >
      <dt className="mt-2 font-mono text-[9.5px] font-medium uppercase leading-[1.3] tracking-[0.08em] text-bs-mute">
        {label}
      </dt>
      <dd key={bump} className={cn("font-display text-[28px] leading-none text-marigold", bump > 0 && "animate-bump")}>
        {val}
      </dd>
    </div>
  );
}

export const StatsTiles = memo(function StatsTiles({ stats }: { stats: Stats | null }) {
  return (
    <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
      {TILES.map((t, i) => (
        <Tile key={t.key} label={t.label} val={value(stats, t.key)} delay={i * 60} />
      ))}
    </dl>
  );
});
