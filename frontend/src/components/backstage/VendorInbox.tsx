import { useState } from "react";
import type { Choice, InboxItem, StateResponse } from "@/lib/api";
import { CHANNEL_LABEL, replyPlaceholder } from "@/lib/format";
import { ago, cn, plural } from "@/lib/utils";
import { RowsSkeleton } from "@/components/Skeleton";
import { Btn, Empty, FIELD, FormError, Pill, SectionTitle, VendorHead, VendorPicker } from "./ui";

type Drafts = Record<string, string>;
type SetDraft = (key: string, value: string) => void;

function ResultLine({ g }: { g: InboxItem }) {
  const base = "mt-2.5 rounded-lg bg-bs-3 px-2.5 py-2 font-mono text-[11px] leading-normal";
  switch (g.status) {
    case "answered":
      return (
        <p className={cn(base, "text-bs-ok")}>
          ✓ Stored as fact{g.fact_id != null ? ` #${g.fact_id}` : ""}. Waiting hosts were notified automatically.
        </p>
      );
    case "auto_resolved":
      return <p className={cn(base, "text-bs-ok")}>✨ Resolved from a fact you gave since. Waiting hosts were notified.</p>;
    case "in_review":
      return (
        <p className={cn(base, "text-bs-warn")}>
          ⚑ Not auto-published: sent to Festimo review{g.reasons?.length ? ` (${g.reasons.join("; ")})` : ""}
        </p>
      );
    case "expired":
      return <p className={cn(base, "text-bs-warn")}>⌛ Expired with no reply. Hosts were told and shown alternatives.</p>;
    case "rejected":
      return <p className={cn(base, "text-bs-warn")}>Rejected by the Festimo team.</p>;
    default:
      return null;
  }
}

export function Thread({ items, now, you = "You" }: { items: InboxItem["thread"]; now: number; you?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      {items.map((t, i) => {
        const out = t.direction === "out";
        return (
          <div
            key={i}
            className={cn(
              "max-w-[92%] whitespace-pre-wrap break-words rounded-xl px-3 py-2 text-sm leading-[1.45]",
              out
                ? "self-start rounded-tl-[3px] bg-bs-3"
                : "self-end rounded-tr-[3px] border border-marigold/30 bg-marigold/10",
            )}
          >
            <small className="mb-0.5 block font-mono text-[9.5px] tracking-[0.04em] text-bs-mute">
              {out ? "Festimo assistant" : you} · {CHANNEL_LABEL[t.channel] ?? t.channel} · {ago(t.created_at, now)}
            </small>
            {t.body}
          </div>
        );
      })}
    </div>
  );
}

