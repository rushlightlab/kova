import { describe, expect, it } from "vitest";
import {
  PRESIGN_DURATIONS,
  publicHostLabel,
  publicLinkFormats,
  publicObjectUrl,
  s3Uri,
} from "@/lib/link-formats";

describe("copy-link formats", () => {
  it("encodes each path segment of the public URL and trims the base slash", () => {
    expect(publicObjectUrl("https://cdn.example.com/", "photos/team photo#1.png")).toBe(
      "https://cdn.example.com/photos/team%20photo%231.png",
    );
  });

  it("embeds images in Markdown and HTML", () => {
    const links = publicLinkFormats("https://cdn.example.com", "img/hero.webp");

    expect(links.markdown).toBe("![hero.webp](https://cdn.example.com/img/hero.webp)");
    expect(links.html).toBe('<img src="https://cdn.example.com/img/hero.webp" alt="hero.webp">');
  });

  it("links non-images and escapes HTML in the file name", () => {
    const links = publicLinkFormats("https://cdn.example.com", 'docs/"q4"<draft>.pdf');

    expect(links.markdown.startsWith("[")).toBe(true);
    expect(links.html).toContain("&quot;q4&quot;&lt;draft&gt;.pdf</a>");
    expect(links.html).not.toContain("<draft>");
  });

  it("builds s3:// paths and a short host label", () => {
    expect(s3Uri("kova", "examples/a.txt")).toBe("s3://kova/examples/a.txt");
    expect(publicHostLabel("https://cdn.kova.dev/assets")).toBe("cdn.kova.dev");
  });

  it("offers 7-day links to admins only", () => {
    expect(PRESIGN_DURATIONS.filter((d) => d.adminOnly).map((d) => d.label)).toEqual(["7 days"]);
  });
});
