# Production Guide

This guide is the recommended path to deploy libsqlite in production on Ubuntu, VPS, or Coolify.

It assumes:

- you have a domain or subdomain ready
- you can mount a persistent volume
- you want the backend and frontend to be deployable as separate Docker apps

## 1. Production architecture

Recommended split:

- `backend`: API, authentication, RBAC, control plane, migrations, discovery, SQLite/libsql operations
- `frontend`: admin panel UI

Recommended storage split:

- control plane DB: `control.db`
- managed SQLite databases: structured tree under `SQLITE_STORAGE_ROOT`
- optional raw discovery path: mounted folder with existing `.db` files before adoption

Recommended routing:

- `panel.tudominio.com` -> frontend
- `api.tudominio.com` -> backend
- optional `*.tudominio.com` -> per-database hostnames if you later wire wildcard routing

## 2. Backend deployment in Coolify

Create a new Docker app for the backend.

Suggested settings:

- build context: `backend/`
- Dockerfile: `backend/Dockerfile`
- exposed port: `5000`
- health check: `/api/v1/health`

### Backend environment variables

Use values like these:

```env
MASTER_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
DATABASE_FILE=/app/data/control.db
PORT=5000
CORS_ORIGIN=https://panel.tudominio.com
SQLITE_STORAGE_ROOT=/app/data/sqlite
SQLITE_DISCOVERY_PATH=/app/data/sqlite-discovery
SQLITE_DISCOVERY_PROJECT_ID=<project-id>
SQLITE_DISCOVERY_ADOPT=true
ALLOW_PUBLIC_REGISTRATION=false
SQLITE_PERFORMANCE_PROFILE=performance
DB_CONNECTION_POOL_MAX_SIZE=256
DB_CONNECTION_POOL_IDLE_TTL_MS=1800000
LIBSQL_RUNTIME_TOKEN_TTL_SECONDS=2592000
LIBSQL_RUNTIME_MEMORY_BYTES=0
LIBSQL_RUNTIME_CPU_NANO=0
LIBSQL_RUNTIME_PIDS_LIMIT=0
MAX_UPLOAD_SIZE_BYTES=524288000
IMPORT_STAGING_DIR=/app/data/tmp
# Shared Docker network for backend, Traefik and runtime containers
LIBSQL_RUNTIME_NETWORK=coolify
LIBSQL_BACKEND_CONTAINER_ID=
```

Notes:

- `MASTER_KEY` must be 64 hex characters.
- `SQLITE_STORAGE_ROOT` is where managed SQLite files are written.
- `SQLITE_DISCOVERY_PATH` should point to a mounted directory with existing `.db` files.
- `SQLITE_DISCOVERY_ADOPT=true` makes the backend copy discovered files into managed storage.
- `ALLOW_PUBLIC_REGISTRATION=false` is strongly recommended for public deployments after the initial admin bootstrap.
- `SQLITE_PERFORMANCE_PROFILE=performance` prioritizes throughput and lower latency for ERP-style workloads.
- `DB_CONNECTION_POOL_MAX_SIZE` and `DB_CONNECTION_POOL_IDLE_TTL_MS` tune backend client reuse.
- `LIBSQL_RUNTIME_*` resource variables let you constrain managed runtime containers when needed.
- `MAX_UPLOAD_SIZE_BYTES` caps browser imports; use **Server path** for larger databases. The panel gzip-compresses in the browser when supported; the limit applies to the decompressed database.
- `IMPORT_STAGING_DIR` must be on the `/app/data` volume (default `/app/data/tmp`) to avoid cross-filesystem copies.
- `LIBSQL_RUNTIME_NETWORK` must name the Docker network shared by the backend and Traefik (usually `coolify`). If it is empty, the backend detects a network shared with `coolify-proxy` and never falls back to the default `bridge` network. A runtime created on `bridge` cannot be reached by container name or Traefik, which shows as `Internal: Fail` and `Public: Fail`.
- `LIBSQL_PROXY_CONTAINER_NAME` defaults to `coolify-proxy` and is used to verify that the runtime and proxy share a network.

### Backend volumes

Mount:

- `/app/data`

Recommended host layout:

```text
/srv/libsqlite/backend-data/
  control.db
  sqlite/
    projects/
      <projectId>/
        databases/
          <databaseId>.db
  sqlite-discovery/
    legacy-app.db
```

## 3. Frontend deployment in Coolify

Create a second Docker app for the frontend.

Suggested settings:

- build context: `frontend/`
- Dockerfile: `frontend/Dockerfile`
- exposed port: `5001`

### Frontend environment variables

```env
NEXT_PUBLIC_API_URL=https://api.tudominio.com/api/v1
```

The frontend only needs the public API URL.

## 4. DNS and TLS

Set DNS records:

- `api.tudominio.com` -> backend service
- `panel.tudominio.com` -> frontend service

If you want wildcard hostnames later:

- `*.tudominio.com` -> reverse proxy or Coolify wildcard routing

## 5. First production bootstrap

### Step 1: deploy backend

1. Create the backend app.
2. Set environment variables.
3. Mount persistent storage.
4. Deploy.
5. Verify:

```text
GET https://api.tudominio.com/api/v1/health
GET https://api.tudominio.com/api/v1/ready
```

### Step 2: create the first admin user

Use the backend auth endpoint:

```bash
curl -X POST https://api.tudominio.com/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@tudominio.com","password":"StrongPassword123!"}'
```

