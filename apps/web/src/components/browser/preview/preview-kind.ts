export const IMAGE_EXTS = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "avif",
  "gif",
  "ico",
  "bmp",
  "svg",
]);

export const HEIC_EXTS = new Set(["heic", "heif"]);
export const TIFF_EXTS = new Set(["tif", "tiff"]);
export const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "mkv", "m4v", "ogv"]);

export const AUDIO_EXTS = new Set([
  "mp3",
  "wav",
  "ogg",
  "flac",
  "m4a",
  "aac",
  "opus",
  "weba",
  "wma",
]);

export const FONT_EXTS = new Set(["woff2", "woff", "ttf", "otf"]);
export const ARCHIVE_EXTS = new Set(["zip"]);
export const SPREADSHEET_EXTS = new Set(["xlsx", "xls", "ods"]);
export const DOCX_EXTS = new Set(["docx"]);
export const PARQUET_EXTS = new Set(["parquet"]);
export const SQLITE_EXTS = new Set(["sqlite", "sqlite3", "db"]);
export const MODEL_3D_EXTS = new Set(["glb", "gltf", "stl", "obj"]);
export const CSV_EXTS = new Set(["csv", "tsv"]);
export const MD_EXTS = new Set(["md", "mdx"]);
export const HTML_EXTS = new Set(["html", "htm"]);

export const TEXT_CODE_EXTS = new Set([
  "json",
  "jsonc",
  "jsonl",
  "ndjson",
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "html",
  "htm",
  "css",
  "scss",
  "sass",
  "less",
  "yaml",
  "yml",
  "toml",
  "ini",
  "env",
  "conf",
  "cfg",
  "properties",
  "sql",
  "graphql",
  "gql",
  "xml",
  "sh",
  "bash",
  "zsh",
  "fish",
  "ps1",
  "bat",
  "cmd",
  "py",
  "go",
  "rs",
  "php",
  "java",
  "kt",
  "kts",
  "swift",
  "rb",
  "lua",
  "zig",
  "r",
  "c",
  "h",
  "cpp",
  "hpp",
  "cs",
  "dart",
  "scala",
  "ex",
  "exs",
  "erl",
  "hs",
  "ml",
  "groovy",
  "gradle",
  "svelte",
  "vue",
  "astro",
  "prisma",
  "tf",
  "hcl",
  "proto",
  "cmake",
  "nix",
  "diff",
  "patch",
  "srt",
  "vtt",
  "dockerfile",
  "makefile",
  "license",
  "gitignore",
  "dockerignore",
  "editorconfig",
  "txt",
  "log",
]);

export const MAX_AUTO_TEXT_BYTES = 2 * 1024 * 1024; // 2 MB auto-load cap

export type PreviewKind =
  | "image"
  | "heic"
  | "tiff"
  | "video"
  | "audio"
  | "pdf"
  | "font"
  | "archive"
  | "spreadsheet"
  | "docx"
  | "parquet"
  | "sqlite"
  | "model3d"
  | "markdown"
  | "csv"
  | "html"
  | "json"
  | "text"
  | "binary";

export function getExt(key: string): string {
  const filename = key.split("/").pop()?.toLowerCase() ?? "";

  if (filename.startsWith(".") && !filename.slice(1).includes(".")) {
    return filename.slice(1);
  }

  return filename.includes(".") ? filename.split(".").pop()! : filename;
}

export function detectPreviewKind(key: string, contentType: string): PreviewKind {
  const ext = getExt(key);
  const mime = contentType.toLowerCase();

  if (HEIC_EXTS.has(ext) || mime === "image/heic" || mime === "image/heif") return "heic";

  if (TIFF_EXTS.has(ext) || mime === "image/tiff") return "tiff";

  if (IMAGE_EXTS.has(ext) || mime.startsWith("image/")) return "image";

  if (VIDEO_EXTS.has(ext) || mime.startsWith("video/")) return "video";

  if (AUDIO_EXTS.has(ext) || mime.startsWith("audio/")) return "audio";

  if (ext === "pdf" || mime === "application/pdf") return "pdf";

  if (FONT_EXTS.has(ext) || mime.startsWith("font/")) return "font";

  if (ARCHIVE_EXTS.has(ext) || mime === "application/zip") return "archive";

  if (
    SPREADSHEET_EXTS.has(ext) ||
    mime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
    mime === "application/vnd.ms-excel" ||
    mime === "application/vnd.oasis.opendocument.spreadsheet"
  ) {
    return "spreadsheet";
  }

  if (
    DOCX_EXTS.has(ext) ||
    mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    return "docx";
  }

  if (PARQUET_EXTS.has(ext) || mime === "application/vnd.apache.parquet") return "parquet";

  if (
    SQLITE_EXTS.has(ext) ||
    mime === "application/vnd.sqlite3" ||
    mime === "application/x-sqlite3"
  ) {
    return "sqlite";
  }

  if (
    MODEL_3D_EXTS.has(ext) ||
    mime === "model/gltf-binary" ||
    mime === "model/gltf+json" ||
    mime === "model/stl"
  ) {
    return "model3d";
  }

  if (MD_EXTS.has(ext) || mime === "text/markdown") return "markdown";

  if (CSV_EXTS.has(ext) || mime === "text/csv") return "csv";

  if (HTML_EXTS.has(ext) || mime === "text/html") return "html";

  if (ext === "json" || mime === "application/json") return "json";

  if (TEXT_CODE_EXTS.has(ext) || mime.startsWith("text/")) return "text";

  return "binary";
}
