import { useEffect, useRef } from "react";
import { indentWithTab } from "@codemirror/commands";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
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
