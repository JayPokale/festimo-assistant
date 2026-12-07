import { useState } from "react";
import type { Extraction, Gap, ReviewAction, StateResponse } from "@/lib/api";
import { AWAITING } from "@/lib/format";
import { ago, cn, fullDate } from "@/lib/utils";
import { Btn, Empty, FIELD, FormError, Pill, SectionTitle } from "./ui";

type Drafts = Record<string, string>;

/** The AI's reading of a vendor's free-text reply, as key: value lines. */
function reading(ex: Extraction | null): string {
  if (!ex) return "(no AI reading)";
  const lines: string[] = [];
  if (ex.answer != null) lines.push(`answer: ${ex.answer}`);
  const sc = ex.scope;
  if (sc) {
    let scope = sc.type ?? "";
    if (sc.counties?.length) scope += ` ${sc.counties.join(", ")}`;
    if (sc.center) scope += ` ${sc.radius_miles ?? "?"}mi of ${sc.center}`;
    lines.push(`scope: ${scope.trim()}`);
  }
  if (ex.note) lines.push(`note: ${ex.note}`);
  if (ex.quote) lines.push(`quote: “${ex.quote}”`);
  return lines.length ? lines.join("\n") : JSON.stringify(ex, null, 2);
}

const CARD = "mb-3 animate-rise rounded-2xl border border-marigold/40 bg-bs-2 px-4 py-3.5 shadow-[0_0_0_1px_#f0ac2c22,0_12px_30px_-20px_#f0ac2c]";
const HEAD = "mb-2.5 flex flex-wrap items-center gap-2 font-mono text-[10.5px] leading-none text-bs-mute";

function Bubble({ who, children, inbound }: { who: string; children: string; inbound?: boolean }) {
  return (
    <div
      className={cn(
        "max-w-[92%] whitespace-pre-wrap break-words rounded-xl px-3 py-2 text-sm leading-[1.45]",
        inbound ? "self-end rounded-tr-[3px] border border-marigold/30 bg-marigold/10" : "self-start rounded-tl-[3px] bg-bs-3",
      )}
    >
      <small className="mb-0.5 block font-mono text-[9.5px] tracking-[0.04em] text-bs-mute">{who}</small>
      {children}
    </div>
  );
}

