import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

type JsonPrimitive = string | number | boolean | null;

type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export function JsonTreeViewer({ raw, fullscreen = false }: { raw: string; fullscreen?: boolean }) {
  const parsed = useMemo(() => {
    try {
      // SAFETY: JSON.parse returns a valid JSON value (primitive, array, or plain object).
      const data = JSON.parse(raw) as JsonValue;

      return { ok: true as const, data };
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

const INITIAL_VISIBLE_CHILDREN = 100;
const LOAD_MORE_STEP = 200;

function JsonChildrenList({
  entries,
  isArray,
  depth,
  closeBracket,
}: {
  entries: readonly (readonly [string, JsonValue])[];
  isArray: boolean;
  depth: number;
  closeBracket: string | undefined;
}) {
  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE_CHILDREN);
  const shownEntries = entries.length > visibleCount ? entries.slice(0, visibleCount) : entries;
  const remaining = entries.length - shownEntries.length;

  return (
    <div className="ml-3 border-l border-border/60 pl-2">
      {shownEntries.map(([k, v]) => (
        <JsonNode key={k} name={isArray ? undefined : k} value={v} depth={depth + 1} />
      ))}
      {remaining > 0 && (
        <button
          type="button"
          onClick={() => setVisibleCount((c) => c + LOAD_MORE_STEP)}
          className="my-0.5 rounded px-1.5 py-0.5 font-mono text-[10.5px] text-primary hover:bg-primary/10"
        >
          Show {Math.min(LOAD_MORE_STEP, remaining)} more ({remaining} remaining)
        </button>
      )}
      <div className="pl-4 text-muted-foreground">{closeBracket}</div>
    </div>
  );
}

function JsonNode({ name, value, depth }: { name?: string; value: JsonValue; depth: number }) {
  const [open, setOpen] = useState(depth < 2);

  const isArray = Array.isArray(value);
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- JSON tree viewer inspects arbitrary parsed JSON values
  const isObj = value !== null && typeof value === "object";

  if (!isObj) {
    return (
      <div className="flex items-baseline gap-1 py-0.5 pl-4">
        {name !== undefined && <span className="text-foreground">{name}:</span>}
        <span className={primitiveClass(value)}>{formatPrimitive(value)}</span>
      </div>
    );
  }

  const entries: ReadonlyArray<readonly [string, JsonValue]> = isArray
    ? value.map((v, i) => [String(i), v] as const)
    : Object.entries(value);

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
        <JsonChildrenList
          entries={entries}
          isArray={isArray}
          depth={depth}
          closeBracket={brackets[1]}
        />
      )}
    </div>
  );
}

function primitiveClass(val: JsonPrimitive): string {
  if (val === null) return "text-muted-foreground italic";

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- JSON primitive union discrimination
  if (typeof val === "string") return "text-emerald-600 dark:text-emerald-400 break-all";

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- JSON primitive union discrimination
  if (typeof val === "number") return "text-amber-600 dark:text-amber-400";

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- JSON primitive union discrimination
  if (typeof val === "boolean") return "text-sky-600 dark:text-sky-400";

  return "text-muted-foreground";
}

function formatPrimitive(val: JsonPrimitive): string {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- JSON primitive union discrimination
  if (typeof val === "string") return `"${val}"`;

  return String(val);
}
