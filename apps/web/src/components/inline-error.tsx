import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toFriendlyError } from "@/lib/errors";
import { cn } from "@/lib/utils";

export function InlineError({
  error,
  fallback,
  onRetry,
  className,
}: {
  error: unknown;
  fallback?: string;
  onRetry?: () => void;
  className?: string;
}) {
  const friendly = toFriendlyError(error, fallback);

  return (
    <div
      role="alert"
      className={cn(
        "flex items-start justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-3 text-destructive",
        className,
      )}
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <AlertTriangle strokeWidth={1.75} className="mt-0.5 h-4 w-4 shrink-0" />
        <div className="min-w-0 space-y-0.5">
          <div className="font-mono text-xs font-medium">{friendly.message}</div>
          {friendly.hint && <p className="text-[11px] text-destructive/85">{friendly.hint}</p>}
        </div>
      </div>
      {onRetry && (
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={onRetry}
          className="shrink-0 border-destructive/30 bg-background text-foreground hover:bg-muted"
        >
          <RefreshCw className="h-3 w-3" />
          <span>Retry</span>
        </Button>
      )}
    </div>
  );
}
