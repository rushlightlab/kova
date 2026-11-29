import { version as APP_VERSION } from "../../../../package.json";
import type { KovaDb } from "../db/client";
import { validateEndpointUrl, type SsrfValidationResult } from "../security/ssrf";
import { getAuditPolicy } from "./policy";
import type { ActivityRow, AuditMetadataValue } from "./writer";

export interface ActivityWebhookEvent {
  type: "kova.activity" | "kova.test";
  id: string;
  createdAt: string;
  category: string;
  action: string;
  status: string;
  actor: { type: string; id: string | null; name: string; email: string | null };
  connection: { id: string; name: string | null } | null;
  bucket: string | null;
  key: string | null;
  ipAddress: string | null;
  metadata: AuditMetadataValue;
}

export interface WebhookDeliveryError {
  message: string;
  status: number | null;
  at: number;
}

export interface WebhookDeliveryStats {
  queueDepth: number;
  sent: number;
  retried: number;
  dropped: number;
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  lastError: WebhookDeliveryError | null;
  since: number;
}

export interface WebhookTestResult {
  ok: boolean;
  status: number | null;
  error: string | null;
  durationMs: number;
}

export type WebhookUrlValidator = (url: string) => Promise<SsrfValidationResult>;

export interface ActivityWebhookOptions {
  db: KovaDb;
  allowPrivateEndpoints: boolean;
  fetchImpl?: typeof fetch;
  validateUrl?: WebhookUrlValidator;
  /** Max events held in memory; the oldest are dropped beyond this. */
  maxQueue?: number;
  batchSize?: number;
  flushDelayMs?: number;
  maxAttempts?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  timeoutMs?: number;
}

interface QueuedEvent {
  event: ActivityWebhookEvent;
  attempts: number;
}

interface DeliveryOutcome {
  ok: boolean;
  status: number | null;
  error: string | null;
  /** False when retrying cannot help (blocked or missing URL). */
  retryable: boolean;
}

export function toWebhookEvent(row: ActivityRow): ActivityWebhookEvent {
  let metadata: AuditMetadataValue = {};

  try {
    // SAFETY: activity_logs.metadata is written by recordActivity as redacted AuditMetadata JSON.
    metadata = JSON.parse(row.metadata) as AuditMetadataValue;
  } catch {
    metadata = {};
  }

  return {
    type: "kova.activity",
    id: row.id,
    createdAt: new Date(row.createdAt).toISOString(),
    category: row.category,
    action: row.action,
    status: row.status,
    actor: {
      type: row.actorType,
      id: row.actorId,
      name: row.actorName,
      email: row.actorEmail,
    },
    connection: row.connectionId ? { id: row.connectionId, name: row.connectionName } : null,
    bucket: row.bucket,
    key: row.key,
    ipAddress: row.ipAddress,
    metadata,
  };
}

/**
 * In-process activity webhook delivery: bounded queue, NDJSON batches,
 * exponential-backoff retries and SSRF validation before every POST.
 * Delivery runs on unref'd timers and never blocks the request that logged the event.
 */
