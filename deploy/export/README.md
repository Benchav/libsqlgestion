# Validated PostgreSQL export

This directory contains two ways to obtain a **validated PostgreSQL logical
dump** from a libSQL/SQLite database:

| Mode | Use |
|---|---|
| **Panel integration** | Download menu on the database detail page. Asynchronous, feature-flagged, backend + isolated worker. |
| **Standalone CLI** | Manual export over SSH, useful for staging and disaster drills. |

Both modes produce logical dumps, never a PostgreSQL data directory or a
running PostgreSQL service. They never modify the source database.

> Production safety: the panel feature is **disabled by default**. The
> production `/docker-compose.yml` is intentionally not modified. SQLite
> downloads keep working even when the PostgreSQL worker is absent or disabled.

## Why the pipeline is split

A PostgreSQL download must not be a hand-edited SQLite dump. The flow is:

1. **Backend** creates a consistent SQLite snapshot:
   - local SQLite and mounted managed libSQL: read-only `VACUUM INTO`;
   - managed libSQL whose file is not mounted: engine `/dump` + verified replay.
   The local backup runs in its own concurrency lane so a scheduled snapshot or
   a PostgreSQL export cannot delay a SQLite download.
2. The snapshot is streamed to an **isolated export worker** with a shared-secret
   token and SHA-256 checksum.
3. The worker loads the snapshot with **pgloader** into a temporary local
   PostgreSQL instance.
4. It validates:
   - source/target table list and row counts;
   - constraint validity and parity warnings;
   - sequence values (never behind the data);
   - restore of the plain `.sql` dump with `ON_ERROR_STOP=1`;
   - restore of the custom `.dump` with `pg_restore --exit-on-error`;
   - exact row counts, constraints and sequences after both restores.
5. Only then are `.sql`, `.dump` and the manifest exposed for download.
6. Temporary PostgreSQL data and source snapshots are removed. Dumps expire
   according to retention.

If any hard validation fails, the PostgreSQL download is not offered. The
SQLite download remains available.

## Enable the panel integration

### 1. Generate a worker token

```bash
openssl rand -hex 32
```

The same value must be used in the worker and in the backend. Keep it out of
git, chat and screenshots.

### 2. Deploy the worker separately

Use `docker-compose.export-worker.yml` as a **separate** Coolify Docker Compose
resource (or a separate Docker stack). Do not add it to the existing production
`/docker-compose.yml`.

Required environment for the worker resource:

```env
POSTGRES_EXPORT_WORKER_TOKEN=<the same 32+ byte token>
# Only if your Docker network is not "coolify":
POSTGRES_EXPORT_NETWORK=coolify
# Dedicated worker data directory; never point this at /app/data of the panel:
POSTGRES_EXPORT_DATA_DIR=/srv/libsqlite/postgres-exports
# Optional resource limits (defaults: 2 GB RAM, 2 CPUs, 512 PIDs):
POSTGRES_EXPORT_MEMORY_LIMIT=2g
POSTGRES_EXPORT_CPUS=2
```

The worker:

- does not receive the Docker socket;
- publishes no ports;
- uses a read-only root filesystem plus a writable `/exports` volume;
- runs as an unprivileged user after the entrypoint fixes volume ownership;
- starts a temporary PostgreSQL that listens on loopback only;
- has a bounded queue and an overall job timeout.

### 3. Configure the existing backend

The branch does **not** modify the production `/docker-compose.yml`. Activation
requires a small additive change to the backend service in a maintenance window,
so Coolify passes the new variables into the container. Keep the flag false
until the worker and staging validation are ready:

```yaml
    environment:
      # ... existing variables ...
      POSTGRES_EXPORT_ENABLED: ${POSTGRES_EXPORT_ENABLED:-false}
      POSTGRES_EXPORT_WORKER_URL: ${POSTGRES_EXPORT_WORKER_URL:-http://export-worker:8099}
      POSTGRES_EXPORT_WORKER_TOKEN: ${POSTGRES_EXPORT_WORKER_TOKEN:-}
      POSTGRES_EXPORT_STAGING_DIR: ${POSTGRES_EXPORT_STAGING_DIR:-/app/data/tmp/exports}
      POSTGRES_EXPORT_RETENTION_HOURS: ${POSTGRES_EXPORT_RETENTION_HOURS:-24}
      POSTGRES_EXPORT_MAX_SOURCE_BYTES: ${POSTGRES_EXPORT_MAX_SOURCE_BYTES:-4294967296}
      POSTGRES_EXPORT_JOB_TIMEOUT_MS: ${POSTGRES_EXPORT_JOB_TIMEOUT_MS:-2700000}
```

