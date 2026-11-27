import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded border border-transparent px-1.5 py-0.5 font-mono text-[9.5px] font-medium uppercase tracking-wider whitespace-nowrap transition-colors [&>svg]:pointer-events-none [&>svg]:size-3",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground",
        signal: "bg-primary/12 text-primary border-primary/25",
        emerald: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/25",
        amber: "bg-amber-500/12 text-amber-700 dark:text-amber-400 border-amber-500/25",
        concrete: "bg-secondary text-secondary-foreground border-border",
        secondary: "bg-secondary text-secondary-foreground",
        destructive: "bg-destructive/12 text-destructive border-destructive/25",
        outline: "border-border text-foreground",
      },
    },
    defaultVariants: {
      variant: "concrete",
    },
  },
);

function Badge({
  className,
  variant = "concrete",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> & VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span";

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
}

export { Badge, badgeVariants };
