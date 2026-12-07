import { motion } from "motion/react";
import { SUGGESTIONS } from "@/lib/format";

const container = {
  hidden: {},
  show: { transition: { staggerChildren: 0.05, delayChildren: 0.04 } },
};
const item = {
  hidden: { opacity: 0, y: 14 },
  show: { opacity: 1, y: 0, transition: { type: "spring", stiffness: 260, damping: 26 } },
} as const;

/** Empty conversation: who you are chatting as + the demo's suggested questions. */
export function Home({
  hostName,
  onPick,
  disabled,
}: {
  hostName?: string;
  onPick: (text: string) => void;
  disabled?: boolean;
}) {
  return (
    <motion.div variants={container} initial="hidden" animate="show" className="mx-auto w-full max-w-xl py-4">
      <motion.p variants={item} className="text-center italic text-muted-foreground">
        Ask something below, or tap a suggestion to start.
      </motion.p>
      <motion.p variants={item} className="mx-auto mt-1.5 max-w-md text-center text-sm text-muted-foreground">
        You're chatting as <b className="font-semibold text-foreground">{hostName ?? "a new customer"}</b>.
        Start a second customer and ask the same thing: the answer comes from memory.
      </motion.p>
      <motion.ul variants={container} className="mt-6 grid gap-2 sm:grid-cols-2">
        {SUGGESTIONS.map((s) => (
          <motion.li key={s.text} variants={item}>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onPick(s.text)}
              className="group flex h-full w-full items-start gap-2.5 rounded-2xl border bg-card px-3.5 py-3 text-left text-sm card-shadow hover:-translate-y-0.5 hover:border-coral disabled:cursor-not-allowed disabled:opacity-60"
            >
              <s.icon
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0 text-coral/70 transition-colors group-hover:text-coral"
              />
              <span className="text-foreground-2 transition-colors group-hover:text-foreground">{s.text}</span>
            </button>
          </motion.li>
        ))}
      </motion.ul>
    </motion.div>
  );
}
