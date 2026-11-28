import type { StreamParser } from "@codemirror/language";
import type { Extension } from "@codemirror/state";

type LanguageLoader = () => Promise<Extension>;

/** Wraps a CodeMirror 5-style mode from @codemirror/legacy-modes. */
async function legacy<State>(load: () => Promise<StreamParser<State>>): Promise<Extension> {
  const [{ StreamLanguage }, mode] = await Promise.all([import("@codemirror/language"), load()]);

  return StreamLanguage.define(mode);
}

const javascript = (opts: { jsx?: boolean; typescript?: boolean }) => async () =>
  (await import("@codemirror/lang-javascript")).javascript(opts);

const LOADERS: ReadonlyMap<string, LanguageLoader> = new Map<string, LanguageLoader>([
  ["js", javascript({})],
  ["mjs", javascript({})],
  ["cjs", javascript({})],
  ["jsx", javascript({ jsx: true })],
  ["ts", javascript({ typescript: true })],
  ["tsx", javascript({ jsx: true, typescript: true })],
  ["json", async () => (await import("@codemirror/lang-json")).json()],
  ["jsonc", async () => (await import("@codemirror/lang-json")).json()],
  ["md", async () => (await import("@codemirror/lang-markdown")).markdown()],
  ["mdx", async () => (await import("@codemirror/lang-markdown")).markdown()],
  ["html", async () => (await import("@codemirror/lang-html")).html()],
  ["htm", async () => (await import("@codemirror/lang-html")).html()],
  ["vue", async () => (await import("@codemirror/lang-html")).html()],
  ["svelte", async () => (await import("@codemirror/lang-html")).html()],
  ["css", async () => (await import("@codemirror/lang-css")).css()],
  ["scss", async () => (await import("@codemirror/lang-css")).css()],
  ["less", async () => (await import("@codemirror/lang-css")).css()],
  ["py", async () => (await import("@codemirror/lang-python")).python()],
  ["sql", async () => (await import("@codemirror/lang-sql")).sql()],
  ["xml", async () => (await import("@codemirror/lang-xml")).xml()],
  ["svg", async () => (await import("@codemirror/lang-xml")).xml()],
  ["yaml", async () => (await import("@codemirror/lang-yaml")).yaml()],
  ["yml", async () => (await import("@codemirror/lang-yaml")).yaml()],
  ["sh", () => legacy(async () => (await import("@codemirror/legacy-modes/mode/shell")).shell)],
  ["bash", () => legacy(async () => (await import("@codemirror/legacy-modes/mode/shell")).shell)],
  ["zsh", () => legacy(async () => (await import("@codemirror/legacy-modes/mode/shell")).shell)],
  ["env", () => legacy(async () => (await import("@codemirror/legacy-modes/mode/shell")).shell)],
  ["toml", () => legacy(async () => (await import("@codemirror/legacy-modes/mode/toml")).toml)],
  [
    "ini",
    () => legacy(async () => (await import("@codemirror/legacy-modes/mode/properties")).properties),
  ],
  [
    "conf",
    () => legacy(async () => (await import("@codemirror/legacy-modes/mode/properties")).properties),
  ],
  [
    "properties",
    () => legacy(async () => (await import("@codemirror/legacy-modes/mode/properties")).properties),
  ],
  ["go", () => legacy(async () => (await import("@codemirror/legacy-modes/mode/go")).go)],
  ["rs", () => legacy(async () => (await import("@codemirror/legacy-modes/mode/rust")).rust)],
  ["rb", () => legacy(async () => (await import("@codemirror/legacy-modes/mode/ruby")).ruby)],
  ["lua", () => legacy(async () => (await import("@codemirror/legacy-modes/mode/lua")).lua)],
  ["swift", () => legacy(async () => (await import("@codemirror/legacy-modes/mode/swift")).swift)],
  [
    "dockerfile",
    () => legacy(async () => (await import("@codemirror/legacy-modes/mode/dockerfile")).dockerFile),
  ],
  ["c", () => legacy(async () => (await import("@codemirror/legacy-modes/mode/clike")).c)],
  ["h", () => legacy(async () => (await import("@codemirror/legacy-modes/mode/clike")).c)],
  ["cpp", () => legacy(async () => (await import("@codemirror/legacy-modes/mode/clike")).cpp)],
  ["hpp", () => legacy(async () => (await import("@codemirror/legacy-modes/mode/clike")).cpp)],
  ["java", () => legacy(async () => (await import("@codemirror/legacy-modes/mode/clike")).java)],
  ["kt", () => legacy(async () => (await import("@codemirror/legacy-modes/mode/clike")).kotlin)],
  ["cs", () => legacy(async () => (await import("@codemirror/legacy-modes/mode/clike")).csharp)],
  ["scala", () => legacy(async () => (await import("@codemirror/legacy-modes/mode/clike")).scala)],
  ["dart", () => legacy(async () => (await import("@codemirror/legacy-modes/mode/clike")).dart)],
  ["php", () => legacy(async () => (await import("@codemirror/legacy-modes/mode/clike")).c)],
  ["diff", () => legacy(async () => (await import("@codemirror/legacy-modes/mode/diff")).diff)],
  ["patch", () => legacy(async () => (await import("@codemirror/legacy-modes/mode/diff")).diff)],
]);

/** Lazily loads syntax highlighting for a file extension; null for plain text. */
export async function loadLanguage(ext: string): Promise<Extension | null> {
  const loader = LOADERS.get(ext.toLowerCase());

  if (!loader) return null;

  try {
    return await loader();
  } catch {
    return null;
  }
}
