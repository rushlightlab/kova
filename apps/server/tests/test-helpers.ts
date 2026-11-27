import { S3Client, type S3ClientConfig } from "@aws-sdk/client-s3";

export type MockS3Value =
  | string
  | number
  | boolean
  | null
  | undefined
  | Date
  | Uint8Array
  | Buffer
  | (() => ReadableStream<Uint8Array>)
  | MockS3Value[]
  | { [key: string]: MockS3Value };

export type MockS3Record = Record<string, MockS3Value>;

export function makeMockS3Factory(
  handler: (
    commandName: string,
    input: MockS3Record,
    config: S3ClientConfig,
  ) => Promise<MockS3Record>,
): (config: S3ClientConfig) => S3Client {
  return (config: S3ClientConfig) => {
    const realClient = new S3Client(config);

    const mockClient = {
      config: realClient.config,
      middlewareStack: realClient.middlewareStack,
      send: async (cmd: { constructor: { name: string }; input?: MockS3Record }) =>
        handler(cmd.constructor.name, cmd.input ?? {}, config),
      destroy: () => {
        realClient.destroy();
      },
    };

    // SAFETY: Test double implements the subset of S3Client (`send`, `destroy`) invoked by Kova routes.
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions
    return mockClient as unknown as S3Client;
  };
}

export async function readJson<T>(res: Response): Promise<T> {
  // SAFETY: Integration test helper; callers verify HTTP status and assert concrete fields on the parsed body.
  return (await res.json()) as T;
}

export function makeS3Error(
  message: string,
  code: string,
  httpStatusCode: number,
): Error & { Code: string; $metadata: { httpStatusCode: number } } {
  return Object.assign(new Error(message), {
    Code: code,
    $metadata: { httpStatusCode },
  });
}
