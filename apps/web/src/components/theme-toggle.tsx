import { Moon, Sun } from "lucide-react";
import type { MouseEvent } from "react";
import { HintTooltip } from "@/components/ui/tooltip";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

export function ThemeToggle({ className }: { className?: string }) {
  const { resolved, toggleTheme } = useTheme();

  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    toggleTheme({
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    });
  };

  return (
    <HintTooltip content={resolved === "dark" ? "Light mode" : "Dark mode"}>
      <button
        type="button"
        onClick={handleClick}
        aria-label={resolved === "dark" ? "Switch to light mode" : "Switch to dark mode"}
        className={cn(
          "relative inline-flex h-8 w-8 items-center justify-center rounded-md border border-input bg-background text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:border-ring",
          className,
        )}
      >
        <Sun
          strokeWidth={1.5}
          className={cn(
            "h-4 w-4 transition-all duration-300",
            resolved === "dark" ? "scale-0 -rotate-90 opacity-0" : "scale-100 rotate-0 opacity-100",
          )}
        />
        <Moon
          strokeWidth={1.5}
          className={cn(
            "absolute h-4 w-4 transition-all duration-300",
            resolved === "dark" ? "scale-100 rotate-0 opacity-100" : "scale-0 rotate-90 opacity-0",
          )}
        />
      </button>
    </HintTooltip>
  );
}
