import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { Check, Circle, Eye, EyeOff } from "lucide-react";
import { toast } from "sonner";
import { evaluatePassword } from "@kova/shared/password";
import { KovaMark } from "@/components/kova-mark";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError, authApi } from "@/lib/api";
import { cn } from "@/lib/utils";

export function SetupPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setupQuery = useQuery({
    queryKey: ["auth", "setup-status"],
    queryFn: authApi.setupStatus,
  });

  const pw = evaluatePassword(password);
  const passwordsMatch = confirmPassword.length > 0 && password === confirmPassword;
  const showMismatch = confirmPassword.length > 0 && password !== confirmPassword;

  if (setupQuery.data && !setupQuery.data.needsSetup) {
    return <Navigate to="/login" replace />;
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();

    if (!pw.valid) {
      setError("Please satisfy all password requirements.");

      return;
    }

    if (password !== confirmPassword) {
      setError("Passwords do not match.");

      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      await authApi.setup({ name, email, password });
      await queryClient.invalidateQueries({ queryKey: ["auth"] });
      toast.success("Admin account created — welcome to Kova.");
      await navigate({ to: "/" });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to initialize Kova");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative flex min-h-dvh items-center justify-center bg-sidebar p-4">
      <div className="fixed top-4 right-4">
        <ThemeToggle />
      </div>

      <div className="w-full max-w-md overflow-hidden rounded-xl border border-input bg-background shadow-2xl">
        <div className="border-b border-border px-6 py-5">
          <div className="kova-mark-group flex items-center gap-2.5">
            <KovaMark className="h-6 w-6 text-foreground" />
            <span className="font-display text-xl font-bold tracking-tight">kova</span>
          </div>
          <h1 className="mt-3 font-display text-lg font-bold tracking-tight">
            Initialize your instance
          </h1>
          <p className="mt-1 text-xs text-muted-foreground">
            Create the initial Administrator account to manage storage connections, users, and
            shares.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-6">
          {error && (
            <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 font-mono text-xs text-destructive">
              {error}
            </div>
          )}

          <div className="space-y-1.5">
            <label
              htmlFor="setup-name"
              className="block font-mono text-[11px] uppercase tracking-wider text-muted-foreground"
            >
              Display name
            </label>
            <Input
              id="setup-name"
              required
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Administrator"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="setup-email"
              className="block font-mono text-[11px] uppercase tracking-wider text-muted-foreground"
            >
              Email
            </label>
            <Input
              id="setup-email"
              type="email"
              mono
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@company.com"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="setup-password"
              className="block font-mono text-[11px] uppercase tracking-wider text-muted-foreground"
            >
              Admin password
            </label>
            <div className="relative">
              <Input
                id="setup-password"
                type={showPassword ? "text" : "password"}
                mono
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter a strong password (12+ chars)"
                className="pr-9"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-muted-foreground transition-colors hover:text-foreground"
              >
                {showPassword ? (
                  <EyeOff strokeWidth={1.5} className="h-3.5 w-3.5" />
                ) : (
                  <Eye strokeWidth={1.5} className="h-3.5 w-3.5" />
                )}
              </button>
            </div>

            {/* 4-bar strength meter */}
            <div className="grid grid-cols-4 gap-1 pt-1">
              {[1, 2, 3, 4].map((step) => (
                <div
                  key={step}
                  className={cn(
                    "h-1 rounded-full transition-colors",
                    pw.score >= step
                      ? pw.score >= 3
                        ? "bg-emerald-500"
                        : "bg-primary"
                      : "bg-secondary",
                  )}
                />
              ))}
            </div>

            {/* Live 6-rule checklist */}
            <ul className="grid grid-cols-2 gap-1 pt-1 font-mono text-[10.5px] text-muted-foreground">
              {(
                [
                  ["minLength", "12+ characters"],
                  ["hasUppercase", "Uppercase letter"],
                  ["hasLowercase", "Lowercase letter"],
                  ["hasNumber", "Number (0-9)"],
                  ["hasSymbol", "Symbol (!@#...)"],
                  ["noLeadingTrailingSpaces", "No edge spaces"],
                ] as const
              ).map(([key, label]) => (
                <li
                  key={key}
                  className={cn(
                    "flex items-center gap-1.5",
                    pw[key] && "text-emerald-600 dark:text-emerald-400",
                  )}
                >
                  {pw[key] ? (
                    <Check strokeWidth={2} className="h-3 w-3" />
                  ) : (
                    <Circle strokeWidth={1.5} className="h-2.5 w-2.5 opacity-40" />
                  )}
                  <span>{label}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="setup-confirm-password"
              className="block font-mono text-[11px] uppercase tracking-wider text-muted-foreground"
            >
              Confirm password
            </label>
            <div className="relative">
              <Input
                id="setup-confirm-password"
                type={showConfirm ? "text" : "password"}
                mono
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Confirm your password"
                aria-invalid={showMismatch}
                className="pr-9"
              />
              <button
                type="button"
                onClick={() => setShowConfirm((v) => !v)}
                aria-label={showConfirm ? "Hide confirm password" : "Show confirm password"}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-muted-foreground transition-colors hover:text-foreground"
              >
                {showConfirm ? (
                  <EyeOff strokeWidth={1.5} className="h-3.5 w-3.5" />
                ) : (
                  <Eye strokeWidth={1.5} className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
            {showMismatch && (
              <p className="font-mono text-[10.5px] text-destructive">Passwords do not match</p>
            )}
          </div>

          <Button
            type="submit"
            variant="signal"
            className="w-full"
            disabled={submitting || !pw.valid || !passwordsMatch}
          >
            {submitting ? "Creating Admin..." : "Create Admin account"}
          </Button>
        </form>
      </div>
    </div>
  );
}
