import DOMPurify from "dompurify";
import { marked } from "marked";
import { useMemo } from "react";
import { cn } from "@/lib/utils";

interface FrontmatterEntry {
  key: string;
  value: string;
}

interface FrontmatterResult {
  frontmatter: FrontmatterEntry[];
  rest: string;
}

interface PreprocessMdxResult {
  imports: string[];
  body: string;
}

interface ParsedMarkdown {
  frontmatter: FrontmatterEntry[];
  imports: string[];
  body: string;
}

const CALLOUT_TAGS = new Set([
  "callout",
  "note",
  "tip",
  "warning",
  "caution",
  "important",
  "alert",
  "aside",
  "info",
  "danger",
]);

function stripQuotes(raw: string): string {
  const trimmed = raw.trim();

  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }

  return trimmed;
}

function parseFrontmatter(source: string): FrontmatterResult {
  const normalized = source.replace(/\r\n/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);

  if (!match) {
    return { frontmatter: [], rest: normalized };
  }

  const yamlBlock = match[1] ?? "";
  const rest = normalized.slice(match[0].length);
  const entries: FrontmatterEntry[] = [];
  let currentListKey: string | null = null;
  let currentListValues: string[] = [];

  const flushList = () => {
    if (currentListKey) {
      entries.push({ key: currentListKey, value: currentListValues.join(", ") });
      currentListKey = null;
      currentListValues = [];
    }
  };

  for (const line of yamlBlock.split("\n")) {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#")) continue;

    if (currentListKey && trimmed.startsWith("- ")) {
      currentListValues.push(stripQuotes(trimmed.slice(2)));
      continue;
    }

    flushList();
    const colonIdx = trimmed.indexOf(":");

    if (colonIdx <= 0) continue;

    const key = trimmed.slice(0, colonIdx).trim();
    const rawValue = trimmed.slice(colonIdx + 1).trim();

    if (!rawValue) {
      currentListKey = key;
      currentListValues = [];
    } else if (rawValue.startsWith("[") && rawValue.endsWith("]")) {
      const items = rawValue
        .slice(1, -1)
        .split(",")
        .map((item) => stripQuotes(item))
        .filter(Boolean);

      entries.push({ key, value: items.join(", ") });
    } else {
      entries.push({ key, value: stripQuotes(rawValue) });
    }
  }

  flushList();

  return { frontmatter: entries, rest };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Preprocess MDX outside fenced code blocks so:
 * - top-level `import` / `export` statements are extracted cleanly
 * - PascalCase JSX tags (<Callout>, <Badge />, etc.) render as structured
 *   visual blocks instead of being stripped by DOMPurify
 */
function preprocessMdx(source: string): PreprocessMdxResult {
  const lines = source.split("\n");
  const imports: string[] = [];
  const outLines: string[] = [];
  let inFence = false;

  for (const line of lines) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      outLines.push(line);
      continue;
    }

    if (
      !inFence &&
      /^\s*(?:import\s+.+\s+from\s+["'].+["'];?|import\s+["'].+["'];?)\s*$/.test(line)
    ) {
      imports.push(line.trim());
      continue;
    }

    if (!inFence && /^\s*export\s+(?:const|let|var|default|function)\s+/.test(line)) {
      imports.push(line.trim());
      continue;
    }

    outLines.push(line);
  }

  // Split by fenced code blocks so we only transform JSX outside code fences
  const segments = outLines.join("\n").split(/(```[\s\S]*?```|~~~[\s\S]*?~~~)/g);

  const transformed = segments.map((segment, index) => {
    if (index % 2 === 1) return segment;

    // 1) Self-closing PascalCase JSX components: <ComponentName prop="val" />
    let next = segment.replace(
      /<([A-Z][A-Za-z0-9.]*)(\s+[^<>]*?)?\s*\/>/g,
      (_full, tagName: string, attrs = "") => {
        const cleanAttrs = attrs.trim();

        const label = cleanAttrs
          ? `&lt;${escapeHtml(tagName)} ${escapeHtml(cleanAttrs)} /&gt;`
          : `&lt;${escapeHtml(tagName)} /&gt;`;

        return `<span class="kova-mdx-chip">${label}</span>`;
      },
    );

    // 2) Paired PascalCase JSX container components: <Callout type="tip">...</Callout>
    next = next.replace(
      /<([A-Z][A-Za-z0-9.]*)(\s+[^<>]*?)?>([\s\S]*?)<\/\1>/g,
      (_full, tagName: string, attrs = "", inner: string) => {
        const cleanAttrs = attrs.trim();
        const isCallout = CALLOUT_TAGS.has(tagName.toLowerCase());
        const innerHtml = marked.parse(inner.trim(), { async: false, gfm: true });

        const headerText = cleanAttrs
          ? `${escapeHtml(tagName)} · ${escapeHtml(cleanAttrs)}`
          : escapeHtml(tagName);

        if (isCallout) {
          return `\n<div class="kova-mdx-callout" data-mdx-tag="${escapeHtml(tagName.toLowerCase())}"><div class="kova-mdx-label">${headerText}</div><div class="kova-mdx-body">${innerHtml}</div></div>\n`;
        }

        return `\n<div class="kova-mdx-component"><div class="kova-mdx-label">&lt;${headerText}&gt;</div><div class="kova-mdx-body">${innerHtml}</div></div>\n`;
      },
    );

    return next;
  });

  return { imports, body: transformed.join("") };
}

function parseDocument(content: string, isMdx: boolean): ParsedMarkdown {
  const { frontmatter, rest } = parseFrontmatter(content);

  if (!isMdx) {
    return { frontmatter, imports: [], body: rest };
  }

  const { imports, body } = preprocessMdx(rest);

  return { frontmatter, imports, body };
}

export function MarkdownPreview({
  content,
  isMdx = false,
  expanded = false,
}: {
  content: string;
  isMdx?: boolean;
  expanded?: boolean;
}) {
  const parsed = useMemo(() => parseDocument(content, isMdx), [content, isMdx]);

  const sanitizedHtml = useMemo(() => {
    const rawHtml = marked.parse(parsed.body, { async: false, gfm: true });

    return DOMPurify.sanitize(rawHtml, {
      ADD_ATTR: ["data-mdx-tag"],
    });
  }, [parsed.body]);

  return (
    <div
      className={cn(
        expanded
          ? "mx-auto max-w-3xl space-y-4"
          : "max-h-80 space-y-3 overflow-auto rounded-lg border border-border bg-card p-3.5",
      )}
    >
      {parsed.frontmatter.length > 0 && (
        <div className="rounded-md border border-border bg-muted/50 px-3 py-2">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="font-mono text-[10px] font-medium tracking-wider text-muted-foreground uppercase">
              Frontmatter
            </span>
            {isMdx && (
              <span className="rounded bg-primary/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-primary">
                MDX
              </span>
            )}
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            {parsed.frontmatter.map((entry) => (
              <div key={entry.key} className="contents">
                <dt className="font-mono text-[11px] text-muted-foreground">{entry.key}</dt>
                <dd className="min-w-0 break-words font-medium text-foreground">{entry.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      {parsed.imports.length > 0 && (
        <details className="rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-[11px]">
          <summary className="cursor-pointer select-none font-mono text-[10px] text-muted-foreground">
            MDX imports & exports ({parsed.imports.length})
          </summary>
          <pre className="mt-1.5 overflow-x-auto font-mono text-[10px] leading-relaxed text-muted-foreground">
            {parsed.imports.join("\n")}
          </pre>
        </details>
      )}

      <div
        className={cn("kova-prose", !expanded && "kova-prose-compact")}
        dangerouslySetInnerHTML={{ __html: sanitizedHtml }}
      />
    </div>
  );
}
