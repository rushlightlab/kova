import { useEffect, useState } from "react";
import initSqlJs from "sql.js";
import sqlWasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { Database, Maximize2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HintTooltip } from "@/components/ui/tooltip";
import { formatBytes } from "@/lib/uploader";

interface TableSnapshot {
  name: string;
  columns: string[];
  rows: unknown[][];
  totalRows: number;
}

const MAX_SQLITE_BYTES = 25 * 1024 * 1024; // 25 MB cap

export default function SqliteViewer({
  url,
  size,
  fullscreen = false,
  onExpand,
}: {
  url: string;
  size: number;
  fullscreen?: boolean;
  onExpand?: () => void;
}) {
  const tooLarge = size > MAX_SQLITE_BYTES;
  const loadKey = `${url}::${fullscreen ? "1" : "0"}`;

  const [state, setState] = useState<{
    key: string | null;
    tables: TableSnapshot[];
    error: string | null;
  }>({ key: null, tables: [], error: null });

  const [selection, setSelection] = useState<{ key: string; idx: number }>({
    key: loadKey,
    idx: 0,
  });

  useEffect(() => {
    if (tooLarge) return;
    let cancelled = false;

    async function load() {
      const [SQL, buf] = await Promise.all([
        initSqlJs({ locateFile: () => sqlWasmUrl }),
        fetch(url).then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);

          return r.arrayBuffer();
        }),
      ]);

      const db = new SQL.Database(new Uint8Array(buf));

      try {
        const tableRes = db.exec(
          "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;",
        );

        const tableNames = (tableRes[0]?.values ?? []).map((v) => String(v[0]));
        const limit = fullscreen ? 250 : 60;

        const snapshots: TableSnapshot[] = tableNames.map((name) => {
          const safeName = `"${name.replace(/"/g, '""')}"`;
          const countRes = db.exec(`SELECT COUNT(*) FROM ${safeName};`);
          const totalRows = Number(countRes[0]?.values[0]?.[0] ?? 0);
          const dataRes = db.exec(`SELECT * FROM ${safeName} LIMIT ${limit};`);

          return {
            name,
            columns: dataRes[0]?.columns ?? [],
            rows: dataRes[0]?.values ?? [],
            totalRows,
          };
        });

        if (!cancelled) setState({ key: loadKey, tables: snapshots, error: null });
      } finally {
        db.close();
      }
    }

    load().catch((err) => {
      if (!cancelled) {
        setState({
          key: loadKey,
          tables: [],
          error: err instanceof Error ? err.message : "Failed to open SQLite database",
        });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [url, loadKey, tooLarge, fullscreen]);

  if (tooLarge) {
    return (
      <div className="rounded-lg border border-border bg-muted/40 p-4 font-mono text-xs text-muted-foreground">
        SQLite database is {formatBytes(size)} (inline preview is capped at 25 MB).
      </div>
    );
  }

  if (state.key !== loadKey) {
    return (
      <div className="flex h-48 items-center justify-center rounded-lg border border-border bg-muted/40 font-mono text-xs text-muted-foreground">
        Opening SQLite database...
      </div>
    );
  }

  if (state.error) {
    return (
      <div className="rounded-lg border border-border bg-muted/40 p-4 font-mono text-xs text-muted-foreground">
        {state.error}
      </div>
    );
  }

  const tables = state.tables;
  const activeIdx = selection.key === loadKey ? selection.idx : 0;
  const active = tables[activeIdx];

  if (!active) {
    return (
      <div className="rounded-lg border border-border bg-muted/40 p-4 font-mono text-xs text-muted-foreground">
        No user tables found in database.
      </div>
    );
  }

  return (
    <div
      className={`flex flex-col overflow-hidden rounded-lg border border-border bg-card ${fullscreen ? "h-full" : "max-h-80"}`}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/50 px-2.5 py-1.5">
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
          <Database className="mr-1 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          {tables.map((t, idx) => (
            <button
              key={t.name}
              type="button"
              onClick={() => setSelection({ key: loadKey, idx })}
              className={`shrink-0 rounded px-2 py-0.5 font-mono text-[11px] transition-colors ${
                idx === activeIdx
                  ? "bg-foreground text-background"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground"
              }`}
            >
              {t.name} ({t.totalRows})
            </button>
          ))}
        </div>
        {!fullscreen && onExpand && (
          <HintTooltip content="Expand fullscreen">
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={onExpand}
              aria-label="Expand fullscreen"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </Button>
          </HintTooltip>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse font-mono text-[10.5px]">
          <thead className="sticky top-0 bg-muted">
            <tr>
              {active.columns.map((col) => (
                <th
                  key={col}
                  className="border-b border-border px-2.5 py-1.5 text-left font-medium whitespace-nowrap"
                >
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {active.rows.map((row, rIdx) => (
              <tr key={rIdx} className="border-b border-border/50 hover:bg-muted/30">
                {row.map((cell, cIdx) => (
                  <td key={cIdx} className="px-2.5 py-1 text-muted-foreground whitespace-nowrap">
                    {cell === null ? "NULL" : String(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
