# Changelog

All notable changes to Kova are documented in this file.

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
