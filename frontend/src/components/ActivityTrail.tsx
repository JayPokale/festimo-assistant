import { cn } from "@/lib/utils";

export interface TrailStep {
  stage: string;
  detail?: string;
}

const label = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Numbered pipeline steps. `live`: the streaming `status` events, newest step
 *  pulsing. Static: the stored `meta.trace`, shown under "How I answered". */
export function ActivityTrail({
  steps,
  live = false,
  className,
}: {
  steps: TrailStep[];
  live?: boolean;
  className?: string;
}) {
  if (!steps.length) return null;
  return (
    <ol className={cn("flex flex-col", className)}>
      {steps.map((step, i) => {
        const active = live && i === steps.length - 1;
        return (
          <li key={`${step.stage}-${i}`} className="relative flex animate-step-in gap-2.5 pb-1.5 last:pb-0">
            {i < steps.length - 1 && (
              <span aria-hidden="true" className="absolute bottom-0 left-[8px] top-[19px] w-px bg-border" />
            )}
            <span
              className={cn(
                "relative mt-px grid size-[17px] shrink-0 place-items-center rounded-full font-mono text-[9px] leading-none",
                active ? "bg-brand text-brand-fg" : "bg-foreground text-background",
              )}
            >
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute inset-0 rounded-full bg-brand/40 motion-reduce:hidden"
                  style={{ animation: "pulse-ring 1.6s ease-out infinite" }}
                />
              )}
              <span className="relative">{i + 1}</span>
            </span>
            <p className="min-w-0 flex-1 break-words font-mono text-[11px] leading-[1.6] text-foreground-2">
              <span className={active ? "shimmer-text font-medium" : "font-medium text-foreground"}>
                {label(step.stage)}
              </span>
              {step.detail ? <span className="text-muted-foreground"> · {step.detail}</span> : null}
            </p>
          </li>
        );
      })}
    </ol>
  );
}
