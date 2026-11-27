import { useEffect, useState } from "react";
import * as XLSX from "xlsx";
import { Maximize2, Table2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HintTooltip } from "@/components/ui/tooltip";
import { formatBytes } from "@/lib/uploader";

interface SheetData {
  name: string;
  rows: string[][];
  totalRows: number;
}

const MAX_SHEET_BYTES = 20 * 1024 * 1024; // 20 MB cap

export default function SpreadsheetViewer({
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
  const tooLarge = size > MAX_SHEET_BYTES;
  const loadKey = `${url}::${fullscreen ? "1" : "0"}`;

  const [state, setState] = useState<{
    key: string | null;
    sheets: SheetData[];
    error: string | null;
  }>({ key: null, sheets: [], error: null });

  const [selection, setSelection] = useState<{ key: string; idx: number }>({
    key: loadKey,
    idx: 0,
  });

  useEffect(() => {
    if (tooLarge) return;
    let cancelled = false;

    fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        return res.arrayBuffer();
      })
      .then((buf) => {
        if (cancelled) return;
        const wb = XLSX.read(buf, { type: "array" });
        const maxRows = fullscreen ? 500 : 100;

        const parsed: SheetData[] = wb.SheetNames.map((name) => {
          const sheet = wb.Sheets[name];

          const all = sheet
            ? XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: "" })
            : [];

          return {
            name,
            totalRows: all.length,
            rows: all.slice(0, maxRows).map((r) => r.map((cell) => String(cell ?? ""))),
          };
        });

        setState({ key: loadKey, sheets: parsed, error: null });
      })
      .catch((err) => {
        if (!cancelled) {
          setState({
            key: loadKey,
            sheets: [],
            error: err instanceof Error ? err.message : "Failed to parse spreadsheet",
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
        Spreadsheet is {formatBytes(size)} (inline preview is capped at 20 MB).
      </div>
    );
  }

  if (state.key !== loadKey) {
    return (
      <div className="flex h-48 items-center justify-center rounded-lg border border-border bg-muted/40 font-mono text-xs text-muted-foreground">
        Parsing spreadsheet...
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

  const sheets = state.sheets;
  const activeIdx = selection.key === loadKey ? selection.idx : 0;
  const active = sheets[activeIdx];

  if (!active || active.rows.length === 0) {
    return (
      <div className="rounded-lg border border-border bg-muted/40 p-4 font-mono text-xs text-muted-foreground">
        Empty workbook
      </div>
    );
  }

  const [header, ...body] = active.rows;

  return (
    <div
      className={`flex flex-col overflow-hidden rounded-lg border border-border bg-card ${fullscreen ? "h-full" : "max-h-80"}`}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/50 px-2.5 py-1.5">
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
          <Table2 className="mr-1 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          {sheets.map((s, idx) => (
            <button
              key={s.name}
              type="button"
              onClick={() => setSelection({ key: loadKey, idx })}
              className={`shrink-0 rounded px-2 py-0.5 font-mono text-[11px] transition-colors ${
                idx === activeIdx
                  ? "bg-foreground text-background"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground"
              }`}
            >
              {s.name}
            </button>
          ))}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="font-mono text-[10px] text-muted-foreground">
            {active.totalRows} rows
          </span>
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
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse font-mono text-[10.5px]">
          <thead className="sticky top-0 bg-muted">
            <tr>
              {header!.map((cell, i) => (
                <th
                  key={i}
                  className="border-b border-border px-2.5 py-1.5 text-left font-medium whitespace-nowrap"
                >
                  {cell || `Col ${i + 1}`}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((row, rIdx) => (
              <tr key={rIdx} className="border-b border-border/50 hover:bg-muted/30">
                {header!.map((_, cIdx) => (
                  <td key={cIdx} className="px-2.5 py-1 text-muted-foreground whitespace-nowrap">
                    {row[cIdx] ?? ""}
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
