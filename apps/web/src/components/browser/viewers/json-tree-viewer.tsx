import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

export function JsonTreeViewer({ raw, fullscreen = false }: { raw: string; fullscreen?: boolean }) {
  const parsed = useMemo(() => {
    try {
      return { ok: true as const, data: JSON.parse(raw) };
    } catch {
      return { ok: false as const, data: null };
    }
  }, [raw]);

  if (!parsed.ok) {
    return (
      <pre
        className={`${fullscreen ? "" : "max-h-72"} overflow-auto rounded-lg border border-border bg-muted/40 p-3 font-mono text-[11px] leading-relaxed`}
      >
        {raw}
      </pre>
    );
  }

  return (
    <div
      className={`${
        fullscreen ? "" : "max-h-72"
      } overflow-auto rounded-lg border border-border bg-muted/30 p-3 font-mono text-[11px] leading-relaxed`}
    >
      <JsonNode value={parsed.data} depth={0} />
    </div>
  );
}

function JsonNode({ name, value, depth }: { name?: string; value: unknown; depth: number }) {
  const [open, setOpen] = useState(depth < 2);

  const isArray = Array.isArray(value);
  const isObj = value !== null && typeof value === "object";

  if (!isObj) {
    return (
      <div className="flex items-baseline gap-1 py-0.5 pl-4">
        {name !== undefined && <span className="text-foreground">{name}:</span>}
        <span className={primitiveClass(value)}>{formatPrimitive(value)}</span>
      </div>
    );
  }

  const entries = isArray
    ? (value as unknown[]).map((v, i) => [String(i), v] as const)
    : Object.entries(value as Record<string, unknown>);
  const brackets = isArray ? ["[", "]"] : ["{", "}"];

  return (
    <div className="py-0.5">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1 text-left hover:text-foreground"
      >
        {open ? (
          <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" />
        )}
        {name !== undefined && <span className="text-foreground">{name}:</span>}
        <span className="text-muted-foreground">
          {brackets[0]}
          {!open ? ` ${entries.length} ${isArray ? "items" : "keys"} ${brackets[1]}` : ""}
        </span>
      </button>

      {open && (
        <div className="ml-3 border-l border-border/60 pl-2">
          {entries.map(([k, v]) => (
            <JsonNode key={k} name={isArray ? undefined : k} value={v} depth={depth + 1} />
          ))}
          <div className="pl-4 text-muted-foreground">{brackets[1]}</div>
        </div>
      )}
    </div>
  );
}

function primitiveClass(val: unknown): string {
  if (val === null) return "text-muted-foreground italic";
  if (typeof val === "string") return "text-emerald-600 dark:text-emerald-400 break-all";
  if (typeof val === "number") return "text-amber-600 dark:text-amber-400";
  if (typeof val === "boolean") return "text-sky-600 dark:text-sky-400";
  return "text-muted-foreground";
}

function formatPrimitive(val: unknown): string {
  if (typeof val === "string") return `"${val}"`;
  return String(val);
}
