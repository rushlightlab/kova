import type * as React from "react";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/** The small uppercase mono caption Kova forms use above a field, as an associated `Label`. */
function FieldLabel({ className, ...props }: React.ComponentProps<typeof Label>) {
  return (
    <Label
      className={cn(
        "block font-mono text-[10.5px] font-normal uppercase leading-normal tracking-wider text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

export { FieldLabel };
