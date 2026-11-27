import { useEffect, useState } from "react";
import initSqlJs from "sql.js";
import sqlWasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { Database, Maximize2 } from "lucide-react";
import { Button } from "@/components/ui/button";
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
  const [tables, setTables] = useState<TableSnapshot[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setActiveIdx(0);

    if (size > MAX_SQLITE_BYTES) {
      setError(`SQLite database is ${formatBytes(size)} (inline preview is capped at 25 MB).`);
      setLoading(false);
      return;
    }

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
            rows: (dataRes[0]?.values as unknown[][]) ?? [],
            totalRows,
          };
        });

        if (!cancelled) setTables(snapshots);
      } finally {
        db.close();
      }
    }

    load()
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to open SQLite database");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [url, size, fullscreen]);

  if (loading) {
    return (
      <div className="flex h-48 items-center justify-center rounded-lg border border-border bg-muted/40 font-mono text-xs text-muted-foreground">
        Opening SQLite database...
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-lg border border-border bg-muted/40 p-4 font-mono text-xs text-muted-foreground">
        {error}
      </div>
    );
  }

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
              onClick={() => setActiveIdx(idx)}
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
          <Button variant="ghost" size="icon-xs" onClick={onExpand} title="Expand fullscreen">
            <Maximize2 className="h-3.5 w-3.5" />
          </Button>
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
