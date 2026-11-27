import * as React from "react";
import { cn } from "@/lib/utils";

function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        "pointer-events-none inline-flex h-5 w-fit min-w-5 items-center justify-center gap-1 rounded-sm bg-muted px-1 font-sans text-xs font-medium text-muted-foreground select-none",
        "[&_svg:not([class*='size-'])]:size-3",
        "[[data-slot=tooltip-content]_&]:bg-background/20 [[data-slot=tooltip-content]_&]:text-background dark:[[data-slot=tooltip-content]_&]:bg-background/10",
        className,
      )}
      {...props}
    />
  );
}

function KbdGroup({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <kbd
      data-slot="kbd-group"
      className={cn("inline-flex items-center gap-0.5", className)}
      {...props}
    />
  );
}

function ShortcutKbd({
  keys,
  inverted = false,
  className,
}: {
  keys: readonly string[];
  inverted?: boolean;
  className?: string;
}) {
  return (
    <KbdGroup className={className}>
      {keys.map((key, idx) => (
        <React.Fragment key={`${key}-${idx}`}>
          {idx > 0 && (
            <span
              aria-hidden="true"
              className={cn(
                "font-sans text-[10px] leading-none",
                inverted ? "text-primary-foreground/75" : "text-muted-foreground",
              )}
            >
              +
            </span>
          )}
          <Kbd
            className={cn(
              "h-4 min-w-4 px-1 text-[10px] leading-none",
              inverted
                ? "bg-primary-foreground/20 text-primary-foreground"
                : "border border-border/60 bg-secondary text-muted-foreground",
            )}
          >
            {key}
          </Kbd>
        </React.Fragment>
      ))}
    </KbdGroup>
  );
}

export { Kbd, KbdGroup, ShortcutKbd };