### Step 3: deploy frontend

1. Create the frontend app.
2. Set `NEXT_PUBLIC_API_URL`.
3. Deploy.
4. Open `https://panel.tudominio.com`.

## 6. Working with existing SQLite files

If you already have `.db` files on the server:

### Option A: discover first

1. Mount the discovery directory.
2. Set `SQLITE_DISCOVERY_PATH`.
3. Keep `SQLITE_DISCOVERY_ADOPT=false`.
4. Scan the directory.

### Option B: adopt directly

1. Mount the directory.
2. Set `SQLITE_DISCOVERY_ADOPT=true`.
3. Let the backend adopt the files into managed storage.

## 7. Creating new databases in production

Typical flow:

1. Create a project.
2. Create a new SQLite database.
3. Save the generated database metadata.
4. Use the returned file and subdomain identifier.
5. Apply migrations from your code or CI.

## 8. Importing databases from another server

If you have a file from another app or environment:

1. Place the file in a readable path inside the backend container or VM.
2. Call the import endpoint.
3. The backend copies the file into managed storage.
4. Apply migrations or queries as needed.

## 9. libsql remote databases

For remote libsql:

1. Register the URL and token.
2. Test the connection.
3. Use the schema and query endpoints.
4. Run migrations through the API.

## 10. Backups

Backup these items separately:

- `control.db`
- managed SQLite files under `SQLITE_STORAGE_ROOT`
- snapshot files under `SQLITE_STORAGE_ROOT/snapshots`
- any raw discovery folder if you still keep one

Suggested backup cadence:

- control plane: daily
- managed databases: according to business criticality
- offsite copy: at least one additional location

### Restore points and long-term backups

LibSQLite can create scheduled snapshots for local SQLite databases and managed
libSQL primaries:

```env
SNAPSHOTS_ENABLED=true
SNAPSHOT_INTERVAL_MINUTES=60
SNAPSHOT_FULL_WINDOW_HOURS=24
SNAPSHOT_SIX_HOURLY_WINDOW_HOURS=72
SNAPSHOT_RETENTION_DAYS=14
SNAPSHOT_SCHEDULER_TICK_MINUTES=5
SNAPSHOT_MIN_FREE_BYTES=1073741824
# auto | sqlite | both | dump. Managed libSQL primaries keep a verified .db by default.
SNAPSHOT_LIBSQL_ARTIFACT=auto
```

`SNAPSHOT_INTERVAL_MINUTES` is the default for databases without a saved policy;
each database can override it from its detail page.

Local snapshots are **not** disaster recovery. Configure
**Settings → Offsite Backups** to copy finished snapshots to Cloudflare R2 or
another private S3-compatible bucket. The secret is encrypted at rest, uploads
are asynchronous and an R2 outage never blocks local snapshot creation. For the
R2 free tier, default to daily uploads and 30-day remote retention.

Each database has an editable backup policy from its detail page:

- restore point interval: 15/30/60/120 minutes,
- daily backups at a chosen hour,
- weekly backups on a chosen day/hour,
- monthly backups on a chosen day/hour,
- independent retention counts,
- IANA timezone.

The scheduler wakes every 5 minutes to catch daily/weekly/monthly boundaries.
When a milestone is due it tags the latest snapshot instead of duplicating the
file when possible.

The base retention keeps every snapshot from the last 24 hours, one every 6
hours up to 72 hours, and one per day up to 14 days. Manual snapshots are pinned
and are not removed automatically. Daily/weekly/monthly tags are retained
according to the per-database policy counts.

Snapshots live on the same server and volume. They protect against user errors,
bad migrations and deleted rows, but **do not protect against disk or server
loss**. Keep an offsite copy of the volume and `control.db`.

With the default policy (60-minute snapshots and 14-day tiered retention), plan
for roughly **43 full database copies per database** of steady-state snapshot
storage. A 152 MB database therefore needs about 6.5 GB. Set
`SNAPSHOT_INTERVAL_MINUTES` and `SNAPSHOT_RETENTION_DAYS` according to the disk
you can reserve.

Run a single backend replica. The snapshot scheduler and stale-pending cleanup
assume one process; the per-database pending index prevents duplicate snapshots
but does not provide a distributed scheduler lease.

The RPO is the snapshot interval. For second-level recovery, use an external WAL
archiver such as Litestream.

## 11. Restore sequence

1. Restore the control plane database.
2. Restore the managed SQLite tree.
3. Verify file permissions.
4. Verify `/api/v1/health` and `/api/v1/ready`.
5. Log in and inspect projects/databases.

## 12. Operational checks

Before accepting traffic:

- backend responds to `/api/v1/health`
- backend responds to `/api/v1/ready`
- frontend can reach `NEXT_PUBLIC_API_URL`
- audit log writes succeed
- storage volume is persistent
- `MASTER_KEY` is correct

## 13. Common production mistakes

- forgetting to mount `/app/data`
- pointing `NEXT_PUBLIC_API_URL` at localhost in production
- using the wrong `MASTER_KEY` across restarts
- enabling discovery without mounting the discovery path
- expecting the backend to scan arbitrary remote hosts automatically

## 14. Recommended final production posture

- keep backend and frontend as separate services
- keep the control plane DB private
- keep managed SQLite files on persistent storage
- use migrations from code, not manual edits
- rotate tokens when users or environments change
- keep audit logs enabled
