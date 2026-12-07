// Display vocabulary shared by the chat and the backstage: badges, provenance,
// statuses, sources. Wording follows the original static demo (static/app.js).
import {
  BadgeCheck, BookOpen, Cake, CalendarDays, Globe, Handshake, Mail, MessageCircleQuestion,
  Recycle, RefreshCw, Receipt, Search, Shield, Truck, UtensilsCrossed, WifiOff, MapPin,
  CircleCheck, type LucideIcon,
} from "lucide-react";
import type { MessageMeta, Provenance } from "@/lib/api";
import { ago } from "@/lib/utils";

export const SUGGESTIONS: { text: string; icon: LucideIcon }[] = [
  { text: "Does Sugar & Spark Bakery deliver to Palo Alto?", icon: Truck },
  { text: "Can Sugar & Spark bring a cake to Sunnyvale?", icon: MapPin },
  { text: "Who can cater a party in Redwood City?", icon: UtensilsCrossed },
  { text: "Can Sugar & Spark make a gluten-free cake?", icon: Cake },
  { text: "Is DJ Nova free on New Year's Eve?", icon: CalendarDays },
  { text: "What's Bounce Bay's setup fee?", icon: Receipt },
  { text: "Can I use my own vendors with Festimo?", icon: Handshake },
  { text: "Is Festimo available in Seattle?", icon: Globe },
];

// ------------------------------------------------------------------ chat badges

export type BadgeTone = "fact" | "learned" | "pending" | "update" | "faq" | "stale" | "plain" | "error";

export interface BadgeSpec {
  tone: BadgeTone;
  label: string;
  icon?: LucideIcon;
}

/** `meta.kind` -> badge (docs/API.md). `answered` = a later `update` resolved this pending message. */
export function badgeFor(meta: MessageMeta, answered = false): BadgeSpec | null {
  switch (meta.kind) {
    case "fact":
      return meta.learned
        ? { tone: "learned", label: "Learned answer", icon: Recycle }
        : { tone: "fact", label: "Verified fact", icon: BadgeCheck };
    case "stale":
      return { tone: "stale", label: "Re-checking", icon: RefreshCw };
    case "pending":
      if (answered) return { tone: "plain", label: "Answered below", icon: CircleCheck };
      return { tone: "pending", label: meta.answerer === "ops" ? "Asked Festimo team" : "Asked the vendor" };
    case "update":
      return { tone: "update", label: "New answer", icon: Mail };
    case "faq":
      return meta.learned
        ? { tone: "learned", label: "Learned FAQ", icon: Recycle }
        : { tone: "faq", label: "Festimo FAQ", icon: BookOpen };
    case "discovery":
      return { tone: "fact", label: "Vendor search", icon: Search };
    case "clarify":
      return { tone: "plain", label: "Quick question", icon: MessageCircleQuestion };
    case "limit":
    case "guard":
      return { tone: "plain", label: "Guardrail", icon: Shield };
    case "error":
      return { tone: "error", label: "Offline", icon: WifiOff };
    default:
      return null;
  }
}

// ------------------------------------------------------------------ sources + provenance

export const SOURCE_LABEL: Record<string, string> = {
  vendor_profile: "vendor profile",
  seed: "vendor profile",
  vendor_button: "one-click reply",
  vendor_text: "free-text reply · AI-read",
  vendor_portal: "vendor portal",
  ops_review: "ops-reviewed",
  site: "festimo.ai",
  ops: "Festimo team",
};

/** Sources that mean "learned at runtime from a human" (highlighted in marigold). */
export const LEARNED_SOURCES = new Set(["vendor_button", "vendor_text", "vendor_portal", "ops_review", "ops"]);

export function sourceLabel(s: string): string {
  return SOURCE_LABEL[s] ?? s.replace(/_/g, " ");
}

/** "/help/own-vendors" from a festimo.ai URL (or the raw string if it isn't one). */
function pagePath(url: string): string {
  try {
    const u = new URL(url, "https://festimo.ai");
    return u.pathname === "/" ? u.host : u.pathname + u.hash;
  } catch {
    return url;
  }
}

export interface ProvenanceView {
  /** leading phrase, e.g. "Confirmed by the vendor" or "From festimo.ai" */
  who: string;
  /** the rest of the line, joined with " · " */
  rest: string[];
  /** index in `rest` holding the relative time (gets a full-date tooltip) */
  timeIndex: number;
  /** festimo.ai page: `who` links here and `rest[0]` is its path */
  url?: string;
}

/** "Confirmed by the vendor · free-text reply · AI-read · 3h ago · fact #14"
 *  or, for a FAQ that came from the website, "From festimo.ai · /help/own-vendors". */
export function provenanceParts(p: Provenance, now = Date.now()): ProvenanceView {
  if (p.url) {
    const rest = [pagePath(p.url)];
    if (p.at != null) rest.push(ago(p.at, now));
    return { who: "From festimo.ai", rest, timeIndex: p.at != null ? 1 : -1, url: p.url };
  }
  const who =
    p.faq_id != null || p.source === "site" || p.source === "ops"
      ? p.source === "ops" || p.source === "ops_review"
        ? "Answered by the Festimo team"
        : "From the Festimo FAQ"
      : "Confirmed by the vendor";
  const rest = [sourceLabel(p.source)];
  let timeIndex = -1;
  if (p.at != null) {
    timeIndex = rest.length;
    rest.push(ago(p.at, now));
  }
  if (p.fact_id != null) rest.push(`fact #${p.fact_id}`);
  else if (p.faq_id != null) rest.push(`FAQ #${p.faq_id}`);
  return { who, rest, timeIndex };
}

// ------------------------------------------------------------------ gap + fact statuses

export const AWAITING = new Set(["sent", "reminded", "clarifying"]);

export const STATUS_LABEL: Record<string, string> = {
  sent: "waiting",
  reminded: "reminded",
  clarifying: "clarifying",
  in_review: "in review",
  answered: "answered",
  auto_resolved: "auto-resolved",
  rejected: "rejected",
  expired: "expired",
  discarded: "discarded",
  active: "active",
  superseded: "superseded",
  retracted: "retracted",
  stale: "stale",
};

export function statusLabel(s: string): string {
  return STATUS_LABEL[s] ?? s.replace(/_/g, " ");
}

export const CHANNEL_LABEL: Record<string, string> = {
  portal: "portal",
  email: "email",
  button: "one-click",
};

export const ANSWER_LABEL: Record<string, string> = {
  yes: "Yes",
  no: "No",
  conditional: "Yes, with conditions",
  info: "Info",
};

/** Example reply for the vendor's free-text box, by attribute key. */
export function replyPlaceholder(attribute: string): string {
  if (attribute === "delivers_to")
    return "…or reply in your own words, e.g. “Yes! Anywhere in Santa Clara County, $25 extra outside San Jose.”";
  if (attribute === "available_on")
    return "…or reply in your own words, e.g. “Booked in the afternoon, but free from 6pm.”";
  if (attribute === "custom")
    return "…or reply in your own words, e.g. “Yes, we can do eggless sponge for $10 extra.”";
  return "Reply in your own words, e.g. “We need about a week's notice.”";
}
