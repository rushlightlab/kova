import { useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { ChevronRight, Download, File, Folder, Lock, Upload } from "lucide-react";
import { toast } from "sonner";
import { KovaMark } from "@/components/kova-mark";
import { ThemeToggle } from "@/components/theme-toggle";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiFetch, ApiError } from "@/lib/api";
import { formatBytes } from "@/lib/uploader";

interface PublicShareResponse {
  locked: boolean;
  mode: "download" | "upload" | "both";
  targetKind?: "object" | "folder";
  expiresAt?: number | null;
  subPath?: string;
  prefixes?: string[];
  objects?: Array<{
    subPath: string;
    name: string;
    size: number;
    lastModified: string | null;
  }>;
}

export function PublicSharePage() {
  const { token } = useParams({ from: "/s/$token" });
  const queryClient = useQueryClient();
  const [subPath, setSubPath] = useState("");
  const [passcode, setPasscode] = useState("");
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const shareQuery = useQuery({
    queryKey: ["public-share", token, subPath],
    queryFn: () => {
      const qs = subPath ? `?subPath=${encodeURIComponent(subPath)}` : "";

      return apiFetch<PublicShareResponse>(`/api/public/shares/${encodeURIComponent(token)}${qs}`);
    },
    retry: false,
  });

  const handleUnlock = async (e: FormEvent) => {
    e.preventDefault();
    setUnlocking(true);
    setUnlockError(null);

    try {
      await apiFetch<{ ok: boolean }>(`/api/public/shares/${encodeURIComponent(token)}/unlock`, {
        method: "POST",
        body: JSON.stringify({ password: passcode }),
      });
      setPasscode("");
      await queryClient.invalidateQueries({ queryKey: ["public-share", token] });
    } catch (err) {
      setUnlockError(err instanceof ApiError ? err.message : "Incorrect passcode");
    } finally {
      setUnlocking(false);
    }
  };

  const handlePublicUpload = async (files: FileList) => {
    setUploading(true);

    try {
      for (const file of Array.from(files)) {
        const filename = `${subPath}${file.name}`;

        const { url } = await apiFetch<{ url: string }>(
          `/api/public/shares/${encodeURIComponent(token)}/upload-url`,
          {
            method: "POST",
            body: JSON.stringify({
              filename,
              contentType: file.type || "application/octet-stream",
            }),
          },
        );

        const putRes = await fetch(url, {
          method: "PUT",
          headers: {
            "Content-Type": file.type || "application/octet-stream",
          },
          body: file,
        });

        if (!putRes.ok) throw new Error(`Upload failed (${putRes.status})`);
      }

      toast.success("Upload complete");
      await queryClient.invalidateQueries({ queryKey: ["public-share", token] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  };

  const data = shareQuery.data;

  return (
    <div className="flex min-h-dvh flex-col bg-sidebar">
      <header className="flex h-14 items-center justify-between border-b border-sidebar-border px-5">
        <div className="kova-mark-group flex items-center gap-2">
          <KovaMark className="h-5 w-5 text-foreground" />
          <span className="font-display text-base font-bold tracking-tight">kova</span>
          <Badge variant="concrete">Shared</Badge>
        </div>
        <ThemeToggle />
      </header>

      <main className="flex flex-1 items-center justify-center p-5">
        {shareQuery.isLoading ? (
          <div className="font-mono text-xs text-muted-foreground">Loading shared link...</div>
        ) : shareQuery.isError || !data ? (
          <div className="w-full max-w-md rounded-xl border border-input bg-background p-6 text-center shadow-sm">
            <h1 className="font-display text-lg font-bold">Link expired or revoked</h1>
            <p className="mt-1 text-xs text-muted-foreground">
              This Kova share link is no longer active. Ask the sender for a new link.
            </p>
          </div>
        ) : data.locked ? (
          <form
            onSubmit={handleUnlock}
            className="w-full max-w-sm overflow-hidden rounded-xl border border-input bg-background shadow-xl"
          >
            <div className="border-b border-border px-5 py-4">
              <div className="flex items-center gap-2 font-display text-base font-bold">
                <Lock strokeWidth={1.5} className="h-4 w-4 text-primary" />
                <span>Passcode required</span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                Enter the passcode to view this shared{" "}
                {data.targetKind === "object" ? "file" : "folder"}.
              </p>
            </div>
            <div className="space-y-3 p-5">
              {unlockError && (
                <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 font-mono text-xs text-destructive">
                  {unlockError}
                </div>
              )}
              <Input
                type="password"
                mono
                required
                autoFocus
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="Enter passcode"
              />
              <Button type="submit" variant="signal" className="w-full" disabled={unlocking}>
                {unlocking ? "Unlocking..." : "Unlock share"}
              </Button>
            </div>
          </form>
        ) : (
          <div className="w-full max-w-3xl overflow-hidden rounded-xl border border-input bg-background shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-3.5">
              {data.targetKind === "object" ? (
                <div className="font-mono text-xs text-muted-foreground">Shared file</div>
              ) : (
                <div className="flex items-center gap-1 font-mono text-xs">
                  <button
                    type="button"
                    onClick={() => setSubPath("")}
                    className="font-medium hover:text-primary"
                  >
                    root
                  </button>
                  {subPath
                    .split("/")
                    .filter(Boolean)
                    .map((seg, i, arr) => {
                      const next = `${arr.slice(0, i + 1).join("/")}/`;

                      return (
                        <span key={next} className="flex items-center gap-1">
                          <ChevronRight className="h-3 w-3 text-muted-foreground" />
                          <button
                            type="button"
                            onClick={() => setSubPath(next)}
                            className="text-muted-foreground hover:text-foreground"
                          >
                            {seg}
                          </button>
                        </span>
                      );
                    })}
                </div>
              )}

              {(data.mode === "upload" || data.mode === "both") && (
                <>
                  <Button
                    variant="signal"
                    size="sm"
                    disabled={uploading}
                    onClick={() => fileRef.current?.click()}
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>{uploading ? "Uploading..." : "Upload files"}</span>
                  </Button>
                  <input
                    ref={fileRef}
                    type="file"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.length) {
                        void handlePublicUpload(e.target.files);
                        e.target.value = "";
                      }
                    }}
                  />
                </>
              )}
            </div>

            <div className="divide-y divide-border">
              {(data.prefixes ?? []).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setSubPath(p)}
                  className="flex w-full items-center gap-2.5 px-5 py-3 text-left font-mono text-xs hover:bg-muted/60"
                >
                  <Folder strokeWidth={1.5} className="h-4 w-4 text-primary" />
                  <span>{p.slice(subPath.length)}</span>
                </button>
              ))}

              {(data.objects ?? []).map((o) => (
                <div
                  key={o.subPath}
                  className="flex items-center justify-between gap-3 px-5 py-3 font-mono text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <File strokeWidth={1.5} className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="truncate">{o.name}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <span className="text-[11px] text-muted-foreground">{formatBytes(o.size)}</span>
                    {data.mode !== "upload" && (
                      <a
                        href={`/api/public/shares/${encodeURIComponent(token)}/download?subPath=${encodeURIComponent(o.subPath)}`}
                        className="rounded-md border border-input px-2 py-1 text-[10.5px] hover:border-primary hover:text-primary"
                      >
                        <Download className="inline h-3 w-3" /> Download
                      </a>
                    )}
                  </div>
                </div>
              ))}

              {(data.prefixes?.length ?? 0) === 0 && (data.objects?.length ?? 0) === 0 && (
                <div className="p-8 text-center font-mono text-xs text-muted-foreground">
                  {data.mode === "upload"
                    ? "Dropzone ready — click Upload files to send files into this shared folder."
                    : "This shared folder is empty."}
                </div>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
