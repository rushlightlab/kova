import { useEffect, useState } from "react";
import { asyncBufferFromUrl, parquetMetadataAsync, parquetReadObjects } from "hyparquet";
import { compressors } from "hyparquet-compressors";
import { Database, Maximize2 } from "lucide-react";
import { Button } from "@/components/ui/button";

interface ColumnInfo {
  name: string;
  type: string;
}

export default function ParquetViewer({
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
  const [columns, setColumns] = useState<ColumnInfo[]>([]);
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [totalRows, setTotalRows] = useState<number>(0);
  const [tab, setTab] = useState<"data" | "schema">("data");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    async function load() {
      // Use HTTP Range requests via asyncBufferFromUrl so even multi-GB Parquet files preview fast
      const file = await asyncBufferFromUrl({ url, byteLength: size });
      const metadata = await parquetMetadataAsync(file);
      const schemaCols: ColumnInfo[] = metadata.schema
        .slice(1)
        .filter((s) => s.type !== undefined)
        .map((s) => ({
          name: s.name,
          type: String(s.logical_type?.type ?? s.converted_type ?? s.type ?? "UNKNOWN"),
        }));

      const limit = fullscreen ? 250 : 60;
      const data = await parquetReadObjects({
        file,
        compressors,
        rowStart: 0,
        rowEnd: Math.min(Number(metadata.num_rows), limit),
      });

      if (!cancelled) {
        setColumns(schemaCols);
        setRows(data);
        setTotalRows(Number(metadata.num_rows));
      }
    }

    load()
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to read Parquet file");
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
        Reading Parquet schema & rows...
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

  return (
    <div
      className={`flex flex-col overflow-hidden rounded-lg border border-border bg-card ${fullscreen ? "h-full" : "max-h-80"}`}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/50 px-2.5 py-1.5">
        <div className="flex items-center gap-1">
          <Database className="mr-1 h-3.5 w-3.5 text-muted-foreground" />
          <button
            type="button"
            onClick={() => setTab("data")}
            className={`rounded px-2 py-0.5 font-mono text-[11px] ${
              tab === "data"
                ? "bg-foreground text-background"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            Data ({rows.length}/{totalRows})
          </button>
          <button
            type="button"
            onClick={() => setTab("schema")}
            className={`rounded px-2 py-0.5 font-mono text-[11px] ${
              tab === "schema"
                ? "bg-foreground text-background"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            Schema ({columns.length})
          </button>
        </div>
        {!fullscreen && onExpand && (
          <Button variant="ghost" size="icon-xs" onClick={onExpand} title="Expand fullscreen">
            <Maximize2 className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {tab === "schema" ? (
          <table className="w-full border-collapse font-mono text-[11px]">
            <thead className="sticky top-0 bg-muted">
              <tr>
                <th className="border-b border-border px-2.5 py-1.5 text-left font-medium">
                  Column
                </th>
                <th className="border-b border-border px-2.5 py-1.5 text-left font-medium">Type</th>
              </tr>
            </thead>
            <tbody>
              {columns.map((c) => (
                <tr key={c.name} className="border-b border-border/50">
                  <td className="px-2.5 py-1 text-foreground">{c.name}</td>
                  <td className="px-2.5 py-1 text-muted-foreground">{c.type}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <table className="w-full border-collapse font-mono text-[10.5px]">
            <thead className="sticky top-0 bg-muted">
              <tr>
                {columns.map((c) => (
                  <th
                    key={c.name}
                    className="border-b border-border px-2.5 py-1.5 text-left font-medium whitespace-nowrap"
                  >
                    {c.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={rIdx} className="border-b border-border/50 hover:bg-muted/30">
                  {columns.map((c) => (
                    <td
                      key={c.name}
                      className="px-2.5 py-1 text-muted-foreground whitespace-nowrap"
                    >
                      {formatCell(row[c.name])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function formatCell(val: unknown): string {
  if (val === null || val === undefined) return "null";
  if (typeof val === "bigint") return val.toString();
  if (val instanceof Date) return val.toISOString();
  if (typeof val === "object") return JSON.stringify(val);
  return String(val);
}
