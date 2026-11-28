import { useMemo } from "react";
import Papa from "papaparse";

export default function CsvTablePreview({
  raw,
  fullscreen = false,
}: {
  raw: string;
  fullscreen?: boolean;
}) {
  const parsed = useMemo(
    () =>
      Papa.parse<string[]>(raw, {
        preview: fullscreen ? 500 : 50,
        skipEmptyLines: true,
      }),
    [raw, fullscreen],
  );

  const rows = parsed.data;

  if (rows.length === 0) {
    return (
      <div className="rounded-lg border border-border p-3 font-mono text-xs text-muted-foreground">
        Empty CSV
      </div>
    );
  }

  const [header, ...body] = rows;

  return (
    <div
      className={`${fullscreen ? "h-full" : "max-h-72"} overflow-auto rounded-lg border border-border`}
    >
      <table className="w-full border-collapse font-mono text-[10.5px]">
        <thead className="sticky top-0 bg-muted">
          <tr>
            {header!.map((cell, i) => (
              <th key={i} className="border-b border-border px-2 py-1.5 text-left font-medium">
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((row, rIdx) => (
            <tr key={rIdx} className="border-b border-border/50">
              {row.map((cell, cIdx) => (
                <td key={cIdx} className="px-2 py-1 text-muted-foreground">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
