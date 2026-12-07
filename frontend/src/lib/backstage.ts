import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  type AddDetailBody,
  type AnswerBody,
  type DetailAnswer,
  type DetailsResponse,
  type InboxItem,
  type MessageMeta,
  type ReviewAction,
  type StateResponse,
  type Stats,
} from "@/lib/api";
import { AWAITING } from "@/lib/format";
import { errorText, plural } from "@/lib/utils";

export type Tab = "inbox" | "details" | "facts" | "gaps" | "activity";

const POLL_MS = 1500;
const FRESH_MS = 4000;

export interface Counts {
  inbox: number;
  review: number;
}

const TABS: Tab[] = ["inbox", "details", "facts", "gaps", "activity"];

/** Deep links: `?tab=details`, and `?vendor=<id>` (the email one-click link lands here). */
function tabFromUrl(): Tab {
  try {
    const t = new URLSearchParams(window.location.search).get("tab");
    return TABS.includes(t as Tab) ? (t as Tab) : "inbox";
  } catch {
    return "inbox";
  }
}

function vendorFromUrl(): number | null {
  try {
    const v = Number(new URLSearchParams(window.location.search).get("vendor"));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

/** True while the user is typing in a non-empty field inside `root`: repainting
 *  the pane then would move things under their cursor (static demo rule). */
function isTyping(root: HTMLElement | null): boolean {
  const a = document.activeElement;
  if (!root || !a || !root.contains(a)) return false;
  return (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement) && a.value !== "";
}

/** Signature check: only report (and so only repaint) when the payload changed. */
function changed(sigs: Record<string, string>, key: string, value: unknown): boolean {
  const s = JSON.stringify(value);
  if (sigs[key] === s) return false;
  sigs[key] = s;
  return true;
}

function countsOf(st: StateResponse): Counts {
  return {
    inbox: st.gaps.filter((g) => g.answerer === "vendor" && AWAITING.has(g.status)).length,
    review: st.gaps.filter((g) => g.status === "in_review" || (g.answerer === "ops" && AWAITING.has(g.status))).length,
  };
}

const ref = (id?: number | null) => (id != null ? ` #${id}` : "");

/** Everything the backstage shows and does: /api/state polled every 1.5 s
 *  (repainting only on change, never under the user's cursor), the selected
 *  vendor's inbox / details, form drafts that survive repaints and tab switches,
 *  vendor + ops actions, and `guide()` which steers the tab after a chat turn. */
export function useBackstage(notify: (msg: string) => void) {
  const [tab, setTabState] = useState<Tab>(tabFromUrl);
  const [vendorId, setVendorState] = useState<number | null>(vendorFromUrl);
  const [state, setState] = useState<StateResponse | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [counts, setCounts] = useState<Counts>({ inbox: 0, review: 0 });
  const [online, setOnline] = useState<boolean | null>(null);
  const [inbox, setInbox] = useState<Record<number, InboxItem[]>>({});
  const [details, setDetails] = useState<Record<number, DetailsResponse>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [fresh, setFresh] = useState<ReadonlySet<number>>(() => new Set());
  const [attention, setAttention] = useState(false);

  const rootRef = useRef<HTMLElement>(null);
  const tabRef = useRef<Tab>(tab);
  const vendorRef = useRef<number | null>(vendorId);
  const latest = useRef<StateResponse | null>(null);
  const sigs = useRef<Record<string, string>>({});
  const seenFacts = useRef<Set<number> | null>(null);
  /** highest event id already shown, so only new log lines animate in */
  const seenEvents = useRef(0);
  const inflight = useRef(false);
  const seq = useRef(0);
  const applied = useRef(0);

  // setters keep refs in sync immediately, so a refresh right after sees them
  const setTab = useCallback((t: Tab) => {
    tabRef.current = t;
    setTabState(t);
  }, []);
  const setVendorId = useCallback((id: number | null) => {
    vendorRef.current = id;
    setVendorState(id);
  }, []);

  const setDraft = useCallback((k: string, v: string) => setDrafts((d) => ({ ...d, [k]: v })), []);
  const clearDrafts = useCallback(
    (keys: string[]) =>
      setDrafts((d) => {
        const n = { ...d };
        keys.forEach((k) => delete n[k]);
        return n;
      }),
    [],
  );

  const applyState = useCallback((st: StateResponse) => {
    const ids = st.facts.map((f) => f.id);
    const prev = seenFacts.current;
    seenFacts.current = new Set(ids);
    if (prev) {
      const added = ids.filter((id) => !prev.has(id));
      if (added.length) {
        setFresh((f) => new Set([...f, ...added]));
        setTimeout(
          () =>
            setFresh((f) => {
              const n = new Set(f);
              added.forEach((id) => n.delete(id));
              return n;
            }),
          FRESH_MS,
        );
      }
    }
    setState(st);
  }, []);

  const loadPane = useCallback(async (vid: number, t: Tab) => {
    if (t === "inbox") {
      const list = await api.inbox(vid);
      if (changed(sigs.current, `inbox-${vid}`, list)) setInbox((m) => ({ ...m, [vid]: list }));
    } else if (t === "details") {
      const d = await api.details(vid);
      if (changed(sigs.current, `details-${vid}`, d)) setDetails((m) => ({ ...m, [vid]: d }));
    }
  }, []);

  /** Poll tick. `force` (after an action) skips the in-flight and typing guards. */
  const refresh = useCallback(
    async (force = false): Promise<StateResponse | null> => {
      if (inflight.current && !force) return latest.current;
      inflight.current = true;
      const my = ++seq.current;
      try {
        const st = await api.state();
        if (my < applied.current) return latest.current; // a newer tick already landed
        applied.current = my;
        latest.current = st;
        setOnline(true);
        // stat tiles + tab counters always update; panes wait while the user types
        if (changed(sigs.current, "stats", st.stats)) setStats(st.stats);
        const c = countsOf(st);
        if (changed(sigs.current, "counts", c)) setCounts(c);
        const typing = !force && isTyping(rootRef.current);
        if (!typing && changed(sigs.current, "state", st)) applyState(st);

        let vid = vendorRef.current;
        if ((vid == null || !st.vendors.some((v) => v.id === vid)) && st.vendors.length) {
          vid = (st.vendors.find((v) => v.open) ?? st.vendors[0]).id;
          setVendorId(vid);
        }
        if (vid != null && !typing) await loadPane(vid, tabRef.current);
      } catch {
        setOnline(false);
      } finally {
        inflight.current = false;
      }
      return latest.current;
    },
    [applyState, loadPane, setVendorId],
  );

  useEffect(() => {
    void refresh();
    const t = setInterval(() => {
      if (document.visibilityState !== "hidden") void refresh();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [refresh]);

  // switching tab or vendor shows that pane's data right away
  useEffect(() => {
    if (vendorId != null) loadPane(vendorId, tab).catch(() => setOnline(false));
  }, [vendorId, tab, loadPane]);

  /** Steer the backstage to where the action is after a chat answer (demo guidance):
   *  a question sent to a vendor opens that vendor's inbox, one for the Festimo
   *  team opens Gaps & review. */
  const guide = useCallback(
    (meta: MessageMeta | undefined) => {
      if (!meta || (meta.kind !== "pending" && meta.kind !== "stale")) return;
      const data = latest.current;
      if (!data) return;
      const gid = meta.gap_id ?? data.gaps.find((g) => AWAITING.has(g.status))?.id;
      const g = data.gaps.find((x) => x.id === gid);
      if (!g) return;
      setAttention(true);
      if (g.answerer === "ops") return setTab("gaps");
      if (g.vendor_id != null) setVendorId(g.vendor_id);
      setTab("inbox");
    },
    [setTab, setVendorId],
  );

  const acknowledge = useCallback(() => setAttention(false), []);

  // ---------------------------------------------------------------- vendor side

  const answer = useCallback(
    async (g: InboxItem, body: Omit<AnswerBody, "token">) => {
      if (!g.token) return;
      try {
        const r = await api.answer(g.id, { token: g.token, ...body });
        clearDrafts([`txt-${g.id}`, `amt-${g.id}`]);
        if (r.status === "published") notify(`🧠 Learned fact${ref(r.fact_id)}. Waiting hosts notified`);
        else if (r.status === "in_review") {
          notify("⚑ AI wasn't sure, so it went to human review");
          setTab("gaps");
        } else if (r.status === "clarifying") notify("↩ Unclear reply, so the AI asked one follow-up");
        else notify(String(r.status));
      } catch (e) {
        notify(errorText(e));
      }
      await refresh(true);
    },
    [clearDrafts, notify, refresh, setTab],
  );

  /** Vendor-portal edits return an error message for inline display (400 `detail`), or null. */
  const addDetail = useCallback(
    async (vid: number, body: AddDetailBody): Promise<string | null> => {
      try {
        const r = await api.addDetail(vid, body);
        notify(
          `✓ Saved as fact${ref(r.fact_id)}` +
            (r.resolved ? `. Answered ${plural(r.resolved, "waiting question")}` : ""),
        );
      } catch (e) {
        return errorText(e);
      }
      await refresh(true);
      return null;
    },
    [notify, refresh],
  );

  const updateDetail = useCallback(
    async (vid: number, fid: number, body: { token: string; answer: DetailAnswer; note?: string }) => {
      try {
        const r = await api.updateDetail(vid, fid, body);
        notify(`✓ Updated: new version${ref(r.fact_id)}`);
      } catch (e) {
        return errorText(e);
      }
      await refresh(true);
      return null;
    },
    [notify, refresh],
  );

  const retractDetail = useCallback(
    async (vid: number, fid: number, token: string) => {
      try {
        await api.retractDetail(vid, fid, token);
        notify(`Retracted fact #${fid}. The assistant will ask again next time`);
      } catch (e) {
        return errorText(e);
      }
      await refresh(true);
      return null;
    },
    [notify, refresh],
  );

  // ---------------------------------------------------------------- Festimo team

  const review = useCallback(
    async (gid: number, action: ReviewAction) => {
      try {
        const r = await api.review(gid, action);
        notify(r.status === "published" ? `🧠 Published fact${ref(r.fact_id)}` : "Discarded");
      } catch (e) {
        notify(errorText(e));
      }
      await refresh(true);
    },
    [notify, refresh],
  );

  const opsAnswer = useCallback(
    async (gid: number, text: string) => {
      try {
        await api.opsAnswer(gid, text);
        clearDrafts([`ops-${gid}`]);
        notify("🧠 Learned a new FAQ answer. Waiting hosts notified");
      } catch (e) {
        notify(errorText(e));
      }
      await refresh(true);
    },
    [clearDrafts, notify, refresh],
  );

  // ---------------------------------------------------------------- demo controls

  const advance = useCallback(async () => {
    try {
      await api.advance(24);
      notify("⏩ 24 hours later: reminders sent, unanswered questions expire after 72h");
    } catch (e) {
      notify(errorText(e));
    }
    await refresh(true);
  }, [notify, refresh]);

  /** Restore demo data and forget everything cached client-side. */
  const resetData = useCallback(async () => {
    await api.reset();
    sigs.current = {};
    seenFacts.current = null;
    seenEvents.current = 0;
    setInbox({});
    setDetails({});
    setDrafts({});
    setFresh(new Set());
    setVendorId(null);
  }, [setVendorId]);

  return {
    rootRef, tab, setTab, vendorId, setVendorId,
    state, stats, counts, online, inbox, details, fresh, seenEvents,
    drafts, setDraft, clearDrafts,
    attention, acknowledge, guide, refresh,
    answer, addDetail, updateDetail, retractDetail, review, opsAnswer, advance, resetData,
  };
}

export type BackstageApi = ReturnType<typeof useBackstage>;