export class ActivityWebhookDispatcher {
  private readonly db: KovaDb;
  private readonly fetchImpl: typeof fetch;
  private readonly validateUrl: WebhookUrlValidator;
  private readonly maxQueue: number;
  private readonly batchSize: number;
  private readonly flushDelayMs: number;
  private readonly maxAttempts: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly timeoutMs: number;
  private readonly queue: QueuedEvent[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private delivering: Promise<number | null> | null = null;
  private stopped = false;
  private sent = 0;
  private retried = 0;
  private dropped = 0;
  private lastAttemptAt: number | null = null;
  private lastSuccessAt: number | null = null;
  private lastError: WebhookDeliveryError | null = null;
  private readonly since = Date.now();

  constructor(options: ActivityWebhookOptions) {
    this.db = options.db;
    this.fetchImpl = options.fetchImpl ?? fetch;

    this.validateUrl =
      options.validateUrl ??
      ((url) => validateEndpointUrl(url, { allowPrivateEndpoints: options.allowPrivateEndpoints }));

    this.maxQueue = options.maxQueue ?? 1000;
    this.batchSize = options.batchSize ?? 50;
    this.flushDelayMs = options.flushDelayMs ?? 1000;
    this.maxAttempts = options.maxAttempts ?? 5;
    this.baseBackoffMs = options.baseBackoffMs ?? 2000;
    this.maxBackoffMs = options.maxBackoffMs ?? 60_000;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  /** Activity listener entry point; queues the row only when a webhook URL is configured. */
  handleActivity(row: ActivityRow): void {
    if (this.stopped) return;

    void getAuditPolicy(this.db)
      .then((policy) => {
        if (policy.webhookUrl) this.enqueue(toWebhookEvent(row));
      })
      .catch((err) => {
        console.error("[kova] Webhook policy lookup failed:", err);
      });
  }

  enqueue(event: ActivityWebhookEvent): void {
    if (this.stopped) return;

    this.queue.push({ event, attempts: 0 });

    while (this.queue.length > this.maxQueue) {
      this.queue.shift();
      this.dropped++;
    }

    this.schedule(this.queue.length >= this.batchSize ? 0 : this.flushDelayMs);
  }

  stats(): WebhookDeliveryStats {
    return {
      queueDepth: this.queue.length,
      sent: this.sent,
      retried: this.retried,
      dropped: this.dropped,
      lastAttemptAt: this.lastAttemptAt,
      lastSuccessAt: this.lastSuccessAt,
      lastError: this.lastError,
      since: this.since,
    };
  }

  /** Delivers queued batches now, ignoring backoff. Resolves when the queue drains or a batch fails. */
  async flush(): Promise<void> {
    this.clearTimer();

    if (this.delivering) {
      await this.delivering;

      return;
    }

    const run = this.deliverQueued();
    this.delivering = run;
    let retryDelayMs: number | null = null;

    try {
      retryDelayMs = await run;
    } finally {
      this.delivering = null;
    }

    if (retryDelayMs !== null) {
      this.schedule(retryDelayMs);
    } else if (this.queue.length > 0) {
      this.schedule(this.flushDelayMs);
    }
  }

  /** Posts one synthetic event to `url` (or the configured URL) without touching the queue. */
  async sendTest(url: string, actor: { id: string; name: string; email: string }) {
    const started = Date.now();

    const event: ActivityWebhookEvent = {
      type: "kova.test",
      id: `test-${started}`,
      createdAt: new Date(started).toISOString(),
      category: "connection",
      action: "settings.webhook_test",
      status: "ok",
      actor: { type: "user", id: actor.id, name: actor.name, email: actor.email },
      connection: null,
      bucket: null,
      key: null,
      ipAddress: null,
      metadata: { message: "Kova activity webhook test event" },
    };

    const outcome = await this.post(url, [event]);

    const result: WebhookTestResult = {
      ok: outcome.ok,
      status: outcome.status,
      error: outcome.error,
      durationMs: Date.now() - started,
    };

    return result;
  }

  /** Stops scheduling and makes one last bounded delivery attempt. */
  async stop(graceMs = 3000): Promise<void> {
    this.stopped = true;
    this.clearTimer();

    if (this.queue.length === 0 && !this.delivering) return;

    await Promise.race([
      this.flush().catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, graceMs).unref()),
    ]);
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private schedule(delayMs: number): void {
    if (this.stopped || this.delivering) return;

    if (this.timer) {
      if (delayMs > 0) return;
      this.clearTimer();
    }

    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush().catch((err) => {
        console.error("[kova] Webhook delivery loop failed:", err);
      });
    }, delayMs);

    this.timer.unref();
  }

  /** Drains the queue batch by batch; returns the backoff delay when a batch must be retried. */
  private async deliverQueued(): Promise<number | null> {
    while (this.queue.length > 0) {
      const policy = await getAuditPolicy(this.db);
      const batch = this.queue.splice(0, this.batchSize);

      if (!policy.webhookUrl) {
        // Webhook was removed after these events were queued; discard quietly.
        continue;
      }

      const outcome = await this.post(
        policy.webhookUrl,
        batch.map((item) => item.event),
      );

      if (outcome.ok) {
        this.sent += batch.length;
        continue;
      }

      if (!outcome.retryable) {
        this.dropped += batch.length;
        continue;
      }

      const retry: QueuedEvent[] = [];

      for (const item of batch) {
        item.attempts++;

        if (item.attempts >= this.maxAttempts) {
          this.dropped++;
        } else {
          retry.push(item);
        }
      }

      this.retried += retry.length;
      this.queue.unshift(...retry);

      if (retry.length === 0) continue;

      const attempts = retry[0]!.attempts;

      return Math.min(this.baseBackoffMs * 2 ** (attempts - 1), this.maxBackoffMs);
    }

    return null;
  }

  private async post(url: string, events: ActivityWebhookEvent[]): Promise<DeliveryOutcome> {
    this.lastAttemptAt = Date.now();

    const check = await this.validateUrl(url).catch(() => ({
      allowed: false,
      reason: "Webhook URL validation failed",
    }));

    if (!check.allowed) {
      return this.fail(check.reason ?? "Webhook URL is not allowed", null, false);
    }

    try {
      const res = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/x-ndjson",
          "user-agent": `Kova-Webhook/${APP_VERSION}`,
          "x-kova-event-count": String(events.length),
        },
        body: `${events.map((event) => JSON.stringify(event)).join("\n")}\n`,
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      await res.body?.cancel().catch(() => undefined);

      if (res.status >= 200 && res.status < 300) {
        this.lastSuccessAt = Date.now();

        return { ok: true, status: res.status, error: null, retryable: false };
      }

      return this.fail(`Webhook responded with HTTP ${res.status}`, res.status, true);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Webhook request failed";

      return this.fail(message, null, true);
    }
  }

  private fail(message: string, status: number | null, retryable: boolean): DeliveryOutcome {
    this.lastError = { message, status, at: Date.now() };

    return { ok: false, status, error: message, retryable };
  }
}
