import { useState } from "react";
import { UserPlus, Search, Trash2, CheckSquare, Square, Info, X, UserRound } from "lucide-react";
import type { ChatSummary } from "@/lib/api";
import { useNow } from "@/lib/hooks";
import { ago, cn, plural } from "@/lib/utils";
import { Sparkle } from "@/components/Brand";

interface SidebarProps {
  chats: ChatSummary[];
  activeId: string | null;
  open: boolean;
  onNew: () => void;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void; // App confirms, then removes
  onDeleteMany: (ids: string[]) => void; // bulk delete (also confirmed by App)
  onAbout: () => void;
}

function Item({
  chat,
  active,
  selectMode,
  checked,
  now,
  onSelect,
  onToggle,
  onDelete,
}: {
  chat: ChatSummary;
  active: boolean;
  selectMode: boolean;
  checked: boolean;
  now: number;
  onSelect: () => void;
  onToggle: () => void;
  onDelete: () => void;
}) {
  const when = chat.last_at ?? chat.created_at;
  return (
    <div className="group relative">
      <button
        type="button"
        onClick={selectMode ? onToggle : onSelect}
        aria-current={active && !selectMode ? "page" : undefined}
        aria-pressed={selectMode ? checked : undefined}
        className={cn(
          "flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 pr-8 text-left transition-colors",
          active && !selectMode
            ? "bg-card text-foreground card-shadow"
            : "text-foreground-2 hover:bg-accent hover:text-foreground",
        )}
      >
        <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
          {selectMode ? (
            checked ? <CheckSquare className="size-3.5 text-brand" /> : <Square className="size-3.5" />
          ) : (
            <UserRound className="size-3.5" />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className="truncate text-sm font-semibold">{chat.host_name}</span>
            <span className="shrink-0 font-mono text-[9.5px] text-muted-foreground">{ago(when, now)}</span>
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {chat.title ?? "No messages yet"}
          </span>
          {chat.messages > 0 && (
            <span className="font-mono text-[9.5px] text-muted-foreground">{plural(chat.messages, "message")}</span>
          )}
        </span>
      </button>
      {!selectMode && (
        <button
          type="button"
          aria-label={`Delete ${chat.host_name}`}
          title="Delete customer"
          onClick={onDelete}
          className="absolute right-1.5 top-2 grid size-6 place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-background hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100"
        >
          <Trash2 className="size-3.5" />
        </button>
      )}
    </div>
  );
}

/** Customers list (one chat per customer, from GET /api/chats). */
export function Sidebar({ chats, activeId, open, onNew, onSelect, onDelete, onDeleteMany, onAbout }: SidebarProps) {
  const [q, setQ] = useState("");
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const now = useNow(30_000);

  const needle = q.trim().toLowerCase();
  const shown = needle
    ? chats.filter((c) => `${c.host_name} ${c.title ?? ""}`.toLowerCase().includes(needle))
    : chats;

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const exitSelect = () => {
    setSelectMode(false);
    setSelected(new Set());
  };

  return (
    <aside
      aria-label="Customers"
      className={cn(
        "h-full w-64 shrink-0 flex-col border-r bg-background-hi",
        open ? "flex" : "hidden md:flex",
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b px-4 py-3.5">
        <span className="eyebrow text-muted-foreground">Customers</span>
        <span className="font-mono text-[10px] text-muted-foreground">{chats.length}</span>
      </div>

      <div className="border-b p-3">
        <button
          type="button"
          onClick={onNew}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-foreground px-3 py-2 text-sm font-semibold text-background hover:bg-brand active:scale-[0.98]"
        >
          <UserPlus className="size-4" aria-hidden="true" /> New customer
        </button>
        <div className="relative mt-2">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search customers…"
            aria-label="Search customers"
            className="h-8 w-full rounded-lg border bg-card pl-8 pr-2 text-xs outline-none transition-colors focus:border-ring"
          />
        </div>
      </div>

      <nav aria-label="Customer conversations" className="flex-1 overflow-y-auto p-2">
        <div className="flex items-center justify-between px-2 py-1.5">
          <p className="eyebrow text-muted-foreground">{selectMode ? `${selected.size} selected` : "Conversations"}</p>
          {chats.length > 0 &&
            (selectMode ? (
              <button
                type="button"
                onClick={exitSelect}
                className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
              >
                <X className="size-3" aria-hidden="true" /> Cancel
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setSelectMode(true)}
                className="text-[11px] text-muted-foreground hover:text-foreground"
              >
                Select
              </button>
            ))}
        </div>
        <ul className="space-y-0.5">
          {shown.map((c) => (
            <li key={c.id}>
              <Item
                chat={c}
                active={c.id === activeId}
                selectMode={selectMode}
                checked={selected.has(c.id)}
                now={now}
                onSelect={() => onSelect(c.id)}
                onToggle={() => toggle(c.id)}
                onDelete={() => onDelete(c.id)}
              />
            </li>
          ))}
          {shown.length === 0 && (
            <li className="px-2 py-3 text-center text-xs text-muted-foreground">
              {chats.length ? "No customers match" : "No customers yet"}
            </li>
          )}
        </ul>
      </nav>

      {selectMode && selected.size > 0 && (
        <div className="border-t p-3">
          <button
            type="button"
            onClick={() => {
              onDeleteMany([...selected]);
              exitSelect();
            }}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-destructive px-3 py-2 text-sm font-medium text-white hover:bg-destructive/90"
          >
            <Trash2 className="size-4" aria-hidden="true" /> Delete {plural(selected.size, "customer")}
          </button>
        </div>
      )}

      <div className="space-y-2 border-t p-3">
        <button
          type="button"
          onClick={onAbout}
          className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <Info className="size-4" aria-hidden="true" /> About
        </button>
        <p className="flex items-center gap-2 rounded-lg border bg-card p-2.5 text-xs text-muted-foreground">
          <Sparkle className="size-3 shrink-0 text-coral" />
          Built on rag-chatbot · demo data is fictional
        </p>
      </div>
    </aside>
  );
}
