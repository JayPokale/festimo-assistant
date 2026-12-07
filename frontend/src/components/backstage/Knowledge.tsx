import { memo } from "react";
import type { Fact, StateResponse } from "@/lib/api";
import { ANSWER_LABEL } from "@/lib/format";
import { ago, cn, fullDate } from "@/lib/utils";
import { Empty, Pill, SectionTitle, SourceTag } from "./ui";

const order = (f: Fact) => (f.status === "active" ? 0 : 1);

function FactRow({ f, fresh, now }: { f: Fact; fresh: boolean; now: number }) {
  const status = f.stale ? "stale" : f.status;
  const faded = f.status !== "active";
  return (
    <li
      className={cn(
        "grid grid-cols-1 gap-x-3 gap-y-1 rounded-[10px] border border-bs-line bg-bs-2 px-3 py-2.5 sm:grid-cols-[128px_1fr_auto]",
        faded && "opacity-45",
        fresh && "animate-flash border-marigold",
      )}
    >
      <span className="font-mono text-[10px] font-medium uppercase leading-normal tracking-[0.06em] text-bs-mute">
        {f.attribute}
      </span>
      <span className="text-[13.5px] font-semibold">{f.scope}</span>
      <span className="flex flex-wrap items-start gap-1.5 sm:justify-end">
        <SourceTag source={f.source} />
        <Pill status={status} />
      </span>
      <span className="font-mono text-[10px] leading-snug text-bs-mute sm:row-start-2">
        #{f.id} · <time title={fullDate(f.at)}>{ago(f.at, now)}</time>
      </span>
      <span className={cn("text-[13.5px] text-bs-soft sm:col-span-2", faded && "line-through")}>
        {f.note || ANSWER_LABEL[f.answer] || f.answer}
      </span>
    </li>
  );
}

/** Every structured vendor fact (newest supersedes older) + FAQ the team taught it. */
export const Knowledge = memo(function Knowledge({
  state,
  fresh,
  now,
}: {
  state: StateResponse;
  fresh: ReadonlySet<number>;
  now: number;
}) {
  const groups = state.vendors
    .map((v) => ({
      v,
      facts: state.facts.filter((f) => f.vendor_id === v.id).sort((a, b) => order(a) - order(b) || b.id - a.id),
    }))
    .filter((g) => g.facts.length);
  const faq = state.faq_learned;

  return (
    <>
      <SectionTitle>Structured vendor facts (newest supersedes older)</SectionTitle>
      {groups.length === 0 && <Empty>No facts yet.</Empty>}
      {groups.map(({ v, facts }) => (
        <section key={v.id} className="mb-[18px]" aria-label={`${v.name} facts`}>
          <h4 className="mb-2 flex flex-wrap items-baseline gap-2 font-display text-[17px] leading-tight">
            {v.name}
            <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-bs-mute">
              {v.category} · {v.base_name}
            </span>
          </h4>
          <ul className="space-y-1.5">
            {facts.map((f) => (
              <FactRow key={f.id} f={f} fresh={fresh.has(f.id)} now={now} />
            ))}
          </ul>
        </section>
      ))}

      <SectionTitle>FAQ learned from the Festimo team</SectionTitle>
      {faq.length === 0 ? (
        <Empty>Nothing yet. Answer a team question in Gaps &amp; review and it lands here.</Empty>
      ) : (
        <ul className="space-y-1.5">
          {faq.map((q) => (
            <li
              key={q.id}
              className="grid grid-cols-1 gap-x-3 gap-y-1 rounded-[10px] border border-bs-line bg-bs-2 px-3 py-2.5 sm:grid-cols-[128px_1fr_auto]"
            >
              <span className="font-mono text-[10px] font-medium uppercase leading-normal tracking-[0.06em] text-bs-mute">
                platform
              </span>
              <span className="text-[13.5px] font-semibold">{q.q}</span>
              <span className="flex sm:justify-end">
                <SourceTag source={q.source || "ops"} />
              </span>
              <span className="font-mono text-[10px] text-bs-mute sm:row-start-2">
                <time title={fullDate(q.created_at)}>{ago(q.created_at, now)}</time>
              </span>
              <span className="text-[13.5px] text-bs-soft sm:col-span-2">{q.a}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
});
