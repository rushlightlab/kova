import { Download } from "lucide-react";
import { encode } from "uqr";
import { Button } from "@/components/ui/button";

/** SVG path covering every dark module of the QR code for `value` (1 unit per module). */
function qrModules(value: string) {
  const { size, data } = encode(value, { ecc: "M", border: 2 });
  let path = "";

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (data[y]?.[x]) path += `M${x} ${y}h1v1h-1z`;
    }
  }

  return { size, path };
}

/** Standalone black-on-white SVG document, used for the "Download QR" file. */
export function shareQrSvgMarkup(value: string): string {
  const { size, path } = qrModules(value);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size * 8}" height="${size * 8}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}

export function ShareQrCode({ url, className }: { url: string; className?: string }) {
  const { size, path } = qrModules(url);

  const handleDownload = () => {
    const blob = new Blob([shareQrSvgMarkup(url)], { type: "image/svg+xml" });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = "kova-share-qr.svg";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  };

  return (
    <div className={className}>
      <svg
        role="img"
        aria-label="QR code for the share link"
        viewBox={`0 0 ${size} ${size}`}
        className="h-28 w-28 [shape-rendering:crispEdges] rounded-md border border-border bg-white p-1"
      >
        <path d={path} fill="#000" />
      </svg>
      <Button type="button" variant="outline" size="xs" className="mt-1.5" onClick={handleDownload}>
        <Download className="h-3 w-3" />
        <span>Download QR</span>
      </Button>
    </div>
  );
}
