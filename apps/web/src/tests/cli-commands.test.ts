import { describe, expect, it } from "vitest";
import { buildAwsS3SyncCommand, buildRcloneCopyCommand, shellQuote } from "@/lib/cli-commands";

describe("CLI download command builders", () => {
  it("quotes strings containing spaces or shell characters safely", () => {
    expect(shellQuote("simple/path-1.txt")).toBe("simple/path-1.txt");
    expect(shellQuote("my folder/it's here")).toBe("'my folder/it'\\''s here'");
  });

  it("builds credential-free rclone copy commands across providers", () => {
    expect(
      buildRcloneCopyCommand(
        {
          provider: "aws-s3",
          endpoint: null,
          region: "us-west-2",
          forcePathStyle: false,
        },
        "media",
        "photos/2026/",
      ),
    ).toBe(
      "rclone copy ':s3,provider=AWS,env_auth=true,region=us-west-2:media/photos/2026/' ./2026 --progress",
    );

    expect(
      buildRcloneCopyCommand(
        {
          provider: "cloudflare-r2",
          endpoint: "https://acct.r2.cloudflarestorage.com/",
          region: "auto",
          forcePathStyle: false,
        },
        "assets",
        "",
      ),
    ).toBe(
      "rclone copy ':s3,provider=Cloudflare,env_auth=true,endpoint=\"https://acct.r2.cloudflarestorage.com\":assets/' ./assets --progress",
    );

    expect(
      buildRcloneCopyCommand(
        {
          provider: "digitalocean-spaces",
          endpoint: "https://nyc3.digitaloceanspaces.com",
          region: "nyc3",
          forcePathStyle: false,
        },
        "media",
        "",
      ),
    ).toBe(
      "rclone copy ':s3,provider=DigitalOcean,env_auth=true,region=nyc3,endpoint=\"https://nyc3.digitaloceanspaces.com\":media/' ./media --progress",
    );

    expect(
      buildRcloneCopyCommand(
        {
          provider: "hetzner",
          endpoint: "https://fsn1.your-objectstorage.com",
          region: "fsn1",
          forcePathStyle: false,
        },
        "media",
        "",
      ),
    ).toBe(
      "rclone copy ':s3,provider=Hetzner,env_auth=true,region=fsn1,endpoint=\"https://fsn1.your-objectstorage.com\":media/' ./media --progress",
    );

    expect(
      buildRcloneCopyCommand(
        {
          provider: "rustfs",
          endpoint: "http://127.0.0.1:9000",
          region: "us-east-1",
          forcePathStyle: true,
        },
        "media",
        "",
      ),
    ).toBe(
      "rclone copy ':s3,provider=Other,env_auth=true,region=us-east-1,endpoint=\"http://127.0.0.1:9000\",force_path_style=true:media/' ./media --progress",
    );

    expect(
      buildRcloneCopyCommand(
        {
          provider: "minio",
          endpoint: "http://127.0.0.1:9000",
          region: "us-east-1",
          forcePathStyle: true,
        },
        "dev-bucket",
        "my folder/",
      ),
    ).toBe(
      "rclone copy ':s3,provider=Minio,env_auth=true,region=us-east-1,endpoint=\"http://127.0.0.1:9000\",force_path_style=true:dev-bucket/my folder/' './my folder' --progress",
    );

    expect(
      buildRcloneCopyCommand(
        {
          provider: "custom",
          endpoint: "https://pksjyvhgcrvtahejvqim.storage.supabase.co/storage/v1/s3",
          region: "us-west-1",
          forcePathStyle: true,
        },
        "tess-track",
        "",
      ),
    ).toBe(
      "rclone copy ':s3,provider=Other,env_auth=true,region=us-west-1,endpoint=\"https://pksjyvhgcrvtahejvqim.storage.supabase.co/storage/v1/s3\",force_path_style=true:tess-track/' ./tess-track --progress",
    );
  });

  it("builds credential-free aws s3 sync commands", () => {
    expect(
      buildAwsS3SyncCommand({ endpoint: null, region: "eu-central-1" }, "backups", "2026/"),
    ).toBe("aws s3 sync s3://backups/2026/ ./2026 --region eu-central-1");

    expect(
      buildAwsS3SyncCommand(
        { endpoint: "https://acct.r2.cloudflarestorage.com/", region: "auto" },
        "media",
        "",
      ),
    ).toBe("aws s3 sync s3://media/ ./media --endpoint-url https://acct.r2.cloudflarestorage.com");
  });
});
