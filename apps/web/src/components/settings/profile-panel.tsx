import { useId, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Circle, KeyRound, Laptop, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { evaluatePassword } from "@kova/shared/password";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FieldLabel } from "@/components/ui/field-label";
import { Input } from "@/components/ui/input";
import { HintTooltip } from "@/components/ui/tooltip";
import { ApiError, authApi, type AuthUserDto } from "@/lib/api";
import { formatIpAddress } from "@/lib/ip-address";
import { registerPasskey } from "@/lib/passkey";
import { cn } from "@/lib/utils";

export function ProfilePanel({ user }: { user: AuthUserDto }) {
  const fieldId = useId();

  const queryClient = useQueryClient();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [revokeOthers, setRevokeOthers] = useState(true);
  const [savingPw, setSavingPw] = useState(false);
  const [registeringPasskey, setRegisteringPasskey] = useState(false);

  const [revokeSessionTarget, setRevokeSessionTarget] = useState<{
    id: string;
    ipAddress: string | null;
    userAgent: string | null;
  } | null>(null);

  const [revokePasskeyTarget, setRevokePasskeyTarget] = useState<{
    id: string;
    name: string | null;
  } | null>(null);

  const sessionsQuery = useQuery({
    queryKey: ["auth", "sessions"],
    queryFn: authApi.sessions,
  });

  const passkeysQuery = useQuery({
    queryKey: ["auth", "passkeys"],
    queryFn: authApi.passkeys,
  });

  const passkeys = passkeysQuery.data?.passkeys ?? [];

  const pw = evaluatePassword(newPassword);
  const isSecure = typeof window !== "undefined" ? window.isSecureContext : false;

  const handleRegisterPasskey = async () => {
    setRegisteringPasskey(true);

    try {
      await registerPasskey();
      await queryClient.invalidateQueries({ queryKey: ["auth", "passkeys"] });
      toast.success("Passkey registered");
    } catch (err) {
      toast.error(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : "Failed to register passkey",
      );
    } finally {
      setRegisteringPasskey(false);
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();

    if (!pw.valid) return;
    setSavingPw(true);

    try {
      await authApi.changePassword({
        currentPassword,
        newPassword,
        revokeOtherSessions: revokeOthers,
      });
      setCurrentPassword("");
      setNewPassword("");
      await queryClient.invalidateQueries({ queryKey: ["auth", "sessions"] });
      toast.success("Password updated");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to update password");
    } finally {
      setSavingPw(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="border-b border-border/60 pb-4">
        <h2 className="font-display text-lg font-bold tracking-tight">Profile &amp; security</h2>
        <p className="text-xs text-muted-foreground">
          Manage your account details, passkeys, password, and signed-in devices.
        </p>
      </div>

      {/* Equal-height top row: Account details + Passkeys */}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-border bg-card p-5">
          <div className="font-display text-sm font-bold">Account details</div>
          <div className="mt-3 space-y-2 font-mono text-xs">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Name</span>
              <span>{user.name}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Email</span>
              <span>{user.email}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Role</span>
              <Badge variant={user.role === "admin" ? "signal" : "concrete"}>{user.role}</Badge>
            </div>
          </div>
        </div>

        <div className="flex flex-col justify-between rounded-xl border border-border bg-card p-5">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-display text-sm font-bold">
                <KeyRound strokeWidth={1.5} className="h-4 w-4 text-primary" />
                <span>Passkeys ({passkeys.length})</span>
              </div>
              <HintTooltip
                content={isSecure ? "Add a passkey" : "Passkeys require a secure HTTPS connection"}
                wrapDisabled={!isSecure}
              >
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={!isSecure || registeringPasskey}
                  onClick={() => void handleRegisterPasskey()}
                >
                  {registeringPasskey ? "Adding..." : "Add passkey"}
                </Button>
              </HintTooltip>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Sign in quickly with Touch ID, Windows Hello, YubiKey, or a password manager. Passkeys
              are removed if an admin resets your password.
            </p>
          </div>
          {passkeys.length > 0 && (
            <div className="mt-3 max-h-28 divide-y divide-border overflow-y-auto border-t border-border pt-1">
              {passkeys.map((pk) => (
                <div key={pk.id} className="flex items-center justify-between gap-2 py-1.5">
                  <div className="min-w-0">
                    <div className="truncate font-mono text-xs text-foreground">
                      {pk.name || "Passkey credential"}
                    </div>
                    <div className="font-mono text-[10px] text-muted-foreground">
                      {pk.deviceType}
                      {pk.createdAt ? ` · ${new Date(pk.createdAt).toLocaleDateString()}` : ""}
                    </div>
                  </div>
                  <HintTooltip content="Remove passkey">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label="Remove passkey"
                      onClick={() => setRevokePasskeyTarget({ id: pk.id, name: pk.name })}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-destructive" />
                    </Button>
                  </HintTooltip>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        {/* Change Password Card */}
        <form
          onSubmit={handleChangePassword}
          className="min-w-0 space-y-4 rounded-xl border border-border bg-card p-5"
        >
          <div className="font-display text-sm font-bold">Change password</div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <FieldLabel htmlFor={`${fieldId}-current-password`}>Current password</FieldLabel>
              <Input
                id={`${fieldId}-current-password`}
                type="password"
                mono
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <FieldLabel htmlFor={`${fieldId}-new-password`}>New password</FieldLabel>
              <Input
                id={`${fieldId}-new-password`}
                type="password"
                mono
                required
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-4 gap-1">
            {[1, 2, 3, 4].map((step) => (
              <div
                key={step}
                className={cn(
                  "h-1 rounded-full",
                  pw.score >= step
                    ? pw.score >= 3
                      ? "bg-emerald-500"
                      : "bg-primary"
                    : "bg-secondary",
                )}
              />
            ))}
          </div>

          <ul className="grid grid-cols-2 gap-1 font-mono text-[10.5px] text-muted-foreground sm:grid-cols-3">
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
                  <Check className="h-3 w-3" />
                ) : (
                  <Circle className="h-2.5 w-2.5 opacity-40" />
                )}
                <span>{label}</span>
              </li>
            ))}
          </ul>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Checkbox
                checked={revokeOthers}
                onCheckedChange={(v) => setRevokeOthers(Boolean(v))}
              />
              <span>Sign out all other active sessions</span>
            </label>
            <Button type="submit" variant="signal" size="sm" disabled={savingPw || !pw.valid}>
              {savingPw ? "Updating..." : "Update password"}
            </Button>
          </div>
        </form>

        {/* Scrollable Active Sessions Card */}
        <div className="min-w-0 rounded-xl border border-border bg-card p-5">
          <div className="mb-3 font-display text-sm font-bold">
            Signed-in devices ({sessionsQuery.data?.sessions.length ?? 0})
          </div>
          <div className="max-h-[300px] overflow-y-auto">
            <div className="divide-y divide-border">
              {(sessionsQuery.data?.sessions ?? []).map((s) => (
                <div key={s.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <Laptop strokeWidth={1.5} className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 font-mono text-xs">
                        <span className="truncate">{formatIpAddress(s.ipAddress)}</span>
                        {s.isCurrent && <Badge variant="emerald">This device</Badge>}
                      </div>
                      <div className="truncate font-mono text-[10px] text-muted-foreground">
                        {s.userAgent || "Unknown browser"}
                      </div>
                    </div>
                  </div>
                  {!s.isCurrent && (
                    <HintTooltip content="Sign out device">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="shrink-0"
                        aria-label="Sign out device"
                        onClick={() =>
                          setRevokeSessionTarget({
                            id: s.id,
                            ipAddress: s.ipAddress,
                            userAgent: s.userAgent,
                          })
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5 text-destructive" />
                      </Button>
                    </HintTooltip>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={revokeSessionTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRevokeSessionTarget(null);
        }}
        title="Sign out this device?"
        description={
          <>
            Sign out the session from{" "}
            <span className="font-mono text-foreground">
              {formatIpAddress(revokeSessionTarget?.ipAddress)}
            </span>
            ? That device will need to sign in again.
          </>
        }
        confirmLabel="Sign out device"
        onConfirm={async () => {
          if (!revokeSessionTarget) return;

          try {
            await authApi.revokeSession(revokeSessionTarget.id);
            await queryClient.invalidateQueries({
              queryKey: ["auth", "sessions"],
            });
            toast.success("Device signed out");
          } catch (err) {
            toast.error(err instanceof ApiError ? err.message : "Failed to sign out device");
          }
        }}
      />

      <ConfirmDialog
        open={revokePasskeyTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRevokePasskeyTarget(null);
        }}
        title="Remove passkey?"
        description={
          <>
            Remove passkey{" "}
            <span className="font-mono text-foreground">
              {revokePasskeyTarget?.name || "Passkey credential"}
            </span>
            ? It will no longer work to sign in to your account.
          </>
        }
        confirmLabel="Remove passkey"
        onConfirm={async () => {
          if (!revokePasskeyTarget) return;

          try {
            await authApi.revokePasskey(revokePasskeyTarget.id);
            await queryClient.invalidateQueries({
              queryKey: ["auth", "passkeys"],
            });
            toast.success("Passkey removed");
          } catch (err) {
            toast.error(err instanceof ApiError ? err.message : "Failed to remove passkey");
          }
        }}
      />
    </div>
  );
}
