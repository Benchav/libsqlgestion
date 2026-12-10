# Deploy LibSQLite on Coolify

This guide installs LibSQLite as a **Coolify Docker Compose resource** on a new server. It does not modify an existing LibSQLite stack.

> The branch and Compose file must be published to the Git repository before
> Coolify can deploy them. For local testing, push `installproyect` (or merge it
> into your release branch) first.

## Requirements

- Coolify v4 with a working Traefik proxy.
- A server with Docker and the `coolify` network.
- At least 2 vCPU, 4 GB RAM and 40 GB SSD for a comfortable start.
- A panel hostname, for example `panel.example.com`.
- Optional: a wildcard database hostname, for example `*.db.example.com`.

## 1. Create the data directory

The backend creates sibling libSQL runtime containers. They need the same host path, so `/app/data` must be a bind mount.

```bash
sudo mkdir -p /srv/libsqlite/backend
sudo chmod 700 /srv/libsqlite
```

If you prefer another path, set `LIBSQLITE_DATA_DIR` accordingly in Coolify.

## 2. Create the Coolify resource

1. Open the target project and environment.
2. Select **Create New Resource**.
3. Choose **Docker Compose** and connect the Git repository. Use the repository
   path because the Compose file builds the backend and frontend from source.
4. Configure:
   - Repository: `https://github.com/Benchav/libsqlgestion.git`
   - Branch: `installproyect` (or your release branch)
   - Base directory: `/`
   - Docker Compose location: `docker-compose.coolify.yml`

> **Docker Compose Empty** is not supported for the first install unless you
> replace the `build:` sections with published images or place the source on the
> server. Use the Git repository option.

## 3. Configure environment variables

Use `deploy/.env.coolify.example` as the reference.

| Variable | Required | Example |
|---|---|---|
| `PANEL_DOMAIN` | Yes | `panel.example.com` |
| `DB_PUBLIC_DOMAIN` | For public DB URLs | `db.example.com` |
| `LIBSQLITE_DATA_DIR` | Recommended | `/srv/libsqlite` |
| `COOLIFY_NETWORK` | If not `coolify` | `coolify` |
| `COOLIFY_PROXY_CONTAINER` | If not `coolify-proxy` | `coolify-proxy` |
| `TRAEFIK_CERT_RESOLVER` | For public DB URLs | `letsencrypt` |
| `TRAEFIK_ENTRYPOINT` | For public DB URLs | `https` |
| `LIBSQL_SERVER_IMAGE` | Pin | `ghcr.io/tursodatabase/libsql-server:v0.24.32` |
| `MASTER_KEY` | Optional | leave empty to generate into the data volume |

`MASTER_KEY`:
- If empty, the backend creates `/app/data/master.key`.
- Back up that file. Do not change it between deployments.
- If you set `MASTER_KEY` in Coolify instead, back up that value separately;
  the backend will not create the file when the environment variable is set.

## 4. Assign the panel domain

In the Coolify resource:

1. Open **Configuration → General** or **Domains**.
2. Add `panel.example.com` to the **frontend** service.
3. Use container port `5001`.
4. Enable HTTPS.

The backend stays private. The frontend proxies `/api/v1` to `http://backend:5000/api/v1`.

## 5. Deploy

1. Select **Deploy**.
2. Wait for the deployment log to finish.
3. Open `https://panel.example.com`.
4. Register the first user. This works even with `ALLOW_PUBLIC_REGISTRATION=false` while the user table is empty.
5. Create a project and a database.

## Public database URLs

For an ERP that connects directly with a token:

1. Create wildcard DNS:
   ```text
   *.db.example.com -> <server IPv4>
   ```
2. Ensure the Coolify Traefik has a DNS-01 certificate resolver. See [wildcard-tls.md](wildcard-tls.md).
3. Set:
   ```env
   DB_PUBLIC_DOMAIN=db.example.com
   TRAEFIK_CERT_RESOLVER=letsencrypt
   TRAEFIK_ENTRYPOINT=https
   ```
4. Redeploy.
5. Create the database and verify the generated URL:
   ```text
   https://<database>.<id>.db.example.com
   ```
6. Test with `@libsql/client` or the ERP.

Without wildcard DNS/TLS, use the panel and Studio only. The backend will reject runtime creation when it has no public domain.

## Backup

The Compose file uses a bind mount, so the host path is directly accessible:

- `${LIBSQLITE_DATA_DIR}/backend/control.db`
- `${LIBSQLITE_DATA_DIR}/backend/master.key`
- `${LIBSQLITE_DATA_DIR}/backend/sqlite/`
- `${LIBSQLITE_DATA_DIR}/.env` (if you keep one on the host)

Coolify's scheduled storage backups can copy the bind mount, but they are not a substitute for a consistent control-plane backup. For a control-plane copy:

```bash
# Run inside the backend container to use SQLite's VACUUM INTO
docker ps --format '{{.ID}} {{.Names}}' | grep backend
docker exec -i <backend-container> node - <<'NODE'
const sqlite3 = require('sqlite3');
const db = new sqlite3.Database('/app/data/control.db', sqlite3.OPEN_READONLY);
db.run("VACUUM INTO '/app/data/backups/control.db'", (error) => {
  if (error) { console.error(error.message); process.exit(1); }
  db.close(() => console.log('control.db backed up'));
});
NODE
```

The standalone scripts in `deploy/scripts/` can also be used on the host if you set `LIBSQLITE_DATA_DIR` and `LIBSQLITE_BACKEND_CONTAINER`.

## Upgrade

1. Push the new commit to the deployed branch.
2. Coolify receives the webhook or select **Deploy**.
3. Watch the logs.
4. Verify:
   - panel login,
   - Studio,
   - a read and a write from the ERP using the current token.

The runtime containers created by the backend are not part of the Coolify Compose stack. Verify their container IDs before and after the deployment:

```bash
docker ps --format '{{.ID}} {{.Names}} {{.Status}}' | grep libsqlite
```

## Troubleshooting

### Panel returns 502/504

- Confirm the frontend and backend are on the same network:
  ```bash
  docker inspect <frontend-container> --format '{{json .NetworkSettings.Networks}}'
  docker inspect <backend-container> --format '{{json .NetworkSettings.Networks}}'
  ```
- Confirm `INTERNAL_API_URL=http://backend:5000/api/v1`.
- If you defined a custom network in Compose, remove it and use the `coolify` external network or Coolify's predefined network.

### Database runtime cannot be created

- Confirm `/var/run/docker.sock` is mounted.
- Confirm `LIBSQL_RUNTIME_NETWORK` matches the network shared with `coolify-proxy` (default `coolify`).
- Confirm `DB_PUBLIC_DOMAIN` and `TRAEFIK_CERT_RESOLVER` are set.
- Check the `backend` logs for the exact provisioning error.

### Certificate errors for database hostnames

The database hostname needs DNS-01. HTTP-01 cannot issue certificates for arbitrary subdomains created after the request. See [wildcard-tls.md](wildcard-tls.md).

## Do not do this on production

- Do not run `install.sh` inside a Coolify app container.
- Do not replace the existing Coolify Compose file with these templates without staging.
- Do not change `MASTER_KEY`, tokens, volumes or the network in place.
