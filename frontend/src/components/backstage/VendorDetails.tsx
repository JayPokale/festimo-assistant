import { useState, type FormEvent } from "react";
import { Pencil, Plus, Undo2 } from "lucide-react";
import type { AddDetailBody, Attribute, Detail, DetailAnswer, DetailsResponse, StateResponse } from "@/lib/api";
import { ANSWER_LABEL, sourceLabel } from "@/lib/format";
import { useTwoClick } from "@/lib/hooks";
import { ago, cn, fullDate, plural } from "@/lib/utils";
import { Markdown } from "@/components/Markdown";
import { RowsSkeleton } from "@/components/Skeleton";
import { Btn, Empty, FIELD, FormError, Pill, SectionTitle, SourceTag, VendorHead, VendorPicker } from "./ui";

type Drafts = Record<string, string>;
type SetDraft = (key: string, value: string) => void;
type EditableAnswer = Exclude<DetailAnswer, "info">;

const ANSWERS: EditableAnswer[] = ["yes", "no", "conditional"];

const LABEL = "mb-1 block font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-bs-mute";

function DetailCard({
  d,
  now,
  onUpdate,
  onRetract,
}: {
  d: Detail;
  now: number;
  onUpdate: (fid: number, answer: DetailAnswer, note: string) => Promise<string | null>;
  onRetract: (fid: number) => Promise<string | null>;
}) {
  const [editing, setEditing] = useState(false);
  const [answer, setAnswer] = useState<DetailAnswer>(d.answer);
  const [note, setNote] = useState(d.note);
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  const retract = useTwoClick();
  const options: DetailAnswer[] = d.answer === "info" ? [...ANSWERS, "info"] : ANSWERS;
  const ids = { answer: `edit-${d.fact_id}-answer`, note: `edit-${d.fact_id}-note` };

  const startEdit = () => {
    setAnswer(d.answer);
    setNote(d.note);
    setErr("");
    setEditing((v) => !v);
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const error = await onUpdate(d.fact_id, answer, note.trim());
    setSaving(false);
    if (error) setErr(error);
    else setEditing(false);
  };

  const doRetract = async () => {
    setErr("");
    const error = await onRetract(d.fact_id);
    if (error) setErr(error);
  };

  return (
    <article
      aria-label={`${d.attribute_label}: ${d.scope_text}`}
      className={cn("mb-2.5 animate-rise rounded-xl border border-bs-line bg-bs-2 p-3.5", d.stale && "border-sky/45")}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-mono text-[10px] font-medium uppercase tracking-[0.06em] text-bs-mute">
            {d.attribute_label}
          </p>
          <p className="text-[14px] font-semibold leading-snug">{d.scope_text}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Pill status={d.answer} label={ANSWER_LABEL[d.answer] ?? d.answer} />
          {d.stale && <Pill status="stale" label="stale · re-checking" />}
          <SourceTag source={d.source} />
        </div>
      </div>
      {d.note && <p className="mt-1 text-[13.5px] text-bs-soft">{d.note}</p>}

      <figure className="mt-2.5 rounded-lg border-l-2 border-marigold bg-bs px-3 py-2">
        <figcaption className="eyebrow mb-1.5 text-bs-mute">Hosts are told</figcaption>
        <Markdown text={d.rendered} className="text-[13.5px] leading-normal text-bs-soft" />
      </figure>

      <footer className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-[10px] text-bs-mute">
          #{d.fact_id} · {sourceLabel(d.source)} · <time title={fullDate(d.valid_from)}>{ago(d.valid_from, now)}</time>
          {d.versions > 1 && ` · ${plural(d.versions, "version")}`}
        </span>
        <span className="flex gap-1.5">
          <Btn size="sm" onClick={startEdit} aria-expanded={editing}>
            <Pencil className="size-3" aria-hidden="true" /> Edit
          </Btn>
          <Btn
            size="sm"
            tone={retract.armed ? "danger" : "ghost"}
            onClick={() => retract.click(doRetract)}
            aria-label={retract.armed ? "Confirm retract" : `Retract ${d.attribute_label}`}
          >
            <Undo2 className="size-3" aria-hidden="true" /> {retract.armed ? "Sure? click again" : "Retract"}
          </Btn>
        </span>
      </footer>

      {editing && (
        <form onSubmit={save} className="mt-3 grid gap-2.5 border-t border-dashed border-bs-line pt-3">
          <div>
            <label htmlFor={ids.answer} className={LABEL}>
              Answer
            </label>
            <select
              id={ids.answer}
              value={answer}
              onChange={(e) => setAnswer(e.target.value as DetailAnswer)}
              className={FIELD}
            >
              {options.map((a) => (
                <option key={a} value={a}>
                  {ANSWER_LABEL[a]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={ids.note} className={LABEL}>
              Note hosts see (fees, conditions)
            </label>
            <textarea
              id={ids.note}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className={cn(FIELD, "min-h-[56px] resize-y")}
            />
          </div>
          <div className="flex justify-end gap-1.5">
            <Btn tone="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Btn>
            <Btn tone="primary" type="submit" disabled={saving}>
              {saving ? "Saving…" : "Save new version"}
            </Btn>
          </div>
        </form>
      )}
      <FormError>{err}</FormError>
    </article>
  );
}

function AddDetailForm({
  vid,
  token,
  attributes,
  drafts,
  setDraft,
  clearDrafts,
  onAdd,
}: {
  vid: number;
  token: string;
  attributes: Attribute[];
  drafts: Drafts;
  setDraft: SetDraft;
  clearDrafts: (keys: string[]) => void;
  onAdd: (body: AddDetailBody) => Promise<string | null>;
}) {
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  const k = (f: string) => `add-${vid}-${f}`;
  const get = (f: string) => drafts[k(f)] ?? "";
  const attr = attributes.find((a) => a.key === get("attribute")) ?? attributes[0];
  const answer = (get("answer") || "yes") as EditableAnswer;
  if (!attr) return null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr("");
    const body: AddDetailBody = { token, attribute: attr.key, answer };
    const note = get("note").trim();
    if (note) body.note = note;
    if (attr.scope === "location") {
      body.place = get("place").trim();
      if (!body.place) return setErr("Enter a place: a city, ZIP, county, or “everywhere”.");
      const r = get("radius").trim();
      if (r) {
        const miles = Number(r);
        if (!(miles > 0)) return setErr("Radius must be a positive number of miles.");
        body.radius_miles = miles;
      }
    } else if (attr.scope === "date") {
      body.date = get("date");
      if (!body.date) return setErr("Pick a date.");
    } else if (attr.scope === "question") {
      body.question = get("question").trim();
      if (!body.question) return setErr("Write the question hosts ask.");
    }
    setSaving(true);
    const error = await onAdd(body);
    setSaving(false);
    if (error) setErr(error);
    else clearDrafts(["place", "radius", "date", "question", "note", "answer"].map(k));
  };

  return (
    <form onSubmit={submit} className="rounded-2xl border border-dashed border-bs-line bg-bs-2/60 p-4" aria-labelledby={k("title")}>
      <p id={k("title")} className="mb-3 flex items-center gap-1.5 font-display text-[17px]">
        <Plus className="size-4 text-marigold" aria-hidden="true" /> Add a detail
      </p>
      <div className="grid gap-2.5 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label htmlFor={k("attribute")} className={LABEL}>
            What about
          </label>
          <select
            id={k("attribute")}
            value={attr.key}
            onChange={(e) => setDraft(k("attribute"), e.target.value)}
            className={FIELD}
          >
            {attributes.map((a) => (
              <option key={a.key} value={a.key}>
                {a.label}
              </option>
            ))}
          </select>
        </div>

        {attr.scope === "location" && (
          <>
            <div>
              <label htmlFor={k("place")} className={LABEL}>
                Place
              </label>
              <input
                id={k("place")}
                value={get("place")}
                onChange={(e) => setDraft(k("place"), e.target.value)}
                placeholder="City, ZIP, county or “everywhere”"
                className={FIELD}
              />
            </div>
            <div>
              <label htmlFor={k("radius")} className={LABEL}>
                Radius in miles (optional)
              </label>
              <input
                id={k("radius")}
                type="number"
                min={1}
                step={1}
                inputMode="decimal"
                value={get("radius")}
                onChange={(e) => setDraft(k("radius"), e.target.value)}
                placeholder="With a radius, the place is the centre"
                className={FIELD}
              />
            </div>
          </>
        )}
        {attr.scope === "date" && (
          <div className="sm:col-span-2">
            <label htmlFor={k("date")} className={LABEL}>
              Date
            </label>
            <input
              id={k("date")}
              type="date"
              value={get("date")}
              onChange={(e) => setDraft(k("date"), e.target.value)}
              className={FIELD}
            />
          </div>
        )}
        {attr.scope === "question" && (
          <div className="sm:col-span-2">
            <label htmlFor={k("question")} className={LABEL}>
              Question hosts ask
            </label>
            <input
              id={k("question")}
              value={get("question")}
              onChange={(e) => setDraft(k("question"), e.target.value)}
              placeholder="e.g. Do you make gluten-free cakes?"
              className={FIELD}
            />
          </div>
        )}

        <div className="sm:col-span-2">
          <label htmlFor={k("answer")} className={LABEL}>
            Answer
          </label>
          <select
            id={k("answer")}
            value={answer}
            onChange={(e) => setDraft(k("answer"), e.target.value)}
            className={FIELD}
          >
            {ANSWERS.map((a) => (
              <option key={a} value={a}>
                {ANSWER_LABEL[a]}
              </option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-2">
          <label htmlFor={k("note")} className={LABEL}>
            Note hosts see (fees, conditions)
          </label>
          <textarea
            id={k("note")}
            value={get("note")}
            onChange={(e) => setDraft(k("note"), e.target.value)}
            placeholder="e.g. $25 extra outside San Jose."
            className={cn(FIELD, "min-h-[56px] resize-y")}
          />
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-[10px] text-bs-mute">Replaces any detail with the same scope</span>
        <Btn tone="primary" type="submit" disabled={saving}>
          {saving ? "Saving…" : "Add detail"}
        </Btn>
      </div>
      <FormError>{err}</FormError>
    </form>
  );
}

/** "What the assistant says about you": the vendor's own view of every fact
 *  hosts are told, with edit (new version), retract, and add. */
export function VendorDetails({
  state,
  vendorId,
  setVendorId,
  data,
  drafts,
  setDraft,
  clearDrafts,
  onAdd,
  onUpdate,
  onRetract,
  now,
}: {
  state: StateResponse;
  vendorId: number | null;
  setVendorId: (id: number) => void;
  data: DetailsResponse | undefined;
  drafts: Drafts;
  setDraft: SetDraft;
  clearDrafts: (keys: string[]) => void;
  onAdd: (vid: number, body: AddDetailBody) => Promise<string | null>;
  onUpdate: (vid: number, fid: number, body: { token: string; answer: DetailAnswer; note?: string }) => Promise<string | null>;
  onRetract: (vid: number, fid: number, token: string) => Promise<string | null>;
  now: number;
}) {
  const v = state.vendors.find((x) => x.id === vendorId) ?? state.vendors[0];
  if (!v) return <Empty>No vendors in the demo data.</Empty>;

  return (
    <>
      <SectionTitle>Vendors (fictional demo data)</SectionTitle>
      <VendorPicker vendors={state.vendors} value={v.id} onChange={setVendorId} />
      <VendorHead vendor={v} eyebrow="What the assistant says about you" meta={<>{v.category} · {v.base_name}</>} />

      {data === undefined ? (
        <>
          <SectionTitle>Your details</SectionTitle>
          <RowsSkeleton rows={2} />
        </>
      ) : (
        <>
          <SectionTitle>
            Your details{data.details.length ? ` (${data.details.length})` : ""}
          </SectionTitle>
          {data.details.length === 0 ? (
            <Empty>Nothing on file yet. Add a detail below, or answer a question in the inbox.</Empty>
          ) : (
            data.details.map((d) => (
              <DetailCard
                key={d.fact_id}
                d={d}
                now={now}
                onUpdate={(fid, answer, note) => onUpdate(v.id, fid, { token: data.token, answer, note })}
                onRetract={(fid) => onRetract(v.id, fid, data.token)}
              />
            ))
          )}
          <div className="mt-5">
            <AddDetailForm
              vid={v.id}
              token={data.token}
              attributes={data.attributes}
              drafts={drafts}
              setDraft={setDraft}
              clearDrafts={clearDrafts}
              onAdd={(body) => onAdd(v.id, body)}
            />
          </div>
        </>
      )}
    </>
  );
}
