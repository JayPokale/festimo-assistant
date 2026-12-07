import { useEffect } from "react";
import { X } from "lucide-react";
import { motion } from "motion/react";

/** Transient status toast (adapted from rag-chatbot's UndoToast). Auto-dismisses.
 *  Rendered inside an AnimatePresence in App, keyed per message so each one
 *  springs in. Screen readers get the text from App's persistent live region. */
export function Toast({
  message,
  onDismiss,
  timeoutMs = 3200,
}: {
  message: string;
  onDismiss: () => void;
  timeoutMs?: number;
}) {
  useEffect(() => {
    const t = setTimeout(onDismiss, timeoutMs);
    return () => clearTimeout(t);
  }, [onDismiss, timeoutMs]);

  return (
    <motion.div
      initial={{ opacity: 0, y: 24, scale: 0.96, x: "-50%" }}
      animate={{ opacity: 1, y: 0, scale: 1, x: "-50%" }}
      exit={{ opacity: 0, y: 16, scale: 0.97, x: "-50%" }}
      transition={{ type: "spring", stiffness: 380, damping: 30 }}
      className="fixed bottom-6 left-1/2 z-[110] flex max-w-[calc(100vw-32px)] items-center gap-3 rounded-xl bg-ink py-2.5 pl-4 pr-2 text-sm text-paper shadow-[0_10px_30px_-10px_#000] ring-1 ring-white/10"
    >
      <span>{message}</span>
      <button
        type="button"
        aria-label="Dismiss notification"
        onClick={onDismiss}
        className="grid size-6 shrink-0 place-items-center rounded text-paper/60 hover:text-paper"
      >
        <X className="size-3.5" />
      </button>
    </motion.div>
  );
}