function QuestionCard({
  g,
  drafts,
  setDraft,
  onAnswer,
  now,
}: {
  g: InboxItem;
  drafts: Drafts;
  setDraft: SetDraft;
  onAnswer: (g: InboxItem, body: { choice?: Choice; amount?: number; text?: string }) => Promise<void>;
  now: number;
}) {
  const [sending, setSending] = useState<"" | "text" | "button">("");
  const [err, setErr] = useState("");
  const open = !!g.token;
  const txtKey = `txt-${g.id}`;
  const amtKey = `amt-${g.id}`;

  const submit = async (choice: Choice | "text") => {
    setErr("");
    let body: { choice?: Choice; amount?: number; text?: string };
    if (choice === "text") {
      const text = (drafts[txtKey] ?? "").trim();
      if (!text) return setErr("Write a reply first.");
      body = { text };
    } else if (choice === "yes_extra") {
      const amount = parseFloat(drafts[amtKey] ?? "");
      if (!(amount > 0)) return setErr("Enter the extra charge in $.");
      body = { choice, amount };
    } else {
      body = { choice };
    }
    setSending(choice === "text" ? "text" : "button");
    try {
      await onAnswer(g, body);
    } finally {
      setSending("");
    }
  };

  return (
    <article
      aria-label={`Question ${g.id}`}
      className={cn(
        "mb-3 animate-rise rounded-2xl border border-bs-line bg-bs-2 px-4 py-3.5",
        open && "border-marigold/40 shadow-[0_0_0_1px_#f0ac2c22,0_12px_30px_-20px_#f0ac2c]",
      )}
    >
      <header className="mb-2.5 flex flex-wrap items-center gap-2 font-mono text-[10.5px] leading-none text-bs-mute">
        <span className="font-medium text-bs-text">Q#{g.id}</span>
        <Pill status={g.status} />
        <span>{plural(g.waiting, "host")} waiting</span>
        <span>· {ago(g.created_at, now)}</span>
      </header>
      <Thread items={g.thread} now={now} />

      {open ? (
        <div className="mt-3 border-t border-dashed border-bs-line pt-3">
          {!!g.yesno && (
            <div role="group" aria-label="One-click answer" className="mb-2 flex flex-wrap items-center gap-1.5">
              <Btn tone="yes" disabled={!!sending} onClick={() => submit("yes")}>
                Yes
              </Btn>
              <span className="inline-flex items-center overflow-hidden rounded-[10px] border border-bs-line focus-within:border-marigold">
                <Btn
                  tone="default"
                  disabled={!!sending}
                  onClick={() => submit("yes_extra")}
                  className="rounded-none border-0 text-marigold hover:bg-bs-2"
                >
                  Yes + extra fee
                </Btn>
                <label htmlFor={amtKey} className="pl-2 font-mono text-[13px] text-bs-mute">
                  $<span className="sr-only"> extra fee amount</span>
                </label>
                <input
                  id={amtKey}
                  type="number"
                  min={1}
                  step={1}
                  inputMode="decimal"
                  placeholder="25"
                  value={drafts[amtKey] ?? ""}
                  onChange={(e) => setDraft(amtKey, e.target.value)}
                  className="w-16 border-0 border-l border-bs-line bg-bs px-2 py-[7px] text-sm text-bs-text outline-none focus-visible:outline-none"
                />
              </span>
              <Btn tone="no" disabled={!!sending} onClick={() => submit("no")}>
                No
              </Btn>
            </div>
          )}
          <label htmlFor={txtKey} className="sr-only">
            Reply in your own words
          </label>
          <textarea
            id={txtKey}
            value={drafts[txtKey] ?? ""}
            onChange={(e) => setDraft(txtKey, e.target.value)}
            placeholder={replyPlaceholder(g.attribute)}
            className={cn(FIELD, "min-h-[62px] resize-y")}
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-[10px] leading-normal text-bs-mute">
              Free text: AI reads it → grounding checks → fact (or human review)
            </span>
            <Btn tone="primary" disabled={!!sending} onClick={() => submit("text")}>
              {sending === "text" ? "AI is reading…" : "Send reply"}
            </Btn>
          </div>
          <FormError>{err}</FormError>
        </div>
      ) : (
        <ResultLine g={g} />
      )}
    </article>
  );
}

/** The demo vendor portal: questions Festimo sent this vendor, answered in one click or in words. */
export function VendorInbox({
  state,
  vendorId,
  setVendorId,
  items,
  drafts,
  setDraft,
  onAnswer,
  now,
}: {
  state: StateResponse;
  vendorId: number | null;
  setVendorId: (id: number) => void;
  items: InboxItem[] | undefined;
  drafts: Drafts;
  setDraft: SetDraft;
  onAnswer: (g: InboxItem, body: { choice?: Choice; amount?: number; text?: string }) => Promise<void>;
  now: number;
}) {
  const v = state.vendors.find((x) => x.id === vendorId) ?? state.vendors[0];
  if (!v) return <Empty>No vendors in the demo data.</Empty>;
  const channel = state.email_enabled ? "email + vendor portal" : "vendor portal (set SMTP_* in .env to also email)";

  return (
    <>
      <SectionTitle>Vendors (fictional demo data)</SectionTitle>
      <VendorPicker vendors={state.vendors} value={v.id} onChange={setVendorId} />
      <VendorHead
        vendor={v}
        eyebrow="Viewing as vendor"
        meta={
          <>
            {v.category} · based in {v.base_name} · usually replies ~{v.reply_h}h
            <br />
            {v.email} · {channel}
          </>
        }
      />
      <SectionTitle>Questions from Festimo</SectionTitle>
      {items === undefined ? (
        <RowsSkeleton rows={2} />
      ) : items.length === 0 ? (
        <Empty>No questions yet. Ask the assistant something it doesn't know about {v.name}.</Empty>
      ) : (
        items.map((g) => (
          <QuestionCard key={g.id} g={g} drafts={drafts} setDraft={setDraft} onAnswer={onAnswer} now={now} />
        ))
      )}
    </>
  );
}
