import { ChevronDown, Clock, Code2, Copy, FileText, Globe, HardDrive } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ApiError, objectsApi } from "@/lib/api";
import {
  PRESIGN_DURATIONS,
  publicHostLabel,
  publicLinkFormats,
  s3Uri,
  type PresignDuration,
} from "@/lib/link-formats";
import { cn } from "@/lib/utils";

async function copyText(text: string, success: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(success);
  } catch {
    toast.error("Could not copy to the clipboard");
  }
}

/** Copy-link menu: presigned durations, public CDN formats (when configured) and the S3 path. */
export function CopyLinkMenu({
  connectionId,
  bucket,
  objectKey,
  publicBaseUrl,
  isAdmin,
  triggerClassName,
  label = "Copy link",
  compact = false,
}: {
  connectionId: string;
  bucket: string;
  objectKey: string;
  publicBaseUrl: string | null;
  isAdmin: boolean;
  triggerClassName?: string;
  label?: string;
  /** Tall icon-over-label button for the phone action grid. */
  compact?: boolean;
}) {
  const durations = PRESIGN_DURATIONS.filter((d) => isAdmin || !d.adminOnly);
  const publicLinks = publicBaseUrl ? publicLinkFormats(publicBaseUrl, objectKey) : null;

  const copyPresigned = async (duration: PresignDuration) => {
    try {
      const { url } = await objectsApi.presignGet({
        connectionId,
        bucket,
        key: objectKey,
        expiresIn: duration.seconds,
      });

      await copyText(url, `Copied ${duration.label} link`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to create link");
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {compact ? (
          <Button
            variant="outline"
            className={cn("h-14 flex-col gap-1 px-1 font-mono text-[10px]", triggerClassName)}
          >
            <Copy strokeWidth={1.5} className="h-4 w-4" />
            <span>{label}</span>
          </Button>
        ) : (
          <Button variant="outline" size="toolbar" className={cn(triggerClassName)}>
            <Copy strokeWidth={1.5} className="h-3.5 w-3.5" />
            <span>{label}</span>
            <ChevronDown strokeWidth={1.5} className="h-3 w-3 opacity-70" />
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuLabel className="font-mono text-[10px] tracking-wider text-muted-foreground uppercase">
          Temporary link
        </DropdownMenuLabel>
        <DropdownMenuGroup>
          {durations.map((duration) => (
            <DropdownMenuItem key={duration.seconds} onSelect={() => void copyPresigned(duration)}>
              <Clock className="h-3.5 w-3.5" />
              <span>{duration.label}</span>
              <span className="ml-auto font-mono text-[10px] text-muted-foreground">
                {duration.hint}
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>

        {publicBaseUrl && publicLinks && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="truncate font-mono text-[10px] tracking-wider text-muted-foreground uppercase">
              Public CDN · {publicHostLabel(publicBaseUrl)}
            </DropdownMenuLabel>
            <DropdownMenuGroup>
              <DropdownMenuItem onSelect={() => void copyText(publicLinks.plain, "Copied URL")}>
                <Globe className="h-3.5 w-3.5" />
                <span className="shrink-0 whitespace-nowrap">Plain URL</span>
                <span
                  title={publicLinks.plain}
                  className="ml-auto min-w-0 truncate font-mono text-[10px] text-muted-foreground"
                >
                  {publicLinks.plain}
                </span>
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => void copyText(publicLinks.markdown, "Copied Markdown")}
              >
                <FileText className="h-3.5 w-3.5" />
                <span>Markdown</span>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void copyText(publicLinks.html, "Copied HTML")}>
                <Code2 className="h-3.5 w-3.5" />
                <span>HTML</span>
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </>
        )}

        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => void copyText(s3Uri(bucket, objectKey), "Copied S3 path")}
        >
          <HardDrive className="h-3.5 w-3.5" />
          <span className="shrink-0 whitespace-nowrap">S3 path</span>
          <span
            title={s3Uri(bucket, objectKey)}
            className="ml-auto min-w-0 truncate font-mono text-[10px] text-muted-foreground"
          >
            {s3Uri(bucket, objectKey)}
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
