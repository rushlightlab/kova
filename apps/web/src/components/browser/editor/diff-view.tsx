import { useEffect, useRef } from "react";
import { MergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { kovaEditorTheme, kovaSyntax } from "@/components/browser/editor/code-editor";
import { loadLanguage } from "@/components/browser/editor/languages";

export interface DiffViewProps {
  /** The version currently stored in the bucket. */
  theirs: string;
  /** The unsaved local draft. */
  yours: string;
  ext: string;
}

/** Read-only side-by-side diff: stored version on the left, your draft on the right. */
export default function DiffView({ theirs, yours, ext }: DiffViewProps) {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;

    if (!host) return;

    let view: MergeView | null = null;
    let cancelled = false;

    void loadLanguage(ext).then((language) => {
      if (cancelled) return;

      const extensions = [
        basicSetup,
        kovaEditorTheme,
        kovaSyntax,
        EditorView.lineWrapping,
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        language ?? [],
      ];

      view = new MergeView({
        parent: host,
        a: { doc: theirs, extensions },
        b: { doc: yours, extensions },
        collapseUnchanged: { margin: 3, minSize: 6 },
        gutter: true,
      });
    });

    return () => {
      cancelled = true;
      view?.destroy();
    };
  }, [theirs, yours, ext]);

  return (
    <div className="flex h-full min-h-0 flex-col gap-1.5">
      <div className="grid shrink-0 grid-cols-2 gap-2 font-mono text-[10px] tracking-wider text-muted-foreground uppercase">
        <span>In the bucket (theirs)</span>
        <span>Your changes</span>
      </div>
      <div
        ref={hostRef}
        aria-label="Differences between the stored file and your changes"
        className="min-h-0 flex-1 overflow-auto rounded-lg border border-border"
      />
    </div>
  );
}
