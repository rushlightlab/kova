import type { SVGProps } from "react";
import { cn } from "@/lib/utils";

export function KovaMark({ className, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="currentColor"
      role="img"
      aria-label="Kova"
      className={cn("shrink-0", className)}
      {...props}
    >
      <path d="M32 9L52 20.5L46 24L32 16L18 24L12 20.5L32 9Z" />
      <path className="kova-facet-core" d="M32 21.5L40 26L32 30.5L24 26L32 21.5Z" />
      <path d="M12 26.5L29.5 36.5V54.5L12 44.5V26.5Z" />
      <path
        className="kova-facet-right"
        d="M52 26.5L34.5 36.5V54.5L52 44.5V26.5Z"
        fillOpacity="0.45"
      />
    </svg>
  );
}
