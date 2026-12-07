import { useEffect, useState } from "react";
import { ExternalLink, Layers, CircleDot, CircleOff } from "lucide-react";
import { api, type Health } from "@/lib/api";
import { APP_META } from "@/lib/appMeta";
import { Sparkle } from "@/components/Brand";

function str(v: unknown): string {
  if (v == null) return "–";
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

/** `build` is not pinned by the contract: a string, or rag-chatbot's build block. */
function buildRows(build: unknown): [string, string][] {
  if (typeof build === "string") return [["Backend build", build]];
  if (build && typeof build === "object") {
    const b = build as Record<string, unknown>;
    const rows: [string, string][] = [];
    if (b.version) rows.push(["Backend version", str(b.version)]);
    if (b.build_date) rows.push(["Backend build", str(b.build_date)]);
    if (b.git_commit) rows.push(["Backend commit", str(b.git_commit)]);
    return rows;
  }
  return [];
}

/** About page: what this is, what it is built on, authorship and build provenance.
 *  Shows the frontend stamp at once and enriches it with /health when it resolves. */
export function About() {
  const [health, setHealth] = useState<Health | null>(null);
  const [down, setDown] = useState(false);

  useEffect(() => {
    api.health().then(setHealth).catch(() => setDown(true));
  }, []);

  const rows: [string, string][] = [
    ["Project", APP_META.name],
    ["Built on", APP_META.basedOn],
    ["Author", APP_META.author],
    ["Copyright", APP_META.copyright],
    ["Frontend version", APP_META.frontendVersion],
    ["Frontend build", `${APP_META.buildDate} (${APP_META.commit})`],
    ...buildRows(health?.build),
  ];
  if (health?.indexed_chunks != null) rows.push(["Indexed chunks", health.indexed_chunks.toLocaleString()]);

  const backends = Object.entries(health?.backends ?? {});
  const models = health?.models;
  // `models` repeats some `backends` keys (embedder, reranker…): show each name once
  const seen = new Set(backends.map(([k]) => k));
  const modelRows: [string, string][] =
    models && typeof models === "object" && !Array.isArray(models)
      ? Object.entries(models as Record<string, unknown>)
          .filter(([k]) => !seen.has(k))
          .map(([k, v]) => [k.replace(/_/g, " "), str(v)])
      : Array.isArray(models)
        ? models.map((m, i) => [`model ${i + 1}`, str(m)])
        : [];

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-8">
      <div className="rounded-2xl border bg-card p-6 card-shadow sm:p-8">
        <div className="flex items-center gap-3">
          <span className="grid size-11 place-items-center rounded-xl bg-coral text-white">
            <Sparkle className="size-6" />
          </span>
          <div>
            <h1 className="font-display text-2xl leading-tight">Festimo Assistant</h1>
            <p className="text-sm text-muted-foreground">The event-vendor chatbot that asks when it doesn't know</p>
          </div>
        </div>

        <div className="mt-5 space-y-3 text-[15px] leading-relaxed text-foreground-2">
          <p>
            Hosts ask about vendors: delivery areas, dates, fees, dietary options. When the assistant
            doesn't have a confirmed fact, it says so, <b className="text-foreground">asks the vendor</b>{" "}
            (one-click buttons or a free-text reply read by AI and checked before it is published), and
            posts the answer back into the conversation. The fact is stored with its source and date, so the
            next host who asks gets it from memory.
          </p>
          <p>
            It is built on the author's earlier project <b className="text-foreground">{APP_META.basedOn}</b>,
            reusing its retrieval, guardrails, streaming pipeline and this React interface.
          </p>
        </div>

        <dl className="mt-6 grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
          {rows.map(([k, v]) => (
            <div key={k} className="flex items-baseline justify-between gap-3 border-b border-border/60 py-1.5">
              <dt className="eyebrow text-muted-foreground">{k}</dt>
              <dd className="truncate text-right font-mono text-xs">{v}</dd>
            </div>
          ))}
        </dl>

        <div className="mt-5 rounded-xl border bg-background-hi p-3.5">
          <p className="eyebrow mb-2.5 flex items-center gap-1.5 text-muted-foreground">
            <Layers className="size-3" aria-hidden="true" /> Backend
          </p>
          {down ? (
            <p className="flex items-center gap-1.5 text-sm text-destructive">
              <CircleOff className="size-3.5" aria-hidden="true" /> Not reachable right now.
            </p>
          ) : !health ? (
            <div className="skeleton h-4 w-48" />
          ) : (
            <ul className="flex flex-wrap gap-1.5">
              <li className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px]">
                <CircleDot className="size-3 text-success" aria-hidden="true" /> {health.status}
              </li>
              {[...backends.map(([k, v]) => [k, str(v)] as const), ...modelRows].map(([k, v]) => (
                <li key={k} className="rounded-full border px-2.5 py-1 font-mono text-[11px]">
                  <span className="text-muted-foreground">{k}</span> {v}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <a
            href={APP_META.website}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm hover:bg-accent"
          >
            <ExternalLink className="size-3.5" aria-hidden="true" /> {APP_META.website.replace("https://", "")}
          </a>
          <span className="text-xs text-muted-foreground">Vendors, customers and facts in this demo are fictional.</span>
        </div>
      </div>
    </div>
  );
}
