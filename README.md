<div align="center">
  <img src="./docs/assets/banner.png" alt="LibSQLite Banner" width="100%" />
  <br />
  <img src="./docs/assets/logo.png" alt="LibSQLite Logo" width="120" height="120" />

  # LibSQLite V1.4

  **The self-hosted, Turso-like control plane for SQLite & libSQL.**

  <p>
    <a href="#features">Features</a> •
    <a href="#quick-start">Quick Start</a> •
    <a href="#documentation">Documentation</a> •
    <a href="#architecture">Architecture</a>
  </p>

  <p>
    <img src="https://img.shields.io/badge/status-active-success.svg?style=flat-square" alt="Status" />
    <img src="https://img.shields.io/badge/Node.js-Fastify-blue.svg?style=flat-square" alt="Backend" />
    <img src="https://img.shields.io/badge/Next.js-App%20Router-black.svg?style=flat-square" alt="Frontend" />
    <img src="https://img.shields.io/badge/Docker-Ready-2496ED.svg?style=flat-square" alt="Docker" />
    <img src="https://img.shields.io/badge/License-MIT-green.svg?style=flat-square" alt="License" />
  </p>
</div>

--- 

## What is LibSQLite?

LibSQLite brings the modern developer experience of serverless databases to your own infrastructure. It is a powerful, **100% self-hosted open-source alternative to Turso**, designed to orchestrate, manage, and scale SQLite and libSQL databases at the edge.

Instead of paying for managed cloud services or struggling with monolithic setups, LibSQLite provides a zero-configuration control plane that dynamically spins up isolated `libsql-server` containers, automatically routes traffic via Traefik, and exposes them securely through Cloudflare Tunnels using single-level wildcard subdomains.

<br>

## Key Features

- **Dynamic Docker Orchestration**: Automatically provisions isolated `libsql-server` containers for every database you create or import.
- **Zero-Config Edge Routing**: Native integration with **Traefik** and **Cloudflare Tunnels**. Expose databases instantly to the public internet securely (e.g., `https://my-db.yourdomain.com`).
- **Unified Management Panel**: Govern multiple SQLite databases from an intuitive, unified dark-mode dashboard.
- **Account Management**: Change your email/password, create additional users, reset passwords, and manage roles from Settings.
- **Built-in Studio**: Powerful schema browsing, data visualization, and raw query execution built right into the interface (synchronizes perfectly with your active `libsql-server` instances).
- **Database Diagrams**: Read-only ER-style visualization of tables and foreign keys with saved local layouts, wheel zoom, table search and jump, auto-arrange, focus mode, and complete-diagram PNG/PDF export. Diagrams are available as a third **Tables / Views / Diagrams** tab inside Studio and in a dedicated full-screen workspace. They never write to the managed database.
- **libSQL-first mode**: New databases and imports are real libSQL primaries by default (shared `sqld` namespace or dedicated runtime). Legacy `LOCAL-FILE` databases remain accessible and can be migrated with `migrate:local-to-primary`.
- **Migration Engine**: Apply, track, and execute safe migrations directly from code, CI/CD, or the API.
- **Snapshots & Restore Points**: Scheduled, consistent SQLite snapshots and replay-verified libSQL logical backups, with point-in-time selection, selectable daily/weekly/monthly backups, tiered retention, optional offsite copies to Cloudflare R2/S3, and one-click restore into a new primary. See [Backup & Migration](docs/BACKUP_AND_MIGRATION.md).
- **Validated Downloads**: Asynchronous, consistent SQLite `.db` preparation with phase progress, plus an optional validated PostgreSQL `.sql`/`.dump` exporter that runs in an isolated worker. See [PostgreSQL export](deploy/export/README.md).
- **Usage Analytics**: Query latency, rows read/written, traffic, storage history, error and source breakdowns, top databases/projects, and normalized query leaderboards, with no external analytics service.
- **Enterprise-Grade Security**: Full RBAC, encrypted token storage via ED25519 JWT keys, comprehensive audit logging, and `HttpOnly` session hardening.
- **Database Protection Controls**: Per-database Block Reads, Block Writes and Delete Protection, plus provider-aware token invalidation from the database page. Direct libSQL clients can use the opt-in [Policy Gateway](docs/POLICY_GATEWAY.md) to enforce the same switches outside the panel.
- **Deploy Anywhere**: First-class support for local servers, VPS, and zero-config deployment on **Coolify**.

<br>

## Quick Start

Get up and running with LibSQLite in seconds using Docker Compose or Node.js.

### Option A: Docker with Coolify

The root `docker-compose.yml` is the Coolify-oriented production stack. It expects
the external `coolify` network and Coolify's Traefik proxy.

