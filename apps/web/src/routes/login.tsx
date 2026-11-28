import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { Eye, EyeOff, KeyRound, ShieldCheck } from "lucide-react";
import { InlineError } from "@/components/inline-error";
import { KovaMark } from "@/components/kova-mark";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HintTooltip } from "@/components/ui/tooltip";
import { authApi } from "@/lib/api";
import { signInWithPasskey } from "@/lib/passkey";

export function LoginPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [passkeySubmitting, setPasskeySubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const setupQuery = useQuery({
    queryKey: ["auth", "setup-status"],
    queryFn: authApi.setupStatus,
  });

  const providersQuery = useQuery({
    queryKey: ["auth", "providers"],
    queryFn: authApi.providers,
  });

  if (setupQuery.data?.needsSetup) {
    return <Navigate to="/setup" replace />;
  }

  const isSecure = typeof window !== "undefined" ? window.isSecureContext : false;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);

    try {
      const res = await authApi.signInEmail({ email, password });
      await queryClient.invalidateQueries({ queryKey: ["auth"] });

      if (res.user?.mustChangePassword) {
        await navigate({ to: "/change-password" });
      } else {
        await navigate({ to: "/" });
      }
    } catch (err) {
      setError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handlePasskeySignIn = async () => {
    setPasskeySubmitting(true);
    setError(null);

    try {
      await signInWithPasskey();
      await queryClient.invalidateQueries({ queryKey: ["auth"] });
      const { user } = await authApi.me();

      if (user.mustChangePassword) {
        await navigate({ to: "/change-password" });
      } else {
        await navigate({ to: "/" });
      }
    } catch (err) {
      setError(err);
    } finally {
      setPasskeySubmitting(false);
    }
  };

  return (
    <div className="relative flex min-h-dvh items-center justify-center bg-sidebar p-4">
      <div className="fixed top-4 right-4">
        <ThemeToggle />
      </div>

      <div className="w-full max-w-sm overflow-hidden rounded-xl border border-input bg-background shadow-2xl">
        <div className="border-b border-border px-6 py-5">
          <div className="kova-mark-group flex items-center gap-2.5">
            <KovaMark className="h-6 w-6 text-foreground" />
            <span className="font-display text-xl font-bold tracking-tight">kova</span>
          </div>
          <p className="mt-2 font-mono text-[11px] text-muted-foreground">
            Your buckets. One clean view.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-6">
          {Boolean(error) && (
            <InlineError error={error} fallback="Unable to sign in. Please try again." />
          )}

          <div className="space-y-1.5">
            <label
              htmlFor="login-email"
              className="block font-mono text-[11px] uppercase tracking-wider text-muted-foreground"
            >
              Email
            </label>
            <Input
              id="login-email"
              type="email"
              mono
              required
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@company.com"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="login-password"
              className="block font-mono text-[11px] uppercase tracking-wider text-muted-foreground"
            >
              Password
            </label>
            <div className="relative">
              <Input
                id="login-password"
                type={showPassword ? "text" : "password"}
                mono
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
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
          </div>

          <Button type="submit" variant="signal" className="w-full" disabled={submitting}>
            {submitting ? "Signing in..." : "Sign in"}
          </Button>

          <div className="space-y-2 border-t border-border pt-3">
            <HintTooltip
              content={
                isSecure ? "Sign in with a Passkey" : "Passkeys require HTTPS (or localhost)"
              }
              wrapDisabled={!isSecure}
            >
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full font-mono text-xs"
                disabled={!isSecure || submitting || passkeySubmitting}
                onClick={() => void handlePasskeySignIn()}
              >
                <KeyRound strokeWidth={1.5} className="h-3.5 w-3.5" />
                <span>{passkeySubmitting ? "Waiting for passkey..." : "Sign in with Passkey"}</span>
              </Button>
            </HintTooltip>

            {providersQuery.data?.oidc.enabled && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full font-mono text-xs"
                onClick={() => {
                  window.location.href = "/api/auth/oauth2/signin?providerId=oidc";
                }}
              >
                <ShieldCheck strokeWidth={1.5} className="h-3.5 w-3.5" />
                <span>Continue with {providersQuery.data.oidc.name}</span>
              </Button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
