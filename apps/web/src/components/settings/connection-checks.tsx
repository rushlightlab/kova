import { useState } from "react";
import { CheckCircle2, Copy, Minus, ShieldAlert, XCircle } from "lucide-react";
import { toast } from "sonner";
import { PROVIDER_PRESETS, type ProviderKind } from "@kova/shared/providers";
import { Button } from "@/components/ui/button";
import { MultiCombobox } from "@/components/ui/combobox";
import { ApiError, connectionsApi, type ConnectionDto, type ProbeResultDto } from "@/lib/api";
import { cn } from "@/lib/utils";

const SHORT_PROVIDER_LABELS = new Map<ProviderKind, string>([
  ["aws-s3", "AWS"],
  ["cloudflare-r2", "R2"],
  ["backblaze-b2", "B2"],
  ["digitalocean-spaces", "Spaces"],
  ["hetzner", "Hetzner"],
]);

export interface ConnectionLocation {
  label: string;
  /** Full endpoint for the tooltip, when there is one. */
  title: string | null;
}

/**
 * Readable connection location, e.g. `R2 · account …ead1 · auto` instead of
 * the raw account-hash hostname.
 */
export function formatConnectionLocation(
  conn: Pick<ConnectionDto, "provider" | "endpoint" | "region">,
): ConnectionLocation {
  const short = SHORT_PROVIDER_LABELS.get(conn.provider) ?? PROVIDER_PRESETS[conn.provider].label;

  if (!conn.endpoint) {
    return { label: `${short} · ${conn.region}`, title: null };
  }

  let host = conn.endpoint.replace(/^https?:\/\//i, "").replace(/\/+$/, "");

  try {
    host = new URL(conn.endpoint).host;
  } catch {
    // Keep the trimmed raw endpoint for malformed legacy values.
  }

  const r2 = host.match(/^([0-9a-f]{8,})\.(?:[a-z]+\.)?r2\.cloudflarestorage\.com$/i);

  if (r2) {
    return {
      label: `R2 · account …${r2[1]!.slice(-4)} · ${conn.region}`,
      title: conn.endpoint,
    };
  }

  const b2 = host.match(/^s3\.([a-z0-9-]+)\.backblazeb2\.com$/i);

  if (b2) return { label: `B2 · ${b2[1]}`, title: conn.endpoint };

  return { label: `${host} · ${conn.region}`, title: conn.endpoint };
}

export type ConnectionHealthState = "untested" | "stale" | "ok" | "cors-missing" | "failed";

/** Health column state; a missing CORS rule only matters for direct (non-proxy) transfers. */
export function connectionHealthState(
  conn: Pick<ConnectionDto, "health" | "lastTestedAt" | "proxyMode">,
): ConnectionHealthState {
  if (!conn.lastTestedAt) return "untested";

  // Tested before test results were stored: the time is known but the outcome isn't.
  if (!conn.health) return "stale";

  if (!conn.health.ok) return "failed";

  if (conn.health.corsConfigured === false && !conn.proxyMode) return "cors-missing";

  return "ok";
}

export const HEALTH_LABELS = new Map<ConnectionHealthState, string>([
  ["untested", "Not tested"],
  ["stale", "Re-test"],
  ["ok", "OK"],
  ["cors-missing", "CORS missing"],
  ["failed", "Failed"],
]);

export function formatTestedAgo(at: number | null): string {
  if (!at) return "";

  const minutes = Math.round((Date.now() - at) / 60_000);

  if (minutes < 1) return "just now";

  if (minutes < 60) return `${minutes}m ago`;

  if (minutes < 1440) return `${Math.round(minutes / 60)}h ago`;

  return `${Math.round(minutes / 1440)}d ago`;
}

type CheckTone = "ok" | "warn" | "fail" | "muted";

interface CapabilityCheck {
  label: string;
  tone: CheckTone;
  detail: string;
}

/** Per-capability rows for the test results, including the browser CORS check. */
export function capabilityChecks(probe: ProbeResultDto, proxyMode = false): CapabilityCheck[] {
  const caps = probe.capabilities;
  const corsBucket = probe.discoveredBuckets[0];

  const createBuckets: CapabilityCheck =
    caps.createBuckets === "yes"
      ? { label: "Create bucket", tone: "ok", detail: "allowed" }
      : caps.createBuckets === "no"
        ? {
            label: "Create bucket",
            tone: "muted",
            detail: caps.scopedKey ? "denied (key is limited to buckets)" : "denied",
          }
        : { label: "Create bucket", tone: "muted", detail: "checked on first use" };

  const cors: CapabilityCheck = proxyMode
    ? { label: "Browser CORS", tone: "muted", detail: "not needed (server proxy)" }
    : probe.corsConfigured === true
      ? { label: "Browser CORS", tone: "ok", detail: `configured on ${corsBucket}` }
      : probe.corsConfigured === false
        ? { label: "Browser CORS", tone: "fail", detail: `not configured on ${corsBucket}` }
        : {
            label: "Browser CORS",
            tone: "muted",
            detail: corsBucket ? "can't read CORS with this key" : "no bucket to check",
          };

  return [
    {
      label: "List buckets",
      tone: caps.listBuckets ? "ok" : "muted",
      detail: caps.listBuckets ? "allowed" : "denied (bucket-limited key)",
    },
    {
      label: "List objects",
      tone: caps.readObjects ? "ok" : "fail",
      detail: caps.readObjects ? "allowed" : "denied",
    },
    createBuckets,
    cors,
  ];
}

function CheckIcon({ tone }: { tone: CheckTone }) {
  if (tone === "ok") return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />;

  if (tone === "fail") return <XCircle className="h-3.5 w-3.5 shrink-0 text-destructive" />;

  if (tone === "warn") return <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-600" />;

  return <Minus className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />;
}

/**
 * Test results: capability checklist plus the CORS checker (copyable rule for
 * the KOVA_BASE_URL origin, one-click apply, or switch to the server proxy).
 */
export function ConnectionTestChecks({
  probe,
  connectionId,
  proxyMode,
  defaultBuckets,
  onUseProxy,
  onApplied,
}: {
  probe: ProbeResultDto;
  /** Saved connection id; CORS can only be applied once the connection exists. */
  connectionId: string | null;
  proxyMode: boolean;
  defaultBuckets: readonly string[];
  onUseProxy: () => void;
  onApplied?: () => void;
}) {
  const discovered = probe.discoveredBuckets;

  const [targets, setTargets] = useState<string[]>(() => {
    const preferred = defaultBuckets.filter((b) => discovered.includes(b));

    return preferred.length > 0 ? preferred : discovered.slice(0, 1);
  });

  const [applying, setApplying] = useState(false);
  const corsJson = JSON.stringify(probe.recommendedCors ?? [], null, 2);
  const showChecker = probe.ok && probe.corsConfigured === false && !proxyMode;

  const applyLabel =
    targets.length === 1 ? `Apply to ${targets[0]}` : `Apply to ${targets.length} buckets`;

  const copyJson = async () => {
    try {
      await navigator.clipboard.writeText(corsJson);
      toast.success("CORS rule copied");
    } catch {
      toast.error("Could not copy to the clipboard");
    }
  };

  const apply = async () => {
    if (!connectionId) return;
    setApplying(true);
    const failures: string[] = [];

    for (const bucket of targets) {
      try {
        await connectionsApi.applyCors(connectionId, bucket);
      } catch (err) {
        failures.push(`${bucket}: ${err instanceof ApiError ? err.message : "failed"}`);
      }
    }

    setApplying(false);

    if (failures.length > 0) {
      toast.error(`CORS not applied — ${failures.join("; ")}`);
    } else {
      toast.success(`CORS applied to ${targets.join(", ")}`);
      onApplied?.();
    }
  };

  return (
    <div className="min-w-0 space-y-2">
      <ul className="grid gap-1" aria-label="Capability checks">
        {capabilityChecks(probe, proxyMode).map((check) => (
          <li key={check.label} className="flex items-start justify-between gap-3">
            <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
              <CheckIcon tone={check.tone} />
              <span>{check.label}</span>
            </span>
            <span
              title={check.detail}
              className={cn(
                "min-w-0 text-right text-[10.5px] leading-snug break-words",
                check.tone === "fail" ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {check.detail}
            </span>
          </li>
        ))}
      </ul>

      {showChecker && (
        <div className="min-w-0 space-y-2 rounded-md border border-amber-500/30 bg-amber-500/5 p-2.5">
          <p className="text-[10.5px] leading-relaxed text-muted-foreground">
            Without CORS, browser uploads and previews can&apos;t talk to storage directly. Turn on
            Transfer files through Kova, or add this rule to the bucket:
          </p>
          <pre className="max-h-40 max-w-full overflow-auto rounded border border-border bg-background p-2 text-[10px] leading-snug">
            {corsJson}
          </pre>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="xs" onClick={() => void copyJson()}>
              <Copy strokeWidth={1.5} className="h-3 w-3" />
              <span>Copy JSON</span>
            </Button>
            {connectionId && discovered.length > 1 && (
              <MultiCombobox
                options={discovered.map((b) => ({ value: b, label: b }))}
                values={targets}
                onValuesChange={setTargets}
                placeholder="Buckets"
                className="w-full sm:w-44"
              />
            )}
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={!connectionId || targets.length === 0 || applying}
              title={
                connectionId
                  ? targets.join(", ") || undefined
                  : "Save the connection first to apply CORS"
              }
              className="min-w-0 max-w-full"
              onClick={() => void apply()}
            >
              <span className="truncate">{applying ? "Applying…" : applyLabel}</span>
            </Button>
            {!proxyMode && (
              <Button type="button" variant="ghost" size="xs" onClick={onUseProxy}>
                Use server proxy instead
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
