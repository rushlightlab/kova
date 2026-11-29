import { useEffect, useRef } from "react";
import { indentWithTab } from "@codemirror/commands";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { basicSetup } from "codemirror";
import { loadLanguage } from "@/components/browser/editor/languages";

/** Follows the app tokens, so light/dark mode needs no second theme. */
export const kovaEditorTheme = EditorView.theme({
  "&": {
    height: "100%",
    fontSize: "12px",
    backgroundColor: "color-mix(in srgb, var(--muted) 30%, transparent)",
    color: "var(--foreground)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.6" },
  ".cm-gutters": {
    backgroundColor: "transparent",
    color: "var(--muted-foreground)",
    borderRight: "1px solid var(--border)",
  },
  ".cm-activeLine, .cm-activeLineGutter": {
    backgroundColor: "color-mix(in srgb, var(--primary) 6%, transparent)",
  },
  ".cm-cursor": { borderLeftColor: "var(--foreground)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "color-mix(in srgb, var(--primary) 22%, transparent)",
  },
});

/**
 * Syntax colours from `--code-*` tokens (globals.css), so highlighting stays legible in both
 * themes. Overrides basicSetup's light-only fallback style.
 */
export const kovaSyntax = syntaxHighlighting(
  HighlightStyle.define([
    {
      tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.definitionKeyword],
      color: "var(--code-keyword)",
    },
    { tag: [t.string, t.special(t.string), t.regexp, t.escape], color: "var(--code-string)" },
    { tag: [t.number, t.bool, t.null, t.atom], color: "var(--code-number)" },
    {
      tag: [t.comment, t.lineComment, t.blockComment, t.docComment],
      color: "var(--code-comment)",
      fontStyle: "italic",
    },
    {
      tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName],
      color: "var(--code-function)",
    },
    {
      tag: [t.typeName, t.className, t.namespace, t.standard(t.typeName)],
      color: "var(--code-type)",
    },
    { tag: [t.propertyName, t.attributeName, t.labelName], color: "var(--code-property)" },
    { tag: [t.tagName, t.angleBracket], color: "var(--code-tag)" },
    { tag: [t.heading], color: "var(--code-keyword)", fontWeight: "600" },
    { tag: [t.link, t.url], color: "var(--code-function)", textDecoration: "underline" },
    { tag: [t.emphasis], fontStyle: "italic" },
    { tag: [t.strong], fontWeight: "600" },
    { tag: [t.meta, t.processingInstruction], color: "var(--code-comment)" },
    { tag: [t.invalid], color: "var(--code-invalid)" },
  ]),
);

export interface CodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  /** File extension used to pick syntax highlighting. */
  ext: string;
  /** ⌘/Ctrl+S inside the editor. */
  onSave?: () => void;
  ariaLabel?: string;
  className?: string;
}

/**
 * CodeMirror 6 editor (lazy-loaded with this module). Controlled: external
 * `value` changes (e.g. "Reload theirs") replace the document.
 */
export default function CodeEditor({
  value,
  onChange,
  ext,
  onSave,
  ariaLabel = "File editor",
  className,
}: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const callbacksRef = useRef({ onChange, onSave });
  const initialValueRef = useRef(value);

  useEffect(() => {
    callbacksRef.current = { onChange, onSave };
  });

  useEffect(() => {
    const host = hostRef.current;

    if (!host) return;

    const language = new Compartment();

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: initialValueRef.current,
        extensions: [
          basicSetup,
          keymap.of([
            {
              key: "Mod-s",
              preventDefault: true,
              run: () => {
                callbacksRef.current.onSave?.();

                return true;
              },
            },
            indentWithTab,
          ]),
          EditorView.lineWrapping,
          kovaEditorTheme,
          kovaSyntax,
          language.of([]),
          EditorView.contentAttributes.of({ "aria-label": ariaLabel }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) callbacksRef.current.onChange(update.state.doc.toString());
          }),
        ],
      }),
    });

    viewRef.current = view;

    let cancelled = false;

    void loadLanguage(ext).then((extension) => {
      if (!cancelled && extension) view.dispatch({ effects: language.reconfigure(extension) });
    });

    return () => {
      cancelled = true;
      view.destroy();
      viewRef.current = null;
    };
  }, [ext, ariaLabel]);

  useEffect(() => {
    const view = viewRef.current;

    if (!view) return;

    const current = view.state.doc.toString();

    if (current !== value) {
      view.dispatch({ changes: { from: 0, to: current.length, insert: value } });
    }
  }, [value]);

  return (
    <div
      ref={hostRef}
      className={`overflow-hidden rounded-lg border border-input focus-within:border-ring ${className ?? ""}`}
    />
  );
}
