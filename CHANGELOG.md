# Changelog

All notable changes to LibSQLite are documented here.

## [Unreleased] - 2026-12-10

### Added

- Coolify deployment template `docker-compose.coolify.yml` for new Docker Compose resources.
- Standalone VPS installer `install.sh` with one-command panel-only and full modes.
- Panel-only/local SQLite mode without Docker socket or public libSQL URLs.
- Full runtime mode with dedicated libSQL containers, wildcard DNS and DNS-01 TLS.
- Support for an existing external Traefik via `docker-compose.external-traefik.yml`.
- Backup, restore and upgrade scripts with a daily systemd backup timer.
- GitHub Actions CI for tests, frontend build, Compose validation and ShellCheck.
- Multi-arch GHCR release workflow for backend, gateway and frontend images.
- Deployment guides for Coolify, standalone VPS and wildcard database TLS.
- Env examples for Coolify and standalone deployments.
- Standalone validated PostgreSQL export tool under `deploy/export/`.
- Feature-flagged panel PostgreSQL export with isolated worker, pgloader validation, `.sql`, `.dump` and manifest downloads.
- Consistent SQLite download snapshots (`VACUUM INTO`/libSQL dump replay) instead of streaming the live database file.
- `GET /databases/:id/usage` API documentation and dashboard storage information.

### Changed

- Corrected backend/frontend port and health-path references in existing documentation.
- Updated the root README to distinguish Coolify production from new-server installation.
- Added a `.gitignore` exception for deployment env examples.
- Database downloads now use a verified snapshot and clean up temporary files after streaming.
- SQLite downloads are now asynchronous jobs with phase progress, a reusable prepared `.db`, and no browser-blocking dump/replay request.
- Managed libSQL downloads and PostgreSQL export snapshots now use a read-only local `VACUUM INTO` backup when the runtime file is mounted, avoiding the multi-minute engine dump/replay path. The logical dump remains a fallback for unmounted or remote runtimes.
- SQLite downloads and PostgreSQL exports now run in independent lanes: one active job per database and format, separate concurrency slots, and independent UI polling. A slow or failed PostgreSQL export cannot block or break a SQLite download.
- The download menu hides the optional PostgreSQL lane while no worker is configured. It reappears automatically when `POSTGRES_EXPORT_ENABLED=true` and the worker is healthy.
- Added a hard watchdog for stalled SQLite preparation jobs and documented `SNAPSHOT_FAST_EXPORT_CONCURRENCY` and `SQLITE_DOWNLOAD_JOB_TIMEOUT_MS`.
- `npm test` and `npm run build` now share a workspace preflight that catches missing dependencies, broken native modules and a local Next server holding `.next`.
- Removed the Node 24 `shell: true` deprecation noise from the test runner on Windows.
- `test:urls` now uses the project's `sqlite3` driver instead of the Node 24-only `node:sqlite` module, so the root quality gate works on Node 20 (CI) and newer Node.

### Security

- The standalone installer refuses to run on a host with Coolify detected.
- Reinstalls preserve the existing `MASTER_KEY` and skip first-admin creation when `control.db` exists.
- Backups include `control.db`, `master.key`, configuration and managed data.
- The installer writes a persistent `master.key` file for backup and recovery.
- The PostgreSQL worker has no Docker socket, no published ports, a shared-secret token, bounded uploads and a read-only root filesystem.
- PostgreSQL export is disabled by default and cannot be enabled by the existing compose alone.

### Not changed

- The existing root `docker-compose.yml`.
- Existing Dockerfiles.
- Database tokens, `MASTER_KEY`, volumes, networks or data-plane containers.
