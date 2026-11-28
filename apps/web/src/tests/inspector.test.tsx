import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MetadataForm } from "@/components/browser/inspector/metadata-form";
import { ObjectDetails } from "@/components/browser/inspector/object-details";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ObjectHeadDto } from "@/lib/api";

function head(overrides: Partial<ObjectHeadDto>): ObjectHeadDto {
  return {
    key: "a.txt",
    size: 10,
    contentType: "text/plain",
    etag: '"a"',
    lastModified: "2026-11-27T12:00:00.000Z",
    cacheControl: "",
    contentDisposition: "",
    storageClass: null,
    metadata: {},
    ...overrides,
  };
}

const headA = head({ key: "a.txt", contentType: "text/plain", metadata: { owner: "ana" } });

const headB = head({
  key: "b.png",
  contentType: "image/png",
  cacheControl: "max-age=60",
  metadata: {},
});

function Form({ objectKey, value }: { objectKey: string; value: ObjectHeadDto | undefined }) {
  return (
    <TooltipProvider>
      <MetadataForm
        key={objectKey}
        connectionId="c1"
        bucket="b1"
        objectKey={objectKey}
        head={value}
        canEdit
        editDeniedReason={null}
        onDirtyChange={() => {}}
        onSaved={() => {}}
      />
    </TooltipProvider>
  );
}

describe("metadata form", () => {
  it("keeps Save disabled until the object's metadata has loaded", () => {
    render(<Form objectKey="a.txt" value={undefined} />);

    expect(screen.getByRole("button", { name: /save metadata/i })).toBeDisabled();
    expect(screen.queryByLabelText("Content-Type")).not.toBeInTheDocument();
  });

  it("never carries edits or values from one file to the next", () => {
    const { rerender } = render(<Form objectKey="a.txt" value={headA} />);

    fireEvent.change(screen.getByLabelText("Content-Type"), {
      target: { value: "text/markdown" },
    });
    expect(screen.getByLabelText("Metadata value 1")).toHaveValue("ana");

    rerender(<Form objectKey="b.png" value={undefined} />);
    expect(screen.queryByLabelText("Content-Type")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /save metadata/i })).toBeDisabled();

    rerender(<Form objectKey="b.png" value={headB} />);
    expect(screen.getByLabelText("Content-Type")).toHaveValue("image/png");
    expect(screen.getByLabelText("Cache-Control")).toHaveValue("max-age=60");
    expect(screen.queryByLabelText("Metadata value 1")).not.toBeInTheDocument();
  });

  it("reports unsaved edits and only enables Save once something changed", () => {
    const onDirtyChange = vi.fn();

    render(
      <TooltipProvider>
        <MetadataForm
          connectionId="c1"
          bucket="b1"
          objectKey="a.txt"
          head={headA}
          canEdit
          editDeniedReason={null}
          onDirtyChange={onDirtyChange}
          onSaved={() => {}}
        />
      </TooltipProvider>,
    );

    const save = screen.getByRole("button", { name: /save metadata/i });

    expect(save).toBeDisabled();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);

    fireEvent.change(screen.getByLabelText("Cache-Control"), { target: { value: "no-store" } });

    expect(save).toBeEnabled();
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  });
});

describe("object details", () => {
  it("shows last modified and storage class", () => {
    render(
      <TooltipProvider>
        <ObjectDetails
          objectKey="a.txt"
          head={head({ storageClass: "GLACIER", lastModified: "2026-11-27T12:00:00.000Z" })}
        />
      </TooltipProvider>,
    );

    expect(screen.getByText("GLACIER")).toBeInTheDocument();
    expect(screen.getByText("Modified")).toBeInTheDocument();
    expect(document.querySelector("time")?.getAttribute("datetime")).toBe(
      "2026-11-27T12:00:00.000Z",
    );
  });
});