Set the actual values in the Coolify environment (or the host `.env` used by
Compose). Do **not** edit database tokens, `MASTER_KEY`, volumes or runtime
containers as part of this change.

```env
POSTGRES_EXPORT_ENABLED=true
POSTGRES_EXPORT_WORKER_URL=http://export-worker:8099
POSTGRES_EXPORT_WORKER_TOKEN=<the same token>
POSTGRES_EXPORT_RETENTION_HOURS=24
POSTGRES_EXPORT_MAX_SOURCE_BYTES=4294967296
POSTGRES_EXPORT_JOB_TIMEOUT_MS=2700000
```

Redeploy only the backend/panel application. The worker must share a Docker
network with the backend and be resolvable by its container name.

### 4. Verify

```bash
curl -fsS https://panel.example.com/api/v1/health
```

Then, as the panel user, open a database and press **Download**. The PostgreSQL
section is visible only when the backend can reach a healthy worker. If it is
disabled, the reason is shown in the menu.

SQLite and PostgreSQL are independent lanes. To verify isolation, start a
PostgreSQL export, then start a SQLite download for the same database. The
SQLite job must reach `ready` without waiting for the PostgreSQL job, and a
worker failure must leave the SQLite artifact downloadable.

API endpoints:

```text
GET  /api/v1/databases/:id/export-capabilities
GET  /api/v1/databases/:id/exports
POST /api/v1/databases/:id/exports       {"format":"postgresql"}
GET  /api/v1/databases/:id/exports/:exportId
GET  /api/v1/databases/:id/exports/:exportId/download?format=sql|dump|manifest
GET  /api/v1/databases/:id/download        (SQLite, consistent snapshot)
```

All endpoints require the same session/permission checks as the panel and are
scoped to the database/project. The worker token is never exposed to the
browser.

## Rollback

1. Set `POSTGRES_EXPORT_ENABLED=false` and redeploy the backend.
2. Stop/remove the worker resource if desired.
3. SQLite downloads continue to work; no database, token, volume or runtime is
   changed.

If a deployment fails, use the previous backend image and keep the worker
stopped. Do not delete the panel data volume.

## Staging validation before production

Use a **copy** of a real ERP database, never the live file:

```bash
sudo ./deploy/export/export-postgres.sh \
  --db-file /srv/libsqlite/staging/copy-of-erp.db \
  --output-dir /srv/libsqlite/staging/exports \
  --name erp-staging
```

Then inspect the manifest and restore into a clean PostgreSQL 16/17:

```bash
psql -v ON_ERROR_STOP=1 -d erp_verify -f /srv/libsqlite/staging/exports/erp-staging.postgres.sql
# or
pg_restore -d erp_verify --exit-on-error /srv/libsqlite/staging/exports/erp-staging.postgres.dump
```

Check row counts, constraints, sequences and representative ERP queries before
enabling the panel flag.

## Standalone CLI

`export-postgres.sh` remains available for an operator with Docker, `python3`,
`sha256sum` and `timeout`. It starts a disposable PostgreSQL container on an
isolated Docker network, uses pgloader, validates the restore and writes the same
artifact set to a local directory. It is not connected to the panel.

See `./export-postgres.sh --help`.

## Known limitations

- FTS5/virtual tables and their shadow tables are not exported; they are removed
  from the disposable snapshot and listed in the manifest.
- Views and triggers are not recreated; they are listed in the manifest.
- SQLite is dynamically typed. pgloader infers PostgreSQL types; a value that
  does not fit an inferred type makes the export fail rather than emit a broken
  dump.
- `WITHOUT ROWID`, `STRICT`, generated columns, partial indexes and collations
  are reported as warnings and need review.
- Constraint parity is reported. A missing source primary/unique/foreign key is
  a manifest warning, not a hard failure; hard validation still requires the
  dump to restore and counts/sequences to match.
- The conversion is not claimed to be 100% lossless. Always review the manifest.
- The worker is single-job and intentionally not a multi-tenant conversion
  service.

## Security notes

- Worker and backend communicate only over the internal Docker network.
- The worker token is required for every job and download; health is the only
  unauthenticated endpoint and exposes no data.
- Uploads are size-limited, checksum-verified and written under a dedicated
  volume.
- PostgreSQL uses `trust` authentication only on loopback inside the disposable
  container; no port is published.
- No database is uploaded to a third-party service.
- Export dumps are temporary and permission-restricted; retention deletes them.
