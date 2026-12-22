# Changelog

All notable changes to Kova are documented in this file.

## [0.3.1] — 2026-12-21

Patch release for the copied `rclone` command generator.

### Upgrading from 0.3

- Pull `:0.3.1` (or the moving `:0.3` / `:latest` tags) and recreate the container with the same env file and volume. No config changes or database migrations are required.

### Fixed

- Copied **rclone** commands now quote custom endpoint values containing `:` or `,`, fixing `Custom endpoint "https" was not a valid URI` errors.

## [0.3.0] — 2026-12-21

Folder and bucket ZIP64 downloads, direct-to-folder sync, and CLI helpers, plus connection and mobile fixes.

### Upgrading from 0.2

- Back up the `/data` volume, then change the image tag from `:0.2` to `:0.3` (`:0.2` only receives 0.2.x patches). Keep the same `KOVA_ENCRYPTION_KEY` and volume.
- Database migrations run automatically on start. Existing sessions, share links and saved credentials keep working.
- ZIP downloads now allow archives larger than 512 MiB by default (up to 100,000 files and no total byte limit). Set `KOVA_ZIP_MAX_FILES` or `KOVA_ZIP_MAX_BYTES` to enforce caps.
- Direct-to-folder sync requires a Chromium browser; other browsers can still download ZIPs or stream through Kova.

### Added

- **Folder & Bucket Downloads**: The toolbar **Download** menu streams selected files and folders (recursively), the current folder, or the whole bucket as a **ZIP64** archive (supports >65,535 files and >4 GiB archives, preserves `LastModified` timestamps, prefetches objects in parallel after slow start, strips parent prefixes for single-folder archives, skips objects deleted mid-stream, and supports Unicode filenames). Archives larger than 512 MiB are allowed by default, with optional `KOVA_ZIP_MAX_FILES` and `KOVA_ZIP_MAX_BYTES` caps.
- **Direct-to-Folder Sync & CLI Commands**: Chromium browsers can sync selected items, the current folder, or a whole bucket straight into a local folder via the File System Access API (with skip-existing resume, pause/resume, cancel, retry, and automatic proxy fallback on CORS errors). The **Download** menu also copies credential-free `rclone copy` and `aws s3 sync` commands, and folder rows include a quick ZIP download button.

### Fixed

- Connection test results mark **Browser CORS** as not needed instead of a failure when **Transfer files through Kova** is enabled, and the connection and share-link dialogs scroll their content instead of being clipped on narrow or short screens. Expanded Activity log and job details stay visible on mobile. The container runtime is updated to Bun 1.5.0 (patched Debian `libc6`).

## [0.2.0] — 2026-11-29

Version history, background jobs for folder operations, bulk rename, copying between providers, and a System tab for backups and maintenance, plus security, reliability and browser improvements.

### Upgrading from 0.1

- Back up the `/data` volume, then change the image tag from `:0.1` to `:0.2` (`:0.1` only receives 0.1.x patches). Keep the same `KOVA_ENCRYPTION_KEY` and volume.
- Database migrations run automatically on start. Existing sessions, share links and saved credentials keep working.
- Behaviour changes for Members: overwriting an existing file now needs `objects:edit` (not just `objects:upload`), and their temporary links last at most 24 hours.
- Optional: set `KOVA_AUTH_SECRET` (32+ characters) so a future `KOVA_ENCRYPTION_KEY` rotation doesn't sign everyone out.

### Added

