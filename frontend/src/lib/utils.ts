import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** "14:05" for today, "3 Jul, 14:05" for older. Takes epoch SECONDS (API time). */
export function formatTime(sec?: number | null): string | null {
  if (!sec) return null;
  const d = new Date(sec * 1000);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString()
    ? time
    : `${d.toLocaleDateString([], { day: "numeric", month: "short" })}, ${time}`;
}

/** "Dec 20, 2026, 14:05", for title tooltips. Epoch seconds. */
export function fullDate(sec: number): string {
  return new Date(sec * 1000).toLocaleString([], {
    month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

/** Relative age of an epoch-seconds timestamp: "just now", "5m ago", "3h ago", "2d ago". */
export function ago(sec: number, now = Date.now()): string {
  const s = now / 1000 - sec;
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** localStorage that never throws (private mode, blocked storage). */
export const store = {
  get(k: string): string | null {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k: string, v: string): void {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* non-fatal */
    }
  },
};
