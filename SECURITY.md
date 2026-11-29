# Security Policy

## Supported Versions

Security fixes are released for the latest minor release on `main`:

| Version | Supported |
| :------ | :-------- |
| `0.2.x` | Yes       |
| `0.1.x` | No        |

## Reporting a Vulnerability

Please **do not** open public GitHub issues for suspected security vulnerabilities.

Report vulnerabilities privately via GitHub Security Advisories:

- <https://github.com/rushlightlab/kova/security/advisories/new>

Include steps to reproduce, affected version/commit, and any suggested remediation. We aim to acknowledge reports within 72 hours and coordinate fixes prior to public disclosure.

## Hardening Reminders for Self-Hosting

- Set a strong 32-byte `KOVA_ENCRYPTION_KEY` (`openssl rand -hex 32`) and back it up outside `/data`.
- On public or headless deployments, set `KOVA_ADMIN_EMAIL` and `KOVA_ADMIN_PASSWORD` on first boot so the unauthenticated `/setup` route is disabled immediately.
- Bind Kova to `127.0.0.1:3000:3000` behind a TLS-terminating reverse proxy (Caddy, Nginx, Traefik) and configure `KOVA_TRUSTED_PROXIES` accurately for IP rate limiting and audit logs.
- Keep `KOVA_ALLOW_PRIVATE_ENDPOINTS=false` unless explicitly connecting to trusted LAN/Docker S3 services (e.g., local MinIO, Garage, or RustFS).
- Run the published distroless container with `--read-only`, `--tmpfs /tmp`, `--cap-drop ALL`, and `no-new-privileges:true` (configured by default in `docker-compose.example.yml`).