- **Existing Coolify production**: keep using this Compose resource.
- **New Coolify server**: use `docker-compose.coolify.yml` from the deployment kit.
- **New standalone VPS**: use the one-command installer below; do not run the
  Coolify Compose directly on a clean VPS.

### Option B: Local Development

This repository uses npm workspaces. Install once from the repository root, not
inside `backend/` or `frontend/`:

```bash
# 1. Install all workspace dependencies and configure the backend
npm ci
cp backend/.env.example backend/.env

# 2. Build and start the backend
npm run build
npm --prefix backend run start

# 3. In a new terminal from the repository root, start the frontend
npm --prefix frontend run dev
```

### Local verification

Run these from the repository root:

```bash
npm ci
npm test
npm run build
```

`npm test` validates the backend tests, frontend production build, runtime/WAL
smoke tests and public/local URL gateway. `npm run build` validates both
production builds. The preflight checks the workspace install, native
`sqlite3`/`argon2` modules and rejects a local Next dev/start process that could
lock `frontend/.next` on Windows.

Node.js 20 LTS is what CI uses. Newer supported versions may work, but if a
native module fails, switch to Node 20 and run `npm ci` again.

### Deploy on a new server

For a new **Coolify** server, deploy `docker-compose.coolify.yml` as a Docker
Compose resource. For an **empty VPS or Docker host**, run the one-command
standalone installer. Both paths keep the existing production stack untouched.

| Path | Guide |
| --- | --- |
| Coolify | [deploy/coolify/README.md](deploy/coolify/README.md) |
| Standalone VPS | [deploy/standalone/README.md](deploy/standalone/README.md) |
| Deployment kit overview | [deploy/README.md](deploy/README.md) |

Standalone quick start:

```bash
curl -fsSL https://raw.githubusercontent.com/Benchav/libsqlgestion/installproyect/install.sh | sudo bash -s -- \
  --domain panel.example.com \
  --email admin@example.com \
  --mode panel
```

> The installer is for new standalone servers. Do not run it on the server that
> already runs the Coolify production stack.

<br>

## Architecture Overview

At its core, LibSQLite enforces a strict separation between the **Control Plane** (Backend metadata and management) and the **Data Plane** (Actual SQLite/libSQL files and orchestrated containers).

```mermaid
graph TD;
    A[Cloudflare Tunnel / Edge] -->|Wildcard Subdomains| B(Traefik Proxy);
    B -->|Dynamic HTTP Routing| C((Isolated libsql-server Containers));
    B -->|Panel Traffic| D[LibSQLite Control Plane];
    D -->|Manages| C;
    D -->|Reads/Writes| E[(Shared sqlite data volume)];
    C -->|Serves| E;
```

**Storage Layout (Optimized for `libsql-server`)**
Managed SQLite files are securely structured so that the built-in Studio and the orchestrated Docker containers remain in perfect sync:
```text
data/sqlite/projects/<projectId>/databases/<databaseId>/dbs/default/data
```

<br>

## Documentation

Deep-dive into our extensive guides to master your self-hosted infrastructure:

| Getting Started | Operations | Architecture |
| :--- | :--- | :--- |
| [Usage Guide](docs/USAGE.md) | [Production Guide](docs/PRODUCTION.md) | [Architecture](docs/ARCHITECTURE.md) |
| [Development Guide](docs/DEVELOPMENT.md) | [Security Guide](docs/SECURITY.md) | [API Reference](docs/API.md) |
| [Deployment Guide](docs/DEPLOYMENT.md) | [Coolify Guide](COOLIFY.md) | [Public Database Guide](docs/PUBLIC_DATABASES.md) |
| [Deploy Checklist](DEPLOYMENT_CHECKLIST.md) | [Troubleshooting](docs/TROUBLESHOOTING.md) | [Backup & Migration](docs/BACKUP_AND_MIGRATION.md) |
| [Database Diagrams](docs/DIAGRAMS.md) | [Frontend Guide](docs/FRONTEND.md) | [Analytics](docs/ANALYTICS.md) |

See [CHANGELOG.md](CHANGELOG.md) for notable changes.

<br>

## Tech Stack

- **Frontend**: Next.js 14+ (App Router), React, Tailwind CSS, Lucide Icons.
- **Backend**: Node.js, Fastify, TypeORM, `@libsql/client`.
- **Security**: Argon2 Encryption, Helmet, Rate-Limiting.
- **Infrastructure**: Docker, Coolify.

<br>

---

<div align="center">
  Built for developers who demand control over their data.<br>
  Created by <b><a href="https://joshuachavez.vercel.app" target="_blank">Joshua Chávez Lau</a></b><br><br>
  <b><a href="#">Report Bug</a></b> • <b><a href="#">Request Feature</a></b>
</div>
