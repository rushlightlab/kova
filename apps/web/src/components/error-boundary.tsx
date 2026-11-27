import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RotateCw } from "lucide-react";
import { KovaMark } from "@/components/kova-mark";
import { Button } from "@/components/ui/button";

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error.message || "An unexpected UI error occurred.",
    };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[kova:ui-error]", error, info.componentStack);
  }

  override render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-dvh items-center justify-center bg-sidebar p-6">
        <div className="w-full max-w-md overflow-hidden rounded-xl border border-input bg-background shadow-2xl">
          <div className="border-b border-border px-6 py-4">
            <div className="flex items-center gap-2.5">
              <KovaMark className="h-5 w-5 text-foreground" />
              <span className="font-display text-base font-bold tracking-tight">kova</span>
            </div>
          </div>
          <div className="space-y-4 p-6">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" />
              <div>
                <h1 className="font-display text-base font-bold">Something went wrong</h1>
                <p className="mt-1 text-xs text-muted-foreground">
                  The interface hit an unexpected error. Your files and storage connections are
                  unaffected.
                </p>
                {this.state.message && (
                  <div className="mt-2 rounded-md border border-border bg-muted/60 px-2.5 py-1.5 font-mono text-[10.5px] text-muted-foreground">
                    {this.state.message}
                  </div>
                )}
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  window.location.href = "/";
                }}
              >
                Go home
              </Button>
              <Button
                type="button"
                variant="signal"
                size="sm"
                onClick={() => window.location.reload()}
              >
                <RotateCw className="h-3.5 w-3.5" />
                <span>Reload</span>
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }
}
