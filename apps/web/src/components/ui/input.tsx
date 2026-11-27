import * as React from "react";
import { cn } from "@/lib/utils";

function Input({
  className,
  type,
  mono,
  ...props
}: React.ComponentProps<"input"> & { mono?: boolean }) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "h-8 w-full min-w-0 rounded-md border border-input bg-background px-2.5 py-1.5 text-sm transition-colors outline-none selection:bg-primary selection:text-primary-foreground file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-xs file:font-medium file:text-foreground placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50",
        "focus-visible:border-ring focus-visible:ring-0",
        "aria-invalid:border-destructive",
        mono && "font-mono text-xs",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
