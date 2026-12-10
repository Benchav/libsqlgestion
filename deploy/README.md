# LibSQLite deployment kit

Two supported ways to deploy LibSQLite on a new server:

| Mode | Best for | Install |
|---|---|---|
| **Coolify** | Servers already managed by Coolify | Add `docker-compose.coolify.yml` as a Docker Compose resource |
| **Standalone** | Empty VPS or Docker host without Coolify | Run `install.sh` |
| **Standalone panel-only** | Quick panel/Studio install without public libSQL URLs | `install.sh --mode panel` |
| **External Traefik** | A Docker host that already runs Traefik | `install.sh --proxy external-traefik ...` |

## Important rules

1. **Do not run `install.sh` on the server that already runs Coolify.** Use the Coolify compose instead.
2. **`/app/data` must be a host bind mount.** The backend creates sibling libSQL runtime containers that mount the same host path. A named Docker volume breaks that path translation.
3. **Back up `master.key` with `control.db`.** Losing `master.key` makes encrypted database tokens unrecoverable.
4. **Pin images.** The templates use `libsql-server:v0.24.32` and `traefik:v3.1`; change them deliberately.
5. **Public database URLs need wildcard DNS and a DNS-01 certificate resolver.** Panel-only mode avoids that requirement.

## Files

```text
docker-compose.coolify.yml                 Coolify resource
docker-compose.standalone.yml              Standalone runtime/full mode
docker-compose.standalone.panel.yml        Standalone panel/local mode
docker-compose.standalone.wildcard.yml     DNS-01 override for full mode
docker-compose.external-traefik.yml        Existing Traefik override
docker-compose.export-worker.yml           Optional isolated PostgreSQL export worker
install.sh                                 Standalone one-command installer
deploy/.env.coolify.example                Coolify env reference
deploy/.env.standalone.example             Standalone env reference
deploy/coolify/README.md                   Coolify guide
deploy/coolify/wildcard-tls.md             Wildcard TLS guide
deploy/standalone/README.md                Standalone guide
deploy/scripts/                            Backup, restore, upgrade, health
deploy/systemd/                            Daily backup timer
deploy/export/                             Validated SQLite -> PostgreSQL export
```

## Existing production

If LibSQLite already runs in Coolify with daily ERP traffic:

- do **not** replace its compose with these templates;
- keep the existing volumes, network, tokens and `MASTER_KEY`;
- deploy only the application code changes you have tested;
- take a backup and verify the ERP connection before and after.

The deployment kit is for new servers and staging.
