import { useCallback, useEffect, useRef, useState } from "react";

/** Re-render every `ms` so relative times ("3m ago") stay honest. */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function useMediaQuery(query: string): boolean {
  const [match, setMatch] = useState(() => window.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return match;
}

/** Two-click confirm for destructive buttons: the first click arms it for `ms`,
 *  a second click inside that window runs the action. */
export function useTwoClick(ms = 3000) {
  const [armed, setArmed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const click = useCallback(
    (action: () => void) => {
      clearTimeout(timer.current);
      if (!armed) {
        setArmed(true);
        timer.current = setTimeout(() => setArmed(false), ms);
        return;
      }
      setArmed(false);
      action();
    },
    [armed, ms],
  );

  return { armed, click };
}
