import { cn } from "@/lib/utils";

interface FormatVisual {
  kind: "doc" | "image" | "svg" | "video" | "audio" | "archive" | "database" | "model3d" | "font";
  tag?: string;
  accent: string;
}

const EXT_VISUALS = new Map<string, FormatVisual>([
  // PDF
  ["pdf", { kind: "doc", tag: "PDF", accent: "text-red-500 dark:text-red-400" }],
  // Word / Docs
  ["docx", { kind: "doc", tag: "DOC", accent: "text-blue-500 dark:text-blue-400" }],
  ["doc", { kind: "doc", tag: "DOC", accent: "text-blue-500 dark:text-blue-400" }],
  ["odt", { kind: "doc", tag: "ODT", accent: "text-blue-500 dark:text-blue-400" }],
  ["rtf", { kind: "doc", tag: "RTF", accent: "text-blue-500 dark:text-blue-400" }],
  // Spreadsheets & tabular
  ["xlsx", { kind: "doc", tag: "XLS", accent: "text-emerald-600 dark:text-emerald-400" }],
  ["xls", { kind: "doc", tag: "XLS", accent: "text-emerald-600 dark:text-emerald-400" }],
  ["ods", { kind: "doc", tag: "ODS", accent: "text-emerald-600 dark:text-emerald-400" }],
  ["csv", { kind: "doc", tag: "CSV", accent: "text-emerald-600 dark:text-emerald-400" }],
  ["tsv", { kind: "doc", tag: "TSV", accent: "text-emerald-600 dark:text-emerald-400" }],
  // Data / Columnar / DB
  ["parquet", { kind: "doc", tag: "PQ", accent: "text-cyan-600 dark:text-cyan-400" }],
  ["sqlite", { kind: "database", accent: "text-cyan-600 dark:text-cyan-400" }],
  ["sqlite3", { kind: "database", accent: "text-cyan-600 dark:text-cyan-400" }],
  ["db", { kind: "database", accent: "text-cyan-600 dark:text-cyan-400" }],
  // Markdown
  ["md", { kind: "doc", tag: "MD", accent: "text-indigo-500 dark:text-indigo-400" }],
  ["mdx", { kind: "doc", tag: "MDX", accent: "text-indigo-500 dark:text-indigo-400" }],
  // JSON / Config
  ["json", { kind: "doc", tag: "{}", accent: "text-amber-600 dark:text-amber-400" }],
  ["jsonl", { kind: "doc", tag: "{}", accent: "text-amber-600 dark:text-amber-400" }],
  ["ndjson", { kind: "doc", tag: "{}", accent: "text-amber-600 dark:text-amber-400" }],
  ["yaml", { kind: "doc", tag: "YML", accent: "text-amber-600 dark:text-amber-400" }],
  ["yml", { kind: "doc", tag: "YML", accent: "text-amber-600 dark:text-amber-400" }],
  ["toml", { kind: "doc", tag: "TML", accent: "text-amber-600 dark:text-amber-400" }],
  ["ini", { kind: "doc", tag: "INI", accent: "text-amber-600 dark:text-amber-400" }],
  ["env", { kind: "doc", tag: "ENV", accent: "text-amber-600 dark:text-amber-400" }],
  // Markup / Web
  ["html", { kind: "doc", tag: "HTM", accent: "text-orange-500 dark:text-orange-400" }],
  ["htm", { kind: "doc", tag: "HTM", accent: "text-orange-500 dark:text-orange-400" }],
  ["xml", { kind: "doc", tag: "XML", accent: "text-orange-500 dark:text-orange-400" }],
  ["css", { kind: "doc", tag: "CSS", accent: "text-sky-500 dark:text-sky-400" }],
  ["scss", { kind: "doc", tag: "CSS", accent: "text-pink-500 dark:text-pink-400" }],
  // Code
  ["ts", { kind: "doc", tag: "TS", accent: "text-sky-600 dark:text-sky-400" }],
  ["tsx", { kind: "doc", tag: "TSX", accent: "text-sky-600 dark:text-sky-400" }],
  ["js", { kind: "doc", tag: "JS", accent: "text-yellow-600 dark:text-yellow-400" }],
  ["jsx", { kind: "doc", tag: "JSX", accent: "text-yellow-600 dark:text-yellow-400" }],
  ["py", { kind: "doc", tag: "PY", accent: "text-sky-500 dark:text-sky-400" }],
  ["go", { kind: "doc", tag: "GO", accent: "text-cyan-500 dark:text-cyan-400" }],
  ["rs", { kind: "doc", tag: "RS", accent: "text-orange-600 dark:text-orange-400" }],
  ["sql", { kind: "doc", tag: "SQL", accent: "text-cyan-600 dark:text-cyan-400" }],
  ["sh", { kind: "doc", tag: "SH", accent: "text-emerald-600 dark:text-emerald-400" }],
  ["bash", { kind: "doc", tag: "SH", accent: "text-emerald-600 dark:text-emerald-400" }],
  ["graphql", { kind: "doc", tag: "GQL", accent: "text-pink-500 dark:text-pink-400" }],
  ["java", { kind: "doc", tag: "JAV", accent: "text-orange-500 dark:text-orange-400" }],
  ["c", { kind: "doc", tag: "C", accent: "text-blue-500 dark:text-blue-400" }],
  ["cpp", { kind: "doc", tag: "C++", accent: "text-blue-500 dark:text-blue-400" }],
  // Images
  ["png", { kind: "image", accent: "text-rose-500 dark:text-rose-400" }],
  ["jpg", { kind: "image", accent: "text-rose-500 dark:text-rose-400" }],
  ["jpeg", { kind: "image", accent: "text-rose-500 dark:text-rose-400" }],
  ["webp", { kind: "image", accent: "text-rose-500 dark:text-rose-400" }],
  ["avif", { kind: "image", accent: "text-rose-500 dark:text-rose-400" }],
  ["gif", { kind: "image", accent: "text-rose-500 dark:text-rose-400" }],
  ["bmp", { kind: "image", accent: "text-rose-500 dark:text-rose-400" }],
  ["ico", { kind: "image", accent: "text-rose-500 dark:text-rose-400" }],
  ["heic", { kind: "image", accent: "text-rose-500 dark:text-rose-400" }],
  ["heif", { kind: "image", accent: "text-rose-500 dark:text-rose-400" }],
  ["tif", { kind: "image", accent: "text-rose-500 dark:text-rose-400" }],
  ["tiff", { kind: "image", accent: "text-rose-500 dark:text-rose-400" }],
  ["svg", { kind: "svg", accent: "text-fuchsia-500 dark:text-fuchsia-400" }],
  // Video
  ["mp4", { kind: "video", accent: "text-purple-500 dark:text-purple-400" }],
  ["webm", { kind: "video", accent: "text-purple-500 dark:text-purple-400" }],
  ["mov", { kind: "video", accent: "text-purple-500 dark:text-purple-400" }],
  ["mkv", { kind: "video", accent: "text-purple-500 dark:text-purple-400" }],
  ["m4v", { kind: "video", accent: "text-purple-500 dark:text-purple-400" }],
  // Audio
  ["mp3", { kind: "audio", accent: "text-teal-500 dark:text-teal-400" }],
  ["wav", { kind: "audio", accent: "text-teal-500 dark:text-teal-400" }],
  ["ogg", { kind: "audio", accent: "text-teal-500 dark:text-teal-400" }],
  ["flac", { kind: "audio", accent: "text-teal-500 dark:text-teal-400" }],
  ["m4a", { kind: "audio", accent: "text-teal-500 dark:text-teal-400" }],
  ["aac", { kind: "audio", accent: "text-teal-500 dark:text-teal-400" }],
  ["opus", { kind: "audio", accent: "text-teal-500 dark:text-teal-400" }],
  // Archives
  ["zip", { kind: "archive", accent: "text-amber-600 dark:text-amber-400" }],
  ["tar", { kind: "archive", accent: "text-amber-600 dark:text-amber-400" }],
  ["gz", { kind: "archive", accent: "text-amber-600 dark:text-amber-400" }],
  ["tgz", { kind: "archive", accent: "text-amber-600 dark:text-amber-400" }],
  ["bz2", { kind: "archive", accent: "text-amber-600 dark:text-amber-400" }],
  ["xz", { kind: "archive", accent: "text-amber-600 dark:text-amber-400" }],
  ["7z", { kind: "archive", accent: "text-amber-600 dark:text-amber-400" }],
  ["rar", { kind: "archive", accent: "text-amber-600 dark:text-amber-400" }],
  // 3D Models
  ["glb", { kind: "model3d", accent: "text-violet-500 dark:text-violet-400" }],
  ["gltf", { kind: "model3d", accent: "text-violet-500 dark:text-violet-400" }],
  ["stl", { kind: "model3d", accent: "text-violet-500 dark:text-violet-400" }],
  ["obj", { kind: "model3d", accent: "text-violet-500 dark:text-violet-400" }],
  // Fonts
  ["woff2", { kind: "font", accent: "text-zinc-500 dark:text-zinc-400" }],
  ["woff", { kind: "font", accent: "text-zinc-500 dark:text-zinc-400" }],
  ["ttf", { kind: "font", accent: "text-zinc-500 dark:text-zinc-400" }],
  ["otf", { kind: "font", accent: "text-zinc-500 dark:text-zinc-400" }],
  // Text
  ["txt", { kind: "doc", tag: "TXT", accent: "text-muted-foreground" }],
  ["log", { kind: "doc", tag: "LOG", accent: "text-muted-foreground" }],
]);

