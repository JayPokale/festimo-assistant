import { useEffect, useState } from "react";
import { store } from "@/lib/utils";

export type Theme = "light" | "dark" | "system";
const KEY = "festimo-theme";
// The cream "paper" front is the brand look, so first visits start light
// (the backstage is dark in every theme).
const DEFAULT: Theme = "light";

function systemDark(): boolean {
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

function saved(): Theme {
  const v = store.get(KEY);
  return v === "light" || v === "dark" || v === "system" ? v : DEFAULT;
}

function apply(theme: Theme): void {
  const dark = theme === "dark" || (theme === "system" && systemDark());
  document.documentElement.classList.toggle("dark", dark);
}

/** Theme state persisted to localStorage; follows the system when set to "system". */
export function useTheme() {
  const [theme, setThemeState] = useState<Theme>(saved);

  useEffect(() => {
    apply(theme);
    store.set(KEY, theme);
    if (theme !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => apply("system");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [theme]);

  return { theme, setTheme: setThemeState };
}

// apply saved theme ASAP (called from main before render to avoid a flash)
export function initTheme(): void {
  apply(saved());
}
