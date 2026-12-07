import { useEffect, type RefObject } from "react";
import {
  AlarmClock, Bell, Brain, CornerUpLeft, Flag, Hourglass, Link2, Mail, MessageCircle, Pencil,
  Recycle, Send, Settings, Shield, Sparkles, TriangleAlert, CircleDot, type LucideIcon,
} from "lucide-react";
import type { EventRow } from "@/lib/api";
import { ago, cn, fullDate } from "@/lib/utils";
import { Empty, SectionTitle } from "./ui";

const ICON: Record<string, LucideIcon> = {
  ask: Send,
  dedup: Link2,
  reply: MessageCircle,
  publish: Brain,
  reuse: Recycle,
  review: Flag,
  clarify: CornerUpLeft,
  auto_resolve: Sparkles,
  notify: Bell,
  remind: AlarmClock,
  expire: Hourglass,
  email: Mail,
  error: TriangleAlert,
  system: Settings,
  guard: Shield,
  edit: Pencil,
};

const TONE: Record<string, string> = {
  publish: "border-marigold text-marigold",
  reuse: "border-sage text-bs-ok",
  auto_resolve: "border-sage text-bs-ok",
  dedup: "border-sage text-bs-ok",
  review: "border-coral text-bs-warn",
  error: "border-coral text-bs-warn",
  guard: "border-coral text-bs-warn",
  edit: "border-sky text-bs-info",
};

/** Live event log, newest first; only lines not seen before animate in. */
export function ActivityLog({
  events,
  seen,
  now,
}: {
  events: EventRow[];
  seen: RefObject<number>;
  now: number;
}) {
  const before = seen.current;
  useEffect(() => {
    if (events[0]) seen.current = Math.max(seen.current, events[0].id);
  }, [events, seen]);

  return (
    <>
      <SectionTitle>Live event log</SectionTitle>
      {events.length === 0 ? (
        <Empty>Nothing has happened yet.</Empty>
      ) : (
        <ol className="relative before:absolute before:bottom-1.5 before:left-[13px] before:top-1.5 before:w-px before:bg-bs-line">
          {events.map((e) => {
            const Icon = ICON[e.kind] ?? CircleDot;
            return (
              <li
                key={e.id}
                className={cn("grid grid-cols-[28px_1fr_auto] items-start gap-2.5 py-[7px]", e.id > before && "animate-rise")}
              >
                <span
                  className={cn(
                    "relative grid size-[27px] place-items-center rounded-full border border-bs-line bg-bs-3 text-bs-soft",
                    TONE[e.kind],
                  )}
                  title={e.kind.replace(/_/g, " ")}
                >
                  <Icon className="size-3.5" aria-hidden="true" />
                  <span className="sr-only">{e.kind.replace(/_/g, " ")}: </span>
                </span>
                <span className="pt-[3px] text-[13.5px] text-bs-soft">{e.text}</span>
                <time
                  className="whitespace-nowrap pt-2 font-mono text-[10px] leading-none text-bs-mute"
                  title={fullDate(e.created_at)}
                >
                  {ago(e.created_at, now)}
                </time>
              </li>
            );
          })}
        </ol>
      )}
    </>
  );
}