function ReviewCard({ g, onReview }: { g: Gap; onReview: (gid: number, a: ReviewAction) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const ex = g.extraction;
  const act = async (a: ReviewAction) => {
    setBusy(true);
    try {
      await onReview(g.id, a);
    } finally {
      setBusy(false);
    }
  };
  return (
    <article aria-label={`Review question ${g.id}`} className={CARD}>
      <header className={HEAD}>
        <span className="font-medium text-bs-text">Q#{g.id}</span>
        <Pill status="in_review" />
        <span>
          {g.who} · {g.attribute}
        </span>
      </header>
      <div className="flex flex-col gap-1.5">
        <Bubble who="Asked">{g.question}</Bubble>
        {g.reply && (
          <Bubble who="Vendor wrote" inbound>
            {g.reply}
          </Bubble>
        )}
      </div>
      <pre className="my-2 whitespace-pre-wrap break-words rounded-lg bg-bs px-2.5 py-2 font-mono text-[11px] leading-relaxed text-bs-soft">
        {reading(ex)}
      </pre>
      {!!g.reasons?.length && (
        <ul className="mt-1.5 list-disc pl-4 text-[13px] text-bs-warn" aria-label="Why it needs review">
          {g.reasons.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      )}
      <div role="group" aria-label="Review decision" className="mt-3 flex flex-wrap items-center gap-1.5">
        {ex && ex.answer !== "unclear" && (
          <Btn tone="primary" disabled={busy} onClick={() => act("approve")}>
            Approve AI reading
          </Btn>
        )}
        <Btn tone="yes" disabled={busy} onClick={() => act("yes")}>
          Mark yes
        </Btn>
        <Btn tone="no" disabled={busy} onClick={() => act("no")}>
          Mark no
        </Btn>
        <Btn disabled={busy} onClick={() => act("reject")}>
          Reject
        </Btn>
      </div>
    </article>
  );
}

function OpsCard({
  g,
  now,
  draft,
  setDraft,
  onAnswer,
}: {
  g: Gap;
  now: number;
  draft: string;
  setDraft: (v: string) => void;
  onAnswer: (gid: number, text: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const id = `ops-${g.id}`;
  const send = async () => {
    const text = draft.trim();
    if (!text) return setErr("Write an answer first.");
    setErr("");
    setBusy(true);
    try {
      await onAnswer(g.id, text);
    } finally {
      setBusy(false);
    }
  };
  return (
    <article aria-label={`Team question ${g.id}`} className={CARD}>
      <header className={HEAD}>
        <span className="font-medium text-bs-text">Q#{g.id}</span>
        <Pill status={g.status} />
        <span>
          {g.waiting} waiting · {ago(g.created_at, now)}
        </span>
      </header>
      <div className="flex flex-col">
        <Bubble who="Host asked">{g.question}</Bubble>
      </div>
      <div className="mt-3 border-t border-dashed border-bs-line pt-3">
        <label htmlFor={id} className="sr-only">
          Answer as the Festimo team
        </label>
        <textarea
          id={id}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Answer once. It becomes an FAQ entry and every waiting host gets it."
          className={cn(FIELD, "min-h-[62px] resize-y")}
        />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono text-[10px] leading-normal text-bs-mute">
            Phase 0 of the plan: the same loop, with Festimo staff answering
          </span>
          <Btn tone="primary" disabled={busy} onClick={send}>
            {busy ? "Publishing…" : "Answer as Festimo team"}
          </Btn>
        </div>
        <FormError>{err}</FormError>
      </div>
    </article>
  );
}

/** Ops console: replies the AI wasn't sure about, platform questions only the
 *  team can answer, and every question asked so far. */
export function GapsReview({
  state,
  drafts,
  setDraft,
  onReview,
  onOpsAnswer,
  now,
}: {
  state: StateResponse;
  drafts: Drafts;
  setDraft: (key: string, value: string) => void;
  onReview: (gid: number, a: ReviewAction) => Promise<void>;
  onOpsAnswer: (gid: number, text: string) => Promise<void>;
  now: number;
}) {
  const gaps = state.gaps;
  const review = gaps.filter((g) => g.status === "in_review");
  const ops = gaps.filter((g) => g.answerer === "ops" && AWAITING.has(g.status));

  return (
    <>
      <SectionTitle>Review queue: replies the AI wasn't sure about</SectionTitle>
      {review.length ? (
        review.map((g) => <ReviewCard key={g.id} g={g} onReview={onReview} />)
      ) : (
        <Empty>Nothing to review. Confident answers publish automatically.</Empty>
      )}

      <SectionTitle>Questions for the Festimo team (not in FAQ)</SectionTitle>
      {ops.length ? (
        ops.map((g) => (
          <OpsCard
            key={g.id}
            g={g}
            now={now}
            draft={drafts[`ops-${g.id}`] ?? ""}
            setDraft={(v) => setDraft(`ops-${g.id}`, v)}
            onAnswer={onOpsAnswer}
          />
        ))
      ) : (
        <Empty>No open team questions.</Empty>
      )}

      <SectionTitle>All questions</SectionTitle>
      {gaps.length ? (
        <div className="-mx-1 overflow-x-auto px-1">
          <table className="w-full min-w-[520px] border-collapse text-[13px]">
            <caption className="sr-only">Every question the assistant has asked a human</caption>
            <thead>
              <tr>
                {["#", "To", "Question", "Status", "Hosts", "Age"].map((h) => (
                  <th
                    key={h}
                    scope="col"
                    className="border-b border-bs-line px-2 py-2 text-left font-mono text-[9.5px] font-medium uppercase tracking-[0.08em] text-bs-mute"
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {gaps.map((g) => (
                <tr key={g.id} className="border-b border-bs-line/50 align-top">
                  <td className="whitespace-nowrap px-2 py-2.5 font-mono text-[11px] text-bs-mute">{g.id}</td>
                  <td className="px-2 py-2.5">{g.who}</td>
                  <td className="px-2 py-2.5 text-bs-soft">{g.question}</td>
                  <td className="px-2 py-2.5">
                    <Pill status={g.status} />
                  </td>
                  <td className="px-2 py-2.5 font-mono text-[11px] text-bs-mute">{g.waiting}</td>
                  <td className="whitespace-nowrap px-2 py-2.5 font-mono text-[11px] text-bs-mute">
                    <time title={fullDate(g.created_at)}>{ago(g.created_at, now)}</time>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty>No questions asked yet.</Empty>
      )}
    </>
  );
}
