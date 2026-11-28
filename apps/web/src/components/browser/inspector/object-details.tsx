import type { ReactNode } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { HintTooltip } from "@/components/ui/tooltip";
import type { ObjectHeadDto } from "@/lib/api";
import { formatBytes } from "@/lib/uploader";

const SHORT_MIME_LABELS = new Map<string, string>(
  Object.entries({
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "DOCX · Word",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "XLSX · Excel",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation":
      "PPTX · PowerPoint",
    "application/vnd.oasis.opendocument.spreadsheet": "ODS · Spreadsheet",
    "application/vnd.oasis.opendocument.text": "ODT · Document",
    "application/vnd.ms-excel": "XLS · Excel",
    "application/msword": "DOC · Word",
    "application/vnd.apache.parquet": "Parquet",
    "application/vnd.sqlite3": "SQLite",
    "application/x-sqlite3": "SQLite",
    "application/octet-stream": "Binary (octet-stream)",
  }),
);

export function formatMimeLabel(contentType: string): string {
  const base = contentType.split(";")[0]?.trim().toLowerCase() ?? "";

  return SHORT_MIME_LABELS.get(base) ?? contentType;
}

const modifiedFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

export function formatModified(value: string | null): string {
  if (!value) return "—";

  const ms = Date.parse(value);

  return Number.isNaN(ms) ? "—" : modifiedFormatter.format(ms);
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[72px_minmax(0,1fr)] items-start gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right break-all">{children}</dd>
    </div>
  );
}

/** Key, size, type, modified time, storage class and ETag for one object. */
export function ObjectDetails({ objectKey, head }: { objectKey: string; head: ObjectHeadDto }) {
  return (
    <dl
      aria-label="Object details"
      className="space-y-2 overflow-hidden rounded-lg border border-border bg-card p-3 font-mono text-[11px]"
    >
      <DetailRow label="Key">{objectKey}</DetailRow>
      <DetailRow label="Size">{formatBytes(head.size)}</DetailRow>
      <DetailRow label="Type">
        <span className="flex min-w-0 justify-end">
          <HintTooltip content={`${head.contentType} (click to copy)`}>
            <button
              type="button"
              aria-label={`Copy MIME type ${head.contentType}`}
              onClick={() => {
                void navigator.clipboard
                  .writeText(head.contentType)
                  .then(() => toast.success("Copied MIME type"))
                  .catch(() => {});
              }}
              className="inline-flex max-w-full min-w-0 items-center overflow-hidden rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <Badge
                variant="concrete"
                className="max-w-full min-w-0 justify-start overflow-hidden"
              >
                <span className="block truncate">{formatMimeLabel(head.contentType)}</span>
              </Badge>
            </button>
          </HintTooltip>
        </span>
      </DetailRow>
      <DetailRow label="Modified">
        {head.lastModified ? (
          <time dateTime={head.lastModified}>{formatModified(head.lastModified)}</time>
        ) : (
          "—"
        )}
      </DetailRow>
      <DetailRow label="Storage">{head.storageClass || "STANDARD"}</DetailRow>
      {head.etag && (
        <DetailRow label="ETag">
          <HintTooltip content={head.etag}>
            <span className="block truncate">{head.etag}</span>
          </HintTooltip>
        </DetailRow>
      )}
    </dl>
  );
}
