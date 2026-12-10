# Standalone VPS installation

Install LibSQLite on a fresh Linux VPS with Docker, without Coolify.

## Requirements

- Ubuntu 22.04/24.04 or Debian 12+.
- Docker Engine and Compose v2 (the installer can install Docker with `--install-docker`).
- Root/sudo access.
- Ports 80 and 443 free.
- A panel DNS record:
  ```text
  panel.example.com -> <server IPv4>
  ```
- For full mode, a database wildcard record:
  ```text
  *.db.example.com -> <server IPv4>
  ```

Minimum sizing:

| Workload | vCPU | RAM | Disk |
|---|---|---|---|
| Panel-only / local SQLite | 1 | 2 GB | 20 GB |
| Runtime/full with a few databases | 2 | 4 GB | 40 GB |

## Quick start: panel-only

```bash
curl -fsSL https://raw.githubusercontent.com/Benchav/libsqlgestion/installproyect/install.sh | sudo bash -s -- \
  --domain panel.example.com \
  --email admin@example.com \
  --mode panel
```

Or from a clone:

```bash
sudo ./install.sh --domain panel.example.com --email admin@example.com --mode panel
```

Panel-only mode:

- publishes the panel over HTTPS;
- manages **local SQLite files** through Studio and the API;
- does **not** mount the Docker socket;
- does **not** create libSQL runtime containers;
- does **not** expose public libSQL URLs.

This is the fastest way to try the panel and does not require wildcard DNS.

> The branch used by the `curl` command must exist on the remote. If you are
> testing the branch locally, run the installer from the clone instead:
> `sudo ./install.sh ...`.

## Quick start: full mode with public libSQL URLs

```bash
sudo ./install.sh \
  --domain panel.example.com \
  --email admin@example.com \
  --mode full \
  --db-domain db.example.com \
  --dns-provider cloudflare \
  --cf-token <Cloudflare token>
```

Full mode:

- mounts the Docker socket;
- creates dedicated libSQL runtime containers;
- publishes `https://<database>.<id>.db.example.com`;
- uses DNS-01 for the dynamically generated hostnames;
- is the mode for ERP clients using URL + token.

The Cloudflare token needs `Zone:DNS:Edit` for the database zone.

## What the installer does

1. Checks Docker, Compose, ports and architecture.
2. Creates `/srv/libsqlite`.
3. Generates `MASTER_KEY`, gateway token and a temporary admin password.
4. Writes `/srv/libsqlite/.env` with mode 600.
5. Creates `/srv/libsqlite/install.env` for the maintenance scripts.
6. Starts Traefik, backend and frontend.
7. Waits for health checks.
8. Creates the first administrator.
9. Installs a daily systemd backup timer.
10. Prints the panel URL and credentials.

If `control.db` already exists, the installer preserves `MASTER_KEY`, skips first-admin creation and expects `--force`.

The installer records the source directory in `/srv/libsqlite/install.env`. Keep
that directory: `upgrade.sh` uses it to rebuild the stack. The `curl` path clones
it into `/srv/libsqlite/source`; a local installation uses the checkout you ran
the installer from.

## Existing Traefik

If the server already runs Traefik:

```bash
sudo ./install.sh \
  --domain panel.example.com \
  --email admin@example.com \
  --mode panel \
  --proxy external-traefik \
  --network <traefik-network> \
  --traefik-container <traefik-container>
```

The installer connects the external Traefik to the LibSQLite network. For full
mode, the external Traefik must have a DNS-01 resolver and `TRAEFIK_CERT_RESOLVER`
must match it.

Nginx or Caddy can be used for panel-only mode, but not for automatic per-database
hostnames unless you manage the wildcard routing yourself.

## Firewall

Allow only SSH, HTTP and HTTPS:

```bash
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

The installer can add these rules with `--configure-firewall`; it does not enable
UFW automatically.

## Backups

The installer copies scripts to `/srv/libsqlite/scripts/` and enables:

```bash
systemctl status libsqlite-backup.timer
```

Manual backup:

```bash
sudo /srv/libsqlite/scripts/backup.sh
```

Cold backup (stops the backend and managed runtimes for a consistent copy):

```bash
sudo /srv/libsqlite/scripts/backup.sh --cold --yes
```

Backups are written to `/srv/libsqlite/backups/` with a SHA-256 file.

Optional offsite upload:

```bash
sudo BACKUP_RCLONE_REMOTE=remote:libsqlite /srv/libsqlite/scripts/backup.sh
```

`rclone` must be installed and configured first.

### What is inside a backup

- `control/control.db` — consistent `VACUUM INTO` copy.
- `control/master.key` — required to decrypt database tokens.
- `config/.env`, `config/install.env` and Compose files.
- `data/sqlite/` — managed databases and snapshots.
- `data/sqld/` — shared sqld data, if present.
- `MANIFEST.txt` — timestamp and hot/cold warning.

A hot backup copies live managed database files while containers run. Use the
application snapshots for guaranteed restore points, or `--cold` during a
maintenance window.

## Restore

```bash
sudo /srv/libsqlite/scripts/restore.sh \
  --archive /srv/libsqlite/backups/libsqlite-YYYYMMDDTHHMMSSZ.tar.gz \
  --yes
```

The restore stops the backend and managed runtimes, saves a safety copy of the
current control plane under `backups/pre-restore-*`, restores the archive, starts
the stack and waits for backend health. Verify the ERP connections immediately.

## Upgrade

```bash
sudo /srv/libsqlite/scripts/upgrade.sh --yes
```

The script:

1. creates a backup;
2. pulls the configured Git branch;
3. rebuilds and restarts the stack;
4. waits for health.

If the source directory is not a Git checkout, it only rebuilds the current
files. The previous commit is printed for manual rollback.

## Troubleshooting

### Port 80/443 already in use

Another proxy is running. Use `--proxy external-traefik` or stop the existing
proxy.

### TLS certificate not issued

- Confirm the panel A record points to the server.
- Confirm ports 80/443 are reachable.
- For full mode, confirm the wildcard DNS record and Cloudflare token.
- Check Traefik logs:
  ```bash
  docker logs libsqlite-traefik --tail=200
  ```

### Database creation fails

- Full mode requires `DB_PUBLIC_DOMAIN`, `Docker socket` and a valid resolver.
- Panel-only mode intentionally cannot create public libSQL primaries; it uses
  local SQLite files.
- Check backend logs:
  ```bash
  docker compose --project-name libsqlite \
    --env-file /srv/libsqlite/.env \
    --project-directory /srv/libsqlite \
    -f <source>/docker-compose.standalone.yml logs --tail=150 backend
  ```

### The installer refuses to run

- It refuses on a Coolify host; use the Coolify Compose guide.
- It refuses if `/srv/libsqlite/.env` or `control.db` exists without `--force`.
- It refuses if ports 80/443 are used without `--force` on an existing install.

## Security

- Back up `master.key`; never rotate it without a token migration plan.
- Do not expose Docker socket ports.
- Keep the data directory at mode 700.
- Use a firewall; only 22/80/443 should be public.
- Do not run `install.sh` on the existing Coolify production server.