- **Object Version History**: Inspector **Versions** tab on versioned buckets lists versions and delete markers, with preview, download, restore (needs edit) and permanent delete (needs delete), all audited.
- **Background Jobs**: Persisted job runner with progress, per-key locking and cancellation. Bucket reindex, folder delete, folder move/rename, bulk rename, cross-provider copy and backups run as jobs, shown in a browser jobs tray and in **Settings → Administration → System**.
- **Folder Operations**: Recursive folder delete (object count in the confirmation, 1,000-key batches, partial-failure reporting), folder rename/move across buckets on one connection, and drag-to-move for files and folders.
- **Bulk Rename**: Find & replace (literal or regex), add text, or change case for many files with a live before/after preview, duplicate and conflict detection.
- **Cross-Provider Copy**: **Copy to** any connection/bucket/folder (e.g. R2 → S3) with skip / overwrite / only-if-changed options and a dry run; streams server-side and keeps content type, caching headers and custom metadata.
- **System Tab**: Background jobs, scheduled SQLite backups (`VACUUM INTO`, retention, download, optional copy to a bucket), activity webhook status with test events, unfinished multipart upload cleanup (24 h default) and expired share purge.
- **Connections**: Health column, readable location, CORS checker in test results (per-capability results, copyable CORS JSON, one-click apply), and a public URL field for CDN links.
- **Browser**: Listings page past 1,000 objects with a folder summary bar; URL deep links (`?c=&b=&p=&f=`); arrow-key navigation, Space quick look, Shift-click ranges; grid image thumbnails; type filters with counts; permission-aware actions; mobile layout with collapsed breadcrumb, floating upload button and bottom-sheet inspector.
- **Inspector & Editor**: CodeMirror 6 editor with syntax colours for light and dark mode and conflict resolution (Compare / Reload theirs / Overwrite); copy-link menu (temporary links, public CDN plain/Markdown/HTML, `s3://`); last-modified and storage class.
- **Uploads**: Real cancel for every upload type, retry, queue removal, Keep both / Replace / Skip on existing files, unique names for pasted screenshots, and proxied multipart uploads (no 128 MB limit through Kova).
- **Command Palette**: File-type icons, match highlighting, This bucket / All indexed scope, Recent files, and per-result actions.
- **Share Links**: Per-share max file size and allowed types, QR code, streamed public folder ZIP, paginated public listings, drop zone with progress and clear error states.
- **Users**: Disable/enable accounts and per-user session list with revoke.
- **Observability**: `/api/metrics` (Prometheus; admin session or `KOVA_METRICS_TOKEN`), structured JSON access log (`KOVA_ACCESS_LOG`), and `/api/health` reporting `draining` during shutdown.
- **Previews**: ZIP archives over 8 MB listed from the central directory via HTTP Range; Parquet reads its footer once and only the first 100 rows; multi-file ZIP downloads stream natively through single-use links.

### Changed

- Activity log records sign-ins and failures, sign-outs, password changes, session revokes, connection and bucket changes; exports stream every row; Member visibility is filtered in SQL.
- The activity webhook now actually delivers (batched NDJSON, retries, SSRF-validated).
- Overwriting an existing object requires `objects:edit`; uploads are verified with `HeadObject`; text saves use `If-Match`.
- Member presigned links are capped at 24 hours.
- `KOVA_OIDC_ALLOW_IMPLICIT_LINKING` defaults to `true` so pre-created users can sign in with OIDC (the IdP must assert `email_verified`).
- Versioned database migrations (`schema_migrations`).
- Pinned folders can be reordered by dragging in **Manage pinned folders** (mouse, touch or keyboard); the sidebar follows that order.
- The docked inspector slides open and closed; in grid view it slides over the cards so they re-lay out only once.
- Truncated file names in grid view show the full name in a tooltip; long URLs and names wrap inside tooltips.

### Security

- Anonymous share uploads can no longer overwrite existing files and are signed with exact size and server-chosen content type.
- Share tokens are hashed at rest; auth and share-cookie secrets are separated from `KOVA_ENCRYPTION_KEY` (optional `KOVA_AUTH_SECRET`).
- CSP drops `'unsafe-inline'` scripts; SSRF checks repeat at client creation (DNS rebinding); per-account sign-in and heavy-endpoint rate limits.
- Orphaned share links are revoked; last-admin protection counts only active admins.