function getExtension(filename: string): string {
  const lower = filename.toLowerCase();

  if (lower.endsWith(".tar.gz")) return "tgz";
  const idx = lower.lastIndexOf(".");

  return idx === -1 ? "" : lower.slice(idx + 1);
}

export function FileTypeIcon({
  filename,
  size = "sm",
  className,
}: {
  filename: string;
  size?: "sm" | "md";
  className?: string;
}) {
  const ext = getExtension(filename);
  const visual = EXT_VISUALS.get(ext) ?? { kind: "doc" as const, accent: "text-muted-foreground" };
  const dim = size === "md" ? "h-6 w-6" : "h-[18px] w-[18px]";

  if (visual.kind === "image") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className={cn(dim, "shrink-0", visual.accent, className)}
      >
        <rect x="3" y="3" width="18" height="18" rx="3" />
        <circle cx="8.5" cy="8.5" r="1.5" fill="currentColor" stroke="none" />
        <path d="m21 15-4.5-4.5a1.5 1.5 0 0 0-2.12 0L6 19" />
      </svg>
    );
  }

  if (visual.kind === "svg") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className={cn(dim, "shrink-0", visual.accent, className)}
      >
        <path d="M12 3 4 19h16L12 3Z" />
        <circle cx="12" cy="14" r="2" fill="currentColor" stroke="none" />
      </svg>
    );
  }

  if (visual.kind === "video") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className={cn(dim, "shrink-0", visual.accent, className)}
      >
        <rect x="2.5" y="4" width="19" height="16" rx="3" />
        <polygon points="10,8.5 16,12 10,15.5" fill="currentColor" stroke="none" />
      </svg>
    );
  }

  if (visual.kind === "audio") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
        aria-hidden="true"
        className={cn(dim, "shrink-0", visual.accent, className)}
      >
        <line x1="4" y1="10" x2="4" y2="14" />
        <line x1="8" y1="6" x2="8" y2="18" />
        <line x1="12" y1="3.5" x2="12" y2="20.5" />
        <line x1="16" y1="7" x2="16" y2="17" />
        <line x1="20" y1="10" x2="20" y2="14" />
      </svg>
    );
  }

  if (visual.kind === "archive") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className={cn(dim, "shrink-0", visual.accent, className)}
      >
        <rect x="3" y="4" width="18" height="4" rx="1" />
        <path d="M5 8v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8" />
        <path d="M10 12h4" />
        <path d="M12 8v4" />
      </svg>
    );
  }

  if (visual.kind === "database") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className={cn(dim, "shrink-0", visual.accent, className)}
      >
        <ellipse cx="12" cy="5.5" rx="7.5" ry="3" />
        <path d="M4.5 5.5v13c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3v-13" />
        <path d="M4.5 12c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3" />
      </svg>
    );
  }

  if (visual.kind === "model3d") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className={cn(dim, "shrink-0", visual.accent, className)}
      >
        <path d="M12 2.5 20.5 7v10L12 21.5 3.5 17V7L12 2.5Z" />
        <path d="M12 21.5V12" />
        <path d="M20.5 7 12 12 3.5 7" />
      </svg>
    );
  }

  if (visual.kind === "font") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className={cn(dim, "shrink-0", visual.accent, className)}
      >
        <rect x="3" y="3" width="18" height="18" rx="3" />
        <text
          x="12"
          y="15.5"
          textAnchor="middle"
          fill="currentColor"
          stroke="none"
          fontSize="10"
          fontWeight="700"
          fontFamily="ui-monospace, monospace"
        >
          Aa
        </text>
      </svg>
    );
  }

  // Folded document with optional format pill tag
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={cn(dim, "shrink-0", visual.accent, className)}
    >
      <path
        d="M6 2.5h8.2L19.5 7.8V19.5a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2Z"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
      <path
        d="M14 2.5V8h5.5"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {visual.tag ? (
        <text
          x="12"
          y="17.2"
          textAnchor="middle"
          fill="currentColor"
          fontSize={visual.tag.length >= 3 ? "6.1" : "7.2"}
          fontWeight="700"
          fontFamily="ui-monospace, SFMono-Regular, monospace"
          letterSpacing="-0.03em"
        >
          {visual.tag}
        </text>
      ) : (
        <>
          <line
            x1="8.5"
            y1="13"
            x2="15.5"
            y2="13"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <line
            x1="8.5"
            y1="16.5"
            x2="13.5"
            y2="16.5"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </>
      )}
    </svg>
  );
}
