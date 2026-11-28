import { useEffect, useState } from "react";
import {
  asyncBufferFromUrl,
  cachedAsyncBuffer,
  parquetMetadataAsync,
  parquetReadObjects,
} from "hyparquet";
import { compressors } from "hyparquet-compressors";
import { Database, Maximize2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HintTooltip } from "@/components/ui/tooltip";

/** Rows read for the preview: only the row groups holding them are fetched. */
export const PARQUET_PREVIEW_ROWS = 100;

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
  const loadKey = `${url}::${size}`;

  const [state, setState] = useState<{
    key: string | null;
    columns: ColumnInfo[];
    rows: Record<string, string>[];
    totalRows: number;
    error: string | null;
  }>({ key: null, columns: [], rows: [], totalRows: 0, error: null });

  const [tab, setTab] = useState<"data" | "schema">("data");

  useEffect(() => {
    let cancelled = false;

    async function load() {
      // Footer + needed column chunks via HTTP Range; cached so the footer is read once
      const file = cachedAsyncBuffer(await asyncBufferFromUrl({ url, byteLength: size }));
      const metadata = await parquetMetadataAsync(file);

      const schemaCols: ColumnInfo[] = metadata.schema
        .slice(1)
        .filter((s) => s.type !== undefined)
        .map((s) => ({
          name: s.name,
          type: String(s.logical_type?.type ?? s.converted_type ?? s.type ?? "UNKNOWN"),
        }));

      const data = await parquetReadObjects({
        file,
        metadata,
        compressors,
        rowStart: 0,
        rowEnd: Math.min(Number(metadata.num_rows), PARQUET_PREVIEW_ROWS),
      });

      const formattedRows: Record<string, string>[] = data.map((rawRow) => {
        const formatted: Record<string, string> = {};

        for (const col of schemaCols) {
          formatted[col.name] = formatCell(rawRow[col.name]);
        }

        return formatted;
      });

      if (!cancelled) {
        setState({
          key: loadKey,
          columns: schemaCols,
          rows: formattedRows,
          totalRows: Number(metadata.num_rows),
          error: null,
        });
      }
    }

    load().catch((err) => {
      if (!cancelled) {
        setState({
          key: loadKey,
          columns: [],
          rows: [],
          totalRows: 0,
          error: err instanceof Error ? err.message : "Failed to read Parquet file",
        });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [url, size, loadKey]);

  if (state.key !== loadKey) {
    return (
      <div className="flex h-48 items-center justify-center rounded-lg border border-border bg-muted/40 font-mono text-xs text-muted-foreground">
        Reading Parquet schema &amp; rows...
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

  const { columns, rows, totalRows } = state;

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
                      {row[c.name] ?? "null"}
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

type ParquetCellValue =
  | string
  | number
  | boolean
  | bigint
  | Date
  | null
  | undefined
  | ParquetCellValue[]
  | { [key: string]: ParquetCellValue };

function formatCell(val: ParquetCellValue): string {
  if (val === null || val === undefined) return "null";

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Parquet cell union discrimination
  if (typeof val === "bigint") return val.toString();

  if (val instanceof Date) return val.toISOString();

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Parquet cell union discrimination
  if (typeof val === "object") return JSON.stringify(val);

  return String(val);
}