### Fixed

- Permission checks for bulk delete, ZIP and search are evaluated once per request instead of once per key; search scoping for prefix-limited Members happens in SQL.
- Share download limits count only successful downloads.
- Network errors no longer sign users out; preview links no longer reload on window focus.
- Metadata edits can no longer be applied to the wrong file; unsaved edits prompt before being discarded.
- Selection is limited to visible rows, so bulk actions never touch items hidden by a filter.
- Admin-created users no longer leave a stray session.
- Share links follow files and folders when they are moved or renamed (single rename, folder move, bulk rename).
- Version history shows a clear notice when the key can't read bucket versioning instead of an Access Denied error.
- Folder item counts no longer include the folder's placeholder object.
- Activity log labels folder moves, folder deletes and bulk renames correctly; backups and other system events have their own System category.
- Copy to defaults to the current bucket; files opened from ⌘K or a deep link are highlighted in the list; the jobs tray no longer covers the inspector.
- Pin rename/unpin buttons appear only for the hovered pin instead of for every pin while the sidebar is hovered.

## [0.1.0] — Initial Release

### Added

- **Multi-Provider S3 & R2 Browser**: Connects to AWS S3, Cloudflare R2, Backblaze B2, MinIO, Garage, RustFS, DigitalOcean Spaces, Wasabi, Hetzner, and custom S3 endpoints with AES-256-GCM encrypted credentials (`KOVA_ENCRYPTION_KEY`) and key rotation CLI (`apps/server/src/crypto/reencrypt-cli.ts`).
- **Virtualized List & Grid Views**: High-throughput file/folder browsing backed by TanStack Virtual, folder stats aggregation (`prefixStats`), type filter pills, multi-column sorting, Pinned Folders (`bookmarks`), and `⌘K` Command Palette search.
- **Direct & Resumable Transfers**: Browser-direct presigned PUT & concurrent multipart uploads with pause/resume/cancel and `navigator.sendBeacon` abort on tab close, streaming Proxy fallback, folder creation, copy/move, 1,000-key batched deletes, and streaming multi-file ZIP downloads.
- **100+ Inline Previews & Conflict-Safe Editing**: Inspector & Fullscreen Lightbox supporting images (including `.heic`/`.heif`/`.tif`/`.tiff` client decoding and isolated `<img>` SVG previews), Range-seeking video/audio, PDF.js viewer, `FontFace` font specimens, Markdown (DOMPurify), paginated JSON tree, Parquet, SQLite WASM (`sql.js`), Excel/ODS (SheetJS), DOCX (Mammoth), 3D models (Three.js), ZIP archives, 1 KB binary hex peek, inline editing (`⌘S`) with `If-Match` ETag conflict protection (`412`), and custom object metadata editing.
- **Opt-In SQLite FTS5 Search**: Substring trigram search across object keys synced automatically on mutations and manual reindex.
- **Access Control & Security**: Admin vs. Member RBAC with per-connection/bucket/prefix scope rules, Last-Admin conflict protection, Better Auth email/password, Passkeys (`@better-auth/passkey`), optional OIDC/SSO, SSRF endpoint validation, trusted reverse-proxy IP resolution, CSP/security headers, CSRF/origin checks, and sliding-window rate limiting.
- **Scoped Share Links & Audit Log**: Passcode-protected `/s/:token` download/upload links with prefix isolation, plus append-only Activity Log with secret redaction, SQL filtering, CSV/JSON export, retention policy, and optional NDJSON webhook delivery.
- **Single-Container Distroless Packaging**: Multi-stage, multi-arch (`linux/amd64`, `linux/arm64`) `oven/bun:1.4.5-distroless` image (`nonroot` UID/GID `65532`, read-only app filesystem, Brotli + Gzip pre-compressed static assets, conditional `ETag`/`304`, and `/api/health` readiness probe).
