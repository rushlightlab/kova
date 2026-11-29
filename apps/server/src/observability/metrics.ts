/** Request duration histogram buckets, in seconds. */
const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];

interface Histogram {
  labels: string;
  counts: number[];
  sum: number;
  count: number;
}

interface Gauge {
  help: string;
  type: "gauge" | "counter";
  read: () => number;
}

function escapeLabel(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
}

function labelSet(labels: Array<[string, string]>): string {
  return labels.map(([name, value]) => `${name}="${escapeLabel(value)}"`).join(",");
}

/**
 * Minimal in-process Prometheus registry: HTTP request counters and
 * durations by route template, S3 error counters, and pull-time gauges.
 */
export class MetricsRegistry {
  private readonly requests = new Map<string, number>();
  private readonly durations = new Map<string, Histogram>();
  private readonly s3Errors = new Map<string, number>();
  private readonly gauges = new Map<string, Gauge>();

  observeRequest(method: string, route: string, status: number, durationMs: number): void {
    const requestKey = labelSet([
      ["method", method],
      ["route", route],
      ["status", String(status)],
    ]);

    this.requests.set(requestKey, (this.requests.get(requestKey) ?? 0) + 1);

    const durationKey = labelSet([
      ["method", method],
      ["route", route],
    ]);

    let histogram = this.durations.get(durationKey);

    if (!histogram) {
      histogram = {
        labels: durationKey,
        counts: DURATION_BUCKETS.map(() => 0),
        sum: 0,
        count: 0,
      };

      this.durations.set(durationKey, histogram);
    }

    const seconds = durationMs / 1000;

    for (let i = 0; i < DURATION_BUCKETS.length; i++) {
      if (seconds <= DURATION_BUCKETS[i]!) histogram.counts[i]!++;
    }

    histogram.sum += seconds;
    histogram.count++;
  }

  recordS3Error(command: string, code: string): void {
    const key = labelSet([
      ["command", command],
      ["code", code],
    ]);

    this.s3Errors.set(key, (this.s3Errors.get(key) ?? 0) + 1);
  }

  /** Registers (or replaces) a value read at scrape time. */
  setGauge(name: string, help: string, read: () => number, type: Gauge["type"] = "gauge"): void {
    this.gauges.set(name, { help, type, read });
  }

  render(): string {
    const lines: string[] = [];

    lines.push(
      "# HELP kova_http_requests_total HTTP requests by method, route template and status.",
    );
    lines.push("# TYPE kova_http_requests_total counter");

    for (const [labels, value] of this.requests) {
      lines.push(`kova_http_requests_total{${labels}} ${value}`);
    }

    lines.push(
      "# HELP kova_http_request_duration_seconds HTTP request duration by route template.",
    );
    lines.push("# TYPE kova_http_request_duration_seconds histogram");

    for (const histogram of this.durations.values()) {
      DURATION_BUCKETS.forEach((bucket, i) => {
        lines.push(
          `kova_http_request_duration_seconds_bucket{${histogram.labels},le="${bucket}"} ${histogram.counts[i]}`,
        );
      });

      lines.push(
        `kova_http_request_duration_seconds_bucket{${histogram.labels},le="+Inf"} ${histogram.count}`,
      );
      lines.push(`kova_http_request_duration_seconds_sum{${histogram.labels}} ${histogram.sum}`);
      lines.push(
        `kova_http_request_duration_seconds_count{${histogram.labels}} ${histogram.count}`,
      );
    }

    lines.push("# HELP kova_s3_errors_total Failed S3 API calls by command and error code.");
    lines.push("# TYPE kova_s3_errors_total counter");

    for (const [labels, value] of this.s3Errors) {
      lines.push(`kova_s3_errors_total{${labels}} ${value}`);
    }

    for (const [name, gauge] of this.gauges) {
      let value: number;

      try {
        value = gauge.read();
      } catch {
        continue;
      }

      lines.push(`# HELP ${name} ${gauge.help}`);
      lines.push(`# TYPE ${name} ${gauge.type}`);
      lines.push(`${name} ${Number.isFinite(value) ? value : 0}`);
    }

    return `${lines.join("\n")}\n`;
  }
}

/** Process-wide registry shared by the HTTP app and the S3 client pool. */
export const metrics = new MetricsRegistry();
