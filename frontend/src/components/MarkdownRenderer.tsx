import { memo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";

const components: Components = {
  a({ href, children }) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  },
  // tables scroll sideways instead of blowing up a chat bubble on mobile
  table({ children }) {
    return (
      <div className="my-2 overflow-x-auto rounded-lg border">
        <table>{children}</table>
      </div>
    );
  },
};

// The backend separates a verdict from its note with a single newline ("Yes, X delivers…\nNo extra
// charge."). Markdown would join them into one line, so single newlines become hard breaks
// (two trailing spaces). Blank lines, and lines that start a list, are left alone.
const hardBreaks = (t: string) => t.replace(/([^\n])\n(?!\n|[-*+] |\d+\. )/g, "$1  \n");

/** GFM markdown for answer bodies and vendor-detail previews (`**bold**`,
 *  `_italic_`, lists, links, tables). Memoised: settled messages re-render for
 *  free while the live turn updates around them. Loaded lazily via Markdown.tsx. */
export default memo(function MarkdownRenderer({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cn("prose-chat", className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {hardBreaks(text)}
      </ReactMarkdown>
    </div>
  );
});
