import type { S3ClientConfig } from "@aws-sdk/client-s3";
import { z } from "zod";
import { makeS3Error, type MockS3Record, type MockS3Value } from "./test-helpers";

export interface FakeObject {
  body: Uint8Array;
  contentType: string;
  cacheControl?: string;
  contentDisposition?: string;
  metadata: Record<string, string>;
  lastModified: Date;
}

export interface FakeObjectInput {
  body?: string | Uint8Array;
  contentType?: string;
  cacheControl?: string;
  contentDisposition?: string;
  metadata?: Record<string, string>;
  lastModified?: Date;
}

const credentialsSchema = z.object({ accessKeyId: z.string() });

const deleteInputSchema = z.object({
  Objects: z.array(z.object({ Key: z.string() })),
});

const metadataSchema = z.record(z.string(), z.string());

function str(value: MockS3Value): string {
  return value === undefined || value === null ? "" : String(value);
}

function optionalStr(value: MockS3Value): string | undefined {
  return value === undefined || value === null ? undefined : String(value);
}

async function readBody(value: MockS3Value): Promise<Uint8Array> {
  if (value instanceof Uint8Array) return value;

  if (value instanceof ReadableStream)
    return new Uint8Array(await new Response(value).arrayBuffer());

  return new TextEncoder().encode(str(value));
}

/** One clock for every fake account, so a copy is always newer than its source. */
let clock = Date.UTC(2026, 10, 1);

function tick(): number {
  clock += 1000;

  return clock;
}

function etagOf(obj: FakeObject): string {
  return `"${obj.body.byteLength}-${obj.lastModified.getTime()}"`;
}

/**
 * In-memory S3 for one provider account: buckets of objects with metadata,
 * honest `ListObjectsV2` pagination (StartAfter-style tokens), copy, delete,
 * get and put. Hooks let tests gate or fail individual calls.
 */
export class FakeS3 {
  readonly objects = new Map<string, FakeObject>();
  readonly calls: Array<{ name: string; input: MockS3Record }> = [];
  pageSize = 1000;
  /** Awaited before every command; throw to fail it. */
  beforeCommand: (name: string, input: MockS3Record) => Promise<void> = async () => undefined;
  /** Keys DeleteObjects reports as errors. */
  deleteErrors = new Set<string>();
  /** Destination keys CopyObject fails for. */
  copyErrors = new Set<string>();

  private id(bucket: string, key: string): string {
    return `${bucket}\n${key}`;
  }

  put(bucket: string, key: string, input: FakeObjectInput = {}): void {
    const body =
      input.body instanceof Uint8Array ? input.body : new TextEncoder().encode(input.body ?? key);

    this.objects.set(this.id(bucket, key), {
      body,
      contentType: input.contentType ?? "application/octet-stream",
      cacheControl: input.cacheControl,
      contentDisposition: input.contentDisposition,
      metadata: input.metadata ?? {},
      lastModified: input.lastModified ?? new Date(tick()),
    });
  }

  get(bucket: string, key: string): FakeObject | undefined {
    return this.objects.get(this.id(bucket, key));
  }

  keys(bucket: string): string[] {
    const prefix = `${bucket}\n`;
    const keys: string[] = [];

    for (const id of this.objects.keys()) {
      if (id.startsWith(prefix)) keys.push(id.slice(prefix.length));
    }

    return keys.sort();
  }

  count(name: string): number {
    return this.calls.filter((call) => call.name === name).length;
  }

  private head(obj: FakeObject): MockS3Record {
    return {
      ContentLength: obj.body.byteLength,
      ETag: etagOf(obj),
      LastModified: obj.lastModified,
      ContentType: obj.contentType,
      CacheControl: obj.cacheControl,
      ContentDisposition: obj.contentDisposition,
      Metadata: { ...obj.metadata },
    };
  }

  private require(bucket: string, key: string): FakeObject {
    const obj = this.get(bucket, key);

    if (!obj) throw makeS3Error("Not Found", "NotFound", 404);

    return obj;
  }

