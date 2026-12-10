# Deployment Checklist

## A. Existing Coolify production

Use this when LibSQLite is already running with live ERP traffic.

- [ ] Keep the existing `/docker-compose.yml`, volumes, network, tokens and `MASTER_KEY`.
- [ ] Do **not** run `install.sh` on the Coolify host.
- [ ] Do **not** point the existing app at `docker-compose.coolify.yml`.
- [ ] Back up `control.db`, `master.key`, `/app/data/sqlite`, snapshots and `.env`.
- [ ] Take note of the runtime container IDs (`libsqlite-<databaseId>`).
- [ ] Deploy only reviewed application changes, preferably during low ERP activity.
- [ ] Verify the panel, login, Studio, `/api/v1/health` and `/api/v1/ready`.
- [ ] Verify one ERP read and one ERP write with the current URL/token.
- [ ] Confirm the runtime container IDs did not change unexpectedly.
- [ ] Keep the previous Coolify deployment available for rollback.

## B. New Coolify server

- [ ] Create a dedicated data directory:
  ```bash
  sudo mkdir -p /srv/libsqlite-new/backend
  ```
- [ ] Create a new **Docker Compose** resource (Git repository, not Docker Compose Empty).
- [ ] Repository: `https://github.com/Benchav/libsqlgestion.git`
- [ ] Branch: `installproyect` or the release branch.
- [ ] Base directory: `/`
- [ ] Compose location: `docker-compose.coolify.yml`
- [ ] Set `PANEL_DOMAIN` and `LIBSQLITE_DATA_DIR`.
- [ ] For public databases, set `DB_PUBLIC_DOMAIN` and a DNS-01 resolver.
- [ ] Assign the panel domain to the `frontend` service on port `5001`.
- [ ] Deploy and wait for the healthcheck.
- [ ] Open the panel and create the first administrator.
- [ ] Verify panel login, Studio, and a database connection.
- [ ] Read [deploy/coolify/README.md](deploy/coolify/README.md) and [wildcard TLS](deploy/coolify/wildcard-tls.md).

## C. Standalone VPS

- [ ] Confirm the server has no Coolify installation.
- [ ] Point the panel DNS record to the server.
- [ ] Run:
  ```bash
  sudo ./install.sh --domain panel.example.com --email admin@example.com --mode panel
  ```
- [ ] For public ERP databases, run `--mode full` with `--db-domain` and DNS-01 credentials.
- [ ] Confirm the installer created the administrator.
- [ ] Confirm the backup timer:
  ```bash
  systemctl status libsqlite-backup.timer
  ```
- [ ] Verify `backup.sh`, `restore.sh` and `upgrade.sh`.
- [ ] Read [deploy/standalone/README.md](deploy/standalone/README.md).

## D. Verification before accepting traffic

- [ ] Backend tests pass (`npm test` in `backend/`).
- [ ] Frontend typecheck and build pass.
- [ ] `/api/v1/health` and `/api/v1/ready` respond.
- [ ] `MASTER_KEY` and `master.key` are backed up together.
- [ ] A restore drill was completed in a test environment.
- [ ] ERP SELECT and INSERT work with the issued URL/token.
- [ ] Audit log records the expected operations.
- [ ] The public database hostname has a valid certificate.
- [ ] Only ports 22, 80 and 443 are public.
