import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Link2, Lock, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { InlineError } from "@/components/inline-error";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ApiError, connectionsApi, sharesApi } from "@/lib/api";

export function SharesPanel() {
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);

  const sharesQuery = useQuery({
    queryKey: ["shares"],
    queryFn: sharesApi.list,
  });
  const connsQuery = useQuery({
    queryKey: ["connections"],
    queryFn: connectionsApi.list,
  });

  const shares = sharesQuery.data?.shares ?? [];
  const connections = connsQuery.data?.connections ?? [];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-display text-base font-bold tracking-tight">Shared links</h2>
          <p className="text-xs text-muted-foreground">
            Scoped read-only or upload+read links locked strictly to a bucket/prefix—no S3 keys
            exposed.
          </p>
        </div>
        <Button
          variant="signal"
          size="sm"
          disabled={connections.length === 0}
          onClick={() => setCreateOpen(true)}
        >
          <Plus strokeWidth={1.5} className="h-3.5 w-3.5" />
          <span>Create share link</span>
        </Button>
      </div>

      {sharesQuery.isLoading ? (
        <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="flex items-center justify-between gap-3 px-4 py-3.5">
              <div className="space-y-2">
                <Skeleton className="h-3.5 w-48" />
                <Skeleton className="h-3 w-64" />
              </div>
              <Skeleton className="h-8 w-20 rounded-md" />
            </div>
          ))}
        </div>
      ) : sharesQuery.isError ? (
        <InlineError
          error={sharesQuery.error}
          fallback="Could not load shared links."
          onRetry={() => void sharesQuery.refetch()}
        />
      ) : shares.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-card p-8 text-center font-mono text-xs text-muted-foreground">
          No active share links.
        </div>
      ) : (
        <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {shares.map((s) => (
            <div
              key={s.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
                  <Link2 strokeWidth={1.5} className="h-3.5 w-3.5 text-primary" />
                  <span className="font-medium">
                    {s.bucket}/{s.prefix || ""}
                  </span>
                  <Badge variant="concrete">{s.mode}</Badge>
                  {s.passwordProtected && (
                    <Badge variant="amber">
                      <Lock className="h-2.5 w-2.5" />
                      Protected
                    </Badge>
                  )}
                </div>
                <div className="font-mono text-[10.5px] text-muted-foreground">
                  {s.url} · {s.downloadCount}
                  {s.maxDownloads ? `/${s.maxDownloads}` : ""} downloads
                  {s.expiresAt ? ` · expires ${new Date(s.expiresAt).toLocaleDateString()}` : ""}
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <Button
                  variant="outline"
                  size="toolbar"
                  onClick={() => {
                    void navigator.clipboard.writeText(s.url);
                    toast.success("Copied share link");
                  }}
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy</span>
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground hover:text-destructive"
                  onClick={async () => {
                    await sharesApi.revoke(s.id);
                    await queryClient.invalidateQueries({ queryKey: ["shares"] });
                    toast.success("Share link revoked");
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <CreateShareDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        connections={connections}
        onCreated={async () => {
          await queryClient.invalidateQueries({ queryKey: ["shares"] });
        }}
      />
    </div>
  );
}

function CreateShareDialog({
  open,
  onOpenChange,
  connections,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connections: Array<{ id: string; name: string }>;
  onCreated: () => Promise<void>;
}) {
  const [connectionId, setConnectionId] = useState(connections[0]?.id ?? "");
  const [bucket, setBucket] = useState("");
  const [prefix, setPrefix] = useState("");
  const [mode, setMode] = useState<"download" | "upload" | "both">("download");
  const [password, setPassword] = useState("");
  const [expiresHours, setExpiresHours] = useState("168");
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await sharesApi.create({
        connectionId: connectionId || connections[0]!.id,
        bucket: bucket.trim(),
        prefix: prefix.trim(),
        mode,
        password: password.trim() || null,
        expiresInHours: expiresHours ? Number(expiresHours) : null,
      });
      await onCreated();
      await navigator.clipboard.writeText(res.share.url).catch(() => {});
      toast.success("Share link created & copied to clipboard");
      onOpenChange(false);
      setBucket("");
      setPrefix("");
      setPassword("");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to create share");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-display text-base font-bold">
            Create scoped share link
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <div className="space-y-3 p-5">
            <div className="space-y-1">
              <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                Connection
              </label>
              <select
                value={connectionId || connections[0]?.id || ""}
                onChange={(e) => setConnectionId(e.target.value)}
                className="h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs"
              >
                {connections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                  Bucket
                </label>
                <Input
                  required
                  mono
                  value={bucket}
                  onChange={(e) => setBucket(e.target.value)}
                  placeholder="bucket-name"
                />
              </div>
              <div className="space-y-1">
                <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                  Prefix (optional)
                </label>
                <Input
                  mono
                  value={prefix}
                  onChange={(e) => setPrefix(e.target.value)}
                  placeholder="reports/2026/"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                  Access mode
                </label>
                <select
                  value={mode}
                  onChange={(e) => setMode(e.target.value as "download" | "upload" | "both")}
                  className="h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs"
                >
                  <option value="download">Read-only (Download)</option>
                  <option value="upload">Upload only</option>
                  <option value="both">Read + Upload</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                  Expires (hours)
                </label>
                <Input
                  mono
                  type="number"
                  min={1}
                  value={expiresHours}
                  onChange={(e) => setExpiresHours(e.target.value)}
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="font-mono text-[10.5px] uppercase tracking-wider text-muted-foreground">
                Passcode (optional, Argon2id hashed)
              </label>
              <Input
                mono
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Leave blank for public link"
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="signal" size="sm" disabled={saving}>
              {saving ? "Creating..." : "Create link"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
