# Deployment Guide

## Deployment kit for new servers

For a new Coolify server, use [deploy/coolify/README.md](../deploy/coolify/README.md)
with `docker-compose.coolify.yml`.

For an empty VPS or Docker host without Coolify, use
[deploy/standalone/README.md](../deploy/standalone/README.md) and `install.sh`.

The rest of this document covers local development and the existing
Coolify-oriented stack.

## Local development

1. Copy `.env.example` to `.env` in `backend/`.
2. Set `MASTER_KEY` and any discovery/storage settings.
3. Run:

```bash
cd backend
npm install
npm run build
npm run start
```

## Docker Compose

The root `docker-compose.yml` is the existing Coolify-oriented stack. It expects
the external `coolify` network and Coolify's Traefik proxy.

Use the deployment kit when you want:

- a new Coolify resource;
- a standalone VPS with its own Traefik;
- a panel-only/local SQLite installation.

For the existing production stack, keep using the root Compose file.

## Coolify

See [COOLIFY.md](../COOLIFY.md) for the detailed Coolify setup and [Public Database Guide](PUBLIC_DATABASES.md) for the full Cloudflare + subdomain workflow.

In summary:

- deploy the backend as a Docker app
- expose port `5000`
- mount `/app/data`
- configure `MASTER_KEY`
- optionally configure discovery and adoption
- add a wildcard subdomain if you want database-specific hostnames

## Recommended production volumes

- `/app/data` for control-plane DB and managed SQLite files
- an optional separate mount for raw discovered SQLite files if you want to inspect them before adoption

## Environment variables

Important variables:

- `MASTER_KEY`
- `DATABASE_FILE`
- `SQLITE_STORAGE_ROOT`
- `SQLITE_DISCOVERY_PATH`
- `SQLITE_DISCOVERY_PROJECT_ID`
- `SQLITE_DISCOVERY_ADOPT`
- `CORS_ORIGIN`