  async handle(name: string, input: MockS3Record): Promise<MockS3Record> {
    this.calls.push({ name, input });
    await this.beforeCommand(name, input);

    const bucket = str(input["Bucket"]);
    const key = str(input["Key"]);

    switch (name) {
      case "ListObjectsV2Command": {
        const prefix = str(input["Prefix"]);
        const after = str(input["ContinuationToken"]);
        const max = Math.min(Number(input["MaxKeys"] ?? 1000), this.pageSize);
        const delimiter = str(input["Delimiter"]);
        const commonPrefixes = new Set<string>();

        const matching = this.keys(bucket).filter((k) => {
          if (!k.startsWith(prefix) || k <= after) return false;

          const cut = delimiter ? k.indexOf(delimiter, prefix.length) : -1;

          if (cut === -1) return true;

          commonPrefixes.add(k.slice(0, cut + delimiter.length));

          return false;
        });

        const page = matching.slice(0, max);
        const truncated = matching.length > page.length;

        return {
          CommonPrefixes: [...commonPrefixes].map((Prefix) => ({ Prefix })),
          Contents: page.map((k) => {
            const obj = this.get(bucket, k)!;

            return {
              Key: k,
              Size: obj.body.byteLength,
              ETag: etagOf(obj),
              LastModified: obj.lastModified,
            };
          }),
          IsTruncated: truncated,
          NextContinuationToken: truncated ? page.at(-1) : undefined,
        };
      }

      case "HeadObjectCommand":
        return this.head(this.require(bucket, key));
      case "GetObjectCommand": {
        const obj = this.require(bucket, key);

        return {
          ...this.head(obj),
          Body: { transformToWebStream: () => new Response(obj.body).body! },
        };
      }

      case "PutObjectCommand": {
        this.put(bucket, key, {
          body: await readBody(input["Body"]),
          contentType: optionalStr(input["ContentType"]),
          cacheControl: optionalStr(input["CacheControl"]),
          contentDisposition: optionalStr(input["ContentDisposition"]),
          metadata: metadataSchema.optional().parse(input["Metadata"]),
        });

        return { ETag: etagOf(this.get(bucket, key)!) };
      }

      case "CopyObjectCommand": {
        const [sourceBucket, ...rest] = str(input["CopySource"]).split("/");
        const sourceKey = rest.map(decodeURIComponent).join("/");
        const source = this.require(decodeURIComponent(sourceBucket ?? ""), sourceKey);

        if (this.copyErrors.has(key)) throw makeS3Error("Internal error", "InternalError", 500);

        this.objects.set(this.id(bucket, key), {
          ...source,
          metadata: { ...source.metadata },
          lastModified: new Date(tick()),
        });

        return { CopyObjectResult: { ETag: etagOf(this.get(bucket, key)!) } };
      }

      case "DeleteObjectCommand":
        this.objects.delete(this.id(bucket, key));

        return {};

      case "DeleteObjectsCommand": {
        const { Objects } = deleteInputSchema.parse(input["Delete"]);
        const Deleted: MockS3Record[] = [];
        const Errors: MockS3Record[] = [];

        for (const { Key } of Objects) {
          if (this.deleteErrors.has(Key)) {
            Errors.push({ Key, Code: "AccessDenied", Message: "Access Denied" });
          } else {
            this.objects.delete(this.id(bucket, Key));
            Deleted.push({ Key });
          }
        }

        return { Deleted, Errors };
      }

      default:
        throw makeS3Error(`${name} is not faked`, "NotImplemented", 501);
    }
  }
}

/** Routes each client to the fake account matching its access key id. */
export function fakeS3World(accounts: Record<string, FakeS3>) {
  return async (name: string, input: MockS3Record, config: S3ClientConfig) => {
    const credentials = credentialsSchema.safeParse(config.credentials);
    const account = credentials.success ? accounts[credentials.data.accessKeyId] : undefined;

    if (!account) throw makeS3Error("Unknown account", "InvalidAccessKeyId", 403);

    return account.handle(name, input);
  };
}
