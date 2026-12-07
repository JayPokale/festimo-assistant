/** Content-shaped skeletons with a moving highlight sweep (see .skeleton in
 *  index.css). Reduced-motion users get a static block. */

/** A customer's conversation loading: host bubble, bot bubble, host bubble. */
export function ChatSkeleton() {
  return (
    <div className="flex flex-col gap-3.5" aria-hidden="true">
      <div className="skeleton h-10 w-2/5 self-end rounded-[18px_18px_4px_18px]" />
      <div className="w-4/5 space-y-2.5 self-start rounded-[4px_18px_18px_18px] border bg-card p-4 card-shadow">
        <div className="skeleton h-3 w-24" />
        <div className="skeleton h-3.5 w-full" />
        <div className="skeleton h-3.5 w-3/4" />
      </div>
      <div className="skeleton h-10 w-1/3 self-end rounded-[18px_18px_4px_18px]" />
    </div>
  );
}

/** Backstage cards loading. */
export function RowsSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-3" aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="rounded-2xl border border-bs-line bg-bs-2 p-4">
          <div className="skeleton mb-3 h-3 w-40" />
          <div className="skeleton mb-2 h-3.5 w-11/12" />
          <div className="skeleton h-3.5 w-2/3" />
        </div>
      ))}
    </div>
  );
}
