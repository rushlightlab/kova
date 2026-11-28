import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Check, Circle, Eye, EyeOff } from "lucide-react";
import { toast } from "sonner";
import { evaluatePassword } from "@kova/shared/password";
import { KovaMark } from "@/components/kova-mark";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { ApiError, authApi } from "@/lib/api";
import { cn } from "@/lib/utils";

export function ChangePasswordPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [revokeOtherSessions, setRevokeOtherSessions] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pw = evaluatePassword(newPassword);
  const passwordsMatch = confirmPassword.length > 0 && newPassword === confirmPassword;
  const showMismatch = confirmPassword.length > 0 && newPassword !== confirmPassword;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();

    if (!pw.valid) {
      setError("New password must satisfy all security rules.");

      return;
    }

    if (newPassword !== confirmPassword) {
      setError("Passwords do not match.");

      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      await authApi.changePassword({
        currentPassword,
        newPassword,
        revokeOtherSessions,
      });
      await queryClient.invalidateQueries({ queryKey: ["auth"] });
      toast.success("Password updated");
      await navigate({ to: "/" });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to update password");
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
            <KovaMark className="h-5 w-5 text-foreground" />
            <span className="font-display text-lg font-bold tracking-tight">
              Update your password
            </span>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Your administrator requires a new password before continuing.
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
              htmlFor="cp-current"
              className="block font-mono text-[11px] uppercase tracking-wider text-muted-foreground"
            >
              Current / temporary password
            </label>
            <div className="relative">
              <Input
                id="cp-current"
                type={showCurrent ? "text" : "password"}
                mono
                required
                autoFocus
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="pr-9"
              />
              <button
                type="button"
                onClick={() => setShowCurrent((v) => !v)}
                aria-label={showCurrent ? "Hide current password" : "Show current password"}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-muted-foreground transition-colors hover:text-foreground"
              >
                {showCurrent ? (
                  <EyeOff strokeWidth={1.5} className="h-3.5 w-3.5" />
                ) : (
                  <Eye strokeWidth={1.5} className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="cp-new"
              className="block font-mono text-[11px] uppercase tracking-wider text-muted-foreground"
            >
              New password
            </label>
            <div className="relative">
              <Input
                id="cp-new"
                type={showNew ? "text" : "password"}
                mono
                required
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="pr-9"
              />
              <button
                type="button"
                onClick={() => setShowNew((v) => !v)}
                aria-label={showNew ? "Hide new password" : "Show new password"}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-muted-foreground transition-colors hover:text-foreground"
              >
                {showNew ? (
                  <EyeOff strokeWidth={1.5} className="h-3.5 w-3.5" />
                ) : (
                  <Eye strokeWidth={1.5} className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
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
              htmlFor="cp-confirm"
              className="block font-mono text-[11px] uppercase tracking-wider text-muted-foreground"
            >
              Confirm new password
            </label>
            <div className="relative">
              <Input
                id="cp-confirm"
                type={showConfirm ? "text" : "password"}
                mono
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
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

          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <Checkbox
              checked={revokeOtherSessions}
              onCheckedChange={(v) => setRevokeOtherSessions(Boolean(v))}
            />
            <span>Sign out all other active sessions</span>
          </label>

          <Button
            type="submit"
            variant="signal"
            className="w-full"
            disabled={submitting || !pw.valid || !passwordsMatch}
          >
            {submitting ? "Updating..." : "Save new password"}
          </Button>
        </form>
      </div>
    </div>
  );
}
