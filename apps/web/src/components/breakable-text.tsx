import { Fragment } from "react";

const BREAK_AFTER = /([./\-_?&=:])/;

/**
 * Long unbroken strings (URLs, object keys, UUID file names) with soft break points after
 * separators, so they wrap at a dot, slash or dash before splitting mid-word.
 */
export function BreakableText({ text }: { text: string }) {
  const parts = text.split(BREAK_AFTER);

  return (
    <>
      {parts.map((part, index) =>
        BREAK_AFTER.test(part) ? (
          <Fragment key={index}>
            {part}
            <wbr />
          </Fragment>
        ) : (
          part
        ),
      )}
    </>
  );
}
